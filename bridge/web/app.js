// Claude Mobile — интерфейс. Общается с мостом по /api и /api/events (SSE).
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const { render, esc } = window.md;

  const MODES = [
    { id: 'manual', label: 'Спрашивать', hint: 'Каждое действие — с подтверждением' },
    { id: 'acceptEdits', label: 'Правки без вопросов', hint: 'Файлы правит сам, команды спрашивает' },
    { id: 'auto', label: 'Авто', hint: 'Сам решает, что безопасно' },
    { id: 'plan', label: 'План', hint: 'Только читает и предлагает план' },
    { id: 'bypassPermissions', label: 'Без вопросов', hint: 'Делает всё сам — осторожно' },
    { id: 'dontAsk', label: 'Не спрашивать', hint: 'Всё, что требует разрешения, запрещено' },
  ];
  const MODELS = [
    { id: '', label: 'По умолчанию', hint: 'Как настроено в Claude Code' },
    { id: 'opus', label: 'Opus', hint: 'Самая сильная' },
    { id: 'sonnet', label: 'Sonnet', hint: 'Быстрее и экономнее' },
    { id: 'haiku', label: 'Haiku', hint: 'Самая быстрая' },
  ];
  const EFFORTS = [
    { id: '', label: 'Эффорт: обычный', hint: 'Как настроено в Claude Code' },
    { id: 'low', label: 'Эффорт: низкий', hint: 'Быстро и дёшево, мало раздумий' },
    { id: 'medium', label: 'Эффорт: средний', hint: '' },
    { id: 'high', label: 'Эффорт: высокий', hint: 'Думает тщательнее' },
    { id: 'xhigh', label: 'Эффорт: очень высокий', hint: 'Для сложных задач' },
    { id: 'max', label: 'Эффорт: максимум', hint: 'Долго и дорого по лимитам' },
  ];
  const SUGGEST = [
    'Сколько свободного места на телефоне и что занимает больше всего?',
    'Покажи последние 10 фото в DCIM с размерами',
    'Что за устройство: модель, версия Android, батарея',
    'Напиши скрипт на Python, который переименует скриншоты по дате, и покажи план',
  ];

  const S = {
    chats: [], currentId: null, chat: null, running: new Set(), pending: new Map(),
    settings: {}, token: { kind: 'none' }, engine: { ok: false }, live: '', status: '', connected: false, android: false,
  };
  const isTouch = matchMedia('(pointer: coarse)').matches;

  // ---------- API ----------
  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    let data = null;
    try { data = await r.json(); } catch {}
    if (r.status === 401) { location.reload(); throw new Error('нужен ключ'); }
    if (!r.ok) throw new Error((data && data.error) || `HTTP ${r.status}`);
    return data;
  }
  function toast(text, ms = 2600) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = text;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }

  // ---------- события ----------
  let es;
  function connect() {
    es = new EventSource('/api/events');
    es.addEventListener('hello', (e) => {
      const st = JSON.parse(e.data);
      applyState(st);
      setConn(true);
      if (S.currentId) loadChat(S.currentId, true);
    });
    es.addEventListener('chats', (e) => { S.chats = JSON.parse(e.data); S.running = new Set(S.chats.filter((c) => c.running).map((c) => c.id)); renderChats(); });
    es.addEventListener('chat', (e) => {
      const d = JSON.parse(e.data);
      upsertChat(d.chat);
      if (d.chat.id === S.currentId && S.chat) { S.chat.messages = d.messages; S.chat.title = d.chat.title; S.live = ''; renderMessages(true); renderTitle(); }
    });
    es.addEventListener('turn', (e) => {
      const d = JSON.parse(e.data);
      if (d.chatId !== S.currentId || !S.chat) return;
      S.chat.messages[d.index] = d.turn;
      S.live = '';
      renderMessages();
    });
    es.addEventListener('delta', (e) => {
      const d = JSON.parse(e.data);
      if (d.chatId !== S.currentId) return;
      S.live += d.text;
      renderLive();
    });
    es.addEventListener('status', (e) => { const d = JSON.parse(e.data); if (d.chatId === S.currentId) setStatus(d.text); });
    es.addEventListener('run', (e) => {
      const d = JSON.parse(e.data);
      if (d.running) S.running.add(d.chatId); else S.running.delete(d.chatId);
      if (d.chatId === S.currentId && !d.running) { S.live = ''; setStatus(''); renderMessages(); }
      renderChats(); renderSend();
    });
    es.addEventListener('permission', (e) => { const p = JSON.parse(e.data); S.pending.set(p.id, p); if (p.chatId === S.currentId) renderMessages(); else toast('Claude ждёт разрешения в другом чате'); vibrate(); });
    es.addEventListener('permission-done', (e) => { const d = JSON.parse(e.data); if (S.pending.delete(d.id)) renderMessages(); });
    es.addEventListener('exec', (e) => { const d = JSON.parse(e.data); if (d.id === S.execId) consoleAppend(d.data); });
    es.addEventListener('exec-done', (e) => {
      const d = JSON.parse(e.data);
      if (d.id !== S.execId) return;
      consoleAppend(`\n[код ${d.code}]\n`, 'code');
      S.execId = null; $('#consoleRun').textContent = 'Пуск';
    });
    es.addEventListener('settings', (e) => { const d = JSON.parse(e.data); S.settings = d.settings; S.engine = d.engine; renderChips(); renderSideStatus(); });
    es.onerror = () => setConn(false);
  }
  function vibrate() { try { navigator.vibrate && navigator.vibrate(30); } catch {} }
  function setConn(on) { S.connected = on; const c = $('#conn'); c.className = 'conn ' + (on ? 'on' : 'off'); c.title = on ? 'Мост на связи' : 'Нет связи с мостом'; }

  function applyState(st) {
    S.chats = st.chats; S.settings = st.settings; S.token = st.token; S.engine = st.engine; S.android = st.android;
    S.embedded = !!st.embedded; S.storage = st.storage;
    S.running = new Set(st.chats.filter((c) => c.running).map((c) => c.id));
    S.pending = new Map((st.pending || []).map((p) => [p.id, p]));
    $('#aboutLine').textContent = `Мост ${st.version} · ${st.embedded ? 'встроенный Linux' : st.android ? 'Android (Termux)' : 'ПК (отладка)'}`;
    renderChats(); renderChips(); renderSideStatus(); renderSend();
    if (!S.currentId) renderMessages(true);
  }
  function upsertChat(c) {
    const i = S.chats.findIndex((x) => x.id === c.id);
    if (i >= 0) S.chats[i] = { ...S.chats[i], ...c }; else S.chats.unshift(c);
    S.chats.sort((a, b) => b.updated - a.updated);
    renderChats();
  }

  // ---------- чаты ----------
  async function loadChat(id, quiet) {
    try {
      const c = await api('GET', '/api/chats/' + id);
      S.currentId = id; S.chat = c; S.live = '';
      if (c.running) S.running.add(id);
      localStorage.setItem('cm_last', id);
      renderMessages(true); renderTitle(); renderChats(); renderSend();
    } catch (e) {
      if (!quiet) toast(e.message);
      if (S.currentId === id) { S.currentId = null; S.chat = null; renderMessages(true); renderTitle(); }
    }
  }
  function newChatView() {
    S.currentId = null; S.chat = null; S.live = ''; setStatus('');
    localStorage.removeItem('cm_last');
    renderMessages(true); renderTitle(); renderChats(); renderSend();
    closeSide();
    if (!isTouch) $('#input').focus();
  }

  async function send() {
    const input = $('#input');
    const text = input.value.trim();
    if (!text) return;
    if (S.currentId && S.running.has(S.currentId)) return;
    try {
      if (!S.currentId) {
        const c = await api('POST', '/api/chats');
        S.currentId = c.id; S.chat = c; localStorage.setItem('cm_last', c.id);
        upsertChat({ id: c.id, title: c.title, updated: c.updated });
      }
      input.value = ''; autosize();
      S.running.add(S.currentId); renderSend();
      setStatus('запускаю Claude Code…');
      await api('POST', `/api/chats/${S.currentId}/send`, { text });
    } catch (e) {
      S.running.delete(S.currentId); renderSend(); setStatus('');
      input.value = text; autosize();
      toast(e.message, 4500);
    }
  }
  async function stop() {
    if (!S.currentId) return;
    try { await api('POST', `/api/chats/${S.currentId}/stop`); } catch (e) { toast(e.message); }
  }

  // ---------- отрисовка ----------
  function renderChats() {
    const list = $('#chatList');
    if (!S.chats.length) { list.innerHTML = '<div class="empty">Пока пусто</div>'; return; }
    list.innerHTML = S.chats.map((c) => `<a href="#" data-id="${c.id}" class="${c.id === S.currentId ? 'active' : ''}"><span class="t">${esc(c.title || 'Без названия')}</span>${S.running.has(c.id) ? '<i class="spin"></i>' : ''}</a>`).join('');
  }
  function renderTitle() { $('#chatTitleText').textContent = S.chat ? S.chat.title : 'Новый чат'; }
  function renderChips() {
    const m = MODES.find((x) => x.id === S.settings.permissionMode) || MODES[0];
    const chip = $('#modeChip');
    chip.textContent = m.label;
    chip.classList.toggle('hot', m.id === 'bypassPermissions');
    const md = MODELS.find((x) => x.id === (S.settings.model || '')) || { label: S.settings.model };
    $('#modelChip').textContent = md.id === '' ? 'Модель' : md.label;
    const ef = EFFORTS.find((x) => x.id === (S.settings.effort || '')) || EFFORTS[0];
    $('#effortChip').textContent = ef.id ? '⚡ ' + ef.id : '⚡ эффорт';
    $('#effortChip').classList.toggle('hot', ef.id === 'max');
  }
  function renderSideStatus() {
    const pill = $('#tokenPill');
    const k = S.token.kind;
    pill.textContent = k === 'oauth' ? 'подписка' : k === 'apikey' ? 'API-ключ' : k === 'unknown' ? 'есть' : 'нет';
    pill.className = 'pill ' + (k === 'oauth' || k === 'apikey' || k === 'unknown' ? 'ok' : 'warn');
    $('#engineDot').className = 'dot ' + (S.engine.ok ? 'ok' : 'bad');
  }
  function renderSend() {
    const b = $('#sendBtn');
    const running = S.currentId && S.running.has(S.currentId);
    b.classList.toggle('stop', !!running);
    b.setAttribute('aria-label', running ? 'Остановить' : 'Отправить');
  }
  function setStatus(t) { S.status = t || ''; $('#statusLine').textContent = S.status; }

  const ICON_OK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>';
  const ICON_ERR = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function toolArg(name, input) {
    if (!input || typeof input !== 'object') return '';
    const n = name.replace(/^mcp__\w+__/, '');
    if (input.command) return input.command;
    if (input.file_path) return input.file_path;
    if (input.pattern) return input.pattern + (input.path ? '  в ' + input.path : '');
    if (input.url) return input.url;
    if (input.query) return input.query;
    if (n === 'TodoWrite' && Array.isArray(input.todos)) return input.todos.length + ' задач';
    if (input.description) return input.description;
    if (input.prompt) return input.prompt;
    const v = Object.values(input).find((x) => typeof x === 'string');
    return v || '';
  }
  function toolName(name) {
    return name.replace(/^mcp__android__/, 'android.').replace(/^mcp__(\w+)__/, '$1.');
  }
  function toolInputText(name, input) {
    if (input && typeof input.command === 'string' && Object.keys(input).length <= 3) return input.command;
    if (input && input.file_path && typeof input.content === 'string') return input.file_path + '\n\n' + input.content;
    if (input && input.file_path && typeof input.old_string === 'string') return `${input.file_path}\n\n− ${input.old_string}\n+ ${input.new_string}`;
    return JSON.stringify(input, null, 2);
  }
  function renderTool(b, running) {
    const state = b.result == null ? (running ? '<span class="tstate run"></span>' : '<span class="tstate"></span>') : b.isError ? `<span class="tstate err">${ICON_ERR}</span>` : `<span class="tstate ok">${ICON_OK}</span>`;
    const result = b.result == null ? '' : `<div class="lbl">Результат</div><pre class="${b.isError ? 'err' : ''}">${esc(b.result.length > 6000 ? b.result.slice(0, 6000) + '\n…' : b.result) || '(пусто)'}</pre>`;
    return `<details class="tool" data-tool="${esc(b.id || '')}"><summary>${state}<span class="tname">${esc(toolName(b.name))}</span><span class="targ">${esc(toolArg(b.name, b.input).split('\n')[0])}</span></summary>` +
      `<div class="tbody"><div class="lbl">Вход</div><pre>${esc(toolInputText(b.name, b.input))}</pre>${result}</div></details>`;
  }
  function renderPerm(p) {
    const arg = toolInputText(p.tool, p.input);
    return `<div class="perm" data-perm="${p.id}"><div class="ph">Claude хочет выполнить <b>${esc(toolName(p.tool))}</b></div><pre>${esc(arg.length > 3000 ? arg.slice(0, 3000) + '\n…' : arg)}</pre>` +
      `<div class="pb"><button class="btn small primary" data-allow="${p.id}">Разрешить</button><button class="btn small" data-always="${p.id}">Разрешать всё в этом ответе</button><button class="btn small danger" data-deny="${p.id}">Отклонить</button></div></div>`;
  }
  function renderAssistant(m, isLast, running) {
    let h = '';
    for (const b of m.blocks || []) {
      if (b.type === 'text') h += `<div class="md">${render(b.text)}</div>`;
      else if (b.type === 'tool') h += renderTool(b, running && isLast);
      else if (b.type === 'thinking') h += `<details class="thinking"><summary>Размышления</summary><div>${esc(b.text)}</div></details>`;
      else if (b.type === 'error') h += `<div class="errblock">${esc(b.text)}</div>`;
    }
    if (isLast && running) h += `<div class="md live ${S.live ? '' : 'live-cursor'}" id="live">${S.live ? render(S.live) : ''}</div>`;
    if (m.done && m.done.ok) {
      const bits = [];
      if (m.done.ms) bits.push((m.done.ms / 1000).toFixed(1) + ' с');
      if (m.done.turns > 1) bits.push(m.done.turns + ' шагов');
      h += `<div class="meta"><span>${bits.join(' · ')}</span><button data-copymsg aria-label="Копировать"><svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg></button></div>`;
    }
    return h;
  }
  function renderMessages(forceBottom) {
    const box = $('#messages');
    const sc = $('#scroller');
    const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120;
    if (!S.chat || !S.chat.messages.length) {
      box.innerHTML = hero();
      return;
    }
    const running = S.running.has(S.currentId);
    const msgs = S.chat.messages;
    const openTools = new Set([...box.querySelectorAll('details[open][data-tool]')].map((d) => d.dataset.tool));
    let h = '';
    msgs.forEach((m, i) => {
      if (m.role === 'user') h += `<div class="msg user"><div class="bubble">${esc(m.text)}</div></div>`;
      else h += `<div class="msg assistant" data-i="${i}">${renderAssistant(m, i === msgs.length - 1, running)}</div>`;
    });
    const perms = [...S.pending.values()].filter((p) => p.chatId === S.currentId);
    if (perms.length) h += `<div class="msg assistant">${perms.map(renderPerm).join('')}</div>`;
    box.innerHTML = h;
    box.querySelectorAll('details[data-tool]').forEach((d) => { if (openTools.has(d.dataset.tool)) d.open = true; });
    if (forceBottom || nearBottom || perms.length) sc.scrollTop = sc.scrollHeight;
  }
  let liveRaf = 0;
  function renderLive() {
    if (liveRaf) return;
    liveRaf = requestAnimationFrame(() => {
      liveRaf = 0;
      const el = $('#live');
      if (!el) return renderMessages();
      const sc = $('#scroller');
      const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160;
      el.innerHTML = render(S.live);
      el.classList.toggle('live-cursor', !S.live);
      if (nearBottom) sc.scrollTop = sc.scrollHeight;
    });
  }
  function hero() {
    let warn = '';
    if (!S.engine.ok) warn = `<div class="warnbox">Движок не готов: ${esc(S.engine.detail || 'Claude Code не найден')}. <button data-open="settings">Настройки</button></div>`;
    else if (S.token.kind === 'none' && S.android) warn = `<div class="warnbox">Токен не задан. Без него Claude Code попросит войти. <button data-open="token">Вставить токен</button></div>`;
    return `<div class="hero"><img src="icon.svg" alt=""><h1>${greeting()}</h1><p>Claude Code на этом телефоне</p>${warn}<div class="suggest">${SUGGEST.map((s) => `<button data-suggest>${esc(s)}</button>`).join('')}</div></div>`;
  }
  function greeting() {
    const h = new Date().getHours();
    return h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
  }

  // ---------- меню и листы ----------
  function openMenu(anchor, items, onPick) {
    const menu = $('#popMenu');
    menu.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : `<button data-i="${i}" class="${it.sel ? 'sel' : ''} ${it.danger ? 'danger' : ''}">${esc(it.label)}${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</button>`).join('');
    menu.hidden = false;
    const r = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    let left = Math.min(Math.max(8, r.left), innerWidth - mw - 8);
    let top = r.bottom + 6;
    if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
    menu.style.left = left + 'px'; menu.style.top = top + 'px';
    menu.onclick = (e) => {
      const b = e.target.closest('button[data-i]');
      if (!b) return;
      closeMenu();
      onPick(items[+b.dataset.i]);
    };
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
    function outside(e) { if (!menu.contains(e.target)) { closeMenu(); } }
    function closeMenu() { menu.hidden = true; document.removeEventListener('pointerdown', outside, true); }
    menu._close = closeMenu;
  }
  function openSheet(id) {
    closeSide();
    $('#sheetScrim').hidden = false;
    $(id).hidden = false;
    if (id === '#tokenSheet') fillToken();
    if (id === '#settingsSheet') fillSettings();
  }
  function closeSheets() {
    $('#sheetScrim').hidden = true;
    document.querySelectorAll('.sheet').forEach((s) => (s.hidden = true));
  }
  function anySheetOpen() { return [...document.querySelectorAll('.sheet')].some((s) => !s.hidden); }

  function fillToken() {
    const k = S.token.kind;
    const label = k === 'oauth' ? 'Токен подписки' : k === 'apikey' ? 'Ключ API (тратит кредиты API)' : k === 'unknown' ? 'Токен неизвестного вида' : 'Токен не задан';
    $('#tokenStatus').innerHTML = `<span class="dot ${k === 'none' ? 'bad' : 'ok'}"></span><div><div>${label}</div>${S.token.masked ? `<code>${esc(S.token.masked)}</code>` : '<span class="muted small">Claude Code будет использовать свой вход, если он есть</span>'}</div>`;
    $('#tokenDelete').hidden = k === 'none';
    $('#tokenInput').value = '';
  }
  function fillSettings() {
    const e = S.engine;
    const modeName = S.embedded ? 'встроенный Linux' : e.mode === 'proot' ? 'proot-distro' : 'напрямую';
    $('#engineCard').innerHTML = `<span class="dot ${e.ok ? 'ok' : 'bad'}"></span><div><div>Claude Code: ${modeName} — ${e.ok ? 'готов' : 'не готов'}</div><div class="ed">${esc(e.detail || '')}</div></div>`;
    $('#engineFields').hidden = S.embedded;
    const A = window.CMAndroid;
    $('#systemBox').hidden = !(A && A.restart);
    if (A && A.hasStorage) {
      const has = A.hasStorage();
      $('#storageState').textContent = has ? (S.storage ? 'Файлы телефона: есть (/sdcard)' : 'Файлы: доступ дан, нужен перезапуск моста') : 'Файлы телефона: нет доступа';
      $('#storageState').className = has && S.storage ? 'ok' : '';
      $('#sysStorage').hidden = has;
    }
    $('#sysAppUpdate').hidden = !(A && A.checkUpdate);
    if (A && A.appVersion) $('#appVersion').textContent = 'Приложение ' + A.appVersion();
    $('#cwdInput').value = S.settings.cwd || '';
    $('#engineSel').value = S.settings.engine || 'auto';
    $('#claudePathInput').value = S.settings.claudePath || 'claude';
    $('#distroInput').value = S.settings.distro || 'ubuntu';
  }
  async function readClipboard() {
    if (window.CMAndroid && CMAndroid.getClipboard) return CMAndroid.getClipboard();
    if (navigator.clipboard && navigator.clipboard.readText) return navigator.clipboard.readText();
    throw new Error('Нет доступа к буферу — вставь вручную');
  }
  function writeClipboard(text) {
    if (window.CMAndroid && CMAndroid.copy) { CMAndroid.copy(text); return Promise.resolve(); }
    if (navigator.clipboard) return navigator.clipboard.writeText(text);
    return Promise.reject(new Error('нет буфера'));
  }

  function openSide() { $('#app').classList.add('side-open'); }
  function closeSide() { $('#app').classList.remove('side-open'); }

  function autosize() {
    const t = $('#input');
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, innerHeight * 0.4) + 'px';
  }

  // назад в Android: закрыть меню/лист/панель, иначе вернуть false
  window.cmBack = function () {
    const menu = $('#popMenu');
    if (!menu.hidden) { menu._close && menu._close(); return true; }
    if (anySheetOpen()) { closeSheets(); return true; }
    if ($('#app').classList.contains('side-open')) { closeSide(); return true; }
    if (S.currentId) { newChatView(); return true; }
    return false;
  };

  // ---------- обработчики ----------
  $('#openSide').onclick = openSide;
  $('#closeSide').onclick = closeSide;
  $('#scrim').onclick = closeSide;
  $('#newChat').onclick = newChatView;
  $('#newChatTop').onclick = newChatView;
  $('#openToken').onclick = () => openSheet('#tokenSheet');
  $('#openSettings').onclick = () => openSheet('#settingsSheet');
  $('#sheetScrim').onclick = closeSheets;

  $('#chatList').onclick = (e) => {
    const a = e.target.closest('a[data-id]');
    if (!a) return;
    e.preventDefault();
    closeSide();
    loadChat(a.dataset.id);
  };

  $('#chatTitle').onclick = () => {
    if (!S.chat) return;
    openMenu($('#chatTitle'), [
      { id: 'rename', label: 'Переименовать' },
      { id: 'copy', label: 'Копировать ID сессии', hint: S.chat.sessionId ? S.chat.sessionId.slice(0, 18) + '…' : 'ещё нет' },
      '-',
      { id: 'delete', label: 'Удалить чат', danger: true },
    ], async (it) => {
      if (it.id === 'rename') {
        const t = prompt('Название чата', S.chat.title);
        if (t && t.trim()) { await api('PATCH', '/api/chats/' + S.chat.id, { title: t.trim() }); S.chat.title = t.trim(); renderTitle(); }
      } else if (it.id === 'copy' && S.chat.sessionId) {
        writeClipboard(S.chat.sessionId).then(() => toast('Скопировано'), () => {});
      } else if (it.id === 'delete') {
        if (confirm('Удалить чат «' + S.chat.title + '»?')) { await api('DELETE', '/api/chats/' + S.chat.id); newChatView(); }
      }
    });
  };

  $('#modeChip').onclick = () => openMenu($('#modeChip'), MODES.map((m) => ({ ...m, sel: m.id === S.settings.permissionMode })), async (it) => {
    try { const st = await api('POST', '/api/settings', { permissionMode: it.id }); S.settings = st.settings; renderChips(); } catch (e) { toast(e.message); }
  });
  $('#effortChip').onclick = () => openMenu($('#effortChip'), EFFORTS.map((m) => ({ ...m, sel: m.id === (S.settings.effort || '') })), async (it) => {
    try { const st = await api('POST', '/api/settings', { effort: it.id }); S.settings = st.settings; renderChips(); } catch (e) { toast(e.message); }
  });
  $('#modelChip').onclick = () => openMenu($('#modelChip'), [...MODELS.map((m) => ({ ...m, sel: m.id === (S.settings.model || '') })), '-', { id: '__custom', label: 'Другая…', hint: 'Полное имя модели' }], async (it) => {
    let model = it.id;
    if (model === '__custom') { model = prompt('Имя модели', S.settings.model || ''); if (model == null) return; model = model.trim(); }
    try { const st = await api('POST', '/api/settings', { model }); S.settings = st.settings; renderChips(); } catch (e) { toast(e.message); }
  });

  $('#sendBtn').onclick = () => (S.currentId && S.running.has(S.currentId) ? stop() : send());
  $('#input').addEventListener('input', autosize);
  $('#input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !isTouch) { e.preventDefault(); send(); }
  });

  $('#scroller').addEventListener('scroll', () => $('#topbar').classList.toggle('scrolled', $('#scroller').scrollTop > 4), { passive: true });

  $('#messages').addEventListener('click', async (e) => {
    const t = e.target;
    const sug = t.closest('[data-suggest]');
    if (sug) { $('#input').value = sug.textContent; autosize(); $('#input').focus(); return; }
    const op = t.closest('[data-open]');
    if (op) return openSheet(op.dataset.open === 'token' ? '#tokenSheet' : '#settingsSheet');
    const cp = t.closest('[data-copy]');
    if (cp) { writeClipboard(cp.closest('pre').querySelector('code').textContent).then(() => toast('Скопировано'), () => toast('Не удалось скопировать')); return; }
    const cm = t.closest('[data-copymsg]');
    if (cm) {
      const i = +cm.closest('.msg').dataset.i;
      const m = S.chat.messages[i];
      const text = (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
      writeClipboard(text).then(() => toast('Скопировано'), () => toast('Не удалось скопировать'));
      return;
    }
    const pb = t.closest('[data-allow],[data-always],[data-deny]');
    if (pb) {
      const id = pb.dataset.allow || pb.dataset.always || pb.dataset.deny;
      const body = pb.dataset.deny ? { allow: false } : { allow: true, always: !!pb.dataset.always };
      pb.closest('.perm').querySelectorAll('button').forEach((b) => (b.disabled = true));
      try { await api('POST', '/api/permission/' + id, body); } catch (err) { toast(err.message); }
      S.pending.delete(id); renderMessages();
    }
  });

  // токен
  $('#tokenShow').onclick = () => { const i = $('#tokenInput'); i.type = i.type === 'password' ? 'text' : 'password'; };
  $('#tokenPaste').onclick = async () => {
    try { const t = (await readClipboard() || '').trim(); if (!t) return toast('Буфер пуст'); $('#tokenInput').value = t; toast('Вставлено — проверь и сохрани'); } catch (e) { toast(e.message); }
  };
  $('#tokenSave').onclick = async () => {
    const t = $('#tokenInput').value.trim();
    if (!t) return toast('Вставь токен');
    if (!/^sk-ant-/.test(t) && !confirm('Токен не похож на sk-ant-…. Всё равно сохранить?')) return;
    try { S.token = await api('POST', '/api/token', { token: t }); renderSideStatus(); fillToken(); toast('Токен сохранён'); if (!S.chat) renderMessages(true); } catch (e) { toast(e.message); }
  };
  $('#tokenDelete').onclick = async () => {
    if (!confirm('Удалить токен с телефона?')) return;
    try { S.token = await api('DELETE', '/api/token'); renderSideStatus(); fillToken(); toast('Токен удалён'); } catch (e) { toast(e.message); }
  };

  // настройки
  $('#settingsSave').onclick = async () => {
    try {
      const st = await api('POST', '/api/settings', {
        cwd: $('#cwdInput').value.trim(), engine: $('#engineSel').value,
        claudePath: $('#claudePathInput').value.trim(), distro: $('#distroInput').value.trim(),
      });
      applyState(st); fillSettings(); toast('Сохранено');
    } catch (e) { toast(e.message); }
  };

  // система (только во встроенной версии)
  const A = () => window.CMAndroid;
  $('#sysStorage').onclick = () => A() && A().requestStorage();
  $('#sysRestart').onclick = () => { if (A() && confirm('Перезапустить мост? Идущие ответы прервутся.')) { A().restart(); toast('Перезапускаю…'); setTimeout(() => location.reload(), 4000); } };
  $('#sysUpdate').onclick = () => { if (A() && confirm('Обновить Claude Code? Мост перезапустится.')) A().updateClaude(); };
  $('#sysAppUpdate').onclick = () => A() && A().checkUpdate();
  $('#sysLog').onclick = () => {
    const box = $('#sysLogBox');
    box.hidden = !box.hidden;
    if (!box.hidden) { box.textContent = (A() && A().bridgeLog()) || '(пусто)'; box.scrollTop = box.scrollHeight; }
  };

  // консоль
  function consoleAppend(text, cls) {
    const out = $('#consoleOut');
    const near = out.scrollHeight - out.scrollTop - out.clientHeight < 60;
    if (cls) { const s = document.createElement('span'); s.className = cls; s.textContent = text; out.appendChild(s); }
    else out.appendChild(document.createTextNode(text));
    if (out.textContent.length > 200000) out.textContent = out.textContent.slice(-150000);
    if (near) out.scrollTop = out.scrollHeight;
  }
  async function consoleRun() {
    if (S.execId) { try { await api('POST', `/api/exec/${S.execId}/kill`); } catch {} return; }
    const cmd = $('#consoleInput').value.trim();
    if (!cmd) return;
    consoleAppend(`$ ${cmd}\n`, 'cmd');
    $('#consoleInput').value = '';
    try {
      const r = await api('POST', '/api/exec', { command: cmd });
      S.execId = r.id; $('#consoleRun').textContent = 'Стоп';
    } catch (e) { consoleAppend(e.message + '\n', 'code'); }
  }
  $('#openConsole').onclick = () => { openSheet('#consoleSheet'); if (!isTouch) $('#consoleInput').focus(); };
  $('#consoleRun').onclick = consoleRun;
  $('#consoleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); consoleRun(); } });

  // ---------- старт ----------
  connect();
  const last = localStorage.getItem('cm_last');
  if (last) loadChat(last, true); else renderMessages(true);
  autosize();
})();
