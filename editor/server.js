// Editor: cartelle e file di un progetto (una cartella alla volta), lettura e salvataggio dei file
// di testo. Ogni percorso è relativo alla cartella del progetto e resta dentro di essa, anche
// seguendo i link; si salvano solo file che esistono già, e un file cambiato sul disco dopo
// l'apertura non viene sovrascritto senza conferma.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const MAX_FILE = 2 * 1024 * 1024;  // oltre: non si apre nell'editor
const MAX_ENTRIES = 2000;          // voci di una cartella mostrate
const HIDDEN = new Set(['.git', '.DS_Store', 'Thumbs.db']);
const PATH_RE = /^[^\0]{0,1024}$/;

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
    if (path.isAbsolute(rel) || parts.some(x => x === '..' || x === '.')) throw ctx.error(400, 'bad_path');
    let root, real;
    try { root = fs.realpathSync(p.path); } catch { throw ctx.error(404, 'project_missing', { path: p.path }); }
    try { real = fs.realpathSync(path.join(root, ...parts)); } catch { throw ctx.error(404, 'not_found', { path: rel }); }
    if (real !== root && !real.startsWith(root + path.sep)) throw ctx.error(400, 'outside', { path: rel });
    return { root, real, rel: parts.join('/') };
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

  // ---- git: stato dei file e contenuto dell'ultimo commit ----

  // git nella cartella del progetto; null se git manca o la cartella non è in un repository
  function git(cwd, args, { maxBuffer = 16 * 1024 * 1024, encoding = 'utf8' } = {}) {
    return new Promise(resolve => {
      execFile('git', ['-c', 'core.quotepath=off', '--no-optional-locks', ...args], { cwd, maxBuffer, encoding, windowsHide: true, timeout: 20000 },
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

  // contenuto del file nell'ultimo commit, per il diff con quello nell'editor
  async function gitHead(req, res) {
    const p = project(req.params.id);
    const { root, rel } = resolve(p, req.query.path || '');
    if (!rel) throw ctx.error(400, 'bad_path');
    const buf = await git(root, ['show', `HEAD:./${rel}`], { encoding: 'buffer', maxBuffer: MAX_FILE + 1 });
    if (buf === null) return res.json({ path: rel, tracked: false });
    if (buf.length > MAX_FILE) return res.json({ path: rel, tracked: true, tooLarge: true });
    if (isBinary(buf)) return res.json({ path: rel, tracked: true, binary: true });
    res.json({ path: rel, tracked: true, content: buf.toString('utf8') });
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

  return { handlers: { tree: locked(tree), readFile: locked(readFile), writeFile: locked(writeFile), gitStatus: locked(gitStatus), gitHead: locked(gitHead), highlighter } };
};
