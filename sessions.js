'use strict';
// Reads Claude desktop session records (read-only) and turns them into dashboard rows.
// classify/toSession are pure; loadSnapshot does the file reads.

const fs = require('fs');
const path = require('path');

const QUIET_MS = 3 * 60 * 1000; // busy but silent this long: may be stuck on a permission prompt
const PLAY_MS = 12 * 60 * 60 * 1000; // a chat you last wrote in this long ago is parked: out of the way, whatever Claude is doing in it

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v) => (typeof v === 'string' ? v : '');

// rec: desktop session record (or null for a terminal-only session)
// live: {status, statusUpdatedAt} of a running process, or null when none is running
function classify(rec, live, now, ask) {
  rec = rec || {};
  const summary = rec.postTurnSummary || {};
  // What the chat is waiting on you for: the turn summary's own field, or the question its turn ended with.
  // `ask` is the question in the turn's closing box, known only from the transcript: the record keeps just the recap.
  const needsAction = str(summary.needs_action).trim() || str((rec.turnWrapUp || {}).needsUser).trim() || str(ask).trim();
  const detail = str(summary.status_detail).trim() || str((rec.turnWrapUp || {}).description).trim();
  const lastActivityAt = num(rec.lastActivityAt);
  const turnEnd = num(rec.lastTurnEdgeAt) || lastActivityAt;
  const out = (status, statusText, statusSince, extra) => ({
    status, statusText, needsAction, statusSince: statusSince || lastActivityAt, quiet: false, ...extra,
  });

  if (!live) return out('not_running', needsAction || detail, lastActivityAt);

  const liveStatus = str(live.status);
  const liveSince = num(live.statusUpdatedAt);

  if (liveStatus.startsWith('awaiting_')) {
    return out('needs_input', needsAction || 'Waiting for you: ' + liveStatus.slice(9).replace(/_/g, ' '), liveSince);
  }
  if (liveStatus === 'waiting') {
    // Asking right now (a question or a permission prompt). What it waits for is its own; the record still describes the turn before.
    return out('needs_input', str(live.question) || 'Waiting for you' + (str(live.waitingFor) ? ': ' + str(live.waitingFor) : ''), liveSince);
  }
  if (liveStatus === 'busy') {
    // Quiet only when the transcript is known and stale; the desktop record is not touched mid-turn.
    const quiet = num(live.activityAt) > 0 && now - Math.max(liveSince, lastActivityAt, live.activityAt) > QUIET_MS;
    return out('working', detail, liveSince, { quiet });
  }
  if (rec.interruptedAwaitingPerson) return out('needs_input', needsAction || detail || 'Waiting for you', turnEnd);
  if (summary.status_category === 'blocked' || needsAction) return out('needs_input', needsAction || detail, turnEnd);
  if (summary.status_category && lastActivityAt > num(rec.lastFocusedAt)) return out('done', detail, turnEnd);
  return out('idle', detail, turnEnd);
}

function prUrl(rec) {
  const prs = Array.isArray(rec.prs) ? rec.prs : [];
  const pr = prs.find((p) => p && p.state === 'OPEN') || prs[prs.length - 1];
  const url = pr && str(pr.url);
  return /^https:\/\//.test(url) ? url : '';
}

