'use strict';
// Local dashboard server: watches Claude's session folders, pushes the list over SSE,
// stores nicknames/pins/notes in its own folder. Never writes to Claude's folders.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { pipeline } = require('stream');
const { loadSnapshot } = require('./sessions');

const HOME = os.homedir();
const DEFAULT_INSTANCES = [
  { label: 'Personal', dataDir: path.join(HOME, 'Library/Application Support/Claude') },
  { label: 'Work', dataDir: path.join(HOME, 'Library/Application Support/Claude-Work') },
];
const DEFAULT_SETTINGS = { showIdle: false, showHidden: false, sort: 'status', notify: false, group: false, order: [] };
const SORTS = ['status', 'recent', 'name', 'account', 'manual'];
const NEWS = new Set(['needs_input', 'working', 'done']); // a change into one of these marks the chat as new
const LIMITS = { nickname: 80, note: 500, order: 500 };
const BODY_MAX = 32 * 1024; // room for a hand-made order of 500 chat ids
const SWEEP_MS = 30_000; // dead processes, quiet chats, SSE keep-alive
const DEBOUNCE_MS = 200;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

const deepLink = (sessionId) => 'claude://code/continue?session=' + encodeURIComponent(sessionId) + '&source=desktop_action';

// Finds the main process of one Claude instance in `ps -axo pid=,command=` output.
// Two accounts are two processes of the same app, told apart only by --user-data-dir.
function findPid(psOutput, instance) {
  for (const line of psOutput.split('\n')) {
    const m = /^\s*(\d+)\s+(\S*\/Claude\.app\/Contents\/MacOS\/Claude)(?: (.*))?$/.exec(line);
    if (!m) continue;
    const args = m[3] || '';
    const flag = '--user-data-dir=' + instance.dataDir;
    const at = args.indexOf(flag);
    const hasDir = at !== -1 && (args.length === at + flag.length || args[at + flag.length] === ' ');
    if (instance.isDefault ? !args.includes('--user-data-dir=') : hasDir) return Number(m[1]);
  }
  return 0;
}

const exec = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 10_000 }, (e, stdout) => (e ? reject(e) : resolve(stdout)));
});

// Focuses the running instance and hands it the deep link, addressed by process id (see focus.js).
// It never launches Claude: `open -n` on a data folder that is already in use starts a duplicate instance.
// The process of each instance, remembered between clicks: listing every process takes seconds on a busy Mac.
const pids = new Map();
// The last argument stands in for running a program, in tests.
async function focusInstance(instance, sessionId, run = exec) {
  const show = async (pid) => !!pid && (await run('/usr/bin/osascript', ['-l', 'JavaScript', path.join(__dirname, 'focus.js'), String(pid), deepLink(sessionId)])).trim() !== 'not-running';
  if (await show(pids.get(instance.dataDir))) return true;
  // Not known yet, or that Claude has quit since: look it up.
  const pid = findPid(await run('/bin/ps', ['-axo', 'pid=,command=']), instance);
  pids.set(instance.dataDir, pid);
  return show(pid);
}

// A macOS notification, posted by the system's own osascript. The texts are passed as arguments, never as script.
const notifyMac = (title, body) => exec('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, body || ' ']);

// Returns the cleaned patch, or a string describing what is wrong with it.
function validatePatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const out = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === 'nickname' || k === 'note') {
      if (typeof v !== 'string') return k + ' must be a string';
      if (v.length > LIMITS[k]) return k + ' is longer than ' + LIMITS[k] + ' characters';
      out[k] = v.trim();
    } else if (k === 'pinned' || k === 'hidden' || k === 'parked') {
      if (typeof v !== 'boolean') return k + ' must be true or false';
      out[k] = v;
    } else return 'unknown field ' + k;
  }
  return out;
}

function validateSettings(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const out = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === 'sort') {
      if (!SORTS.includes(v)) return 'sort must be one of ' + SORTS.join(', ');
    } else if (k === 'showIdle' || k === 'showHidden' || k === 'notify' || k === 'group') {
      if (typeof v !== 'boolean') return k + ' must be true or false';
    } else if (k === 'order') {
      // the hand-made card order ("manual" sort): chat ids, first card first
      if (!Array.isArray(v) || v.length > LIMITS.order || !v.every((id) => typeof id === 'string' && /^[\w-]{1,100}$/.test(id))) return 'order must be a list of at most ' + LIMITS.order + ' chat ids';
    } else return 'unknown setting ' + k;
    out[k] = v;
  }
  return out;
}

