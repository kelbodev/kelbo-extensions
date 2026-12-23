#!/usr/bin/env node
// editor/vendor/codemirror.min.js da entry.mjs: dipendenze con le versioni fisse di package.json,
// un solo modulo ES minimizzato. Uso: npm run vendor:codemirror (dalla radice del repository)
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const here = __dirname;
const out = path.join(here, '..', '..', 'editor', 'vendor', 'codemirror.min.js');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
execFileSync(npm, ['install', '--no-audit', '--no-fund', '--no-package-lock'], { cwd: here, stdio: 'inherit', shell: process.platform === 'win32' });
const esbuild = require(path.join(here, 'node_modules', 'esbuild'));
esbuild.buildSync({
  entryPoints: [path.join(here, 'entry.mjs')],
  bundle: true, format: 'esm', minify: true, target: ['es2020'], legalComments: 'none',
  outfile: out,
});
const pkg = require('./package.json');
const versions = Object.entries(pkg.devDependencies).filter(([n]) => n !== 'esbuild').map(([n, v]) => `${n}@${v}`).join(', ');
const code = fs.readFileSync(out, 'utf8');
fs.writeFileSync(out, `/*! CodeMirror 6 (MIT, https://codemirror.net) and Lezer (MIT): ${versions} */\n${code}`);
console.log(`${path.relative(process.cwd(), out)}: ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
