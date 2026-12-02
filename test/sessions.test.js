'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { classify, toSession, loadSnapshot, humanMessage, assistantLine, QUIET_MS, PLAY_MS } = require('../sessions');

const NOW = 1_800_000_000_000;
const idle = { status: 'idle', statusUpdatedAt: NOW - 5000 };
const busy = { status: 'busy', statusUpdatedAt: NOW - 5000 };
const rec = (over = {}) => ({
  sessionId: 'local_a', title: 'T', cwd: '/w/proj', lastActivityAt: NOW - 6000, lastFocusedAt: NOW - 1000,
  lastTurnEdgeAt: NOW - 6000, postTurnSummary: { status_category: 'completed', status_detail: 'did the thing', needs_action: '' },
  ...over,
});

test('classify: awaiting_* live status is needs input', () => {
  const c = classify(rec(), { status: 'awaiting_approval', statusUpdatedAt: NOW - 10 }, NOW);
  assert.equal(c.status, 'needs_input');
  assert.equal(c.statusText, 'Waiting for you: approval');
  assert.equal(c.statusSince, NOW - 10);
});

test('regression: a chat asking a question right now (live status "waiting") needs input, it used to show as idle', () => {
  const live = { status: 'waiting', waitingFor: 'input needed', statusUpdatedAt: NOW - 10 };
  const c = classify(rec(), live, NOW);
  assert.equal(c.status, 'needs_input');
  assert.equal(c.statusText, 'Waiting for you: input needed');
  assert.equal(c.statusSince, NOW - 10);
  // the question itself, when the transcript shows it, and never the previous turn's leftover request
  const stale = rec({ postTurnSummary: { status_category: 'blocked', needs_action: 'old request' } });
  assert.equal(classify(stale, { ...live, question: 'How should I handle them?' }, NOW).statusText, 'How should I handle them?');
  assert.equal(classify(stale, live, NOW).statusText, 'Waiting for you: input needed');
  assert.equal(classify(rec(), { status: 'waiting', statusUpdatedAt: NOW }, NOW).statusText, 'Waiting for you');
});

test('regression: the question a waiting chat asks is read from its transcript', () => {
  const line = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: 'How should I  handle them?', options: [] }] } }] } };
  assert.equal(assistantLine(line).activity, 'AskUserQuestion: How should I handle them?');
});

test('classify: busy is working, even when the last turn was blocked', () => {
  const c = classify(rec({ postTurnSummary: { status_category: 'blocked', needs_action: 'pick one' } }), busy, NOW);
  assert.equal(c.status, 'working');
  assert.equal(c.quiet, false);
});

test('classify: busy with no activity for a while is flagged quiet', () => {
  const old = NOW - QUIET_MS - 1;
  const c = classify(rec({ lastActivityAt: old }), { status: 'busy', statusUpdatedAt: old, activityAt: old }, NOW);
  assert.equal(c.status, 'working');
  assert.equal(c.quiet, true);
});

test('regression: a busy chat mid-turn is not flagged quiet when its transcript was just written', () => {
  // The desktop record and status stamp stay old for the whole turn; only the transcript moves.
  const old = NOW - 3_600_000;
  const live = { status: 'busy', statusUpdatedAt: old };
  assert.equal(classify(rec({ lastActivityAt: old }), { ...live, activityAt: NOW - 2000 }, NOW).quiet, false);
  assert.equal(classify(rec({ lastActivityAt: old }), live, NOW).quiet, false, 'unknown transcript: no guess');
});

test('regression: loadSnapshot reads transcript activity for busy chats', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const old = Date.now() - 3_600_000; // real clock here: the transcript's mtime is real
  const inst = f.mk('Personal', { 'local_a.json': rec({ lastActivityAt: old }) });
  f.live(1, { sessionId: 'cli-1', hostSessionId: 'local_a', status: 'busy', statusUpdatedAt: old, cwd: '/w/my proj', entrypoint: 'claude-desktop' });
  const dir = path.join(f.root, 'projects', '-w-my-proj');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cli-1.jsonl'), '{}');
  const opts = { instances: [inst], liveDir: f.liveDir, projectsDir: path.join(f.root, 'projects'), isAlive: () => true };
  assert.equal(loadSnapshot({ ...opts, now: Date.now() })[0].quiet, false);
  assert.equal(loadSnapshot({ ...opts, now: Date.now() + QUIET_MS + 1000 })[0].quiet, true);
});

