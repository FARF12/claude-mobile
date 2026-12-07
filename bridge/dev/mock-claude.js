#!/usr/bin/env node
// Имитатор `claude -p --output-format stream-json` для отладки моста без входа в Claude.
// Читает промпт из stdin, просит разрешение через MCP моста, зовёт android_shell, стримит текст.
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const session = arg('--resume') || crypto.randomUUID();

let prompt = '';
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', main);

async function mcp(cfg, method, params, id) {
  const r = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...cfg.headers }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  return r.status === 202 ? null : r.json();
}

async function streamText(text) {
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  for (const piece of text.match(/.{1,6}/gs)) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } } });
    await sleep(25);
  }
  out({ type: 'assistant', message: { content: [{ type: 'text', text }] }, session_id: session });
}

async function main() {
  const t0 = Date.now();
  const cfg = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers.android;
  out({ type: 'system', subtype: 'init', session_id: session, model: (arg('--model') || 'mock-model') + (arg('--effort') ? ' · effort ' + arg('--effort') : ''), tools: ['Bash', 'mcp__android__android_shell'] });
  await mcp(cfg, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mock', version: '0' } }, 1);
  await mcp(cfg, 'notifications/initialized', {});
  const list = await mcp(cfg, 'tools/list', {}, 2);

  await streamText(`Получил: «${prompt.trim().slice(0, 80)}». Инструментов у моста: **${list.result.tools.length}**. Сейчас выполню команду.`);

  const toolId = 'toolu_' + crypto.randomBytes(6).toString('hex');
  const input = { command: 'echo privet && uname -a 2>/dev/null || ver' };
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: toolId, name: 'mcp__android__android_shell', input: {} } } });
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: toolId, name: 'mcp__android__android_shell', input }] }, session_id: session });

  const perm = await mcp(cfg, 'tools/call', { name: 'approve', arguments: { tool_name: 'mcp__android__android_shell', input, tool_use_id: toolId } }, 3);
  const decision = JSON.parse(perm.result.content[0].text);
  let resultText, isErr = false;
  if (decision.behavior === 'allow') {
    const r = await mcp(cfg, 'tools/call', { name: 'android_shell', arguments: decision.updatedInput }, 4);
    resultText = r.result.content[0].text; isErr = !!r.result.isError;
  } else {
    resultText = 'Отклонено: ' + decision.message; isErr = true;
  }
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolId, content: [{ type: 'text', text: resultText }], is_error: isErr }] }, session_id: session });

  const answer = decision.behavior === 'allow'
    ? 'Готово. Вот что вернулось:\n\n```text\n' + resultText.split('\n').slice(0, 6).join('\n') + '\n```\n\n| Проверка | Итог |\n|---|---|\n| MCP | работает |\n| Разрешение | получено |\n\n- пункт списка\n- ещё `код` и [ссылка](https://example.com)'
    : 'Ок, не выполняю — ты отклонил запрос.';
  await streamText(answer);
  out({ type: 'result', subtype: 'success', is_error: false, result: answer, session_id: session, duration_ms: Date.now() - t0, num_turns: 2, total_cost_usd: 0 });
}
