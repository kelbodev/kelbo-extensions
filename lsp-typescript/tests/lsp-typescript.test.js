// Language server TypeScript con l'editor: progetti con TypeScript 5 (typescript-language-server
// sul tsserver del progetto), con TypeScript 7 (server nativo) e senza TypeScript.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { startServer, tmpDir } = require('kelbo/testkit');

const EXT = path.join(__dirname, '..');
const EDITOR = path.join(__dirname, '..', '..', 'editor');
const MODULES = path.join(__dirname, '..', '..', 'node_modules');
let srv;
const dirs = {};
const post = (project, op, body) => srv.request('POST', `/api/ext/editor/projects/${project}/lsp/${op}`, { body });

// eventi SSE del progetto finché non arriva quello cercato
function waitEvent(project, match, timeout = 60000) {
  return new Promise((ok, fail) => {
    const req = http.get({ host: '127.0.0.1', port: srv.port, path: `/api/ext/editor/projects/${project}/lsp/events`, headers: { Accept: 'text/event-stream', Host: `127.0.0.1:${srv.port}` } }, res => {
      let buf = '';
      res.setEncoding('utf8').on('data', d => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i).split('\n').find(l => l.startsWith('data: '));
          buf = buf.slice(i + 2);
          if (!line) continue;
          const ev = JSON.parse(line.slice(6));
          if (match(ev)) { clearTimeout(timer); req.destroy(); ok(ev); return; }
        }
      });
    });
    req.on('error', () => {});
    const timer = setTimeout(() => { req.destroy(); fail(new Error('no event')); }, timeout);
  });
}

function makeProject(name, ts) {
  const dir = tmpDir(`kelbo-lspts-${name}-`);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', noEmit: true }, include: ['src'] }));
  fs.writeFileSync(path.join(dir, 'src', 'shapes.ts'), 'export interface Shape {\n  area(): number;\n  name: string;\n}\nexport function total(shapes: Shape[]): number {\n  return shapes.reduce((s, x) => s + x.area(), 0);\n}\n');
  fs.writeFileSync(path.join(dir, 'src', 'main.ts'), "import { total, type Shape } from './shapes.js';\nconst sq: Shape = { area: () => 4, name: 'sq' };\nconsole.log(total([sq]));\n");
  if (ts) { fs.mkdirSync(path.join(dir, 'node_modules')); fs.symlinkSync(path.join(MODULES, ts), path.join(dir, 'node_modules', 'typescript'), 'dir'); }
  dirs[name] = dir;
  return { id: name, label: name, path: dir };
}

before(async () => {
  srv = await startServer({ projects: [makeProject('ts5', 'typescript'), makeProject('ts7', 'typescript-7'), makeProject('plain', null)] }, { install: [EDITOR, EXT] });
  await srv.request('POST', '/api/core/vault/init', { body: { password: 'master-password-ts' } });
});
after(async () => { await srv?.stop(); for (const d of Object.values(dirs)) fs.rmSync(d, { recursive: true, force: true }); });

