"""Refaz a libicudata (33 MB de idiomas) só com o que o MyMSS usa: português, inglês e as tabelas gerais.
Uso: enxugar.py libicudata.so saida.so {aarch64|x86_64}. Precisa de clang e lld."""
import re, struct, subprocess, sys, tempfile
src, out, arch = sys.argv[1:]
b = open(src, 'rb').read()
at = b.index(b'\xda\x27\x14\0\0\0\0\0\2\0CmnD') - 2  # cabeçalho: tamanho, magia, UDataInfo
head = struct.unpack_from('<H', b, at)[0]
toc = at + head
n = struct.unpack_from('<I', b, toc)[0]
rows = [struct.unpack_from('<II', b, toc + 4 + 8 * i) for i in range(n)]
name = lambda o: b[toc + o:b.index(b'\0', toc + o)]
size = [y[1] - x[1] for x, y in zip(rows, rows[1:])]
last = len(b) - toc - rows[-1][1]  # sobra um pouco de ELF no fim do último item: não atrapalha
KEEP = re.compile(r'^(root|pt|pt_BR|en|en_US|en_001|res_index|pool|supplementalData|[a-z]+[A-Z]\w*)\.res$')
def keep(full):
    p = full.split('/')[1:]
    f = p[-1]
    if p[0] in ('translit', 'rbnf') or f.endswith('.cnv'): return False
    if f.endswith('.dict') or f.endswith('_model.res'): return False
    if f.endswith('.res') and (len(p) > 1 or re.match(r'^[a-z]{2,3}(_|\.)', f)): return bool(KEEP.match(f))
    return True
items = [(name(o), b[toc + d:toc + d + s]) for (o, d), s in zip(rows, size + [last]) if keep(name(o).decode())]
names, datas, no, do = b'', b'', [], []
base = 4 + 8 * len(items)
for k, _ in items: no.append(base + len(names)); names += k + b'\0'
start = (base + len(names) + 15) // 16 * 16
for _, d in items: do.append(start + len(datas)); datas += d + b'\0' * (-len(d) % 16)
dat = b[at:at + head] + struct.pack('<I', len(items)) + b''.join(struct.pack('<II', *x) for x in zip(no, do))
dat = (dat + names).ljust(head + start, b'\0') + datas
with tempfile.TemporaryDirectory() as t:
    open(t + '/d.dat', 'wb').write(dat)
    sym = re.search(rb'icudt\d+_dat', b)[0].decode()
    open(t + '/d.s', 'w').write(f'.section .rodata\n.balign 16\n.globl {sym}\n.type {sym},%object\n{sym}:\n.incbin "{t}/d.dat"\n.size {sym}, .-{sym}\n.section .note.GNU-stack,"",%progbits\n')
    subprocess.run(['clang', f'--target={arch}-linux-android26', '-c', t + '/d.s', '-o', t + '/d.o'], check=True)
    subprocess.run(['ld.lld', '-shared', '-m', {'aarch64': 'aarch64linux', 'x86_64': 'elf_x86_64'}[arch], '--hash-style=gnu', '-z', 'max-page-size=16384', '-soname', re.search(r'[^/]+$', out)[0], '-o', out, t + '/d.o'], check=True)
print(f'icu: {len(b) >> 10} KB -> {len(dat) >> 10} KB, {len(items)} de {n} tabelas')