function toSession(id, rec, live, account, user, now, transcript) {
  rec = rec || {};
  user = user || {};
  transcript = transcript || {};
  const cwd = str(rec.cwd) || str(live && live.cwd);
  const lastActivityAt = num(rec.lastActivityAt) || num(live && live.updatedAt);
  const state = classify(rec, live, now, transcript.ask);
  return {
    id,
    account,
    source: rec.sessionId ? 'desktop' : 'cli',
    title: str(rec.title) || str(live && live.name) || path.basename(cwd) || 'Untitled',
    nickname: str(user.nickname),
    pinned: !!user.pinned,
    pinnedAt: user.pinned ? Number(user.pinnedAt) || 0 : 0,
    note: str(user.note),
    hidden: !!user.hidden,
    isNew: !!user.unseen, // its status changed and you have not clicked it since
    cwd,
    model: str(rec.model),
    permissionMode: str(rec.permissionMode),
    effort: str(rec.effort),
    createdAt: num(rec.createdAt),
    branch: str(transcript.branch) === 'HEAD' ? '' : str(transcript.branch),
    lastMessage: str(transcript.text),
    lastMessageAt: num(transcript.at),
    lastReply: str(transcript.reply),
    activity: live && live.status === 'busy' ? str(transcript.activity) : '',
    contextTokens: num(transcript.contextTokens),
    prUrl: prUrl(rec),
    completedTurns: num(rec.completedTurns),
    lastActivityAt,
    ...state,
    // In play: you wrote in it (or brought it into play by hand) within PLAY_MS, and have not parked it by hand since.
    parked: Math.max(num(transcript.at), num(user.playAt)) <= Math.max(now - PLAY_MS, num(user.parkedAt)),
  };
}

function readJson(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null; // missing, half-written or malformed: skip, the next change event retries
  }
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

