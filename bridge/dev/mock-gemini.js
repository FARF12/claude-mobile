#!/usr/bin/env node
// Имитатор `gemini -o stream-json` для отладки моста. С --login — имитатор входа через Google.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const out = (o) => process.stdout.write(JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = path.join(process.env.GEMINI_CLI_HOME || '.', '.gemini');

if (argv.includes('--login')) {
  process.stdout.write('\nPlease visit the following URL to authorize the application:\n\nhttps://accounts.google.com/o/oauth2/v2/auth?client_id=mock&scope=openid&state=abc\n\nEnter the authorization code: ');
  process.stdin.on('data', (d) => {
    const code = d.toString().trim();
    if (code === 'bad') { process.stdout.write('\nError: invalid_grant\n'); process.exit(1); }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'oauth_creds.json'), JSON.stringify({ access_token: 'mock', refresh_token: 'mock' }));
    fs.writeFileSync(path.join(dir, 'google_accounts.json'), JSON.stringify({ active: 'user@example.com', old: [] }));
    process.stdout.write('\nготово\n');
    setInterval(() => {}, 1000); // как настоящий TUI: висит, пока мост не закроет
  });
  return;
}

let prompt = '';
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', async () => {
  const t0 = Date.now();
  const session = arg('--resume') || crypto.randomUUID();
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  out({ type: 'init', session_id: session, model: (arg('-m') || 'gemini-mock') + ' · ' + arg('--approval-mode') + ' · auth ' + cfg.security.auth.selectedType + (process.env.GEMINI_API_KEY ? ' · key' : '') });
  out({ type: 'message', role: 'user', content: prompt });
  for (const piece of `Это Gemini-имитатор. Вижу MCP: ${cfg.mcpServers.android.httpUrl}. `.match(/.{1,8}/gs)) {
    out({ type: 'message', role: 'assistant', content: piece, delta: true });
    await sleep(20);
  }
  // вызов MCP моста, как сделал бы Gemini
  const mcp = cfg.mcpServers.android;
  const call = async (method, params, id) => (await fetch(mcp.httpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', ...mcp.headers }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })).json();
  const list = await call('tools/list', {}, 1);
  const names = list.result.tools.map((x) => x.name).join(', ');
  const id = 'android_shell-' + Date.now();
  out({ type: 'tool_use', tool_name: 'android_shell', tool_id: id, parameters: { command: 'getprop ro.product.model' } });
  const r = await call('tools/call', { name: 'android_shell', arguments: { command: 'getprop ro.product.model' } }, 2);
  out({ type: 'tool_result', tool_id: id, status: r.result.isError ? 'error' : 'success', output: r.result.content[0].text });
  for (const piece of `Инструменты моста: ${names}. Готово.`.match(/.{1,8}/gs)) {
    out({ type: 'message', role: 'assistant', content: piece, delta: true });
    await sleep(20);
  }
  out({ type: 'result', status: 'success', stats: { total_tokens: 1234, input_tokens: 1000, output_tokens: 234, duration_ms: Date.now() - t0, tool_calls: 1 } });
});
