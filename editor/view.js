// Editor: nella sidebar il progetto e le sue cartelle (caricate una alla volta), nel pannello i
// file aperti in schede con numeri di riga ed evidenziazione della sintassi (highlight.js, servito
// dal backend). L'editor è una textarea trasparente sopra il testo colorato: niente build, il
// testo si scrive come in una textarea normale (annulla, incolla, selezione del browser).

// ---- linguaggi ----

const BY_EXT = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript',
  json: 'json', jsonc: 'json', map: 'json', webmanifest: 'json',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml', xsl: 'xml', plist: 'xml',
  css: 'css', scss: 'scss', sass: 'scss', less: 'less',
  php: 'php', phtml: 'php',
  md: 'markdown', markdown: 'markdown',
  yml: 'yaml', yaml: 'yaml',
  sql: 'sql',
  sh: 'bash', bash: 'bash', zsh: 'bash', ksh: 'bash',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp', swift: 'swift', m: 'objectivec',
  ini: 'ini', toml: 'ini', conf: 'ini', cfg: 'ini', properties: 'ini', editorconfig: 'ini',
  diff: 'diff', patch: 'diff', graphql: 'graphql', gql: 'graphql', lua: 'lua', pl: 'perl', r: 'r',
};
const BY_NAME = { makefile: 'makefile', gnumakefile: 'makefile', '.env': 'ini', '.npmrc': 'ini', '.gitconfig': 'ini', '.bashrc': 'bash', '.zshrc': 'bash', '.profile': 'bash' };

export function languageOf(file) {
  const name = String(file).split('/').pop().toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name.startsWith('.env')) return 'ini';
  const dot = name.lastIndexOf('.');
  return dot > 0 || (dot === 0 && BY_EXT[name.slice(1)]) ? BY_EXT[name.slice(dot + 1)] || null : null;
}

// Rientro da usare con Tab: tabulazione se il file rientra con le tabulazioni, altrimenti gli
// spazi del rientro più piccolo trovato (2 se il file non ne ha)
export function indentUnit(text) {
  let tabs = 0, spaces = 0, min = 0;
  for (const line of String(text).split('\n', 2000)) {
    const m = /^([ \t]+)\S/.exec(line);
    if (!m) continue;
    if (m[1][0] === '\t') tabs++;
    else { spaces++; const n = m[1].length; if (n >= 2 && (!min || n < min)) min = n; }
  }
  if (tabs > spaces) return '\t';
  return ' '.repeat(min && min <= 8 ? min : 2);
}

// Stato git di un file o di una cartella dall'elenco di git status: esatto, ereditato da una
// cartella non tracciata o ignorata per intero ("dir/"), o (cartelle) il più importante dei file dentro
const GIT_RANK = { conflict: 5, modified: 4, deleted: 4, renamed: 4, added: 3, untracked: 2 };
export function gitIndex(files) {
  const exact = new Map(), whole = [], dirs = new Map();
  for (const [p, st] of Object.entries(files || {})) {
    if (p.endsWith('/')) whole.push([p, st]);
    else exact.set(p, st);
    if (st === 'ignored') continue;
    // le cartelle che contengono il file prendono il suo stato (il più importante)
    const parts = p.replace(/\/$/, '').split('/');
    for (let i = 1; i < parts.length + (p.endsWith('/') ? 1 : 0); i++) {
      const d = parts.slice(0, i).join('/');
      if ((GIT_RANK[st] || 0) > (GIT_RANK[dirs.get(d)] || 0)) dirs.set(d, st);
    }
  }
  return (p, isDir) => {
    if (exact.has(p)) return exact.get(p);
    for (const [w, st] of whole) if (`${p}/`.startsWith(w)) return st;
    return isDir ? dirs.get(p) || null : null;
  };
}

// ---- cerca nel file ----

// Risultati di una ricerca nel testo: { matches: [[inizio, fine]], error }; al massimo FIND_MAX
export const FIND_MAX = 20000;
export function findMatches(text, query, { regex = false, matchCase = false, word = false } = {}) {
  if (!query) return { matches: [] };
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (word) source = `\\b(?:${source})\\b`;
  let re;
  try { re = new RegExp(source, `g${matchCase ? '' : 'i'}m`); } catch (e) { return { matches: [], error: e.message }; }
  const matches = [];
  let m;
  while ((m = re.exec(text)) && matches.length < FIND_MAX) {
    if (m[0] === '') { re.lastIndex++; continue; }
    matches.push([m.index, m.index + m[0].length]);
  }
  return { matches, re };
}
// Testo che sostituisce un risultato: con le espressioni regolari $1, $<nome>, $&
export function replacement(found, query, repl, opts) {
  if (!opts.regex) return repl;
  const { re } = findMatches(found, query, opts);
  return re ? found.replace(new RegExp(re.source, re.flags.replace('g', '')), repl) : repl;
}

// ---- apertura rapida: punteggio di un percorso per quello che si è scritto ----

// { score, hits } (posizioni dei caratteri trovati) o null; prima il nome del file, poi il
// percorso intero; bonus per i caratteri di fila e per quelli all'inizio di una parola
export function fuzzyScore(query, file) {
  const q = query.toLowerCase().replace(/\s+/g, '');
  if (!q) return { score: 0, hits: [] };
  const p = file.toLowerCase();
  const base = p.lastIndexOf('/') + 1;
  const run = from => {
    const hits = [];
    let qi = 0, score = 0, prev = -2;
    for (let i = from; i < p.length && qi < q.length; i++) {
      if (p[i] !== q[qi]) continue;
      score += 1;
      if (i === prev + 1) score += 5;
      if (i === 0 || '/._-'.includes(p[i - 1]) || (file[i] !== p[i] && file[i - 1] === p[i - 1])) score += 8;
      if (i >= base) score += 4;
      hits.push(i); prev = i; qi++;
    }
    return qi === q.length ? { score, hits } : null;
  };
  const r = run(base) || run(0);
  if (!r) return null;
  if (p.slice(base).startsWith(q)) r.score += 20;
  r.score -= p.length * 0.2;
  return r;
}

// ---- commenti di riga ----

const COMMENT = {
  javascript: '//', typescript: '//', php: '//', c: '//', cpp: '//', csharp: '//', java: '//', kotlin: '//', go: '//', rust: '//', swift: '//', scss: '//', less: '//', objectivec: '//',
  python: '#', ruby: '#', bash: '#', shell: '#', yaml: '#', perl: '#', r: '#', makefile: '#', ini: '#', graphql: '#',
  sql: '--', lua: '--',
  css: ['/*', '*/'], xml: ['<!--', '-->'], markdown: ['<!--', '-->'],
};
export const commentOf = lang => COMMENT[lang] || null;

