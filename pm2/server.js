// PM2: lista dei processi, azioni e log. Ogni chiamata esegue la CLI pm2.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const ACTIONS = new Set(['start', 'stop', 'restart', 'delete']);

module.exports = function createPm2(ctx) {
  const { PM2_TARGET_RE } = ctx.lib.validate;
  const npm = ctx.require('npm'); // opzionale: serve solo per avviare gli script dei progetti
  // Kelbo 2.51+: su Windows pm2.cmd/npm.cmd diventano "node <script>" senza shell; prima, invariati
  const commandLine = ctx.lib.system?.commandLine || ((command, args) => ({ command, args, shell: false }));

  // Avvia la CLI pm2; un errore di avvio (anche di commandLine) arriva come evento 'error'
  function spawnPm2(args) {
    try {
      const c = commandLine('pm2', args);
      return spawn(c.command, c.args, { env: { ...process.env }, windowsHide: true, shell: c.shell });
    } catch (e) {
      // stesso comportamento di un comando che non parte: solo l'evento 'error'
      const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
      process.nextTick(() => proc.emit('error', e));
      return proc;
    }
  }

  // Script npm da far avviare a pm2: su Windows npm-cli.js (pm2 non avvia npm.cmd), altrove "npm"
  function npmForPm2() {
    const c = commandLine('npm', []);
    return c.command === process.execPath && c.args.length ? c.args[0] : 'npm';
  }

  // Esegue pm2 con args e restituisce { code, out, err } (code null se pm2 non c'è)
  function runPm2(args, timeout = 15000) {
    return new Promise(resolve => {
      let out = '', err = '', done = false;
      const proc = spawnPm2(args);
      const finish = code => { if (!done) { done = true; clearTimeout(timer); resolve({ code, out, err }); } };
      const timer = setTimeout(() => { try { proc.kill(); } catch {} finish(-1); }, timeout);
      proc.stdout.on('data', d => out += d.toString());
      proc.stderr.on('data', d => err += d.toString());
      proc.on('error', () => finish(null));
      proc.on('close', finish);
    });
  }

  const processList = out => JSON.parse(out).map(p => ({
    id: p.pm_id, name: p.name, status: p.pm2_env?.status,
    pid: p.pid, cpu: p.monit?.cpu, memory: p.monit?.memory,
    uptime: p.pm2_env?.pm_uptime, restarts: p.pm2_env?.restart_time,
  }));

  return {
    // per l'estensione ports: processi PM2 (pid) e arresto
    services: {
      async processes() {
        const r = await runPm2(['jlist']);
        try { return r.code === null ? [] : processList(r.out).filter(p => p.pid).map(p => ({ name: p.name, pid: p.pid })); }
        catch { return []; }
      },
      async stop(name) {
        if (!PM2_TARGET_RE.test(String(name))) return false;
        return (await runPm2(['stop', String(name)])).code === 0;
      },
    },

    // Strumenti MCP (sola lettura)
    mcp: {
      async list() {
        const r = await runPm2(['jlist']);
        if (r.code === null) throw ctx.error(503, 'not_installed');
        try { return { processes: processList(r.out).map(p => ({ ...p, uptime: p.uptime ? new Date(p.uptime).toISOString() : null })) }; }
        catch { return { processes: [] }; }
      },
      async logs({ name, lines = 100 }) {
        if (typeof name !== 'string' || !PM2_TARGET_RE.test(name)) throw ctx.error(400, 'invalid_target');
        const n = Math.min(Math.max(parseInt(lines) || 100, 1), 1000);
        const r = await runPm2(['logs', name, '--lines', String(n), '--nostream', '--raw']);
        if (r.code === null) throw ctx.error(503, 'not_installed');
        const text = (r.out + r.err).split('\n');
        return { name, lines: text.slice(-n).join('\n'), truncated: text.length > n };
      },
    },

    handlers: {
      // Lista processi (pm2 jlist); vuota se pm2 non è installato
      list(req, res) {
        const proc = spawnPm2(['jlist']);
        let out = '';
        proc.stdout.on('data', d => out += d.toString());
        // Se pm2 non esiste arrivano sia 'error' sia 'close': si risponde una volta sola
        proc.on('error', () => { if (!res.headersSent) res.json([]); });
        proc.on('close', () => {
          if (res.headersSent) return;
          try {
            res.json(JSON.parse(out).map(p => ({
              id: p.pm_id, name: p.name, status: p.pm2_env?.status,
              pid: p.pid, cpu: p.monit?.cpu, memory: p.monit?.memory,
              uptime: p.pm2_env?.pm_uptime, restarts: p.pm2_env?.restart_time,
            })));
          } catch {
            res.json([]);
          }
        });
      },

      // start/stop/restart/delete su un processo; con projectId + script avvia
      // "npm run <script>" del progetto sotto pm2
      action(req, res) {
        const { action, target, projectId, script } = req.body;
        if (!ACTIONS.has(action)) throw ctx.error(400, 'action_unsupported', { action: String(action) });
        let args;
        if (action === 'start' && projectId) {
          if (!npm) throw ctx.error(400, 'npm_unavailable');
          const p = ctx.projects.get(projectId);
          if (!p) throw ctx.error(404, 'project_not_found', { id: String(projectId) });
          const scripts = npm.readPackage(p)?.scripts || {};
          if (typeof script !== 'string' || !Object.hasOwn(scripts, script)) {
            throw ctx.error(400, 'script_not_defined', { script: String(script) });
          }
          args = ['start', npmForPm2(), '--name', `${p.id}-${script}`, '--cwd', p.path, '--', 'run', script];
        } else {
          if (typeof target !== 'string' || !PM2_TARGET_RE.test(target)) throw ctx.error(400, 'invalid_target');
          args = [action, target];
        }
        const proc = spawnPm2(args);
        let out = '', err = '';
        proc.stdout.on('data', d => out += d.toString());
        proc.stderr.on('data', d => err += d.toString());
        proc.on('error', e => { if (!res.headersSent) ctx.error.send(res, 500, 'command_failed', { output: e.message }); });
        proc.on('close', code => {
          if (res.headersSent) return;
          if (code === 0) res.json({ ok: true, out });
          // l'output di pm2 resta com'è (non si traduce)
          else ctx.error.send(res, 500, 'command_failed', { output: (err || out || `exit ${code}`).trim() });
        });
      },

      // Log in streaming (SSE); ?name= per un solo processo, ?lines= righe iniziali
      logs(req, res) {
        const { name } = req.query;
        if (name != null && !PM2_TARGET_RE.test(name)) throw ctx.error(400, 'invalid_target');
        const lines = String(Math.min(Math.max(parseInt(req.query.lines) || 50, 1), 5000));
        const send = ctx.sse(res);
        const args = name ? ['logs', name, '--lines', lines] : ['logs', '--lines', lines];
        const proc = spawnPm2(args);
        proc.stdout.on('data', d => send('stdout', d.toString()));
        proc.stderr.on('data', d => send('stderr', d.toString()));
        proc.on('close', () => { send('exit', null); send.end(); }); // il frontend scrive "stream terminato"
        proc.on('error', e => { send('error', e.message); send.end(); });
        req.on('close', () => { try { proc.kill(); } catch {} });
      },
    },
  };
};