async function exercise(project) {
  const text = "import { total, type Shape } from './shapes.js';\nconst sq: Shape = { area: () => 4, name: 'sq' };\nconst n: number = sq.name;\nconsole.log(total([sq]), sq.);\n";
  const typeError = waitEvent(project, e => e.type === 'diagnostics' && e.data.path === 'src/main.ts' && e.data.diagnostics.some(d => /string/.test(d.message) && d.range.start.line === 2));
  let r = await post(project, 'open', { path: 'src/main.ts', content: text, locale: 'en' });
  assert.equal(r.status, 200, r.text);
  const [s] = r.json.servers;
  assert.equal(s.state, 'ready', JSON.stringify(s));
  assert.equal(s.key, `${project}|lsp-typescript/typescript`);
  assert.ok(s.capabilities.completion && s.capabilities.hover && s.capabilities.definition && s.capabilities.rename);
  // errore di tipo nel testo non salvato
  await typeError;
  const req = async (method, params) => {
    for (let i = 0; i < 20; i++) { // il progetto può essere ancora in caricamento
      const x = await post(project, 'request', { server: s.key, path: 'src/main.ts', method, params });
      assert.equal(x.status, 200, x.text);
      if (x.json.result && (!Array.isArray(x.json.result) || x.json.result.length) && (!x.json.result.items || x.json.result.items.length)) return x.json.result;
      await new Promise(ok => setTimeout(ok, 500));
    }
    return null;
  };
  // completamento dei membri dopo "sq."
  const comp = await req('textDocument/completion', { position: { line: 3, character: 28 }, context: { triggerKind: 2, triggerCharacter: '.' } });
  const labels = (comp.items || comp).map(i => i.label);
  assert.ok(labels.includes('area') && labels.includes('name'), labels.slice(0, 20).join(','));
  // tipo al passaggio del mouse su "total"
  const hover = await req('textDocument/hover', { position: { line: 3, character: 14 } });
  assert.match(JSON.stringify(hover.contents), /total\(shapes: Shape\[\]\): number/);
  // definizione in un altro file
  const def = await req('textDocument/definition', { position: { line: 3, character: 14 } });
  assert.equal(def[0].path, 'src/shapes.ts');
  assert.equal(def[0].range.start.line, 4);
  // rinomina: tutti e due i file
  const ren = await req('textDocument/rename', { position: { line: 1, character: 7 }, newName: 'square' });
  assert.deepEqual(ren.changes.map(c => c.path), ['src/main.ts']);
  assert.equal(ren.changes[0].edits.length, 4);
  // nomi dei parametri accanto agli argomenti: total([sq]) → "shapes:"
  assert.ok(s.capabilities.inlayHint);
  const hints = await req('textDocument/inlayHint', { range: { start: { line: 0, character: 0 }, end: { line: 4, character: 0 } } });
  assert.ok(hints.some(h => h.kind === 'parameter' && /^shapes:?$/.test(h.label.trim()) && h.position.line === 3), JSON.stringify(hints));
  // struttura del file
  const shapesSyms = (await post(project, 'request', { server: s.key, path: 'src/main.ts', method: 'textDocument/documentSymbol', params: {} })).json.result;
  assert.ok(shapesSyms.some(x => x.name === 'sq' && [13, 14].includes(x.kind) && x.children.some(c => c.name === 'area') && Number.isInteger(x.at.line)), JSON.stringify(shapesSyms));
  // dalla definizione, nell'altro file aperto: anche gli import
  const shapes = fs.readFileSync(path.join(dirs[project], 'src', 'shapes.ts'), 'utf8');
  assert.equal((await post(project, 'open', { path: 'src/shapes.ts', content: shapes })).status, 200);
  let ren2 = null;
  for (let i = 0; i < 20 && !ren2?.changes?.length; i++) {
    ren2 = (await post(project, 'request', { server: s.key, path: 'src/shapes.ts', method: 'textDocument/rename', params: { position: { line: 4, character: 17 }, newName: 'sum' } })).json.result;
    if (!ren2?.changes?.length) await new Promise(ok => setTimeout(ok, 500));
  }
  assert.deepEqual(ren2.changes.map(c => c.path).sort(), ['src/main.ts', 'src/shapes.ts']);
}

test('TypeScript 5 del progetto: typescript-language-server sul suo tsserver', { timeout: 120000 }, () => exercise('ts5'));
test('TypeScript 7 del progetto: il suo language server nativo', { timeout: 120000 }, () => exercise('ts7'));

test('progetto senza TypeScript: non disponibile, con il motivo', async () => {
  const r = await post('plain', 'open', { path: 'src/main.ts', content: 'x' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.servers[0].state, 'unavailable');
  assert.equal(r.json.servers[0].error.code, 'lsp-typescript.no_typescript');
  assert.equal((await srv.request('GET', `/api/ext/editor/projects/plain/file?path=${encodeURIComponent('src/main.ts')}`)).json.languageServer, true);
  assert.equal((await srv.request('GET', `/api/ext/editor/projects/plain/file?path=tsconfig.json`)).json.languageServer, false);
});
