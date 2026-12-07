// Antigravity CLI (agy) — движок Google с моделями подписки Google AI Pro / Ultra (Gemini 4 Neon, Carbon, Hydrogen…).
// Gemini CLI этих моделей не знает: Google отдаёт их подписчикам только через Antigravity.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

module.exports = function createAgy(ctx) {
  const { emit, which, getSettings, HOME, HOST, PORT, MCP_TOKEN, instructions, stripAnsi, shq } = ctx;
  // на телефоне agy живёт в обычном HOME (/root); на ПК при отладке — в отдельной папке, чтобы не трогать настоящий ~/.gemini
  const AGY_HOME = process.env.CM_AGY_HOME || HOME;
  const CFG = path.join(AGY_HOME, '.gemini');
  try { fs.mkdirSync(AGY_HOME, { recursive: true }); } catch {} // без папки spawn с этим cwd падает ENOENT

  // ---------- бинарник и окружение ----------
  function bin() {
    const p = getSettings().agyPath || 'agy';
    if (p.endsWith('.js')) return fs.existsSync(p) ? p : null;
    if (path.isAbsolute(p)) return fs.existsSync(p) ? p : null;
    return which(p) || ['/usr/local/bin/agy', path.join(AGY_HOME, '.local/bin/agy')].find((f) => fs.existsSync(f)) || null;
  }
  function env(extra) {
    const e = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k.startsWith('ANTHROPIC_') || k.startsWith('GEMINI_') || k.startsWith('GOOGLE_')) continue;
      if (k === 'CM_KEY' || k === 'CM_ANDROID_TOKEN') continue;
      // без D-Bus agy не лезет в системную связку ключей и хранит вход в файле — в Ubuntu под proot связки нет
      if (k === 'DBUS_SESSION_BUS_ADDRESS') continue;
      e[k] = v;
    }
    if (process.env.CM_AGY_HOME) { e.HOME = AGY_HOME; e.USERPROFILE = AGY_HOME; }
    e.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'; // обновляем сами кнопкой «Обновить», а не фоном
    e.CLAUDE_MOBILE = '1';
    return Object.assign(e, extra || {});
  }
  function spawnAgy(args, opts = {}) {
    const b = bin();
    if (!b) throw new Error('Antigravity CLI не установлен');
    const o = { cwd: opts.cwd || AGY_HOME, env: opts.env || env(), windowsHide: true };
    if (b.endsWith('.js')) return spawn(process.execPath, [b, ...args], o);
    return spawn(b, args, o);
  }
  function runOnce(args, ms = 30000) {
    return new Promise((resolve) => {
      let out = '';
      let p;
      try { p = spawnAgy(args); } catch (e) { return resolve({ code: -1, out: e.message }); }
      p.stdout.on('data', (d) => { out = (out + d).slice(-40000); });
      p.stderr.on('data', (d) => { out = (out + d).slice(-40000); });
      p.stdin.end();
      const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, ms);
      p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: out + e.message }); });
      p.on('close', (code) => { clearTimeout(t); resolve({ code, out: stripAnsi(out) }); });
    });
  }

  // MCP моста и общие инструкции — в конфиг agy
  function writeConfig() {
    const dir = path.join(CFG, 'config');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f = path.join(dir, 'mcp_config.json');
    let cur = {};
    try { cur = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch {}
    cur.mcpServers = cur.mcpServers || {};
    cur.mcpServers.android = {
      disabled: false,
      serverUrl: `http://${HOST}:${PORT}/mcp`,
      headers: { Authorization: `Bearer ${MCP_TOKEN}`, 'X-CM-Run': 'agy' },
      timeoutSeconds: 900,
    };
    fs.writeFileSync(f, JSON.stringify(cur, null, 2), { mode: 0o600 });
    try { fs.writeFileSync(path.join(CFG, 'GEMINI.md'), instructions()); } catch {}
  }

  // ---------- вход, модели, лимиты ----------
  const auth = { signedIn: null, checkedAt: 0, models: null };
  const FALLBACK_MODELS = [
    ['gemini-4-neon-xhigh', 'Gemini 4 Neon (XHigh)'], ['gemini-4-neon-high', 'Gemini 4 Neon (High)'],
    ['gemini-4-neon-medium', 'Gemini 4 Neon (Medium)'], ['gemini-4-neon-low', 'Gemini 4 Neon (Low)'],
    ['gemini-4-carbon-high', 'Gemini 4 Carbon (High)'], ['gemini-4-carbon-medium', 'Gemini 4 Carbon (Medium)'], ['gemini-4-carbon-low', 'Gemini 4 Carbon (Low)'],
    ['gemini-4-hydrogen-xhigh', 'Gemini 4 Hydrogen (XHigh)'], ['gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)'],
    ['gemini-4-hydrogen-medium', 'Gemini 4 Hydrogen (Medium)'], ['gemini-4-hydrogen-low', 'Gemini 4 Hydrogen (Low)'],
    ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'], ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'],
  ].map(([id, label]) => ({ id, label }));
  // вывод `agy models`: строки «slug  Название» или «slug (Название)»; шапки и пояснения пропускаем
  function parseModels(out) {
    const res = [];
    for (const raw of String(out).split('\n')) {
      const line = raw.replace(/^[\s>*•\-]+/, '').trimEnd();
      const m = line.match(/^([a-z0-9][a-z0-9._\-]*-[a-z0-9._\-]+)\s+(.+)$/i) || line.match(/^([a-z0-9][a-z0-9._\-]*-[a-z0-9._\-]+)$/i);
      if (!m || /^(name|model|slug)$/i.test(m[1])) continue;
      let label = (m[2] || '').trim().replace(/^[-—:|\s]+/, '');
      if (/^\(.*\)$/.test(label)) label = label.slice(1, -1);
      if (res.some((x) => x.id === m[1])) continue;
      res.push({ id: m[1], label: label || m[1] });
    }
    return res;
  }
  async function checkAuth() {
    if (!bin()) { auth.signedIn = null; return auth; }
    const r = await runOnce(['models'], 40000);
    auth.checkedAt = Date.now();
    if (/sign in|not signed|authenticat/i.test(r.out)) auth.signedIn = false;
    else {
      const list = parseModels(r.out);
      if (r.code === 0 && list.length) { auth.signedIn = true; auth.models = list; }
      else if (r.code === 0) auth.signedIn = true;
    }
    emit('agy', publicState());
    return auth;
  }
  async function models(refresh) {
    if (refresh || !auth.models || Date.now() - auth.checkedAt > 10 * 60 * 1000) await checkAuth();
    return { signedIn: auth.signedIn, live: !!auth.models, models: auth.models || FALLBACK_MODELS };
  }
  async function usage() {
    const r = await runOnce(['usage'], 40000);
    return { ok: r.code === 0 && !/sign in/i.test(r.out), text: r.out.trim().slice(0, 4000) };
  }

  // вход через Google: интерактивный agy в псевдотерминале. Переменные SSH включают режим «ссылка + код»
  // (иначе agy ждёт возврата браузера на свой адрес). Успех проверяем `agy models`, а не по тексту экрана.
  let L = null;
  const screen = () => (L ? stripAnsi(L.raw).replace(/[─━│┃╭╮╰╯▀▄█]+/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(-1400) : '');
  function loginPublic() {
    if (!L) return { state: 'idle', url: '' };
    return { state: L.state, url: L.url, error: L.error || '', screen: L.state === 'stuck' || L.state === 'error' ? screen() : '' };
  }
  function pub() { emit('agy', publicState()); }
  function write(s) { try { L && L.proc.stdin.write(s); } catch {} }
  function startLogin() {
    if (L && !L.done) return;
    const b = bin();
    if (!b) throw new Error('Antigravity CLI не установлен');
    writeConfig();
    const e = env({ SSH_CONNECTION: '127.0.0.1 50000 127.0.0.1 22', SSH_CLIENT: '127.0.0.1 50000 22', SSH_TTY: '/dev/pts/0', TERM: 'xterm-256color', COLUMNS: '250', LINES: '50' });
    let proc;
    if (b.endsWith('.js')) proc = spawn(process.execPath, [b], { cwd: AGY_HOME, env: e, windowsHide: true });
    else {
      const script = which('script');
      if (!script) throw new Error('нет команды script (util-linux) — без неё вход не сделать');
      proc = spawn(script, ['-q', '-e', '-c', `stty cols 250 rows 50 2>/dev/null; exec ${shq(b)}`, '/dev/null'], { cwd: AGY_HOME, env: e });
    }
    const me = L = { proc, state: 'starting', url: '', raw: '', picked: false, done: false, error: '' };
    const onData = (d) => {
      me.raw = (me.raw + d.toString()).slice(-30000);
      const txt = stripAnsi(me.raw);
      // неверный код: agy пишет «Got an error: … Press any key to go back» — показываем причину, возвращаемся и берём новую ссылку
      const bad = (me.state === 'checking' || me.state === 'stuck') && txt.match(/Got an error:\s*([^\n]*)/);
      if (bad) {
        me.error = bad[1].replace(/\s+/g, ' ').trim().slice(0, 300) || 'код не подошёл';
        me.raw = ''; me.url = ''; me.picked = false; me.state = 'starting';
        clearInterval(me.poll);
        setTimeout(() => write('\r'), 500);
        pub();
        return;
      }
      if (!me.picked && /Select login method/i.test(txt)) { me.picked = true; setTimeout(() => write('\r'), 400); }
      if (!me.url) {
        const m = me.raw.match(/https:\/\/accounts\.google\.com\/[^\s\x07\x1b"'<>]+(?=[\s\x07\x1b"'<>])/);
        if (m) { me.url = m[0]; me.state = 'need-code'; pub(); }
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.stdin.on('error', () => {});
    const killTimer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 15 * 60 * 1000);
    proc.on('error', (err) => { me.raw += '\n' + err.message; });
    proc.on('close', async () => {
      clearTimeout(killTimer);
      clearInterval(me.poll);
      me.done = true;
      if (me.state !== 'ok') {
        await checkAuth();
        if (auth.signedIn) me.state = 'ok';
        else { me.state = 'error'; me.error = me.error || 'Antigravity CLI закрылся до входа'; }
      }
      pub();
    });
    pub();
  }
  function sendCode(code) {
    if (!L || L.done) throw new Error('вход не начат — нажми «Войти через Google»');
    write(code);
    setTimeout(() => write('\r'), 250);
    L.state = 'checking';
    L.error = '';
    L.sentAt = Date.now();
    clearInterval(L.poll);
    const me = L;
    let busy = false;
    me.poll = setInterval(async () => {
      if (me.done || busy) return;
      busy = true;
      const a = await checkAuth();
      busy = false;
      if (me.done) return;
      if (a.signedIn) {
        me.state = 'ok';
        clearInterval(me.poll);
        pub();
        setTimeout(() => { try { me.proc.kill('SIGTERM'); } catch {} setTimeout(() => { try { me.proc.kill('SIGKILL'); } catch {} }, 3000); }, 1000);
      } else if (me.state === 'checking' && Date.now() - me.sentAt > 25000) {
        me.state = 'stuck'; // что-то пошло не так или agy ждёт ещё шаг — показываем экран и даём кнопки
        pub();
      }
    }, 3000);
    pub();
  }
  const KEYS = { enter: '\r', up: '\x1b[A', down: '\x1b[B', esc: '\x1b', tab: '\t', y: 'y', n: 'n', 1: '1', 2: '2' };
  function sendKey(k) {
    if (!L || L.done) throw new Error('вход не начат');
    if (!(k in KEYS)) throw new Error('неизвестная клавиша');
    write(KEYS[k]);
    setTimeout(pub, 600);
  }
  function cancelLogin() { if (L && !L.done) { try { L.proc.kill('SIGKILL'); } catch {} } }
  // выйти: agy хранит вход в файлах под ~/.gemini (связки ключей нет). Точное имя файла не документировано — ищем по виду
  function walk(dir, depth, out) {
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const d of list) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { if (depth > 0 && !/^(conversations|cache|brain|plugins|updater)$/.test(d.name)) walk(p, depth - 1, out); }
      else if (/^(auth\.json|authstore\.enc|.*oauth.*\.json|.*token.*\.json|credentials?\.json|.*\.keyring-marker)$/i.test(d.name) && !/^mcp_oauth_tokens\.json$/i.test(d.name)) out.push(p);
    }
    return out;
  }
  async function logout() {
    cancelLogin();
    const files = [...walk(CFG, 4, []), ...walk(path.join(AGY_HOME, '.config'), 3, []).filter((f) => /antigravity|agy/i.test(f))];
    for (const f of files) { try { fs.rmSync(f, { force: true }); } catch {} }
    await checkAuth();
    return { removed: files.length, signedIn: auth.signedIn };
  }

  // ---------- установка ----------
  let inst = null;
  function install() {
    if (inst) return;
    const script = process.env.CM_AGY_INSTALL || path.join(__dirname, 'install-agy.sh');
    if (!fs.existsSync(script)) throw new Error('нет скрипта установки ' + script);
    const proc = script.endsWith('.js')
      ? spawn(process.execPath, [script], { cwd: AGY_HOME, env: env(), windowsHide: true })
      : spawn('bash', [script], { cwd: AGY_HOME, env: env() });
    inst = proc;
    const out = (d) => emit('agy-install', { data: stripAnsi(d.toString()) });
    proc.stdout.on('data', out);
    proc.stderr.on('data', out);
    proc.on('error', (e) => emit('agy-install', { data: e.message + '\n' }));
    proc.on('close', async (code) => {
      inst = null;
      emit('agy-install-done', { code });
      if (code === 0) { writeConfig(); await checkAuth(); } else pub();
    });
    pub();
  }

  // ---------- запуск ответа ----------
  const MODE = { acceptEdits: 'accept-edits', auto: 'auto', plan: 'plan' };
  function runArgs(chat, prompt) {
    const s = getSettings();
    const args = ['--output-format', 'stream-json'];
    if (s.agyModel) args.push('--model', s.agyModel);
    const mode = s.permissionMode;
    if (mode === 'bypassPermissions') args.push('--dangerously-skip-permissions');
    else {
      if (MODE[mode]) args.push('--mode', MODE[mode]);
      // инструменты телефона agy вызывает без своего вопроса — спрашивает сам мост, карточкой в приложении
      if (mode !== 'plan' && mode !== 'dontAsk') args.push('--settings', JSON.stringify({ permissions: { allow: ['mcp(android/*)'] } }));
    }
    if (chat.agySessionId) args.push('--conversation', chat.agySessionId);
    args.push('--print=' + prompt);
    return args;
  }
  // нужен ли вопрос пользователю перед инструментом телефона (agy сам спросить в приложении не может)
  function mcpPolicy(tool) {
    const mode = getSettings().permissionMode;
    if (mode === 'bypassPermissions') return 'allow';
    if (mode === 'plan' || mode === 'dontAsk') return 'deny';
    if (mode === 'auto') return tool === 'android_shell' ? 'ask' : 'allow';
    return 'ask';
  }
  function hint(msg) {
    const m = String(msg || '');
    if (/location is not supported|not supported in your (country|region)|unsupported_country|FAILED_PRECONDITION.*location/i.test(m)) return m + '\nGoogle не обслуживает эту сеть/регион: включи VPN на телефоне.';
    if (/RESOURCE_EXHAUSTED|quota|rate limit|429/i.test(m)) return m + '\nЛимит подписки на сейчас исчерпан — подожди или выбери другую модель.';
    if (/authenticat|sign in|log ?in|UNAUTHENTICATED|401/i.test(m)) return m + '\nВойди заново: меню «Токен» → Google.';
    if (/unknown model|model .*not (found|available)|invalid model/i.test(m)) return m + '\nЭтой модели нет на твоём аккаунте — выбери другую в списке моделей.';
    return m;
  }
  function status() {
    if (!bin()) return { ok: false, detail: 'Antigravity CLI не установлен — меню «Токен» → Google → «Установить»' };
    if (auth.signedIn === false) return { ok: false, detail: 'Нет входа в Google — меню «Токен» → Google → «Войти через Google»' };
    return { ok: true, detail: bin() };
  }
  function publicState() {
    return { installed: !!bin(), installing: !!inst, signedIn: auth.signedIn, login: loginPublic(), models: auth.models || FALLBACK_MODELS, modelsLive: !!auth.models };
  }

  if (bin()) setTimeout(() => { writeConfig(); checkAuth().catch(() => {}); }, 1500);
  return { bin, env, spawnAgy, writeConfig, runArgs, mcpPolicy, hint, status, publicState, models, usage, install, startLogin, sendCode, sendKey, cancelLogin, logout, checkAuth };
};