test('classify: busy with an old status stamp but recent activity is not quiet', () => {
  const c = classify(rec({ lastActivityAt: NOW - 1000 }), { status: 'busy', statusUpdatedAt: NOW - 3_600_000, activityAt: NOW - 3_600_000 }, NOW);
  assert.equal(c.quiet, false);
});

test('classify: idle + blocked or needs_action or interrupted is needs input', () => {
  assert.equal(classify(rec({ postTurnSummary: { status_category: 'blocked', status_detail: 'stuck' } }), idle, NOW).status, 'needs_input');
  const c = classify(rec({ postTurnSummary: { status_category: 'completed', needs_action: 'Approve the MR' } }), idle, NOW);
  assert.equal(c.status, 'needs_input');
  assert.equal(c.statusText, 'Approve the MR');
  assert.equal(classify(rec({ interruptedAwaitingPerson: { at: 1 } }), idle, NOW).status, 'needs_input');
});

test('classify: idle + finished turn not yet viewed is done; viewed is idle', () => {
  assert.equal(classify(rec({ lastFocusedAt: NOW - 9000 }), idle, NOW).status, 'done');
  assert.equal(classify(rec({ lastFocusedAt: NOW - 9000, postTurnSummary: { status_category: 'review_ready' } }), idle, NOW).status, 'done');
  assert.equal(classify(rec(), idle, NOW).status, 'idle');
});

test('classify: no live process is not running, whatever the record says', () => {
  const c = classify(rec({ postTurnSummary: { status_category: 'blocked', needs_action: 'x' } }), null, NOW);
  assert.equal(c.status, 'not_running');
});

test('classify: text falls back from status_detail to turnWrapUp', () => {
  assert.equal(classify(rec({ postTurnSummary: null, turnWrapUp: { description: 'wrapped' } }), idle, NOW).statusText, 'wrapped');
});

test('classify: empty or wrong-typed records never throw and read as idle', () => {
  for (const r of [{}, null, { postTurnSummary: 'x', lastActivityAt: 'y', turnWrapUp: 7 }]) {
    const c = classify(r, { status: 42 }, NOW);
    assert.equal(c.status, 'idle');
    assert.equal(c.statusText, '');
  }
});

test('toSession: merges user state and picks an https PR link only', () => {
  const s = toSession('local_a', rec({ prs: [{ url: 'javascript:alert(1)', state: 'OPEN' }] }), idle, 'Work', { nickname: 'N', pinned: 1 }, NOW);
  assert.equal(s.nickname, 'N');
  assert.equal(s.pinned, true);
  assert.equal(s.prUrl, '');
  const s2 = toSession('local_a', rec({ prs: [{ url: 'https://x/1', state: 'MERGED' }, { url: 'https://x/2', state: 'OPEN' }] }), idle, 'Work', null, NOW);
  assert.equal(s2.prUrl, 'https://x/2');
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-'));
  const mk = (label, files) => {
    const dir = path.join(root, label, 'claude-code-sessions', 'acct', 'org');
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));
    return { label, dataDir: path.join(root, label) };
  };
  const liveDir = path.join(root, 'live');
  fs.mkdirSync(liveDir);
  const live = (pid, body) => fs.writeFileSync(path.join(liveDir, pid + '.json'), JSON.stringify({ pid, ...body }));
  return { root, mk, liveDir, live };
}

test('loadSnapshot: joins both instances with live processes and skips junk', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const personal = f.mk('Personal', {
    'local_a.json': rec({ sessionId: 'local_a' }),
    'local_arch.json': rec({ sessionId: 'local_arch', isArchived: true }),
    'local_bad.json': '{"sessionId": "local_bad", "tit',
    'deleted_local_x.json': rec({ sessionId: 'local_x' }),
  });
  const work = f.mk('Work', { 'local_b.json': rec({ sessionId: 'local_b' }), 'local_c.json': rec({ sessionId: 'local_c' }) });
  f.live(1, { sessionId: 'c1', hostSessionId: 'local_a', status: 'busy', statusUpdatedAt: NOW, entrypoint: 'claude-desktop' });
  f.live(2, { sessionId: 'c2', hostSessionId: 'local_b', status: 'busy', statusUpdatedAt: NOW, entrypoint: 'claude-desktop' }); // dead pid
  f.live(3, { sessionId: 'c3', status: 'idle', cwd: '/w/term', entrypoint: 'cli' });
  f.live(4, { sessionId: 'c4', hostSessionId: 'local_gone', status: 'idle', entrypoint: 'claude-desktop' });
  fs.writeFileSync(path.join(f.liveDir, '1.abc.key'), 'secret');

  const got = loadSnapshot({
    instances: [personal, work], liveDir: f.liveDir, now: NOW, isAlive: (pid) => pid !== 2,
    userState: { local_c: { hidden: true } },
  });
  const by = Object.fromEntries(got.map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(by).sort(), ['cli_c3', 'local_a', 'local_b', 'local_c']);
  assert.equal(by.local_a.status, 'working');
  assert.equal(by.local_a.account, 'Personal');
  assert.equal(by.local_b.status, 'not_running'); // its process record is stale
  assert.equal(by.local_b.account, 'Work');
  assert.equal(by.local_c.hidden, true);
  assert.equal(by.cli_c3.source, 'cli');
  assert.equal(by.cli_c3.title, 'term');
});

