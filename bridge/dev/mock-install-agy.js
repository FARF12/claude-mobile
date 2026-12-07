#!/usr/bin/env node
// Имитатор install-agy.sh: печатает шаги и «ставит» mock-agy.js туда, где мост ждёт agy (CM_AGY).
'use strict';
const steps = ['→ Antigravity CLI для linux_arm64', '→ версия 1.5.25, загрузка…', '########## 100%', 'Antigravity CLI 1.5.25 (имитатор)'];
let i = 0;
const t = setInterval(() => {
  process.stdout.write(steps[i++] + '\n');
  if (i === steps.length) { clearInterval(t); process.exit(0); }
}, 300);
if (process.env.CM_AGY) require('fs').copyFileSync(require('path').join(__dirname, 'mock-agy.js'), process.env.CM_AGY);
