// Rotte HTTP dei progetti PHP con CodeIgniter, per analisi statica (niente codice eseguito): dove
// sono definite e quale metodo di quale controller le gestisce. Le rotte Express le trova il
// modulo HTTP; queste le unisce il frontend dell'editor.
// - CodeIgniter 4: app/Config/Routes.php ($routes->get/post/…/add/match, group con il prefisso,
//   resource) e i controller sotto app/Controllers secondo il namespace.
// - CodeIgniter 3: application/config/routes.php ($route['from'] = 'controller/metodo', anche per
//   verbo) più l'instradamento automatico /controller/metodo dei metodi pubblici dei controller.
const fs = require('fs');
const path = require('path');

const MAX_FILES = 2000;
const MAX_SIZE = 512 * 1024;
const MAX_ROUTES = 3000;
const VERBS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'add', 'cli'];

const read = file => {
  try { const st = fs.statSync(file); return st.isFile() && st.size <= MAX_SIZE ? fs.readFileSync(file, 'utf8') : null; } catch { return null; }
};
const lineAt = (text, index) => text.slice(0, index).split('\n').length;

// commenti PHP sostituiti da spazi (righe e posizioni invariate), stringhe intatte
function stripComments(src) {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if ((c === '/' && n === '/') || c === '#') { while (i < src.length && src[i] !== '\n') { out += ' '; i++; } out += src[i] ?? ''; continue; }
    if (c === '/' && n === '*') {
      out += '  '; i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++; }
      out += '  '; i++; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1); i = j; continue;
    }
    out += c;
  }
  return out;
}
// testo senza stringhe (per contare le graffe)
const blankStrings = src => src.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, m => m.replace(/[^\n]/g, ' '));