test('loadSnapshot: a record caught half-written keeps its last good copy', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const inst = f.mk('Personal', { 'local_a.json': rec({ title: 'Good' }) });
  const cache = new Map();
  const opts = { instances: [inst], liveDir: f.liveDir, now: NOW, cache };
  assert.equal(loadSnapshot(opts)[0].title, 'Good');
  fs.writeFileSync(path.join(inst.dataDir, 'claude-code-sessions/acct/org/local_a.json'), '{"sessionId":"local_a","ti');
  assert.equal(loadSnapshot(opts)[0].title, 'Good');
});

test('loadSnapshot: missing folders give an empty list, not an error', () => {
  assert.deepEqual(loadSnapshot({ instances: [{ label: 'X', dataDir: '/nonexistent/x' }], liveDir: '/nonexistent/y' }), []);
});

test('parked rule: a chat is in play only while you wrote in it within 12 hours, whatever Claude is doing in it', () => {
  const at = (wroteAgo, live, user) => toSession('local_a', rec({ lastActivityAt: NOW - 1000 }), live, 'Work', user, NOW, wroteAgo === null ? null : { at: NOW - wroteAgo });
  assert.equal(at(6000, idle).parked, false);
  assert.equal(at(PLAY_MS - 1000, idle).parked, false);
  assert.equal(at(PLAY_MS + 1000, idle).parked, true);
  assert.equal(at(PLAY_MS + 1000, busy).parked, true, 'working, but not a chat you are on');
  assert.equal(at(PLAY_MS + 1000, { status: 'waiting', statusUpdatedAt: NOW }).parked, true, 'needs input, but not now');
  assert.equal(at(null, busy).parked, true, 'you never wrote in it');
  // by hand: parked until you write in it again; brought into play as if you had just written in it
  assert.equal(at(6000, idle, { parkedAt: NOW - 1000 }).parked, true);
  assert.equal(at(500, idle, { parkedAt: NOW - 1000 }).parked, false, 'written in after it was parked');
  assert.equal(at(PLAY_MS * 3, idle, { playAt: NOW - 1000 }).parked, false);
  assert.equal(at(PLAY_MS * 3, idle, { playAt: NOW - PLAY_MS - 1000 }).parked, true);
  assert.equal(PLAY_MS, 12 * 3600 * 1000);
});

const human = (text, ts, over = {}) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: new Date(ts).toISOString(), gitBranch: 'feat/x', message: { role: 'user', content: text }, ...over });

test('humanMessage: only what the person typed counts', () => {
  assert.equal(humanMessage(human('  fix   the\nbug ', NOW)).text, 'fix the bug');
  assert.equal(humanMessage(human([{ type: 'text', text: 'see image' }, { type: 'image' }], NOW)).text, 'see image');
  assert.equal(humanMessage(human('x'.repeat(5000), NOW)).text.length, 601);
  assert.equal(humanMessage(human([{ type: 'tool_result', content: 'out' }], NOW, { origin: undefined, toolUseResult: 'out' })), null);
  assert.equal(humanMessage(human('nudge', NOW, { origin: { kind: 'system' } })), null);
  assert.equal(humanMessage(human('summary', NOW, { isCompactSummary: true })), null);
  assert.equal(humanMessage(human('side', NOW, { isSidechain: true })), null);
  assert.equal(humanMessage(human('<system-reminder>x</system-reminder>', NOW, { origin: undefined })), null);
  assert.equal(humanMessage(human('typed in a terminal', NOW, { origin: undefined })).text, 'typed in a terminal');
  assert.equal(humanMessage('{"type":"user","mess'), null);
  assert.equal(humanMessage(JSON.stringify({ type: 'assistant', message: { content: 'hi' } })), null);
});

