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

// ---- diff a righe (Myers): [{ op: 'eq'|'rem'|'add', a, b, text }], a/b numeri di riga (da 1)
// nel vecchio e nel nuovo testo; null se le differenze sono troppe per calcolarle al volo ----
export function diffLines(oldText, newText, maxEdits = 4000) {
  const a = String(oldText).split('\n'), b = String(newText).split('\n');
  // righe uguali in testa e in coda fuori dal calcolo
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const A = a.slice(start, endA), B = b.slice(start, endB);
  const n = A.length, m = B.length, max = n + m, off = max + 1;
  const trace = [];
  let v = new Int32Array(2 * max + 3), found = n === 0 && m === 0;
  for (let d = 0; d <= max && !found; d++) {
    if (d > maxEdits) return null;
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  trace.push(v.slice());
  // all'indietro: da (n, m) a (0, 0)
  const mid = [];
  let x = n, y = m;
  for (let d = trace.length - 2; d >= 0 && (x > 0 || y > 0); d--) {
    const vd = trace[d], k = x - y;
    const prevK = k === -d || (k !== d && vd[off + k - 1] < vd[off + k + 1]) ? k + 1 : k - 1;
    const prevX = vd[off + prevK], prevY = prevX - prevK;
    while (x > prevX && y > prevY) { mid.push(['eq', x - 1, y - 1]); x--; y--; }
    if (d === 0) break;
    if (x === prevX) mid.push(['add', x, y - 1]); else mid.push(['rem', x - 1, y]);
    x = prevX; y = prevY;
  }
  while (x > 0 && y > 0) { mid.push(['eq', x - 1, y - 1]); x--; y--; }
  mid.reverse();
  const out = [];
  for (let i = 0; i < start; i++) out.push({ op: 'eq', a: i + 1, b: i + 1, text: a[i] });
  for (const [op, i, j] of mid) {
    if (op === 'eq') out.push({ op, a: start + i + 1, b: start + j + 1, text: A[i] });
    else if (op === 'rem') out.push({ op, a: start + i + 1, b: null, text: A[i] });
    else out.push({ op, a: null, b: start + j + 1, text: B[j] });
  }
  for (let i = endA, j = endB; i < a.length; i++, j++) out.push({ op: 'eq', a: i + 1, b: j + 1, text: a[i] });
  return out;
}

// Blocchi del diff con `context` righe uguali intorno: [{ lines } | { skip: n }]
export function diffHunks(ops, context = 3) {
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, i) => { if (o.op !== 'eq') for (let j = Math.max(0, i - context); j <= Math.min(ops.length - 1, i + context); j++) keep[j] = true; });
  const parts = [];
  let skip = 0;
  ops.forEach((o, i) => {
    if (!keep[i]) { skip++; return; }
    if (skip) { parts.push({ skip }); skip = 0; }
    const last = parts[parts.length - 1];
    if (last?.lines) last.lines.push(o); else parts.push({ lines: [o] });
  });
  if (skip) parts.push({ skip });
  return parts;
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
      renderBranch(); renderTree(); renderTabs(); renderEditor();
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
      read: file => guarded(() => ctx.api.get(`/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(file)}`), true),
      write: body => guarded(() => ctx.api.put(`/projects/${encodeURIComponent(projectId)}/file`, body), true),
      git: () => guarded(() => ctx.api.get(`/projects/${encodeURIComponent(projectId)}/git`), false),
      head: file => guarded(() => ctx.api.get(`/projects/${encodeURIComponent(projectId)}/git/head?path=${encodeURIComponent(file)}`), true),
    };

    // ---- progetti e albero ----

    async function loadProjects() {
      try { projects = (await ctx.projects.load()).projects; } catch { projects = []; }
      const saved = (() => { try { return localStorage.getItem(STORE); } catch { return null; } })();
      if (!projects.some(p => p.id === projectId)) projectId = projects.some(p => p.id === saved) ? saved : projects[0]?.id || null;
      renderProjects();
      if (projectId && !dirs.has('')) { loadGit(); await loadDir('', false); }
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
      if (tabs.some(dirty) && !confirm(t('editor.confirmLeave'))) { renderProjects(); return; }
      projectId = id;
      try { localStorage.setItem(STORE, id); } catch { /* solo per questa pagina */ }
      dirs.clear(); expanded.clear();
      tabs = []; current = -1;
      gitInfo = null; gitOf = () => null;
      renderTabs(); renderEditor();
      loadGit();
      await loadDir('');
    }

    // stato git del progetto: colori dell'albero, stato del file e diff (git assente: niente)
    async function loadGit() {
      if (!projectId) return;
      const seq = ++gitSeq, id = projectId;
      let info;
      try { info = await api.git(); } catch (e) { if (e.vault) return; info = { repo: false }; }
      if (seq !== gitSeq || id !== projectId) return;
      const same = JSON.stringify(info) === JSON.stringify(gitInfo);
      gitInfo = info;
      gitOf = info.repo ? gitIndex(info.files) : () => null;
      if (same) return;
      renderBranch(); renderTree(); renderStatus();
      const tab = tabs[current];
      if (tab?.view === 'diff') renderEditor();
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
      const d = e.target.closest('[data-dir]');
      if (d) {
        const p = d.dataset.dir;
        if (expanded.has(p)) { expanded.delete(p); renderTree(); }
        else { expanded.add(p); if (!dirs.has(p) || dirs.get(p).error) loadDir(p); else renderTree(); }
        return;
      }
      const f = e.target.closest('[data-file]');
      if (f) openFile(f.dataset.file);
      if (e.target.closest('[data-action="reload-tree"]')) reloadTree();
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

    // ---- schede ----

    async function openFile(file) {
      const i = tabs.findIndex(x => x.path === file);
      if (i >= 0) { activate(i); return; }
      const tab = { path: file, kind: 'loading', lang: languageOf(file), scroll: [0, 0], sel: [0, 0], view: 'code' };
      tabs.push(tab);
      activate(tabs.length - 1);
      await loadInto(tab);
    }
    async function loadInto(tab) {
      try {
        const r = await api.read(tab.path);
        Object.assign(tab, { size: r.size, mtime: r.mtime, writable: r.writable !== false });
        if (r.binary) tab.kind = 'binary';
        else if (r.tooLarge) { tab.kind = 'tooLarge'; tab.limit = r.limit; }
        else Object.assign(tab, { kind: 'text', content: r.content, saved: r.content, indent: indentUnit(r.content) });
        tab.retry = false;
      } catch (e) {
        if (e.vault) tab.retry = true; // aperto di nuovo quando si sblocca
        else Object.assign(tab, { kind: 'error', error: e.message });
      }
      if (tabs[current] === tab) renderEditor();
      renderTabs();
    }
    function activate(i) {
      keepEditorState();
      current = i;
      renderTabs(); renderEditor(); renderTree();
    }
    function closeTab(i) {
      const tab = tabs[i];
      if (dirty(tab) && !confirm(t('editor.confirmClose', { file: baseName(tab.path) }))) return;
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
      if (tab.view === 'diff') { renderDiff(tab); renderStatus(); return; }
      body.innerHTML = `<div class="ed-code">
          <pre class="ed-gutter" aria-hidden="true"></pre>
          <div class="ed-area">
            <pre class="ed-hl hljs" aria-hidden="true"><code></code></pre>
            <textarea class="ed-input" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="${esc(tab.path)}" ${tab.writable ? '' : 'readonly'}></textarea>
          </div>
        </div>`;
      const ta = body.querySelector('.ed-input');
      editor = { ta, hl: body.querySelector('.ed-hl'), code: body.querySelector('.ed-hl code'), gutter: body.querySelector('.ed-gutter'), tab, lines: 0 };
      ta.value = tab.content;
      paint();
      ta.setSelectionRange(tab.sel[0], tab.sel[1]);
      ta.scrollTop = tab.scroll[0]; ta.scrollLeft = tab.scroll[1];
      syncScroll();
      ta.focus({ preventScroll: true });
      renderStatus();
    }

    // testo colorato e numeri di riga allineati alla textarea
    let paintQueued = false;
    function paint() {
      if (!editor) return;
      const { tab, code, gutter } = editor;
      code.innerHTML = `${highlighted(tab)}\n`;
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
      const { ta, hl, gutter } = editor;
      hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft;
      gutter.scrollTop = ta.scrollTop;
    }

    function changed() {
      const { ta, tab } = editor;
      const wasDirty = dirty(tab);
      tab.content = ta.value;
      queuePaint();
      if (dirty(tab) !== wasDirty) { renderTabs(); renderTree(); }
      renderStatus();
    }
    // modifica che resta nella cronologia di annulla del browser
    function insertText(text) {
      const { ta } = editor;
      if (!document.execCommand('insertText', false, text)) ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
      changed();
    }

    $(ctx.root, 'body').addEventListener('input', e => { if (editor && e.target === editor.ta) changed(); });
    $(ctx.root, 'body').addEventListener('scroll', e => { if (editor && e.target === editor.ta) syncScroll(); }, true);
    $(ctx.root, 'body').addEventListener('keyup', e => { if (editor && e.target === editor.ta) renderStatus(); });
    $(ctx.root, 'body').addEventListener('click', e => { if (editor && e.target === editor.ta) renderStatus(); });
    $(ctx.root, 'body').addEventListener('keydown', e => {
      if (!editor || e.target !== editor.ta) return;
      const { ta, tab } = editor;
      if (ta.readOnly) return;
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
      // a capo con lo stesso rientro della riga
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing) {
        const { selectionStart: s, value } = ta;
        const lineStart = value.lastIndexOf('\n', s - 1) + 1;
        const lead = /^[ \t]*/.exec(value.slice(lineStart, s))[0];
        if (!lead) return;
        e.preventDefault();
        insertText(`\n${lead}`);
      }
    });

    // Ctrl/⌘+S: salva il file mostrato (solo con il pannello visibile)
    const onKey = e => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's' || e.altKey || !ctx.isActive()) return;
      if (!tabs[current] || tabs[current].kind !== 'text') return;
      e.preventDefault();
      save(tabs[current]);
    };
    document.addEventListener('keydown', onKey);
    // pagina chiusa con modifiche non salvate: il browser chiede conferma
    const onUnload = e => { if (tabs.some(dirty)) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onUnload);

    async function save(tab, force = false) {
      if (tab.saving || !tab.writable) return;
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
          if (confirm(t('editor.confirmOverwrite', { file: baseName(tab.path) }))) return save(tab, true);
          return;
        }
        toast(e.message, 'error');
        return;
      }
      tab.saving = false;
      renderTabs(); renderTree(); renderStatus();
    }
    async function reloadFromDisk(tab) {
      if (dirty(tab) && !confirm(t('editor.confirmReload', { file: baseName(tab.path) }))) return;
      keepEditorState();
      tab.kind = 'loading';
      if (tabs[current] === tab) renderEditor();
      await loadInto(tab);
      renderTree();
    }

    // ---- diff con l'ultimo commit (quello che c'è nell'editor, anche non salvato) ----

    function toggleDiff(tab) {
      keepEditorState();
      tab.view = tab.view === 'diff' ? 'code' : 'diff';
      renderEditor();
    }
    async function renderDiff(tab) {
      const body = $(ctx.root, 'body');
      body.innerHTML = `<div class="ed-msg">${esc(t('diff.loading'))}</div>`;
      let head;
      try { head = await api.head(tab.path); }
      catch (e) { if (e.vault) return; head = { error: e.message }; }
      if (tabs[current] !== tab || tab.view !== 'diff') return;
      const msg = text => { body.innerHTML = `<div class="ed-msg">${esc(text)}</div>`; };
      if (head.error) return msg(head.error);
      if (head.binary || head.tooLarge) return msg(t('diff.unavailable'));
      // file nuovo: tutto aggiunto (senza l'ultima riga vuota dopo l'a capo finale)
      const ops = head.tracked ? diffLines(head.content, tab.content)
        : tab.content.replace(/\n$/, '').split('\n').map((text, i) => ({ op: 'add', a: null, b: i + 1, text }));
      if (!ops) return msg(t('diff.tooMany'));
      const changes = ops.filter(o => o.op !== 'eq');
      if (!changes.length) return msg(t('diff.none'));
      const added = changes.filter(o => o.op === 'add').length, removed = changes.length - added;
      const line = o => `<div class="ed-dl ed-dl-${o.op}"><span class="ed-dn">${o.a ?? ''}</span><span class="ed-dn">${o.b ?? ''}</span><span class="ed-ds">${o.op === 'add' ? '+' : o.op === 'rem' ? '−' : ''}</span><span class="ed-dt">${esc(o.text) || ' '}</span></div>`;
      body.innerHTML = `<div class="ed-diff">
          <div class="ed-diff-head">${esc(head.tracked ? t('diff.vsHead') : t('diff.untracked'))}
            <span class="ed-diff-add">+${fmt.number(added)}</span> <span class="ed-diff-del">−${fmt.number(removed)}</span></div>
          ${diffHunks(ops).map(part => part.skip
            ? `<div class="ed-dl ed-dl-skip"><span class="ed-dn"></span><span class="ed-dn"></span><span class="ed-ds"></span><span class="ed-dt">${esc(t('diff.same', { count: fmt.number(part.skip) }))}</span></div>`
            : part.lines.map(line).join('')).join('')}
        </div>`;
    }

    function renderStatus() {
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
        ${gitInfo?.repo ? `<button class="btn btn-ghost btn-sm ${tab.view === 'diff' ? 'active' : ''}" data-ed="diff" title="${esc(t(tab.view === 'diff' ? 'diff.backTitle' : 'diff.title'))}">${icon(tab.view === 'diff' ? 'file-code' : 'git-compare')} ${esc(t(tab.view === 'diff' ? 'diff.back' : 'diff.button'))}</button>` : ''}
        <button class="btn btn-ghost btn-sm" data-ed="reload" title="${esc(t('editor.reloadFromDisk'))}" aria-label="${esc(t('editor.reloadFromDisk'))}">${icon('rotate-ccw')}</button>
        <button class="btn btn-primary btn-sm" data-ed="save" title="${esc(t('editor.saveTitle'))}" ${tab.writable && dirty(tab) ? '' : 'disabled'}>${icon('save')} ${esc(t('editor.save'))}</button>`;
    }
    $(ctx.root, 'status').addEventListener('click', e => {
      const a = e.target.closest('[data-ed]')?.dataset.ed;
      const tab = tabs[current];
      if (!tab) return;
      if (a === 'save') save(tab);
      else if (a === 'reload') reloadFromDisk(tab);
      else if (a === 'diff') toggleDiff(tab);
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
    this.hide = keepEditorState;
    this.refresh = () => reloadTree();
    // aperta da un'altra estensione: { project, path? }
    this.focus = async params => {
      if (params?.project && params.project !== projectId && projects.some(p => p.id === params.project)) await selectProject(params.project);
      if (params?.path && typeof params.path === 'string') openFile(params.path);
    };
    this.languageChanged = () => { keepEditorState(); renderTree(); renderTabs(); renderEditor(); };
    this.unmount = () => {
      clearInterval(gitTimer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
    };
    void hljsReady;
  },
};
