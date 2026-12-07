#!/usr/bin/env node
// Claude Mobile — мост между Android-приложением и официальным Claude Code.
// Запускается в Termux (или на ПК для отладки), без зависимостей.
// Отдаёт веб-интерфейс, хранит чаты, запускает `claude -p` в режиме stream-json
// и поднимает маленький MCP-сервер: android_shell + запрос разрешений в интерфейс.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const VERSION = '0.1.0';
const HOST = '127.0.0.1';
const PORT = Number(process.env.CM_PORT || argValue('--port') || 8765);
const HOME = os.homedir();
const DATA = process.env.CM_HOME || argValue('--data') || path.join(HOME, '.claude-mobile');
const CHATS = path.join(DATA, 'chats');
const RUNS = path.join(DATA, 'run');
const WEB = path.join(__dirname, 'web');
// вложения из чата: лежат там, где их видит Claude Code (в Ubuntu приложения это /root/uploads)
const UPLOADS = process.env.CM_UPLOADS || path.join(HOME, 'uploads');
const UPLOAD_LIMIT = 300 * 1024 * 1024;
// встроенный режим: мост внутри Ubuntu (proot) в самом приложении, Android — через Java API
const EMBEDDED = process.env.CM_EMBEDDED === '1';
const ANDROID_API = process.env.CM_ANDROID_API || '';
const ANDROID_TOKEN = process.env.CM_ANDROID_TOKEN || '';
const IS_ANDROID = EMBEDDED || process.platform === 'android' || fs.existsSync('/system/build.prop');
const APP_COMPONENT = 'dev.claudemobile.app/.MainActivity';
// Termux home внутри proot-distro с --termux-home виден как /root
const TERMUX_HOME = '/data/data/com.termux/files/home';

// Gemini CLI живёт со своим домом (GEMINI_CLI_HOME): вход, настройки и GEMINI.md моста — отдельно от чужих
const GEM_HOME = path.join(DATA, 'gemini');
const GEM_DIR = path.join(GEM_HOME, '.gemini');
for (const d of [DATA, CHATS, RUNS, GEM_DIR]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

// ---------- хранилище ----------
function readJson(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return def; }
}
function writeJson(file, obj, mode) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), { mode: mode || 0o600 });
  fs.renameSync(tmp, file);
}
function secretFile(name) { return path.join(DATA, name); }

function loadKey() {
  // ключ задаёт приложение (служба Android) — так ему не нужно его откуда-то читать
  if (/^[a-f0-9]{32,}$/.test(process.env.CM_KEY || '')) return process.env.CM_KEY;
  const f = secretFile('key');
  let k = '';
  try { k = fs.readFileSync(f, 'utf8').trim(); } catch {}
  if (!/^[a-f0-9]{32,}$/.test(k)) {
    k = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(f, k, { mode: 0o600 });
  }
  return k;
}
const KEY = loadKey();
// отдельный токен для MCP: он лежит в конфиге, который видит агент, и даёт доступ только к /mcp
const MCP_TOKEN = crypto.randomBytes(24).toString('hex');

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_SETTINGS = {
  model: '',              // '' = модель по умолчанию у Claude Code
  effort: '',             // '' = как настроено в Claude Code; иначе low | medium | high | xhigh | max
  autoCompact: true,      // false = DISABLE_AUTO_COMPACT=1
  provider: 'claude',     // claude | agy (Antigravity, подписка Google) | gemini (Gemini CLI, ключ API) — кто отвечает в чатах
  agyModel: '',           // '' = как решит Antigravity CLI
  agyPath: process.env.CM_AGY || 'agy',
  geminiModel: '',        // '' = как решит Gemini CLI
  geminiPath: process.env.CM_GEMINI || 'gemini',
  permissionMode: 'manual',
  cwd: HOME,
  engine: 'auto',         // auto | proot | native
  claudePath: EMBEDDED ? (process.env.CM_CLAUDE || path.join(HOME, '.local/bin/claude')) : 'claude',
  distro: 'ubuntu',
};
let settings = { ...DEFAULT_SETTINGS, ...readJson(secretFile('settings.json'), {}) };
if (EMBEDDED) { settings.engine = 'native'; settings.claudePath = DEFAULT_SETTINGS.claudePath; }
function saveSettings() { writeJson(secretFile('settings.json'), settings); }

function readSecret(name) {
  try { return fs.readFileSync(secretFile(name), 'utf8').trim(); } catch { return ''; }
}
function readToken() {
  try { return fs.readFileSync(secretFile('token'), 'utf8').trim(); } catch { return ''; }
}
function tokenKind(t) {
  if (!t) return 'none';
  if (t.startsWith('sk-ant-oat')) return 'oauth';
  if (t.startsWith('sk-ant-api')) return 'apikey';
  return 'unknown';
}
function maskToken(t) {
  if (!t) return '';
  return t.slice(0, 12) + '…' + t.slice(-4);
}

// чаты: { id, title, created, updated, sessionId, messages: [...] }
const chatCache = new Map();
function chatFile(id) { return path.join(CHATS, id + '.json'); }
function validId(id) { return /^[a-z0-9-]{8,64}$/.test(id); }
function getChat(id) {
  if (!validId(id)) return null;
  if (chatCache.has(id)) return chatCache.get(id);
  const c = readJson(chatFile(id), null);
  if (c) chatCache.set(id, c);
  return c;
}
function saveChat(c) { c.updated = Date.now(); chatCache.set(c.id, c); writeJson(chatFile(c.id), c); }
function listChats() {
  const out = [];
  for (const f of fs.readdirSync(CHATS)) {
    if (!f.endsWith('.json')) continue;
    const c = getChat(f.slice(0, -5));
    if (c) out.push(summary(c));
  }
  return out.sort((a, b) => b.updated - a.updated);
}
function newChat(title) {
  const c = { id: crypto.randomUUID(), title: title || 'Новый чат', created: Date.now(), updated: Date.now(), sessionId: null, messages: [] };
  saveChat(c);
  return c;
}

// папки (как проекты в Claude Desktop): группа чатов со своей рабочей папкой
const FOLDERS_FILE = path.join(DATA, 'folders.json');
let folders = (readJson(FOLDERS_FILE, []) || []).filter((f) => f && f.id && f.name);
function saveFolders() { writeJson(FOLDERS_FILE, folders); emit('folders', folders); }
function findFolder(id) { return id ? folders.find((f) => f.id === id) || null : null; }
// рабочая папка чата: своя у папки, иначе общая из настроек, иначе домашняя
function chatCwd(chat) {
  const f = findFolder(chat && chat.folderId);
  if (f && f.cwd && fs.existsSync(f.cwd)) return f.cwd;
  return settings.cwd && fs.existsSync(settings.cwd) ? settings.cwd : HOME;
}
function cleanFolderInput(b, cur) {
  const out = {};
  if (b.name !== undefined) {
    const n = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!n) throw new Error('у папки должно быть название');
    out.name = n;
  }
  if (b.cwd !== undefined) {
    const raw = String(b.cwd || '').trim();
    if (!raw) out.cwd = '';
    else {
      const p = path.resolve(raw.replace(/^~(?=$|\/)/, HOME));
      if (!path.isAbsolute(raw.replace(/^~(?=$|\/)/, HOME))) throw new Error('рабочая папка — полный путь, например /sdcard/Projects/app');
      try { fs.mkdirSync(p, { recursive: true }); } catch (e) { throw new Error('не удалось открыть или создать ' + p + ': ' + e.message); }
      if (!fs.statSync(p).isDirectory()) throw new Error(p + ' — это файл, а не папка');
      out.cwd = p;
    }
  }
  return { ...(cur || {}), ...out };
}

// ---------- SSE ----------
const clients = new Set();
function emit(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) { try { res.write(msg); } catch {} }
}
setInterval(() => { for (const res of clients) { try { res.write(': ping\n\n'); } catch {} } }, 20000).unref();

// ---------- движок ----------
function which(cmd) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const e of exts) {
      const p = path.join(dir, cmd + e);
      try { if (fs.statSync(p).isFile()) return p; } catch {}
    }
  }
  return null;
}
function prootReady() {
  const rootfs = path.join(process.env.PREFIX || '/data/data/com.termux/files/usr', 'var/lib/proot-distro/installed-rootfs', settings.distro);
  return fs.existsSync(rootfs) && fs.existsSync(path.join(__dirname, 'run-claude.sh'));
}
function engineMode() {
  if (settings.engine === 'proot' || settings.engine === 'native') return settings.engine;
  if (IS_ANDROID && prootReady()) return 'proot';
  return 'native';
}
function engineStatus() {
  const mode = engineMode();
  if (mode === 'proot') {
    const bin = path.join(HOME, '.local/bin/claude');
    return { mode, ok: prootReady() && fs.existsSync(bin), detail: fs.existsSync(bin) ? `proot-distro ${settings.distro}` : 'claude не установлен внутри proot — запусти setup.sh' };
  }
  const p = path.isAbsolute(settings.claudePath) ? (fs.existsSync(settings.claudePath) ? settings.claudePath : null) : which(settings.claudePath);
  return { mode, ok: !!p, detail: p || `не найден: ${settings.claudePath}` };
}
// путь с точки зрения процесса claude (внутри proot Termux home = /root)
function enginePath(p) {
  if (engineMode() !== 'proot') return p;
  return p.startsWith(TERMUX_HOME) ? '/root' + p.slice(TERMUX_HOME.length) : p;
}

