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

// фейковый размер контекста на сессию — чтобы проверять плашку и /compact
const os = require('os');
const path = require('path');
const ctxFile = path.join(os.tmpdir(), 'mock-ctx-' + session.replace(/[^a-z0-9-]/gi, ''));
let ctx = +(fs.existsSync(ctxFile) ? fs.readFileSync(ctxFile, 'utf8') : 0) || 12000;
const saveCtx = () => fs.writeFileSync(ctxFile, String(ctx));
const usage = () => ({ input_tokens: 4, cache_creation_input_tokens: 1500, cache_read_input_tokens: ctx, output_tokens: 300 });
const result = (text, t0) => (out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: Math.min(0.97, ctx / 120000), resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 } }),
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.18, resetsAt: Math.floor(Date.now() / 1000) + 4 * 86400 } }), out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session, duration_ms: Date.now() - t0, num_turns: 2, total_cost_usd: 0, modelUsage: { 'mock-model': { contextWindow: 200000 } } }));

async function streamText(text) {
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  for (const piece of text.match(/.{1,6}/gs)) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } } });
    await sleep(25);
  }
  ctx += 9000;
  out({ type: 'assistant', parent_tool_use_id: null, message: { model: 'mock-model', content: [{ type: 'text', text }], usage: usage() }, session_id: session });
}

async function main() {
  const t0 = Date.now();
  const cfg = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers.android;
  out({ type: 'system', subtype: 'init', session_id: session, model: (arg('--model') || 'mock-model') + (arg('--effort') ? ' · effort ' + arg('--effort') : '') + (arg('--agent') ? ' · agent ' + arg('--agent') : '') + (process.env.DISABLE_AUTO_COMPACT ? ' · no-autocompact' : ''), tools: ['Bash', 'mcp__android__android_shell'] });
  if (prompt.trim().startsWith('/compact')) {
    await sleep(600);
    out({ type: 'system', subtype: 'compact_boundary', session_id: session, compact_metadata: { trigger: 'manual', pre_tokens: ctx } });
    ctx = 7000; saveCtx();
    return result('', t0);
  }
  if (/агент/i.test(prompt)) {
    const task = 'toolu_task' + crypto.randomBytes(4).toString('hex');
    out({ type: 'assistant', parent_tool_use_id: null, message: { model: 'mock-model', content: [{ type: 'tool_use', id: task, name: 'Task', input: { description: 'Осмотреть файлы', subagent_type: 'general-purpose', prompt: 'Посмотри, что лежит в папке' } }], usage: usage() }, session_id: session });
    for (let k = 0; k < 3; k++) {
      const sub = 'toolu_sub' + k + crypto.randomBytes(3).toString('hex');
      await sleep(300);
      out({ type: 'assistant', parent_tool_use_id: task, message: { model: 'mock-model', content: [{ type: 'tool_use', id: sub, name: k === 1 ? 'Read' : 'Bash', input: k === 1 ? { file_path: '/root/notes.txt' } : { command: 'ls -la /root/' + k } }], usage: { input_tokens: 999999 } }, session_id: session });
      await sleep(300);
      out({ type: 'user', parent_tool_use_id: task, message: { content: [{ type: 'tool_result', tool_use_id: sub, content: 'вывод шага ' + k }] }, session_id: session });
    }
    out({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: task, content: [{ type: 'text', text: 'Агент: в папке 3 файла, ничего подозрительного.' }] }] }, session_id: session });
    ctx += 4000;
    await streamText('Субагент закончил: в папке 3 файла.');
    saveCtx();
    return result('Субагент закончил', t0);
  }
  await mcp(cfg, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mock', version: '0' } }, 1);
  await mcp(cfg, 'notifications/initialized', {});
  const list = await mcp(cfg, 'tools/list', {}, 2);

  const att = (prompt.match(/^- .*\(.*\)$/gm) || []);
  if (att.length) await streamText('Вижу вложения: ' + att.length + '\n\n' + att.join('\n'));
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
  ctx += 30000; saveCtx();
  result(answer, t0);
}
