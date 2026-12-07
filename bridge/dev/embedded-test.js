#!/usr/bin/env node
// Отладка встроенного режима на ПК: поднимает имитатор Java Android API и мост с CM_EMBEDDED=1.
// node dev/embedded-test.js <папка данных>
'use strict';
const http = require('http');
const path = require('path');

const API_PORT = 8798;
const TOKEN = 'testtoken';
http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const ok = req.headers.authorization === 'Bearer ' + TOKEN;
    const q = body ? JSON.parse(body) : {};
    const answers = {
      '/shell': { ok: true, exit: 0, timed_out: false, stdout: `[имитатор Android] ${q.command}\n`, stderr: '' },
      '/info': { ok: true, manufacturer: 'Mock', model: 'Pixel Test', android: '14', sdk: 34, battery: { percent: 77, charging: false } },
    };
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ok ? answers[req.url] || { ok: true, echo: q, action: req.url } : { ok: false, error: 'нужен токен' }));
  });
}).listen(API_PORT, '127.0.0.1');

process.env.CM_EMBEDDED = '1';
process.env.CM_KEY = 'ab'.repeat(24);
process.env.CM_PORT = '8799';
process.env.CM_HOME = process.argv[2] || path.join(require('os').tmpdir(), 'cm-embedded');
process.env.CM_UPLOADS = path.join(process.env.CM_HOME, 'uploads'); // на ПК не мусорим в ~/uploads
process.env.CM_ANDROID_API = 'http://127.0.0.1:' + API_PORT;
process.env.CM_ANDROID_TOKEN = TOKEN;
process.env.CM_STORAGE = '1';
process.env.CM_CLAUDE = path.join(__dirname, 'mock-claude.js');
process.env.CM_GEMINI = path.join(process.env.CM_HOME, 'gemini-bin.js'); // появляется после «установки»
process.env.CM_GEMINI_INSTALL = path.join(__dirname, 'mock-install-gemini.js');
process.env.CM_AGY = path.join(process.env.CM_HOME, 'agy-bin.js'); // появляется после «установки»
process.env.CM_AGY_INSTALL = path.join(__dirname, 'mock-install-agy.js');
process.env.CM_AGY_HOME = path.join(process.env.CM_HOME, 'agy-home'); // не трогаем настоящий ~/.gemini
require('../server.js');
