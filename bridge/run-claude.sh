#!/data/data/com.termux/files/usr/bin/bash
# Запуск официального Claude Code внутри proot-distro.
# run-claude.sh <дистрибутив> <рабочая папка в base64> <аргументы claude...>
# Аргументы от моста — без пробелов и кавычек, поэтому их можно отдавать как есть.
distro="$1"; cwd_b64="$2"; shift 2
exec proot-distro login "$distro" --termux-home --shared-tmp -- \
  /bin/bash /root/.claude-mobile/inner.sh "$cwd_b64" "$@"
