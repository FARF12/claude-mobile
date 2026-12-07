#!/usr/bin/env node
// Имитатор Antigravity CLI (agy) для отладки моста. Повторяет то, что видно у настоящего agy 1.5.25:
// без аргументов — экран входа (меню → ссылка → «authorization code»), `models`, `usage`, `-p/--print` со stream-json.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const argv = process.argv.slice(2);
const HOME = process.env.HOME || require('os').homedir();
const AUTH = path.join(HOME, '.gemini', 'antigravity-cli', 'auth.json'); // у имитатора; где хранит настоящий — не документировано
const signed = () => fs.existsSync(AUTH);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };

if (argv[0] === '--version') { console.log('1.5.25-mock'); process.exit(0); }
if (argv[0] === 'models') {
  console.log('Fetching available models...');
  if (!signed()) { console.log('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.'); process.exit(0); }
  for (const [id, l] of [['gemini-4-neon-xhigh', 'Gemini 4 Neon (XHigh)'], ['gemini-4-neon-high', 'Gemini 4 Neon (High)'], ['gemini-4-carbon-high', 'Gemini 4 Carbon (High)'],
    ['gemini-4-hydrogen-medium', 'Gemini 4 Hydrogen (Medium)'], ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'], ['claude-opus-5-5-thinking', 'Claude Opus 5.5 (Thinking)']]) console.log(`  ${id.padEnd(32)}${l}`);
  process.exit(0);
}
if (argv[0] === 'usage') {
  if (!signed()) { console.log('Error: Please sign in to view account usage.'); process.exit(0); }
  if (argv.includes('--json')) {
    const h = (n) => new Date(Date.now() + n * 36e5).toISOString();
    out({ groups: [
      { name: 'Gemini 4 Neon', limits: [{ window: '5 часов', remainingFraction: 0.77, resetTime: h(3.2) }, { window: 'Неделя', remainingFraction: 0.91, resetTime: h(98) }] },
      { name: 'Claude (Antigravity)', limits: [{ window: '5 часов', remainingFraction: 0.4, resetTime: h(1.5) }] },
    ] });
    process.exit(0);
  }
  console.log('Plan: Google AI Pro\nGemini 4 Neon: 23% of 5-hour limit used, resets in 3h 12m\nWeekly: 9% used');
  process.exit(0);
}

const printArg = argv.find((a) => a.startsWith('--print=')) ? argv.find((a) => a.startsWith('--print=')).slice(8) : arg('-p') || arg('--print');
if (printArg !== undefined) headless(printArg);
else interactive();

function interactive() {
  const w = (t) => process.stdout.write(t);
  w('\x1b[2J\x1b[H ▄▀▀▄\n Welcome to the Antigravity CLI. You are currently not signed in.\n\n Select login method:\n > 1. Google OAuth\n   2. Use a Google Cloud project\n\n↑/↓ Navigate · enter Select\n');
  let stage = 'menu', code = '';
  const url = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=mock&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid&state=' + crypto.randomBytes(6).toString('hex');
  process.stdin.on('data', (d) => {
    for (const ch of d.toString()) {
      if (stage === 'back') { stage = 'menu'; w('\x1b[2J\x1b[H Select login method:\n > 1. Google OAuth\n   2. Use a Google Cloud project\n'); continue; }
      if (stage === 'menu') {
        if (ch === '\r') {
          stage = 'code';
          w(`\x1b[2J\x1b[H Copy and paste the URL or click on the link below:\n ─────\n \x1b]8;;${url}\x07→ Click here to authenticate\x1b]8;;\x07\n ─────\n\n After authenticating, copy the code displayed in the browser and paste it below:\n\n authorization code...\n`);
        }
      } else if (stage === 'code') {
        if (ch === '\r') {
          if (code.trim() === 'bad') { w('\n ⣷ Signing in...\n Got an error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."\n Press any key to go back.\n'); code = ''; stage = 'back'; continue; }
          fs.mkdirSync(path.dirname(AUTH), { recursive: true });
          fs.writeFileSync(AUTH, JSON.stringify({ mock: true, account: 'user@example.com' }));
          stage = 'done';
          w('\x1b[2J\x1b[H Signed in as user@example.com\n\n > ');
        } else code += ch;
      }
    }
  });
  setInterval(() => {}, 1000); // как настоящий TUI — висит, пока не закроют
}

async function headless(prompt) {
  const t0 = Date.now();
  const conv = arg('--conversation') || crypto.randomUUID();
  if (!signed()) {
    process.stderr.write("Error: authentication required. Run 'agy' to log in, then retry.\n");
    out({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'authentication failed or timed out', duration_seconds: 0, num_turns: 0, usage: {} } });
    process.exit(1);
  }
  const model = arg('--model') || 'gemini-4-hydrogen-medium';
  const convFile = path.join(HOME, '.gemini', 'mock-conv-' + conv.replace(/[^a-z0-9-]/gi, '') + '.json');
  let ctxTok = 0; try { ctxTok = JSON.parse(fs.readFileSync(convFile, 'utf8')).tok; } catch {}
  const saveCtx = (n) => { fs.mkdirSync(path.dirname(convFile), { recursive: true }); fs.writeFileSync(convFile, JSON.stringify({ tok: n })); };
  const usage = () => ({ input_tokens: ctxTok, output_tokens: 120, thinking_tokens: 40, cache_read_tokens: Math.round(ctxTok * 0.8), total_tokens: ctxTok + 120 });
  const say = async (idx, text) => {
    for (const piece of text.match(/.{1,7}/gs)) { out({ event: 'step_update', step_update: { conversation_id: conv, step_index: idx, state: 'ACTIVE', step_type: 'agent_response', text_delta: piece } }); await sleep(20); }
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: idx, state: 'DONE', step_type: 'agent_response', usage: usage() } });
  };
  if (/^\/compact\b/.test(prompt)) {
    out({ event: 'init', conversation_id: conv, init: { cwd: process.cwd(), tools: [], permission_mode: 'request-review', model } });
    await sleep(400);
    const before = ctxTok;
    out({ event: 'step_update', step_update: { conversation_id: conv, step_index: 0, state: 'DONE', step_type: 'checkpoint', duration_seconds: 0.4, usage: { input_tokens: before, output_tokens: 900, total_tokens: before + 900 } } });
    ctxTok = 6000;
    saveCtx(ctxTok);
    const rest = prompt.replace(/^\/compact\s*/, '');
    if (rest) await say(1, `После сжатия отвечаю: «${rest.slice(0, 60)}».`);
    out({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: rest ? 'ok' : 'Conversation compacted', duration_seconds: 0.5, num_turns: 1, usage: { input_tokens: before, output_tokens: 900, total_tokens: before + 900 } } });
    return;
  }
  // каждый ответ имитатора добавляет к беседе CM_MOCK_GROW токенов (по умолчанию 40k)
  ctxTok += +(process.env.CM_MOCK_GROW || 40000);
  saveCtx(ctxTok);
  const skip = argv.includes('--dangerously-skip-permissions');
  const settings = arg('--settings') ? JSON.parse(arg('--settings')) : {};
  const mcpAllowed = skip || ((settings.permissions || {}).allow || []).some((r) => /^mcp\(android\//.test(r));
  out({ event: 'init', init: { cwd: process.cwd(), tools: ['run_command', 'write_file', 'mcp(android/android_shell)'], permission_mode: skip ? 'always-proceed' : 'request-review', model } });
  out({ event: 'step_update', step_update: { conversation_id: conv, step_index: 0, state: 'DONE', step_type: 'user_input' } });
  await say(1, `Это Antigravity-имитатор (${model}, режим ${arg('--mode') || (skip ? 'skip' : 'default')}). Получил: «${prompt.slice(0, 60)}». `);
  const params = { command: 'getprop ro.product.model' };
  out({ event: 'step_update', step_update: { conversation_id: conv, step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'mcp(android/android_shell)', tool_info: { name: 'android_shell', parameters: params } } });
  let output, error;
  if (!mcpAllowed) error = { type: 'permission', message: 'requires review (soft-denied in print mode)' };
  else {
    const cfg = JSON.parse(fs.readFileSync(path.join(HOME, '.gemini', 'config', 'mcp_config.json'), 'utf8')).mcpServers.android;
    const r = await (await fetch(cfg.serverUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', ...cfg.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'android_shell', arguments: params } }) })).json();
    if (r.result.isError) error = { type: 'tool', message: r.result.content[0].text }; else output = r.result.content[0].text;
  }
  out({ event: 'step_update', step_update: { conversation_id: conv, step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'mcp(android/android_shell)', tool_info: { name: 'android_shell', parameters: params, output, error } } });
  await say(3, error ? 'Команду выполнить не дали.' : 'Готово, команда отработала.');
  out({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: 'Готово', duration_seconds: (Date.now() - t0) / 1000, num_turns: 1, usage: { input_tokens: 900, output_tokens: 120, total_tokens: 1020 } } });
}
