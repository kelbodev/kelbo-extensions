// Editor: cartelle e file di un progetto, lettura e salvataggio; percorsi sempre dentro la cartella
// del progetto (anche con i link), file binari e troppo grandi, conflitto se il file è cambiato
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { startServer, tmpDir, i18nProblems } = require('kelbo/testkit');

const EXT = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
let srv, dir, outside;
const api = (m, p, body) => srv.request(m, `/api/ext/editor${p}`, body !== undefined ? { body } : {});
const tree = p => api('GET', `/projects/app/tree?path=${encodeURIComponent(p)}`);
const read = p => api('GET', `/projects/app/file?path=${encodeURIComponent(p)}`);

before(async () => {
  dir = tmpDir('kelbo-editor-');
  outside = tmpDir('kelbo-editor-out-');
  fs.mkdirSync(path.join(dir, 'src', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'const a: number = 1;\n');
  fs.writeFileSync(path.join(dir, 'src', 'lib', 'b.js'), 'export default 2;\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# app\n');
  fs.writeFileSync(path.join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  fs.writeFileSync(path.join(dir, 'big.log'), 'x'.repeat(2 * 1024 * 1024 + 1));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'segreto\n');
  if (!WIN) fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'link-out.txt'));
  srv = await startServer({ projects: [{ id: 'app', label: 'App', path: dir }] }, { install: [EXT] });
});
after(async () => { await srv?.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });

test('traduzioni', () => assert.deepEqual(i18nProblems(EXT), []));

test('cartelle: prima le cartelle, .git nascosta, una cartella alla volta', async () => {
  let r = await tree('');
  assert.equal(r.status, 200, r.text);
  const names = r.json.entries.map(e => `${e.type}:${e.name}`);
  assert.deepEqual(names.slice(0, 1), ['dir:src']);
  assert.ok(names.includes('file:README.md'));
  assert.ok(!names.some(n => n.endsWith(':.git')));
  r = await tree('src');
  assert.deepEqual(r.json.entries.map(e => e.name), ['lib', 'app.ts']);
  assert.equal((await tree('src/app.ts')).status, 400);
  assert.equal((await tree('nope')).status, 404);
  assert.equal((await api('GET', '/projects/altro/tree?path=')).status, 404);
});

test('percorsi fuori dal progetto rifiutati', async () => {
  for (const p of ['../x', 'src/../../x', '/etc/passwd', 'src/./app.ts', '..']) {
    const r = await read(p);
    assert.equal(r.status, 400, `${p}: ${r.text}`);
  }
  if (!WIN) {
    const r = await read('link-out.txt');
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'editor.outside');
    const w = await api('PUT', '/projects/app/file', { path: 'link-out.txt', content: 'x' });
    assert.equal(w.status, 400);
    assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'segreto\n');
  }
});

test('lettura: testo, binario, troppo grande', async () => {
  let r = await read('src/app.ts');
  assert.equal(r.status, 200);
  assert.equal(r.json.content, 'const a: number = 1;\n');
  assert.equal(r.json.writable, true);
  assert.equal(typeof r.json.mtime, 'number');
  r = await read('logo.png');
  assert.equal(r.json.binary, true);
  assert.equal(r.json.content, undefined);
  r = await read('big.log');
  assert.equal(r.json.tooLarge, true);
  assert.equal(r.json.content, undefined);
});

test('salvataggio: sul posto, conflitto se cambiato sul disco, solo file esistenti', async () => {
  const file = path.join(dir, 'README.md');
  const first = (await read('README.md')).json;
  let r = await api('PUT', '/projects/app/file', { path: 'README.md', content: '# app\n\nnuovo\n', mtime: first.mtime });
  assert.equal(r.status, 200, r.text);
  assert.equal(fs.readFileSync(file, 'utf8'), '# app\n\nnuovo\n');
  // cambiato da un altro programma: 409 con l'mtime nuovo, poi force sovrascrive
  const later = new Date(Date.now() + 5000);
  fs.writeFileSync(file, 'da fuori\n');
  fs.utimesSync(file, later, later);
  r = await api('PUT', '/projects/app/file', { path: 'README.md', content: 'mio\n', mtime: r.json.mtime });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'editor.changed_on_disk');
  assert.equal(fs.readFileSync(file, 'utf8'), 'da fuori\n');
  r = await api('PUT', '/projects/app/file', { path: 'README.md', content: 'mio\n', mtime: 1, force: true });
  assert.equal(r.status, 200);
  assert.equal(fs.readFileSync(file, 'utf8'), 'mio\n');
  assert.equal((await api('PUT', '/projects/app/file', { path: 'nuovo.txt', content: 'x' })).status, 404);
  assert.ok(!fs.existsSync(path.join(dir, 'nuovo.txt')));
  assert.equal((await api('PUT', '/projects/app/file', { path: 'src', content: 'x' })).status, 400);
  assert.equal((await api('PUT', '/projects/app/file', { path: 'README.md', content: 5 })).status, 400);
});

test('highlight.js servito dal backend', async () => {
  const r = await api('GET', '/vendor/highlight.js');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /javascript/);
  assert.match(r.text, /Highlight\.js v11/);
});

test('linguaggio dal nome del file e rientro del file', async () => {
  const { languageOf, indentUnit } = await import(pathToFileURL(path.join(EXT, 'view.js')).href);
  assert.equal(languageOf('src/app.component.ts'), 'typescript');
  assert.equal(languageOf('a/b/index.html'), 'xml');
  assert.equal(languageOf('Makefile'), 'makefile');
  assert.equal(languageOf('.env.local'), 'ini');
  assert.equal(languageOf('composer.json'), 'json');
  assert.equal(languageOf('LICENSE'), null);
  assert.equal(languageOf('archive.tar.gz'), null);
  assert.equal(indentUnit('a\n    b\n        c\n'), '    ');
  assert.equal(indentUnit('a\n\tb\n\t\tc\n'), '\t');
  assert.equal(indentUnit('nessun rientro'), '  ');
});
