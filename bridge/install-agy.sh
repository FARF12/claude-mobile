#!/bin/bash
# Ставит официальный Antigravity CLI (agy) — так Google отдаёт подписчикам AI Pro / Ultra модели Gemini 4.
# Делает то же, что https://antigravity.google/cli/install.sh, но кладёт бинарник в /usr/local/bin
# и не правит профили оболочки. Сборка нативная (glibc), Node.js не нужен.
set -e
case "$(uname -m)" in
  aarch64|arm64) A=arm64 ;;
  x86_64|amd64) A=amd64 ;;
  *) echo "Нет сборки Antigravity CLI для $(uname -m)"; exit 1 ;;
esac
P=linux_$A
if ls /lib/libc.musl-*.so.1 >/dev/null 2>&1 || (ldd /bin/ls 2>&1 | grep -qi musl); then P=${P}_musl; fi

BASE=https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests
echo "→ Antigravity CLI для $P"
M=$(curl -fsSL --retry 2 "$BASE/$P.json")
field() { printf '%s' "$M" | grep -o "\"$1\": *\"[^\"]*\"" | head -1 | cut -d'"' -f4; }
VER=$(field version); URL=$(field url); SUM=$(field sha512)
[ -n "$URL" ] && [ -n "$SUM" ] || { echo "Не разобрал манифест загрузки"; exit 1; }
case "$URL" in https://storage.googleapis.com/*|https://dl.google.com/*|https://*.google.com/*) ;; *) echo "Неожиданный адрес загрузки: $URL"; exit 1 ;; esac
echo "→ версия $VER, загрузка…"

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
curl -fL --retry 2 --progress-bar "$URL" -o "$T/pkg"
echo "$SUM  $T/pkg" | sha512sum -c - >/dev/null || { echo "Контрольная сумма не совпала — файл не тот"; exit 1; }
case "$URL" in
  *.tar.gz) tar -xzf "$T/pkg" -C "$T"; F="$T/antigravity" ;;
  *) F="$T/pkg" ;;
esac
[ -f "$F" ] || { echo "В архиве нет antigravity"; exit 1; }
install -m 755 "$F" /usr/local/bin/agy.new
mv -f /usr/local/bin/agy.new /usr/local/bin/agy
echo "Antigravity CLI $(AGY_CLI_DISABLE_AUTO_UPDATE=true /usr/local/bin/agy --version)"
