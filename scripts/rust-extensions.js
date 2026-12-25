#!/usr/bin/env node
// Le estensioni riscritte in Rust (membri del workspace in Cargo.toml): una cartella per riga,
// oppure con --tests le cartelle di test da provare contro Kelbo 3 in CI (`node --test`)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const text = fs.readFileSync(path.join(ROOT, 'Cargo.toml'), 'utf8');
const list = /^members\s*=\s*\[([^\]]*)\]/m.exec(text)?.[1] || '';
const members = [...list.matchAll(/"([^"]+)"/g)].map(m => m[1]);
// più le estensioni JavaScript con test che chiedono Kelbo 3 (testkit3: usano un'estensione in
// Rust, come i language server con l'editor)
const usesKelbo3 = m => {
  const dir = path.join(ROOT, m, 'tests');
  return fs.existsSync(dir) && fs.readdirSync(dir).some(f => f.endsWith('.test.js') && fs.readFileSync(path.join(dir, f), 'utf8').includes('scripts/testkit3'));
};
const others = fs.readdirSync(ROOT, { withFileTypes: true })
  .filter(d => d.isDirectory() && !members.includes(d.name) && fs.existsSync(path.join(ROOT, d.name, 'setting.json')) && usesKelbo3(d.name))
  .map(d => d.name).sort();
const out = process.argv.includes('--tests')
  ? [...members.filter(m => fs.existsSync(path.join(ROOT, m, 'tests'))), ...others].map(m => `${m}/tests/**/*.test.js`)
  : members;
console.log(out.join('\n'));
