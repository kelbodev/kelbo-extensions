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
      create: body => guarded(() => ctx.api.post(`/projects/${encodeURIComponent(projectId)}/entries`, body), true),
      rename: body => guarded(() => ctx.api.post(`/projects/${encodeURIComponent(projectId)}/rename`, body), true),
      remove: file => guarded(() => ctx.api.del(`/projects/${encodeURIComponent(projectId)}/entries?path=${encodeURIComponent(file)}`), true),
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
      dirs.clear(); expanded.clear(); targetDir = '';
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
    function askName(title, value, okLabel) {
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
          `<form id="ed-name-form" class="ed-name-form"><input class="form-input" name="name" value="${esc(value)}" spellcheck="false" autocomplete="off" maxlength="1024" aria-label="${esc(title)}"></form>`,
          `<button class="btn btn-ghost" onclick="UI.closeModal()">${esc(ctx.ui.t('core.action.cancel'))}</button>
           <button class="btn btn-primary" type="submit" form="ed-name-form">${esc(okLabel)}</button>`);
        setTimeout(() => {
          const input = document.querySelector('#ed-name-form input');
          if (!input) return;
          input.focus();
          // nome selezionato senza l'estensione, come nei file manager
          const dot = value.lastIndexOf('.');
          input.setSelectionRange(0, dot > 0 && !value.includes('/', dot) ? dot : value.length);
        }, 0);
      });
    }

    // Scelta in una finestra di Kelbo: id del pulsante premuto, null se annullata (✕, Esc, Annulla)
    function askChoice(title, paragraphs, buttons) {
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
          [].concat(paragraphs).filter(Boolean).map(p => `<p class="ed-dialog-text">${esc(p)}</p>`).join(''),
          `<button class="btn btn-ghost" onclick="UI.closeModal()">${esc(ctx.ui.t('core.action.cancel'))}</button>
           ${buttons.map(b => `<button class="btn ${b.cls || 'btn-ghost'}" data-ed-choice="${esc(b.id)}">${b.icon ? `${icon(b.icon)} ` : ''}${esc(b.label)}</button>`).join('')}`);
        // Invio sceglie il pulsante principale (l'ultimo)
        setTimeout(() => { const all = document.querySelectorAll('[data-ed-choice]'); all[all.length - 1]?.focus(); }, 0);
      });
    }

    async function reloadDirs(...list) {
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

    async function openFile(file) {
      const i = tabs.findIndex(x => x.path === file);
      if (i >= 0) { activate(i); return; }
      const tab = { path: file, kind: 'loading', lang: languageOf(file), scroll: [0, 0], sel: [0, 0] };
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
        ${canDiff(tab.path) ? `<button class="btn btn-ghost btn-sm" data-ed="diff" title="${esc(t('diff.title'))}">${icon('git-compare')} ${esc(t('diff.button'))}</button>` : ''}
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
