#!/data/data/com.termux/files/usr/bin/bash
# Instala ou atualiza o MyMSS no Android, dentro do Termux.
set -e
main() {
  if [ -z "$PREFIX" ] || [ ! -d "$PREFIX/bin" ]; then echo "Rode este comando dentro do aplicativo Termux."; exit 1; fi
  local dir="$HOME/mymss" src="${MYMSS_SRC:-https://codeload.github.com/matheusasturofc-del/MyMSS/tar.gz/HEAD}" tmp
  export DEBIAN_FRONTEND=noninteractive
  echo "1/3 Preparando o Termux (pode demorar alguns minutos)..."
  pkg upgrade -y -o Dpkg::Options::=--force-confold
  pkg install -y nodejs-lts npm
  echo "2/3 Baixando o MyMSS..."
  tmp=$(mktemp -d)
  curl -fsSL "$src" -o "$tmp/m.tgz"
  mkdir -p "$tmp/novo" "$dir"
  tar -xzf "$tmp/m.tgz" -C "$tmp/novo" --strip-components=1
  # A pasta data (sua conta e conversas) nunca é tocada.
  rm -rf "$dir/server" "$dir/public"
  cp -R "$tmp/novo/." "$dir/"
  rm -rf "$tmp"
  echo "3/3 Instalando as peças..."
  cd "$dir"
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund --no-update-notifier
  if ! node --input-type=module -e 'for (const m of ["sharp", "baileys", "web-push", "ws", "express", "qrcode"]) await import(m)'; then
    echo; echo "Alguma peça não abriu neste celular. Mande um print desta tela."; exit 1
  fi
  cat > "$PREFIX/bin/mymss" <<FIM
#!$PREFIX/bin/sh
if [ "\$1" = atualizar ]; then exec bash "$dir/android.sh"; fi
cd "$dir" || exit 1
trap : INT # Ctrl+C fecha o MyMSS, e depois este script libera o aparelho
termux-wake-lock 2>/dev/null
MYMSS_DRIVE=1 node --disable-warning=ExperimentalWarning server/index.js --abrir
# 3 = já estava aberto em outra janela, que continua precisando do aparelho acordado
[ \$? -eq 3 ] || termux-wake-unlock 2>/dev/null
FIM
  chmod 700 "$PREFIX/bin/mymss"
  echo
  echo "Pronto! Para abrir, digite:  mymss"
}
main "$@" </dev/null