// <dataDir>/claude-code-sessions/<account>/<org>/local_<id>.json
function listDesktopFiles(dataDir) {
  const files = [];
  for (const acct of listDirs(path.join(dataDir, 'claude-code-sessions'))) {
    for (const org of listDirs(acct)) {
      let names = [];
      try { names = fs.readdirSync(org); } catch { /* gone */ }
      for (const n of names) if (/^local_[\w-]+\.json$/.test(n)) files.push(path.join(org, n));
    }
  }
  return files;
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const MESSAGE_MAX = 600;      // characters of the last sent message kept for a card
const CHUNK = 1024 * 1024;    // transcripts are read backwards in pieces of this size

const clip = (text, max) => (text.length > max ? text.slice(0, max) + '…' : text);
const flat = (text) => text.replace(/\s+/g, ' ').trim();

// A line the person typed (not a tool result, a system note or a compaction summary).
function humanMessage(j) {
  if (typeof j === 'string') { try { j = JSON.parse(j); } catch { return null; } }
  if (!j || j.type !== 'user' || j.isSidechain || j.isMeta || j.isCompactSummary || j.toolUseResult !== undefined) return null;
  if (j.origin && j.origin.kind !== 'human') return null;
  const c = j.message && j.message.content;
  const text = flat((typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => str(b.text)).join('\n') : '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' '));
  if (!text || (!j.origin && text.startsWith('<'))) return null; // older transcripts mark nothing; "<" opens injected notes
  return { text: clip(text, MESSAGE_MAX), at: Date.parse(j.timestamp) || 0, branch: str(j.gitBranch) };
}

// What one of Claude's lines says: its text, the tool it started last, and how full the context was.
function assistantLine(j) {
  if (!j || j.type !== 'assistant' || j.isSidechain || !j.message) return null;
  const blocks = Array.isArray(j.message.content) ? j.message.content.filter((b) => b && typeof b === 'object') : [];
  const reply = flat(blocks.filter((b) => b.type === 'text').map((b) => str(b.text)).join('\n'));
  const tool = blocks.filter((b) => b.type === 'tool_use').pop();
  const input = (tool && tool.input && typeof tool.input === 'object' && tool.input) || {};
  const what = str(input.description) || path.basename(str(input.file_path)) || str(input.pattern) || str(input.query) || str(input.url)
    || str(Array.isArray(input.questions) && input.questions[0] && input.questions[0].question); // AskUserQuestion
  const u = j.message.usage && typeof j.message.usage === 'object' ? j.message.usage : null;
  // The box a turn closes with (the wrap_up call): its question, or '' when it asks nothing.
  const box = blocks.filter((b) => b.type === 'tool_use' && /(^|_)wrap_up$/.test(str(b.name))).pop();
  return {
    ...(box && { ask: clip(flat(str(box.input && box.input.ask)), 200) }),
    reply: clip(reply, MESSAGE_MAX),
    activity: tool ? clip(flat(str(tool.name).replace(/^mcp__.*__/, '') + (what ? ': ' + what : '')), 160) : '',
    contextTokens: u ? num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens) : 0,
  };
}

const USER_LINE = Buffer.from('"type":"user"');
const ASSISTANT_LINE = Buffer.from('"type":"assistant"');

// Scans bytes [from, to) of a transcript from the end, back to the last message the person sent.
// `from` must be the start of a line. Returns {found, end}: `found` holds only what these bytes say
// (msg, reply, activity, contextTokens); `end` is just past the last complete line, so a line caught
// half-written is read again next time.
function scanBack(file, from, to) {
  const fd = fs.openSync(file, 'r');
  const found = {};
  let latest = true; // nothing from Claude or a tool seen yet, walking back from the end
  const take = (line) => {
    const isUser = line.includes(USER_LINE);
    if (!isUser && !line.includes(ASSISTANT_LINE)) return false;
    let j;
    try { j = JSON.parse(line.toString('utf8')); } catch { return false; }
    const msg = humanMessage(j);
    if (msg) { found.msg = msg; return true; }
    const a = assistantLine(j);
    if (a) {
      if (latest) found.activity = a.activity; // only the newest line says what is running now
      if (found.reply === undefined && a.reply) found.reply = a.reply;
      if (!found.contextTokens && a.contextTokens) found.contextTokens = a.contextTokens;
      if (found.ask === undefined && a.ask !== undefined) found.ask = a.ask; // the newest closing box wins
      latest = false;
    } else if (j && j.type === 'user' && !j.isSidechain && j.toolUseResult !== undefined && latest) {
      found.activity = ''; // the newest thing is a tool's result: Claude is thinking, not running a tool
      latest = false;
    }
    return false;
  };
  try {
    let pos = to;
    let carry = Buffer.alloc(0); // start of a line whose beginning is in an earlier chunk
    let end = -1;
    while (pos > from) {
      const start = Math.max(from, pos - CHUNK);
      const head = Buffer.alloc(pos - start);
      fs.readSync(fd, head, 0, head.length, start);
      const buf = carry.length ? Buffer.concat([head, carry]) : head;
      let stop = buf.length;
      for (let nl = buf.lastIndexOf(10); ; nl = nl > 0 ? buf.lastIndexOf(10, nl - 1) : -1) {
        const lineStart = nl + 1;
        if (nl === -1 && start > from) break; // the rest of this line is in the next chunk back
        if (end === -1) end = start + lineStart; // first break seen from the end: what follows is unfinished
        else if (stop > lineStart && take(buf.subarray(lineStart, stop))) return { found, end };
        stop = nl;
        if (nl === -1) break;
      }
      carry = buf.subarray(0, Math.max(stop, 0));
      pos = start;
    }
    return { found, end: end === -1 ? from : end };
  } finally {
    fs.closeSync(fd);
  }
}

// A chat's transcript: ~/.claude/projects/<cwd with non-alphanumerics as dashes>/<cli session id>.jsonl
// Returns {mtimeMs, text, at, branch, reply, activity, contextTokens}. After the first read only the bytes added since are looked at.
function readTranscript(projectsDir, cwd, id, cache) {
  if (!projectsDir || typeof cwd !== 'string' || !/^[\w-]+$/.test(str(id))) return null;
  const file = path.join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl');
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  let hit = cache.get(file);
  if (!hit || st.size < hit.end) hit = { end: 0, text: '', at: 0, branch: '', reply: '', activity: '', ask: '', contextTokens: 0 }; // new, or rewritten shorter
  if (hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
    try {
      const { found, end } = scanBack(file, hit.end, st.size);
      const { msg, ...rest } = found;
      // A new message from you starts a new exchange: the reply, activity and question shown before belong to the old one.
      hit = { ...hit, ...(msg && { ...msg, reply: '', activity: '', ask: '' }), ...rest, end };
    } catch { /* unreadable right now: keep what is known, try again on the next change */ }
    hit.mtimeMs = st.mtimeMs;
    hit.size = st.size;
    cache.set(file, hit);
  }
  return hit;
}

function readLive(liveDir, isAlive) {
  let names = [];
  try { names = fs.readdirSync(liveDir); } catch { /* none */ }
  const live = [];
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue;
    const j = readJson(path.join(liveDir, n));
    if (j && Number.isInteger(j.pid) && isAlive(j.pid)) live.push(j);
  }
  return live;
}

