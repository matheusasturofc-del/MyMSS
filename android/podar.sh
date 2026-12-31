#!/bin/bash
# Tira das dependências o que o aplicativo nunca abre (documentação, testes, versões para navegador).
set -euo pipefail
cd "$1"
rm -rf @img/sharp-l* .bin
find . -type f \( -name '*.map' -o -name '*.md' -o -name '*.ts' -o -name '*.mts' -o -name '*.cts' -o -name '*.cc' -o -name '*.h' -o -name '*.flow' \) -delete
find . -type d \( -name test -o -name tests -o -name __tests__ -o -name docs -o -name example -o -name examples -o -name .github \) -prune -exec rm -rf {} +
rm -rf protobufjs/dist pngjs/browser.js protococktail/data/*.json protococktail/data/abprops.js protococktail/data/wam.js lottie-web/build/player/{cjs,esm}
find lottie-web -type f ! -name 'lottie_light.min.js' ! -name package.json ! -name 'LICENSE*' -delete
find libphonenumber-js -type f \( -name '*.json' -o -path '*/bundle/*' \) ! -name package.json ! -name 'libphonenumber-max.js' -delete
find @fontsource-variable/figtree/files -type f ! -name 'figtree-latin-wght-normal.woff2' -delete
find . -type d -empty -delete
