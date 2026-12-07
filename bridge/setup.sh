#!/data/data/com.termux/files/usr/bin/bash
# Claude Mobile — установка в Termux.
# Обычно запускается командой из приложения:
#   curl -fsSo $PREFIX/tmp/cm-setup.sh http://127.0.0.1:8766/setup.sh && bash $PREFIX/tmp/cm-setup.sh
# Можно и из папки с файлами моста:  bash path/to/bridge/setup.sh
set -e
DEST="$HOME/claude-mobile"
DISTRO="${CM_DISTRO:-ubuntu}"
URL="${CM_SRC_URL:-http://127.0.0.1:8766}"

say() { printf '\n\033[1;33m== %s\033[0m\n' "$*"; }

if [ -z "$PREFIX" ] || [ ! -d "$PREFIX" ]; then
  echo "Это нужно запускать в Termux." >&2; exit 1
fi

SRC="$(cd "$(dirname "$0")" && pwd)"
if [ ! -f "$SRC/server.js" ]; then
  say "0/6 Забираю файлы моста из приложения Claude Mobile"
  SRC="$(mktemp -d "${TMPDIR:-$PREFIX/tmp}/cm-src.XXXXXX")"
  if ! curl -fsS "$URL/manifest.txt" -o "$SRC/manifest.txt"; then
    echo "Не достучался до приложения на $URL. Открой Claude Mobile (экран установки) и повтори." >&2
    exit 1
  fi
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    case "$f" in *..*) continue ;; esac
    mkdir -p "$SRC/$(dirname "$f")"
    curl -fsS "$URL/$f" -o "$SRC/$f"
  done < "$SRC/manifest.txt"
  echo "файлов: $(wc -l < "$SRC/manifest.txt")"
fi

say "1/6 Пакеты Termux (node, proot-distro, termux-api)"
pkg update -y || true
pkg install -y nodejs-lts proot-distro termux-api coreutils curl

say "2/6 Копирую мост в $DEST"
mkdir -p "$DEST/web" "$HOME/.claude-mobile" "$HOME/.claude/skills/android"
chmod 700 "$HOME/.claude-mobile"
cp -f "$SRC/server.js" "$SRC/run-claude.sh" "$DEST/"
cp -f "$SRC"/web/* "$DEST/web/"
cp -f "$SRC/inner.sh" "$HOME/.claude-mobile/inner.sh"
cp -f "$SRC/skill/SKILL.md" "$HOME/.claude/skills/android/SKILL.md"
chmod +x "$DEST/run-claude.sh"

cat > "$PREFIX/bin/claude-mobile" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
# держим процессор, пока работает мост
termux-wake-lock >/dev/null 2>&1 || true
exec node "$DEST/server.js" --open "\$@"
EOF
chmod +x "$PREFIX/bin/claude-mobile"

say "3/6 Разрешаю приложению запускать мост кнопкой"
mkdir -p "$HOME/.termux"
touch "$HOME/.termux/termux.properties"
if ! grep -q '^allow-external-apps' "$HOME/.termux/termux.properties"; then
  echo 'allow-external-apps = true' >> "$HOME/.termux/termux.properties"
fi
termux-reload-settings 2>/dev/null || true

say "4/6 Ubuntu в proot-distro (один раз, ~1–2 ГБ)"
if [ ! -d "$PREFIX/var/lib/proot-distro/installed-rootfs/$DISTRO" ]; then
  proot-distro install "$DISTRO"
else
  echo "уже установлен"
fi

say "5/6 Официальный Claude Code внутри Ubuntu"
proot-distro login "$DISTRO" --termux-home -- /bin/bash -c '
  set -e
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y curl ca-certificates git ripgrep python3 less procps
  if [ ! -x "$HOME/.local/bin/claude" ]; then
    curl -fsSL https://claude.ai/install.sh | bash
  else
    "$HOME/.local/bin/claude" update || true
  fi
  "$HOME/.local/bin/claude" --version
'

say "6/6 Доступ к памяти телефона"
if [ ! -d "$HOME/storage" ]; then
  echo "Сейчас Android спросит доступ к файлам — разреши."
  termux-setup-storage || true
fi

cat <<'EOF'

Готово.
Запуск моста:   claude-mobile
Он сам откроет приложение Claude Mobile и привяжет его.
Токен вставляется в приложении: меню слева → «Токен».
Остановить мост: Ctrl+C в Termux.
EOF