// The fields the dashboard uses; the rest of the ~75 KB record is dropped after parsing.
const KEEP = ['sessionId', 'cliSessionId', 'effort', 'createdAt', 'cwd', 'title', 'isArchived', 'model', 'permissionMode', 'completedTurns', 'lastActivityAt',
  'lastFocusedAt', 'lastTurnEdgeAt', 'postTurnSummary', 'turnWrapUp', 'interruptedAwaitingPerson', 'prs'];

// cache: Map(file -> {mtimeMs, size, rec}) so unchanged records are not re-read.
function readDesktop(dataDir, cache) {
  const recs = [];
  for (const file of listDesktopFiles(dataDir)) {
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    let hit = cache.get(file);
    if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
      const full = readJson(file);
      const rec = full && typeof full.sessionId === 'string' ? Object.fromEntries(KEEP.map((k) => [k, full[k]])) : null;
      // A record caught mid-write keeps its last good copy and is re-read on the next pass.
      if (rec || !hit) {
        hit = { mtimeMs: st.mtimeMs, size: st.size, rec };
        cache.set(file, hit);
      }
    }
    if (hit.rec && !hit.rec.isArchived) recs.push(hit.rec);
  }
  return recs;
}

// instances: [{label, dataDir}]; userState: {[sessionId]: {nickname, pinned, note, hidden, parkedAt, playAt}}
function loadSnapshot({ instances, liveDir, projectsDir = '', userState = {}, cache = new Map(), now = Date.now(), isAlive = pidAlive }) {
  const live = readLive(liveDir, isAlive);
  // A running chat's own session id wins: it changes when a chat is resumed.
  const row = (id, rec, l, account) => {
    const t = readTranscript(projectsDir, (l && l.cwd) || (rec && rec.cwd), (l && l.sessionId) || (rec && rec.cliSessionId), cache);
    if (l) l.activityAt = t ? t.mtimeMs : 0;
    if (l) l.question = t && t.activity.startsWith('AskUserQuestion: ') ? t.activity.slice(17) : ''; // what a waiting chat asks
    return toSession(id, rec, l, account, userState[id], now, t);
  };
  const liveByHost = new Map();
  for (const l of live) if (typeof l.hostSessionId === 'string') liveByHost.set(l.hostSessionId, l);

  const sessions = [];
  const seen = new Set();
  for (const inst of instances) {
    for (const rec of readDesktop(inst.dataDir, cache)) {
      if (seen.has(rec.sessionId)) continue;
      seen.add(rec.sessionId);
      sessions.push(row(rec.sessionId, rec, liveByHost.get(rec.sessionId) || null, inst.label));
    }
  }
  // Running sessions with no desktop record: plain `claude` in a terminal.
  for (const l of live) {
    if (seen.has(l.hostSessionId) || typeof l.sessionId !== 'string') continue;
    if (l.entrypoint === 'claude-desktop') continue; // desktop chat of an instance not in config, or archived
    const id = 'cli_' + l.sessionId;
    sessions.push(row(id, null, l, 'Terminal'));
  }
  return sessions;
}

module.exports = { humanMessage, assistantLine, classify, toSession, loadSnapshot, listDesktopFiles, QUIET_MS, PLAY_MS };