// Commenta o decommenta le righe toccate dalla selezione: { from, to, text } da mettere al posto
// di value.slice(from, to), o null se il linguaggio non ha commenti
export function toggleComment(value, start, end, lang) {
  const c = commentOf(lang);
  if (!c) return null;
  const from = value.lastIndexOf('\n', start - 1) + 1;
  let stop = end > start && value[end - 1] === '\n' ? end - 1 : end;
  let to = value.indexOf('\n', stop);
  if (to < 0) to = value.length;
  const lines = value.slice(from, to).split('\n');
  const [open, close] = Array.isArray(c) ? c : [c, ''];
  const esc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(\\s*)${esc(open)} ?(.*?)${close ? ` ?${esc(close)}` : ''}$`);
  const used = lines.filter(l => l.trim());
  const commented = used.length > 0 && used.every(l => re.test(l));
  const indent = Math.min(...used.map(l => /^\s*/.exec(l)[0].length), Infinity);
  const text = lines.map(l => {
    if (!l.trim()) return l;
    if (commented) return l.replace(re, (_, sp, body) => sp + body);
    const at = indent === Infinity ? 0 : indent;
    return `${l.slice(0, at)}${open} ${l.slice(at)}${close ? ` ${close}` : ''}`;
  }).join('\n');
  return { from, to, text };
}

// ---- parentesi e virgolette chiuse da sole ----

export const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
const CLOSERS = new Set([')', ']', '}']);
// Cosa fare con il carattere `ch` scritto tra `before` e `after` (senza selezione):
// 'pair' (aggiunge la chiusura), 'skip' (salta quella che c'è già) o null (normale)
export function pairAction(ch, before, after) {
  const next = after[0] || '';
  if ((CLOSERS.has(ch) || ch in PAIRS && PAIRS[ch] === ch) && next === ch) return 'skip';
  if (!(ch in PAIRS)) return null;
  const freeAfter = !next || /[\s)\]};,:]/.test(next);
  if (PAIRS[ch] !== ch) return freeAfter ? 'pair' : null;
  // virgolette: non dopo una lettera o un numero (l'apostrofo di "l'uso", isn't)
  const prev = before[before.length - 1] || '';
  return freeAfter && !/[\w\\]/.test(prev) ? 'pair' : null;
}

// ---- operazioni sulle righe ----

// righe toccate dalla selezione: [from, to) senza l'a capo finale; una selezione che finisce
// all'inizio di una riga non la prende
function lineSpan(value, start, end) {
  const e = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const from = value.lastIndexOf('\n', start - 1) + 1;
  let to = value.indexOf('\n', e);
  if (to < 0) to = value.length;
  return { from, to: Math.max(to, from) };
}
// Alt+↑/↓: le righe scambiate con quella sopra o sotto. → { from, to, text, sel: [a, b] } da applicare
export function moveLines(value, start, end, dir) {
  const { from, to } = lineSpan(value, start, end);
  const block = value.slice(from, to);
  if (dir < 0) {
    if (from === 0) return null;
    const p = value.lastIndexOf('\n', from - 2) + 1;
    const prev = value.slice(p, from - 1);
    return { from: p, to, text: `${block}\n${prev}`, sel: [start - prev.length - 1, end - prev.length - 1] };
  }
  if (to >= value.length) return null;
  let q = value.indexOf('\n', to + 1);
  if (q < 0) q = value.length;
  const next = value.slice(to + 1, q);
  return { from, to: q, text: `${next}\n${block}`, sel: [start + next.length + 1, end + next.length + 1] };
}
// Maiusc+Alt+↑/↓: le righe copiate sopra o sotto, la selezione sulla copia
export function duplicateLines(value, start, end, dir) {
  const { from, to } = lineSpan(value, start, end);
  const block = value.slice(from, to);
  const shift = dir > 0 ? block.length + 1 : 0;
  return { from, to, text: `${block}\n${block}`, sel: [start + shift, end + shift] };
}
// Ctrl/⌘+Maiusc+K: le righe tolte, il cursore all'inizio della riga che segue
export function deleteLines(value, start, end) {
  const { from, to } = lineSpan(value, start, end);
  if (to < value.length) return { from, to: to + 1, text: '', sel: [from, from] };
  const a = Math.max(0, from - 1);
  const at = value.lastIndexOf('\n', a - 1) + 1;
  return { from: a, to, text: '', sel: [Math.min(at, a), Math.min(at, a)] };
}
// Ctrl/⌘+D: senza selezione la parola sotto il cursore, poi la volta successiva dello stesso testo
export function nextOccurrence(value, start, end) {
  if (start === end) {
    const W = /[\w$]/;
    let a = start, b = start;
    while (a > 0 && W.test(value[a - 1])) a--;
    while (b < value.length && W.test(value[b])) b++;
    return a === b ? null : [a, b];
  }
  const needle = value.slice(start, end);
  let i = value.indexOf(needle, end);
  if (i < 0) i = value.indexOf(needle);
  return i < 0 || i === start ? null : [i, i + needle.length];
}

// ---- parentesi corrispondente ----

const OPEN_OF = { ')': '(', ']': '[', '}': '{' };
const CLOSE_OF = { '(': ')', '[': ']', '{': '}' };
const BRACKET_SCAN = 100000; // caratteri guardati al massimo
// Parentesi accanto al cursore (dopo, poi prima) e la sua compagna: [a, b] o null
export function matchBracket(value, pos) {
  for (const at of [pos, pos - 1]) {
    const ch = value[at];
    if (at < 0 || !ch) continue;
    if (CLOSE_OF[ch]) {
      const close = CLOSE_OF[ch];
      let depth = 0;
      for (let i = at, n = Math.min(value.length, at + BRACKET_SCAN); i < n; i++) {
        if (value[i] === ch) depth++;
        else if (value[i] === close && --depth === 0) return [at, i];
      }
      return null;
    }
    if (OPEN_OF[ch]) {
      const open = OPEN_OF[ch];
      let depth = 0;
      for (let i = at, n = Math.max(-1, at - BRACKET_SCAN); i > n; i--) {
        if (value[i] === ch) depth++;
        else if (value[i] === open && --depth === 0) return [i, at];
      }
      return null;
    }
  }
  return null;
}

// ---- righe cambiate rispetto all'ultimo commit ----

const DIFF_CELLS = 4e6; // oltre (parte centrale molto cambiata): un solo blocco
// Blocchi di righe diverse tra `a` (HEAD) e `b` (editor), con indici da 0:
// [{ type: add|mod|gone, start, count, oldStart, oldCount }] — start/count nelle righe di b
export function lineDiff(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const n = a.length - pre - suf, m = b.length - pre - suf;
  const hunks = [];
  const push = (oldStart, oldCount, start, count) => {
    if (!oldCount && !count) return;
    hunks.push({ type: !oldCount ? 'add' : !count ? 'gone' : 'mod', start, count, oldStart, oldCount });
  };
  if (!n || !m || (n + 1) * (m + 1) > DIFF_CELLS) { push(pre, n, pre, m); return hunks; }
  // sottosequenza comune più lunga sulla parte centrale
  const w = m + 1;
  const L = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * w + j] = a[pre + i] === b[pre + j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    }
  }
  let i = 0, j = 0, oi = 0, oj = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[pre + i] === b[pre + j]) {
      push(pre + oi, i - oi, pre + oj, j - oj);
      i++; j++; oi = i; oj = j;
    } else if (j < m && (i >= n || L[i * w + j + 1] >= L[(i + 1) * w + j])) j++;
    else i++;
  }
  push(pre + oi, i - oi, pre + oj, j - oj);
  return hunks;
}

const HIGHLIGHT_MAX = 300 * 1024; // oltre: testo senza colori, per restare veloci

export default {
  mount(ctx) {
    const { esc, toast, fmt, icon } = ctx.ui;
    const t = ctx.t;
    const $ = (root, role) => root.querySelector(`[data-role="${role}"]`);
    const STORE = 'kelbo.editor.project';

    let hljs = null;
    const hljsReady = import('/api/ext/editor/vendor/highlight.js').then(m => { hljs = m.default; rerenderHighlight(); }).catch(e => console.error('[editor] highlight.js', e));

    let projects = [];
    let projectId = null;
    const dirs = new Map();       // percorso cartella → { entries, truncated } | 'loading' | { error }
    const expanded = new Set();   // cartelle aperte
    let tabs = [];                // { path, kind: text|binary|tooLarge|loading|error, content, saved, mtime, writable, lang, scroll, sel, size, error }
    let current = -1;
    let editor = null;            // { ta, hl, gutter, code, tab }
    let gitInfo = null;           // { repo, branch, files } del progetto
    let gitOf = () => null;       // percorso → stato git
    let gitSeq = 0;
    let locked = false;           // master password bloccata: niente albero, schede né testo a vista

    // Chiamata al backend sotto master password: bloccata → (se l'ha chiesta l'utente) password e
    // nuovo tentativo, altrimenti tutto nascosto finché non si sblocca
    async function guarded(fn, prompt) {
      try {
        const r = await fn();
        if (locked) setLocked(false);
        return r;
      } catch (e) {
        if (!ctx.vault.isVaultError(e)) throw e;
        if (prompt && await ctx.vault.ensure()) { setLocked(false); return fn(); }
        setLocked(true);
        throw Object.assign(new Error(t('vault.locked')), { vault: true });
      }
    }
    function setLocked(value) {
      if (locked === value) return;
      if (value) keepEditorState();
      locked = value;
      ctx.root.querySelector('.ed').classList.toggle('ed-is-locked', value);
      renderBranch(); renderTree(); renderTabs(); renderEditor(); renderFind();
      if (!value) {
        loadGit();
        reloadTree();
        for (const tb of tabs) if (tb.retry) loadInto(tb);
      }
    }
    async function unlock() {
      if (await ctx.vault.ensure()) setLocked(false);
    }
    const lockedHtml = () => `<div class="ed-locked">${icon('lock')}<p>${esc(t('vault.locked'))}</p><button class="btn btn-primary btn-sm" data-unlock>${icon('key-round')} ${esc(t('vault.unlock'))}</button></div>`;

    const dirty = tb => tb.kind === 'text' && tb.content !== tb.saved;
    const baseName = p => p.split('/').pop();
    const api = {
      tree: (dir, prompt = true) => guarded(() => ctx.api.get(`/projects/${encodeURIComponent(projectId)}/tree?path=${encodeURIComponent(dir)}`), prompt),
      read: (file, prompt = true) => guarded(() => ctx.api.get(`/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(file)}`), prompt),
      head: file => guarded(() => ctx.api.get(`/projects/${encodeURIComponent(projectId)}/head?path=${encodeURIComponent(file)}`), false),
      write: body => guarded(() => ctx.api.put(`/projects/${encodeURIComponent(projectId)}/file`, body), true),
      git: () => guarded(() => ctx.api.get(`/projects/${encodeURIComponent(projectId)}/git`), false),
      create: body => guarded(() => ctx.api.post(`/projects/${encodeURIComponent(projectId)}/entries`, body), true),
      rename: body => guarded(() => ctx.api.post(`/projects/${encodeURIComponent(projectId)}/rename`, body), true),
      remove: file => guarded(() => ctx.api.del(`/projects/${encodeURIComponent(projectId)}/entries?path=${encodeURIComponent(file)}`), true),
      files: () => guarded(() => ctx.api.get(`/projects/${encodeURIComponent(projectId)}/files`), true),
      search: body => guarded(() => ctx.api.post(`/projects/${encodeURIComponent(projectId)}/search`, body), true),
      format: body => guarded(() => ctx.api.post(`/projects/${encodeURIComponent(projectId)}/format`, body), true),
      locate: body => guarded(() => ctx.api.post('/locate', body), true),
    };
    // elenco dei file del progetto per l'apertura rapida (tenuto 30 s, rifatto dopo ogni modifica all'albero)
    let fileList = null;
    async function projectFiles() {
      if (fileList && fileList.project === projectId && Date.now() - fileList.at < 30000) return fileList;
      const r = await api.files();
      fileList = { project: projectId, at: Date.now(), ...r };
      return fileList;
    }

    // ---- progetti e albero ----

    async function loadProjects() {
      try { projects = (await ctx.projects.load()).projects; } catch { projects = []; }
      const saved = (() => { try { return localStorage.getItem(STORE); } catch { return null; } })();
      if (!projects.some(p => p.id === projectId)) projectId = projects.some(p => p.id === saved) ? saved : projects[0]?.id || null;
      renderProjects();
      if (projectId && !dirs.has('')) { loadGit(); await loadDir('', false); restoreTabs(); }
      else renderTree();
    }
    function renderProjects() {
      const sel = $(ctx.sidebar, 'project');
      sel.innerHTML = projects.length
        ? projects.map(p => `<option value="${esc(p.id)}" ${p.id === projectId ? 'selected' : ''}>${esc(p.label)}</option>`).join('')
        : `<option value="">${esc(t('sidebar.noProjects'))}</option>`;
      sel.disabled = !projects.length;
    }
    async function selectProject(id) {
      if (id === projectId) return;
      const unsaved = tabs.filter(dirty);
      if (unsaved.length) {
        const writable = unsaved.every(tb => tb.writable);
        const choice = await askChoice(t('dialog.unsavedTitle'), [t('editor.confirmLeave', { count: unsaved.length }), unsaved.map(tb => tb.path).join(', ')], [
          { id: 'discard', label: t('dialog.discardSwitch'), cls: 'btn-danger' },
          ...(writable ? [{ id: 'save', label: t('dialog.saveSwitch'), cls: 'btn-primary', icon: 'save' }] : []),
        ]);
        if (choice === 'save') { for (const tb of unsaved) if (!(await save(tb))) { renderProjects(); return; } }
        else if (choice !== 'discard') { renderProjects(); return; }
      }
      projectId = id;
      try { localStorage.setItem(STORE, id); } catch { /* solo per questa pagina */ }
      dirs.clear(); expanded.clear(); targetDir = ''; fileList = null; searchState.results = null; renderResults();
      tabs = []; current = -1;
      gitInfo = null; gitOf = () => null;
      renderTabs(); renderEditor();
      loadGit();
      await loadDir('');
      restoreTabs();
    }

    // Schede aperte di ogni progetto, riaperte al ricaricamento della pagina (nel browser solo
    // percorsi e posizioni: il testo si rilegge dal disco)
    const TABS_STORE = 'kelbo.editor.tabs';
    const readTabsStore = () => { try { const v = JSON.parse(localStorage.getItem(TABS_STORE)); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
    function persistTabs() {
      if (!projectId || locked) return;
      keepEditorState();
      const all = readTabsStore();
      const list = tabs.filter(tb => tb.kind !== 'error').slice(0, 30).map(tb => ({ p: tb.path, s: tb.sel, r: tb.scroll }));
      if (list.length) all[projectId] = { tabs: list, current: tabs[current]?.path ?? null };
      else delete all[projectId];
      try { localStorage.setItem(TABS_STORE, JSON.stringify(all)); } catch { /* niente ripristino */ }
    }
    async function restoreTabs() {
      const saved = readTabsStore()[projectId];
      if (tabs.length || !Array.isArray(saved?.tabs) || !saved.tabs.length) return;
      const id = projectId;
      const pair = v => (Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) ? v : [0, 0]);
      tabs = saved.tabs.filter(x => typeof x?.p === 'string' && x.p).map(x => ({ path: x.p, kind: 'loading', lang: languageOf(x.p), scroll: pair(x.r), sel: pair(x.s), restored: true }));
      current = tabs.length ? Math.max(0, tabs.findIndex(tb => tb.path === saved.current)) : -1;
      renderTabs(); renderEditor();
      await Promise.all(tabs.map(tb => loadInto(tb)));
      if (id !== projectId || !tabs.some(tb => tb.gone)) return;
      // spariti dal disco nel frattempo: via, senza messaggi
      const cur = tabs[current];
      tabs = tabs.filter(tb => !tb.gone);
      current = tabs.length ? Math.max(0, tabs.indexOf(cur)) : -1;
      renderTabs(); renderEditor(); renderTree();
    }

    // stato git del progetto: colori dell'albero, stato del file e diff (git assente: niente)
    async function loadGit() {
      if (!projectId) return;
      const seq = ++gitSeq, id = projectId;
      let info;
      try { info = await api.git(); } catch (e) { if (e.vault) return; info = { repo: false }; }
      if (seq !== gitSeq || id !== projectId) return;
      const same = JSON.stringify(info) === JSON.stringify(gitInfo);
      const headMoved = !gitInfo || gitInfo.head !== info.head || gitInfo.repo !== info.repo;
      gitInfo = info;
      if (headMoved) { for (const tb of tabs) delete tb.head; if (editor) ensureHead(editor.tab); }
      else if (!same) scheduleChanges();
      gitOf = info.repo ? gitIndex(info.files) : () => null;
      if (same) return;
      renderBranch(); renderTree(); renderStatus();
    }
    function renderBranch() {
      const el = $(ctx.sidebar, 'branch');
      el.hidden = locked || !gitInfo?.repo;
      el.innerHTML = gitInfo?.repo ? `${icon('git-branch')} <span>${esc(gitInfo.branch || 'HEAD')}</span>` : '';
    }

    async function loadDir(dir, prompt = true) {
      dirs.set(dir, 'loading');
      renderTree();
      try { dirs.set(dir, await api.tree(dir, prompt)); }
      catch (e) { if (e.vault) dirs.delete(dir); else dirs.set(dir, { error: e.message }); }
      renderTree();
    }

    function renderTree() {
      const el = $(ctx.sidebar, 'tree');
      if (locked) { el.innerHTML = lockedHtml(); return; }
      if (!projectId) { el.innerHTML = `<div class="ed-tree-msg">${esc(t(projects.length ? 'sidebar.choose' : 'sidebar.noProjects'))}</div>`; return; }
      const open = tabs[current]?.path;
      const level = (dir, depth) => {
        const d = dirs.get(dir);
        const pad = `style="--depth:${depth}"`;
        if (!d || d === 'loading') return `<div class="ed-tree-msg" ${pad}>${esc(t('sidebar.loading'))}</div>`;
        if (d.error) return `<div class="ed-tree-msg ed-tree-err" ${pad}>${esc(d.error)}</div>`;
        if (!d.entries.length) return `<div class="ed-tree-msg" ${pad}>${esc(t('sidebar.empty'))}</div>`;
        return d.entries.map(e => {
          const p = dir ? `${dir}/${e.name}` : e.name;
          if (e.type === 'dir') {
            const isOpen = expanded.has(p);
            const gs = gitOf(p, true);
            return `<button class="ed-node ed-dir ${gs ? `ed-git-${gs}` : ''}" data-dir="${esc(p)}" ${pad} title="${esc(p)}">${icon(isOpen ? 'chevron-down' : 'chevron-right', { cls: 'ed-chev' })}${icon(isOpen ? 'folder-open' : 'folder')}<span>${esc(e.name)}</span></button>${isOpen ? level(p, depth + 1) : ''}`;
          }
          const tab = tabs.find(x => x.path === p);
          const gs = gitOf(p, false);
          return `<button class="ed-node ed-file ${p === open ? 'active' : ''} ${gs ? `ed-git-${gs}` : ''}" data-file="${esc(p)}" ${pad} title="${esc(gs ? `${p} · ${t(`git.${gs}`)}` : p)}"><span class="ed-chev-space"></span>${icon('file')}<span>${esc(e.name)}</span>${tab && dirty(tab) ? '<span class="ed-dot"></span>' : ''}</button>`;
        }).join('') + (d.truncated ? `<div class="ed-tree-msg" ${pad}>${esc(t('sidebar.truncated', { count: fmt.number(d.entries.length) }))}</div>` : '');
      };
      ctx.ui.patch(el, level('', 0));
    }

    ctx.sidebar.addEventListener('click', e => {
      if (e.target.closest('[data-action="quick-open"]')) { quickOpen(); return; }
      if (e.target.closest('[data-action="search"]')) { toggleSearch(); return; }
      if (e.target.closest('[data-action="new-file"]')) { newEntry('file', targetDir); return; }
      if (e.target.closest('[data-action="new-dir"]')) { newEntry('dir', targetDir); return; }
      const d = e.target.closest('[data-dir]');
      if (d) {
        const p = d.dataset.dir;
        targetDir = p;
        if (expanded.has(p)) { expanded.delete(p); renderTree(); }
        else { expanded.add(p); if (!dirs.has(p) || dirs.get(p).error) loadDir(p); else renderTree(); }
        return;
      }
      const f = e.target.closest('[data-file]');
      if (f) { targetDir = parentOf(f.dataset.file); openFile(f.dataset.file); }
      if (e.target.closest('[data-action="reload-tree"]')) reloadTree();
    });
    // tasto destro: nuovo file o cartella, rinomina, elimina
    $(ctx.sidebar, 'tree').addEventListener('contextmenu', e => {
      if (locked || !projectId) return;
      e.preventDefault();
      const node = e.target.closest('[data-dir], [data-file]');
      const isDir = !!node?.dataset.dir;
      const p = node ? node.dataset.dir || node.dataset.file : '';
      const into = node ? (isDir ? p : parentOf(p)) : '';
      const items = [
        { label: t('sidebar.newFile'), icon: 'file-plus', action: () => newEntry('file', into) },
        { label: t('sidebar.newDir'), icon: 'folder-plus', action: () => newEntry('dir', into) },
      ];
      if (node) items.push('separator',
        { label: t('sidebar.rename'), icon: 'pencil', action: () => renameEntry(p) },
        { label: t('sidebar.delete'), icon: 'trash-2', danger: true, action: () => deleteEntry(p, isDir) });
      ctx.ui.contextMenu(e.clientX, e.clientY, items);
    });
    $(ctx.sidebar, 'project').addEventListener('change', e => selectProject(e.target.value));

    async function reloadTree() {
      if (!projectId) return;
      loadGit();
      const open = ['', ...expanded];
      dirs.clear();
      await Promise.all(open.map(async dir => {
        try { dirs.set(dir, await api.tree(dir, false)); } catch (err) { if (err.vault) return; if (dir) expanded.delete(dir); else dirs.set('', { error: err.message }); }
      }));
      renderTree();
    }

    // ---- file e cartelle: nuovi, rinomina, eliminazione ----

    let targetDir = '';           // cartella dei pulsanti "nuovo": quella scelta per ultima nell'albero
    const parentOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
    const under = (p, base) => p === base || p.startsWith(`${base}/`);

    // nome chiesto in una finestra di Kelbo; null se annullata
    function askName(title, value, okLabel, { placeholder = '', selectAll = false } = {}) {
      return new Promise(done => {
        let result = null;
        const onSubmit = e => {
          if (e.target.id !== 'ed-name-form') return;
          e.preventDefault();
          const v = e.target.querySelector('input').value.trim();
          if (!v) return;
          result = v;
          ctx.ui.closeModal();
        };
        const onModal = e => {
          if (e.detail?.open || e.detail?.ext !== 'editor') return;
          document.removeEventListener('submit', onSubmit, true);
          document.removeEventListener('ui:modal', onModal);
          done(result);
        };
        document.addEventListener('submit', onSubmit, true);
        document.addEventListener('ui:modal', onModal);
        ctx.ui.openModal(title,
          `<form id="ed-name-form" class="ed-name-form"><input class="form-input" name="name" value="${esc(value)}" placeholder="${esc(placeholder)}" spellcheck="false" autocomplete="off" maxlength="1024" aria-label="${esc(title)}"></form>`,
          `<button class="btn btn-ghost" onclick="UI.closeModal()">${esc(ctx.ui.t('core.action.cancel'))}</button>
           <button class="btn btn-primary" type="submit" form="ed-name-form">${esc(okLabel)}</button>`);
        setTimeout(() => {
          const input = document.querySelector('#ed-name-form input');
          if (!input) return;
          input.focus();
          // nome selezionato senza l'estensione, come nei file manager
          const dot = value.lastIndexOf('.');
          input.setSelectionRange(0, !selectAll && dot > 0 && !value.includes('/', dot) ? dot : value.length);
        }, 0);
      });
    }

    // Scelta in una finestra di Kelbo: id del pulsante premuto, null se annullata (✕, Esc, Annulla)
    function askChoice(title, paragraphs, buttons, { html = null, cancel = 'core.action.cancel' } = {}) {
      return new Promise(done => {
        let result = null;
        const onClick = e => {
          const b = e.target.closest('[data-ed-choice]');
          if (!b) return;
          result = b.dataset.edChoice;
          ctx.ui.closeModal();
        };
        const onModal = e => {
          if (e.detail?.open || e.detail?.ext !== 'editor') return;
          document.removeEventListener('click', onClick, true);
          document.removeEventListener('ui:modal', onModal);
          done(result);
        };
        document.addEventListener('click', onClick, true);
        document.addEventListener('ui:modal', onModal);
        ctx.ui.openModal(title,
          html ?? [].concat(paragraphs).filter(Boolean).map(p => `<p class="ed-dialog-text">${esc(p)}</p>`).join(''),
          `<button class="btn btn-ghost" onclick="UI.closeModal()">${esc(ctx.ui.t(cancel))}</button>
           ${buttons.map(b => `<button class="btn ${b.cls || 'btn-ghost'}" data-ed-choice="${esc(b.id)}">${b.icon ? `${icon(b.icon)} ` : ''}${esc(b.label)}</button>`).join('')}`);
        // Invio sceglie il pulsante principale (l'ultimo)
        setTimeout(() => { const all = document.querySelectorAll('[data-ed-choice]'); all[all.length - 1]?.focus(); }, 0);
      });
    }

    async function reloadDirs(...list) {
      fileList = null;
      for (const dir of new Set(list)) {
        if (dir && !expanded.has(dir)) continue;
        try { dirs.set(dir, await api.tree(dir, false)); } catch { dirs.delete(dir); expanded.delete(dir); }
      }
      renderTree();
      loadGit();
    }

    async function newEntry(type, dir) {
      const name = await askName(t(type === 'dir' ? 'sidebar.newDirTitle' : 'sidebar.newFileTitle', { dir: dir || '/' }), '', t('sidebar.create'));
      if (!name) return;
      const p = dir ? `${dir}/${name}` : name;
      try { await api.create({ path: p, type }); } catch (e) { if (!e.vault) toast(e.message, 'error'); return; }
      // cartelle fino alla nuova voce aperte (anche quelle create con un nome come "a/b/c.ts")
      for (let d = parentOf(p); d; d = parentOf(d)) expanded.add(d);
      await reloadDirs('', ...expanded);
      if (type === 'file') { targetDir = parentOf(p); openFile(p); } else targetDir = p;
    }

    async function renameEntry(from) {
      const to = await askName(t('sidebar.renameTitle', { name: baseName(from) }), from, t('sidebar.rename'));
      if (!to || to === from) return;
      try { await api.rename({ from, to }); } catch (e) { if (!e.vault) toast(e.message, 'error'); return; }
      // schede, cartelle aperte e cartella scelta seguono il nuovo percorso
      const move = p => (under(p, from) ? to + p.slice(from.length) : p);
      for (const tb of tabs) { tb.path = move(tb.path); tb.lang = languageOf(tb.path); }
      for (const d of [...expanded]) if (under(d, from)) { expanded.delete(d); expanded.add(move(d)); }
      for (const d of [...dirs.keys()]) if (d && under(d, from)) dirs.delete(d);
      targetDir = move(targetDir);
      for (let d = parentOf(to); d; d = parentOf(d)) expanded.add(d);
      renderTabs(); renderEditor();
      await reloadDirs('', ...expanded);
    }

    async function deleteEntry(p, isDir) {
      const open = tabs.filter(tb => under(tb.path, p));
      const choice = await askChoice(t(isDir ? 'sidebar.deleteDirTitle' : 'sidebar.deleteTitle'), [
        t(isDir ? 'sidebar.confirmDeleteDir' : 'sidebar.confirmDelete', { name: p }),
        open.some(dirty) ? t('sidebar.deleteUnsaved') : '',
      ], [{ id: 'delete', label: t('sidebar.delete'), cls: 'btn-danger', icon: 'trash-2' }]);
      if (choice !== 'delete') return;
      try { await api.remove(p); } catch (e) { if (!e.vault) toast(e.message, 'error'); return; }
      keepEditorState();
      const active = tabs[current];
      tabs = tabs.filter(tb => !under(tb.path, p));
      current = active && tabs.includes(active) ? tabs.indexOf(active) : tabs.length ? Math.min(Math.max(current, 0), tabs.length - 1) : -1;
      for (const d of [...expanded]) if (under(d, p)) expanded.delete(d);
      for (const d of [...dirs.keys()]) if (d && under(d, p)) dirs.delete(d);
      if (under(targetDir, p)) targetDir = parentOf(p);
      renderTabs(); renderEditor();
      toast(t('sidebar.deleted', { name: baseName(p) }), 'success');
      await reloadDirs(parentOf(p));
    }

    // ---- schede ----

    // pos: { line, column, length } da selezionare (ricerca, uscite, vai alla riga)
    async function openFile(file, pos = null) {
      const i = tabs.findIndex(x => x.path === file);
      if (i >= 0) {
        if (pos) tabs[i].pendingPos = pos;
        if (i === current && editor) { applyPending(); return; }
        activate(i);
        return;
      }
      const tab = { path: file, kind: 'loading', lang: languageOf(file), scroll: [0, 0], sel: [0, 0], pendingPos: pos };
      tabs.push(tab);
      activate(tabs.length - 1);
      await loadInto(tab);
    }
    async function loadInto(tab) {
      try {
        const r = await api.read(tab.path, !tab.restored);
        Object.assign(tab, { size: r.size, mtime: r.mtime, writable: r.writable !== false, formatter: !!r.formatter });
        if (r.binary) tab.kind = 'binary';
        else if (r.tooLarge) { tab.kind = 'tooLarge'; tab.limit = r.limit; }
        else Object.assign(tab, { kind: 'text', content: r.content, saved: r.content, indent: indentUnit(r.content) });
        tab.retry = false;
      } catch (e) {
        if (e.vault) tab.retry = true; // aperto di nuovo quando si sblocca
        else Object.assign(tab, { kind: 'error', error: e.message, gone: !!tab.restored && e.status === 404 });
      }
      if (!tab.retry) tab.restored = false;
      delete tab.head;
      if (tabs[current] === tab) renderEditor();
      renderTabs();
    }
    function activate(i) {
      keepEditorState();
      current = i;
      find.dirty = true;
      renderTabs(); renderEditor(); renderTree();
    }
    async function closeTab(i) {
      const tab = tabs[i];
      if (dirty(tab)) {
        const choice = await askChoice(t('dialog.unsavedTitle'), t('editor.confirmClose', { file: tab.path }), [
          { id: 'discard', label: t('dialog.discardClose'), cls: 'btn-danger' },
          ...(tab.writable ? [{ id: 'save', label: t('dialog.saveClose'), cls: 'btn-primary', icon: 'save' }] : []),
        ]);
        if (choice === 'save') { if (!(await save(tab))) return; }
        else if (choice !== 'discard') return;
      }
      i = tabs.indexOf(tab); // nel frattempo le schede possono essere cambiate
      if (i < 0) return;
      keepEditorState();
      tabs.splice(i, 1);
      if (current >= tabs.length || i < current) current = Math.max(0, current - (i <= current ? 1 : 0));
      if (!tabs.length) current = -1;
      renderTabs(); renderEditor(); renderTree();
    }
    function renderTabs() {
      if (locked) { $(ctx.root, 'tabs').innerHTML = ''; return; }
      $(ctx.root, 'tabs').innerHTML = tabs.map((tb, i) => `<div class="ed-tab ${i === current ? 'active' : ''}" data-tab="${i}" title="${esc(tb.path)}">
          <span class="ed-tab-name">${esc(baseName(tb.path))}</span>
          ${dirty(tb) ? `<span class="ed-dot" title="${esc(t('editor.modified'))}"></span>` : ''}
          <button class="ed-tab-close" data-close="${i}" title="${esc(t('editor.close'))}" aria-label="${esc(t('editor.close'))}">${icon('x')}</button>
        </div>`).join('');
      persistTabs();
    }
    $(ctx.root, 'tabs').addEventListener('click', e => {
      const c = e.target.closest('[data-close]');
      if (c) { closeTab(Number(c.dataset.close)); return; }
      const tb = e.target.closest('[data-tab]');
      if (tb) activate(Number(tb.dataset.tab));
    });
    // clic centrale chiude, come nei browser
    $(ctx.root, 'tabs').addEventListener('auxclick', e => {
      const tb = e.target.closest('[data-tab]');
      if (tb && e.button === 1) closeTab(Number(tb.dataset.tab));
    });

    // ---- editor ----

    function keepEditorState() {
      if (!editor) return;
      editor.tab.scroll = [editor.ta.scrollTop, editor.ta.scrollLeft];
      editor.tab.sel = [editor.ta.selectionStart, editor.ta.selectionEnd];
    }

    function highlighted(tab) {
      if (!hljs || !tab.lang || tab.content.length > HIGHLIGHT_MAX || !hljs.getLanguage(tab.lang)) return esc(tab.content);
      try { return hljs.highlight(tab.content, { language: tab.lang, ignoreIllegals: true }).value; } catch { return esc(tab.content); }
    }

    function renderEditor() {
      const body = $(ctx.root, 'body');
      editor = null;
      const tab = tabs[current];
      if (locked) { body.innerHTML = lockedHtml(); renderStatus(); return; }
      const msg = text => { body.innerHTML = `<div class="ed-msg">${esc(text)}</div>`; renderStatus(); };
      if (!tab) return msg(t('editor.empty'));
      const name = baseName(tab.path);
      if (tab.kind === 'loading') return msg(t('editor.loading', { file: name }));
      if (tab.kind === 'error') return msg(tab.error);
      if (tab.kind === 'binary') return msg(t('editor.binary', { file: name }));
      if (tab.kind === 'tooLarge') return msg(t('editor.tooLarge', { file: name, size: fmt.bytes(tab.size), limit: fmt.bytes(tab.limit) }));
      body.innerHTML = `<div class="ed-code">
          <pre class="ed-gutter" aria-hidden="true"></pre>
          <pre class="ed-chg" data-role="changes"></pre>
          <div class="ed-area">
            <pre class="ed-marks" aria-hidden="true"></pre>
            <div class="ed-brackets" aria-hidden="true"></div>
            <pre class="ed-hl hljs" aria-hidden="true"><code></code></pre>
            <textarea class="ed-input" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="${esc(tab.path)}" ${tab.writable ? '' : 'readonly'}></textarea>
          </div>
        </div>`;
      const ta = body.querySelector('.ed-input');
      editor = { ta, hl: body.querySelector('.ed-hl'), code: body.querySelector('.ed-hl code'), gutter: body.querySelector('.ed-gutter'), marks: body.querySelector('.ed-marks'), br: body.querySelector('.ed-brackets'), chg: body.querySelector('.ed-chg'), hunks: [], tab, lines: 0 };
      ta.value = tab.content;
      paint();
      ta.setSelectionRange(tab.sel[0], tab.sel[1]);
      ta.scrollTop = tab.scroll[0]; ta.scrollLeft = tab.scroll[1];
      syncScroll();
      if (!find.open || !findEl().contains(document.activeElement)) ta.focus({ preventScroll: true });
      applyPending();
      renderStatus();
      ensureHead(tab);
      computeChanges();
    }
    // posizione chiesta da openFile, appena il testo è a vista
    function applyPending() {
      const tab = editor?.tab;
      if (!tab?.pendingPos) return;
      const { line, column = 1, length = 0 } = tab.pendingPos;
      delete tab.pendingPos;
      goTo(line, column, length);
    }
    // riga e colonna (da 1) → selezione e scorrimento perché si veda
    function goTo(line, column = 1, length = 0) {
      if (!editor) return;
      const { ta } = editor;
      const lines = ta.value.split('\n');
      const l = Math.min(Math.max(1, line | 0), lines.length);
      let offset = 0;
      for (let i = 0; i < l - 1; i++) offset += lines[i].length + 1;
      const col = Math.min(Math.max(1, column | 0), lines[l - 1].length + 1);
      const at = offset + col - 1;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(at, Math.min(at + length, ta.value.length));
      reveal(at);
      renderStatus();
    }
    // scorre la textarea fino al carattere `at` (riga a un terzo dall'alto, se non si vede)
    function reveal(at) {
      const { ta } = editor;
      const st = getComputedStyle(ta);
      const lh = parseFloat(st.lineHeight) || 19;
      const before = ta.value.slice(0, at);
      const line = before.split('\n').length - 1;
      const col = before.length - before.lastIndexOf('\n') - 1;
      const top = line * lh;
      if (top < ta.scrollTop || top > ta.scrollTop + ta.clientHeight - lh * 2) ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
      const x = col * charWidth(st);
      if (x < ta.scrollLeft || x > ta.scrollLeft + ta.clientWidth - 60) ta.scrollLeft = Math.max(0, x - ta.clientWidth / 2);
      syncScroll();
    }

    function charWidth(st) {
      if (!charWidth.cw) { const c = document.createElement('canvas').getContext('2d'); c.font = `${st.fontSize} ${st.fontFamily}`; charWidth.cw = c.measureText('M').width || 7.5; }
      return charWidth.cw;
    }

    // ---- parentesi corrispondente: due riquadri sopra il testo ----

    function paintBrackets() {
      if (!editor) return;
      const { ta, br } = editor;
      const m = ta.selectionStart === ta.selectionEnd ? matchBracket(ta.value, ta.selectionStart) : null;
      if (!m) { if (br.firstChild) br.innerHTML = ''; return; }
      const st = getComputedStyle(ta);
      const lh = parseFloat(st.lineHeight) || 19, cw = charWidth(st);
      const tabSize = parseInt(st.tabSize, 10) || 4;
      const top0 = parseFloat(st.paddingTop) || 0, left0 = parseFloat(st.paddingLeft) || 0;
      br.innerHTML = m.map(at => {
        const lineStart = ta.value.lastIndexOf('\n', at - 1) + 1;
        const line = ta.value.slice(0, lineStart).split('\n').length - 1;
        let col = 0;
        for (let i = lineStart; i < at; i++) col = ta.value[i] === '\t' ? (Math.floor(col / tabSize) + 1) * tabSize : col + 1;
        return `<span style="top:${top0 + line * lh}px;left:${left0 + col * cw}px;width:${cw}px;height:${lh}px"></span>`;
      }).join('');
      br.style.transform = `translate(${-ta.scrollLeft}px,${-ta.scrollTop}px)`;
    }
    function jumpBracket() {
      const { ta } = editor;
      const pos = ta.selectionStart;
      const m = matchBracket(ta.value, pos);
      if (!m) return;
      const to = pos === m[0] || pos === m[0] + 1 ? m[1] : m[0];
      ta.setSelectionRange(to, to);
      reveal(to);
      renderStatus();
    }

    // ---- righe cambiate rispetto all'ultimo commit, nel margine ----

    const splitLines = text => text.split('\n').map(l => (l.endsWith('\r') ? l.slice(0, -1) : l));
    async function ensureHead(tab) {
      if (!gitInfo?.repo || tab.kind !== 'text' || tab.head !== undefined || tab.headLoading) return;
      tab.headLoading = true;
      let r;
      try { r = await api.head(tab.path); } catch { r = { tracked: false }; }
      tab.headLoading = false;
      tab.head = r.tracked ? splitLines(r.content) : null;
      if (editor?.tab === tab) computeChanges();
    }
    let changesTimer = null;
    function scheduleChanges() {
      clearTimeout(changesTimer);
      changesTimer = setTimeout(computeChanges, 250);
    }
    function computeChanges() {
      clearTimeout(changesTimer);
      if (!editor) return;
      const { tab } = editor;
      const lines = splitLines(tab.content);
      let hunks = [];
      if (Array.isArray(tab.head)) hunks = lineDiff(tab.head, lines);
      else if (tab.head === null && ['untracked', 'added'].includes(gitOf(tab.path, false))) hunks = [{ type: 'add', start: 0, count: lines.length, oldStart: 0, oldCount: 0 }];
      editor.hunks = hunks;
      const marks = new Array(lines.length).fill('');
      hunks.forEach((h, k) => {
        if (h.type === 'gone') { const at = Math.min(h.start, lines.length - 1); if (!marks[at]) marks[at] = `<span class="ed-chg-gone${h.start >= lines.length ? ' ed-chg-end' : ''}" data-hunk="${k}" title="${esc(t('changes.gone', { count: h.oldCount }))}"></span>`; return; }
        const title = esc(t(h.type === 'add' ? 'changes.add' : 'changes.mod', { count: h.count }));
        for (let i = h.start; i < h.start + h.count; i++) marks[i] = `<span class="ed-chg-${h.type}" data-hunk="${k}" title="${title}"></span>`;
      });
      editor.chg.innerHTML = `${marks.join('\n')}\n`;
      editor.chg.scrollTop = editor.ta.scrollTop;
    }
    // un blocco: com'era nel commit e com'è ora, con il ripristino (annullabile)
    async function openHunk(k) {
      if (!editor) return;
      const { tab } = editor;
      const h = editor.hunks[k];
      if (!h) return;
      const now = splitLines(tab.content).slice(h.start, h.start + h.count);
      const old = Array.isArray(tab.head) ? tab.head.slice(h.oldStart, h.oldStart + h.oldCount) : [];
      const line = Math.min(h.start + 1, splitLines(tab.content).length);
      const html = `<pre class="ed-hunk">${old.map(l => `<span class="ed-hunk-del">- ${esc(l)}</span>`).join('')}${now.map(l => `<span class="ed-hunk-add">+ ${esc(l)}</span>`).join('')}</pre>`;
      const canRevert = tab.writable && Array.isArray(tab.head);
      const choice = await askChoice(t('changes.title', { line: fmt.number(line) }), null,
        canRevert ? [{ id: 'revert', label: t('changes.revert'), cls: 'btn-primary', icon: 'undo-2' }] : [], { html, cancel: 'core.action.close' });
      if (choice !== 'revert' || !editor || editor.tab !== tab || editor.hunks[k] !== h) return;
      const { ta } = editor;
      const crlf = tab.content.includes('\r\n');
      const raw = tab.content.split('\n');
      const restored = old.map((l, i) => (crlf && (h.start + i < raw.length - 1 || h.start + h.count < raw.length) ? `${l}\r` : l));
      const next = [...raw.slice(0, h.start), ...restored, ...raw.slice(h.start + h.count)].join('\n');
      const top = ta.scrollTop, left = ta.scrollLeft;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(0, ta.value.length);
      insertText(next);
      ta.scrollTop = top; ta.scrollLeft = left;
      goTo(h.start + 1, 1);
      ta.scrollTop = top; syncScroll();
      computeChanges();
    }
    $(ctx.root, 'body').addEventListener('click', e => {
      const m = e.target.closest('[data-hunk]');
      if (m && editor?.chg.contains(m)) openHunk(Number(m.dataset.hunk));
    });

    // testo colorato e numeri di riga allineati alla textarea
    let paintQueued = false;
    function paint() {
      if (!editor) return;
      const { tab, code, gutter } = editor;
      code.innerHTML = `${highlighted(tab)}\n`;
      paintMarks();
      const lines = tab.content.split('\n').length;
      if (lines !== editor.lines) {
        editor.lines = lines;
        gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n') + '\n';
      }
      syncScroll();
    }
    function queuePaint() {
      if (paintQueued) return;
      paintQueued = true;
      requestAnimationFrame(() => { paintQueued = false; paint(); });
    }
    function rerenderHighlight() { if (editor) paint(); }
    function syncScroll() {
      if (!editor) return;
      const { ta, hl, gutter, marks } = editor;
      hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft;
      marks.scrollTop = ta.scrollTop; marks.scrollLeft = ta.scrollLeft;
      gutter.scrollTop = ta.scrollTop;
      editor.chg.scrollTop = ta.scrollTop;
      if (editor.br.firstChild) editor.br.style.transform = `translate(${-ta.scrollLeft}px,${-ta.scrollTop}px)`;
    }

    function changed() {
      const { ta, tab } = editor;
      const wasDirty = dirty(tab);
      tab.content = ta.value;
      if (find.open) find.dirty = true;
      queuePaint();
      scheduleChanges();
      if (dirty(tab) !== wasDirty) { renderTabs(); renderTree(); }
      renderStatus();
    }
    // modifica che resta nella cronologia di annulla del browser
    function insertText(text) {
      const { ta } = editor;
      const done = text ? document.execCommand('insertText', false, text) : ta.selectionStart === ta.selectionEnd || document.execCommand('delete');
      if (!done) ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
      changed();
    }

    $(ctx.root, 'body').addEventListener('input', e => { if (editor && e.target === editor.ta) changed(); });
    $(ctx.root, 'body').addEventListener('scroll', e => { if (editor && e.target === editor.ta) syncScroll(); }, true);
    $(ctx.root, 'body').addEventListener('keyup', e => { if (editor && e.target === editor.ta) renderStatus(); });
    $(ctx.root, 'body').addEventListener('click', e => { if (editor && e.target === editor.ta) renderStatus(); });
    $(ctx.root, 'body').addEventListener('keydown', e => {
      if (!editor || e.target !== editor.ta) return;
      const { ta, tab } = editor;
      const mod = e.ctrlKey || e.metaKey;
      // Ctrl/⌘+D: la parola, poi la volta successiva dello stesso testo
      if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyD') {
        e.preventDefault();
        const r = nextOccurrence(ta.value, ta.selectionStart, ta.selectionEnd);
        if (r) { ta.setSelectionRange(r[0], r[1]); reveal(r[0]); renderStatus(); }
        return;
      }
      // Ctrl/⌘+Maiusc+\: alla parentesi corrispondente
      if (mod && e.shiftKey && !e.altKey && (e.code === 'Backslash' || e.key === '\\' || e.key === '|')) { e.preventDefault(); jumpBracket(); return; }
      if (ta.readOnly) return;
      const lineOp = r => {
        if (!r) return;
        ta.setSelectionRange(r.from, r.to);
        insertText(r.text);
        ta.setSelectionRange(r.sel[0], r.sel[1]);
        reveal(r.sel[1]);
        renderStatus();
      };
      // Alt+↑/↓ sposta le righe, Maiusc+Alt+↑/↓ le copia
      if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const dir = e.key === 'ArrowUp' ? -1 : 1;
        lineOp((e.shiftKey ? duplicateLines : moveLines)(ta.value, ta.selectionStart, ta.selectionEnd, dir));
        return;
      }
      // Ctrl/⌘+Maiusc+K: elimina le righe
      if (mod && e.shiftKey && !e.altKey && e.code === 'KeyK') { e.preventDefault(); lineOp(deleteLines(ta.value, ta.selectionStart, ta.selectionEnd)); return; }
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const unit = tab.indent || '  ';
        const { selectionStart: s, selectionEnd: en, value } = ta;
        const lineStart = value.lastIndexOf('\n', s - 1) + 1;
        if (!e.shiftKey && s === en) { insertText(unit); return; }
        // più righe selezionate (o Maiusc+Tab): rientro aggiunto o tolto a ogni riga
        const end = en > s && value[en - 1] === '\n' ? en - 1 : en;
        const block = value.slice(lineStart, end);
        const next = block.split('\n').map(l => (e.shiftKey ? l.replace(new RegExp(`^(\\t| {1,${unit === '\t' ? 4 : unit.length}})`), '') : unit + l)).join('\n');
        ta.setSelectionRange(lineStart, end);
        insertText(next);
        ta.setSelectionRange(lineStart, lineStart + next.length);
        return;
      }
      // a capo con lo stesso rientro della riga; tra due parentesi la riga in mezzo rientra di più
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing) {
        const { selectionStart: s, selectionEnd: en, value } = ta;
        const lineStart = value.lastIndexOf('\n', s - 1) + 1;
        const lead = /^[ \t]*/.exec(value.slice(lineStart, s))[0];
        const open = value[s - 1], close = value[en];
        if (s === en && PAIRS[open] && PAIRS[open] !== open && close === PAIRS[open]) {
          e.preventDefault();
          const unit = tab.indent || '  ';
          insertText(`\n${lead}${unit}\n${lead}`);
          const at = s + 1 + lead.length + unit.length;
          ta.setSelectionRange(at, at);
          return;
        }
        if (!lead) return;
        e.preventDefault();
        insertText(`\n${lead}`);
        return;
      }
      // Ctrl/⌘+/ (anche Maiusc+7 della tastiera italiana): commenta o decommenta le righe
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '/' || e.code === 'Slash' || e.code === 'NumpadDivide')) {
        e.preventDefault();
        const r = toggleComment(ta.value, ta.selectionStart, ta.selectionEnd, tab.lang);
        if (!r) return;
        ta.setSelectionRange(r.from, r.to);
        insertText(r.text);
        ta.setSelectionRange(r.from, r.from + r.text.length);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      // parentesi e virgolette: chiusura aggiunta, saltata se c'è già, intorno alla selezione
      if (e.key.length === 1 && (PAIRS[e.key] || [')', ']', '}'].includes(e.key))) {
        const { selectionStart: s, selectionEnd: en, value } = ta;
        if (s !== en && PAIRS[e.key]) {
          e.preventDefault();
          const inner = value.slice(s, en);
          insertText(e.key + inner + PAIRS[e.key]);
          ta.setSelectionRange(s + 1, s + 1 + inner.length);
          return;
        }
        const act = s === en ? pairAction(e.key, value.slice(Math.max(0, s - 1), s), value.slice(s, s + 1)) : null;
        if (act === 'skip') { e.preventDefault(); ta.setSelectionRange(s + 1, s + 1); renderStatus(); return; }
        if (act === 'pair') { e.preventDefault(); insertText(e.key + PAIRS[e.key]); ta.setSelectionRange(s + 1, s + 1); return; }
      }
      // Backspace tra due parentesi vuote: via entrambe
      if (e.key === 'Backspace') {
        const { selectionStart: s, selectionEnd: en, value } = ta;
        if (s === en && s > 0 && PAIRS[value[s - 1]] && value[s] === PAIRS[value[s - 1]]) {
          e.preventDefault();
          ta.setSelectionRange(s - 1, s + 1);
          insertText('');
        }
      }
    });

    // Scorciatoie, solo con la sezione visibile e nessuna finestra aperta sopra
    const modalOpen = () => !!document.getElementById('modalOverlay')?.classList.contains('open');
    const onKey = e => {
      if (!ctx.isActive() || locked || modalOpen()) return;
      const mod = e.ctrlKey || e.metaKey;
      const tab = tabs[current];
      const text = tab?.kind === 'text';
      const k = e.code;
      if (e.key === 'F3' && find.open) { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); return; }
      if (e.shiftKey && e.altKey && !mod && k === 'KeyF') { if (text) { e.preventDefault(); formatTab(tab); } return; }
      if (!mod) return;
      if (k === 'KeyS' && !e.altKey && !e.shiftKey) { if (text) { e.preventDefault(); save(tab); } return; }
      if (k === 'KeyP' && !e.altKey && !e.shiftKey) { e.preventDefault(); quickOpen(); return; }
      if (k === 'KeyF' && e.shiftKey && !e.altKey) { e.preventDefault(); openSearch(); return; }
      if (k === 'KeyF' && e.altKey && !e.shiftKey) { if (text) { e.preventDefault(); openFind(true); } return; }
      if (k === 'KeyF' && !e.altKey && !e.shiftKey) { if (text) { e.preventDefault(); openFind(false); } return; }
      if (k === 'KeyH' && e.ctrlKey && !e.metaKey && !e.altKey) { if (text) { e.preventDefault(); openFind(true); } return; }
      if (k === 'KeyG' && e.ctrlKey && !e.altKey && !e.shiftKey) { if (text) { e.preventDefault(); goToLine(); } }
    };
    document.addEventListener('keydown', onKey);
    // pagina chiusa con modifiche non salvate: il browser chiede conferma
    const onUnload = e => { persistTabs(); if (tabs.some(dirty)) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onUnload);

    // true se il file è salvato
    async function save(tab, force = false) {
      if (tab.saving || !tab.writable) return false;
      tab.saving = true;
      const content = tab.content;
      try {
        const r = await api.write({ path: tab.path, content, mtime: tab.mtime, ...(force ? { force: true } : {}) });
        tab.saved = content; tab.mtime = r.mtime; tab.size = r.size;
        toast(t('editor.saved', { file: baseName(tab.path) }), 'success');
        loadGit();
      } catch (e) {
        tab.saving = false;
        if (e.status === 409) {
          const choice = await askChoice(t('dialog.changedTitle'), t('editor.confirmOverwrite', { file: tab.path }), [
            { id: 'reload', label: t('dialog.takeDisk'), cls: 'btn-ghost', icon: 'rotate-ccw' },
            { id: 'overwrite', label: t('dialog.overwrite'), cls: 'btn-danger', icon: 'save' },
          ]);
          if (choice === 'overwrite') return save(tab, true);
          if (choice === 'reload') await reloadFromDisk(tab, true);
          return false;
        }
        toast(e.message, 'error');
        return false;
      }
      tab.saving = false;
      renderTabs(); renderTree(); renderStatus();
      return true;
    }
    async function reloadFromDisk(tab, confirmed = false) {
      if (dirty(tab) && !confirmed) {
        const choice = await askChoice(t('editor.reloadFromDisk'), t('editor.confirmReload', { file: tab.path }), [
          { id: 'reload', label: t('dialog.reload'), cls: 'btn-danger', icon: 'rotate-ccw' },
        ]);
        if (choice !== 'reload') return;
      }
      keepEditorState();
      tab.kind = 'loading';
      if (tabs[current] === tab) renderEditor();
      await loadInto(tab);
      renderTree();
    }

    // ---- diff: quello della sezione Git, se installata, sul file salvato ----

    const DIFF_STATES = new Set(['modified', 'added', 'untracked', 'deleted', 'renamed', 'conflict']);
    const canDiff = file => ctx.hasExtension('git') && DIFF_STATES.has(gitOf(file, false));
    function openDiff(file) {
      const tab = tabs.find(x => x.path === file);
      if (tab && dirty(tab)) toast(t('diff.unsaved'), 'info');
      ctx.open('git', { project: projectId, file });
    }

    // ---- cerca e sostituisci nel file ----

    const find = { open: false, replace: false, q: '', r: '', regex: false, matchCase: false, word: false, matches: [], index: -1, error: null, dirty: true };
    const findEl = () => $(ctx.root, 'find');

    function computeFind() {
      if (!editor || !find.open) { find.matches = []; find.index = -1; return; }
      const r = findMatches(editor.tab.content, find.q, find);
      find.matches = r.matches; find.error = r.error || null; find.dirty = false;
      // il risultato corrente: il primo dal cursore in poi
      const at = editor.ta.selectionStart;
      find.index = find.matches.findIndex(([a]) => a >= at);
      if (find.index < 0) find.index = find.matches.length ? 0 : -1;
    }
    function paintMarks() {
      if (!editor) return;
      if (!find.open || !find.q) { editor.marks.innerHTML = ''; return; }
      if (find.dirty) {
        const keep = find.matches[find.index];
        computeFind();
        if (keep) { const i = find.matches.findIndex(([a]) => a >= keep[0]); if (i >= 0) find.index = i; }
        renderFindCount();
      }
      const text = editor.tab.content;
      let html = '', last = 0;
      find.matches.forEach(([a, b], i) => {
        html += `${esc(text.slice(last, a))}<mark class="${i === find.index ? 'cur' : ''}">${esc(text.slice(a, b))}</mark>`;
        last = b;
      });
      editor.marks.innerHTML = `${html}${esc(text.slice(last))}\n`;
    }
    function renderFind() {
      const el = findEl();
      el.hidden = !find.open || locked;
      if (el.hidden) return;
      const opt = (k, ic) => `<button type="button" class="ed-opt" data-fopt="${k}" aria-pressed="${find[k]}" title="${esc(t(`find.${k}`))}" aria-label="${esc(t(`find.${k}`))}">${icon(ic)}</button>`;
      const btn = (a, ic, key) => `<button type="button" class="ed-opt" data-find="${a}" title="${esc(t(key))}" aria-label="${esc(t(key))}">${icon(ic)}</button>`;
      el.innerHTML = `<div class="ed-find-row">
          <button type="button" class="ed-opt" data-find="toggle-replace" aria-expanded="${find.replace}" title="${esc(t('find.toggleReplace'))}" aria-label="${esc(t('find.toggleReplace'))}">${icon(find.replace ? 'chevron-down' : 'chevron-right')}</button>
          <input class="form-input" data-find-input="q" value="${esc(find.q)}" placeholder="${esc(t('find.placeholder'))}" aria-label="${esc(t('find.placeholder'))}" spellcheck="false" autocomplete="off">
          ${opt('matchCase', 'case-sensitive')}${opt('word', 'whole-word')}${opt('regex', 'regex')}
          <span class="ed-find-count" data-role="find-count"></span>
          ${btn('prev', 'arrow-up', 'find.prev')}${btn('next', 'arrow-down', 'find.next')}${btn('close', 'x', 'find.close')}
        </div>
        ${find.replace ? `<div class="ed-find-row">
          <span class="ed-find-pad"></span>
          <input class="form-input" data-find-input="r" value="${esc(find.r)}" placeholder="${esc(t('find.replacePlaceholder'))}" aria-label="${esc(t('find.replacePlaceholder'))}" spellcheck="false" autocomplete="off">
          ${btn('replace', 'replace', 'find.replaceOne')}${btn('replace-all', 'replace-all', 'find.replaceAll')}
        </div>` : ''}`;
      renderFindCount();
    }
    function renderFindCount() {
      const el = ctx.root.querySelector('[data-role="find-count"]');
      if (!el) return;
      el.classList.toggle('ed-find-none', !!find.q && !find.matches.length);
      el.textContent = find.error ? t('find.badRegex') : !find.q ? '' : find.matches.length
        ? t('find.count', { index: fmt.number(find.index + 1), count: fmt.number(find.matches.length) }) + (find.matches.length >= FIND_MAX ? '+' : '')
        : t('find.none');
      el.title = find.error || '';
    }
    function openFind(withReplace) {
      if (!editor) return;
      const { ta } = editor;
      const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      if (sel && !sel.includes('\n')) find.q = sel;
      find.open = true;
      if (withReplace) find.replace = true;
      find.dirty = true;
      renderFind();
      paintMarks();
      const input = findEl().querySelector(`[data-find-input="${withReplace && find.q ? 'r' : 'q'}"]`);
      input?.focus(); input?.select();
    }
    function closeFind() {
      find.open = false;
      renderFind();
      paintMarks();
      editor?.ta.focus({ preventScroll: true });
    }
    // al risultato successivo (+1) o precedente (-1), selezionato e mostrato
    function findStep(dir) {
      if (!editor) return;
      if (find.dirty) computeFind();
      if (!find.matches.length) { renderFindCount(); return; }
      find.index = (find.index + dir + find.matches.length) % find.matches.length;
      showMatch();
    }
    function showMatch() {
      const m = find.matches[find.index];
      if (!m || !editor) return;
      editor.ta.setSelectionRange(m[0], m[1]);
      reveal(m[0]);
      paintMarks();
      renderFindCount();
      renderStatus();
    }
    function replaceOne() {
      if (!editor || editor.ta.readOnly) return;
      if (find.dirty) computeFind();
      const m = find.matches[find.index];
      if (!m) return;
      const { ta } = editor;
      const keep = document.activeElement;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(m[0], m[1]);
      const repl = replacement(ta.value.slice(m[0], m[1]), find.q, find.r, find);
      insertText(repl); // annullabile
      computeFind();
      find.index = find.matches.findIndex(([a]) => a >= m[0] + repl.length);
      if (find.index < 0) find.index = find.matches.length ? 0 : -1;
      keep?.focus?.();
      showMatch();
      paintMarks(); renderFindCount();
    }
    function replaceAll() {
      if (!editor || editor.ta.readOnly) return;
      if (find.dirty) computeFind();
      const n = find.matches.length;
      if (!n) return;
      const { ta } = editor;
      const text = ta.value;
      let out = '', last = 0;
      for (const [a, b] of find.matches) { out += text.slice(last, a) + replacement(text.slice(a, b), find.q, find.r, find); last = b; }
      out += text.slice(last);
      const keep = document.activeElement;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(0, text.length);
      insertText(out); // un solo passo di annulla
      ta.setSelectionRange(0, 0);
      keep?.focus?.();
      find.dirty = true;
      paintMarks();
      toast(t('find.replaced', { count: n }), 'success');
    }
    findEl().addEventListener('input', e => {
      const k = e.target.dataset.findInput;
      if (!k) return;
      find[k] = e.target.value;
      if (k === 'q') { find.dirty = true; paintMarks(); if (find.matches.length) showMatch(); }
    });
    findEl().addEventListener('click', e => {
      const o = e.target.closest('[data-fopt]')?.dataset.fopt;
      if (o) { find[o] = !find[o]; find.dirty = true; renderFind(); paintMarks(); findEl().querySelector('[data-find-input="q"]')?.focus(); return; }
      const a = e.target.closest('[data-find]')?.dataset.find;
      if (a === 'toggle-replace') { find.replace = !find.replace; renderFind(); findEl().querySelector(`[data-find-input="${find.replace ? 'r' : 'q'}"]`)?.focus(); }
      else if (a === 'next') findStep(1);
      else if (a === 'prev') findStep(-1);
      else if (a === 'close') closeFind();
      else if (a === 'replace') replaceOne();
      else if (a === 'replace-all') replaceAll();
    });
    findEl().addEventListener('keydown', e => {
      const k = e.target.dataset?.findInput;
      if (e.key === 'Escape') { e.preventDefault(); closeFind(); return; }
      if (e.key !== 'Enter' || !k) return;
      e.preventDefault();
      if (k === 'r') { if ((e.ctrlKey || e.metaKey) && e.altKey) replaceAll(); else replaceOne(); }
      else findStep(e.shiftKey ? -1 : 1);
    });

    // ---- vai alla riga ----

    async function goToLine() {
      if (!editor) return;
      const lines = editor.ta.value.split('\n').length;
      const v = await askName(t('goto.title'), '', t('goto.go'), { placeholder: t('goto.placeholder', { count: fmt.number(lines) }), selectAll: true });
      const m = /^\s*(\d+)\s*(?:[:,]\s*(\d+))?\s*$/.exec(v || '');
      if (m && editor) goTo(Number(m[1]), Number(m[2]) || 1);
    }

    // ---- formattazione con il Prettier del progetto ----

    async function formatTab(tab) {
      if (!tab.formatter || !tab.writable || tab.formatting) return;
      tab.formatting = true;
      let r;
      try { r = await api.format({ path: tab.path, content: tab.content }); }
      catch (e) { tab.formatting = false; if (!e.vault) toast(e.message, 'error'); return; }
      tab.formatting = false;
      if (r.content === tab.content) { toast(t('format.unchanged'), 'info'); return; }
      if (tabs[current] !== tab || !editor) { tab.content = r.content; renderTabs(); renderTree(); return; }
      const { ta } = editor;
      const line = ta.value.slice(0, ta.selectionStart).split('\n').length;
      const top = ta.scrollTop;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(0, ta.value.length);
      insertText(r.content); // annullabile
      goTo(Math.min(line, r.content.split('\n').length), 1);
      ta.scrollTop = top; syncScroll();
      toast(t('format.done', { version: r.prettier || '' }), 'success');
    }

    // ---- apertura rapida (Ctrl/⌘+P) ----

    async function quickOpen() {
      if (locked || !projectId) return;
      let list;
      try { list = await projectFiles(); } catch (e) { if (!e.vault) toast(e.message, 'error'); return; }
      const files = list.files;
      let shown = [], sel = 0;
      const input = () => document.querySelector('.ed-qo input');
      const render = q => {
        const el = document.querySelector('.ed-qo-list');
        if (!el) return;
        if (!q.trim()) {
          // senza testo: le schede aperte e poi i primi file
          const open = tabs.map(tb => tb.path);
          shown = [...open, ...files.filter(f => !open.includes(f))].slice(0, 50).map(f => ({ f, hits: [] }));
        } else {
          shown = files.map(f => ({ f, r: fuzzyScore(q, f) })).filter(x => x.r).sort((a, b) => b.r.score - a.r.score).slice(0, 50).map(x => ({ f: x.f, hits: x.r.hits }));
        }
        sel = Math.min(sel, Math.max(0, shown.length - 1));
        const mark = (text, hits) => { const set = new Set(hits); return [...text].map((ch, i) => (set.has(i) ? `<b>${esc(ch)}</b>` : esc(ch))).join(''); };
        el.innerHTML = shown.length ? shown.map((x, i) => {
          const cut = x.f.lastIndexOf('/') + 1;
          const hitsName = x.hits.filter(h => h >= cut).map(h => h - cut), hitsDir = x.hits.filter(h => h < cut);
          return `<button type="button" class="ed-qo-item ${i === sel ? 'active' : ''}" data-qo="${i}" role="option" aria-selected="${i === sel}">${icon('file')}<span class="ed-qo-name">${mark(x.f.slice(cut), hitsName)}</span><span class="ed-qo-dir">${mark(x.f.slice(0, cut), hitsDir)}</span></button>`;
        }).join('') : `<div class="ed-qo-empty">${esc(t('quickOpen.none'))}</div>`;
        el.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
      };
      const choose = i => { const x = shown[i]; if (!x) return; ctx.ui.closeModal(); openFile(x.f); };
      const onKeyQ = e => {
        if (!e.target.closest?.('.ed-qo')) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!shown.length) return;
          sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
          render(input().value);
        } else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
      };
      const onInput = e => { if (e.target === input()) { sel = 0; render(e.target.value); } };
      const onClickQ = e => { const b = e.target.closest?.('[data-qo]'); if (b) choose(Number(b.dataset.qo)); };
      const onModal = e => {
        if (e.detail?.open || e.detail?.ext !== 'editor') return;
        document.removeEventListener('keydown', onKeyQ, true);
        document.removeEventListener('input', onInput, true);
        document.removeEventListener('click', onClickQ, true);
        document.removeEventListener('ui:modal', onModal);
      };
      document.addEventListener('keydown', onKeyQ, true);
      document.addEventListener('input', onInput, true);
      document.addEventListener('click', onClickQ, true);
      document.addEventListener('ui:modal', onModal);
      ctx.ui.openModal(t('quickOpen.title'), `<div class="ed-qo">
          <input class="form-input" type="search" placeholder="${esc(t('quickOpen.placeholder', { count: fmt.number(files.length) }))}" aria-label="${esc(t('quickOpen.title'))}" spellcheck="false" autocomplete="off">
          <div class="ed-qo-list" role="listbox"></div>
          ${list.truncated ? `<p class="ed-qo-note">${esc(t('quickOpen.truncated', { count: fmt.number(files.length) }))}</p>` : ''}
        </div>`, `<button class="btn btn-ghost" onclick="UI.closeModal()">${esc(ctx.ui.t('core.action.cancel'))}</button>`);
      render('');
      setTimeout(() => input()?.focus(), 0);
    }

    // ---- cerca nel progetto (sidebar) ----

    const searchState = { open: false, regex: false, matchCase: false, word: false, results: null, running: false };
    const searchForm = $(ctx.sidebar, 'search');
    function toggleSearch(force) {
      searchState.open = force ?? !searchState.open;
      searchForm.hidden = !searchState.open;
      $(ctx.sidebar, 'tree').hidden = searchState.open;
      $(ctx.sidebar, 'results').hidden = !searchState.open;
      const b = ctx.sidebar.querySelector('[data-action="search"]');
      b.setAttribute('aria-pressed', String(searchState.open));
      b.classList.toggle('active', searchState.open);
      if (searchState.open) { renderResults(); searchForm.q.focus(); searchForm.q.select(); }
    }
    function openSearch() {
      if (locked || !projectId) return;
      const sel = editor ? editor.ta.value.slice(editor.ta.selectionStart, editor.ta.selectionEnd) : '';
      if (sel && !sel.includes('\n') && sel.length <= 200) searchForm.q.value = sel;
      toggleSearch(true);
    }
    searchForm.addEventListener('click', e => {
      const b = e.target.closest('[data-opt]');
      if (!b) return;
      const k = b.dataset.opt;
      searchState[k] = !searchState[k];
      b.setAttribute('aria-pressed', String(searchState[k]));
    });
    searchForm.addEventListener('submit', async e => {
      e.preventDefault();
      const q = searchForm.q.value;
      if (!q || searchState.running || !projectId) return;
      searchState.running = true;
      searchState.results = { loading: true };
      renderResults();
      try { searchState.results = await api.search({ q, regex: searchState.regex, matchCase: searchState.matchCase, word: searchState.word }); }
      catch (err) { searchState.results = err.vault ? null : { error: err.message }; }
      searchState.running = false;
      renderResults();
    });
    function renderResults() {
      const el = $(ctx.sidebar, 'results');
      const r = searchState.results;
      if (!r) { el.innerHTML = `<div class="ed-tree-msg">${esc(t('search.hint'))}</div>`; return; }
      if (r.loading) { el.innerHTML = `<div class="ed-tree-msg">${esc(t('search.running'))}</div>`; return; }
      if (r.error) { el.innerHTML = `<div class="ed-tree-msg ed-tree-err">${esc(r.error)}</div>`; return; }
      const byFile = new Map();
      r.results.forEach((h, i) => { if (!byFile.has(h.path)) byFile.set(h.path, []); byFile.get(h.path).push(i); });
      const notes = [r.truncated && t('search.truncated', { count: fmt.number(r.results.length) }), r.timedOut && t('search.timedOut')].filter(Boolean);
      const hit = i => {
        const h = r.results[i];
        return `<button type="button" class="ed-hit" data-hit="${i}" title="${esc(`${h.path}:${h.line}:${h.column}`)}"><span class="ed-hit-line">${fmt.number(h.line)}</span><span class="ed-hit-text">${h.offset > 6 ? '…' : ''}${esc(h.text.slice(Math.max(0, h.offset - 6), h.offset).trimStart())}<mark>${esc(h.text.slice(h.offset, h.offset + h.length))}</mark>${esc(h.text.slice(h.offset + h.length))}</span></button>`;
      };
      el.innerHTML = `<div class="ed-results-sum">${esc(r.results.length ? t('search.summary', { count: r.results.length, files: fmt.number(byFile.size) }) : t('search.none'))}</div>
        ${notes.map(n => `<div class="ed-tree-msg">${esc(n)}</div>`).join('')}
        ${[...byFile].map(([file, idx]) => `<div class="ed-res-file" title="${esc(file)}">${icon('file')}<span class="ed-res-name">${esc(baseName(file))}</span><span class="ed-res-dir">${esc(parentOf(file))}</span><span class="ed-res-count">${fmt.number(idx.length)}</span></div>${idx.map(hit).join('')}`).join('')}`;
    }
    $(ctx.sidebar, 'results').addEventListener('click', e => {
      const b = e.target.closest('[data-hit]');
      const h = b && searchState.results?.results?.[Number(b.dataset.hit)];
      if (!h) return;
      ctx.sidebar.querySelectorAll('.ed-hit.active').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      openFile(h.path, { line: h.line, column: h.column, length: h.length });
    });

    // ---- scorciatoie ----

    function showKeys() {
      const mac = /Mac|iPhone|iPad/.test(navigator.platform);
      const m = mac ? '⌘' : 'Ctrl';
      const rows = [
        [`${m}+S`, t('keys.save')], [`${m}+P`, t('keys.quickOpen')], [`${m}+F`, t('keys.find')],
        [mac ? '⌥⌘F' : 'Ctrl+H', t('keys.replace')], ['F3 / Shift+F3', t('keys.next')], [`${m}+Shift+F`, t('keys.search')],
        ['Ctrl+G', t('keys.goto')], [`${m}+/`, t('keys.comment')], ['Shift+Alt+F', t('keys.format')],
        ['Tab / Shift+Tab', t('keys.indent')], [mac ? '⌥↑ / ⌥↓' : 'Alt+↑ / Alt+↓', t('keys.moveLines')],
        [mac ? '⇧⌥↑ / ⇧⌥↓' : 'Shift+Alt+↑ / ↓', t('keys.duplicateLines')], [`${m}+Shift+K`, t('keys.deleteLines')],
        [`${m}+D`, t('keys.selectNext')], [`${m}+Shift+\\`, t('keys.bracket')],
      ];
      ctx.ui.openModal(t('keys.title'), `<table class="ed-keys">${rows.map(([k, v]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${esc(v)}</td></tr>`).join('')}</table>`,
        `<button class="btn btn-ghost" onclick="UI.closeModal()">${esc(ctx.ui.t('core.action.close'))}</button>`);
    }

    function renderStatus() {
      paintBrackets();
      const el = $(ctx.root, 'status');
      const tab = tabs[current];
      if (locked) { el.innerHTML = ''; return; }
      if (!tab || tab.kind !== 'text') { el.innerHTML = tab ? `<span class="ed-status-path">${esc(tab.path)}</span>` : ''; return; }
      let pos = '';
      if (editor) {
        const before = editor.ta.value.slice(0, editor.ta.selectionStart);
        const line = before.split('\n').length;
        const column = before.length - before.lastIndexOf('\n');
        pos = t('editor.position', { line: fmt.number(line), column: fmt.number(column) });
      }
      const lang = tab.lang && hljs?.getLanguage(tab.lang)?.name;
      const gs = gitOf(tab.path, false);
      el.innerHTML = `<span class="ed-status-path">${esc(tab.path)}</span>
        ${gs ? `<span class="ed-git-badge ed-git-${gs}">${esc(t(`git.${gs}`))}</span>` : ''}
        ${tab.writable ? '' : `<span class="ed-badge" title="${esc(t('editor.readOnlyTitle'))}">${icon('lock')} ${esc(t('editor.readOnly'))}</span>`}
        <span class="ed-status-sep"></span>
        <span>${esc(pos)}</span>
        <span>${esc(t('editor.lines', { count: fmt.number(tab.content.split('\n').length) }))}</span>
        <span>${esc(lang || t('editor.plain'))}${tab.content.length > HIGHLIGHT_MAX && tab.lang ? ` · ${esc(t('editor.noHighlight'))}` : ''}</span>
        ${canDiff(tab.path) ? `<button class="btn btn-ghost btn-sm" data-ed="diff" title="${esc(t('diff.title'))}">${icon('git-compare')} ${esc(t('diff.button'))}</button>` : ''}
        ${tab.formatter && tab.writable ? `<button class="btn btn-ghost btn-sm" data-ed="format" title="${esc(t('format.title'))}">${icon('wand-sparkles')} ${esc(t('format.button'))}</button>` : ''}
        <button class="btn btn-ghost btn-sm" data-ed="keys" title="${esc(t('keys.title'))}" aria-label="${esc(t('keys.title'))}">${icon('keyboard')}</button>
        <button class="btn btn-ghost btn-sm" data-ed="reload" title="${esc(t('editor.reloadFromDisk'))}" aria-label="${esc(t('editor.reloadFromDisk'))}">${icon('rotate-ccw')}</button>
        <button class="btn btn-primary btn-sm" data-ed="save" title="${esc(t('editor.saveTitle'))}" ${tab.writable && dirty(tab) ? '' : 'disabled'}>${icon('save')} ${esc(t('editor.save'))}</button>`;
    }
    $(ctx.root, 'status').addEventListener('click', e => {
      const a = e.target.closest('[data-ed]')?.dataset.ed;
      const tab = tabs[current];
      if (!tab) return;
      if (a === 'save') save(tab);
      else if (a === 'reload') reloadFromDisk(tab);
      else if (a === 'diff') openDiff(tab.path);
      else if (a === 'format') formatTab(tab);
      else if (a === 'keys') showKeys();
    });

    renderTabs();
    renderEditor();
    loadProjects();
    ctx.bus.on('core:projects-changed', () => loadProjects());

    // stato git ripreso quando si torna nella sezione e ogni 15 s mentre è visibile
    const gitTimer = setInterval(() => { if (ctx.isActive() && document.visibilityState === 'visible') loadGit(); }, 15000);
    this.show = () => { if (locked) { unlock(); return; } loadGit(); if (editor) editor.ta.focus({ preventScroll: true }); };
    ctx.root.addEventListener('click', e => { if (e.target.closest('[data-unlock]')) unlock(); });
    ctx.sidebar.addEventListener('click', e => { if (e.target.closest('[data-unlock]')) unlock(); });
    this.hide = () => { keepEditorState(); persistTabs(); };
    this.refresh = () => reloadTree();
    // aperta da un'altra estensione: { project, path?, line?, column? } o { file } (percorso assoluto)
    this.focus = async params => {
      if (!params) return;
      if (typeof params.file === 'string' && params.file) {
        let r;
        try { r = await api.locate({ path: params.file }); } catch (e) { if (!e.vault) toast(e.message, 'error'); return; }
        params = { ...params, project: r.project, path: r.path };
      }
      if (!projects.length) await loadProjects();
      if (params.project && params.project !== projectId && projects.some(p => p.id === params.project)) await selectProject(params.project);
      if (params.project && params.project !== projectId) return; // cambio annullato
      const pos = params.line ? { line: Number(params.line), column: Number(params.column) || 1 } : null;
      if (params.path && typeof params.path === 'string') openFile(params.path, pos);
    };
    // percorsi cliccabili nelle uscite (NPM, script…: src/app.ts:12:5) → file aperto alla riga
    let dropPathAction = null;
    try {
      dropPathAction = ctx.ui.values?.add({ id: 'open-path', kind: 'path', icon: 'file-code', label: t('values.openPath'), action: (text, info) => openFromOutput(text, info) }) || null;
    } catch { /* Kelbo < 2.57: niente percorsi cliccabili */ }
    async function openFromOutput(text, info = {}) {
      const m = /^(.*?)(?::(\d+)(?::(\d+))?|\((\d+),\s?(\d+)\))?$/.exec(text.trim());
      const file = m[1], line = Number(m[2] || m[4]) || 0, column = Number(m[3] || m[5]) || 1;
      let r;
      try { r = await api.locate({ path: file, ...(info.project ? { project: info.project } : {}) }); }
      catch (e) { if (!e.vault) toast(e.message, 'error'); return; }
      ctx.open('editor', { project: r.project, path: r.path, ...(line ? { line, column } : {}) });
    }
    this.languageChanged = () => { keepEditorState(); renderTree(); renderTabs(); renderEditor(); renderFind(); renderResults(); };
    this.unmount = () => {
      dropPathAction?.();
      clearInterval(gitTimer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
    };
    void hljsReady;
  },
};
