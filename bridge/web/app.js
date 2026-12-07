// Claude Mobile — интерфейс. Общается с мостом по /api и /api/events (SSE).
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const { render, esc } = window.md;

  const MODES = [
    { id: 'manual', label: 'Спрашивать', short: 'Спраш.', hint: 'Каждое действие — с подтверждением' },
    { id: 'acceptEdits', label: 'Правки без вопросов', short: 'Правки', hint: 'Файлы правит сам, команды спрашивает' },
    { id: 'auto', label: 'Авто', hint: 'Сам решает, что безопасно' },
    { id: 'plan', label: 'План', hint: 'Только читает и предлагает план' },
    { id: 'bypassPermissions', label: 'Без вопросов', short: 'Без вопр.', hint: 'Делает всё сам — осторожно' },
    { id: 'dontAsk', label: 'Не спрашивать', short: 'Запрет', hint: 'Всё, что требует разрешения, запрещено' },
  ];
  const CLAUDE_MODELS = [
    { id: '', label: 'По умолчанию', short: 'Модель', hint: 'Как настроено в Claude Code' },
    { id: 'claude-fable-5-2', label: 'Fable 5.2', hint: 'claude-fable-5-2 · новейшая и самая сильная' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', hint: 'claude-opus-5-5 · для сложных задач' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', hint: 'claude-sonnet-5-5 · быстрее и экономнее' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', hint: 'claude-haiku-5-5 · самая быстрая' },
  ];
  const CLAUDE_OLD = [
    { id: 'claude-opus-4-8', label: 'Opus 4.8', hint: 'claude-opus-4-8' },
    { id: 'claude-opus-4-7', label: 'Opus 4.7', hint: 'claude-opus-4-7' },
    { id: 'claude-opus-4-6', label: 'Opus 4.6', hint: 'claude-opus-4-6' },
    { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', hint: 'claude-sonnet-4-6' },
    { id: 'claude-sonnet-4-5', label: 'Sonnet 4.5', hint: 'claude-sonnet-4-5' },
    { id: 'claude-haiku-4-5', label: 'Haiku 4.5', hint: 'claude-haiku-4-5' },
  ];
  const CLAUDE_ALIASES = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable' };
  const GEMINI_MODELS = [
    { id: '', label: 'Gemini · авто', short: 'Gemini', hint: 'Gemini CLI сам выбирает Pro или Flash' },
    { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', short: '3.1 Pro', hint: 'gemini-3.1-pro-preview · самая сильная, превью' },
    { id: 'gemini-3-pro-preview', label: 'Gemini 3 Pro', short: '3 Pro', hint: 'gemini-3-pro-preview · превью' },
    { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash', short: '3 Flash', hint: 'gemini-3-flash-preview · быстрая, превью' },
    { id: 'gemini-3.1-flash-lite-preview', label: 'Gemini 3.1 Flash-Lite', short: '3.1 Lite', hint: 'gemini-3.1-flash-lite-preview · самая лёгкая' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', short: '2.5 Pro', hint: 'gemini-2.5-pro' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', short: '2.5 Flash', hint: 'gemini-2.5-flash' },
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', short: '2.5 Lite', hint: 'gemini-2.5-flash-lite' },
  ];
  const EFFORTS = [
    { id: '', label: 'Обычный', color: '', hint: 'Как настроено в Claude Code' },
    { id: 'low', label: 'Низкий', color: '#6fbf73', hint: 'low · быстро и дёшево, мало раздумий' },
    { id: 'medium', label: 'Средний', color: '#4fb3c9', hint: 'medium' },
    { id: 'high', label: 'Высокий', color: '#e0b35a', hint: 'high · думает тщательнее' },
    { id: 'xhigh', label: 'Очень высокий', color: '#e8874f', hint: 'xhigh · для сложных задач' },
    { id: 'max', label: 'Максимум', color: '#e5534b', hint: 'max · долго и дорого по лимитам' },
  ];
  const edot = (e) => `<i class="edot${e.color ? '' : ' none'}" style="--c:${e.color || 'transparent'}"></i>`;
  const SUGGEST = [
    'Сколько свободного места на телефоне и что занимает больше всего?',
    'Покажи последние 10 фото в DCIM с размерами',
    'Что за устройство: модель, версия Android, батарея',
    'Напиши скрипт на Python, который переименует скриншоты по дате, и покажи план',
  ];

  const S = {
    chats: [], currentId: null, chat: null, running: new Set(), pending: new Map(),
    settings: {}, token: { kind: 'none' }, engine: { ok: false }, live: '', status: '', connected: false, android: false,
    agents: [], draftAgent: '', attach: [], usage: {}, gemini: {}, gemSeq: 0, gemLog: '', tokTab: 'claude', agy: {}, agySeq: 0, agyLog: '', folders: [], draftFolder: '',
  };
  const isAgy = () => S.settings.provider === 'agy';
  const isGem = () => S.settings.provider === 'gemini' || isAgy(); // «не Claude»: Antigravity или Gemini CLI
  const provName = () => (isAgy() ? 'Antigravity' : isGem() ? 'Gemini' : 'Claude');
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
    es.addEventListener('context', (e) => {
      const d = JSON.parse(e.data);
      if (d.chatId !== S.currentId || !S.chat) return;
      S.chat.context = d.context; renderCtx();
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
    es.addEventListener('usage', (e) => { S.usage = JSON.parse(e.data) || {}; renderUsage(); });
    es.addEventListener('agy-usage', (e) => { S.agy = { ...(S.agy || {}), quota: JSON.parse(e.data) }; renderUsage(); });
    es.addEventListener('folders', (e) => { S.folders = JSON.parse(e.data) || []; renderChats(); renderTitle(); });
    es.addEventListener('gemini', (e) => { S.gemSeq++; S.gemini = JSON.parse(e.data); fillGemini(); renderChips(); });
    es.addEventListener('gemini-login', (e) => {
      S.gemSeq++;
      const L = JSON.parse(e.data);
      const was = (S.gemini.login || {}).state;
      S.gemini.login = L;
      if (L.state === 'ok' && was !== 'ok') toast('Вход в Gemini выполнен');
      fillGemini();
    });
    es.addEventListener('gemini-install', (e) => { S.gemLog = (S.gemLog + JSON.parse(e.data).data).slice(-6000); fillGemini(); });
    es.addEventListener('agy', (e) => {
      S.agySeq++;
      const d = JSON.parse(e.data);
      const was = ((S.agy || {}).login || {}).state;
      S.agy = d;
      if (d.login && d.login.state === 'ok' && was && was !== 'ok') toast('Вход в Google выполнен');
      fillGemini(); renderChips();
    });
    es.addEventListener('agy-install', (e) => { S.agyLog = (S.agyLog + JSON.parse(e.data).data).slice(-6000); fillGemini(); });
    es.addEventListener('agy-install-done', (e) => { const d = JSON.parse(e.data); toast(d.code === 0 ? 'Antigravity CLI установлен' : 'Установка не удалась (код ' + d.code + ') — смотри журнал', 4000); });
    es.addEventListener('gemini-install-done', (e) => { const d = JSON.parse(e.data); toast(d.code === 0 ? 'Gemini CLI установлен' : 'Установка не удалась (код ' + d.code + ') — смотри журнал', 4000); });
    es.onerror = () => setConn(false);
  }
  function vibrate() { try { navigator.vibrate && navigator.vibrate(30); } catch {} }
  function setConn(on) { S.connected = on; const c = $('#conn'); c.className = 'conn ' + (on ? 'on' : 'off'); c.title = on ? 'Мост на связи' : 'Нет связи с мостом'; }

  function applyState(st) {
    S.chats = st.chats; S.settings = st.settings; S.token = st.token; S.engine = st.engine; S.android = st.android;
    S.embedded = !!st.embedded; S.storage = st.storage; S.usage = st.usage || {}; S.gemini = st.gemini || {}; S.agy = st.agy || {}; S.folders = st.folders || [];
    S.running = new Set(st.chats.filter((c) => c.running).map((c) => c.id));
    S.pending = new Map((st.pending || []).map((p) => [p.id, p]));
    $('#aboutLine').textContent = `Мост ${st.version} · ${st.embedded ? 'встроенный Linux' : st.android ? 'Android (Termux)' : 'ПК (отладка)'}`;
    renderChats(); renderChips(); renderSideStatus(); renderSend();
    if (!S.currentId) renderMessages(true);
    if (!$('#tokenSheet').hidden) fillToken();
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
      renderMessages(true); renderTitle(); renderChats(); renderSend(); renderCtx(); renderAgentBar();
    } catch (e) {
      if (!quiet) toast(e.message);
      if (S.currentId === id) { S.currentId = null; S.chat = null; renderMessages(true); renderTitle(); }
    }
  }
  function newChatView() {
    S.currentId = null; S.chat = null; S.live = ''; S.draftFolder = ''; setStatus('');
    localStorage.removeItem('cm_last');
    renderMessages(true); renderTitle(); renderChats(); renderSend(); renderCtx(); renderAgentBar();
    closeSide();
    if (!isTouch) $('#input').focus();
  }

  async function send(raw) {
    const input = $('#input');
    const text = raw || input.value.trim();
    const files = raw ? [] : S.attach.filter((a) => a.path);
    if (!raw && S.attach.some((a) => !a.path && !a.error)) return toast('Дождись, пока файлы загрузятся');
    if (!text && !files.length) return;
    // /autocompact [on|off] — переключатель приложения, не сообщение движку
    const ac = !files.length && text.match(/^\/autocompact\b\s*(\S*)/i);
    if (ac) {
      const a = ac[1].toLowerCase();
      const v = /^(on|вкл|1|да)/.test(a) ? true : /^(off|выкл|0|нет)/.test(a) ? false : S.settings.autoCompact === false;
      try {
        const st = await api('POST', '/api/settings', { autoCompact: v }); S.settings = st.settings;
        if (!raw) { input.value = ''; autosize(); hideSlash(); }
        toast('Автосжатие ' + (v ? 'включено' : 'выключено') + (v && isAgy() ? ' — сожму чат на 80 % окна' : !v && isAgy() ? ' (у самого предела Antigravity всё равно сожмёт сам)' : ''), 3500);
      } catch (e) { toast(e.message); }
      return;
    }
    if (S.currentId && S.running.has(S.currentId)) return;
    try {
      if (!S.currentId) {
        const c = await api('POST', '/api/chats', { agent: S.draftAgent || undefined, folderId: S.draftFolder || undefined });
        S.currentId = c.id; S.chat = c; S.draftAgent = ''; S.draftFolder = ''; localStorage.setItem('cm_last', c.id);
        upsertChat({ id: c.id, title: c.title, updated: c.updated, folderId: c.folderId || '' });
      }
      if (!raw) { input.value = ''; autosize(); hideSlash(); }
      S.running.add(S.currentId); renderSend();
      setStatus(/^\/compact\b/.test(text) ? 'сжимаю контекст…' : isAgy() ? 'запускаю Antigravity…' : isGem() ? 'запускаю Gemini…' : 'запускаю Claude Code…');
      await api('POST', `/api/chats/${S.currentId}/send`, { text, files: files.map((f) => ({ path: f.path })) });
      if (!raw) { S.attach = []; renderAttach(); }
    } catch (e) {
      S.running.delete(S.currentId); renderSend(); setStatus('');
      if (!raw) { input.value = text; autosize(); }
      toast(e.message, 4500);
    }
  }
  async function stop() {
    if (!S.currentId) return;
    try { await api('POST', `/api/chats/${S.currentId}/stop`); } catch (e) { toast(e.message); }
  }

  // ---------- отрисовка ----------
  const folderOf = (id) => (S.folders || []).find((f) => f.id === id) || null;
  const foldState = () => { try { return JSON.parse(localStorage.getItem('cm_fold') || '{}') || {}; } catch { return {}; } };
  const I_CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
  const I_FOLD = '<svg class="fic" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  function renderChats() {
    const list = $('#chatList');
    const folds = S.folders || [];
    const closed = foldState();
    const item = (c) => `<a href="#" data-id="${c.id}" class="${c.id === S.currentId ? 'active' : ''}"><span class="t">${esc(c.title || 'Без названия')}</span>${S.running.has(c.id) ? '<i class="spin"></i>' : ''}<button class="more" data-more="${c.id}" aria-label="Действия с чатом">⋯</button></a>`;
    let html = `<div class="side-label row"><span>Папки</span><button class="more on" data-fadd="1" title="Новая папка" aria-label="Новая папка">+</button></div>`;
    html += folds.map((f) => {
      const cs = S.chats.filter((c) => c.folderId === f.id);
      const open = !closed[f.id] || cs.some((c) => c.id === S.currentId) && closed[f.id] === 'auto';
      return `<div class="folder${open ? ' open' : ''}"><div class="fhead" data-ftoggle="${f.id}" title="${esc(f.cwd || 'рабочая папка — общая из настроек')}">${I_CHEV}${I_FOLD}<span class="t">${esc(f.name)}</span>` +
        `${cs.some((c) => S.running.has(c.id)) ? '<i class="spin"></i>' : ''}<span class="fcount">${cs.length || ''}</span>` +
        `<button class="more" data-fnew="${f.id}" title="Новый чат в папке" aria-label="Новый чат в папке">+</button><button class="more" data-fmore="${f.id}" aria-label="Действия с папкой">⋯</button></div>` +
        (open ? `<div class="fchats">${cs.map(item).join('') || '<div class="empty small">Пусто — «+» создаст чат здесь</div>'}</div>` : '') + '</div>';
    }).join('');
    if (!folds.length) html += '<div class="empty small">Папка — группа чатов со своей рабочей папкой на телефоне</div>';
    const loose = S.chats.filter((c) => !c.folderId || !folderOf(c.folderId));
    html += '<div class="side-label">Чаты</div>' + (loose.map(item).join('') || '<div class="empty">Пока пусто</div>');
    list.innerHTML = html;
  }
  function renderTitle() {
    const f = folderOf(S.chat ? S.chat.folderId : S.draftFolder);
    $('#chatTitleText').textContent = (f ? f.name + ' / ' : '') + (S.chat ? S.chat.title : 'Новый чат');
  }
  function renderChips() {
    const m = MODES.find((x) => x.id === S.settings.permissionMode) || MODES[0];
    const chip = $('#modeChip');
    chip.textContent = m.short || m.label;
    chip.classList.toggle('hot', m.id === 'bypassPermissions');
    const gem = isGem();
    let ml;
    if (isAgy()) {
      const id = S.settings.agyModel || '';
      const m = ((S.agy || {}).models || []).find((x) => x.id === id);
      ml = !id ? 'Antigravity' : agyShort(m ? m.label : id);
    } else if (gem) {
      const g = GEMINI_MODELS.find((x) => x.id === (S.settings.geminiModel || ''));
      ml = g ? g.short : S.settings.geminiModel;
    } else {
      const id = S.settings.model || '';
      const c = [...CLAUDE_MODELS, ...CLAUDE_OLD].find((x) => x.id === id);
      ml = c ? c.short || c.label : CLAUDE_ALIASES[id] || id;
    }
    $('#modelChip').innerHTML = (gem ? '<i class="prov gem"></i>' : '') + esc(ml);
    const ef = EFFORTS.find((x) => x.id === (S.settings.effort || '')) || EFFORTS[0];
    const ec = $('#effortChip');
    ec.className = 'chip effort';
    ec.innerHTML = edot(ef);
    ec.title = 'Эффорт: ' + ef.label.toLowerCase();
    ec.hidden = gem;
    $('#agentsTop').hidden = gem;
    $('#input').placeholder = 'Напиши ' + provName() + '…';
    renderAgentBar();
    renderUsage();
    renderCtx();
    const hk = (S.settings.provider || 'claude') + (gem && provReady() ? '1' : '0');
    if (S.heroKey !== hk) { S.heroKey = hk; if (!S.currentId && S.connected) renderMessages(true); }
  }

  // ---------- лимиты подписки (rate_limit_event из Claude Code) ----------
  const U_LABEL = { five_hour: '5 часов', seven_day: 'Неделя', seven_day_opus: 'Неделя · Opus', seven_day_sonnet: 'Неделя · Sonnet' };
  const U_ORDER = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'];
  function usageRows() {
    const now = Date.now();
    return Object.entries(S.usage || {}).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => {
      const reset = v.resetsAt ? (v.resetsAt < 1e12 ? v.resetsAt * 1000 : v.resetsAt) : 0;
      const expired = !!reset && reset < now;
      let pct = typeof v.utilization === 'number' ? (v.utilization <= 1 ? v.utilization * 100 : v.utilization) : null;
      if (expired) pct = 0;
      return { k, label: U_LABEL[k] || k, pct: pct == null ? null : Math.min(100, Math.round(pct)), reset: expired ? 0 : reset, status: expired ? 'allowed' : v.status, at: v.at };
    }).sort((a, b) => (U_ORDER.indexOf(a.k) + 1 || 99) - (U_ORDER.indexOf(b.k) + 1 || 99));
  }
  function fmtLeft(t) {
    let m = Math.max(1, Math.round((t - Date.now()) / 60000));
    const d = Math.floor(m / 1440); m -= d * 1440;
    const h = Math.floor(m / 60); m -= h * 60;
    return 'через ' + (d ? d + ' дн ' + (h ? h + ' ч' : '') : h ? h + ' ч ' + (m ? m + ' мин' : '') : m + ' мин').trim();
  }
  const U_STATUS = { allowed: 'в норме', allowed_warning: 'близко к лимиту', rejected: 'лимит исчерпан' };
  // лимиты Antigravity — из `agy usage`: used — израсходованная доля, %
  function agyRows() {
    const q = (S.agy || {}).quota || {};
    const now = Date.now();
    return (q.rows || []).map((r) => {
      const expired = r.reset && r.reset < now;
      return { k: r.label, label: r.label, pct: expired ? 0 : r.used, reset: expired ? 0 : r.reset || 0, resetText: r.resetText || '', status: !expired && r.used >= 100 ? 'rejected' : 'allowed', at: q.at };
    });
  }
  function renderUsage() {
    const b = $('#usageRing');
    const agyOn = isAgy();
    const rows = agyOn ? agyRows() : usageRows();
    // у Google групп и окон много — на кольце самый заполненный лимит
    const main = agyOn ? rows.slice().sort((x, y) => y.pct - x.pct)[0] || ((S.agy || {}).signedIn === true ? { pct: null, status: '', label: '' } : null)
      : rows.find((r) => r.k === 'five_hour') || rows[0];
    if (!main || (isGem() && !agyOn)) { b.hidden = true; return; }
    b.hidden = false;
    const rejected = rows.some((r) => r.status === 'rejected');
    const warn = rows.some((r) => r.status === 'allowed_warning');
    const v = main.pct == null ? (rejected ? 100 : 0) : main.pct;
    $('#usageArc').style.strokeDasharray = `${(94.25 * v) / 100} 94.25`;
    $('#usageText').textContent = main.pct == null ? (rejected ? '!' : '·') : main.pct;
    b.className = 'usage-ring' + (rejected || v >= 90 ? ' high' : warn || v >= 70 ? ' mid' : '');
    b.title = agyOn ? (main.pct == null ? 'Лимиты Google — нажми, чтобы узнать' : 'Лимит Google · ' + main.label + ': ' + main.pct + '%')
      : 'Лимит за 5 часов: ' + (main.pct == null ? U_STATUS[main.status] || '—' : main.pct + '%');
  }
  setInterval(renderUsage, 60000);
  function usageRowHtml(r) {
    return { info: `${esc(r.label)}: <b>${r.pct == null ? esc(U_STATUS[r.status] || r.status || '—') : r.pct + '%'}</b>${r.reset ? ' · сброс ' + fmtLeft(r.reset) : r.resetText ? ' · сброс ' + esc(r.resetText) : ''}` +
      (r.pct != null ? `<div class="bar"><i class="${r.pct >= 90 ? '' : r.pct >= 70 ? 'mid' : 'low'}" style="width:${r.pct}%"></i></div>` : '') };
  }
  function openAgyUsage(anchor) {
    const q = (S.agy || {}).quota || {};
    const rows = agyRows();
    openMenu(anchor, [
      { head: 'Лимиты подписки Google · Antigravity' },
      ...(rows.length ? rows.map(usageRowHtml) : [{ info: q.text ? `<pre>${esc(q.text)}</pre>` : 'Данных ещё нет — нажми «Обновить»' }]),
      { info: '<span class="small">Израсходовано в процентах · ' + (q.at ? 'данные от ' + new Date(q.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'ещё не запрашивали') + ' · обновляется после ответов</span>' },
      '-', { id: 'refresh', label: 'Обновить', hint: 'agy usage' },
    ], async (it) => {
      if (it.id !== 'refresh') return;
      toast('Спрашиваю лимиты у Antigravity…');
      try { const r = await api('GET', '/api/agy/usage'); S.agy = { ...(S.agy || {}), quota: r }; renderUsage(); openAgyUsage(anchor); } catch (e) { toast(e.message); }
    });
  }
  $('#usageRing').onclick = () => {
    if (isAgy()) return openAgyUsage($('#usageRing'));
    const rows = usageRows();
    const last = Math.max(0, ...rows.map((r) => r.at || 0));
    openMenu($('#usageRing'), [
      { head: 'Лимиты подписки Claude' },
      ...rows.map(usageRowHtml),
      { info: '<span class="small">Обновляется после каждого ответа Claude' + (last ? ' · данные от ' + new Date(last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '') + '</span>' },
    ], () => {});
  };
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
  function toolState(b, running) {
    return b.result == null ? (running ? '<span class="tstate run"></span>' : '<span class="tstate"></span>') : b.isError ? `<span class="tstate err">${ICON_ERR}</span>` : `<span class="tstate ok">${ICON_OK}</span>`;
  }
  const isAgentTool = (n) => n === 'Task' || n === 'Agent';
  function renderTool(b, running) {
    const state = toolState(b, running);
    const result = b.result == null ? '' : `<div class="lbl">Результат</div><pre class="${b.isError ? 'err' : ''}">${esc(b.result.length > 6000 ? b.result.slice(0, 6000) + '\n…' : b.result) || '(пусто)'}</pre>`;
    const agent = isAgentTool(b.name);
    const name = agent ? 'агент' + (b.input && b.input.subagent_type ? ' ' + b.input.subagent_type : '') : toolName(b.name);
    const subs = b.sub || [];
    let subHtml = '';
    if (subs.length) {
      const shown = subs.slice(-8);
      subHtml = `<div class="subs">${subs.length > shown.length ? `<div class="srow muted">+${subs.length - shown.length} шагов раньше</div>` : ''}` +
        shown.map((x) => `<div class="srow">${toolState(x, running && b.result == null)}<span class="tname">${esc(toolName(x.name))}</span><span class="targ">${esc(toolArg(x.name, x.input).split('\n')[0])}</span></div>`).join('') + '</div>';
    }
    return `<details class="tool" data-tool="${esc(b.id || '')}"><summary>${state}<span class="tname">${esc(name)}</span><span class="targ">${esc(toolArg(b.name, b.input).split('\n')[0])}${subs.length ? ' · ' + subs.length + ' шаг.' : ''}</span></summary>` +
      `<div class="tbody"><div class="lbl">Вход</div><pre>${esc(toolInputText(b.name, b.input))}</pre>${result}</div></details>${subHtml}`;
  }
  function renderPerm(p) {
    const arg = toolInputText(p.tool, p.input);
    const last = !S.chat || S.chat.id !== p.chatId ? null : S.chat && (S.chat.messages || []).slice(-1)[0];
    const who = { agy: 'Antigravity', gemini: 'Gemini' }[last && last.provider] || 'Claude';
    return `<div class="perm" data-perm="${p.id}"><div class="ph">${who} хочет выполнить <b>${esc(toolName(p.tool))}</b></div><pre>${esc(arg.length > 3000 ? arg.slice(0, 3000) + '\n…' : arg)}</pre>` +
      `<div class="pb"><button class="btn small primary" data-allow="${p.id}">Разрешить</button><button class="btn small" data-always="${p.id}">Разрешать всё в этом ответе</button><button class="btn small danger" data-deny="${p.id}">Отклонить</button></div></div>`;
  }
  function renderAssistant(m, isLast, running) {
    let h = '';
    for (const b of m.blocks || []) {
      if (b.type === 'text') h += `<div class="md">${render(b.text)}</div>`;
      else if (b.type === 'tool') h += renderTool(b, running && isLast);
      else if (b.type === 'thinking') h += `<details class="thinking"><summary>Размышления</summary><div>${esc(b.text)}</div></details>`;
      else if (b.type === 'error') h += `<div class="errblock">${esc(b.text)}</div>`;
      else if (b.type === 'note') h += `<div class="note">${esc(b.text)}</div>`;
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
      if (m.role === 'user') h += `<div class="msg user">${renderUserFiles(m.files)}<div class="bubble">${esc(m.text)}</div></div>`;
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
    if (isGem()) {
      if (!provReady()) warn = `<div class="warnbox">${provName()} ещё не подключён. <button data-open="token">Подключить</button></div>`;
      return `<div class="hero"><img src="icon.svg" alt=""><h1>${greeting()}</h1><p>${isAgy() ? 'Antigravity (Google) на этом телефоне' : 'Gemini CLI на этом телефоне'}</p>${warn}<div class="suggest">${SUGGEST.map((s) => `<button data-suggest>${esc(s)}</button>`).join('')}</div></div>`;
    }
    if (!S.engine.ok) warn = `<div class="warnbox">Движок не готов: ${esc(S.engine.detail || 'Claude Code не найден')}. <button data-open="settings">Настройки</button></div>`;
    else if (S.token.kind === 'none' && S.android) warn = `<div class="warnbox">Токен не задан. Без него Claude Code попросит войти. <button data-open="token">Вставить токен</button></div>`;
    return `<div class="hero"><img src="icon.svg" alt=""><h1>${greeting()}</h1><p>Claude Code на этом телефоне</p>${warn}<div class="suggest">${SUGGEST.map((s) => `<button data-suggest>${esc(s)}</button>`).join('')}</div></div>`;
  }
  function greeting() {
    const h = new Date().getHours();
    return h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
  }

  // ---------- вложения ----------
  const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' МБ' : Math.max(1, Math.round(b / 1024)) + ' КБ');
  const fileUrl = (p) => '/api/file?path=' + encodeURIComponent(p);
  const extOf = (n) => ((n.match(/\.([a-z0-9]{1,5})$/i) || [])[1] || 'файл');
  function renderUserFiles(files) {
    if (!files || !files.length) return '';
    return '<div class="ufiles">' + files.map((f) => f.image
      ? `<a href="${fileUrl(f.path)}" target="_blank"><img src="${fileUrl(f.path)}" alt="${esc(f.name)}" loading="lazy"></a>`
      : `<div class="ufile"><span>${esc(f.name)}</span><small>${fmtSize(f.size)}</small></div>`).join('') + '</div>';
  }
  function renderAttach() {
    const tray = $('#attachTray');
    tray.hidden = !S.attach.length;
    tray.innerHTML = S.attach.map((a, i) => `<div class="att ${a.error ? 'err' : ''}">` +
      (a.preview ? `<img src="${a.preview}" alt="">` : `<div class="ficon">${esc(extOf(a.name))}</div>`) +
      `<div class="an"><div>${esc(a.name)}</div><small>${a.error ? esc(a.error) : a.path ? fmtSize(a.size) : Math.round(a.progress * 100) + '%'}</small></div>` +
      `<button class="x" data-unattach="${i}" aria-label="Убрать">×</button>` +
      (!a.path && !a.error ? `<div class="prog" style="width:${Math.round(a.progress * 100)}%"></div>` : '') + '</div>').join('');
  }
  function upload(file) {
    const a = { name: file.name, size: file.size, progress: 0, preview: /^image\//.test(file.type) ? URL.createObjectURL(file) : '' };
    S.attach.push(a); renderAttach();
    const xhr = new XMLHttpRequest();
    a.xhr = xhr;
    xhr.open('POST', '/api/upload?name=' + encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) { a.progress = e.loaded / e.total; renderAttach(); } };
    xhr.onload = () => {
      let d = null; try { d = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 200 && d && d.path) Object.assign(a, { path: d.path, size: d.size, image: d.image });
      else a.error = (d && d.error) || 'ошибка ' + xhr.status;
      renderAttach();
    };
    xhr.onerror = () => { a.error = 'нет связи'; renderAttach(); };
    xhr.send(file);
  }
  $('#attachBtn').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => {
    const list = [...e.target.files];
    if (S.attach.length + list.length > 20) toast('Не больше 20 файлов за раз');
    list.slice(0, Math.max(0, 20 - S.attach.length)).forEach(upload);
    e.target.value = '';
  };
  $('#attachTray').onclick = (e) => {
    const b = e.target.closest('[data-unattach]');
    if (!b) return;
    const a = S.attach.splice(+b.dataset.unattach, 1)[0];
    if (a) { if (a.xhr && !a.path) a.xhr.abort(); if (a.preview) URL.revokeObjectURL(a.preview); }
    renderAttach();
  };
  // вставка картинки из буфера (ПК, клавиатуры с буфером картинок)
  $('#input').addEventListener('paste', (e) => {
    const files = [...(e.clipboardData && e.clipboardData.files || [])];
    if (files.length) { e.preventDefault(); files.forEach(upload); }
  });

  // ---------- контекст ----------
  const fmtK = (n) => (n >= 1000 ? Math.round(n / 1000) + 'k' : String(n || 0));
  const curProv = () => (isAgy() ? 'agy' : isGem() ? 'gemini' : 'claude');
  // контекст считается отдельно для каждого движка; показываем тот, что отвечает сейчас
  function curCtx() {
    const c = S.chat && S.chat.context;
    return c && (c.prov || 'claude') === curProv() ? c : null;
  }
  function renderCtx() {
    const pill = $('#ctxPill');
    const c = curCtx();
    if (!c) { pill.hidden = true; return; }
    pill.hidden = false;
    const pct = c.used == null ? 0 : Math.min(100, Math.round((c.used / (c.window || 200000)) * 100));
    $('#ctxText').textContent = c.used == null ? (c.compacted ? 'сжат' : '—') : pct + '%';
    $('#ctxRing').style.strokeDasharray = `${(47.12 * pct) / 100} 47.12`;
    pill.className = 'ctx-pill' + (pct >= 80 ? ' high' : pct >= 55 ? ' mid' : '');
  }
  function compact(extra) {
    if (!S.chat || !(S.chat.messages || []).length) return toast('Сжимать нечего — разговора ещё не было');
    if (isGem() && !isAgy()) return toast('У Gemini CLI по ключу сжатия нет');
    if (S.running.has(S.currentId)) return toast('Дождись конца ответа');
    send('/compact' + (extra ? ' ' + extra : ''));
  }
  $('#ctxPill').onclick = () => {
    const c = curCtx() || {};
    const pct = c.used == null ? 0 : Math.min(100, Math.round((c.used / (c.window || 200000)) * 100));
    const auto = S.settings.autoCompact !== false;
    const agyOn = isAgy();
    if (isGem() && !agyOn) return openMenu($('#ctxPill'), [{ info: 'Сейчас отвечает Gemini CLI по ключу: у него нет сжатия. Контекст и /compact есть у Claude и у Antigravity.' }], () => {});
    const info = c.used == null
      ? (c.compacted ? 'Контекст только что сжат — размер будет виден после следующего ответа' : 'Размер контекста появится после первого ответа')
      : `Контекст: <b>${fmtK(c.used)}</b> из ${agyOn ? '≈' : ''}${fmtK(c.window || 200000)} токенов (${pct}%)<div class="bar"><i style="width:${pct}%"></i></div>` +
        (agyOn ? '<span class="small">Окно — оценка: Antigravity его не сообщает</span>' : '');
    openMenu($('#ctxPill'), [
      { info },
      { id: 'compact', label: 'Сжать сейчас', hint: '/compact — ' + (agyOn ? 'Antigravity' : 'Claude') + ' перескажет историю коротко' },
      { id: 'compactWith', label: 'Сжать с указанием…', hint: 'например: «сохрани всё про сборку APK»' },
      '-',
      { id: 'auto', label: 'Автосжатие: ' + (auto ? 'включено' : 'выключено'), sel: auto,
        hint: agyOn ? (auto ? 'Сожму сам перед сообщением, когда контекст заполнится на 80 %' : 'Antigravity всё равно сожмёт сам, но только у самого предела')
          : auto ? 'Claude Code сам сожмёт историю, когда она почти заполнит окно' : 'Когда окно заполнится, ответ упадёт с ошибкой — жми «Сжать» сам' },
      { info: '<span class="small">Команды в поле ввода: <b>/compact</b> [что сохранить], <b>/autocompact</b> [on|off]</span>' },
    ], async (it) => {
      if (it.id === 'compact') compact();
      else if (it.id === 'compactWith') { const t = prompt('Что важно сохранить при сжатии?'); if (t != null) compact(t.trim()); }
      else if (it.id === 'auto') {
        try { const st = await api('POST', '/api/settings', { autoCompact: !auto }); S.settings = st.settings; toast('Автосжатие ' + (!auto ? 'включено' : 'выключено')); } catch (e) { toast(e.message); }
      }
    });
  };

  // ---------- агенты ----------
  async function loadAgents() {
    try { S.agents = await api('GET', '/api/agents'); } catch (e) { toast(e.message); }
    renderAgents();
  }
  function currentAgent() { return S.chat ? S.chat.agent || '' : S.draftAgent; }
  function renderAgents() {
    const box = $('#agentList');
    if (!S.agents.length) { box.innerHTML = '<div class="empty">Агентов пока нет. Создай первого ниже — или попроси Claude в чате: «создай агента, который…».</div>'; return; }
    const canSet = !(S.currentId && S.running.has(S.currentId));
    box.innerHTML = S.agents.map((a) => `<div class="agent-card"><div class="an">${esc(a.name)}<small>${a.scope === 'project' ? 'проект' : 'личный'}${a.model ? ' · ' + esc(a.model) : ''}${currentAgent() === a.name ? ' · в этом чате' : ''}</small></div>` +
      `<div class="ad">${esc(a.description || '')}</div><div class="ab">` +
      `<button class="btn small primary" data-agrun="${esc(a.name)}">Новый чат</button>` +
      (S.chat && canSet && currentAgent() !== a.name ? `<button class="btn small" data-agset="${esc(a.name)}">В этот чат</button>` : '') +
      (a.scope === 'user' ? `<button class="btn small danger ghost" data-agdel="${esc(a.name)}">Удалить</button>` : '') +
      '</div></div>').join('');
  }
  function renderAgentBar() {
    const a = isGem() ? '' : currentAgent();
    $('#agentBar').hidden = !a;
    $('#agentBarName').textContent = a;
  }
  async function setChatAgent(name) {
    if (!S.chat) { S.draftAgent = name; renderAgentBar(); return; }
    try { await api('PATCH', '/api/chats/' + S.chat.id, { agent: name }); S.chat.agent = name; renderAgentBar(); } catch (e) { toast(e.message); }
  }
  $('#agentList').onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.agrun) { newChatView(); S.draftAgent = b.dataset.agrun; renderAgentBar(); closeSheets(); toast('Новый чат с агентом ' + b.dataset.agrun); if (!isTouch) $('#input').focus(); }
    else if (b.dataset.agset) { await setChatAgent(b.dataset.agset); closeSheets(); toast('Дальше в этом чате отвечает ' + b.dataset.agset); }
    else if (b.dataset.agdel) {
      if (!confirm('Удалить агента ' + b.dataset.agdel + '?')) return;
      try { S.agents = await api('DELETE', '/api/agents/' + b.dataset.agdel); renderAgents(); } catch (err) { toast(err.message); }
    }
  };
  $('#agSave').onclick = async () => {
    try {
      S.agents = await api('POST', '/api/agents', { name: $('#agName').value.trim(), description: $('#agDesc').value.trim(), model: $('#agModel').value, tools: $('#agTools').value.trim(), prompt: $('#agPrompt').value.trim() });
      ['#agName', '#agDesc', '#agTools', '#agPrompt'].forEach((x) => ($(x).value = ''));
      $('#agentFormBox').open = false;
      renderAgents(); toast('Агент сохранён');
    } catch (e) { toast(e.message, 4000); }
  };
  $('#agentBarOff').onclick = () => setChatAgent('');
  $('#agentsTop').onclick = () => openSheet('#agentsSheet');
  $('#openAgents').onclick = () => openSheet('#agentsSheet');

  // ---------- меню и листы ----------
  function openMenu(anchor, items, onPick) {
    const menu = $('#popMenu');
    menu.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : it.head ? `<div class="mhead">${esc(it.head)}</div>` : it.info ? `<div class="info">${it.info}</div>` : `<button data-i="${i}" class="${it.sel ? 'sel' : ''} ${it.danger ? 'danger' : ''}"><span class="ml">${it.dot || ''}${esc(it.label)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</button>`).join('');
    menu.scrollTop = 0;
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
    if (id === '#agentsSheet') loadAgents();
  }
  function closeSheets() {
    $('#sheetScrim').hidden = true;
    document.querySelectorAll('.sheet').forEach((s) => (s.hidden = true));
  }
  function anySheetOpen() { return [...document.querySelectorAll('.sheet')].some((s) => !s.hidden); }

  function fillToken() {
    for (const b of document.querySelectorAll('#tokTabs button')) b.classList.toggle('on', b.dataset.tab === S.tokTab);
    $('#tokClaude').hidden = S.tokTab !== 'claude';
    $('#tokGemini').hidden = S.tokTab !== 'gemini';
    fillGemini();
    const k = S.token.kind;
    const label = k === 'oauth' ? 'Токен подписки' : k === 'apikey' ? 'Ключ API (тратит кредиты API)' : k === 'unknown' ? 'Токен неизвестного вида' : 'Токен не задан';
    $('#tokenStatus').innerHTML = `<span class="dot ${k === 'none' ? 'bad' : 'ok'}"></span><div><div>${label}</div>${S.token.masked ? `<code>${esc(S.token.masked)}</code>` : '<span class="muted small">Claude Code будет использовать свой вход, если он есть</span>'}</div>`;
    $('#tokenDelete').hidden = k === 'none';
    $('#tokenInput').value = '';
  }
  function gemReady() { const g = S.gemini || {}, a = g.auth || {}; return !!(g.installed && (a.apiKey || a.google)); }
  function agyReady() { const a = S.agy || {}; return !!(a.installed && a.signedIn === true); }
  function provReady() { return isAgy() ? agyReady() : gemReady(); }
  function agyShort(label) { return String(label).replace(/^Gemini\s+/, '').replace(/\s*\(([^()]+)\)$/, ' · $1'); }
  function fillGemini() {
    if ($('#tokenSheet').hidden) return;
    fillAgy();
    const g = S.gemini || {}, a = g.auth || {};
    $('#gemStatus').innerHTML = `<span class="dot ${gemReady() ? 'ok' : 'bad'}"></span><div><div>${g.installing ? 'Gemini CLI ставится…' : g.installed ? 'Gemini CLI установлен' : 'Gemini CLI не установлен'}</div><span class="muted small">${esc(a.apiKey ? 'Ключ ' + (a.keyMasked || '') : 'Ключ не задан')}</span></div>`;
    $('#gemInstall').hidden = !!g.installed && !g.installing;
    $('#gemInstall').disabled = !!g.installing;
    $('#gemInstall').textContent = g.installing ? 'Ставлю…' : 'Установить Gemini CLI';
    const log = $('#gemLog');
    log.hidden = !S.gemLog || (!!g.installed && !g.installing);
    if (log.textContent !== S.gemLog) { log.textContent = S.gemLog; log.scrollTop = log.scrollHeight; }
    $('#gemKeyDel').hidden = !a.apiKey;
  }
  function fillAgy() {
    const a = S.agy || {}, L = a.login || { state: 'idle' };
    const ready = agyReady();
    const line = !a.installed ? 'Его нужно поставить один раз' : a.signedIn === true ? 'Вход Google выполнен' : a.signedIn === false ? 'Вход не выполнен' : 'Проверяю вход…';
    $('#agyStatus').innerHTML = `<span class="dot ${ready ? 'ok' : 'bad'}"></span><div><div>${a.installing ? 'Antigravity CLI ставится…' : a.installed ? 'Antigravity CLI установлен' : 'Antigravity CLI не установлен'}</div><span class="muted small">${esc(line)}</span></div>`;
    $('#agyInstallBox').hidden = !!a.installed && !a.installing;
    $('#agyInstall').disabled = !!a.installing;
    $('#agyInstall').textContent = a.installing ? 'Ставлю…' : 'Установить Antigravity CLI';
    const log = $('#agyLog');
    log.hidden = !S.agyLog || (!!a.installed && !a.installing);
    if (log.textContent !== S.agyLog) { log.textContent = S.agyLog; log.scrollTop = log.scrollHeight; }
    $('#agyLoginBox').hidden = !a.installed;
    const active = ['starting', 'need-code', 'checking', 'stuck'].includes(L.state);
    const lb = $('#agyLogin');
    lb.hidden = active;
    lb.textContent = a.signedIn === true ? 'Войти заново' : 'Войти через Google';
    lb.className = 'btn wide' + (a.signedIn === true ? '' : ' primary');
    $('#agyFlow').hidden = !active;
    $('#agyStep').innerHTML = L.state === 'starting' ? '<i class="spin-i"></i><span>Запускаю Antigravity CLI…</span>'
      : L.state === 'checking' ? '<i class="spin-i"></i><span>Проверяю вход…</span>'
      : L.state === 'stuck' ? '<span>Код отправлен, но вход пока не подтвердился. Если код был с ошибкой — вставь его заново.</span>'
      : (L.error ? `<span class="err-line">Код не подошёл: ${esc(L.error)}. Ссылка новая — открой её ещё раз.</span>` : '') +
        '<span><b>1.</b> Открой ссылку и войди в аккаунт Google, где подписка.<br><b>2.</b> Google покажет код — скопируй его и вставь сюда.</span>';
    const needCode = L.state === 'need-code' || L.state === 'stuck';
    $('#agyUrlBtns').hidden = !L.url || !needCode;
    $('#agyCodeField').hidden = !needCode;
    $('#agyCodeBtns').hidden = !needCode;
    $('#agyStuck').hidden = L.state !== 'stuck';
    if ($('#agyScreen').textContent !== (L.screen || '')) { $('#agyScreen').textContent = L.screen || ''; $('#agyScreen').scrollTop = 1e9; }
    $('#agyErr').hidden = L.state !== 'error';
    $('#agyErr').textContent = L.state === 'error' ? 'Вход не удался: ' + (L.error || '') + (L.screen ? '\n\n' + L.screen : '') : '';
    $('#agyActions').hidden = !a.installed || !!a.installing;
    $('#agyUse').hidden = !ready || isAgy();
    $('#agyLogout').hidden = a.signedIn !== true;
  }
  function openToken(tab) { S.tokTab = tab || (isGem() ? 'gemini' : 'claude'); openSheet('#tokenSheet'); }
  // события моста приходят раньше ответа — если что-то пришло за время запроса, ответ уже устарел
  async function gemCall(method, url, body) {
    const seq = S.gemSeq;
    try { const r = await api(method, url, body); if (seq === S.gemSeq) S.gemini = r; fillGemini(); renderChips(); return true; } catch (e) { toast(e.message, 4000); return false; }
  }
  async function agyCall(method, url, body) {
    const seq = S.agySeq;
    try { const r = await api(method, url, body); if (seq === S.agySeq) S.agy = r; fillGemini(); renderChips(); return r; } catch (e) { toast(e.message, 4000); return null; }
  }
  $('#tokTabs').onclick = (e) => { const b = e.target.closest('button[data-tab]'); if (b) { S.tokTab = b.dataset.tab; fillToken(); } };
  $('#agyInstall').onclick = () => { S.agyLog = ''; agyCall('POST', '/api/agy/install'); };
  $('#agyUpdate').onclick = () => { if (confirm('Скачать свежую версию Antigravity CLI? Вход сохранится.')) { S.agyLog = ''; agyCall('POST', '/api/agy/install'); } };
  $('#agyLogin').onclick = () => agyCall('POST', '/api/agy/login');
  $('#agyCancel').onclick = () => agyCall('POST', '/api/agy/cancel');
  $('#agyOpenUrl').onclick = () => {
    const u = ((S.agy || {}).login || {}).url;
    if (!u) return;
    if (window.CMAndroid && CMAndroid.openUrl) CMAndroid.openUrl(u); else window.open(u, '_blank', 'noopener');
  };
  $('#agyCopyUrl').onclick = () => { const u = ((S.agy || {}).login || {}).url; if (u) writeClipboard(u).then(() => toast('Ссылка скопирована'), () => {}); };
  $('#agyPasteCode').onclick = async () => { try { $('#agyCode').value = (await readClipboard()).trim(); } catch (e) { toast(e.message); } };
  $('#agySendCode').onclick = async () => {
    const code = $('#agyCode').value.trim();
    if (!code) return toast('Вставь код со страницы Google');
    if (await agyCall('POST', '/api/agy/code', { code })) $('#agyCode').value = '';
  };
  $('#agyKeys').onclick = (e) => { const b = e.target.closest('button[data-key]'); if (b) agyCall('POST', '/api/agy/key', { key: b.dataset.key }); };
  $('#agyLogout').onclick = async () => {
    if (!confirm('Выйти из аккаунта Google в Antigravity?')) return;
    const r = await agyCall('POST', '/api/agy/logout');
    if (r && r.logout) toast(r.logout.signedIn ? 'Не получилось выйти: файл входа не нашёлся. Нажми «Войти заново» другим аккаунтом' : 'Вход удалён', 4000);
  };
  $('#agyUsage').onclick = async () => {
    const btn = $('#agyUsage');
    btn.disabled = true;
    try {
      const r = await api('GET', '/api/agy/usage');
      openMenu(btn, [{ head: 'Лимиты подписки Google' }, { info: `<pre>${esc(r.text || 'нет данных')}</pre>` }], () => {});
    } catch (e) { toast(e.message); }
    btn.disabled = false;
  };
  $('#agyUse').onclick = async () => {
    try { const st = await api('POST', '/api/settings', { provider: 'agy' }); S.settings = st.settings; renderChips(); closeSheets(); toast('Дальше отвечает Antigravity — модель выбирается в списке моделей'); } catch (e) { toast(e.message); }
  };
  $('#gemInstall').onclick = () => { S.gemLog = ''; gemCall('POST', '/api/gemini/install'); };
  $('#gemKeySave').onclick = async () => {
    const key = $('#gemKey').value.trim();
    if (!key) return toast('Вставь ключ');
    if (await gemCall('POST', '/api/gemini/key', { key })) { $('#gemKey').value = ''; toast('Ключ сохранён'); }
  };
  $('#gemKeyDel').onclick = () => { if (confirm('Удалить ключ Gemini API?')) gemCall('DELETE', '/api/gemini/key'); };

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
  $('#openToken').onclick = () => openToken();
  $('#openSettings').onclick = () => openSheet('#settingsSheet');
  $('#sheetScrim').onclick = closeSheets;

  async function patchChat(id, body) {
    await api('PATCH', '/api/chats/' + id, body);
    if (S.chat && S.chat.id === id) { Object.assign(S.chat, body); renderTitle(); }
  }
  async function deleteChat(id) {
    const c = S.chats.find((x) => x.id === id) || (S.chat && S.chat.id === id ? S.chat : null);
    if (!c || !confirm('Удалить чат «' + (c.title || 'Без названия') + '»? Вернуть его будет нельзя.')) return;
    try {
      await api('DELETE', '/api/chats/' + id);
      S.chats = S.chats.filter((x) => x.id !== id);
      if (S.currentId === id) newChatView(); else renderChats();
      toast('Чат удалён');
    } catch (e) { toast(e.message); }
  }
  function moveMenu(anchor, id) {
    const c = S.chats.find((x) => x.id === id) || S.chat || {};
    openMenu(anchor, [
      { head: 'Переместить в папку' },
      { id: '', label: 'Без папки', sel: !c.folderId },
      ...(S.folders || []).map((f) => ({ id: f.id, label: f.name, hint: f.cwd || '', sel: c.folderId === f.id })),
      '-', { id: '__new', label: 'Новая папка…' },
    ], async (it) => {
      try {
        let fid = it.id;
        if (fid === '__new') { const f = await createFolder(); if (!f) return; fid = f.id; }
        await patchChat(id, { folderId: fid });
        if (S.chat && S.chat.id === id) S.chat.folderId = fid;
        renderTitle();
      } catch (e) { toast(e.message); }
    });
  }
  function chatMenu(anchor, id) {
    const c = S.chats.find((x) => x.id === id) || {};
    const f = folderOf(c.folderId);
    openMenu(anchor, [
      { id: 'rename', label: 'Переименовать' },
      { id: 'move', label: 'В папку…', hint: f ? 'сейчас: ' + f.name : 'сейчас без папки' },
      '-',
      { id: 'delete', label: 'Удалить чат', danger: true },
    ], async (it) => {
      try {
        if (it.id === 'rename') {
          const t = prompt('Название чата', c.title || '');
          if (t && t.trim()) await patchChat(id, { title: t.trim() });
        } else if (it.id === 'move') moveMenu(anchor, id);
        else if (it.id === 'delete') deleteChat(id);
      } catch (e) { toast(e.message); }
    });
  }
  async function createFolder() {
    const name = prompt('Название папки');
    if (!name || !name.trim()) return null;
    const cwd = prompt('Рабочая папка на телефоне — полный путь, например /sdcard/Projects/' + name.trim().replace(/\s+/g, '-') + '\nПусто — общая из настроек. Если папки нет, она будет создана.', '');
    if (cwd == null) return null;
    try {
      const f = await api('POST', '/api/folders', { name: name.trim(), cwd: cwd.trim() });
      S.folders = [...(S.folders || []).filter((x) => x.id !== f.id), f]; renderChats();
      toast('Папка «' + f.name + '» создана');
      return f;
    } catch (e) { toast(e.message, 4500); return null; }
  }
  function folderMenu(anchor, fid) {
    const f = folderOf(fid);
    if (!f) return;
    const n = S.chats.filter((c) => c.folderId === fid).length;
    openMenu(anchor, [
      { head: f.name },
      { info: '<span class="small">Рабочая папка: ' + esc(f.cwd || 'общая из настроек') + '</span>' },
      { id: 'new', label: 'Новый чат в папке' },
      { id: 'rename', label: 'Переименовать' },
      { id: 'cwd', label: 'Сменить рабочую папку…' },
      '-',
      { id: 'del', label: 'Удалить папку', hint: n ? 'чаты (' + n + ') останутся в общем списке' : '' },
      ...(n ? [{ id: 'delAll', label: 'Удалить папку вместе с чатами', danger: true, hint: n + ' ' + (n === 1 ? 'чат' : 'чатов') + ' — безвозвратно' }] : []),
    ], async (it) => {
      try {
        if (it.id === 'new') { newChatView(); S.draftFolder = fid; renderTitle(); }
        else if (it.id === 'rename') {
          const t = prompt('Название папки', f.name);
          if (t && t.trim()) await api('PATCH', '/api/folders/' + fid, { name: t.trim() });
        } else if (it.id === 'cwd') {
          const t = prompt('Рабочая папка — полный путь (пусто — общая из настроек)', f.cwd || '');
          if (t != null) await api('PATCH', '/api/folders/' + fid, { cwd: t.trim() });
        } else if (it.id === 'del') {
          if (confirm('Удалить папку «' + f.name + '»? Чаты останутся.')) await api('DELETE', '/api/folders/' + fid);
        } else if (it.id === 'delAll') {
          if (confirm('Удалить папку «' + f.name + '» и ' + n + ' ' + (n === 1 ? 'чат' : 'чатов') + ' в ней? Вернуть будет нельзя.')) {
            await api('DELETE', '/api/folders/' + fid + '?withChats=1');
            if (S.chat && S.chat.folderId === fid) newChatView();
          }
        }
      } catch (e) { toast(e.message, 4500); }
    });
  }
  $('#chatList').onclick = (e) => {
    const t = e.target;
    let b;
    if ((b = t.closest('[data-fadd]'))) { e.preventDefault(); createFolder(); return; }
    if ((b = t.closest('[data-fnew]'))) { e.preventDefault(); newChatView(); S.draftFolder = b.dataset.fnew; renderTitle(); return; }
    if ((b = t.closest('[data-fmore]'))) { e.preventDefault(); folderMenu(b, b.dataset.fmore); return; }
    if ((b = t.closest('[data-more]'))) { e.preventDefault(); e.stopPropagation(); chatMenu(b, b.dataset.more); return; }
    if ((b = t.closest('[data-ftoggle]'))) {
      const st = foldState();
      if (st[b.dataset.ftoggle]) delete st[b.dataset.ftoggle]; else st[b.dataset.ftoggle] = 1;
      localStorage.setItem('cm_fold', JSON.stringify(st));
      renderChats();
      return;
    }
    const a = t.closest('a[data-id]');
    if (!a) return;
    e.preventDefault();
    closeSide();
    loadChat(a.dataset.id);
  };
  // долгое нажатие на чат — то же меню
  $('#chatList').addEventListener('contextmenu', (e) => {
    const a = e.target.closest('a[data-id]');
    if (!a) return;
    e.preventDefault();
    chatMenu(a.querySelector('.more') || a, a.dataset.id);
  });

  $('#chatTitle').onclick = () => {
    if (!S.chat) return;
    openMenu($('#chatTitle'), [
      { id: 'rename', label: 'Переименовать' },
      { id: 'agent', label: 'Агент: ' + (S.chat.agent || 'нет'), hint: 'Выбрать, кто отвечает в этом чате' },
      { id: 'copy', label: 'Копировать ID сессии', hint: S.chat.sessionId ? S.chat.sessionId.slice(0, 18) + '…' : 'ещё нет' },
      { id: 'move', label: 'В папку…', hint: folderOf(S.chat.folderId) ? 'сейчас: ' + folderOf(S.chat.folderId).name : 'сейчас без папки' },
      '-',
      { id: 'delete', label: 'Удалить чат', danger: true },
    ], async (it) => {
      if (it.id === 'rename') {
        const t = prompt('Название чата', S.chat.title);
        if (t && t.trim()) { await api('PATCH', '/api/chats/' + S.chat.id, { title: t.trim() }); S.chat.title = t.trim(); renderTitle(); }
      } else if (it.id === 'agent') {
        openSheet('#agentsSheet');
      } else if (it.id === 'copy' && S.chat.sessionId) {
        writeClipboard(S.chat.sessionId).then(() => toast('Скопировано'), () => {});
      } else if (it.id === 'move') {
        moveMenu($('#chatTitle'), S.chat.id);
      } else if (it.id === 'delete') {
        deleteChat(S.chat.id);
      }
    });
  };

  $('#modeChip').onclick = () => openMenu($('#modeChip'), [
    ...(isAgy() ? [{ info: 'Antigravity: команды на телефоне — только с твоего разрешения (карточкой). Свои правки файлов в «Спрашивать» он не делает — для них <b>«Правки»</b> или <b>«Авто»</b>.' }, '-']
      : isGem() ? [{ info: 'Gemini не умеет спрашивать разрешения в приложении: в «Спрашивать» и «Правки» он может отказаться запускать команды. Для полной работы — <b>«Без вопросов»</b>.' }, '-'] : []),
    ...MODES.map((m) => ({ ...m, sel: m.id === S.settings.permissionMode })),
  ], async (it) => {
    try { const st = await api('POST', '/api/settings', { permissionMode: it.id }); S.settings = st.settings; renderChips(); } catch (e) { toast(e.message); }
  });
  $('#effortChip').onclick = () => openMenu($('#effortChip'), [{ head: 'Эффорт — сколько Claude думает' }, ...EFFORTS.map((m) => ({ ...m, dot: edot(m), sel: m.id === (S.settings.effort || '') }))], async (it) => {
    try { const st = await api('POST', '/api/settings', { effort: it.id }); S.settings = st.settings; renderChips(); } catch (e) { toast(e.message); }
  });
  $('#modelChip').onclick = () => {
    const prov = S.settings.provider || 'claude';
    const cm = S.settings.model || '', gm = S.settings.geminiModel || '', am = S.settings.agyModel || '';
    const c = (m) => ({ ...m, prov: 'claude', sel: prov === 'claude' && m.id === cm });
    const g = (m) => ({ ...m, prov: 'gemini', sel: prov === 'gemini' && m.id === gm });
    const a = (m) => ({ ...m, prov: 'agy', sel: prov === 'agy' && m.id === am });
    const ag = S.agy || {}, gg = S.gemini || {};
    const aNote = !ag.installed ? ' — нужно установить' : ag.signedIn !== true ? ' — нужен вход' : '';
    const showGemCli = gg.installed || (gg.auth || {}).apiKey || prov === 'gemini';
    openMenu($('#modelChip'), [
      { head: 'Claude' }, ...CLAUDE_MODELS.map(c),
      { head: 'Claude — прошлые версии' }, ...CLAUDE_OLD.map(c),
      { head: 'Google по подписке · Antigravity' + aNote },
      a({ id: '', label: 'Antigravity · по умолчанию', hint: 'Модель выберет Antigravity CLI' }),
      ...(ag.models || []).map((m) => a({ id: m.id, label: m.label, hint: m.id })),
      ...(ag.installed && ag.signedIn === true && !ag.modelsLive ? [{ info: '<span class="small">Список примерный — точный придёт с аккаунта</span>' }] : []),
      ...(showGemCli ? [{ head: 'Gemini CLI · ключ API' }, ...GEMINI_MODELS.map(g)] : []),
      '-', { id: '__custom', label: 'Другая…', hint: 'Полное имя модели ' + provName() },
    ], async (it) => {
      let body;
      if (it.id === '__custom') {
        const v = prompt('Имя модели ' + provName(), prov === 'agy' ? am : prov === 'gemini' ? gm : cm);
        if (v == null) return;
        body = prov === 'agy' ? { provider: 'agy', agyModel: v.trim() } : prov === 'gemini' ? { provider: 'gemini', geminiModel: v.trim() } : { provider: 'claude', model: v.trim() };
      } else body = it.prov === 'agy' ? { provider: 'agy', agyModel: it.id } : it.prov === 'gemini' ? { provider: 'gemini', geminiModel: it.id } : { provider: 'claude', model: it.id };
      try {
        const st = await api('POST', '/api/settings', body); S.settings = st.settings; renderChips();
        if (body.provider !== 'claude' && !provReady()) { toast('Сначала подключи ' + provName()); openToken('gemini'); }
      } catch (e) { toast(e.message); }
    });
  };

  $('#sendBtn').onclick = () => (S.currentId && S.running.has(S.currentId) ? stop() : send());
  // /compact, набранный руками, тоже работает — это обычная команда Claude Code
  const SLASH = [
    { c: '/compact', h: 'сжать контекст — пересказ истории; после пробела можно написать, что сохранить' },
    { c: '/autocompact', h: 'автосжатие: без слова — переключить, или on / off' },
  ];
  function hideSlash() { $('#slashPop').hidden = true; }
  function renderSlash() {
    const v = $('#input').value;
    const pop = $('#slashPop');
    if (!/^\/\S*$/.test(v) || (isGem() && !isAgy() && !'/autocompact'.startsWith(v))) return hideSlash();
    const items = SLASH.filter((x) => x.c.startsWith(v.toLowerCase()) && x.c !== v && !(isGem() && !isAgy() && x.c === '/compact'));
    if (!items.length) return hideSlash();
    pop.innerHTML = items.map((x) => `<button data-slash="${x.c}"><b>${x.c}</b><small>${esc(x.h)}</small></button>`).join('');
    pop.hidden = false;
  }
  $('#slashPop').addEventListener('pointerdown', (e) => {
    const b = e.target.closest('[data-slash]');
    if (!b) return;
    e.preventDefault();
    $('#input').value = b.dataset.slash + ' ';
    autosize(); hideSlash(); $('#input').focus();
  });
  $('#input').addEventListener('input', autosize);
  $('#input').addEventListener('input', renderSlash);
  $('#input').addEventListener('blur', () => setTimeout(hideSlash, 150));
  $('#input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !isTouch) { e.preventDefault(); send(); }
  });

  $('#scroller').addEventListener('scroll', () => $('#topbar').classList.toggle('scrolled', $('#scroller').scrollTop > 4), { passive: true });

  $('#messages').addEventListener('click', async (e) => {
    const t = e.target;
    const sug = t.closest('[data-suggest]');
    if (sug) { $('#input').value = sug.textContent; autosize(); $('#input').focus(); return; }
    const op = t.closest('[data-open]');
    if (op) return op.dataset.open === 'token' ? openToken() : openSheet('#settingsSheet');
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
