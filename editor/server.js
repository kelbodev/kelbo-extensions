// Editor: cartelle e file di un progetto (una cartella alla volta), lettura e salvataggio dei file
// di testo, file e cartelle nuovi, rinomina ed eliminazione. Ogni percorso è relativo alla cartella
// del progetto e resta dentro di essa, anche seguendo i link; un file cambiato sul disco dopo
// l'apertura non viene sovrascritto senza conferma. .git non si tocca.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const MAX_FILE = 2 * 1024 * 1024;  // oltre: non si apre nell'editor
const MAX_ENTRIES = 2000;          // voci di una cartella mostrate
const HIDDEN = new Set(['.git', '.DS_Store', 'Thumbs.db']);
const PATH_RE = /^[^\0]{0,1024}$/;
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
    res.json({ ...info, content: buf.toString('utf8'), writable });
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
    res.json({ repo: true, branch, files });
  }

  // highlight.js (BSD-3, vendor/): il core serve solo i file dichiarati nel manifest
  function highlighter(req, res) {
    res.type('application/javascript');
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.join(__dirname, 'vendor', 'highlight.min.js'));
  }

  // Cartelle, file e git solo con la master password sbloccata: con il vault bloccato (o da
  // creare) il 423 del core, che il frontend gestisce chiedendo la password
  const requireVault = () => { if (ctx.vault.state() !== 'unlocked') ctx.vault.encrypt(''); };
  const locked = fn => async (req, res) => { requireVault(); return fn(req, res); };

  return { handlers: { tree: locked(tree), readFile: locked(readFile), writeFile: locked(writeFile), create: locked(create), rename: locked(rename), remove: locked(remove), gitStatus: locked(gitStatus), highlighter } };
};