const SYSTEM_APPEND = EMBEDDED
  ? `Ты работаешь на Android-телефоне внутри приложения Claude Mobile: твой Bash — это Ubuntu (proot) прямо в приложении.
Ответы читают на маленьком экране: пиши коротко, без широких таблиц.
Для действий на самом телефоне (сведения об устройстве, приложения, ссылки, уведомления, буфер обмена, файлы в /sdcard) сначала загляни в скилл android.
Телефоном управляй инструментом mcp__android__android (действия info, apps, launch, open, share, notify, toast, clipboard_get, clipboard_set); команды Android (getprop, ls /storage…) — через mcp__android__android_shell.`
  : `Ты работаешь на Android-телефоне через приложение Claude Mobile (мост в Termux).
Ответы читают на маленьком экране: пиши коротко, без широких таблиц.
Для действий на самом телефоне (файлы в /sdcard, приложения, уведомления, буфер обмена, сведения об устройстве) сначала загляни в скилл android.
Команды Android (am, pm, getprop, termux-*) запускай через инструмент mcp__android__android_shell — он работает в родном окружении Termux, а не в Linux-контейнере.`;
fs.writeFileSync(path.join(DATA, 'system-append.md'), SYSTEM_APPEND);

const runs = new Map(); // chatId -> { proc, runId, autoAllow }
const execs = new Map(); // консоль: id -> процесс
const pendingPerms = new Map(); // reqId -> { chatId, resolve, timer, info }

function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k.startsWith('ANTHROPIC_')) continue;
    if (k === 'CM_KEY' || k === 'CM_ANDROID_TOKEN') continue; // секреты моста агенту не нужны
    env[k] = v;
  }
  const t = readToken();
  const kind = tokenKind(t);
  if (kind === 'apikey') env.ANTHROPIC_API_KEY = t;
  else if (t) env.CLAUDE_CODE_OAUTH_TOKEN = t;
  env.MCP_TOOL_TIMEOUT = '900000';
  env.CLAUDE_MOBILE = '1';
  if (settings.autoCompact === false) env.DISABLE_AUTO_COMPACT = '1';
  return env;
}

// ---------- Gemini CLI ----------
const GEM_MODES = { manual: 'default', acceptEdits: 'auto_edit', auto: 'auto_edit', plan: 'plan', bypassPermissions: 'yolo', dontAsk: 'default' };
const GEMINI_MD = () => {
  let skill = '';
  try { skill = fs.readFileSync(path.join(__dirname, 'skill', 'SKILL.md'), 'utf8').replace(/^---[\s\S]*?---\s*/, ''); } catch {}
  return `# Claude Mobile: ты на Android-телефоне

Тебя запустили из приложения Claude Mobile. Твоя оболочка — Ubuntu (proot) прямо в приложении.
Ответы читают на маленьком экране: пиши коротко, без широких таблиц.
Телефоном управляй MCP-сервером android: инструмент android (действия info, apps, launch, open, share, notify, toast, clipboard_get, clipboard_set) и android_shell (команды самого Android: getprop, ls /storage…).
Файлы телефона — в /sdcard (если пользователь дал доступ). Перед удалением чего-либо в /sdcard спрашивай.

${skill}`;
};
function geminiBin() {
  const p = settings.geminiPath || 'gemini';
  if (p.endsWith('.js')) return fs.existsSync(p) ? p : null;
  if (path.isAbsolute(p)) return fs.existsSync(p) ? p : null;
  return which(p);
}
function geminiAuth() {
  const key = readSecret('gemini-key');
  let files = [];
  try { files = fs.readdirSync(GEM_DIR); } catch {}
  const google = files.some((f) => /oauth_creds|credential|keychain/i.test(f));
  let account = '';
  try { account = (readJson(path.join(GEM_DIR, 'google_accounts.json'), {}) || {}).active || ''; } catch {}
  return { apiKey: !!key, keyMasked: key ? maskToken(key) : '', google, account };
}
function writeGeminiConfig(forceOAuth) {
  fs.mkdirSync(GEM_DIR, { recursive: true, mode: 0o700 });
  const f = path.join(GEM_DIR, 'settings.json');
  const cur = readJson(f, {}) || {};
  cur.security = cur.security || {};
  cur.security.auth = cur.security.auth || {};
  cur.security.auth.selectedType = !forceOAuth && readSecret('gemini-key') ? 'gemini-api-key' : 'oauth-personal';
  cur.mcpServers = cur.mcpServers || {};
  cur.mcpServers.android = {
    httpUrl: `http://${HOST}:${PORT}/mcp`,
    headers: { Authorization: `Bearer ${MCP_TOKEN}`, 'X-CM-Run': 'gemini' },
    timeout: 900000,
    description: 'Телефон Android: инструменты android и android_shell',
  };
  writeJson(f, cur);
  fs.writeFileSync(path.join(GEM_DIR, 'GEMINI.md'), GEMINI_MD());
}
function geminiEnv(forceOAuth) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k.startsWith('ANTHROPIC_') || k.startsWith('GEMINI_') || k.startsWith('GOOGLE_')) continue;
    if (k === 'CM_KEY' || k === 'CM_ANDROID_TOKEN') continue;
    env[k] = v;
  }
  env.GEMINI_CLI_HOME = GEM_HOME;
  env.GEMINI_FORCE_FILE_STORAGE = 'true';
  env.NO_BROWSER = 'true';
  env.CLAUDE_MOBILE = '1';
  const key = readSecret('gemini-key');
  if (key && !forceOAuth) env.GEMINI_API_KEY = key;
  return env;
}
function geminiStatus() {
  const bin = geminiBin();
  if (!bin) return { ok: false, detail: 'Gemini CLI не установлен — меню «Токен» → Gemini → «Установить»' };
  const a = geminiAuth();
  if (!a.apiKey && !a.google) return { ok: false, detail: 'Нет входа в Gemini — меню «Токен» → Gemini → «Войти через Google»' };
  return { ok: true, detail: bin };
}
function geminiHint(msg) {
  const m = String(msg || '');
  if (/location is not supported|not supported in your (country|region)|unsupported_country|FAILED_PRECONDITION.*location/i.test(m)) return m + '\nGemini не обслуживает эту сеть/регион: включи VPN на телефоне.';
  if (/RESOURCE_EXHAUSTED|quota|rate limit|429/i.test(m)) return m + '\nЛимит Gemini на сейчас исчерпан — подожди или смени модель.';
  if (/auth|login|credential|401|UNAUTHENTICATED|Manual authorization/i.test(m)) return m + '\nВойди заново: меню «Токен» → Gemini.';
  return m;
}
const shq = (x) => "'" + String(x).replace(/'/g, "'\\''") + "'";
const stripAnsi = (t) => String(t).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '').replace(/\x1b[()][0-9A-Za-z]/g, '');