const joinPath = (...parts) => `/${parts.map(p => String(p || '').replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;

// riga di "function nome(" in un file (null se non c'è)
function methodLine(file, name) {
  const src = read(file);
  if (!src) return null;
  const m = new RegExp(`function\\s+${name.replace(/\W/g, '')}\\s*\\(`, 'i').exec(src);
  return m ? lineAt(src, m.index) : null;
}

// ---------- CodeIgniter 4 ----------

function ci4(root) {
  const routesFile = path.join(root, 'app', 'Config', 'Routes.php');
  const raw = read(routesFile);
  if (raw == null) return null;
  const src = stripComments(raw);
  const plain = blankStrings(src);
  const rel = f => path.relative(root, f).split(path.sep).join('/');
  let defaultNs = 'App\\Controllers';
  const ns = /setDefaultNamespace\(\s*['"]([\\\w]+)['"]/.exec(src);
  if (ns) defaultNs = ns[1].replace(/^\\/, '');

  // gruppi: prefisso e namespace dentro la loro funzione (dalla graffa che la apre a quella che la chiude)
  const groups = [];
  for (const m of src.matchAll(/->group\(\s*['"]([^'"]*)['"]\s*,\s*(?:(\[[^\]]*\])\s*,\s*)?(?:static\s+)?function\s*\([^)]*\)\s*(?:use\s*\([^)]*\)\s*)?\{/g)) {
    const open = m.index + m[0].length - 1;
    let depth = 0, close = plain.length;
    for (let i = open; i < plain.length; i++) {
      if (plain[i] === '{') depth++;
      else if (plain[i] === '}' && --depth === 0) { close = i; break; }
    }
    const gns = m[2] && /['"]namespace['"]\s*=>\s*['"]([\\\w]+)['"]/.exec(m[2]);
    groups.push({ from: open, to: close, prefix: m[1], ns: gns ? gns[1].replace(/^\\/, '') : null });
  }
  const scopeAt = index => {
    const mine = groups.filter(g => g.from < index && index < g.to).sort((a, b) => a.from - b.from);
    return { prefix: mine.map(g => g.prefix), ns: mine.map(g => g.ns).filter(Boolean).pop() || defaultNs };
  };

  // controller (nome com'è scritto nella rotta) → file sotto app/Controllers
  const controllerFile = (name, nsHere) => {
    let fq = name.replace(/^\\/, '');
    if (!fq.includes('\\')) fq = `${nsHere}\\${fq}`;
    const m = /^App\\Controllers\\(.+)$/.exec(fq);
    if (!m) return null;
    const file = path.join(root, 'app', 'Controllers', ...m[1].split('\\')) + '.php';
    return fs.existsSync(file) ? file : null;
  };
  const handlerOf = (text, nsHere) => {
    // 'Users::show/$1', '\App\Controllers\Users::show', [Users::class, 'show'], Users::class . '::show'
    let m = /^\s*['"]([\\\w]+)::(\w+)[^'"]*['"]/.exec(text) || /^\s*\[\s*\\?([\\\w]+)::class\s*,\s*['"](\w+)['"]/.exec(text);
    if (!m) return null;
    const file = controllerFile(m[1], nsHere);
    if (!file) return { name: `${m[1]}::${m[2]}`, file: null, line: null };
    return { name: `${m[1].split('\\').pop()}::${m[2]}`, file: rel(file), line: methodLine(file, m[2]) };
  };

  const routes = [];
  const add = (method, from, index, handler) => {
    if (routes.length >= MAX_ROUTES) return;
    const scope = scopeAt(index);
    routes.push({ method, path: joinPath(...scope.prefix, from), file: rel(routesFile), line: lineAt(src, index), handler: handler ? handlerOf(handler, scope.ns) : null, source: 'codeigniter4' });
  };
  const verbs = VERBS.join('|');
  for (const m of src.matchAll(new RegExp(`->(${verbs})\\(\\s*['"]([^'"]*)['"]\\s*,\\s*([^;]*)`, 'g'))) {
    if (m[1] === 'cli') continue;
    add(m[1] === 'add' ? 'ALL' : m[1].toUpperCase(), m[2], m.index, m[3]);
  }
  for (const m of src.matchAll(/->match\(\s*\[([^\]]*)\]\s*,\s*['"]([^'"]*)['"]\s*,\s*([^;]*)/g)) {
    for (const v of m[1].matchAll(/['"](\w+)['"]/g)) add(v[1].toUpperCase(), m[2], m.index, m[3]);
  }
  // resource('photos', ['controller' => 'Gallery']): le sette rotte REST
  for (const m of src.matchAll(/->resource\(\s*['"]([^'"]+)['"]\s*(?:,\s*(\[[^\]]*\]))?/g)) {
    const ctl = (m[2] && /['"]controller['"]\s*=>\s*['"]([\\\w]+)['"]/.exec(m[2])?.[1]) || m[1].split('/').pop().replace(/^\w/, c => c.toUpperCase());
    const rest = [['GET', '', 'index'], ['GET', 'new', 'new'], ['POST', '', 'create'], ['GET', '(:segment)', 'show'], ['GET', '(:segment)/edit', 'edit'], ['PUT', '(:segment)', 'update'], ['PATCH', '(:segment)', 'update'], ['DELETE', '(:segment)', 'delete']];
    for (const [verb, tail, method] of rest) add(verb, joinPath(m[1], tail), m.index, `'${ctl}::${method}'`);
  }
  routes.sort((a, b) => a.line - b.line);
  return { framework: 'codeigniter4', routes };
}

// ---------- CodeIgniter 3 ----------

function ci3(root) {
  const index = read(path.join(root, 'index.php')) || '';
  const appName = /\$application_folder\s*=\s*['"]([^'"]+)['"]/.exec(index)?.[1] || 'application';
  const app = path.resolve(root, appName);
  if (app !== root && !app.startsWith(root + path.sep)) return null;
  const routesFile = path.join(app, 'config', 'routes.php');
  const raw = read(routesFile);
  if (raw == null || !fs.existsSync(path.join(app, 'controllers'))) return null;
  const rel = f => path.relative(root, f).split(path.sep).join('/');
  const ctlDir = path.join(app, 'controllers');

  // controller e metodo da "dir/controller/metodo/$1": il file è Controller.php (anche in sottocartelle)
  const handlerOf = target => {
    const segs = target.split('/').filter(s => s && !s.startsWith('$'));
    for (let i = segs.length; i >= 1; i--) {
      const dir = segs.slice(0, i - 1), name = segs[i - 1];
      const file = path.join(ctlDir, ...dir, name.charAt(0).toUpperCase() + name.slice(1) + '.php');
      if (fs.existsSync(file)) {
        const method = segs[i] || 'index';
        return { name: `${name}::${method}`, file: rel(file), line: methodLine(file, method) };
      }
    }
    return null;
  };

  const routes = [];
  const src = stripComments(raw);
  for (const m of src.matchAll(/\$route\[\s*['"]([^'"]+)['"]\s*\](?:\[\s*['"](\w+)['"]\s*\])?\s*=\s*['"]([^'"]*)['"]/g)) {
    if (routes.length >= MAX_ROUTES) break;
    const [, from, verb, to] = m;
    if (from === '404_override' || from === 'translate_uri_dashes') continue;
    routes.push({ method: verb ? verb.toUpperCase() : 'ALL', path: from === 'default_controller' ? '/' : joinPath(from), file: rel(routesFile), line: lineAt(src, m.index), handler: handlerOf(to), source: 'codeigniter3' });
  }
  // instradamento automatico: /controller/metodo per i metodi pubblici (index anche senza metodo)
  let files = 0;
  const walk = (dir, prefix) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files >= MAX_FILES || routes.length >= MAX_ROUTES) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, [...prefix, e.name]); continue; }
      if (!e.isFile() || !e.name.endsWith('.php')) continue;
      files++;
      const text = read(full);
      if (!text || !/\bclass\s+\w+\s+extends\b/.test(text)) continue;
      const ctl = e.name.slice(0, -4).toLowerCase();
      for (const m of stripComments(text).matchAll(/^[ \t]*(?:public\s+)?(?:static\s+)?function\s+([A-Za-z]\w*)\s*\(/gm)) {
        if (m[1].startsWith('_')) continue; // private e protected non entrano nella regex; _nome è nascosto da CodeIgniter
        const method = m[1];
        const line = lineAt(text, m.index);
        const handler = { name: `${ctl}::${method}`, file: rel(full), line };
        routes.push({ method: 'ALL', path: joinPath(...prefix, ctl, method === 'index' ? '' : method.toLowerCase()), file: rel(full), line, handler, source: 'codeigniter3-auto' });
      }
    }
  };
  walk(ctlDir, []);
  return { framework: 'codeigniter3', routes };
}

function discoverPhpRoutes(root) {
  return ci4(root) || ci3(root) || { framework: null, routes: [] };
}

module.exports = { discoverPhpRoutes };
