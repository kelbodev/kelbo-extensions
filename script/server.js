// Script: i file eseguibili delle cartelle di script dei progetti (bin, scripts, tools…) avviati
// come processi tracciati, come gli script npm: output in streaming, arresto, riavvio.
// L'interprete dipende dal tipo di file e dal sistema operativo; i file che qui non si possono
// eseguire (un .bat su macOS) non sono elencati, quelli senza interprete installato sì, spenti.
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_LOG_LINES = 1000;
const MAX_DEPTH = 2;          // cartella di script e due livelli sotto
const MAX_FILES = 500;
const MAX_ARGS = 50;
const MAX_ARG_LEN = 1000;
const WIN = process.platform === 'win32';

// Cartelle cercate nella radice del progetto (le stesse del tratto "scripts" nel manifest)
const FOLDERS = ['bin', 'script', 'scripts', 'local-scripts', 'local_scripts', 'dev-scripts', 'tools', 'tasks', '.scripts', 'deploy', 'deployment', 'ops', 'ci'];

module.exports = function createScript(ctx) {
  const { hasCommand } = ctx.lib.system;
  const processes = new Map(); // id → { id, projectId, projectLabel, script, args, runner, pid, process, startedAt, logs[], running, exitCode }

  // ---- interpreti ----

  const commands = new Map(); // comando → disponibile (cache: non cambia mentre Kelbo gira)
  const has = cmd => { if (!commands.has(cmd)) commands.set(cmd, hasCommand(cmd)); return commands.get(cmd); };

  // Node con i tipi TypeScript tolti: predefinito da Node 22.18 / 23.6, prima serve il flag
  function nodeStripsTypes() {
    const [major, minor] = process.versions.node.split('.').map(Number);
    return major > 23 || (major === 23 && minor >= 6) || (major === 22 && minor >= 18);
  }

  // Prima riga "#!…" → [comando, ...argomenti] ("/usr/bin/env node" → ["node"])
  function shebang(file) {
    let head = '';
    try {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(256);
      const n = fs.readSync(fd, buf, 0, 256, 0);
      fs.closeSync(fd);
      head = buf.subarray(0, n).toString('utf8');
    } catch { return null; }
    if (!head.startsWith('#!')) return null;
    const parts = head.slice(2).split(/\r?\n/)[0].trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return null;
    if (path.basename(parts[0]) === 'env') {
      const rest = parts.slice(1).filter(x => x !== '-S');
      return rest.length ? rest : null;
    }
    return parts;
  }

  // Come si esegue un file: { kind, label, cmd, args } (args prima del file), oppure
  // { kind, label, missing } se l'interprete non c'è; null se su questo sistema non si esegue
  function runnerFor(file, projectDir) {
    const ext = path.extname(file).toLowerCase();
    const name = path.basename(file).toLowerCase();
    if (name.endsWith('.d.ts') || name.endsWith('.d.mts') || name.endsWith('.d.cts')) return null;
    if (['.js', '.mjs', '.cjs'].includes(ext)) return { kind: 'node', label: 'node', cmd: process.execPath, args: [] };
    if (['.ts', '.mts', '.cts'].includes(ext)) {
      const tsx = path.join(projectDir, 'node_modules', '.bin', WIN ? 'tsx.cmd' : 'tsx');
      if (fs.existsSync(tsx)) return { kind: 'ts', label: 'tsx', cmd: tsx, args: [], shell: WIN };
      return { kind: 'ts', label: 'node', cmd: process.execPath, args: nodeStripsTypes() ? [] : ['--experimental-strip-types'] };
    }
    // .sh: lo lancia la shell di default dell'utente come shell di login (-l: profilo caricato, quindi
    // ssh-agent, PATH, variabili del terminale; Kelbo sotto PM2 non le ha). Eseguibile: la shell
    // lo esegue ("$0" "$@", come ./script.sh), quindi conta la sua riga "#!"; altrimenti la shell
    // lo legge (zsh script.sh). Su Windows bash (Git Bash)
    if (ext === '.sh' && !WIN) {
      const sh = preShell();
      const fish = path.basename(sh) === 'fish';
      let executable = false;
      try { fs.accessSync(file, fs.constants.X_OK); executable = true; } catch { /* da leggere */ }
      if (executable) return { kind: 'shell', label: path.basename(sh), cmd: sh, args: ['-l', '-c', fish ? 'exec $argv' : 'exec "$0" "$@"'] };
      // fish non legge gli script POSIX: sh
      return fish ? { kind: 'shell', label: 'sh', cmd: 'sh', args: ['-l'] } : { kind: 'shell', label: path.basename(sh), cmd: sh, args: ['-l'] };
    }
    if (ext === '.sh' || ext === '.bash') {
      return has('bash') ? { kind: 'shell', label: 'bash', cmd: 'bash', args: [] } : { kind: 'shell', label: 'bash', missing: 'bash' };
    }
    if (ext === '.zsh') return has('zsh') ? { kind: 'shell', label: 'zsh', cmd: 'zsh', args: [] } : { kind: 'shell', label: 'zsh', missing: 'zsh' };
    // fish: carica anche config.fish (funzioni, nvm.fish, fnm…), come nel terminale
    if (ext === '.fish') return has('fish') ? { kind: 'shell', label: 'fish', cmd: 'fish', args: [] } : { kind: 'shell', label: 'fish', missing: 'fish' };
    if (ext === '.ps1') {
      if (WIN) return { kind: 'powershell', label: 'powershell', cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File'] };
      return has('pwsh') ? { kind: 'powershell', label: 'pwsh', cmd: 'pwsh', args: ['-NoProfile', '-File'] } : null;
    }
    if (ext === '.bat' || ext === '.cmd') return WIN ? { kind: 'batch', label: 'cmd', cmd: 'cmd.exe', args: ['/d', '/c'] } : null;
    // senza estensione (o con un'altra): solo se ha "#!", e non su Windows
    if (WIN) return null;
    return shebangRunner(file);
  }
  // Interprete dalla riga "#!" (anche "#!/usr/bin/env cmd"); null senza "#!"
  function shebangRunner(file) {
    const sb = shebang(file);
    if (!sb) return null;
    const [cmd, ...args] = sb;
    const label = path.basename(cmd);
    if (label === 'node') return { kind: 'node', label, cmd: process.execPath, args };
    if (!path.isAbsolute(cmd) && !has(cmd)) return { kind: 'shebang', label, missing: cmd };
    if (path.isAbsolute(cmd) && !fs.existsSync(cmd)) return { kind: 'shebang', label, missing: cmd };
    return { kind: 'shebang', label, cmd, args };
  }

  // ---- ricerca degli script ----

  const toRel = (root, file) => path.relative(root, file).split(path.sep).join('/');

  // { folders: [nomi trovati], scripts: [{ id, name, folder, path, kind, runner, available, missing? }] }
  // limit: si ferma al primo n-esimo script eseguibile (per il rilevamento del tratto)
  function discover(p, { limit = MAX_FILES, onlyAvailable = false } = {}) {
    const root = p.path;
    const found = [];
    const folders = [];
    const walk = (dir, depth) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        if (found.length >= limit) return;
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (depth < MAX_DEPTH) walk(full, depth + 1); continue; }
        // link a un file (bin/x → ../lib/x.js): elencato; al momento di avviarlo si controlla
        // che punti dentro il progetto
        if (!e.isFile() && !(e.isSymbolicLink() && (() => { try { return fs.statSync(full).isFile(); } catch { return false; } })())) continue;
        const r = runnerFor(full, root);
        if (!r || (onlyAvailable && r.missing)) continue;
        const id = toRel(root, full);
        found.push({
          id, name: e.name, folder: toRel(root, dir), kind: r.kind, runner: r.label,
          available: !r.missing, ...(r.missing ? { missing: r.missing } : {}),
        });
      }
    };
    // radice del progetto, senza sottocartelle: solo script di shell (deploy.sh, setup.ps1…) e file
    // eseguibili con "#!" (non i .js/.ts di configurazione: vite.config.ts, .eslintrc.js…)
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { /* cartella sparita */ }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (found.length >= limit) break;
      if (e.name.startsWith('.') || !isRootScript(root, e)) continue;
      const full = path.join(root, e.name);
      const r = runnerFor(full, root);
      if (!r || (onlyAvailable && r.missing)) continue;
      found.push({
        id: e.name, name: e.name, folder: '.', kind: r.kind, runner: r.label,
        available: !r.missing, ...(r.missing ? { missing: r.missing } : {}),
      });
    }
    for (const f of FOLDERS) {
      if (found.length >= limit) break;
      const dir = path.join(root, f);
      let st;
      try { st = fs.statSync(dir); } catch { continue; }
      if (!st.isDirectory()) continue;
      folders.push(f);
      walk(dir, 0);
      if (found.length >= limit) break;
    }
    return { folders, scripts: found };
  }

  // File della radice che vale come script: di shell per estensione, oppure eseguibile con "#!"
  const SHELL_EXTS = WIN ? ['.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd'] : ['.sh', '.bash', '.zsh', '.fish', '.ps1'];
  function isRootScript(root, e) {
    const full = path.join(root, e.name);
    let st;
    try { st = fs.statSync(full); } catch { return false; }
    if (!st.isFile()) return false;
    if (SHELL_EXTS.includes(path.extname(e.name).toLowerCase())) return true;
    return !WIN && (st.mode & 0o111) !== 0 && !!shebang(full);
  }

  // Script richiesto: deve essere fra quelli trovati (niente percorsi arbitrari) e restare
  // dentro il progetto anche seguendo i link simbolici
  function resolveScript(p, id) {
    if (typeof id !== 'string' || !id || id.length > 1024) throw ctx.error(400, 'script_required');
    const entry = discover(p).scripts.find(s => s.id === id);
    if (!entry) throw ctx.error(404, 'script_not_found', { script: id });
    const file = path.join(p.path, ...id.split('/'));
    let real, realRoot;
    try { real = fs.realpathSync(file); realRoot = fs.realpathSync(p.path); } catch { throw ctx.error(404, 'script_not_found', { script: id }); }
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw ctx.error(400, 'script_outside', { script: id });
    const runner = runnerFor(file, p.path);
    if (!runner) throw ctx.error(404, 'script_not_found', { script: id });
    if (runner.missing) throw ctx.error(400, 'runner_missing', { command: runner.missing, script: id });
    return { entry, file, runner };
  }

  function checkArgs(args) {
    if (args === undefined || args === null) return [];
    if (!Array.isArray(args) || args.length > MAX_ARGS
      || !args.every(a => typeof a === 'string' && a.length <= MAX_ARG_LEN && !a.includes('\0'))) throw ctx.error(400, 'args_invalid');
    return args;
  }

  // ---- prescript: comandi di shell prima dello script, cifrati con la master password ----
  // Possono contenere token e password: in config.json (sezione scriptPrescripts) c'è solo una
  // scatola del vault per progetto, { <progetto>: box }, che contiene { all?, scripts?: { <script>: comando } };
  // quello dello script vince su quello del progetto. Con il vault bloccato non si leggono né si
  // usano: avviare uno script di un progetto che ne ha chiede la master password (423)

  const MAX_PRESCRIPT = 2000;
  const vault = ctx.vault;
  const boxes = () => ctx.config.get('scriptPrescripts') || {};
  const isCommand = c => typeof c === 'string' && c.trim().length > 0 && c.length <= MAX_PRESCRIPT && !c.includes('\0');

  // { all, scripts } del progetto (vuoto se non ne ha); lancia 423 con il vault bloccato
  function readPrescripts(projectId) {
    const box = boxes()[projectId];
    if (!box) return { all: null, scripts: {} };
    let data;
    try { data = JSON.parse(vault.decrypt(box)); } catch (e) { if (e.code) throw e; throw ctx.error(500, 'prescripts_unreadable'); }
    const scripts = {};
    for (const [id, cmd] of Object.entries(data?.scripts || {})) if (isCommand(cmd)) scripts[id] = cmd;
    return { all: isCommand(data?.all) ? data.all : null, scripts };
  }
  function writePrescripts(projectId, { all, scripts }) {
    const rest = { ...boxes() };
    if (all || Object.keys(scripts).length) rest[projectId] = vault.encrypt(JSON.stringify({ ...(all ? { all } : {}), scripts }));
    else delete rest[projectId];
    ctx.config.set('scriptPrescripts', rest);
  }
  function prescriptOf(projectId, script) {
    if (!boxes()[projectId]) return null; // senza prescript non serve il vault
    const { all, scripts } = readPrescripts(projectId);
    return scripts[script] || all || null;
  }
  // la shell dell'utente se è una di queste (stessa sintassi del suo terminale), altrimenti bash o sh
  function preShell() {
    const user = process.env.SHELL;
    if (user && ['bash', 'zsh', 'sh', 'fish'].includes(path.basename(user)) && fs.existsSync(user)) return user;
    return has('bash') ? 'bash' : 'sh';
  }

  // ---- copie degli script: lo stesso script con un nome proprio e argomenti fissi ----
  // In config.json (sezione scriptVariants): { <progetto>: [{ id, script, label, args }] }, in chiaro
  // (i segreti vanno nel prescript, cifrato)
  const MAX_VARIANTS = 100, MAX_LABEL = 80;
  const VARIANT_ID_RE = /^[a-z0-9]{8,32}$/;
  const allVariants = () => ctx.config.get('scriptVariants') || {};
  const variantsOf = projectId => allVariants()[projectId] || [];
  const validLabel = l => typeof l === 'string' && l.trim().length > 0 && l.length <= MAX_LABEL && !/[\x00-\x1f]/.test(l);
  const validArgs = a => Array.isArray(a) && a.length <= MAX_ARGS && a.every(x => typeof x === 'string' && x.length <= MAX_ARG_LEN && !x.includes('\0'));
  function saveVariants(projectId, list) {
    const rest = { ...allVariants() };
    if (list.length) rest[projectId] = list; else delete rest[projectId];
    ctx.config.set('scriptVariants', rest);
  }
  function variantOr404(projectId, id) {
    const v = variantsOf(projectId).find(x => x.id === id);
    if (!v) throw ctx.error(404, 'variant_not_found');
    return v;
  }
  // { label, args } dal corpo della richiesta, validati
  function variantFields(body) {
    const label = typeof body?.label === 'string' ? body.label.trim() : body?.label;
    if (!validLabel(label)) throw ctx.error(400, 'variant_label', { max: MAX_LABEL });
    return { label, args: checkArgs(body?.args) };
  }

  const config = {
    scriptVariants: {
      empty: {},
      // import in aggiunta: per progetto si aggiungono le copie che non ci sono (per id)
      merge(current = {}, incoming = {}) {
        const out = { ...current };
        for (const [projectId, list] of Object.entries(incoming || {})) {
          const have = new Set((out[projectId] || []).map(v => v?.id));
          out[projectId] = [...(out[projectId] || []), ...(Array.isArray(list) ? list : []).filter(v => !have.has(v?.id))];
        }
        return out;
      },
      validate(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw ctx.error.config('variants_invalid');
        for (const [projectId, list] of Object.entries(value)) {
          if (!ctx.lib.validate.KEY_RE.test(projectId) || !Array.isArray(list) || list.length > MAX_VARIANTS) throw ctx.error.config('variants_invalid');
          const ids = new Set();
          for (const v of list) {
            if (!v || typeof v !== 'object' || !VARIANT_ID_RE.test(v.id || '') || ids.has(v.id) || typeof v.script !== 'string' || !v.script || v.script.length > 1024
              || !validLabel(v.label) || !validArgs(v.args)) throw ctx.error.config('variants_invalid');
            ids.add(v.id);
          }
        }
      },
    },
    scriptPrescripts: {
      empty: {},
      validate(value, cfg) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw ctx.error.config('prescripts_invalid');
        for (const [projectId, box] of Object.entries(value)) {
          if (!ctx.lib.validate.KEY_RE.test(projectId) || !vault.isBox(box)) throw ctx.error.config('prescripts_invalid');
        }
        if (Object.keys(value).length && !cfg.vault) throw ctx.error.config('prescripts_without_vault');
      },
    },
  };
  // ri-cifrati al cambio della master password; persi con il reset
  vault.register({
    rekey(reencrypt, cfg) {
      const all = cfg.scriptPrescripts || {};
      return { sections: { scriptPrescripts: Object.fromEntries(Object.entries(all).map(([k, box]) => [k, reencrypt(box)])) }, count: Object.keys(all).length };
    },
    reset: () => ({ scriptPrescripts: {} }),
  });

  // ---- processi tracciati (come gli script npm) ----

  // Avvisi alle pagine (ctx.events, Kelbo 2.59) al posto del polling: "processes" quando un
  // processo parte, finisce, si ferma o sparisce dall'elenco
  let notifyTimer = null;
  const notify = () => { if (!notifyTimer) notifyTimer = setTimeout(() => { notifyTimer = null; ctx.events?.emit('processes'); }, 100); };
  // stream dell'output aperti su un processo: svegliati a ogni riga, alla fine e alla rimozione
  const wake = pd => { for (const fn of pd.listeners || []) { try { fn(); } catch { /* stream chiuso */ } } };
  function log(pd, text) {
    pd.logs.push({ seq: ++pd.seq, text });
    if (pd.logs.length > MAX_LOG_LINES) pd.logs.splice(0, pd.logs.length - MAX_LOG_LINES);
    wake(pd);
  }

  // Avvia (o riavvia) lo script in un process group dedicato; gli eventi di un processo
  // sostituito da un riavvio vengono ignorati
  function spawnScript(pd, p, header = '') {
    const { file, runner } = resolveScript(p, pd.script);
    const argv = [...runner.args, file, ...pd.args];
    const pre = prescriptOf(p.id, pd.script);
    const options = { cwd: p.path, env: { ...process.env }, detached: !WIN, windowsHide: true };
    let proc;
    if (pre && !WIN) {
      // stessa shell: variabili, nvm use, cd… del prescript valgono per lo script; se il prescript
      // fallisce lo script non parte. Script e argomenti arrivano come "$@", mai dentro il testo
      const sh = preShell();
      proc = path.basename(sh) === 'fish'
        // fish: niente "set -e", conta l'esito dell'ultimo comando; gli argomenti sono $argv
        ? spawn(sh, ['-c', `begin\n${pre}\nend; or exit $status\nexec $argv`, runner.cmd, ...argv], options)
        : spawn(sh, ['-c', `set -e\n${pre}\nset +e\nexec "$@"`, 'kelbo-prescript', runner.cmd, ...argv], options);
    } else if (pre) {
      const q = s => `"${String(s).replace(/"/g, '""')}"`;
      proc = spawn('cmd.exe', ['/d', '/s', '/c', `"${pre} && ${[runner.cmd, ...argv].map(q).join(' ')}"`], { ...options, windowsVerbatimArguments: true });
    } else {
      // tsx.cmd su Windows passa da cmd.exe: argomenti già validati, senza spazi interpretati
      proc = spawn(runner.cmd, argv, { ...options, ...(runner.shell ? { shell: true } : {}) });
    }
    pd.process = proc; pd.pid = proc.pid; pd.runner = runner.label; pd.prescript = !!pre;
    pd.startedAt = new Date().toISOString();
    pd.running = true; pd.exitCode = null;
    const shown = [...runner.args, pd.script, ...pd.args].map(x => (!x || /[\s"'\\]/.test(x) ? JSON.stringify(x) : x)).join(' ');
    // il testo del prescript non va nell'output (può contenere token): solo che c'è
    log(pd, `${header}$ ${pre ? '(prescript) && ' : ''}${runner.label} ${shown} (pid ${proc.pid})\n`);
    notify();
    const current = () => pd.process === proc;
    proc.stdout.on('data', d => log(pd, d.toString()));
    proc.stderr.on('data', d => log(pd, d.toString()));
    proc.on('close', code => {
      if (!current()) return;
      pd.running = false; pd.exitCode = code;
      log(pd, `\n[exit ${code}]`); // sveglia anche gli stream, che vedono running false
      notify();
    });
    proc.on('error', err => { if (current()) { pd.running = false; log(pd, `\n[error: ${err.message}]`); notify(); } });
  }

  // { script, args, variant? }: con variant, script e argomenti sono quelli salvati nella copia
  function startFrom(p, body) {
    if (body?.variant != null) {
      const v = variantOr404(p.id, body.variant);
      const pd = startScript(p, v.script, v.args);
      pd.variant = v.id;
      return pd;
    }
    return startScript(p, body?.script, checkArgs(body?.args));
  }

  function startScript(p, script, args) {
    const pd = {
      id: crypto.randomUUID(), projectId: p.id, projectLabel: p.label,
      script, args, variant: null, runner: null, pid: null, process: null,
      startedAt: null, logs: [], seq: 0, running: false, exitCode: null,
    };
    spawnScript(pd, p); // prima: se lo script non è valido non resta un processo vuoto
    processes.set(pd.id, pd);
    notify();
    return pd;
  }

  // Ferma l'intero albero del processo; force: SIGKILL (processi che non rispondono)
  function killTree(pd, force = false) {
    if (!pd.process || !pd.pid) return;
    if (WIN) {
      try { execFileSync('taskkill', ['/pid', String(pd.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { try { pd.process.kill(); } catch {} }
      return;
    }
    const signal = force ? 'SIGKILL' : 'SIGTERM';
    try { process.kill(-pd.pid, signal); } catch { try { pd.process.kill(signal); } catch {} }
  }

  const publicProcess = pd => ({
    id: pd.id, projectId: pd.projectId, projectLabel: pd.projectLabel,
    script: pd.script, args: pd.args, variant: pd.variant || null, runner: pd.runner, prescript: !!pd.prescript, pid: pd.pid,
    startedAt: pd.startedAt, running: pd.running, exitCode: pd.exitCode,
  });

  function stop(pd) {
    killTree(pd);
    pd.running = false;
    processes.delete(pd.id); notify(); wake(pd);
  }

  const projectOr404 = id => {
    const p = typeof id === 'string' ? ctx.projects.get(id) : null;
    if (!p) throw ctx.error(404, 'project_not_found', { id: String(id) });
    return p;
  };
  const processOr404 = id => {
    const pd = processes.get(id);
    if (!pd) throw ctx.error(404, 'process_not_found');
    return pd;
  };

  return {
    config,

    // Tratto "scripts" (Kelbo ≥ 2.19): la cartella c'è (filtro del core), qui si conferma che
    // contiene almeno uno script eseguibile su questo computer
    detectTrait(id, dir) {
      return id === 'scripts' && discover({ path: dir }, { limit: 1, onlyAvailable: true }).scripts.length > 0;
    },

    // Dati collegati a un progetto (pannello 📁 Progetti, prima di rimuoverlo)
    // (cifrati: se ne segnala solo la presenza)
    projectLinks: project => [
      ...(boxes()[project.id] ? [{ key: 'links.prescripts' }] : []),
      ...(variantsOf(project.id).length ? [{ key: 'links.variants', params: { count: variantsOf(project.id).length } }] : []),
    ],

    services: {
      // per l'estensione ports o altre: processi in esecuzione (pid = process group)
      processes: () => [...processes.values()].filter(pd => pd.running).map(pd => ({ id: pd.id, pid: pd.pid, project: pd.projectLabel, projectId: pd.projectId, script: pd.script })),
    },

    mcp: {
      scripts({ project } = {}) {
        const list = project ? [projectOr404(project)] : ctx.projects.list({ traits: ['scripts'] });
        return { projects: list.map(p => ({ id: p.id, label: p.label, path: p.path, ...discover(p), variants: variantsOf(p.id) })) };
      },
      processes() {
        return { processes: [...processes.values()].map(publicProcess) };
      },
      run({ project, script, args, variant }) {
        const p = projectOr404(project);
        const pd = startFrom(p, { script, args, variant });
        return { started: true, process: publicProcess(pd) };
      },
      stop({ process: id }) {
        stop(processOr404(id));
        return { stopped: true, id };
      },
      output({ process: id, lines = 100 }) {
        const pd = processOr404(id);
        const n = Math.min(Math.max(parseInt(lines) || 100, 1), 2000);
        const text = pd.logs.map(l => l.text).join('').split('\n');
        return { ...publicProcess(pd), output: text.slice(-n).join('\n'), truncated: text.length > n };
      },
    },

    handlers: {
      // Script del progetto: { folders, scripts, platform }
      list(req, res) {
        const p = projectOr404(req.params.id);
        // prescript solo con il vault sbloccato; bloccato: si sa solo che ci sono
        let prescripts = { all: null, scripts: {} }, prescriptsLocked = false;
        try { prescripts = readPrescripts(p.id); } catch (e) { if (e.status !== 423) throw e; prescripts = null; prescriptsLocked = true; }
        res.json({ ...discover(p), platform: process.platform, prescripts, prescriptsLocked, variants: variantsOf(p.id) });
      },

      // Copia di uno script { script, label, args? } → la copia creata
      createVariant(req, res) {
        const p = projectOr404(req.params.id);
        const script = req.body?.script;
        if (typeof script !== 'string' || !discover(p).scripts.some(x => x.id === script)) throw ctx.error(404, 'script_not_found', { script: String(script) });
        const list = variantsOf(p.id);
        if (list.length >= MAX_VARIANTS) throw ctx.error(400, 'variants_too_many', { max: MAX_VARIANTS });
        const v = { id: crypto.randomBytes(6).toString('hex'), script, ...variantFields(req.body) };
        // subito dopo le altre copie dello stesso script
        const after = list.map(x => x.script).lastIndexOf(script);
        const next = [...list];
        next.splice(after === -1 ? next.length : after + 1, 0, v);
        saveVariants(p.id, next);
        res.json(v);
      },
      updateVariant(req, res) {
        const p = projectOr404(req.params.id);
        const v = variantOr404(p.id, req.params.vid);
        const next = { ...v, ...variantFields(req.body) };
        saveVariants(p.id, variantsOf(p.id).map(x => (x.id === v.id ? next : x)));
        res.json(next);
      },
      deleteVariant(req, res) {
        const p = projectOr404(req.params.id);
        const v = variantOr404(p.id, req.params.vid);
        saveVariants(p.id, variantsOf(p.id).filter(x => x.id !== v.id));
        res.json({ ok: true });
      },

      // { script?, command }: prescript dello script (o del progetto senza script); vuoto lo toglie
      setPrescript(req, res) {
        const p = projectOr404(req.params.id);
        const { script, command } = req.body || {};
        const text = typeof command === 'string' ? command.replace(/\r\n/g, '\n').trim() : command;
        if (text !== '' && text != null && !isCommand(text)) throw ctx.error(400, 'prescript_invalid');
        if (script !== undefined && script !== null && !discover(p).scripts.some(s => s.id === script)) throw ctx.error(404, 'script_not_found', { script: String(script) });
        // serve il vault anche per togliere: la scatola contiene gli altri prescript del progetto
        const entry = readPrescripts(p.id);
        if (script) { if (text) entry.scripts[script] = text; else delete entry.scripts[script]; }
        else entry.all = text || null;
        writePrescripts(p.id, entry);
        res.json({ all: entry.all, scripts: entry.scripts });
      },

      run(req, res) {
        const p = projectOr404(req.params.id);
        const pd = startFrom(p, req.body);
        res.json({ id: pd.id, pid: pd.pid });
      },

      listProcesses(req, res) {
        res.json([...processes.values()].map(publicProcess));
      },

      stopProcess(req, res) {
        stop(processOr404(req.params.id));
        res.json({ ok: true });
      },

      restartProcess(req, res) {
        const pd = processOr404(req.params.id);
        const p = ctx.projects.get(pd.projectId);
        if (!p) throw ctx.error(400, 'project_gone');
        prescriptOf(p.id, pd.script); // vault bloccato: 423 prima di fermare quello che gira
        killTree(pd);
        spawnScript(pd, p, '\n--- ↻ ---\n');
        res.json({ ok: true, pid: pd.pid });
      },

      // Toglie dalla lista un processo già terminato
      dismissProcess(req, res) {
        const pd = processOr404(req.params.id);
        if (pd.running) throw ctx.error(409, 'process_running');
        processes.delete(pd.id); notify(); wake(pd);
        res.json({ ok: true });
      },

      // Output in streaming: prima lo storico, poi le righe nuove man mano che arrivano. Ogni evento porta il
      // numero dell'ultima riga (id SSE, Kelbo 2.52+): riconnettendosi con Last-Event-ID si
      // riceve solo il seguito, senza ripetere lo storico
      processStream(req, res) {
        const pd = processOr404(req.params.id);
        const send = ctx.sse(res);
        const header = req.get('Last-Event-ID') || '';
        const resume = /^\d{1,15}$/.test(header) ? Number(header) : null;
        let last = resume ?? 0;
        const flush = (p, type) => {
          const fresh = p.logs.filter(l => l.seq > last);
          if (!fresh.length) return;
          last = fresh[fresh.length - 1].seq;
          send(type, fresh.map(l => l.text).join(''), last);
        };
        flush(pd, resume == null ? 'history' : 'stdout');
        if (!pd.running) { send('exit', { exitCode: pd.exitCode, ended: true }); send.end(); return; }
        // righe raccolte per un attimo (un processo che scrive molto non manda un evento per riga)
        let pending = null;
        const onWake = () => {
          if (pending) return;
          pending = setTimeout(() => {
            pending = null;
            const cur = processes.get(pd.id);
            if (!cur) { stopListening(); send('exit', { removed: true }); send.end(); return; }
            flush(cur, 'stdout');
            if (!cur.running) { stopListening(); send('exit', { exitCode: cur.exitCode }); send.end(); }
          }, 50);
        };
        const stopListening = () => { clearTimeout(pending); pd.listeners?.delete(onWake); };
        (pd.listeners ||= new Set()).add(onWake);
        req.on('close', stopListening);
      },
    },

    shutdown() {
      for (const pd of processes.values()) killTree(pd);
    },
  };
};
