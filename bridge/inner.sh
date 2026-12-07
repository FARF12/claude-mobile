#!/bin/bash
# Выполняется ВНУТРИ proot (Ubuntu). Домашняя папка Termux примонтирована в /root.
cwd="$(printf '%s' "$1" | base64 -d 2>/dev/null)"; shift
cd "$cwd" 2>/dev/null || cd "$HOME"

t="$(cat "$HOME/.claude-mobile/token" 2>/dev/null)"
case "$t" in
  "") ;;
  sk-ant-api*) export ANTHROPIC_API_KEY="$t" ;;
  *) export CLAUDE_CODE_OAUTH_TOKEN="$t" ;;
esac
unset t

export MCP_TOOL_TIMEOUT=900000
export CLAUDE_MOBILE=1
export PATH="$HOME/.local/bin:$PATH"
exec "$HOME/.local/bin/claude" "$@"
