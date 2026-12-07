#!/bin/bash
# Установка/обновление официального Claude Code внутри Ubuntu приложения.
# 1) официальный установщик claude.ai/install.sh;
# 2) если claude.ai отсюда недоступен (вместо скрипта приходит HTML — например, из-за региона),
#    тот же официальный бинарник из npm-пакета @anthropic-ai/claude-code-<платформа> со сверкой sha512.
# Аргумент "update" — обновить уже стоящий.
set -e
mkdir -p /root/.local/bin
BIN=/root/.local/bin/claude

official() {
  rm -f /tmp/cc-install.sh
  curl -fsSL --retry 2 https://claude.ai/install.sh -o /tmp/cc-install.sh || return 1
  if ! head -1 /tmp/cc-install.sh | grep -q '^#!'; then
    echo "claude.ai вернул не скрипт, а веб-страницу — похоже, сайт недоступен из этой сети (регион?)."
    return 1
  fi
  bash /tmp/cc-install.sh
}

sha512_b64() {
  python3 -c 'import hashlib,base64,sys; h=hashlib.sha512(); f=open(sys.argv[1],"rb")
for c in iter(lambda: f.read(1<<20), b""): h.update(c)
print(base64.b64encode(h.digest()).decode())' "$1"
}

from_npm() {
  case "$(uname -m)" in
    aarch64|arm64) P=linux-arm64 ;;
    x86_64|amd64) P=linux-x64 ;;
    *) echo "архитектура $(uname -m) не поддерживается"; return 1 ;;
  esac
  META=$(curl -fsSL --retry 3 "https://registry.npmjs.org/@anthropic-ai/claude-code-$P/latest")
  field() { printf '%s' "$META" | python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
  V=$(field 'd["version"]')
  INTEGRITY=$(field 'd["dist"]["integrity"]')
  URL=$(field 'd["dist"]["tarball"]')
  echo "Claude Code $V ($P) из npm-пакета Anthropic, ~100 МБ…"
  TGZ=/tmp/claude-$P-$V.tgz
  curl -fL --retry 3 -o "$TGZ" "$URL"
  if [ "sha512-$(sha512_b64 "$TGZ")" != "$INTEGRITY" ]; then
    echo "хеш не совпал — файл повреждён"; rm -f "$TGZ"; return 1
  fi
  D=/root/.local/share/claude-npm/$V
  rm -rf "$D"; mkdir -p "$D"
  tar xzf "$TGZ" -C "$D" --strip-components=1
  rm -f "$TGZ"
  chmod +x "$D/claude"
  ln -sfn "$D/claude" "$BIN"
  for old in /root/.local/share/claude-npm/*; do [ "$old" = "$D" ] || rm -rf "$old"; done
}

# поставленный через официальный установщик умеет обновляться сам
if [ "$1" = "update" ] && [ -x "$BIN" ] && ! readlink "$BIN" | grep -q claude-npm; then
  if "$BIN" update; then "$BIN" --version; exit 0; fi
fi

official || { echo "→ запасной путь: npm"; from_npm; }
"$BIN" --version
