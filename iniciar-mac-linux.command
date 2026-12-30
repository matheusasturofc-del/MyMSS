#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then echo "Instale o Node.js em https://nodejs.org e abra este arquivo de novo."; exit 1; fi
[ -d node_modules ] || npm install --omit=dev || exit 1
exec node --disable-warning=ExperimentalWarning server/index.js --abrir
