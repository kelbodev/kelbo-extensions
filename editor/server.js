// Editor: cartelle e file di un progetto (una cartella alla volta), lettura e salvataggio dei file
// di testo, file e cartelle nuovi, rinomina ed eliminazione. Ogni percorso è relativo alla cartella
// del progetto e resta dentro di essa, anche seguendo i link; un file cambiato sul disco dopo
// l'apertura non viene sovrascritto senza conferma. .git non si tocca.
const fs = require('fs');
const path = require('path');
const { buildQuery, replaceText } = require('./replace');
const { discoverPhpRoutes } = require('./routes');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { Worker } = require('worker_threads');
const { createLsp } = require('./lsp');

const MAX_FILE = 2 * 1024 * 1024;  // oltre: non si apre nell'editor
const MAX_ENTRIES = 2000;          // voci di una cartella mostrate
const HIDDEN = new Set(['.git', '.DS_Store', 'Thumbs.db']);
const PATH_RE = /^[^\0]{0,1024}$/;
const MAX_LIST = 50000;            // file del progetto per l'apertura rapida e la ricerca
const SEARCH_MAX = 2000;           // risultati della ricerca nel progetto
const SEARCH_TIMEOUT = 15000;      // poi la ricerca si ferma (anche un'espressione regolare lenta)
// senza git: cartelle saltate nell'elenco dei file (dipendenze, build, cache)
const SKIP_DIRS = new Set(['.git', 'node_modules', 'bower_components', 'dist', 'build', 'out', 'coverage', '.angular', '.next', '.nuxt', '.svelte-kit', '.cache', '.turbo', '.parcel-cache', 'vendor', '__pycache__', '.venv', 'venv', 'target', '.idea', '.vscode-test']);
// nome di un file o di una cartella nuova: niente separatori né caratteri di controllo (su Windows
// neanche quelli riservati, il punto o lo spazio finale e i nomi dei dispositivi)
const NAME_RE = process.platform === 'win32'
  ? /^(?!(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\..*)?$)[^\\/:*?"<>|\u0000-\u001f]{1,255}(?<![. ])$/i
  : /^[^/\u0000-\u001f]{1,255}$/;

module.exports = function createEditor(ctx) {
  const project = id => {
    const p = typeof id === 'string' ? ctx.projects.get(id) : null;
    if (!p) throw ctx.error(404, 'project_not_found', { project: String(id) });
    return p;
  };
  // language server dei provider (lsp.js), più sotto dopo resolve
  let lsp = null;

  // percorso relativo ("" la radice) → assoluto, reale, dentro il progetto
  function resolve(p, rel) {
    if (typeof rel !== 'string' || !PATH_RE.test(rel)) throw ctx.error(400, 'bad_path');
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (path.isAbsolute(rel) || parts.some(x => x === '..' || x === '.' || x === '.git')) throw ctx.error(400, 'bad_path');
    let root, real;
    try { root = fs.realpathSync(p.path); } catch { throw ctx.error(404, 'project_missing', { path: p.path }); }
    try { real = fs.realpathSync(path.join(root, ...parts)); } catch { throw ctx.error(404, 'not_found', { path: rel }); }
    if (real !== root && !real.startsWith(root + path.sep)) throw ctx.error(400, 'outside', { path: rel });
    return { root, real, rel: parts.join('/') };
  }

  // Voce da creare, rinominare o eliminare: la cartella che la contiene è reale e dentro il
  // progetto, la voce no (un link si rinomina o si elimina lui, non quello a cui punta)
  function entry(p, rel, { exists }) {
    if (typeof rel !== 'string' || !PATH_RE.test(rel) || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) throw ctx.error(400, 'bad_path');
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    const name = parts.pop();
    if (!name || name === '.' || name === '..' || !NAME_RE.test(name)) throw ctx.error(400, 'bad_name', { name: String(name ?? '') });
    if ([...parts, name].includes('.git')) throw ctx.error(400, 'bad_path');
    const parent = resolve(p, parts.join('/'));
    if (!fs.statSync(parent.real).isDirectory()) throw ctx.error(400, 'not_directory', { path: parent.rel });
    const abs = path.join(parent.real, name);
    const relOut = parent.rel ? `${parent.rel}/${name}` : name;
    let stat = null;
    try { stat = fs.lstatSync(abs); } catch { /* non c'è */ }
    if (exists && !stat) throw ctx.error(404, 'not_found', { path: relOut });
    if (!exists && stat) throw ctx.error(409, 'exists', { path: relOut });
    return { abs, rel: relOut, stat, root: parent.root };
  }

  // Cartelle che mancano prima della voce nuova ("a/b/c.ts"): quella più in fondo che esiste è
  // reale e dentro il progetto (resolve), le altre si creano con nomi controllati
  function makeParents(p, rel) {
    if (typeof rel !== 'string' || !PATH_RE.test(rel) || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) throw ctx.error(400, 'bad_path');
    const parts = rel.split(/[\\/]+/).filter(Boolean).slice(0, -1);
    let have = parts.length;
    while (have > 0) {
      try { resolve(p, parts.slice(0, have).join('/')); break; } catch (e) { if (e.status !== 404) throw e; have--; }
    }
    if (have === parts.length) return;
    const missing = parts.slice(have);
    if (missing.some(x => x === '.' || x === '..' || x === '.git' || !NAME_RE.test(x))) throw ctx.error(400, 'bad_name', { name: missing.find(x => !NAME_RE.test(x) || ['.', '..', '.git'].includes(x)) });
    const base = resolve(p, parts.slice(0, have).join('/'));
    if (!fs.statSync(base.real).isDirectory()) throw ctx.error(400, 'not_directory', { path: base.rel });
    try { fs.mkdirSync(path.join(base.real, ...missing), { recursive: true }); }
    catch (err) { throw ctx.error(403, 'unwritable', { path: parts.join('/'), error: err.code || err.message }); }
  }

  // POST { path, type: file|dir }: file vuoto o cartella (con le cartelle che mancano prima)
  function create(req, res) {
    const p = project(req.params.id);
    const { path: rel, type } = req.body || {};
    if (type !== 'file' && type !== 'dir') throw ctx.error(400, 'bad_type');
    makeParents(p, rel);
    const e = entry(p, rel, { exists: false });
    try {
      if (type === 'dir') fs.mkdirSync(e.abs);
      else fs.writeFileSync(e.abs, '', { flag: 'wx' });
    } catch (err) {
      if (err.code === 'EEXIST') throw ctx.error(409, 'exists', { path: e.rel });
      throw ctx.error(403, 'unwritable', { path: e.rel, error: err.code || err.message });
    }
    res.json({ path: e.rel, type });
  }

  // POST { from, to }: rinomina o sposta dentro il progetto, mai sopra una voce che esiste
  function rename(req, res) {
    const p = project(req.params.id);
    const { from, to } = req.body || {};
    const src = entry(p, from, { exists: true });
    const dst = entry(p, to, { exists: false });
    // una cartella non va dentro se stessa
    if (src.stat.isDirectory() && (dst.abs + path.sep).startsWith(src.abs + path.sep)) throw ctx.error(400, 'into_itself', { path: src.rel });
    try { fs.renameSync(src.abs, dst.abs); } catch (err) { throw ctx.error(403, 'unwritable', { path: src.rel, error: err.code || err.message }); }
    res.json({ from: src.rel, to: dst.rel });
  }

  // DELETE ?path=: file, link o cartella con tutto quello che contiene
  function remove(req, res) {
    const p = project(req.params.id);
    const e = entry(p, req.query.path, { exists: true });
    try {
      if (e.stat.isDirectory()) fs.rmSync(e.abs, { recursive: true });
      else fs.unlinkSync(e.abs);
    } catch (err) { throw ctx.error(403, 'unwritable', { path: e.rel, error: err.code || err.message }); }
    res.json({ path: e.rel, deleted: true });
  }

  const isBinary = buf => buf.subarray(0, 8000).includes(0);

  function tree(req, res) {
    const p = project(req.params.id);
    const { real, rel } = resolve(p, req.query.path || '');
    let stat;
    try { stat = fs.statSync(real); } catch { throw ctx.error(404, 'not_found', { path: rel }); }
    if (!stat.isDirectory()) throw ctx.error(400, 'not_directory', { path: rel });
    let dirents;
    try { dirents = fs.readdirSync(real, { withFileTypes: true }); } catch (e) { throw ctx.error(403, 'unreadable', { path: rel, error: e.code || e.message }); }
    const entries = [];
    for (const d of dirents) {
      if (HIDDEN.has(d.name)) continue;
      let type = d.isDirectory() ? 'dir' : d.isFile() ? 'file' : null;
      let size;
      if (d.isSymbolicLink() || type === 'file') {
        // un link vale per quello a cui punta (fuori dal progetto: non si apre, ma si vede)
        try { const s = fs.statSync(path.join(real, d.name)); type = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null; size = s.size; } catch { type = null; }
      }
      if (!type) continue;
      entries.push({ name: d.name, type, ...(type === 'file' ? { size } : {}) });
    }
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.type === 'dir' ? -1 : 1));
    res.json({ path: rel, entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES });
  }

  function readFile(req, res) {
    const p = project(req.params.id);
    const { real, rel } = resolve(p, req.query.path || '');
    const stat = fs.statSync(real);
    if (!stat.isFile()) throw ctx.error(400, 'not_file', { path: rel });
    const info = { path: rel, size: stat.size, mtime: stat.mtimeMs };
    if (stat.size > MAX_FILE) return res.json({ ...info, tooLarge: true, limit: MAX_FILE });
    const buf = fs.readFileSync(real);
    if (isBinary(buf)) return res.json({ ...info, binary: true });
    let writable = true;
    try { fs.accessSync(real, fs.constants.W_OK); } catch { writable = false; }
    res.json({ ...info, content: buf.toString('utf8'), writable, formatter: !!findPrettier(path.dirname(real)), linter: !!findEslint(path.dirname(real), real), languageServer: lsp.hasServer(real, p.path) });
  }

  function writeFile(req, res) {
    const p = project(req.params.id);
    const { path: rel, content, mtime, force } = req.body || {};
    if (typeof content !== 'string') throw ctx.error(400, 'bad_content');
    if (Buffer.byteLength(content) > MAX_FILE) throw ctx.error(413, 'too_large', { limit: MAX_FILE });
    const r = resolve(p, rel);
    const stat = fs.statSync(r.real);
    if (!stat.isFile()) throw ctx.error(400, 'not_file', { path: r.rel });
    // cambiato sul disco dopo l'apertura (un altro editor, git checkout…): serve la conferma
    if (!force && typeof mtime === 'number' && Math.abs(stat.mtimeMs - mtime) > 1) {
      throw ctx.error(409, 'changed_on_disk', { path: r.rel }, { mtime: stat.mtimeMs });
    }
    // scritto sul posto (non con rename): restano permessi, proprietario e link del file
    try { fs.writeFileSync(r.real, content, 'utf8'); } catch (e) { throw ctx.error(403, 'unwritable', { path: r.rel, error: e.code || e.message }); }
    const after = fs.statSync(r.real);
    res.json({ path: r.rel, size: after.size, mtime: after.mtimeMs });
  }

  // ---- git: stato dei file (il diff è quello della sezione Git) ----

  // git nella cartella del progetto; null se git manca o la cartella non è in un repository
  function git(cwd, args) {
    return new Promise(resolve => {
      execFile('git', ['-c', 'core.quotepath=off', '--no-optional-locks', ...args], { cwd, maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 20000 },
        (err, stdout) => resolve(err ? null : stdout));
    });
  }

  // X/Y di git status → uno stato per il colore
  function statusOf(xy) {
    if (xy === '??') return 'untracked';
    if (xy === '!!') return 'ignored';
    if (xy.includes('U') || xy === 'AA' || xy === 'DD') return 'conflict';
    if (xy.includes('D')) return 'deleted';
    if (xy[0] === 'A') return 'added';
    if (xy.includes('R') || xy.includes('C')) return 'renamed';
    return 'modified';
  }

  // { repo, branch, files: { <percorso nel progetto>: stato } }; le cartelle non tracciate o
  // ignorate per intero finiscono con "/"
  async function gitStatus(req, res) {
    const p = project(req.params.id);
    const { root } = resolve(p, '');
    const prefix = await git(root, ['rev-parse', '--show-prefix']);
    if (prefix === null) return res.json({ repo: false });
    const pre = prefix.trim();
    const out = await git(root, ['status', '--porcelain', '-b', '-z', '--ignored=matching', '--', '.']);
    if (out === null) return res.json({ repo: false });
    const fields = out.split('\0');
    let branch = null;
    if (fields[0]?.startsWith('## ')) branch = fields.shift().slice(3).split('...')[0].replace(/^No commits yet on /, '');
    const files = {};
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (!f) continue;
      const xy = f.slice(0, 2);
      const name = f.slice(3);
      if (/[RC]/.test(xy)) i++; // rinomina: segue il percorso di prima
      // percorsi del repository → percorsi del progetto (che può esserne una sottocartella)
      if (pre && !name.startsWith(pre)) continue;
      files[name.slice(pre.length)] = statusOf(xy);
    }
    const head = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD']))?.trim() || null;
    res.json({ repo: true, branch, head, files });
  }

  // GET ?path=: il file com'è nell'ultimo commit, per le righe cambiate nel margine.
  // { tracked: false } se git non c'è, il file non è nel commit o è troppo grande o binario
  // rotte HTTP dei progetti CodeIgniter (quelle Express le trova il modulo HTTP)
  function phpRoutes(req, res) {
    const p = project(req.params.id);
    let root;
    try { root = fs.realpathSync(p.path); } catch { throw ctx.error(404, 'project_missing', { path: p.path }); }
    res.json(discoverPhpRoutes(root));
  }

  // Sorveglianza dei file al posto del polling: la pagina dice quali cartelle le servono (quelle
  // aperte nell'albero e quelle dei file nelle schede) e riceve, via SSE, i nomi cambiati in ognuna
  // (changed: { paths, dirs } — dirs le cartelle in cui qualcosa è stato creato, rinominato o tolto)
  // e i cambiamenti della cartella di git (git: HEAD, index, rami). Una cartella alla volta, non
  // ricorsiva: node_modules e simili non costano niente finché non si aprono. Eventi raccolti in
  // pacchetti di WATCH_MS; un cambio delle cartelle è un nuovo stream.
  const MAX_WATCH = 300, WATCH_MS = 250;
  async function watchFiles(req, res) {
    const p = project(req.params.id);
    let list;
    try { list = JSON.parse(typeof req.query.dirs === 'string' ? req.query.dirs : '[""]'); } catch { list = null; }
    if (!Array.isArray(list) || list.length > MAX_WATCH || list.some(d => typeof d !== 'string')) throw ctx.error(400, 'bad_path');
    const { root } = resolve(p, '');
    const watchers = [];
    let closed = false, timer = null, gitHit = false;
    const paths = new Set(), changedDirs = new Set();
    res.on('close', () => { closed = true; clearTimeout(timer); for (const w of watchers) try { w.close(); } catch { /* già chiuso */ } });
    const send = ctx.sse(res);
    const flush = () => {
      timer = null;
      if (paths.size || changedDirs.size) send('changed', { paths: [...paths], dirs: [...changedDirs] });
      if (gitHit) send('git', {});
      paths.clear(); changedDirs.clear(); gitHit = false;
    };
    const later = () => { if (!timer && !closed) timer = setTimeout(flush, WATCH_MS); };
    const watchDir = (abs, onEvent) => {
      try {
        const w = fs.watch(abs, { persistent: false }, onEvent);
        w.on('error', () => { try { w.close(); } catch { /* già chiuso */ } });
        watchers.push(w);
      } catch { /* cartella sparita o limite del sistema: resta solo il controllo al ritorno nella pagina */ }
    };
    for (const d of new Set(list)) {
      let r;
      try { r = resolve(p, d); if (!fs.statSync(r.real).isDirectory()) continue; } catch { continue; }
      watchDir(r.real, (type, name) => {
        const n = name ? String(name).split(path.sep).join('/') : null;
        if (n === '.git' || HIDDEN.has(n)) return;
        if (n) paths.add(r.rel ? `${r.rel}/${n}` : n);
        if (type === 'rename' || !n) changedDirs.add(r.rel);
        later();
      });
    }
    const gitDir = (await git(root, ['rev-parse', '--absolute-git-dir']))?.trim();
    if (closed) return;
    if (gitDir) for (const d of [gitDir, path.join(gitDir, 'refs', 'heads')]) {
      // i .lock vanno e vengono a ogni comando: conta solo il file vero (index, HEAD, il ramo)
      watchDir(d, (type, name) => { if (name && String(name).endsWith('.lock')) return; gitHit = true; later(); });
    }
    send('ready', { watching: watchers.length });
  }

  // data di modifica dei file aperti, per riprendere quelli cambiati su disco (da un agente, un
  // altro editor, git…): un file che non c'è più (o non si legge) è missing
  function statFiles(req, res) {
    const p = project(req.params.id);
    const list = req.body?.paths;
    if (!Array.isArray(list) || list.length > 300 || list.some(x => typeof x !== 'string')) throw ctx.error(400, 'bad_files');
    const files = list.map(rel => {
      try {
        const r = resolve(p, rel);
        const st = fs.statSync(r.real);
        return st.isFile() ? { path: rel, mtime: st.mtimeMs, size: st.size } : { path: rel, missing: true };
      } catch { return { path: rel, missing: true }; }
    });
    res.json({ files });
  }

  async function headFile(req, res) {
    const p = project(req.params.id);
    const { root, rel } = resolve(p, req.query.path);
    if (!rel) throw ctx.error(400, 'bad_path');
    const size = await git(root, ['cat-file', '-s', `HEAD:./${rel}`]);
    if (size === null || Number(size) > MAX_FILE) return res.json({ tracked: false });
    const content = await git(root, ['show', `HEAD:./${rel}`]);
    if (content === null || content.includes('\0')) return res.json({ tracked: false });
    res.json({ tracked: true, content });
  }

  // POST { path, content }: chi ha scritto ogni riga (git blame sul testo dell'editor, anche non
  // salvato: le righe cambiate risultano non ancora nel commit). { tracked, commits: [{ sha, author,
  // email, time, summary, uncommitted? }], lines: [indice in commits per ogni riga] }
  function blame(req, res) {
    const p = project(req.params.id);
    const { path: rel, content } = req.body || {};
    if (typeof content !== 'string') throw ctx.error(400, 'bad_content');
    if (Buffer.byteLength(content) > MAX_FILE) throw ctx.error(413, 'too_large', { limit: MAX_FILE });
    const r = resolve(p, rel);
    const { root } = resolve(p, '');
    return new Promise(done => {
      const child = spawn('git', ['-c', 'core.quotepath=off', '--no-optional-locks', 'blame', '--porcelain', '--contents', '-', '--', r.rel], { cwd: root, windowsHide: true });
      let out = '', err = '';
      const timer = setTimeout(() => child.kill(), 20000);
      child.stdout.setEncoding('utf8').on('data', d => { out += d; if (out.length > 64 * 1024 * 1024) child.kill(); });
      child.stderr.setEncoding('utf8').on('data', d => { err += d; });
      child.on('error', () => { clearTimeout(timer); done(res.json({ tracked: false })); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) return done(res.json({ tracked: false, ...(/not a git repository/i.test(err) ? {} : { reason: err.split('\n')[0].slice(0, 300) }) }));
        const commits = [], index = new Map(), lines = [];
        let cur = null;
        for (const line of out.split('\n')) {
          if (line.startsWith('\t')) { lines.push(index.get(cur)); continue; }
          const h = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
          if (h) {
            cur = h[1];
            if (!index.has(cur)) { index.set(cur, commits.length); commits.push({ sha: cur, ...(/^0+$/.test(cur) ? { uncommitted: true } : {}) }); }
            continue;
          }
          const c = commits[index.get(cur)];
          if (!c) continue;
          const sp = line.indexOf(' ');
          const k = sp < 0 ? line : line.slice(0, sp), v = sp < 0 ? '' : line.slice(sp + 1);
          if (k === 'author') c.author = v.slice(0, 200);
          else if (k === 'author-mail') c.email = v.replace(/^<|>$/g, '').slice(0, 200);
          else if (k === 'author-time') c.time = Number(v) * 1000;
          else if (k === 'summary') c.summary = v.slice(0, 500);
        }
        // righe non ancora nel commit: git ci mette "External file (--contents)", testo suo
        for (const c of commits) if (c.uncommitted) { delete c.author; delete c.email; delete c.summary; delete c.time; }
        done(res.json({ tracked: true, commits, lines }));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(content);
    });
  }

  // GET ?sha=: messaggio completo e file cambiati di un commit (per il blame)
  async function commitInfo(req, res) {
    const p = project(req.params.id);
    const { root } = resolve(p, '');
    const sha = String(req.query.sha || '');
    if (!/^[0-9a-f]{7,40}$/.test(sha)) throw ctx.error(400, 'bad_sha');
    const out = await git(root, ['show', '--no-color', '--format=%H%x00%an%x00%ae%x00%at%x00%B%x00', '--stat=200', '--no-renames', sha]);
    if (out === null) throw ctx.error(404, 'no_commit', { sha });
    const [hash, author, email, time, body, stat = ''] = out.split('\0');
    res.json({ sha: hash, author, email, time: Number(time) * 1000, message: body.trim().slice(0, 20000), stat: stat.trim().split('\n').slice(0, 200).join('\n') });
  }

  // ---- elenco dei file, ricerca, percorsi dalle uscite, formattazione ----

  // File del progetto (percorsi relativi): con git quelli tracciati e i nuovi non ignorati,
  // altrimenti la cartella senza dipendenze e build. { files, truncated }
  async function listFiles(root) {
    const out = await git(root, ['ls-files', '-co', '--exclude-standard', '-z']);
    let files;
    if (out !== null) {
      files = out.split('\0').filter(f => f && !f.split('/').includes('.git'));
      // tracciati ma eliminati: fuori
      files = files.filter(f => { try { return fs.statSync(path.join(root, f)).isFile(); } catch { return false; } });
    } else {
      files = [];
      const walk = (dir, rel) => {
        let list;
        try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const d of list) {
          if (files.length > MAX_LIST) return;
          if (HIDDEN.has(d.name)) continue;
          const r = rel ? `${rel}/${d.name}` : d.name;
          if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name)) walk(path.join(dir, d.name), r); }
          else if (d.isFile()) files.push(r);
        }
      };
      walk(root, '');
    }
    files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    return { files: files.slice(0, MAX_LIST), truncated: files.length > MAX_LIST };
  }

  async function files(req, res) {
    const p = project(req.params.id);
    const { root } = resolve(p, '');
    res.json(await listFiles(root));
  }

  // Ricerca di testo (o espressione regolare) nei file del progetto, in un worker che si ferma
  // dopo SEARCH_TIMEOUT: { results: [{ path, line, column, length, text }], files, truncated, timedOut }
  async function search(req, res) {
    const p = project(req.params.id);
    const { root } = resolve(p, '');
    const { q, regex, matchCase, word } = req.body || {};
    if (typeof q !== 'string' || !q || q.length > 500) throw ctx.error(400, 'bad_query');
    const { source, flags } = buildQuery({ q, regex, matchCase, word });
    try { new RegExp(source, flags); } catch (e) { throw ctx.error(400, 'bad_regex', { error: e.message }); }
    const { files: list } = await listFiles(root);
    const results = [];
    let searched = 0, timedOut = false;
    await new Promise(done => {
      const w = new Worker(path.join(__dirname, 'search-worker.js'), { workerData: { root, files: list, source, flags, max: SEARCH_MAX + 1, maxFile: MAX_FILE } });
      const timer = setTimeout(() => { timedOut = true; w.terminate(); }, SEARCH_TIMEOUT);
      w.on('message', m => { results.push(...m.results); searched = m.searched; });
      w.on('error', () => {});
      w.on('exit', () => { clearTimeout(timer); done(); });
    });
    res.json({ results: results.slice(0, SEARCH_MAX), files: searched, truncated: results.length > SEARCH_MAX, timedOut });
  }

  // POST { q, regex, matchCase, word, replace, files: [{ path, skip?: [[riga, colonna]] }] }: sostituisce
  // nei file (sul disco, scritti sul posto) le corrispondenze della ricerca, tranne quelle in skip.
  // { files: [{ path, count, size, mtime }], replaced, errors: [{ path, error }] }
  async function replace(req, res) {
    const p = project(req.params.id);
    const { q, regex, matchCase, word, replace: template, files: list } = req.body || {};
    if (typeof q !== 'string' || !q || q.length > 500) throw ctx.error(400, 'bad_query');
    if (typeof template !== 'string' || template.length > 10000) throw ctx.error(400, 'bad_replace');
    if (!Array.isArray(list) || !list.length || list.length > 5000) throw ctx.error(400, 'bad_files');
    const { source, flags } = buildQuery({ q, regex, matchCase, word });
    let re;
    try { re = new RegExp(source, flags); } catch (e) { throw ctx.error(400, 'bad_regex', { error: e.message }); }
    const done = [], errors = [];
    let replaced = 0;
    const started = Date.now();
    for (const f of list) {
      let r;
      try { r = resolve(p, f?.path); } catch (e) { errors.push({ path: String(f?.path).slice(0, 300), error: e.message }); continue; }
      try {
        if (Date.now() - started > SEARCH_TIMEOUT) throw new Error('timeout');
        const stat = fs.statSync(r.real);
        if (!stat.isFile() || stat.size > MAX_FILE) throw new Error('not a text file');
        const buf = fs.readFileSync(r.real);
        if (buf.subarray(0, 8000).includes(0)) throw new Error('binary');
        const skip = new Set((Array.isArray(f.skip) ? f.skip : []).slice(0, 10000).filter(x => Array.isArray(x) && Number.isInteger(x[0]) && Number.isInteger(x[1])).map(([l, c]) => `${l}:${c}`));
        const out = replaceText(buf.toString('utf8'), re, template, skip);
        if (!out.count) continue;
        fs.writeFileSync(r.real, out.text, 'utf8');
        const after = fs.statSync(r.real);
        done.push({ path: r.rel, count: out.count, size: after.size, mtime: after.mtimeMs });
        replaced += out.count;
      } catch (e) { errors.push({ path: r.rel, error: e.code || e.message }); }
    }
    res.json({ files: done, replaced, errors });
  }

  // Percorso scritto in un'uscita (src/app.ts, /home/x/a.js, ~/p/b.ts, C:\x\c.cs) → progetto e
  // percorso relativo del file, se è in un progetto: { project, path } o 404
  function locate(req, res) {
    const { path: text, project: preferred } = req.body || {};
    if (typeof text !== 'string' || !text || !PATH_RE.test(text)) throw ctx.error(400, 'bad_path');
    let target = text.startsWith('~/') ? path.join(os.homedir(), text.slice(2)) : text;
    const projects = ctx.projects.list();
    const real = abs => { try { return fs.realpathSync(abs); } catch { return null; } };
    const inside = (root, abs) => abs === root || abs.startsWith(root + path.sep);
    const found = (p, root, abs) => {
      try { if (!fs.statSync(abs).isFile()) return null; } catch { return null; }
      return { project: p.id, path: path.relative(root, abs).split(path.sep).join('/') };
    };
    if (path.isAbsolute(target) || /^[a-z]:[\\/]/i.test(target)) {
      const abs = real(target);
      if (abs) {
        // il progetto più interno che lo contiene
        const hits = projects.map(p => ({ p, root: real(p.path) })).filter(x => x.root && inside(x.root, abs)).sort((a, b) => b.root.length - a.root.length);
        for (const h of hits) { const r = found(h.p, h.root, abs); if (r) return res.json(r); }
      }
    } else {
      const parts = target.split(/[\\/]+/).filter(x => x && x !== '.');
      if (!parts.includes('..') && !parts.includes('.git')) {
        const order = [...projects].sort((a, b) => (b.id === preferred) - (a.id === preferred));
        for (const p of order) {
          const root = real(p.path);
          const abs = root && real(path.join(root, ...parts));
          if (abs && inside(root, abs)) { const r = found(p, root, abs); if (r) return res.json(r); }
        }
      }
    }
    throw ctx.error(404, 'not_located', { path: text });
  }

  // Prettier del progetto: node_modules/prettier dalla cartella del file in su (come npx)
  // pacchetto del progetto (Prettier, ESLint) nella node_modules più vicina, dalla cartella del file
  // in su: { bin, version, dir } con dir la cartella che contiene node_modules
  function findTool(startDir, name) {
    for (let dir = startDir; ; dir = path.dirname(dir)) {
      const pkg = path.join(dir, 'node_modules', name, 'package.json');
      try {
        const j = JSON.parse(fs.readFileSync(pkg, 'utf8'));
        const bin = typeof j.bin === 'string' ? j.bin : j.bin?.[name];
        if (bin) return { bin: path.join(path.dirname(pkg), bin), version: j.version, dir };
      } catch { /* qui non c'è */ }
      if (path.dirname(dir) === dir) return null;
    }
  }
  const findPrettier = dir => findTool(dir, 'prettier');
  // ESLint solo per i file che controlla di solito
  const LINT_RE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
  const findEslint = (dir, file) => (LINT_RE.test(file) ? findTool(dir, 'eslint') : null);

  // node <bin> args, con il testo su stdin: { code, stdout, stderr }
  function runTool(bin, args, cwd, input) {
    return new Promise(done => {
      const child = spawn(process.execPath, [bin, ...args], { cwd, windowsHide: true });
      let stdout = '', stderr = '';
      const timer = setTimeout(() => child.kill(), 30000);
      child.stdout.setEncoding('utf8').on('data', d => { stdout += d; });
      child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
      child.on('error', e => { clearTimeout(timer); done({ code: -1, stdout: '', stderr: e.message }); });
      child.on('close', code => { clearTimeout(timer); done({ code, stdout, stderr }); });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }
  const firstLines = text => (text || '').trim().split('\n').slice(0, 6).join('\n').slice(0, 1000);

  // POST { path, content }: il testo formattato con il Prettier e la configurazione del progetto
  async function format(req, res) {
    const p = project(req.params.id);
    const { path: rel, content } = req.body || {};
    if (typeof content !== 'string') throw ctx.error(400, 'bad_content');
    if (Buffer.byteLength(content) > MAX_FILE) throw ctx.error(413, 'too_large', { limit: MAX_FILE });
    const r = resolve(p, rel);
    const prettier = findPrettier(path.dirname(r.real));
    if (!prettier) throw ctx.error(404, 'no_prettier');
    const out = await runTool(prettier.bin, ['--stdin-filepath', r.real], r.root, content);
    if (out.code !== 0) throw ctx.error(422, 'format_failed', { error: firstLines(out.stderr) });
    res.json({ content: out.stdout, prettier: prettier.version });
  }

  // POST { path, content }: i problemi trovati dall'ESLint e dalla configurazione del progetto sul
  // testo dell'editor (anche non salvato). { diagnostics: [{ line, column, endLine?, endColumn?,
  // severity: error|warning, message, rule }], eslint, error? } — error: ESLint non ha potuto
  // controllare il file (configurazione mancante o sbagliata), senza problemi
  async function lint(req, res) {
    const p = project(req.params.id);
    const { path: rel, content, fixAll } = req.body || {};
    if (typeof content !== 'string') throw ctx.error(400, 'bad_content');
    if (Buffer.byteLength(content) > MAX_FILE) throw ctx.error(413, 'too_large', { limit: MAX_FILE });
    const r = resolve(p, rel);
    const eslint = findEslint(path.dirname(r.real), r.real);
    if (!eslint) throw ctx.error(404, 'no_eslint');
    // fixAll: il testo con tutte le correzioni automatiche (--fix-dry-run, il file non viene toccato)
    const out = await runTool(eslint.bin, ['--stdin', '--stdin-filename', r.real, '--format', 'json', ...(fixAll ? ['--fix-dry-run'] : [])], eslint.dir, content);
    let report = null;
    if (out.code === 0 || out.code === 1) { try { report = JSON.parse(out.stdout); } catch { /* sotto */ } }
    if (!Array.isArray(report)) return res.json({ diagnostics: [], eslint: eslint.version, error: firstLines(out.stderr || out.stdout) || `exit ${out.code}` });
    if (fixAll) return res.json({ output: typeof report[0]?.output === 'string' ? report[0].output : null, eslint: eslint.version });
    // correzioni di ESLint (fix e suggestions): da offset del testo a { line, character } da 0,
    // senza i \r (le colonne dell'editor)
    const starts = [0];
    for (let i = content.indexOf('\n'); i >= 0; i = content.indexOf('\n', i + 1)) starts.push(i + 1);
    const posOf = off => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
      const lineEnd = lo + 1 < starts.length ? starts[lo + 1] - 1 : content.length;
      return { line: lo, character: Math.min(off, lineEnd > starts[lo] && content[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd) - starts[lo] };
    };
    const fixOf = f => (f && Array.isArray(f.range) && typeof f.text === 'string' ? { range: { start: posOf(f.range[0]), end: posOf(f.range[1]) }, newText: f.text.replace(/\r\n/g, '\n') } : null);
    const diagnostics = [];
    for (const m of report[0]?.messages || []) {
      // "File ignored because…": il file è fuori dalla configurazione, nessun problema
      if (!m.ruleId && !m.fatal && /ignored/i.test(m.message || '')) continue;
      diagnostics.push({
        line: Number(m.line) || 1, column: Number(m.column) || 1,
        ...(m.endLine ? { endLine: Number(m.endLine), endColumn: Number(m.endColumn) || 1 } : {}),
        severity: m.severity === 2 || m.fatal ? 'error' : 'warning',
        message: String(m.message || '').slice(0, 2000), rule: m.ruleId || null,
        ...(fixOf(m.fix) ? { fix: fixOf(m.fix) } : {}),
        ...(Array.isArray(m.suggestions) && m.suggestions.length ? { suggestions: m.suggestions.slice(0, 10).map(x => ({ desc: String(x.desc || '').slice(0, 300), fix: fixOf(x.fix) })).filter(x => x.fix) } : {}),
      });
    }
    res.json({ diagnostics, eslint: eslint.version });
  }

  // CodeMirror 6 (MIT, vendor/, da scripts/codemirror del repository): il core serve solo i file
  // dichiarati nel manifest
  // immagini del progetto per l'anteprima Markdown (<img> della stessa origine): solo i tipi di
  // immagine, con il tipo deciso dall'estensione e niente script (anche negli SVG)
  const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml' };
  const MAX_IMAGE = 20 * 1024 * 1024;
  function image(req, res) {
    const p = project(req.params.id);
    const { real, rel } = resolve(p, req.query.path || '');
    const type = IMAGE_TYPES[path.extname(rel).slice(1).toLowerCase()];
    if (!type) throw ctx.error(400, 'not_image', { path: rel });
    const stat = fs.statSync(real);
    if (!stat.isFile()) throw ctx.error(400, 'not_file', { path: rel });
    if (stat.size > MAX_IMAGE) throw ctx.error(413, 'too_large', { limit: MAX_IMAGE });
    res.set({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Cache-Control': 'no-cache' });
    res.send(fs.readFileSync(real));
  }

  function codemirror(req, res) {
    res.type('application/javascript');
    res.set('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.sendFile(path.join(__dirname, 'vendor', 'codemirror.min.js'));
  }

  // Cartelle, file e git solo con la master password sbloccata: con il vault bloccato (o da
  // creare) il 423 del core, che il frontend gestisce chiedendo la password
  const requireVault = () => { if (ctx.vault.state() !== 'unlocked') ctx.vault.encrypt(''); };
  const locked = fn => async (req, res) => { requireVault(); return fn(req, res); };
  lsp = createLsp(ctx, { project, resolve, maxFile: MAX_FILE });
  const lspHandlers = Object.fromEntries(Object.entries(lsp.handlers).map(([k, fn]) => [k, locked(fn)]));

  return { handlers: { tree: locked(tree), readFile: locked(readFile), writeFile: locked(writeFile), create: locked(create), rename: locked(rename), remove: locked(remove), gitStatus: locked(gitStatus), blame: locked(blame), commitInfo: locked(commitInfo), headFile: locked(headFile), statFiles: locked(statFiles), watchFiles: locked(watchFiles), image: locked(image), phpRoutes: locked(phpRoutes), files: locked(files), search: locked(search), replace: locked(replace), locate: locked(locate), format: locked(format), lint: locked(lint), codemirror, ...lspHandlers }, shutdown: () => lsp.shutdown() };
};
