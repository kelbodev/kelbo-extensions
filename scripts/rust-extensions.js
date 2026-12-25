#!/usr/bin/env node
// Le estensioni riscritte in Rust (membri del workspace in Cargo.toml): una cartella per riga,
// oppure con --tests le loro cartelle di test (per `node --test` contro Kelbo 3 in CI)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const text = fs.readFileSync(path.join(ROOT, 'Cargo.toml'), 'utf8');
const list = /^members\s*=\s*\[([^\]]*)\]/m.exec(text)?.[1] || '';
const members = [...list.matchAll(/"([^"]+)"/g)].map(m => m[1]);
const out = process.argv.includes('--tests')
  ? members.filter(m => fs.existsSync(path.join(ROOT, m, 'tests'))).map(m => `${m}/tests/**/*.test.js`)
  : members;
console.log(out.join('\n'));