// вход через Google: Gemini CLI пускает только в «настоящем» терминале, поэтому — через script (pty)
let gLogin = null;
function geminiCredsTime() {
  let t = 0;
  try {
    for (const f of fs.readdirSync(GEM_DIR)) {
      if (!/oauth_creds|credential|keychain/i.test(f)) continue;
      try { t = Math.max(t, fs.statSync(path.join(GEM_DIR, f)).mtimeMs); } catch {}
    }
  } catch {}
  return t;
}
function loginPublic(L) { return L ? { state: L.state, url: L.url, error: L.error || '' } : { state: 'idle', url: '' }; }
function startGeminiLogin() {
  if (gLogin && !gLogin.done) return gLogin;
  const bin = geminiBin();
  if (!bin) throw new Error('Gemini CLI не установлен');
  writeGeminiConfig(true);
  let proc;
  const env = geminiEnv(true);
  if (bin.endsWith('.js')) proc = spawn(process.execPath, [bin, '--login'], { cwd: HOME, env, windowsHide: true });
  else {
    const script = which('script');
    if (!script) throw new Error('нет команды script (util-linux) — без неё вход не сделать');
    const cmd = `stty cols 200 rows 50 2>/dev/null; exec ${shq(bin)} --skip-trust`;
    proc = spawn(script, ['-q', '-e', '-c', cmd, '/dev/null'], { cwd: HOME, env: { ...env, TERM: 'xterm-256color', COLUMNS: '200', LINES: '50' } });
  }
  const L = gLogin = { proc, url: '', state: 'starting', out: '', yn: false, done: false, t0: geminiCredsTime(), fresh: false };
  // интерактивный Gemini после входа не выходит сам — ждём свежий файл входа и закрываем его
  const poll = setInterval(() => {
    if (L.done) return clearInterval(poll);
    if (geminiCredsTime() > L.t0) {
      L.fresh = true;
      clearInterval(poll);
      setTimeout(() => { try { proc.kill('SIGTERM'); } catch {} setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 3000); }, 1500);
    }
  }, 1000);
  const onData = (d) => {
    const t = stripAnsi(d.toString());
    L.out = (L.out + t).slice(-8000);
    if (!L.yn && /\[Y\/n\]/i.test(t)) { L.yn = true; try { proc.stdin.write('Y\r'); } catch {} }
    if (!L.url) {
      const m = L.out.match(/https:\/\/accounts\.google\.com\/[^\s"'<>]+/);
      if (m) { L.url = m[0]; L.state = 'need-code'; emit('gemini-login', loginPublic(L)); }
    }
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  proc.stdin.on('error', () => {});
  const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 10 * 60 * 1000);
  proc.on('error', (e) => { L.out += '\n' + e.message; });
  proc.on('close', (code) => {
    clearTimeout(timer);
    clearInterval(poll);
    L.done = true;
    L.state = L.fresh || geminiCredsTime() > L.t0 ? 'ok' : 'error';
    if (L.state === 'error') L.error = L.out.trim().split('\n').map((x) => x.trim()).filter((x) => x && !/accounts\.google\.com|Please visit|authorization code/i.test(x)).slice(-6).join('\n') || 'Gemini CLI завершился с кодом ' + code;
    emit('gemini-login', loginPublic(L));
    emit('gemini', geminiPublic());
  });
  emit('gemini-login', loginPublic(L));
  return L;
}
function geminiPublic() {
  return { installed: !!geminiBin(), auth: geminiAuth(), login: loginPublic(gLogin), installing: !!gInstall };
}
let gInstall = null;
function startGeminiInstall() {
  if (gInstall) return;
  const script = process.env.CM_GEMINI_INSTALL || path.join(__dirname, 'install-gemini.sh');
  if (!fs.existsSync(script)) throw new Error('нет скрипта установки ' + script);
  const proc = script.endsWith('.js')
    ? spawn(process.execPath, [script], { cwd: HOME, env: geminiEnv(), windowsHide: true })
    : spawn('bash', [script], { cwd: HOME, env: geminiEnv() });
  gInstall = proc;
  const out = (d) => emit('gemini-install', { data: stripAnsi(d.toString()) });
  proc.stdout.on('data', out);
  proc.stderr.on('data', out);
  proc.on('error', (e) => emit('gemini-install', { data: e.message + '\n' }));
  proc.on('close', (code) => {
    gInstall = null;
    if (code === 0 && settings.geminiPath === 'gemini' && !which('gemini') && fs.existsSync('/usr/local/bin/gemini')) settings.geminiPath = '/usr/local/bin/gemini';
    emit('gemini-install-done', { code });
    emit('gemini', geminiPublic());
  });
}

// ---------- лимиты подписки Claude (rate_limit_event из stream-json) ----------
const USAGE_FILE = path.join(DATA, 'usage.json');
let usage = readJson(USAGE_FILE, {}) || {};
function updateUsage(i) {
  if (!i || typeof i !== 'object') return;
  const k = i.rateLimitType || 'other';
  usage[k] = { ...i, at: Date.now() };
  writeJson(USAGE_FILE, usage);
  emit('usage', usage);
}

// ---------- Antigravity CLI ----------
const agy = require('./agy')({
  emit, which, getSettings: () => settings, HOME, HOST, PORT, MCP_TOKEN, instructions: GEMINI_MD, stripAnsi, shq,
});

// ---------- вложения ----------
function safeFileName(n) {
  const base = String(n || 'file').split(/[\\/]/).pop().replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/^\.+/, '').trim();
  return (base || 'file').slice(-120);
}
function uploadInfo(p) {
  const full = path.resolve(String(p || ''));
  if (!full.startsWith(path.resolve(UPLOADS) + path.sep)) return null;
  let st; try { st = fs.statSync(full); } catch { return null; }
  if (!st.isFile()) return null;
  return { name: path.basename(full).replace(/^[0-9a-f]{6}-/, ''), path: full, size: st.size, image: /\.(png|jpe?g|gif|webp|bmp)$/i.test(full) };
}
function receiveUpload(req, res, name) {
  const day = new Date().toISOString().slice(0, 10);
  const dir = path.join(UPLOADS, day);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, crypto.randomBytes(3).toString('hex') + '-' + safeFileName(name));
  const out = fs.createWriteStream(file, { mode: 0o600 });
  let size = 0, failed = false;
  const fail = (code, msg) => { if (failed) return; failed = true; out.destroy(); fs.rm(file, { force: true }, () => {}); send(res, code, { error: msg }); };
  req.on('data', (c) => { size += c.length; if (size > UPLOAD_LIMIT) { fail(413, 'файл больше 300 МБ'); req.destroy(); } });
  req.on('error', () => fail(400, 'загрузка оборвалась'));
  out.on('error', (e) => fail(500, 'не удалось сохранить: ' + e.message));
  out.on('finish', () => { if (!failed) send(res, 200, uploadInfo(file)); });
  req.pipe(out);
}
function promptWithFiles(text, files) {
  if (!files.length) return text;
  const size = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' МБ' : Math.max(1, Math.round(b / 1024)) + ' КБ');
  const list = files.map((f) => `- ${enginePath(f.path)} (${f.name}, ${size(f.size)})`).join('\n');
  return `${text}\n\nПользователь прикрепил файлы — они уже лежат на телефоне, открой их инструментом Read (картинки он тоже показывает):\n${list}`;
}

