#!/bin/bash
# Monta o aplicativo Android. Precisa de: Java 17+, Node, e do SDK (build-tools e platform 35) em $ANDROID_SDK_ROOT.
# Uso: KEYSTORE=chave.jks KEYPASS=senha android/build.sh [aarch64|x86_64] saida.apk
set -euo pipefail
arch=${1:-aarch64}; out=$(realpath -m "${2:-MyMSS.apk}")
root=$(cd "$(dirname "$0")/.." && pwd)
bt=$(ls -d "$ANDROID_SDK_ROOT"/build-tools/* | sort -V | tail -1); jar="$ANDROID_SDK_ROOT/platforms/android-35/android.jar"
case $arch in aarch64) abi=arm64-v8a cpu=arm64;; x86_64) abi=x86_64 cpu=x64;; *) exit 1;; esac
w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
mkdir -p "$w"/{debs,root,app,apk/lib/$abi,apk/assets,classes}

# Motor: o Node.js do Termux, já compilado para Android, conferido pelo SHA-256 do índice deles.
repo=https://packages.termux.dev/apt/termux-main
curl -fsS "$repo/dists/stable/main/binary-$arch/Packages" > "$w/P"
for p in nodejs-lts libc++ openssl c-ares libicu libsqlite zlib ca-certificates; do
  (e=$(awk -v RS= -v p="$p" 'index($0,"Package: "p"\n")==1' "$w/P")
  curl -fsS -o "$w/debs/$p.deb" "$repo/$(sed -n 's/^Filename: //p' <<<"$e")"
  echo "$(sed -n 's/^SHA256: //p' <<<"$e")  $w/debs/$p.deb" | sha256sum -c --quiet
  dpkg-deb -x "$w/debs/$p.deb" "$w/root/$p") &
done; wait
python3 - "$w" "$abi" <<'PY'
import glob, os, re, sys
w, abi = sys.argv[1:]
src, dst = {}, f'{w}/apk/lib/{abi}'
for f in glob.glob(f'{w}/root/*/data/data/com.termux/files/usr/lib/lib*.so*'): src[os.path.basename(f)] = os.path.realpath(f)
SYSTEM = {'libc.so', 'libm.so', 'libdl.so', 'liblog.so'}
# O Android só instala arquivos chamados lib*.so: "libz.so.1" vira "libz1.so" (o nome novo é mais curto e cabe no mesmo lugar).
short = lambda n: re.sub(r'\.so\.(\d+)[\d.]*$', r'\1.so', n)
need = lambda b: {m.decode() for m in re.findall(rb'\0(lib[\w+.-]+?\.so(?:\.\d+)*)(?=\0)', b)} & src.keys() - SYSTEM
todo, done = [('libnode.so', glob.glob(f'{w}/root/nodejs-lts/data/data/com.termux/files/usr/bin/node')[0])], set()
while todo:
    name, path = todo.pop()
    if name in done: continue
    done.add(name)
    b = open(path, 'rb').read()
    for n in need(b):
        s = short(n)
        b = b.replace(b'\0' + n.encode() + b'\0', b'\0' + s.encode().ljust(len(n), b'\0') + b'\0')
        todo.append((s, src[n]))
    open(f'{dst}/{name}', 'wb').write(b)
print('motor:', ' '.join(sorted(done)))
PY

# Programa
cp -R "$root"/{server,public,package.json,package-lock.json} "$w/app/"
(cd "$w/app" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os=android --cpu=$cpu)
rm -rf "$w/app/node_modules/@img/"sharp-l* "$w/app/node_modules/.bin"
find "$w/app/node_modules" -type f \( -name '*.map' -o -name '*.md' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.ts' \) -delete
cp "$w"/root/ca-certificates/data/data/com.termux/files/usr/etc/tls*/cert.pem "$w/app/cert.pem"
(cd "$w/app" && zip -qr -1 "$w/apk/assets/app.zip" .)

# Aplicativo
version=$(node -p "require('$root/package.json').version"); code=$(git -C "$root" rev-list --count HEAD)
"$bt/aapt2" compile --dir "$root/android/res" -o "$w/res.zip"
"$bt/aapt2" link -I "$jar" --manifest "$root/android/AndroidManifest.xml" --java "$w/gen" --min-sdk-version 26 --target-sdk-version 33 --version-code "$code" --version-name "$version" -0 zip -A "$w/apk/assets" -o "$w/a.apk" "$w/res.zip"
javac -nowarn -Xlint:-options -source 11 -target 11 -cp "$jar" -d "$w/classes" $(find "$root/android/src" "$w/gen" -name '*.java')
"$bt/d8" --release --min-api 26 --lib "$jar" --output "$w/apk" $(find "$w/classes" -name '*.class')
(cd "$w/apk" && zip -qr "$w/a.apk" lib classes.dex)
"$bt/zipalign" -f -p 4 "$w/a.apk" "$w/b.apk"
"$bt/apksigner" sign --ks "$KEYSTORE" --ks-pass "env:KEYPASS" --out "$out" "$w/b.apk"
rm -f "$out.idsig"; ls -la "$out"