function createApp({ home = path.join(HOME, '.claude-dashboard'), liveDir = path.join(HOME, '.claude/sessions'), projectsDir = path.join(HOME, '.claude/projects'), port = 4777, opener, notifier = notifyMac } = {}) {
  const stateFile = path.join(home, 'state.json');
  const config = readJson(path.join(home, 'config.json'), {});
  const instances = (Array.isArray(config.instances) && config.instances.length ? config.instances : DEFAULT_INSTANCES)
    .filter((i) => i && typeof i.label === 'string' && typeof i.dataDir === 'string')
    .map((i) => ({ label: i.label, dataDir: i.dataDir, isDefault: path.resolve(i.dataDir) === DEFAULT_INSTANCES[0].dataDir }));
  const saved = readJson(stateFile, {});
  const state = {
    sessions: saved.sessions && typeof saved.sessions === 'object' ? saved.sessions : {},
    settings: { ...DEFAULT_SETTINGS, ...(validateSettings(saved.settings) instanceof Object ? saved.settings : {}) },
  };
  const focus = opener || focusInstance;

  const cache = new Map();
  const clients = new Set();
  let sessions = [];
  let payload = '';

  // Status of each chat at the last look, to spot a change. Empty at start, so nothing is new on first sight.
  const lastStatus = new Map();
  const load = () => loadSnapshot({ instances, liveDir, projectsDir, userState: state.sessions, cache });

  // A chat that starts working, finishes, or starts waiting for you is marked unseen until you click it.
  // Going idle or its Claude quitting is not news.
  function markChanged() {
    let marked = false;
    for (const s of sessions) {
      const before = lastStatus.get(s.id);
      lastStatus.set(s.id, s.status);
      if (!before || before === s.status || s.parked) continue; // a parked chat is not news: you are not working on it now
      // Sent from here, so it arrives whether or not the board is open in a browser.
      // One notification per change: it needs you, or it was working and has stopped (finished, or its Claude quit).
      const what = s.status === 'needs_input' ? ' needs you' : before !== 'working' ? '' : s.status === 'not_running' ? ' stopped: Claude is not running' : ' finished';
      if (what && state.settings.notify && !s.hidden) Promise.resolve(notifier((s.nickname || s.title) + what, s.statusText)).catch(() => {});
      if (!NEWS.has(s.status) || s.isNew) continue;
      state.sessions[s.id] = { ...state.sessions[s.id], unseen: true };
      marked = true;
    }
    return marked;
  }

  function seen(id) {
    if (!state.sessions[id] || !state.sessions[id].unseen) return;
    delete state.sessions[id].unseen;
    if (!Object.keys(state.sessions[id]).length) delete state.sessions[id];
    writeJsonAtomic(stateFile, state);
    refresh();
  }

  function refresh() {
    sessions = load();
    if (markChanged()) { writeJsonAtomic(stateFile, state); sessions = load(); }
    const next = JSON.stringify({ sessions, settings: state.settings, accounts: instances.map((i) => i.label) });
    if (next === payload) return;
    payload = next;
    for (const res of clients) res.write('data: ' + payload + '\n\n');
  }

  let timer = null;
  const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; refresh(); }, DEBOUNCE_MS); };

  const watchers = new Map();
  function watchAll() {
    const dirs = [liveDir, ...instances.map((i) => path.join(i.dataDir, 'claude-code-sessions'))];
    for (const dir of dirs) {
      if (watchers.has(dir)) continue;
      try {
        const w = fs.watch(dir, { recursive: true }, schedule);
        w.on('error', () => { w.close(); watchers.delete(dir); });
        watchers.set(dir, w);
      } catch { /* folder not there yet (instance never started): retried on the next sweep */ }
    }
  }

  const sweep = setInterval(() => {
    watchAll();
    refresh();
    for (const res of clients) res.write(': keep-alive\n\n');
  }, SWEEP_MS);
  sweep.unref();

  const send = (res, code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      let tooLarge = false;
      // Past the cap the rest is discarded unread, so the client still gets a clean 400.
      req.on('data', (c) => { if (tooLarge) return; data += c; if (data.length > BODY_MAX) { tooLarge = true; data = ''; } });
      req.on('end', () => {
        if (tooLarge) return reject(new Error('request body too large'));
        try { resolve(JSON.parse(data || '{}')); } catch { reject(new Error('invalid JSON')); }
      });
      req.on('error', reject);
    });
  }

  // The only files served, by exact path.
  const pub = (file) => path.join(__dirname, 'public', file);
  const FILES = {
    '/': [pub('index.html'), 'text/html; charset=utf-8'],
    '/bar': [pub('bar.html'), 'text/html; charset=utf-8'],
    '/shared.js': [pub('shared.js'), 'text/javascript; charset=utf-8'],
  };
  const allowedHosts = () => {
    const p = server.address().port;
    return ['127.0.0.1:' + p, 'localhost:' + p];
  };

  async function handle(req, res) {
    // Only this machine's own page may talk to the server (blocks DNS rebinding and cross-site writes).
    const hosts = allowedHosts();
    if (!hosts.includes(req.headers.host)) return send(res, 403, { error: 'forbidden host' });
    const url = new URL(req.url, 'http://127.0.0.1');

    const file = req.method === 'GET' && Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
    if (file) {
      res.writeHead(200, {
        'Content-Type': file[1], 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      });
      // pipeline, not pipe: it closes the file when the page load is dropped half-way; pipe left it open for good.
      return pipeline(fs.createReadStream(file[0]), res, () => {});
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 3000\ndata: ' + payload + '\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (req.method !== 'PUT' && req.method !== 'POST') return send(res, 404, { error: 'not found' });
    const origin = req.headers.origin;
    if (!origin || !hosts.some((h) => origin === 'http://' + h)) return send(res, 403, { error: 'forbidden origin' });
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'JSON only' });

    let body;
    try { body = await readBody(req); } catch (e) { return send(res, 400, { error: e.message }); }

    if (req.method === 'PUT' && url.pathname === '/api/settings') {
      const patch = validateSettings(body);
      if (typeof patch === 'string') return send(res, 400, { error: patch });
      Object.assign(state.settings, patch);
      writeJsonAtomic(stateFile, state);
      refresh();
      return send(res, 200, state.settings);
    }

    const m = /^\/api\/sessions\/([\w-]{1,100})(\/open)?$/.exec(url.pathname);
    const session = m && sessions.find((s) => s.id === m[1]);
    if (!session) return send(res, 404, { error: 'unknown session' });

    if (req.method === 'PUT' && !m[2]) {
      const patch = validatePatch(body);
      if (typeof patch === 'string') return send(res, 400, { error: patch });
      const { parked, ...rest } = patch;
      const next = { ...state.sessions[session.id], ...rest };
      // Parked by hand until you write in it again; brought into play by hand as if you had just written in it.
      if (parked !== undefined) { delete next.parkedAt; delete next.playAt; next[parked ? 'parkedAt' : 'playAt'] = Date.now(); }
      // when it was pinned: the newest pin takes the first place on the page
      if (!next.pinned) delete next.pinnedAt; else if (!next.pinnedAt) next.pinnedAt = Date.now();
      for (const k of Object.keys(next)) if (!next[k]) delete next[k];
      if (Object.keys(next).length) state.sessions[session.id] = next; else delete state.sessions[session.id];
      writeJsonAtomic(stateFile, state);
      refresh();
      return send(res, 200, next);
    }
    if (req.method === 'POST' && m[2]) {
      seen(session.id); // you clicked it: no longer new, whether or not its window can be shown
      const instance = instances.find((i) => i.label === session.account);
      if (session.source !== 'desktop' || !instance) return send(res, 409, { error: 'this chat is not in a Claude desktop window' });
      let found;
      try { found = await focus(instance, session.id); } catch (e) { console.error('open failed:', e.message); return send(res, 502, { error: 'Could not bring Claude to the front' }); }
      if (!found) return send(res, 409, { error: 'The ' + instance.label + ' Claude window is not running' });
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'not found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) send(res, 500, { error: 'internal error' }); else res.end(); });
  });

  return {
    server,
    start() {
      watchAll();
      refresh();
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server.address().port));
      });
    },
    stop() {
      clearInterval(sweep);
      clearTimeout(timer);
      for (const w of watchers.values()) w.close();
      for (const res of clients) res.end();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { createApp, findPid, focusInstance, deepLink, validatePatch, validateSettings };

if (require.main === module) {
  const port = Number(process.env.PORT) || 4777;
  createApp({ port }).start().then(
    (p) => console.log('Claude dashboard: http://127.0.0.1:' + p),
    (e) => { console.error(e.code === 'EADDRINUSE' ? 'Port ' + port + ' is in use: the dashboard is probably already running.' : e.message); process.exit(1); },
  );
}