// opts.prompt — что уходит движку, если отличается от показанного в чате (автосжатие Antigravity)
function startRun(chat, text, files = [], opts = {}) {
  const prov = settings.provider === 'gemini' ? 'gemini' : settings.provider === 'agy' ? 'agy' : 'claude';
  const prompt = opts.prompt || text;
  // /compact у Antigravity — обычный запрос в той же беседе (agy -p "/compact …" --conversation id)
  const agyCompact = prov === 'agy' && /^\/compact\b/.test(prompt);
  const runId = crypto.randomBytes(8).toString('hex');
  const mcpFile = path.join(RUNS, runId + '.mcp.json');
  writeJson(mcpFile, {
    mcpServers: {
      android: {
        type: 'http',
        url: `http://${HOST}:${PORT}/mcp`,
        headers: { Authorization: `Bearer ${MCP_TOKEN}`, 'X-CM-Run': runId },
      },
    },
  });

  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', settings.permissionMode || 'manual',
    '--mcp-config', enginePath(mcpFile),
    '--permission-prompt-tool', 'mcp__android__approve',
    '--append-system-prompt-file', enginePath(path.join(DATA, 'system-append.md'))];
  if (settings.model) args.push('--model', settings.model);
  if (EFFORTS.includes(settings.effort)) args.push('--effort', settings.effort);
  if (chat.agent && validAgentName(chat.agent)) args.push('--agent', chat.agent);
  if (chat.sessionId) args.push('--resume', chat.sessionId);

  const cwd = chatCwd(chat);
  let proc;
  const mode = engineMode();
  try {
    if (prov === 'agy') {
      agy.writeConfig();
      proc = agy.spawnAgy(agy.runArgs(chat, promptWithFiles(prompt, files)), { cwd, env: agy.env() });
    } else if (prov === 'gemini') {
      writeGeminiConfig();
      const gargs = ['-o', 'stream-json', '--skip-trust', '--approval-mode', GEM_MODES[settings.permissionMode] || 'default'];
      if (settings.geminiModel) gargs.push('-m', settings.geminiModel);
      if (chat.geminiSessionId) gargs.push('--resume', chat.geminiSessionId);
      const bin = geminiBin();
      if (bin.endsWith('.js')) proc = spawn(process.execPath, [bin, ...gargs], { cwd, env: geminiEnv(), windowsHide: true });
      else proc = spawn(bin, gargs, { cwd, env: geminiEnv(), windowsHide: true, shell: process.platform === 'win32' && /\.cmd$/i.test(bin) });
    } else if (mode === 'proot') {
      const cwdB64 = Buffer.from(enginePath(cwd)).toString('base64');
      proc = spawn('bash', [path.join(__dirname, 'run-claude.sh'), settings.distro, cwdB64, ...args], { cwd: HOME, env: cleanEnv() });
    } else {
      // .js — для отладки моста имитатором (dev/mock-claude.js)
      if (settings.claudePath.endsWith('.js')) proc = spawn(process.execPath, [settings.claudePath, ...args], { cwd, env: cleanEnv(), windowsHide: true });
      else proc = spawn(settings.claudePath, args, { cwd, env: cleanEnv(), windowsHide: true });
    }
  } catch (e) {
    return fail(e.message);
  }

  const run = { proc, runId, autoAllow: false, chatId: chat.id, prov, started: Date.now() };
  runs.set(chat.id, run);

  const userMsg = { role: 'user', text, ts: Date.now() };
  if (files.length) userMsg.files = files.map((f) => ({ name: f.name, path: f.path, size: f.size, image: f.image }));
  chat.messages.push(userMsg);
  if (chat.title === 'Новый чат' && !text.startsWith('/')) chat.title = text.replace(/\s+/g, ' ').trim().slice(0, 48) || 'Новый чат';
  const turn = { role: 'assistant', blocks: [], ts: Date.now(), provider: prov };
  if (opts.autoCompact) turn.blocks.push({ type: 'note', text: `Контекст почти заполнен (${fmtTokens(opts.autoCompact.used)} из ${fmtTokens(opts.autoCompact.window)}) — сначала сжимаю его` });
  chat.messages.push(turn);
  saveChat(chat);
  emit('chat', { chat: summary(chat), messages: chat.messages });
  emit('run', { chatId: chat.id, running: true });

  proc.stdin.on('error', () => {});
  proc.stdin.end(prov === 'agy' ? '' : promptWithFiles(prompt, files));
  if (agyCompact) emit('status', { chatId: chat.id, text: 'сжимаю контекст…' });

  let buf = '';
  let stderr = '';
  let live = '';
  let gotResult = false;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { stderr += line + '\n'; continue; }
      if (prov === 'gemini') handleGemini(ev); else if (prov === 'agy') handleAgy(ev); else handle(ev);
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-8000); });

  function handle(ev) {
    switch (ev.type) {
      case 'system':
        if (ev.subtype === 'init' && ev.session_id) {
          chat.sessionId = ev.session_id;
          turn.model = ev.model;
          emit('status', { chatId: chat.id, text: ev.model ? `модель ${ev.model}` : 'запущен' });
        } else if (ev.subtype === 'compact_boundary') {
          const md = ev.compact_metadata || {};
          turn.blocks.push({ type: 'note', text: `Контекст сжат${md.trigger === 'auto' ? ' автоматически' : ''}${md.pre_tokens ? ` (было ${fmtTokens(md.pre_tokens)})` : ''}` });
          setContext({ used: null, compacted: true });
          sync();
        } else if (ev.subtype === 'status' && ev.status === 'compacting') {
          emit('status', { chatId: chat.id, text: 'сжимаю контекст…' });
        }
        break;
      case 'stream_event': {
        const e = ev.event || {};
        if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta') {
          live += e.delta.text;
          emit('delta', { chatId: chat.id, text: e.delta.text });
        } else if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'tool_use') {
          emit('status', { chatId: chat.id, text: `инструмент ${e.content_block.name}…` });
        } else if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'thinking') {
          emit('status', { chatId: chat.id, text: 'думает…' });
        }
        break;
      }
      case 'assistant': {
        const content = (ev.message && ev.message.content) || [];
        if (ev.parent_tool_use_id) { subEvent(ev.parent_tool_use_id, content, 'assistant'); break; }
        const u = ev.message && ev.message.usage;
        if (u) {
          const used = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
          if (used) setContext({ used, compacted: false, model: ev.message.model || (chat.context && chat.context.model) });
        }
        for (const b of content) {
          if (b.type === 'text' && b.text) turn.blocks.push({ type: 'text', text: b.text });
          else if (b.type === 'thinking' && b.thinking) turn.blocks.push({ type: 'thinking', text: b.thinking });
          else if (b.type === 'tool_use') turn.blocks.push({ type: 'tool', id: b.id, name: b.name, input: b.input, result: null, isError: false });
        }
        live = '';
        sync();
        break;
      }
      case 'user': {
        const content = (ev.message && ev.message.content) || [];
        if (!Array.isArray(content)) break;
        if (ev.parent_tool_use_id) { subEvent(ev.parent_tool_use_id, content, 'user'); break; }
        for (const b of content) {
          if (b.type !== 'tool_result') continue;
          const tool = turn.blocks.find((x) => x.type === 'tool' && x.id === b.tool_use_id);
          if (!tool) continue;
          tool.result = resultText(b.content).slice(0, 20000);
          tool.isError = !!b.is_error;
        }
        sync();
        break;
      }
      case 'rate_limit_event':
        updateUsage(ev.rate_limit_info);
        break;
      case 'result':
        gotResult = true;
        if (ev.session_id) chat.sessionId = ev.session_id;
        if (ev.modelUsage && typeof ev.modelUsage === 'object') {
          const mu = Object.entries(ev.modelUsage);
          const cur = chat.context && chat.context.model;
          const main = mu.find(([k]) => cur && (k === cur || cur.startsWith(k) || k.startsWith(cur))) || mu.sort((a, b) => ((b[1].outputTokens || 0) - (a[1].outputTokens || 0)))[0];
          if (main && main[1].contextWindow) setContext({ window: main[1].contextWindow });
        }
        turn.done = { ok: !ev.is_error, cost: ev.total_cost_usd, ms: ev.duration_ms, turns: ev.num_turns };
        if (ev.is_error) {
          const et = ev.result || (ev.errors || []).join('\n') || ev.subtype || 'ошибка';
          turn.blocks = turn.blocks.filter((b) => !(b.type === 'text' && b.text.trim() === String(et).trim()));
          const hint = /Request not allowed|unsupported_country|region|403/i.test(et) ? '\nПохоже, Anthropic не обслуживает эту сеть/регион: включи VPN на телефоне.'
            : /authenticat|OAuth|log ?in/i.test(et) ? '\nПроверь токен в меню «Токен».' : '';
          turn.blocks.push({ type: 'error', text: et + hint });
        }
        else if (!turn.blocks.some((b) => b.type === 'text') && ev.result) turn.blocks.push({ type: 'text', text: ev.result });
        sync();
        break;
    }
  }
  function flushLive() {
    if (live.trim()) turn.blocks.push({ type: 'text', text: live });
    live = '';
  }
  function handleGemini(ev) {
    switch (ev.type) {
      case 'init':
        if (ev.session_id) chat.geminiSessionId = ev.session_id;
        turn.model = ev.model;
        emit('status', { chatId: chat.id, text: ev.model ? `Gemini ${ev.model}` : 'Gemini запущен' });
        break;
      case 'message':
        if (ev.role === 'assistant' && ev.content) {
          live += ev.content;
          emit('delta', { chatId: chat.id, text: ev.content });
        }
        break;
      case 'tool_use':
        flushLive();
        turn.blocks.push({ type: 'tool', id: ev.tool_id, name: ev.tool_name || 'tool', input: ev.parameters || {}, result: null, isError: false });
        emit('status', { chatId: chat.id, text: `инструмент ${ev.tool_name}…` });
        sync();
        break;
      case 'tool_result': {
        const t = findTool(turn.blocks, ev.tool_id);
        if (t) {
          t.result = String(ev.output != null ? ev.output : (ev.error && ev.error.message) || '').slice(0, 20000);
          t.isError = ev.status === 'error';
        }
        sync();
        break;
      }
      case 'error':
        if (ev.severity === 'error') { flushLive(); turn.blocks.push({ type: 'error', text: geminiHint(ev.message) }); sync(); }
        else emit('status', { chatId: chat.id, text: String(ev.message || '').slice(0, 140) });
        break;
      case 'result': {
        gotResult = true;
        flushLive();
        const st = ev.stats || {};
        turn.done = { ok: ev.status !== 'error', ms: st.duration_ms, turns: st.tool_calls };
        if (ev.status === 'error') turn.blocks.push({ type: 'error', text: geminiHint((ev.error && ev.error.message) || 'ошибка Gemini') });
        sync();
        break;
      }
    }
  }
  // stream-json Antigravity: {"event":"init"|"step_update"|"result", "<event>": {...}}
  const agyAcc = new Map();
  // размер контекста: самый большой вход модели за этот ответ (usage у шагов). Шаги checkpoint — служебные
  // короткие вызовы, их не считаем. Итог result.usage суммируется по всем вызовам, он — только запасной вариант
  let agyCtx = 0;
  const agyTok = (u) => (u && typeof u === 'object' ? (+u.input_tokens || 0) + (+u.output_tokens || 0) : 0);
  function handleAgy(ev) {
    const kind = ev.event || ev.type || '';
    const p = ev[kind] && typeof ev[kind] === 'object' ? ev[kind] : ev.data && typeof ev.data === 'object' ? ev.data : ev;
    if (p.conversation_id) chat.agySessionId = p.conversation_id;
    if (!p.conversation_id && ev.conversation_id) chat.agySessionId = ev.conversation_id;
    switch (kind) {
      case 'init':
        turn.model = p.model || settings.agyModel || 'Antigravity';
        emit('status', { chatId: chat.id, text: agyCompact ? 'сжимаю контекст…' : 'Antigravity · ' + turn.model });
        break;
      case 'step_update': {
        const key = 'agy-' + (p.step_index != null ? p.step_index : agyAcc.size);
        const ti = p.tool_info || null;
        const type = String(p.step_type || '');
        if (p.usage && type !== 'checkpoint' && !agyCompact) {
          const n = agyTok(p.usage);
          if (n > agyCtx) { agyCtx = n; setContext({ used: n, compacted: false, model: settings.agyModel || '', window: agy.contextWindow(settings.agyModel) }); }
        }
        if (type === 'checkpoint' && agyCompact) emit('status', { chatId: chat.id, text: 'сжимаю контекст…' });
        if (type === 'tool' || ti) {
          let t = findTool(turn.blocks, key);
          if (!t) {
            flushLive();
            t = { type: 'tool', id: key, name: (ti && ti.name) || p.tool_name || 'tool', input: (ti && ti.parameters) || {}, result: null, isError: false };
            turn.blocks.push(t);
            emit('status', { chatId: chat.id, text: `инструмент ${t.name}…` });
          }
          if (ti && ti.parameters && !Object.keys(t.input || {}).length) t.input = ti.parameters;
          if (p.state === 'DONE') {
            const o = ti && ti.output;
            t.result = String(o != null ? (typeof o === 'string' ? o : JSON.stringify(o, null, 1)) : (ti && ti.error && ti.error.message) || '').slice(0, 20000);
            t.isError = !!(ti && ti.error);
          }
          sync();
        } else if (type === 'agent_response' || (p.text_delta && type !== 'user_input')) {
          if (p.text_delta) {
            // на случай, если text_delta окажется накопленным текстом, а не приращением
            const acc = agyAcc.get(key) || '';
            const piece = acc && p.text_delta.startsWith(acc) ? p.text_delta.slice(acc.length) : p.text_delta;
            agyAcc.set(key, acc && p.text_delta.startsWith(acc) ? p.text_delta : acc + p.text_delta);
            if (piece) { live += piece; emit('delta', { chatId: chat.id, text: piece }); }
          }
          if (p.state === 'DONE') { flushLive(); sync(); }
        }
        break;
      }
      case 'result': {
        gotResult = true;
        flushLive();
        const st = String(p.status || '').toUpperCase();
        turn.done = { ok: st === 'SUCCESS', ms: p.duration_seconds != null ? Math.round(p.duration_seconds * 1000) : undefined, turns: p.num_turns };
        if (st !== 'SUCCESS') turn.blocks.push({ type: 'error', text: agy.hint(p.error || ('Antigravity: ' + (st || 'ошибка'))) });
        else if (agyCompact) {
          const before = chat.context && chat.context.prov === 'agy' && chat.context.used;
          turn.blocks.push({ type: 'note', text: 'Контекст сжат' + (opts.autoCompact ? ' автоматически' : '') + (before ? ` (было ${fmtTokens(before)})` : '') });
          // после сжатия размер неизвестен до следующего ответа; если agy после сводки ещё и ответил — оставляем его текст
          setContext({ used: null, compacted: true });
          if (!turn.blocks.some((b) => b.type === 'text') && p.response) turn.blocks.push({ type: 'text', text: p.response });
        } else {
          if (!turn.blocks.some((b) => b.type === 'text') && p.response) turn.blocks.push({ type: 'text', text: p.response });
          if (!agyCtx && agyTok(p.usage) && !(p.num_turns > 1)) setContext({ used: agyTok(p.usage), compacted: false, model: settings.agyModel || '', window: agy.contextWindow(settings.agyModel) });
        }
        sync();
        break;
      }
      case 'error':
        flushLive();
        turn.blocks.push({ type: 'error', text: agy.hint(p.message || p.error || JSON.stringify(p)) });
        sync();
        break;
    }
  }
  function sync() {
    saveChat(chat);
    emit('turn', { chatId: chat.id, index: chat.messages.length - 1, turn });
  }
  function setContext(patch) {
    // контекст у каждого движка свой: сменили движок — начинаем счёт заново
    const c = chat.context && (chat.context.prov || 'claude') === prov ? chat.context : { prov };
    Object.assign(c, patch);
    if (!c.window) c.window = prov === 'agy' ? agy.contextWindow(c.model) : /\[1m\]/i.test(c.model || settings.model || '') ? 1000000 : 200000;
    chat.context = c;
    emit('context', { chatId: chat.id, context: c });
  }
  // действия субагента (инструмент Task/Agent) — внутрь его карточки, а не в общую ленту
  function findTool(blocks, id) {
    for (const b of blocks) {
      if (b.type !== 'tool') continue;
      if (b.id === id) return b;
      if (b.sub) { const f = findTool(b.sub, id); if (f) return f; }
    }
    return null;
  }
  function subEvent(parentId, content, role) {
    const parent = findTool(turn.blocks, parentId);
    if (!parent || !Array.isArray(content)) return;
    parent.sub = parent.sub || [];
    for (const b of content) {
      if (role === 'assistant' && b.type === 'tool_use' && parent.sub.length < 300) {
        parent.sub.push({ type: 'tool', id: b.id, name: b.name, input: b.input, result: null, isError: false });
        emit('status', { chatId: chat.id, text: `агент: ${b.name}…` });
      } else if (role === 'assistant' && b.type === 'text' && b.text) {
        parent.subText = b.text.slice(-4000);
      } else if (role === 'user' && b.type === 'tool_result') {
        const t = findTool(parent.sub, b.tool_use_id);
        if (t) { t.result = resultText(b.content).slice(0, 4000); t.isError = !!b.is_error; }
      }
    }
    sync();
  }

  let finished = false;
  proc.on('error', (e) => {
    stderr += '\n' + e.message;
    // если процесс так и не стартовал, close может не прийти
    setTimeout(() => finish(-1), 500);
  });
  proc.on('close', (code) => finish(code));
  function finish(code) {
    if (finished) return;
    finished = true;
    runs.delete(chat.id);
    for (const [id, p] of pendingPerms) if (p.chatId === chat.id) { clearTimeout(p.timer); p.resolve({ behavior: 'deny', message: 'Запуск остановлен' }); pendingPerms.delete(id); }
    try { fs.unlinkSync(mcpFile); } catch {}
    if (prov === 'gemini' || prov === 'agy') flushLive();
    else if (live && !turn.blocks.some((b) => b.type === 'text')) turn.blocks.push({ type: 'text', text: live });
    if (run.stopped) turn.blocks.push({ type: 'error', text: 'Остановлено' });
    else if (!gotResult && prov === 'agy') turn.blocks.push({ type: 'error', text: agy.hint(`Antigravity CLI завершился с кодом ${code}.\n${stderr.trim().split('\n').slice(-10).join('\n')}`) });
    else if (!gotResult) turn.blocks.push({ type: 'error', text: prov === 'gemini' ? geminiHint(`Gemini CLI завершился с кодом ${code}.\n${stderr.trim().split('\n').slice(-10).join('\n')}`) : explainFailure(code, stderr) });
    sync();
    emit('run', { chatId: chat.id, running: false });
    emit('chats', listChats());
    if (prov === 'agy' && gotResult) agy.refreshUsage(false); // лимиты подписки Google — после ответа, не чаще раза в минуту
  }
  return null;

  function fail(msg) {
    return msg;
  }
}