test('loadSnapshot: shows the last sent message, for running and stopped chats, re-reading only when needed', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const inst = f.mk('Personal', {
    'local_a.json': rec({ cliSessionId: 'cli-a', cwd: '/w/my proj', latestUserFrameAt: NOW }),
    'local_b.json': rec({ sessionId: 'local_b', cliSessionId: 'cli-b', cwd: '/w/my proj' }),
    'local_c.json': rec({ sessionId: 'local_c', cliSessionId: '../../etc/passwd', cwd: '/w/my proj' }),
  });
  f.live(1, { sessionId: 'cli-a', hostSessionId: 'local_a', status: 'idle', cwd: '/w/my proj', entrypoint: 'claude-desktop' });
  const dir = path.join(f.root, 'projects', '-w-my-proj');
  fs.mkdirSync(dir, { recursive: true });
  const fileA = path.join(dir, 'cli-a.jsonl');
  const tool = human([{ type: 'tool_result', content: 'y'.repeat(300_000) }], NOW, { origin: undefined, toolUseResult: 'y' });
  // the message sits behind more tool output than the first read covers
  fs.writeFileSync(fileA, [human('first ask', NOW - 9000), human('second ask', NOW), tool, tool, ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'cli-b.jsonl'), human('stopped chat ask', NOW - 5000) + '\n{"type":"assis');
  const cache = new Map();
  const opts = { instances: [inst], liveDir: f.liveDir, projectsDir: path.join(f.root, 'projects'), now: NOW, cache, isAlive: () => true };
  const by = () => Object.fromEntries(loadSnapshot(opts).map((s) => [s.id, s]));
  let got = by();
  assert.equal(got.local_a.lastMessage, 'second ask');
  assert.equal(got.local_a.lastMessageAt, NOW);
  assert.equal(got.local_a.branch, 'feat/x');
  assert.equal(got.local_b.lastMessage, 'stopped chat ask');
  assert.equal(got.local_c.lastMessage, '', 'an id that is not a plain name is never turned into a path');

  // unchanged files are not opened again
  const realOpen = fs.openSync;
  const realRead = fs.readSync;
  let opens = 0;
  let bytes = 0;
  fs.openSync = (...a) => { opens++; return realOpen(...a); };
  fs.readSync = (...a) => { bytes += a[3]; return realRead(...a); };
  t.after(() => { fs.openSync = realOpen; fs.readSync = realRead; });
  by();
  assert.equal(opens, 0);
  // more output, no new message: only the added bytes are read, and the message stays
  fs.appendFileSync(fileA, human([{ type: 'tool_result', content: 'z' }], NOW, { origin: undefined, toolUseResult: 'z' }) + '\n');
  assert.equal(by().local_a.lastMessage, 'second ask');
  assert.ok(bytes > 0 && bytes < 1000, 'read ' + bytes + ' bytes');
  // a line caught half-written is picked up once it is complete
  const next = human('third ask', NOW + 1000);
  fs.appendFileSync(fileA, next.slice(0, 40));
  assert.equal(by().local_a.lastMessage, 'second ask');
  fs.appendFileSync(fileA, next.slice(40) + '\n');
  assert.equal(by().local_a.lastMessage, 'third ask');
});

test('regression: the last sent message is found behind megabytes of later output and a compaction summary', (t) => {
  // Chats whose last message was more than a fixed tail away showed no message at all.
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const inst = f.mk('Personal', { 'local_a.json': rec({ cliSessionId: 'cli-a', cwd: '/w/p' }) });
  const dir = path.join(f.root, 'projects', '-w-p');
  fs.mkdirSync(dir, { recursive: true });
  const big = human([{ type: 'tool_result', content: 'y'.repeat(1_500_000) }], NOW, { origin: undefined, toolUseResult: 'y' });
  const summary = human('This session is being continued', NOW, { origin: undefined, isCompactSummary: true });
  fs.writeFileSync(path.join(dir, 'cli-a.jsonl'), [human('é'.repeat(300) + ' the real ask', NOW - 1), big, big, big, summary, big, ''].join('\n'));
  const got = loadSnapshot({ instances: [inst], liveDir: f.liveDir, projectsDir: path.join(f.root, 'projects'), now: NOW })[0];
  assert.equal(got.lastMessage, 'é'.repeat(300) + ' the real ask');
});

