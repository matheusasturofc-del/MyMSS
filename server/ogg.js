// O navegador grava voz em WebM, e o WhatsApp só reconhece áudio de voz em Ogg.
// O som (Opus) é o mesmo: aqui só trocamos a "embalagem", sem perder qualidade nem precisar de ffmpeg.
const MASTER = new Set([0x18538067, 0x1f43b675, 0x1654ae6b, 0xae, 0xa0]); // Segment, Cluster, Tracks, TrackEntry, BlockGroup

function vint(b, p, keep) {
  let len = 1, mask = 0x80;
  while (len <= 8 && !(b[p] & mask)) { len++; mask >>= 1; }
  if (len > 8 || p + len > b.length) throw new Error('WebM inválido');
  let v = keep ? b[p] : b[p] & (mask - 1);
  let ones = (b[p] & (mask - 1)) === mask - 1;
  for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; ones &&= b[p + i] === 255; }
  return { v, len, unknown: !keep && ones };
}
function read(b) {
  let head = null;
  const packets = [];
  (function walk(p, end) {
    while (p < end - 1) {
      const id = vint(b, p, true); p += id.len;
      const sz = vint(b, p); p += sz.len;
      const stop = sz.unknown ? end : Math.min(end, p + sz.v);
      if (MASTER.has(id.v)) {
        // Tamanho desconhecido (gravação ao vivo): segue lendo em sequência.
        if (sz.unknown) continue;
        walk(p, stop);
      } else if (id.v === 0x63a2) head = b.subarray(p, stop);
      else if (id.v === 0xa3 || id.v === 0xa1) {
        const t = vint(b, p);
        if (b[p + t.len + 2] & 0x06) throw new Error('WebM com blocos agrupados não é aceito');
        packets.push(b.subarray(p + t.len + 3, stop));
      }
      p = stop;
    }
  })(0, b.length);
  if (head?.subarray(0, 8).toString() !== 'OpusHead' || !packets.length) throw new Error('A gravação não está em Opus');
  return { head, packets };
}
/** Duração do pacote Opus em amostras de 48 kHz (RFC 6716, seção 3.1). */
function samples(p) {
  const c = p[0] >> 3;
  const size = c < 12 ? [480, 960, 1920, 2880][c & 3] : c < 16 ? [480, 960][c & 1] : [120, 240, 480, 960][c & 3];
  const n = p[0] & 3;
  return size * (n === 0 ? 1 : n < 3 ? 2 : p[1] & 63);
}
const CRC = Uint32Array.from({ length: 256 }, (_, i) => { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; return r >>> 0; });

export function webmToOgg(webm) {
  const { head, packets } = read(webm);
  const pages = [];
  let seq = 0;
  const page = (chunks, granule, flag) => {
    const lace = chunks.flatMap((c) => [...Array(Math.floor(c.length / 255)).fill(255), c.length % 255]);
    const h = Buffer.alloc(27 + lace.length);
    h.write('OggS');
    h[5] = flag;
    h.writeBigUInt64LE(BigInt(granule), 6);
    h.writeUInt32LE(0x4d534d59, 14);
    h.writeUInt32LE(seq++, 18);
    h[26] = lace.length;
    h.set(lace, 27);
    const out = Buffer.concat([h, ...chunks]);
    let crc = 0;
    for (const x of out) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ x) & 255]) >>> 0;
    out.writeUInt32LE(crc, 22);
    pages.push(out);
  };
  page([head], 0, 2);
  const tags = Buffer.concat([Buffer.from('OpusTags'), Buffer.from([5, 0, 0, 0]), Buffer.from('MyMSS'), Buffer.alloc(4)]);
  page([tags], 0, 0);
  let granule = 0, chunks = [], segs = 0;
  packets.forEach((p, i) => {
    const s = Math.floor(p.length / 255) + 1;
    if (segs + s > 255 || chunks.length >= 50) { page(chunks, granule, 0); chunks = []; segs = 0; }
    chunks.push(p);
    segs += s;
    granule += samples(p);
    if (i === packets.length - 1) page(chunks, granule, 4);
  });
  return Buffer.concat(pages);
}