function explainFailure(code, stderr) {
  const tail = stderr.trim().split('\n').slice(-12).join('\n');
  let hint = '';
  if (/Request not allowed|unsupported_country|not available in your (country|region)|403/i.test(stderr)) hint = 'Похоже, Anthropic не обслуживает эту сеть/регион: включи VPN на телефоне.';
  else if (/not logged in|login|authenticat|401|invalid.*token|OAuth/i.test(stderr)) hint = 'Похоже на проблему со входом: проверь токен в меню «Токен».';
  else if (/ENOENT|not found|No such file/i.test(stderr)) hint = 'Не найден claude — проверь движок в настройках или перезапусти setup.sh.';
  return `Claude Code завершился с кодом ${code}. ${hint}\n${tail}`.trim();
}

const AGY_AUTOCOMPACT = 0.8; // доля окна, после которой Antigravity-чат сжимается перед следующим сообщением
function fmtTokens(n) { return n >= 1000 ? Math.round(n / 1000) + 'k' : String(n); }

// ---------- агенты (~/.claude/agents/*.md и .claude/agents в рабочей папке) ----------
function validAgentName(n) { return typeof n === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(n); }
function agentDirs() {
  const user = path.join(HOME, '.claude', 'agents');
  const cwd = settings.cwd && fs.existsSync(settings.cwd) ? settings.cwd : HOME;
  const proj = path.join(cwd, '.claude', 'agents'); // агенты проекта — из общей рабочей папки
  return proj === user ? [['user', user]] : [['user', user], ['project', proj]];
}
function parseAgent(file) {
  const txt = fs.readFileSync(file, 'utf8').replace(/\r/g, '');
  const m = txt.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('"')) { try { v = JSON.parse(v); } catch {} } else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
    meta[kv[1]] = v;
  }
  return { meta, body: m[2] };
}
function listAgents() {
  const out = [];
  const seen = new Set();
  for (const [scope, dir] of agentDirs()) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')); } catch {}
    for (const f of files) {
      try {
        const a = parseAgent(path.join(dir, f));
        if (!a || !validAgentName(a.meta.name || '')) continue;
        if (seen.has(a.meta.name)) continue;
        seen.add(a.meta.name);
        out.push({ name: a.meta.name, description: String(a.meta.description || '').slice(0, 400), model: a.meta.model || '', tools: a.meta.tools || '', scope, prompt: a.body.trim().slice(0, 8000) });
      } catch {}
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function resultText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (x.type === 'text' ? x.text : x.type === 'image' ? '[картинка]' : JSON.stringify(x))).join('\n');
  return c == null ? '' : JSON.stringify(c);
}

function summary(c) { return { id: c.id, title: c.title, updated: c.updated, running: runs.has(c.id), folderId: c.folderId || '' }; }

function stopRun(chatId) {
  const r = runs.get(chatId);
  if (!r) return false;
  r.stopped = true;
  try { r.proc.kill('SIGTERM'); } catch {}
  setTimeout(() => { try { r.proc.kill('SIGKILL'); } catch {} }, 3000).unref();
  return true;
}

