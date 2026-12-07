#!/bin/bash
# Ставит официальный Gemini CLI (@google/gemini-cli) в Ubuntu приложения.
# Ему нужен Node.js 20+, а в Ubuntu 24.04 — 18, поэтому при необходимости кладём Node 22 с nodejs.org в /opt/node.
set -e
export DEBIAN_FRONTEND=noninteractive

major() { node -e 'console.log(process.versions.node.split(".")[0])' 2>/dev/null || echo 0; }

if [ "$(major)" -lt 20 ] || ! command -v npm >/dev/null; then
  case "$(uname -m)" in
    aarch64|arm64) A=arm64 ;;
    x86_64) A=x64 ;;
    *) echo "Нет сборки Node.js для $(uname -m)"; exit 1 ;;
  esac
  BASE=https://nodejs.org/dist/latest-v22.x
  echo "→ Node.js 22 для $A с nodejs.org"
  LINE=$(curl -fsSL --retry 2 "$BASE/SHASUMS256.txt" | grep -E " node-v22\.[0-9.]+-linux-$A\.tar\.xz$" | head -1)
  [ -n "$LINE" ] || { echo "Не нашёл Node.js 22 в списке nodejs.org"; exit 1; }
  SUM=${LINE%% *}
  NAME=${LINE##* }
  curl -fL --retry 2 --progress-bar "$BASE/$NAME" -o "/tmp/$NAME"
  echo "$SUM  /tmp/$NAME" | sha256sum -c - >/dev/null || { rm -f "/tmp/$NAME"; echo "Контрольная сумма Node.js не совпала"; exit 1; }
  rm -rf /opt/node.new && mkdir -p /opt/node.new
  tar -xJf "/tmp/$NAME" -C /opt/node.new --strip-components=1
  rm -f "/tmp/$NAME"
  rm -rf /opt/node && mv /opt/node.new /opt/node
  for b in node npm npx corepack; do ln -sf "/opt/node/bin/$b" "/usr/local/bin/$b"; done
  hash -r
  echo "Node.js $(node --version)"
fi

echo "→ npm install -g @google/gemini-cli (это пара минут)"
npm install -g --no-fund --no-audit --loglevel=error @google/gemini-cli
PREFIX=$(npm prefix -g)
[ -x "$PREFIX/bin/gemini" ] && [ "$PREFIX/bin" != "/usr/local/bin" ] && ln -sf "$PREFIX/bin/gemini" /usr/local/bin/gemini
echo "Gemini CLI $(gemini --version)"
