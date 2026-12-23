// Language server dei file dell'editor (capability "language-server", vedi LSP.md): un processo
// per progetto e provider, avviato al primo file aperto che lo riguarda e fermato dopo un po' che
// nessuno lo usa. Qui il protocollo (JSON-RPC su stdio, Content-Length), il testo dei file
// aperti tenuto allineato a quello dell'editor (anche non salvato) e le richieste ammesse dal
// frontend, con i percorsi sempre relativi al progetto e controllati come nel resto dell'editor.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL, fileURLToPath } = require('url');

const CAPABILITY = 'language-server';
const INIT_TIMEOUT = 60000;        // avvio e initialize
const REQUEST_TIMEOUT = 20000;
const IDLE_STOP = 15 * 60 * 1000;  // fermo dopo un quarto d'ora senza richieste
const UNAVAILABLE_TTL = 30000;     // "non disponibile" ricordato per un po', poi si richiede al provider
const CRASH_WINDOW = 3 * 60 * 1000, CRASH_MAX = 3;
const MAX_DIAG = 500, MAX_REFS = 1000, MAX_LOG = 40;
const LOCALE_RE = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/;
const WIN = process.platform === 'win32';

// linguaggio LSP dall'estensione del file, se il provider non lo dice
const LANGUAGE_IDS = {
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescriptreact',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascriptreact',
  '.html': 'html', '.htm': 'html', '.vue': 'vue', '.svelte': 'svelte', '.php': 'php', '.phtml': 'php',
  '.css': 'css', '.scss': 'scss', '.less': 'less', '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml',
  '.py': 'python', '.go': 'go', '.rs': 'rust', '.java': 'java', '.cs': 'csharp', '.rb': 'ruby',
};