// ---------- MCP (streamable HTTP, только JSON-ответы) ----------
const MCP_TOOLS = [
  {
    name: 'approve',
    description: 'Служебный: спрашивает у пользователя в приложении разрешение на вызов инструмента.',
    inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
  },
  {
    name: 'android_shell',
    description: EMBEDDED
      ? 'Выполнить команду в самом Android (/system/bin/sh от имени приложения), а не в Ubuntu. Подходит для getprop, ls /storage, cat /proc/…, cmd/dumpsys там, где Android разрешает. Root нет. Возвращает stdout, stderr и код выхода.'
      : 'Выполнить команду в родном окружении Android (Termux, bash), а не в Linux-контейнере. Тут доступны am, pm, getprop, settings, termux-* (Termux:API), файлы /sdcard. Возвращает stdout, stderr и код выхода.',
    inputSchema: { type: 'object', properties: { command: { type: 'string', description: 'Команда для sh' }, timeout_sec: { type: 'number', description: 'Таймаут, по умолчанию 60, максимум 600' } }, required: ['command'] },
  },
];
if (ANDROID_API) {
  MCP_TOOLS.push({
    name: 'android',
    description: 'Действия на телефоне через приложение Claude Mobile. action: info — модель, Android, батарея, память, место, сеть; apps — установленные приложения (system:true — вместе с системными); launch — открыть приложение (package); open — открыть ссылку (url: http(s), geo:, tel:, mailto:, market:); share — поделиться текстом (text); notify — уведомление (title, text); toast — всплывашка (text); clipboard_get / clipboard_set (text) — буфер обмена.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['info', 'apps', 'launch', 'open', 'share', 'notify', 'toast', 'clipboard_get', 'clipboard_set'] },
        package: { type: 'string' }, url: { type: 'string' }, text: { type: 'string' }, title: { type: 'string' }, system: { type: 'boolean' },
      },
      required: ['action'],
    },
  });
}

async function androidApi(action, body, timeoutMs = 30000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchJson(`${ANDROID_API}/${action}`, body, ctl.signal);
    return r;
  } finally {
    clearTimeout(t);
  }
}
// Node 18 в Ubuntu: fetch есть, но на всякий случай — через http
function fetchJson(url, body, signal) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body || {}));
    const req = http.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, Authorization: `Bearer ${ANDROID_TOKEN}` } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('Android API вернул не JSON')); } });
    });
    req.on('error', reject);
    if (signal) signal.addEventListener('abort', () => req.destroy(new Error('таймаут Android API')));
    req.end(data);
  });
}

async function mcpCall(rpc, runId) {
  const { id, method, params = {} } = rpc;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'android', version: VERSION } });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: runId === 'gemini' || runId === 'agy' ? MCP_TOOLS.filter((t) => t.name !== 'approve') : MCP_TOOLS });
    case 'tools/call': {
      const name = params.name;
      const a = params.arguments || {};
      if (name === 'approve' && runId !== 'gemini' && runId !== 'agy') {
        const decision = await askPermission(runId, a);
        return ok({ content: [{ type: 'text', text: JSON.stringify(decision) }] });
      }
      // Antigravity не умеет спросить разрешение в приложении — спрашивает мост, той же карточкой, что и для Claude
      if (runId === 'agy' && (name === 'android' || name === 'android_shell')) {
        const policy = agy.mcpPolicy(name);
        if (policy === 'deny') return ok({ content: [{ type: 'text', text: 'Отклонено: в этом режиме приложение не выполняет действия на телефоне' }], isError: true });
        if (policy === 'ask') {
          const run = [...runs.values()].filter((r) => r.prov === 'agy').sort((x, y) => y.started - x.started)[0];
          if (!run) return ok({ content: [{ type: 'text', text: 'Отклонено: нет активного запуска' }], isError: true });
          const d = await askPermission(run.runId, { tool_name: 'mcp__android__' + name, input: a });
          if (d.behavior !== 'allow') return ok({ content: [{ type: 'text', text: 'Отклонено: ' + (d.message || 'пользователь отказал') }], isError: true });
        }
      }
      if (name === 'android') {
        const action = String(a.action || '');
        const { action: _drop, ...rest } = a;
        let r;
        try { r = await androidApi(action, rest); } catch (e) { r = { ok: false, error: e.message }; }
        return ok({ content: [{ type: 'text', text: JSON.stringify(r, null, 1).slice(0, 60000) }], isError: r.ok === false });
      }
      if (name === 'android_shell') {
        const r = await androidShell(String(a.command || ''), Math.min(Number(a.timeout_sec) || 60, 600));
        const text = `exit=${r.code}${r.timedOut ? ' (таймаут)' : ''}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`;
        return ok({ content: [{ type: 'text', text: text.slice(0, 60000) }], isError: r.code !== 0 });
      }
      return err(-32602, 'Неизвестный инструмент ' + name);
    }
    default:
      if (id === undefined) return null; // уведомление
      return err(-32601, 'Метод не поддерживается: ' + method);
  }
}

function askPermission(runId, a) {
  const run = [...runs.values()].find((r) => r.runId === runId);
  if (!run) return Promise.resolve({ behavior: 'deny', message: 'Нет активного запуска' });
  if (run.autoAllow) return Promise.resolve({ behavior: 'allow', updatedInput: a.input || {} });
  return new Promise((resolve) => {
    const reqId = crypto.randomBytes(6).toString('hex');
    const info = { id: reqId, chatId: run.chatId, tool: a.tool_name, input: a.input || {} };
    const timer = setTimeout(() => {
      pendingPerms.delete(reqId);
      emit('permission-done', { id: reqId });
      resolve({ behavior: 'deny', message: 'Пользователь не ответил за 10 минут' });
    }, 600000);
    pendingPerms.set(reqId, {
      chatId: run.chatId, info, timer,
      resolve: (d) => { emit('permission-done', { id: reqId }); resolve(d); },
      input: a.input || {}, run,
    });
    emit('permission', info);
  });
}

function androidShell(command, timeoutSec) {
  if (ANDROID_API) {
    return androidApi('shell', { command, timeout_sec: timeoutSec }, (timeoutSec + 10) * 1000)
      .then((r) => (r.ok === false ? { code: -1, stdout: '', stderr: r.error || 'ошибка', timedOut: false } : { code: r.exit, stdout: r.stdout || '', stderr: r.stderr || '', timedOut: !!r.timed_out }))
      .catch((e) => ({ code: -1, stdout: '', stderr: e.message, timedOut: false }));
  }
  return new Promise((resolve) => {
    let shell, sargs;
    if (process.platform === 'win32') { shell = 'powershell.exe'; sargs = ['-NoProfile', '-Command', command]; }
    else { shell = which('bash') || '/system/bin/sh'; sargs = ['-c', command]; }
    const p = spawn(shell, sargs, { cwd: HOME, env: process.env, windowsHide: true });
    let out = '', errOut = '', timedOut = false;
    p.stdout.on('data', (d) => { out = (out + d).slice(-40000); });
    p.stderr.on('data', (d) => { errOut = (errOut + d).slice(-20000); });
    p.stdin.end();
    const t = setTimeout(() => { timedOut = true; try { p.kill('SIGKILL'); } catch {} }, timeoutSec * 1000);
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, stdout: out, stderr: errOut + e.message, timedOut }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code: code == null ? -1 : code, stdout: out, stderr: errOut, timedOut }); });
  });
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf' };