test('regression: a system note in front of a sent message is not shown as the message', () => {
  assert.equal(humanMessage(human('<system-reminder>\nLinked sessions now: x\n</system-reminder>\nship it', NOW)).text, 'ship it');
  assert.equal(humanMessage(human('<system-reminder>only a note</system-reminder>', NOW)), null);
});

test('regression: a chat whose turn ended with a question for you is needs input, not done or idle', () => {
  // The end-of-turn question is stored in turnWrapUp.needsUser; such chats showed green or grey.
  const asked = { turnWrapUp: { description: 'Boxes are bigger.', needsUser: 'Which addition should I build next?' } };
  const unseen = classify(rec({ ...asked, lastFocusedAt: NOW - 9000 }), idle, NOW);
  assert.equal(unseen.status, 'needs_input');
  assert.equal(unseen.needsAction, 'Which addition should I build next?');
  assert.equal(unseen.statusText, 'Which addition should I build next?');
  assert.equal(classify(rec(asked), idle, NOW).status, 'needs_input', 'still waiting after you looked at it');
  assert.equal(classify(rec({ ...asked, postTurnSummary: null }), idle, NOW).status, 'needs_input');
  assert.equal(classify(rec(asked), busy, NOW).status, 'working', 'answered: the next turn is running');
  assert.equal(classify(rec({ turnWrapUp: { description: 'x', needsUser: '  ' } }), idle, NOW).status, 'idle');
  assert.equal(classify(rec({ turnWrapUp: { needsUser: 7 } }), idle, NOW).status, 'idle');
});

const claude = (content, ts, usage, over = {}) => JSON.stringify({ type: 'assistant', timestamp: new Date(ts).toISOString(), message: { role: 'assistant', content, usage }, ...over });
const toolResult = (ts) => human([{ type: 'tool_result', content: 'ok' }], ts, { origin: undefined, toolUseResult: 'ok' });

test('assistantLine: reply text, the tool being run and context size', () => {
  const a = assistantLine(JSON.parse(claude([{ type: 'text', text: ' All  tests\npass. ' }, { type: 'tool_use', name: 'Bash', input: { description: 'Run tests', command: 'npm test' } }], NOW,
    { input_tokens: 10, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 5_000, output_tokens: 700 })));
  assert.deepEqual(a, { reply: 'All tests pass.', activity: 'Bash: Run tests', contextTokens: 95_010 });
  assert.equal(assistantLine(JSON.parse(claude([{ type: 'tool_use', name: 'mcp__ccd_view__show_pane', input: { file_path: '/a/b/server.js' } }], NOW))).activity, 'show_pane: server.js');
  assert.equal(assistantLine(JSON.parse(claude([{ type: 'text', text: 'side' }], NOW, null, { isSidechain: true }))), null);
  assert.deepEqual(assistantLine(JSON.parse(claude('odd', NOW, 'odd'))), { reply: '', activity: '', contextTokens: 0 });
  assert.deepEqual(assistantLine(JSON.parse(claude([null, 5, { type: 'tool_use', name: 7, input: 'x' }], NOW))), { reply: '', activity: '', contextTokens: 0 });
});