// richieste che il frontend può fare, con i parametri ammessi
const POSITION_METHODS = new Set(['textDocument/completion', 'textDocument/hover', 'textDocument/signatureHelp', 'textDocument/definition', 'textDocument/typeDefinition', 'textDocument/references', 'textDocument/prepareRename', 'textDocument/rename']);
const METHODS = new Set([...POSITION_METHODS, 'completionItem/resolve', 'textDocument/inlayHint', 'textDocument/documentSymbol', 'textDocument/codeAction', 'codeAction/resolve', 'workspace/executeCommand']);
const CODE_ACTION_KINDS = ['', 'quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'refactor.move', 'source', 'source.organizeImports', 'source.fixAll'];
const MAX_SYMBOLS = 5000;
const MAX_HINTS = 2000;

function createLsp(ctx, { project, resolve, maxFile }) {
  const servers = new Map();       // "<progetto>|<estensione>/<id>" → server
  const unavailable = new Map();   // stessa chiave → { at, reason }
  const crashes = new Map();       // stessa chiave → [istanti]
  const subscribers = new Map();   // progetto → Set(send)

  const idle = setInterval(() => {
    const now = Date.now();
    for (const s of servers.values()) if (now - s.lastUse > IDLE_STOP) stop(s, 'idle');
  }, 60000);
  idle.unref?.();

  const extOf = file => path.extname(file).toLowerCase();
  // provider per l'estensione del file e, se lo dicono (applies), per il progetto: un provider che
  // non riguarda il progetto (es. Angular senza angular.json) non compare nemmeno come non disponibile
  const appliesTo = (p, root, file) => {
    if (typeof p.impl.applies !== 'function' || !root) return true;
    try { return p.impl.applies({ root, file }) !== false; } catch { return true; }
  };
  const providersFor = (file, root) => ctx.providers(CAPABILITY).filter(p => Array.isArray(p.impl?.extensions) && p.impl.extensions.map(x => String(x).toLowerCase()).includes(extOf(file)) && appliesTo(p, root, root ? path.resolve(root, file) : file));
  const keyOf = (projectId, p) => `${projectId}|${p.extension}/${p.id}`;
  const sameFile = (a, b) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
  const inside = (root, abs) => sameFile(abs, root) || (WIN ? abs.toLowerCase().startsWith(root.toLowerCase() + path.sep) : abs.startsWith(root + path.sep));

  // URI del server → { path } dentro il progetto o { outside } (percorso assoluto)
  function fromUri(root, uri) {
    let abs;
    try { abs = fileURLToPath(uri); } catch { return { outside: String(uri) }; }
    let real = abs;
    try { real = fs.realpathSync(abs); } catch { /* file nuovo o sparito: com'è */ }
    for (const p of [abs, real]) if (inside(root, p)) return { path: path.relative(root, p).split(path.sep).join('/') };
    return { outside: abs };
  }
  const toUri = abs => pathToFileURL(abs).href;

  function publish(projectId, type, data) {
    for (const send of subscribers.get(projectId) || []) send(type, data);
  }
  const serverInfo = s => ({
    key: s.key, title: s.title, state: s.state, error: s.error || null, progress: progressOf(s),
    capabilities: s.caps ? capabilitiesOf(s.caps) : null,
  });
  function setState(s, state, error = null) {
    s.state = state; s.error = error;
    publish(s.projectId, 'state', serverInfo(s));
  }

  // ---- processo e protocollo ----

  function startServer(projectId, root, prov, file, locale) {
    const key = keyOf(projectId, prov);
    const s = {
      key, projectId, root, title: titleOf(prov.title), provider: { extension: prov.extension, id: prov.id },
      state: 'starting', error: null, caps: null, proc: null, nextId: 1, pending: new Map(),
      docs: new Map(), diagnostics: new Map(), rawDiagnostics: new Map(), edits: null, settings: {}, log: [], lastUse: Date.now(), stopping: false,
    };
    servers.set(key, s);
    s.ready = (async () => {
      const spec = await prov.impl.start({ root, file, project: projectId });
      if (!spec || spec.unavailable) {
        servers.delete(key);
        unavailable.set(key, { at: Date.now(), reason: reasonOf(spec?.unavailable) });
        return false;
      }
      const cmd = checkSpec(spec);
      s.settings = spec.settings && typeof spec.settings === 'object' ? spec.settings : {};
      const env = { ...process.env, ...cmd.env };
      const proc = spawn(cmd.command, cmd.args, { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      s.proc = proc;
      let buf = Buffer.alloc(0);
      proc.stdout.on('data', d => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          const head = buf.indexOf('\r\n\r\n');
          if (head < 0) return;
          const m = /content-length:\s*(\d+)/i.exec(buf.slice(0, head).toString('ascii'));
          if (!m) { buf = buf.slice(head + 4); continue; }
          const len = Number(m[1]);
          if (buf.length < head + 4 + len) return;
          const body = buf.slice(head + 4, head + 4 + len).toString('utf8');
          buf = buf.slice(head + 4 + len);
          let msg;
          try { msg = JSON.parse(body); } catch { continue; }
          onMessage(s, msg);
        }
      });
      proc.stderr.setEncoding('utf8').on('data', d => addLog(s, d));
      proc.stdin.on('error', () => {});
      proc.on('error', e => exited(s, null, e.message));
      proc.on('exit', code => exited(s, code));
      const init = await request(s, 'initialize', {
        processId: process.pid,
        clientInfo: { name: 'Kelbo editor' },
        locale: LOCALE_RE.test(locale || '') ? locale : undefined,
        rootUri: toUri(root), rootPath: root,
        workspaceFolders: [{ uri: toUri(root), name: path.basename(root) }],
        initializationOptions: spec.initializationOptions ?? undefined,
        capabilities: CLIENT_CAPABILITIES,
      }, INIT_TIMEOUT);
      s.caps = init?.capabilities || {};
      notify(s, 'initialized', {});
      if (Object.keys(s.settings).length) notify(s, 'workspace/didChangeConfiguration', { settings: s.settings });
      setState(s, 'ready');
      return true;
    })().catch(e => {
      setState(s, 'error', reasonOf(e) || { error: String(e) });
      kill(s);
      return false;
    });
    return s;
  }

  // il comando dal provider: un eseguibile con percorso assoluto, argomenti e variabili come stringhe
  function checkSpec(spec) {
    const bad = what => { throw new Error(`language server: ${what}`); };
    const { command, args = [], env = {} } = spec;
    if (typeof command !== 'string' || !path.isAbsolute(command) || command.includes('\0')) bad('command must be an absolute path');
    if (!fs.existsSync(command)) bad(`${command} not found`);
    if (!Array.isArray(args) || args.length > 100 || args.some(a => typeof a !== 'string' || a.length > 4096 || a.includes('\0'))) bad('bad args');
    if (!env || typeof env !== 'object' || Object.entries(env).some(([k, v]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string' || v.includes('\0'))) bad('bad env');
    return { command, args, env };
  }

  function addLog(s, text) {
    s.log.push(...String(text).split('\n').filter(Boolean));
    if (s.log.length > MAX_LOG) s.log.splice(0, s.log.length - MAX_LOG);
  }

  function write(s, msg) {
    if (!s.proc || s.proc.exitCode !== null || s.proc.stdin.destroyed) return false;
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');
    s.proc.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]));
    return true;
  }
  const notify = (s, method, params) => write(s, { method, params });
  function request(s, method, params, timeout = REQUEST_TIMEOUT) {
    return new Promise((ok, fail) => {
      const id = s.nextId++;
      const timer = setTimeout(() => { s.pending.delete(id); notify(s, '$/cancelRequest', { id }); fail(Object.assign(new Error(`${method}: timeout`), { timeout: true })); }, timeout);
      s.pending.set(id, { ok: v => { clearTimeout(timer); ok(v); }, fail: e => { clearTimeout(timer); fail(e); } });
      if (!write(s, { id, method, params })) { s.pending.delete(id); clearTimeout(timer); fail(new Error('language server not running')); }
    });
  }

  function onMessage(s, msg) {
    if (msg.id !== undefined && msg.method === undefined) { // risposta
      const p = s.pending.get(msg.id);
      if (!p) return;
      s.pending.delete(msg.id);
      if (msg.error) p.fail(Object.assign(new Error(msg.error.message || 'error'), { lsp: msg.error }));
      else p.ok(msg.result ?? null);
      return;
    }
    if (msg.id !== undefined) { write(s, { id: msg.id, ...serverRequest(s, msg.method, msg.params) }); return; }
    if (msg.method === 'textDocument/publishDiagnostics') {
      const where = fromUri(s.root, msg.params?.uri);
      if (where.path) setDiagnostics(s, where.path, msg.params.diagnostics);
    } else if (msg.method === 'window/showMessage') {
      notifyUser(s, msg.params);
    } else if (msg.method === '$/progress') {
      onProgress(s, msg.params?.token, msg.params?.value);
    } else if (msg.method === 'indexingStarted') { // Intelephense: indicizzazione del progetto
      onProgress(s, '$indexing', { kind: 'begin', title: 'indexing' });
    } else if (msg.method === 'indexingEnded') {
      onProgress(s, '$indexing', { kind: 'end' });
    } else if (msg.method === 'angular/projectLoadingStart') { // Angular: caricamento del progetto
      onProgress(s, '$angular', { kind: 'begin', title: 'Angular project loading' });
    } else if (msg.method === 'angular/projectLoadingFinish') {
      onProgress(s, '$angular', { kind: 'end' });
    } else if (msg.method === 'window/logMessage') {
      if ((msg.params?.type || 4) <= 2) addLog(s, msg.params?.message || '');
    }
  }

  // Lavoro in corso del server ($/progress: indicizzazione, analisi del progetto…): il più recente,
  // al frontend al massimo ogni 400 ms; finché c'è, errori e definizioni possono mancare
  function onProgress(s, token, value) {
    if ((typeof token !== 'string' && typeof token !== 'number') || !value || typeof value !== 'object') return;
    if (!s.progress) s.progress = new Map();
    const key = String(token);
    const text = v => (typeof v === 'string' ? v.slice(0, 200) : undefined);
    if (value.kind === 'end') s.progress.delete(key);
    else {
      const prev = s.progress.get(key) || {};
      const pct = Number(value.percentage);
      s.progress.set(key, {
        title: text(value.title) ?? prev.title ?? '',
        message: text(value.message) ?? prev.message ?? '',
        percentage: Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : prev.percentage ?? null,
      });
    }
    const flush = () => {
      s.progressTimer = null;
      publish(s.projectId, 'progress', { key: s.key, progress: progressOf(s) });
    };
    if (value.kind === 'end' || value.kind === 'begin') { clearTimeout(s.progressTimer); flush(); return; }
    if (!s.progressTimer) s.progressTimer = setTimeout(flush, 400);
  }
  function progressOf(s) {
    if (!s.progress?.size || s.state !== 'ready') return null;
    return [...s.progress.values()].pop();
  }

  // messaggi del server per l'utente (window/showMessage, showMessageRequest): all'editor, che li
  // mostra; gli errori e gli avvisi anche nel log del server. Uguali e ravvicinati: uno solo
  function notifyUser(s, params) {
    const message = String(params?.message || '').slice(0, 2000);
    if (!message) return;
    const type = [1, 2, 3, 4].includes(params?.type) ? params.type : 3;
    if (type <= 2) addLog(s, message);
    const now = Date.now();
    if (s.lastNotice?.message === message && now - s.lastNotice.at < 30000) return;
    s.lastNotice = { message, at: now };
    publish(s.projectId, 'message', { server: s.key, title: s.title, type, message });
  }

  function setDiagnostics(s, rel, diagnostics) {
    const list = (Array.isArray(diagnostics) ? diagnostics : []).slice(0, MAX_DIAG).map(d => ({
      range: d.range, severity: d.severity || 1, message: String(d.message || '').slice(0, 4000),
      code: d.code ?? null, source: d.source || null,
    }));
    if (list.length) s.diagnostics.set(rel, list); else s.diagnostics.delete(rel);
    // così come le ha mandate il server (con data, codeDescription…): il contesto delle azioni sul codice
    const raw = (Array.isArray(diagnostics) ? diagnostics : []).slice(0, MAX_DIAG);
    if (raw.length) s.rawDiagnostics.set(rel, raw); else s.rawDiagnostics.delete(rel);
    publish(s.projectId, 'diagnostics', { server: s.key, path: rel, diagnostics: list });
  }
  // server che dà i problemi a richiesta (textDocument/diagnostic, es. TypeScript 7): chiesti per
  // tutti i file aperti poco dopo ogni modifica (un file cambiato può cambiare i problemi degli altri)
  function schedulePull(s) {
    if (!s.caps?.diagnosticProvider) return;
    clearTimeout(s.pullTimer);
    s.pullTimer = setTimeout(() => pullAll(s), 350);
  }
  async function pullAll(s) {
    if (s.state !== 'ready') return;
    const identifier = typeof s.caps.diagnosticProvider === 'object' ? s.caps.diagnosticProvider.identifier : undefined;
    await Promise.all([...s.docs].map(async ([rel, doc]) => {
      let r;
      try { r = await request(s, 'textDocument/diagnostic', { textDocument: { uri: toUri(path.join(s.root, ...rel.split('/'))) }, ...(identifier ? { identifier } : {}), ...(doc.resultId ? { previousResultId: doc.resultId } : {}) }); }
      catch { return; }
      if (!r || s.docs.get(rel) !== doc) return;
      if (r.resultId) doc.resultId = r.resultId;
      if (r.kind !== 'unchanged') setDiagnostics(s, rel, r.items);
    }));
  }

  // richieste del server al client
  function serverRequest(s, method, params) {
    if (method === 'workspace/diagnostic/refresh') { schedulePull(s); return { result: null }; }
    if (method === 'workspace/configuration') {
      return { result: (params?.items || []).map(it => (it.section ? String(it.section).split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), s.settings) ?? null : s.settings)) };
    }
    // modifiche chieste dal server mentre esegue un comando (es. organizza gli import): raccolte e
    // rimandate all'editor con la risposta del comando, che le applica nelle schede da salvare
    if (method === 'workspace/applyEdit') {
      if (!s.edits) return { result: { applied: false, failureReason: 'no command running' } };
      const e = workspaceEdit(s.root, params?.edit);
      if (e.unsupported) { s.editsRefused = true; return { result: { applied: false, failureReason: 'file operations are not supported' } }; }
      s.edits.push(e);
      return { result: { applied: true } };
    }
    if (method === 'workspace/workspaceFolders') return { result: [{ uri: toUri(s.root), name: path.basename(s.root) }] };
    if (method === 'window/showMessageRequest') { notifyUser(s, params); return { result: null }; }
    if (['client/registerCapability', 'client/unregisterCapability', 'window/workDoneProgress/create', 'workspace/semanticTokens/refresh', 'workspace/inlayHint/refresh', 'workspace/codeLens/refresh',
      // typescript-language-server dopo un'estrazione: rinominare subito il nuovo nome (lo si fa con F2)
      '_typescript.rename'].includes(method)) return { result: null };
    return { error: { code: -32601, message: `${method} not supported` } };
  }

  function exited(s, code, error) {
    if (s.exited) return;
    s.exited = true;
    clearTimeout(s.pullTimer);
    clearTimeout(s.progressTimer); s.progressTimer = null; s.progress?.clear();
    for (const p of s.pending.values()) p.fail(new Error('language server stopped'));
    s.pending.clear();
    if (servers.get(s.key) === s) servers.delete(s.key);
    for (const rel of s.diagnostics.keys()) publish(s.projectId, 'diagnostics', { server: s.key, path: rel, diagnostics: [] });
    if (s.stopping) { setState(s, 'stopped'); return; }
    const list = (crashes.get(s.key) || []).filter(t => Date.now() - t < CRASH_WINDOW);
    list.push(Date.now());
    crashes.set(s.key, list);
    const last = s.log.slice(-6).join('\n');
    setState(s, 'error', { error: (error || `exit ${code}${last ? `: ${last}` : ''}`).slice(0, 2000) });
  }
  function kill(s) {
    if (!s.proc || s.proc.exitCode !== null) return;
    try { s.proc.kill(); } catch { /* già finito */ }
  }
  function stop(s, why = 'stop') {
    if (s.stopping) return;
    s.stopping = true;
    servers.delete(s.key);
    const done = setTimeout(() => kill(s), 2000);
    done.unref?.();
    if (s.state === 'ready') request(s, 'shutdown', null, 2000).then(() => notify(s, 'exit', null)).catch(() => kill(s));
    else kill(s);
    if (why === 'idle') addLog(s, 'stopped after inactivity');
  }

  // server del progetto per un file: avviati (o in avvio) e non disponibili, con il motivo
  async function serversFor(projectId, root, rel, locale) {
    const out = [];
    for (const prov of providersFor(rel, root)) {
      const key = keyOf(projectId, prov);
      let s = servers.get(key);
      if (!s) {
        const u = unavailable.get(key);
        if (u && Date.now() - u.at < UNAVAILABLE_TTL) { out.push({ key, title: titleOf(prov.title), state: 'unavailable', error: u.reason }); continue; }
        const recent = (crashes.get(key) || []).filter(t => Date.now() - t < CRASH_WINDOW);
        if (recent.length >= CRASH_MAX) { out.push({ key, title: titleOf(prov.title), state: 'error', error: null, crashed: true }); continue; }
        s = startServer(projectId, root, prov, path.join(root, ...rel.split('/')), locale);
      }
      const ok = await s.ready;
      if (!ok) {
        const u = unavailable.get(key);
        out.push(u ? { key, title: titleOf(prov.title), state: 'unavailable', error: u.reason } : serverInfo(s));
        continue;
      }
      out.push(s);
    }
    return out;
  }

  // ---- route ----

  const projectRoot = id => {
    const p = project(id);
    return { p, root: resolve(p, '').root };
  };
  const checkContent = content => {
    if (typeof content !== 'string') throw ctx.error(400, 'bad_content');
    if (Buffer.byteLength(content) > maxFile) throw ctx.error(413, 'too_large', { limit: maxFile });
  };
  const languageIdOf = (s, prov, abs) => {
    try { const v = prov?.impl?.languageId?.(abs); if (typeof v === 'string' && v) return v; } catch { /* sotto */ }
    return LANGUAGE_IDS[extOf(abs)] || 'plaintext';
  };
  const providerOf = s => ctx.providers(CAPABILITY).find(p => p.extension === s.provider.extension && p.id === s.provider.id);

  // POST { path, content, locale? }: file aperto (o riaperto) nei server che lo riguardano
  async function open(req, res) {
    const { p, root } = projectRoot(req.params.id);
    const { path: rel0, content, locale } = req.body || {};
    checkContent(content);
    const r = resolve(p, rel0);
    const list = await serversFor(req.params.id, root, r.rel, locale);
    const servers_ = [], diagnostics = [];
    for (const s of list) {
      if (!s.proc) { servers_.push(s); continue; }
      s.lastUse = Date.now();
      const uri = toUri(path.join(root, ...r.rel.split('/')));
      const doc = s.docs.get(r.rel);
      if (doc) {
        doc.version++;
        notify(s, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text: content }] });
      } else {
        s.docs.set(r.rel, { version: 1 });
        notify(s, 'textDocument/didOpen', { textDocument: { uri, languageId: languageIdOf(s, providerOf(s), r.real), version: 1, text: content } });
      }
      schedulePull(s);
      servers_.push(serverInfo(s));
      const d = s.diagnostics.get(r.rel);
      if (d) diagnostics.push({ server: s.key, diagnostics: d });
    }
    res.json({ servers: servers_, diagnostics });
  }

  // POST { path, content }: testo cambiato nell'editor
  async function change(req, res) {
    const { p, root } = projectRoot(req.params.id);
    const { path: rel0, content } = req.body || {};
    checkContent(content);
    const r = resolve(p, rel0);
    let sent = 0;
    for (const s of servers.values()) {
      if (s.projectId !== req.params.id || s.state !== 'ready') continue;
      const doc = s.docs.get(r.rel);
      if (!doc) continue;
      s.lastUse = Date.now();
      doc.version++;
      notify(s, 'textDocument/didChange', { textDocument: { uri: toUri(path.join(root, ...r.rel.split('/'))), version: doc.version }, contentChanges: [{ text: content }] });
      schedulePull(s);
      sent++;
    }
    res.json({ sent });
  }

  // POST { path }: scheda chiusa (o file rinominato): via dai server
  async function close(req, res) {
    const { root } = projectRoot(req.params.id);
    const rel = typeof req.body?.path === 'string' ? req.body.path.split(/[\\/]+/).filter(Boolean).join('/') : '';
    if (!rel || rel.split('/').some(x => x === '..' || x === '.')) throw ctx.error(400, 'bad_path');
    for (const s of servers.values()) {
      if (s.projectId !== req.params.id || !s.docs.has(rel)) continue;
      s.docs.delete(rel);
      notify(s, 'textDocument/didClose', { textDocument: { uri: toUri(path.join(root, ...rel.split('/'))) } });
    }
    res.json({ ok: true });
  }

  // POST { server, path, method, params }: una delle richieste ammesse, con il risultato in percorsi
  // del progetto
  async function call(req, res) {
    const { p, root } = projectRoot(req.params.id);
    const { server: key, path: rel0, method, params = {} } = req.body || {};
    if (!METHODS.has(method)) throw ctx.error(400, 'lsp_method', { method: String(method).slice(0, 80) });
    const s = servers.get(String(key));
    if (!s || s.projectId !== req.params.id || s.state !== 'ready') throw ctx.error(409, 'lsp_not_running');
    const r = resolve(p, rel0);
    s.lastUse = Date.now();
    const uri = toUri(path.join(root, ...r.rel.split('/')));
    let out;
    if (method === 'completionItem/resolve') {
      if (!params || typeof params !== 'object' || JSON.stringify(params).length > 200000) throw ctx.error(400, 'lsp_params');
      out = params;
    } else if (method === 'textDocument/documentSymbol') {
      out = { textDocument: { uri } };
    } else if (method === 'textDocument/codeAction') {
      const okPos = q => q && Number.isInteger(q.line) && Number.isInteger(q.character) && q.line >= 0 && q.character >= 0;
      const rg = params.range;
      if (!rg || !okPos(rg.start) || !okPos(rg.end)) throw ctx.error(400, 'lsp_params');
      const range = { start: { line: rg.start.line, character: rg.start.character }, end: { line: rg.end.line, character: rg.end.character } };
      // i problemi del server che toccano le righe dell'intervallo, così come li ha mandati
      const diagnostics = (s.rawDiagnostics.get(r.rel) || []).filter(d => d?.range && d.range.start.line <= range.end.line && d.range.end.line >= range.start.line).slice(0, 50);
      const only = Array.isArray(params.only) ? params.only.filter(k => CODE_ACTION_KINDS.includes(k)) : null;
      out = { textDocument: { uri }, range, context: { diagnostics, triggerKind: params.triggerKind === 2 ? 2 : 1, ...(only?.length ? { only } : {}) } };
    } else if (method === 'codeAction/resolve') {
      if (!params || typeof params !== 'object' || typeof params.title !== 'string' || JSON.stringify(params).length > 200000) throw ctx.error(400, 'lsp_params');
      out = params;
    } else if (method === 'workspace/executeCommand') {
      // solo i comandi che il server dichiara (o che ha appena proposto in un'azione)
      const allowed = new Set([...(s.caps?.executeCommandProvider?.commands || []), ...(s.offered || [])]);
      if (typeof params.command !== 'string' || !allowed.has(params.command)) throw ctx.error(400, 'lsp_command', { command: String(params.command).slice(0, 80) });
      if (params.arguments !== undefined && (!Array.isArray(params.arguments) || JSON.stringify(params.arguments).length > 200000)) throw ctx.error(400, 'lsp_params');
      out = { command: params.command, ...(params.arguments ? { arguments: params.arguments } : {}) };
    } else if (method === 'textDocument/inlayHint') {
      const okPos = q => q && Number.isInteger(q.line) && Number.isInteger(q.character) && q.line >= 0 && q.character >= 0;
      const rg = params.range;
      if (!rg || !okPos(rg.start) || !okPos(rg.end)) throw ctx.error(400, 'lsp_params');
      out = { textDocument: { uri }, range: { start: { line: rg.start.line, character: rg.start.character }, end: { line: rg.end.line, character: rg.end.character } } };
    } else {
      const pos = params.position;
      if (!pos || !Number.isInteger(pos.line) || !Number.isInteger(pos.character) || pos.line < 0 || pos.character < 0) throw ctx.error(400, 'lsp_params');
      out = { textDocument: { uri }, position: { line: pos.line, character: pos.character } };
      if (method === 'textDocument/completion' && params.context) out.context = { triggerKind: Number(params.context.triggerKind) || 1, ...(typeof params.context.triggerCharacter === 'string' ? { triggerCharacter: params.context.triggerCharacter.slice(0, 4) } : {}) };
      if (method === 'textDocument/references') out.context = { includeDeclaration: params.context?.includeDeclaration !== false };
      if (method === 'textDocument/signatureHelp' && params.context) out.context = { triggerKind: Number(params.context.triggerKind) || 1, isRetrigger: !!params.context.isRetrigger, ...(typeof params.context.triggerCharacter === 'string' ? { triggerCharacter: params.context.triggerCharacter.slice(0, 4) } : {}) };
      if (method === 'textDocument/rename') {
        if (typeof params.newName !== 'string' || !params.newName || params.newName.length > 500) throw ctx.error(400, 'lsp_params');
        out.newName = params.newName;
      }
    }
    let result;
    if (method === 'workspace/executeCommand') {
      if (s.edits) throw ctx.error(429, 'lsp_busy');
      s.edits = []; s.editsRefused = false;
      try { result = await request(s, method, out); }
      catch (e) { throw ctx.error(e.timeout ? 504 : 502, 'lsp_failed', { error: e.message }); }
      finally { result = { result: result ?? null, edits: s.edits || [], ...(s.editsRefused ? { unsupported: true } : {}) }; s.edits = null; }
      return res.json({ result });
    }
    try { result = await request(s, method, out); }
    catch (e) { throw ctx.error(e.timeout ? 504 : 502, 'lsp_failed', { error: e.message }); }
    if (['textDocument/definition', 'textDocument/typeDefinition', 'textDocument/references'].includes(method)) result = locations(s.root, result, method === 'textDocument/references');
    else if (method === 'textDocument/rename') result = workspaceEdit(s.root, result);
    else if (method === 'textDocument/inlayHint') result = inlayHints(result);
    else if (method === 'textDocument/documentSymbol') result = symbols(result, uri);
    else if (method === 'textDocument/codeAction') result = codeActions(s, result);
    else if (method === 'codeAction/resolve') result = codeActions(s, [result])[0] || null;
    res.json({ result });
  }

  // Location | Location[] | LocationLink[] → [{ path | outside, range, text? }]
  function locations(root, result, withText) {
    const list = (Array.isArray(result) ? result : result ? [result] : []).slice(0, MAX_REFS);
    const files = new Map();
    const lineOf = (rel, n) => {
      if (!files.has(rel)) { try { files.set(rel, fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8').split('\n')); } catch { files.set(rel, []); } }
      return (files.get(rel)[n] || '').replace(/\r$/, '').slice(0, 300);
    };
    return list.map(l => {
      const uri = l.targetUri || l.uri;
      const range = l.targetSelectionRange || l.targetRange || l.range;
      const where = fromUri(root, uri);
      const out = { ...where, range };
      if (withText && where.path && range) out.text = lineOf(where.path, range.start.line);
      return out;
    });
  }
  // DocumentSymbol[] (ad albero) o SymbolInformation[] (piatti, con containerName) →
  // [{ name, detail, kind, range, at, children }]: at è dove si va cliccando
  function symbols(result, uri) {
    let budget = MAX_SYMBOLS;
    const list = Array.isArray(result) ? result : [];
    const conv = d => ({
      name: String(d.name ?? '').slice(0, 200), detail: d.detail ? String(d.detail).slice(0, 200) : '',
      kind: Number(d.kind) || 0, range: d.range, at: (d.selectionRange || d.range).start, children: [],
    });
    const ok = d => d && typeof d.name === 'string' && (d.range || d.location?.range);
    if (list.some(d => d?.location)) {
      // piatti: un albero dai range che si contengono
      const flat = list.filter(d => ok(d) && (!d.location.uri || d.location.uri === uri)).slice(0, MAX_SYMBOLS)
        .map(d => conv({ ...d, range: d.location.range }));
      const before = (a, b) => a.line < b.line || (a.line === b.line && a.character <= b.character);
      const cmp = (p, q) => p.line - q.line || p.character - q.character;
      flat.sort((a, b) => cmp(a.range.start, b.range.start) || cmp(b.range.end, a.range.end)); // a parità di inizio, prima il più grande
      const roots = [], stack = [];
      for (const n of flat) {
        while (stack.length && !before(n.range.end, stack[stack.length - 1].range.end)) stack.pop();
        (stack.length ? stack[stack.length - 1].children : roots).push(n);
        stack.push(n);
      }
      return roots;
    }
    const walk = arr => (Array.isArray(arr) ? arr : []).filter(ok).flatMap(d => {
      if (budget-- <= 0) return [];
      const n = conv(d);
      n.children = walk(d.children);
      return [n];
    });
    return walk(list);
  }
  // InlayHint[] → [{ position, label, kind, left, right }] (label: testo, anche se il server lo dà a pezzi)
  function inlayHints(result) {
    return (Array.isArray(result) ? result : []).slice(0, MAX_HINTS).map(h => ({
      position: h.position,
      label: (Array.isArray(h.label) ? h.label.map(p => p?.value ?? '').join('') : String(h.label ?? '')).slice(0, 200),
      kind: h.kind === 1 ? 'type' : h.kind === 2 ? 'parameter' : null,
      left: !!h.paddingLeft, right: !!h.paddingRight,
    })).filter(h => h.label && h.position && Number.isInteger(h.position.line) && Number.isInteger(h.position.character));
  }
  // WorkspaceEdit → { changes: [{ path | outside, edits: [{ range, newText }] }] }
  function workspaceEdit(root, edit) {
    const byUri = new Map();
    for (const [uri, edits] of Object.entries(edit?.changes || {})) byUri.set(uri, edits);
    for (const dc of edit?.documentChanges || []) {
      if (dc.kind) return { unsupported: true }; // crea, rinomina o elimina file: non ancora
      byUri.set(dc.textDocument.uri, [...(byUri.get(dc.textDocument.uri) || []), ...dc.edits]);
    }
    return { changes: [...byUri].map(([uri, edits]) => ({ ...fromUri(root, uri), edits: edits.map(e => ({ range: e.range, newText: String(e.newText ?? '') })) })) };
  }

  // Command | CodeAction → { title, kind, preferred, disabled, edit?, command?, raw? }: edit in percorsi
  // del progetto; raw è l'azione da completare con codeAction/resolve (senza edit)
  function codeActions(s, list) {
    const out = [];
    for (const a of (Array.isArray(list) ? list : []).slice(0, 100)) {
      if (!a || typeof a.title !== 'string') continue;
      const isCommand = typeof a.command === 'string';
      const command = isCommand ? { command: a.command, arguments: a.arguments } : a.command && typeof a.command.command === 'string' ? { command: a.command.command, arguments: a.command.arguments } : null;
      if (command) { s.offered = s.offered || new Set(); s.offered.add(command.command); if (s.offered.size > 200) s.offered = new Set([command.command]); }
      const edit = !isCommand && a.edit ? workspaceEdit(s.root, a.edit) : null;
      const { edit: _e, ...raw } = isCommand ? {} : a;
      out.push({
        title: a.title.slice(0, 300), kind: isCommand ? '' : String(a.kind || ''), preferred: !!a.isPreferred,
        disabled: a.disabled?.reason ? String(a.disabled.reason).slice(0, 300) : null,
        edit, command, raw: !isCommand && !a.edit ? raw : null,
      });
    }
    return out;
  }

  // POST { server }: riavvio (anche dopo troppi errori di fila)
  async function restart(req, res) {
    projectRoot(req.params.id);
    const key = String(req.body?.server || '');
    if (!key.startsWith(`${req.params.id}|`)) throw ctx.error(400, 'lsp_params');
    const s = servers.get(key);
    if (s) stop(s);
    crashes.delete(key); unavailable.delete(key);
    res.json({ ok: true });
  }

  // GET (SSE): stato dei server e problemi dei file del progetto
  function events(req, res) {
    projectRoot(req.params.id);
    const send = ctx.sse(res);
    const id = req.params.id;
    if (!subscribers.has(id)) subscribers.set(id, new Set());
    subscribers.get(id).add(send);
    req.on('close', () => { subscribers.get(id)?.delete(send); send.end(); });
    send('hello', { servers: [...servers.values()].filter(s => s.projectId === id).map(serverInfo) });
  }

  function shutdown() {
    clearInterval(idle);
    for (const s of [...servers.values()]) stop(s);
    for (const set of subscribers.values()) for (const send of set) send.end();
  }

  // file da controllare con un language server? (per il frontend, alla lettura del file)
  const hasServer = (file, root) => providersFor(file, root).length > 0;

  return { handlers: { lspOpen: open, lspChange: change, lspClose: close, lspRequest: call, lspRestart: restart, lspEvents: events }, shutdown, hasServer };
}

// motivo di "non disponibile" o di un errore: { error, code?, params? } come gli errori di Kelbo
// (ctx.error del provider, tradotto dal frontend con il suo catalogo) o un testo così com'è
function reasonOf(v) {
  if (!v) return null;
  if (v instanceof Error) return { error: String(v.message).slice(0, 2000), ...(v.code && typeof v.code === 'string' && v.code.includes('.') ? { code: v.code } : {}), ...(v.params && typeof v.params === 'object' && Object.keys(v.params).length ? { params: v.params } : {}) };
  if (typeof v === 'string') return { error: v.slice(0, 2000) };
  if (typeof v === 'object' && typeof v.error === 'string') return reasonOf(Object.assign(new Error(v.error), { code: v.code, params: v.params }));
  return null;
}

function titleOf(title) {
  if (typeof title === 'string') return title;
  if (title && typeof title === 'object') return title;
  return null;
}

// quello che l'editor sa fare, per initialize
const CLIENT_CAPABILITIES = {
  general: { positionEncodings: ['utf-16'] },
  workspace: { configuration: true, workspaceFolders: true, applyEdit: true, workspaceEdit: { documentChanges: true }, executeCommand: { dynamicRegistration: false } },
  textDocument: {
    synchronization: { dynamicRegistration: false, didSave: false, willSave: false },
    completion: {
      contextSupport: true,
      completionItem: { snippetSupport: false, documentationFormat: ['markdown', 'plaintext'], labelDetailsSupport: true, deprecatedSupport: true, insertReplaceSupport: false, resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] } },
      completionItemKind: { valueSet: Array.from({ length: 25 }, (_, i) => i + 1) },
    },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: { contextSupport: true, signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
    definition: { linkSupport: true },
    typeDefinition: { linkSupport: true },
    references: {},
    rename: { prepareSupport: true },
    publishDiagnostics: { relatedInformation: false, versionSupport: false },
    diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
    inlayHint: { dynamicRegistration: false },
    documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
    codeAction: {
      codeActionLiteralSupport: { codeActionKind: { valueSet: CODE_ACTION_KINDS } },
      isPreferredSupport: true, disabledSupport: true, dataSupport: true,
      resolveSupport: { properties: ['edit'] },
    },
  },
  window: { workDoneProgress: true },
};

// capacità del server che il frontend usa
function capabilitiesOf(c) {
  const on = v => !!v && v !== false;
  return {
    completion: c.completionProvider ? { triggerCharacters: (c.completionProvider.triggerCharacters || []).slice(0, 20), resolve: !!c.completionProvider.resolveProvider } : null,
    hover: on(c.hoverProvider),
    signatureHelp: c.signatureHelpProvider ? { triggerCharacters: (c.signatureHelpProvider.triggerCharacters || []).slice(0, 10), retriggerCharacters: (c.signatureHelpProvider.retriggerCharacters || []).slice(0, 10) } : null,
    definition: on(c.definitionProvider),
    typeDefinition: on(c.typeDefinitionProvider),
    references: on(c.referencesProvider),
    rename: on(c.renameProvider),
    prepareRename: !!(c.renameProvider && typeof c.renameProvider === 'object' && c.renameProvider.prepareProvider),
    inlayHint: !!c.inlayHintProvider,
    documentSymbol: !!c.documentSymbolProvider,
    codeAction: !!c.codeActionProvider,
    codeActionResolve: !!(c.codeActionProvider && typeof c.codeActionProvider === 'object' && c.codeActionProvider.resolveProvider),
  };
}

module.exports = { createLsp, CAPABILITY };