function parseCookies(h) {
  const out = {};
  for (const part of (h || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
function safeEq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function authed(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ') && safeEq(auth.slice(7), KEY)) return true;
  const c = parseCookies(req.headers.cookie).cm_key;
  return c ? safeEq(c, KEY) : false;
}
function send(res, code, body, headers) {
  const isStr = typeof body === 'string' || Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': isStr ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(isStr ? body : JSON.stringify(body));
}
function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      const s = Buffer.concat(chunks).toString('utf8');
      if (!s) return resolve({});
      try { resolve(JSON.parse(s)); } catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(WEB, rel));
  if (!file.startsWith(WEB)) return send(res, 403, 'forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function state() {
  const t = readToken();
  return {
    version: VERSION,
    android: IS_ANDROID,
    embedded: EMBEDDED,
    storage: EMBEDDED ? process.env.CM_STORAGE === '1' : null,
    chats: listChats(),
    folders,
    settings,
    token: { kind: tokenKind(t), masked: maskToken(t) },
    engine: engineStatus(),
    pending: [...pendingPerms.values()].map((p) => p.info),
    gemini: geminiPublic(),
    agy: agy.publicState(),
    usage,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  const p = url.pathname;
  try {
    // вход по ключу: /?key=... ставит cookie
    if (req.method === 'GET' && url.searchParams.has('key')) {
      if (!safeEq(url.searchParams.get('key'), KEY)) return send(res, 403, 'Неверный ключ моста');
      res.writeHead(302, { 'Set-Cookie': `cm_key=${KEY}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`, Location: '/' });
      return res.end();
    }
    if (req.method === 'GET' && (p === '/health')) return send(res, 200, { ok: true, version: VERSION });

    if (p === '/mcp') {
      const auth = req.headers.authorization || '';
      if (!(auth.startsWith('Bearer ') && safeEq(auth.slice(7), MCP_TOKEN))) return send(res, 401, { error: 'нужен токен MCP' });
      if (req.method !== 'POST') return send(res, 405, 'POST only', { Allow: 'POST' });
      const runId = String(req.headers['x-cm-run'] || '');
      const body = await readBody(req);
      if (Array.isArray(body)) {
        const out = (await Promise.all(body.map((r) => mcpCall(r, runId)))).filter(Boolean);
        return out.length ? send(res, 200, out) : (res.writeHead(202), res.end());
      }
      const out = await mcpCall(body, runId);
      if (!out) { res.writeHead(202); return res.end(); }
      return send(res, 200, out);
    }

    if (!authed(req)) {
      if (req.method === 'GET' && !p.startsWith('/api')) return serveStatic(req, res, '/locked.html');
      return send(res, 401, { error: 'нужен ключ моста' });
    }

    if (!p.startsWith('/api/')) return serveStatic(req, res, p);

    if (p === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`event: hello\ndata: ${JSON.stringify(state())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (p === '/api/state' && req.method === 'GET') return send(res, 200, state());

    if (p === '/api/token') {
      if (req.method === 'POST') {
        const { token } = await readBody(req);
        const t = String(token || '').trim();
        if (!t) return send(res, 400, { error: 'пустой токен' });
        if (!/^[\x21-\x7e]+$/.test(t) || t.length > 400) return send(res, 400, { error: 'токен содержит недопустимые символы' });
        fs.writeFileSync(secretFile('token'), t, { mode: 0o600 });
        return send(res, 200, state().token);
      }
      if (req.method === 'DELETE') { try { fs.unlinkSync(secretFile('token')); } catch {} return send(res, 200, state().token); }
    }

    if (p === '/api/settings' && req.method === 'POST') {
      const b = await readBody(req);
      const modes = ['manual', 'acceptEdits', 'auto', 'plan', 'bypassPermissions', 'dontAsk'];
      if (b.permissionMode !== undefined && modes.includes(b.permissionMode)) settings.permissionMode = b.permissionMode;
      if (b.model !== undefined && /^[a-zA-Z0-9._\-\[\]]{0,80}$/.test(b.model)) settings.model = b.model;
      if (b.effort !== undefined && (b.effort === '' || EFFORTS.includes(b.effort))) settings.effort = b.effort;
      if (typeof b.autoCompact === 'boolean') settings.autoCompact = b.autoCompact;
      if (b.provider === 'claude' || b.provider === 'gemini' || b.provider === 'agy') settings.provider = b.provider;
      if (b.agyModel !== undefined && /^[a-zA-Z0-9._\-]{0,80}$/.test(b.agyModel)) settings.agyModel = b.agyModel;
      if (b.geminiModel !== undefined && /^[a-zA-Z0-9._\-]{0,80}$/.test(b.geminiModel)) settings.geminiModel = b.geminiModel;
      if (!EMBEDDED) {
        if (b.engine !== undefined && ['auto', 'proot', 'native'].includes(b.engine)) settings.engine = b.engine;
        if (b.claudePath !== undefined && typeof b.claudePath === 'string' && b.claudePath.length < 300) settings.claudePath = b.claudePath.trim() || 'claude';
        if (b.distro !== undefined && /^[a-z0-9._-]{1,40}$/.test(b.distro)) settings.distro = b.distro;
      }
      if (b.cwd !== undefined && typeof b.cwd === 'string') {
        if (!fs.existsSync(b.cwd)) return send(res, 400, { error: 'папка не найдена: ' + b.cwd });
        settings.cwd = b.cwd;
      }
      saveSettings();
      const s = state();
      emit('settings', { settings: s.settings, engine: s.engine });
      return send(res, 200, s);
    }

    if (p.startsWith('/api/agy')) {
      try {
        if (p === '/api/agy' && req.method === 'GET') return send(res, 200, agy.publicState());
        if (p === '/api/agy/models' && req.method === 'GET') return send(res, 200, await agy.models(url.searchParams.get('refresh') === '1'));
        if (p === '/api/agy/usage' && req.method === 'GET') return send(res, 200, await agy.usage());
        if (p === '/api/agy/install' && req.method === 'POST') { agy.install(); return send(res, 200, agy.publicState()); }
        if (p === '/api/agy/login' && req.method === 'POST') { agy.startLogin(); return send(res, 200, agy.publicState()); }
        if (p === '/api/agy/code' && req.method === 'POST') {
          const c = String((await readBody(req)).code || '').trim();
          if (!c || c.length > 2000 || /[\r\n\x1b]/.test(c)) return send(res, 400, { error: 'вставь код целиком, одной строкой' });
          agy.sendCode(c);
          return send(res, 200, agy.publicState());
        }
        if (p === '/api/agy/key' && req.method === 'POST') { agy.sendKey(String((await readBody(req)).key || '')); return send(res, 200, agy.publicState()); }
        if (p === '/api/agy/cancel' && req.method === 'POST') { agy.cancelLogin(); return send(res, 200, agy.publicState()); }
        if (p === '/api/agy/logout' && req.method === 'POST') { const r = await agy.logout(); return send(res, 200, { ...agy.publicState(), logout: r }); }
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/gemini' && req.method === 'GET') return send(res, 200, geminiPublic());
    if (p === '/api/gemini/install' && req.method === 'POST') {
      try { startGeminiInstall(); } catch (e) { return send(res, 400, { error: e.message }); }
      return send(res, 200, geminiPublic());
    }
    if (p === '/api/gemini/login' && req.method === 'POST') {
      try { startGeminiLogin(); } catch (e) { return send(res, 400, { error: e.message }); }
      return send(res, 200, geminiPublic());
    }
    if (p === '/api/gemini/code' && req.method === 'POST') {
      const { code } = await readBody(req);
      const c = String(code || '').trim();
      if (!gLogin || gLogin.done) return send(res, 400, { error: 'вход не начат — нажми «Войти через Google»' });
      if (!c || c.length > 2000 || /[\r\n]/.test(c)) return send(res, 400, { error: 'вставь код целиком, одной строкой' });
      try { gLogin.proc.stdin.write(c + '\r'); } catch (e) { return send(res, 500, { error: e.message }); }
      gLogin.state = 'checking';
      emit('gemini-login', loginPublic(gLogin));
      return send(res, 200, geminiPublic());
    }
    if (p === '/api/gemini/cancel' && req.method === 'POST') {
      if (gLogin && !gLogin.done) { try { gLogin.proc.kill('SIGKILL'); } catch {} }
      return send(res, 200, geminiPublic());
    }
    if (p === '/api/gemini/key' && req.method === 'POST') {
      const { key } = await readBody(req);
      const k = String(key || '').trim();
      if (!/^[A-Za-z0-9_\-]{20,200}$/.test(k)) return send(res, 400, { error: 'ключ не похож на ключ Gemini API (AIza…)' });
      fs.writeFileSync(secretFile('gemini-key'), k, { mode: 0o600 });
      return send(res, 200, geminiPublic());
    }
    if (p === '/api/gemini/key' && req.method === 'DELETE') { try { fs.unlinkSync(secretFile('gemini-key')); } catch {} return send(res, 200, geminiPublic()); }
    if (p === '/api/gemini/logout' && req.method === 'POST') {
      try { for (const f of fs.readdirSync(GEM_DIR)) if (/oauth_creds|credential|keychain|google_accounts/i.test(f)) fs.rmSync(path.join(GEM_DIR, f), { force: true, recursive: true }); } catch {}
      return send(res, 200, geminiPublic());
    }
    if (p === '/api/upload' && req.method === 'POST') return receiveUpload(req, res, url.searchParams.get('name'));
    if (p === '/api/file' && req.method === 'GET') {
      const f = uploadInfo(url.searchParams.get('path'));
      if (!f) return send(res, 404, { error: 'файл не найден' });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f.path).toLowerCase()] || 'application/octet-stream', 'Content-Length': f.size, 'Cache-Control': 'private, max-age=86400' });
      return fs.createReadStream(f.path).pipe(res);
    }
    if (p === '/api/agents' && req.method === 'GET') return send(res, 200, listAgents());
    if (p === '/api/agents' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      if (!validAgentName(name)) return send(res, 400, { error: 'имя агента: латиница, цифры, - и _, до 64 знаков' });
      const description = String(b.description || '').trim().replace(/\s+/g, ' ');
      const prompt = String(b.prompt || '').trim();
      if (!description) return send(res, 400, { error: 'нужно описание — по нему Claude решает, когда звать агента' });
      if (!prompt) return send(res, 400, { error: 'нужен системный промпт агента' });
      const model = ['', 'inherit', 'opus', 'sonnet', 'haiku'].includes(b.model) ? b.model : '';
      const tools = String(b.tools || '').trim();
      if (tools && !/^[A-Za-z0-9_*,() .-]{1,400}$/.test(tools)) return send(res, 400, { error: 'инструменты — через запятую, например: Read, Grep, Bash' });
      const dir = agentDirs()[0][1];
      fs.mkdirSync(dir, { recursive: true });
      const fm = ['---', `name: ${name}`, `description: ${JSON.stringify(description.slice(0, 1000))}`];
      if (model) fm.push(`model: ${model}`);
      if (tools) fm.push(`tools: ${tools}`);
      fm.push('---', '', prompt, '');
      fs.writeFileSync(path.join(dir, name + '.md'), fm.join('\n'));
      return send(res, 200, listAgents());
    }
    let am;
    if ((am = p.match(/^\/api\/agents\/([a-zA-Z0-9_-]+)$/)) && req.method === 'DELETE') {
      const f = path.join(agentDirs()[0][1], am[1] + '.md');
      if (!validAgentName(am[1]) || !fs.existsSync(f)) return send(res, 404, { error: 'агент не найден среди личных (~/.claude/agents)' });
      fs.unlinkSync(f);
      return send(res, 200, listAgents());
    }

    if (p === '/api/chats' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      const c = newChat();
      if (b && b.agent && validAgentName(b.agent)) c.agent = b.agent;
      if (b && findFolder(b.folderId)) c.folderId = b.folderId;
      saveChat(c);
      emit('chats', listChats());
      return send(res, 200, c);
    }

    if (p === '/api/folders' && req.method === 'GET') return send(res, 200, folders);
    if (p === '/api/folders' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      let f;
      try { f = cleanFolderInput({ name: b.name, cwd: b.cwd || '' }, { id: crypto.randomBytes(6).toString('hex'), created: Date.now() }); } catch (e) { return send(res, 400, { error: e.message }); }
      folders.push(f);
      saveFolders();
      return send(res, 200, f);
    }
    let fm;
    if ((fm = p.match(/^\/api\/folders\/([a-f0-9]{12})$/))) {
      const i = folders.findIndex((f) => f.id === fm[1]);
      if (i < 0) return send(res, 404, { error: 'папка не найдена' });
      if (req.method === 'PATCH') {
        const b = await readBody(req).catch(() => ({}));
        try { folders[i] = cleanFolderInput({ name: b.name, cwd: b.cwd }, folders[i]); } catch (e) { return send(res, 400, { error: e.message }); }
        saveFolders();
        return send(res, 200, folders[i]);
      }
      if (req.method === 'DELETE') {
        // withChats=1 — удалить и чаты папки, иначе они просто переезжают в общий список
        const withChats = url.searchParams.get('withChats') === '1';
        for (const s of listChats()) {
          if (s.folderId !== fm[1]) continue;
          const c = getChat(s.id);
          if (withChats) { stopRun(c.id); chatCache.delete(c.id); try { fs.unlinkSync(chatFile(c.id)); } catch {} }
          else { delete c.folderId; chatCache.set(c.id, c); writeJson(chatFile(c.id), c); }
        }
        folders.splice(i, 1);
        saveFolders();
        emit('chats', listChats());
        return send(res, 200, { ok: true });
      }
    }

    let m;
    if ((m = p.match(/^\/api\/chats\/([a-z0-9-]+)(\/[a-z]+)?$/))) {
      const c = getChat(m[1]);
      if (!c) return send(res, 404, { error: 'чат не найден' });
      const action = m[2] || '';
      if (!action && req.method === 'GET') return send(res, 200, { ...c, running: runs.has(c.id) });
      if (!action && req.method === 'PATCH') {
        const { title, agent, folderId } = await readBody(req);
        if (typeof title === 'string' && title.trim()) { c.title = title.trim().slice(0, 80); saveChat(c); emit('chats', listChats()); }
        if (folderId !== undefined) {
          if (folderId && !findFolder(folderId)) return send(res, 400, { error: 'папка не найдена' });
          if (folderId) c.folderId = folderId; else delete c.folderId;
          // перенос не должен поднимать чат наверх списка — время изменения не трогаем
          chatCache.set(c.id, c); writeJson(chatFile(c.id), c);
          emit('chats', listChats());
        }
        if (agent !== undefined) {
          if (runs.has(c.id)) return send(res, 409, { error: 'дождись конца ответа' });
          if (agent !== '' && !validAgentName(agent)) return send(res, 400, { error: 'неверное имя агента' });
          c.agent = agent || undefined; saveChat(c);
        }
        return send(res, 200, { ...summary(c), agent: c.agent || '' });
      }
      if (!action && req.method === 'DELETE') {
        stopRun(c.id);
        chatCache.delete(c.id);
        try { fs.unlinkSync(chatFile(c.id)); } catch {}
        emit('chats', listChats());
        return send(res, 200, { ok: true });
      }
      if (action === '/send' && req.method === 'POST') {
        const { text, files } = await readBody(req);
        const fl = (Array.isArray(files) ? files : []).slice(0, 20).map((f) => uploadInfo(f && f.path)).filter(Boolean);
        const t = String(text || '').trim() || (fl.length ? 'Посмотри прикреплённые файлы.' : '');
        if (!t) return send(res, 400, { error: 'пустое сообщение' });
        if (runs.has(c.id)) return send(res, 409, { error: 'Claude ещё отвечает в этом чате' });
        const isAgy = settings.provider === 'agy';
        // /autocompact [on|off] — переключатель автосжатия, движку не уходит
        const ac = t.match(/^\/autocompact\b\s*(\S*)/i);
        if (ac) {
          const a = ac[1].toLowerCase();
          settings.autoCompact = /^(on|вкл|1|да|true)/.test(a) ? true : /^(off|выкл|0|нет|false)/.test(a) ? false : settings.autoCompact === false;
          saveSettings();
          emit('settings', { settings, engine: engineStatus() });
          return send(res, 200, { ok: true, autoCompact: settings.autoCompact });
        }
        if (/^\/compact\b/.test(t) && !(isAgy ? c.agySessionId : c.sessionId)) return send(res, 400, { error: 'Сжимать нечего — в чате ещё нет разговора' + (isAgy && c.sessionId ? ' с Antigravity (разговор с Claude у него свой)' : '') });
        const eng = settings.provider === 'gemini' ? geminiStatus() : isAgy ? agy.status() : engineStatus();
        if (!eng.ok) return send(res, 400, { error: (settings.provider === 'gemini' ? 'Gemini не готов: ' : isAgy ? 'Antigravity не готов: ' : 'Движок не готов: ') + eng.detail });
        if (settings.provider === 'gemini' && /^\/compact\b/.test(t)) return send(res, 400, { error: '/compact у Gemini CLI по ключу нет — он есть у Claude и у Antigravity' });
        // автосжатие Antigravity: свой agy сжимает только у самого предела, мы — заранее, на 80 %
        const opts = {};
        const cx = c.context;
        if (isAgy && settings.autoCompact !== false && !t.startsWith('/') && c.agySessionId && cx && cx.prov === 'agy' && cx.used && cx.window && cx.used / cx.window >= AGY_AUTOCOMPACT) {
          opts.prompt = '/compact ' + t;
          opts.autoCompact = { used: cx.used, window: cx.window };
        }
        const e = startRun(c, t, fl, opts);
        if (e) return send(res, 500, { error: e });
        return send(res, 202, { ok: true });
      }
      if (action === '/stop' && req.method === 'POST') return send(res, 200, { stopped: stopRun(c.id) });
    }

    // консоль: разовая команда в Linux-окружении, вывод идёт событиями exec / exec-done
    if (p === '/api/exec' && req.method === 'POST') {
      const { command } = await readBody(req);
      const cmd = String(command || '').trim();
      if (!cmd) return send(res, 400, { error: 'пустая команда' });
      const id = crypto.randomBytes(5).toString('hex');
      const cwd = settings.cwd && fs.existsSync(settings.cwd) ? settings.cwd : HOME;
      const proc = process.platform === 'win32'
        ? spawn('powershell.exe', ['-NoProfile', '-Command', cmd], { cwd, env: cleanEnv(), windowsHide: true })
        : spawn('bash', ['-lc', cmd], { cwd, env: { ...cleanEnv(), TERM: 'dumb' } });
      execs.set(id, proc);
      proc.stdin.end();
      const out = (d) => emit('exec', { id, data: d.toString('utf8') });
      proc.stdout.on('data', out);
      proc.stderr.on('data', out);
      proc.on('error', (e) => emit('exec', { id, data: e.message + '\n' }));
      proc.on('close', (code) => { execs.delete(id); emit('exec-done', { id, code }); });
      return send(res, 200, { id });
    }
    if ((m = p.match(/^\/api\/exec\/([a-f0-9]+)\/kill$/)) && req.method === 'POST') {
      const pr = execs.get(m[1]);
      if (pr) { try { pr.kill('SIGKILL'); } catch {} }
      return send(res, 200, { ok: !!pr });
    }

    if ((m = p.match(/^\/api\/permission\/([a-f0-9]+)$/)) && req.method === 'POST') {
      const pend = pendingPerms.get(m[1]);
      if (!pend) return send(res, 404, { error: 'запрос уже закрыт' });
      const { allow, always, message } = await readBody(req);
      pendingPerms.delete(m[1]);
      clearTimeout(pend.timer);
      if (allow && always) pend.run.autoAllow = true;
      pend.resolve(allow ? { behavior: 'allow', updatedInput: pend.input } : { behavior: 'deny', message: message || 'Пользователь отклонил' });
      return send(res, 200, { ok: true });
    }

    return send(res, 404, { error: 'нет такого метода' });
  } catch (e) {
    return send(res, 500, { error: e.message });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`Порт ${PORT} занят — мост, видимо, уже запущен.`);
    if (process.argv.includes('--open')) openApp();
    process.exit(0);
  }
  throw e;
});

function openApp() {
  if (!IS_ANDROID || EMBEDDED) return;
  const am = which('am');
  if (!am) return console.log('Не нашёл am — открой приложение вручную и вставь ключ.');
  spawn(am, ['start', '-n', APP_COMPONENT, '--es', 'pair', KEY, '--es', 'port', String(PORT)], { stdio: 'ignore' }).on('error', () => {});
}

server.listen(PORT, HOST, () => {
  const eng = engineStatus();
  console.log(`Claude Mobile мост ${VERSION}: http://${HOST}:${PORT}/`);
  console.log(`Ключ моста: ${KEY}`);
  console.log(`Движок: ${eng.mode} — ${eng.ok ? 'готов' : 'НЕ ГОТОВ'} (${eng.detail})`);
  console.log(`Токен: ${tokenKind(readToken())}`);
  if (process.argv.includes('--open')) openApp();
});

function shutdown() {
  for (const id of runs.keys()) stopRun(id);
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