test('loadSnapshot: Claude\'s last reply, current activity and context size follow the transcript', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const inst = f.mk('Personal', { 'local_a.json': rec({ cliSessionId: 'cli-a', cwd: '/w/p' }) });
  const liveFile = (status) => f.live(1, { sessionId: 'cli-a', hostSessionId: 'local_a', status, statusUpdatedAt: NOW, cwd: '/w/p', entrypoint: 'claude-desktop' });
  liveFile('busy');
  const dir = path.join(f.root, 'projects', '-w-p');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'cli-a.jsonl');
  const usage = (n) => ({ input_tokens: n, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  fs.writeFileSync(file, [human('old ask', NOW - 9000), claude([{ type: 'text', text: 'old answer' }], NOW - 8000, usage(1000)), human('new ask', NOW - 5000), ''].join('\n'));
  const cache = new Map();
  const get = () => loadSnapshot({ instances: [inst], liveDir: f.liveDir, projectsDir: path.join(f.root, 'projects'), now: NOW, cache, isAlive: () => true })[0];
  let s = get();
  assert.equal(s.lastMessage, 'new ask');
  assert.equal(s.lastReply, '', 'the answer to an earlier message is not shown under the new one');
  assert.equal(s.contextTokens, 0);

  fs.appendFileSync(file, claude([{ type: 'text', text: 'On it.' }, { type: 'tool_use', name: 'Bash', input: { description: 'Run tests' } }], NOW - 4000, usage(52_000)) + '\n');
  s = get();
  assert.equal(s.lastReply, 'On it.');
  assert.equal(s.activity, 'Bash: Run tests');
  assert.equal(s.contextTokens, 52_000);

  fs.appendFileSync(file, toolResult(NOW - 3000) + '\n');
  s = get();
  assert.equal(s.activity, '', 'tool finished: thinking');
  assert.equal(s.lastReply, 'On it.', 'kept from the earlier read');

  fs.appendFileSync(file, claude([{ type: 'tool_use', name: 'Edit', input: { file_path: '/w/p/a.js' } }], NOW - 2000, usage(60_000)) + '\n');
  s = get();
  assert.equal(s.activity, 'Edit: a.js');
  assert.equal(s.lastReply, 'On it.');
  assert.equal(s.contextTokens, 60_000);

  liveFile('idle');
  fs.appendFileSync(file, toolResult(NOW - 1500) + '\n' + claude([{ type: 'text', text: 'Done: 3 files changed.' }], NOW - 1000, usage(61_000)) + '\n');
  s = get();
  assert.equal(s.lastReply, 'Done: 3 files changed.');
  assert.equal(s.activity, '', 'no activity once the turn is over');

  fs.appendFileSync(file, human('thanks, next thing', NOW) + '\n');
  s = get();
  assert.equal(s.lastMessage, 'thanks, next thing');
  assert.equal(s.lastReply, '');
  assert.equal(s.contextTokens, 61_000, 'context size stays until Claude speaks again');
});

test('regression: a chat whose turn ended with a question box shows needs input, not idle', (t) => {
  // The desktop record keeps only the recap (turnWrapUp.description). The question and its buttons
  // ("Commit the fix and open an MR to stage?") are only in the transcript's wrap_up call, so the chat showed idle.
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const inst = f.mk('Work', { 'local_a.json': rec({ cliSessionId: 'cli-a', cwd: '/w/p', turnWrapUp: { description: 'The report table has been rebuilt.' }, lastFocusedAt: NOW, lastActivityAt: NOW - 1000 }) });
  f.live(1, { sessionId: 'cli-a', hostSessionId: 'local_a', status: 'idle', statusUpdatedAt: NOW, cwd: '/w/p', entrypoint: 'claude-desktop' });
  const dir = path.join(f.root, 'projects', '-w-p');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'cli-a.jsonl');
  const wrap = (input, at) => claude([{ type: 'tool_use', name: 'mcp__ccd_turn__wrap_up', input }], at);
  fs.writeFileSync(file, [human('Rebuild now', NOW - 9000), wrap({ recap: 'Rebuilt.', ask: 'Commit the fix and open an MR to stage?', actions: [{ label: 'Commit + MR' }] }, NOW - 5000), claude([{ type: 'text', text: 'The table is rebuilt.' }], NOW - 4000), ''].join('\n'));
  const cache = new Map();
  const get = () => loadSnapshot({ instances: [inst], liveDir: f.liveDir, projectsDir: path.join(f.root, 'projects'), now: NOW, cache, isAlive: () => true })[0];
  let s = get();
  assert.equal(s.status, 'needs_input');
  assert.equal(s.statusText, 'Commit the fix and open an MR to stage?');

  // answering (a button click arrives as a message from you) settles it
  fs.appendFileSync(file, human('Not now', NOW - 3000) + '\n' + claude([{ type: 'text', text: 'OK, leaving it.' }], NOW - 2500) + '\n');
  s = get();
  assert.equal(s.status, 'idle');

  // a later turn that wraps up with no question (one started by a background task, not by you) also settles an older question
  fs.appendFileSync(file, wrap({ recap: 'Next step?', ask: 'Push it?' }, NOW - 2000) + '\n');
  assert.equal(get().status, 'needs_input');
  fs.appendFileSync(file, wrap({ recap: 'All done.' }, NOW - 1000) + '\n');
  assert.equal(get().status, 'idle');
});
