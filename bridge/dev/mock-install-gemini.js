#!/usr/bin/env node
// Имитатор install-gemini.sh: печатает шаги и «ставит» mock-gemini.js.
'use strict';
const steps = ['→ Node.js 22 для x64 с nodejs.org', 'Node.js v22.20.0', '→ npm install -g @google/gemini-cli (это пара минут)', 'added 412 packages in 38s', 'Gemini CLI 0.42.0 (имитатор)'];
let i = 0;
const t = setInterval(() => {
  process.stdout.write(steps[i++] + '\n');
  if (i === steps.length) { clearInterval(t); process.exit(0); }
}, 300);
// «установка»: копируем имитатор туда, где мост ждёт gemini (CM_GEMINI)
if (process.env.CM_GEMINI) require('fs').copyFileSync(require('path').join(__dirname, 'mock-gemini.js'), process.env.CM_GEMINI);
