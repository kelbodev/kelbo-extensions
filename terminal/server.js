// Terminale: shell vere in uno pseudo-terminale (@lydell/node-pty, binari già compilati per
// macOS, Linux e Windows), nella cartella di un progetto o nella home. Le sessioni restano vive
// finché Kelbo gira: l'output recente si conserva e si rimanda a chi si ricollega (pagina
// ricaricata, più finestre). xterm.js è servito da qui (niente CDN, funziona anche offline).
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_SESSIONS = 20;
const MAX_BUFFER = 512 * 1024;  // output conservato per sessione (caratteri)
const MAX_INPUT = 64 * 1024;
const FLUSH_MS = 8;             // output raccolto prima di mandarlo (meno eventi, stesso flusso)
const VENDOR = {
  'xterm.mjs': ['@xterm/xterm/lib/xterm.mjs', 'text/javascript'],
  'xterm.css': ['@xterm/xterm/css/xterm.css', 'text/css'],
  'addon-fit.mjs': ['@xterm/addon-fit/lib/addon-fit.mjs', 'text/javascript'],
};

module.exports = function createTerminal(ctx) {
  let pty = null, ptyError = null;
  try { pty = require('@lydell/node-pty'); } catch (e) { ptyError = e.message; }
  const sessions = new Map();
  let seq = 0;

  // shell installate: quella dell'utente per prima
  function shells() {
    const out = [];
    const add = (p, name) => { if (p && !out.some(s => s.path === p) && fs.existsSync(p)) out.push({ path: p, name: name || path.basename(p) }); };
    if (process.platform === 'win32') {
      const sys = process.env.SystemRoot || 'C:\\Windows';
      add(path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), 'PowerShell');
      for (const dir of (process.env.PATH || '').split(';')) add(path.join(dir, 'pwsh.exe'), 'PowerShell 7');
      add(process.env.ComSpec || path.join(sys, 'System32', 'cmd.exe'), 'cmd');
      for (const p of ['C:\\Program Files\\Git\\bin\\bash.exe']) add(p, 'Git Bash');
    } else {
      add(process.env.SHELL);
      for (const p of ['/bin/zsh', '/bin/bash', '/usr/bin/fish', '/opt/homebrew/bin/fish', '/usr/local/bin/fish', '/bin/sh']) add(p);
    }
    return out;
  }
  const info = s => ({ id: s.id, title: s.title, tag: s.tag, shell: s.shell, cwd: s.cwd, projectId: s.projectId, cols: s.cols, rows: s.rows, exited: s.exited, exitCode: s.exitCode, createdAt: s.createdAt, pid: s.pid });
  const size = (v, def, max) => { const n = Number(v); return Number.isInteger(n) && n >= 2 && n <= max ? n : def; };
  const sessionOr404 = id => { const s = sessions.get(String(id)); if (!s) throw ctx.error(404, 'session_not_found'); return s; };

  const TITLE_RE = /^[^\u0000-\u001f\u007f]{1,80}$/;
  const TAG_RE = /^[a-z0-9:_-]{1,60}$/;
  function create({ projectId = null, shell = null, cols, rows, command = null, title = null, tag = null } = {}) {
    if (title != null && (typeof title !== 'string' || !TITLE_RE.test(title.trim()))) throw ctx.error(400, 'title_invalid');
    if (tag != null && (typeof tag !== 'string' || !TAG_RE.test(tag))) throw ctx.error(400, 'tag_invalid');
    if (!pty) throw ctx.error(503, 'pty_missing', { error: ptyError || '' });
    if (sessions.size >= MAX_SESSIONS) throw ctx.error(429, 'too_many', { max: MAX_SESSIONS });
    let cwd = os.homedir(), project = null;
    if (projectId != null && projectId !== '') {
      project = ctx.projects.get(String(projectId));
      if (!project) throw ctx.error(404, 'project_not_found', { project: String(projectId) });
      if (!fs.existsSync(project.path)) throw ctx.error(404, 'folder_missing', { path: project.path });
      cwd = project.path;
    }
    const available = shells();
    const sh = shell == null ? available[0] : available.find(s => s.path === shell);
    if (!sh) throw ctx.error(400, 'shell_invalid', { shell: String(shell ?? '') });
    if (command != null && (typeof command !== 'string' || command.length > 2000 || /[\r\n]/.test(command))) throw ctx.error(400, 'command_invalid');
    const c = size(cols, 100, 500), r = size(rows, 30, 300);
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Kelbo' };
    const proc = pty.spawn(sh.path, process.platform === 'win32' ? [] : ['-l'], { name: 'xterm-256color', cols: c, rows: r, cwd, env });
    const id = `t${Date.now().toString(36)}${(++seq).toString(36)}`;
    const s = {
      id, proc, pid: proc.pid, shell: sh.name, cwd, projectId: project?.id || null,
      title: title ? title.trim() : project ? `${project.label} · ${sh.name}` : `${sh.name} · ~`, tag: tag || null,
      cols: c, rows: r, buffer: '', listeners: new Set(), exited: false, exitCode: null, createdAt: new Date().toISOString(),
      pending: '', timer: null,
    };
    const flush = () => {
      s.timer = null;
      const data = s.pending; s.pending = '';
      if (!data) return;
      s.buffer = (s.buffer + data).slice(-MAX_BUFFER);
      for (const l of s.listeners) l('data', data);
    };
    proc.onData(d => { s.pending += d; if (!s.timer) s.timer = setTimeout(flush, FLUSH_MS); });
    proc.onExit(({ exitCode }) => {
      clearTimeout(s.timer); flush();
      s.exited = true; s.exitCode = exitCode;
      for (const l of s.listeners) l('exit', exitCode);
    });
    sessions.set(id, s);
    // comando da eseguire appena la shell è pronta (aperto da un'altra estensione): al primo output
    // (il prompt); scritto prima, il terminale lo scarterebbe mentre la shell si prepara
    if (command) {
      let sent = false;
      const go = () => { if (sent || s.exited) return; sent = true; proc.write(`${command}\r`); };
      const first = proc.onData(() => { first.dispose(); setTimeout(go, 60); });
      setTimeout(go, 2000);
    }
    return s;
  }
  function close(s) {
    try { if (!s.exited) s.proc.kill(); } catch { /* già uscita */ }
    clearTimeout(s.timer);
    for (const l of s.listeners) l('closed', null);
    sessions.delete(s.id);
  }

  // ---- agenti: comandi da lanciare nella shell del progetto, decisi dall'utente (nome, comando e
  // come scrivere il riferimento a un file: {path}, {line}, {start}, {end}) ----
  const MAX_AGENTS = 20;
  const CTRL_RE = /[\u0000-\u001f\u007f]/;
  function checkAgent(a) {
    const b = a && typeof a === 'object' ? a : {};
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 40 || CTRL_RE.test(name)) throw ctx.error(400, 'agent_name');
    const command = typeof b.command === 'string' ? b.command.trim() : '';
    if (!command || command.length > 2000 || CTRL_RE.test(command)) throw ctx.error(400, 'agent_command', { name });
    const tpl = (v, def) => {
      const x = typeof v === 'string' ? v : def;
      if (x.length > 200 || CTRL_RE.test(x)) throw ctx.error(400, 'agent_mention', { name });
      return x;
    };
    if (typeof b.id !== 'string' || !/^[a-z0-9]{4,32}$/.test(b.id)) throw ctx.error(400, 'agent_name');
    const out = { id: b.id, name, command, mention: tpl(b.mention, '@{path}'), mentionLines: tpl(b.mentionLines, '@{path}#{start}-{end}') };
    if (b.commands !== undefined && b.commands !== null) {
      const c = checkCommands(b.commands);
      if (!c) throw ctx.error(400, 'agent_commands', { name });
      out.commands = c;
    }
    return out;
  }
  // comandi rapidi dell'agente (assenti: quelli predefiniti del suo tipo): { label, key } con un
  // tasto dell'elenco o { label, text } con il testo da scrivere (una riga)
  const MAX_COMMANDS = 30;
  const COMMAND_KEYS = ['esc', 'shift-tab', 'tab', 'enter', 'ctrl-c', 'ctrl-d', 'ctrl-l', 'ctrl-o', 'ctrl-r', 'ctrl-t', 'ctrl-y', 'up', 'down'];
  function checkCommands(v) {
    if (!Array.isArray(v) || v.length > MAX_COMMANDS) return null;
    const out = [];
    for (const c of v) {
      if (!c || typeof c !== 'object' || typeof c.label !== 'string') return null;
      const label = c.label.trim();
      if (!label || label.length > 40 || CTRL_RE.test(label)) return null;
      const hasKey = typeof c.key === 'string', hasText = typeof c.text === 'string';
      if (hasKey && !hasText && COMMAND_KEYS.includes(c.key)) out.push({ label, key: c.key });
      else if (hasText && !hasKey && c.text && c.text.length <= 200 && !CTRL_RE.test(c.text)) out.push({ label, text: c.text });
      else return null;
    }
    return out;
  }
  function checkAgents(list) {
    if (!Array.isArray(list) || list.length > MAX_AGENTS) throw ctx.error(400, 'agents_invalid');
    const ids = new Set();
    return list.map(a => { const x = checkAgent(a); if (ids.has(x.id)) throw ctx.error(400, 'agents_invalid'); ids.add(x.id); return x; });
  }
  const agents = () => ctx.config.get('terminalAgents')?.agents || [];
  const config = {
    terminalAgents: {
      empty: { agents: [] },
      validate(value) {
        if (!value || typeof value !== 'object') throw ctx.error.config('agents_invalid');
        try { checkAgents(value.agents); } catch { throw ctx.error.config('agents_invalid'); }
      },
      // import in unione: gli agenti nuovi si aggiungono, quelli con lo stesso id restano
      merge(current, incoming) {
        const have = new Set((current?.agents || []).map(a => a.id));
        return { agents: [...(current?.agents || []), ...(incoming?.agents || []).filter(a => !have.has(a.id))].slice(0, MAX_AGENTS) };
      },
    },
  };

  return {
    config,
    handlers: {
      agents(req, res) { res.json({ agents: agents() }); },
      saveAgents(req, res) { const list = checkAgents(req.body?.agents); ctx.config.set('terminalAgents', { agents: list }); res.json({ agents: list }); },
      info(req, res) { res.json({ available: !!pty, error: pty ? null : ptyError, shells: shells(), platform: process.platform, home: os.homedir() }); },
      list(req, res) { res.json({ sessions: [...sessions.values()].map(info) }); },
      create(req, res) { res.json({ session: info(create(req.body || {})) }); },
      // SSE: l'output conservato, poi quello nuovo; exit quando la shell finisce
      stream(req, res) {
        const s = sessionOr404(req.params.id);
        const send = ctx.sse(res);
        send('init', info(s));
        if (s.buffer) send('data', s.buffer);
        if (s.exited) send('exit', s.exitCode);
        const l = (type, data) => { send(type, data); if (type === 'closed') send.end(); };
        s.listeners.add(l);
        req.on('close', () => s.listeners.delete(l));
      },
      input(req, res) {
        const s = sessionOr404(req.params.id);
        const data = req.body?.data;
        if (typeof data !== 'string' || data.length > MAX_INPUT) throw ctx.error(400, 'input_invalid');
        if (!s.exited) s.proc.write(data);
        res.json({ ok: true });
      },
      resize(req, res) {
        const s = sessionOr404(req.params.id);
        const c = size(req.body?.cols, null, 500), r = size(req.body?.rows, null, 300);
        if (c == null || r == null) throw ctx.error(400, 'size_invalid');
        if (!s.exited && (c !== s.cols || r !== s.rows)) { try { s.proc.resize(c, r); } catch { /* appena uscita */ } }
        s.cols = c; s.rows = r;
        res.json({ ok: true });
      },
      rename(req, res) {
        const s = sessionOr404(req.params.id);
        const title = String(req.body?.title ?? '').trim();
        if (!title || title.length > 80 || /[\u0000-\u001f]/.test(title)) throw ctx.error(400, 'title_invalid');
        s.title = title;
        res.json({ session: info(s) });
      },
      close(req, res) { close(sessionOr404(req.params.id)); res.json({ ok: true }); },
      // xterm.js dai pacchetti npm dell'estensione
      vendor(req, res) {
        const entry = VENDOR[req.params.file];
        if (!entry) throw ctx.error(404, 'file_not_found');
        const file = require.resolve(entry[0]);
        res.setHeader('Content-Type', `${entry[1]}; charset=utf-8`);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(fs.readFileSync(file, 'utf8'));
      },
    },
    // per il dialogo di aggiornamento e il riavvio: le shell aperte si chiudono
    running: () => [...sessions.values()].filter(s => !s.exited).map(s => ({ key: 'running.session', params: { title: s.title } })),
    shutdown() { for (const s of [...sessions.values()]) close(s); },
  };
};
