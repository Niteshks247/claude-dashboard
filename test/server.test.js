'use strict';
const test = require('node:test');
const net = require('net');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp, findPid, focusInstance, deepLink, validatePatch, validateSettings } = require('../server');

test('validatePatch: accepts known fields, rejects the rest', () => {
  assert.deepEqual(validatePatch({ nickname: '  Recon  ', pinned: true }), { nickname: 'Recon', pinned: true });
  assert.equal(typeof validatePatch({ nickname: 'x'.repeat(81) }), 'string');
  assert.equal(typeof validatePatch({ note: 5 }), 'string');
  assert.equal(typeof validatePatch({ pinned: 'yes' }), 'string');
  assert.equal(typeof validatePatch({ __proto__: 1, admin: true }), 'string');
  assert.equal(typeof validatePatch([]), 'string');
});

test('validateSettings: sort is an enum, flags are booleans', () => {
  assert.deepEqual(validateSettings({ sort: 'recent', showIdle: true, group: true }), { sort: 'recent', showIdle: true, group: true });
  assert.equal(typeof validateSettings({ group: 'yes' }), 'string');
  assert.equal(typeof validateSettings({ sort: 'rm -rf' }), 'string');
  assert.equal(typeof validateSettings({ showIdle: 1 }), 'string');
});

test('validateSettings: a hand-made order is a bounded list of chat ids', () => {
  assert.deepEqual(validateSettings({ sort: 'manual', order: ['local_b', 'local_a'] }), { sort: 'manual', order: ['local_b', 'local_a'] });
  assert.equal(typeof validateSettings({ order: 'local_a' }), 'string');
  assert.equal(typeof validateSettings({ order: ['../etc', 'local_a'] }), 'string');
  assert.equal(typeof validateSettings({ order: [5] }), 'string');
  assert.equal(typeof validateSettings({ order: Array(501).fill('local_a') }), 'string');
});

test('server: a dragged order of many chats is saved and pushed back, an oversized body is refused', async (t) => {
  const { base, call, root } = await boot(t);
  const order = Array.from({ length: 300 }, (_, i) => 'local_0123456789abcdef0123456789abcdef-' + i); // well past the old 4 KB cap
  assert.equal((await call('PUT', '/api/settings', { sort: 'manual', order })).status, 200);
  const ev = await firstEvent(base);
  assert.equal(ev.settings.sort, 'manual');
  assert.deepEqual(ev.settings.order, order);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'home/state.json'), 'utf8')).settings.order, order);
  assert.equal((await call('PUT', '/api/sessions/local_a', { note: 'x'.repeat(40000) })).status, 400);
});

const PS = [
  '  532 /System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow console',
  '36742 /Applications/Claude.app/Contents/MacOS/Claude',
  '36750 /Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper --type=gpu-process --user-data-dir=/u/Library/Application Support/Claude',
  '97432 /Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=/u/Library/Application Support/Claude-Work',
].join('\n');

test('regression: open targets the running instance by pid instead of launching a duplicate', () => {
  // `open -n -a Claude --args --user-data-dir=...` started a second instance on a data folder already in use.
  const personal = { dataDir: '/u/Library/Application Support/Claude', isDefault: true };
  const work = { dataDir: '/u/Library/Application Support/Claude-Work', isDefault: false };
  assert.equal(findPid(PS, personal), 36742);
  assert.equal(findPid(PS, work), 97432);
  // "Claude" is a prefix of "Claude-Work": a custom folder must match whole, and helpers never count
  assert.equal(findPid(PS, { dataDir: '/u/Library/Application Support/Claude', isDefault: false }), 0);
  assert.equal(findPid(PS, { dataDir: '/u/Library/Application Support/Claude-Other', isDefault: false }), 0);
  assert.equal(findPid('', work), 0);
  assert.equal(deepLink('local_ab-12'), 'claude://code/continue?session=local_ab-12&source=desktop_action');
});

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-srv-'));
  const dataDir = path.join(root, 'Work');
  const dir = path.join(dataDir, 'claude-code-sessions/acct/org');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'live'));
  fs.mkdirSync(path.join(root, 'home'));
  fs.writeFileSync(path.join(root, 'home/config.json'), JSON.stringify({ instances: [{ label: 'Work', dataDir }] }));
  // The one chat is in play (as if you had just written in it): a parked chat is neither marked new nor notified about.
  fs.writeFileSync(path.join(root, 'home/state.json'), JSON.stringify({ sessions: { local_a: { playAt: Date.now() } } }));
  fs.writeFileSync(path.join(dir, 'local_a.json'), JSON.stringify({ sessionId: 'local_a', title: 'Chat A', lastActivityAt: 5 }));
  const opened = [];
  const notes = [];
  const running = { on: true };
  const app = createApp({ home: path.join(root, 'home'), liveDir: path.join(root, 'live'), port: 0, notifier: async (title, body) => { notes.push([title, body]); }, opener: async (instance, id) => { opened.push([instance.label, id]); return running.on; } });
  const port = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + port;
  const call = (method, p, body, headers = {}) => fetch(base + p, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: base, ...headers },
  });
  return { root, dir, base, call, opened, port, running, notes };
}

async function firstEvent(base) {
  const res = await fetch(base + '/events');
  const reader = res.body.getReader();
  let text = '';
  while (!/data: .*\n\n/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  return JSON.parse(/data: (.*)\n\n/.exec(text)[1]);
}

test('server: serves the page and the session list', async (t) => {
  const { base } = await boot(t);
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const ev = await firstEvent(base);
  assert.equal(ev.sessions.length, 1);
  assert.equal(ev.sessions[0].title, 'Chat A');
  assert.equal(ev.sessions[0].status, 'not_running');
  assert.equal(ev.settings.showIdle, false);
});

test('server: nickname, pin and settings persist to state.json and reach the list', async (t) => {
  const { base, call, root } = await boot(t);
  assert.equal((await call('PUT', '/api/sessions/local_a', { nickname: 'Recon', pinned: true })).status, 200);
  assert.equal((await call('PUT', '/api/settings', { showIdle: true })).status, 200);
  const ev = await firstEvent(base);
  assert.equal(ev.sessions[0].nickname, 'Recon');
  assert.equal(ev.sessions[0].pinned, true);
  assert.equal(ev.settings.showIdle, true);
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'home/state.json'), 'utf8'));
  assert.deepEqual(saved.sessions.local_a, { playAt: saved.sessions.local_a.playAt, nickname: 'Recon', pinned: true, pinnedAt: saved.sessions.local_a.pinnedAt });
  assert.ok(saved.sessions.local_a.pinnedAt > 0 && ev.sessions[0].pinnedAt === saved.sessions.local_a.pinnedAt); // when it was pinned, for newest-pin-first
  await call('PUT', '/api/sessions/local_a', { pinned: true, note: 'n' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'home/state.json'), 'utf8')).sessions.local_a.pinnedAt, saved.sessions.local_a.pinnedAt); // pinning again keeps its place
  await call('PUT', '/api/sessions/local_a', { note: '' });
  // clearing every field removes it (what is left is only the fixture's own "in play" mark)
  await call('PUT', '/api/sessions/local_a', { nickname: '', pinned: false });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'home/state.json'), 'utf8')).sessions.local_a), ['playAt']);
});

test('server: a changed session file is pushed to a connected page', async (t) => {
  const { base, dir } = await boot(t);
  const res = await fetch(base + '/events');
  const reader = res.body.getReader();
  await reader.read();
  fs.writeFileSync(path.join(dir, 'local_b.json'), JSON.stringify({ sessionId: 'local_b', title: 'Chat B' }));
  let text = '';
  while (!text.includes('Chat B')) text += new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  assert.match(text, /^data: /);
});

test('server: writes are refused from other origins, hosts, ids and content types', async (t) => {
  const { call, base, port } = await boot(t);
  assert.equal((await call('PUT', '/api/sessions/local_a', { pinned: true }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(base + '/api/sessions/local_a', { method: 'PUT', body: '{}', headers: { 'Content-Type': 'application/json' } })).status, 403);
  assert.equal((await call('PUT', '/api/sessions/local_a', { pinned: true }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('PUT', '/api/sessions/local_nope', { pinned: true })).status, 404);
  assert.equal((await call('PUT', '/api/sessions/local_a', { evil: 1 })).status, 400);
  assert.equal((await call('PUT', '/api/sessions/local_a', { note: 'x'.repeat(5000) })).status, 400);
  // DNS rebinding: right address, wrong Host header
  const status = await new Promise((resolve) => require('http').get({ host: '127.0.0.1', port, path: '/', headers: { Host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 403);
});

test('server: open focuses a known desktop chat only, and never when its Claude is not running', async (t) => {
  const { call, opened, running } = await boot(t);
  assert.equal((await call('POST', '/api/sessions/local_a/open', {})).status, 200);
  assert.deepEqual(opened, [['Work', 'local_a']]);
  assert.equal((await call('POST', '/api/sessions/local_zzz/open', {})).status, 404);
  assert.equal(opened.length, 1);
  running.on = false;
  const res = await call('POST', '/api/sessions/local_a/open', {});
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /not running/);
});

const { sortCards, shownChats, barHtml, label } = require('../public/shared');
const chat = (id, status, lastActivityAt, pinned, pinnedAt = 0) => ({ id, title: id, status, lastActivityAt, pinned: !!pinned, pinnedAt, account: 'Work' });
const ids = (list) => list.map((s) => s.id).join(' ');

test('page: a pinned chat takes the first place in every sort and the rest move down by one', () => {
  const chats = () => [chat('a', 'needs_input', 9), chat('b', 'working', 8), chat('c', 'done', 7), chat('p', 'not_running', 1, true)];
  assert.equal(ids(sortCards(chats(), 'status', [])), 'p a b c'); // was: pinned led only its own colour group
  assert.equal(ids(sortCards(chats(), 'recent', [])), 'p a b c');
  assert.equal(ids(sortCards(chats(), 'name', [])), 'p a b c');
  assert.equal(ids(sortCards(chats(), 'manual', ['c', 'b', 'p', 'a'])), 'p c b a'); // was: pins ignored in my order
});

test('page: unpinned chats keep their sort, and several pinned chats follow the sort among themselves', () => {
  const chats = [chat('a', 'done', 9), chat('b', 'needs_input', 2), chat('p1', 'done', 5, true), chat('p2', 'working', 3, true)];
  assert.equal(ids(sortCards(chats.slice(), 'status', [])), 'p2 p1 b a');
  assert.equal(ids(sortCards(chats.slice(), 'manual', ['a', 'p1', 'b', 'p2'])), 'p1 p2 a b');
  assert.equal(ids(sortCards(chats.slice(), 'manual', ['a'])), 'p1 p2 b a'); // not placed yet: before placed ones, newest first
});

test('page: the newest pin takes the very first place, ahead of older pins; in my order your own order decides', () => {
  const chats = [chat('a', 'needs_input', 9), chat('old', 'needs_input', 8, true, 100), chat('new', 'not_running', 1, true, 200), chat('legacy', 'working', 5, true)];
  assert.equal(ids(sortCards(chats.slice(), 'status', [])), 'new old legacy a');
  assert.equal(ids(sortCards(chats.slice(), 'name', [])), 'new old legacy a');
  assert.equal(ids(sortCards(chats.slice(), 'manual', ['old', 'legacy', 'new', 'a'])), 'old legacy new a');
});

// Reads pushed lists until one satisfies `ok`.
async function eventWhere(base, ok) {
  const res = await fetch(base + '/events');
  const reader = res.body.getReader();
  let text = '';
  for (;;) {
    text += new TextDecoder().decode((await reader.read()).value);
    const parts = text.split('\n\n');
    text = parts.pop();
    for (const p of parts) {
      if (!p.startsWith('data: ')) continue;
      const ev = JSON.parse(p.slice(6));
      if (ok(ev)) { await reader.cancel(); return ev; }
    }
  }
}

test('server: a chat whose status changes is marked new until it is clicked, and the mark survives a restart of the page', async (t) => {
  const { base, call, root } = await boot(t);
  assert.equal((await firstEvent(base)).sessions[0].isNew, false); // nothing is new on first sight
  // the chat starts working: a live process (this test's own pid, so it counts as alive) appears for it
  fs.writeFileSync(path.join(root, 'live', process.pid + '.json'), JSON.stringify({ pid: process.pid, hostSessionId: 'local_a', status: 'busy', statusUpdatedAt: Date.now() }));
  const ev = await eventWhere(base, (e) => e.sessions[0].status === 'working');
  assert.equal(ev.sessions[0].isNew, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'home/state.json'), 'utf8')).sessions.local_a.unseen, true);
  assert.equal((await firstEvent(base)).sessions[0].isNew, true); // a page that connects later still sees it
  // renaming or pinning it is not looking at it
  await call('PUT', '/api/sessions/local_a', { pinned: true });
  assert.equal((await firstEvent(base)).sessions[0].isNew, true);
  await call('POST', '/api/sessions/local_a/open', {});
  assert.equal((await firstEvent(base)).sessions[0].isNew, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'home/state.json'), 'utf8')).sessions.local_a.unseen, undefined);
});

test('server: a click clears the new mark even when the Claude window is not running; a chat that only stops is not new', async (t) => {
  const { base, call, root, running } = await boot(t);
  const liveFile = path.join(root, 'live', process.pid + '.json');
  fs.writeFileSync(liveFile, JSON.stringify({ pid: process.pid, hostSessionId: 'local_a', status: 'busy', statusUpdatedAt: Date.now() }));
  await eventWhere(base, (e) => e.sessions[0].isNew);
  running.on = false;
  assert.equal((await call('POST', '/api/sessions/local_a/open', {})).status, 409);
  assert.equal((await firstEvent(base)).sessions[0].isNew, false);
  fs.rmSync(liveFile); // its Claude quits: working -> not running is not news
  const ev = await eventWhere(base, (e) => e.sessions[0].status === 'not_running');
  assert.equal(ev.sessions[0].isNew, false);
});

test('server: a chat that starts waiting for you sends one notification from the server (no board page needed), only when Notify is on', async (t) => {
  const { base, call, root, notes } = await boot(t);
  const live = (status) => fs.writeFileSync(path.join(root, 'live', process.pid + '.json'), JSON.stringify({ pid: process.pid, hostSessionId: 'local_a', status, waitingFor: 'input needed', statusUpdatedAt: Date.now() }));
  live('waiting');
  await eventWhere(base, (e) => e.sessions[0].status === 'needs_input');
  assert.deepEqual(notes, []); // Notify is off
  live('busy');
  await eventWhere(base, (e) => e.sessions[0].status === 'working');
  await call('PUT', '/api/settings', { notify: true });
  await call('PUT', '/api/sessions/local_a', { nickname: 'Recon' });
  live('waiting');
  await eventWhere(base, (e) => e.sessions[0].status === 'needs_input');
  assert.deepEqual(notes, [['Recon needs you', 'Waiting for you: input needed']]);
  await call('PUT', '/api/sessions/local_a', { pinned: true }); // a redraw with no change of status does not notify again
  assert.equal(notes.length, 1);
});

test('bar: long names keep their start and their end, a pinned chat has a star, a working chat gone quiet is marked', () => {
  const list = [
    { ...chat('a', 'idle', 9), title: '14/18 MRs raised - MM-5842 payroll recon fixes', pinned: true },
    { ...chat('b', 'working', 8), title: 'Short name', quiet: true, statusText: 'old text' },
  ];
  const html = barHtml(list, 'b', '');
  assert.match(html, /class="chip s-idle is-pinned" data-id="a"><i><\/i><span>★ 14\/18 MRs rais…recon fixes</);
  assert.match(html, /class="chip s-working is-quiet hot" data-id="b"><i><\/i><span>Short name</);
  assert.match(html, /id="detail"><b class="s-working">Working · quiet<\/b> Short name — No output for a while/);
});

test('bar: one chip per chat in the given order, names escaped, and a detail line for the chat under the pointer', () => {
  const list = [
    { ...chat('a', 'needs_input', 9), title: '<img src=x onerror=1>', statusText: 'Commit "it"?', isNew: true },
    { ...chat('b', 'working', 8), nickname: 'Recon' },
    chat('c', 'idle', 7),
  ];
  const html = barHtml(list, 'a', '');
  assert.deepEqual([...html.matchAll(/data-id="(\w+)"/g)].map((m) => m[1]), ['a', 'b', 'c']);
  assert.match(html, /class="chip s-needs_input is-new hot" data-id="a"><i><\/i><span>&lt;img/);
  assert.match(html, /class="chip s-working" data-id="b"><i><\/i><span>Recon</);
  assert.match(html, /id="detail"><b class="s-needs_input">Needs input · new<\/b> &lt;img src=x onerror=1&gt; — Commit &quot;it&quot;\?</);
  assert.ok(!html.includes('<img'));
  assert.ok(!barHtml(list, null, '').includes('id="detail"'));
  assert.match(barHtml(list, 'b', 'this chat is not in a Claude desktop window'), /Recon — this chat is not/);
  assert.match(barHtml([], null, ''), /No chats to show/);
});

test('bar: shows the same chats as the board (hidden and parked ones left out, pinned first)', () => {
  const sessions = [chat('idle', 'idle', 9), { ...chat('old', 'idle', 8), parked: true }, { ...chat('gone', 'working', 7), hidden: true }, { ...chat('pin', 'not_running', 1), parked: true, pinned: true }, chat('ask', 'needs_input', 2)];
  const settings = { showIdle: false, showHidden: false, sort: 'status', order: [] };
  assert.equal(ids(shownChats({ sessions, settings }, '')), 'pin ask idle');
  assert.equal(ids(shownChats({ sessions, settings: { ...settings, showIdle: true } }, '')), 'pin ask idle old');
});

test('regression: with "group by project" on, the bar keeps each project together in the board\'s order (it used to ignore the grouping)', () => {
  const at = (c, cwd) => ({ ...c, cwd });
  const sessions = [at(chat('a1', 'needs_input', 9), '/p/a'), at(chat('b1', 'working', 8), '/p/b'), at(chat('a2', 'idle', 7), '/p/a'), at(chat('b2', 'idle', 6), '/p/b')];
  const settings = { showIdle: false, showHidden: false, sort: 'status', order: [] };
  assert.equal(ids(shownChats({ sessions, settings }, '')), 'a1 b1 a2 b2');
  const grouped = shownChats({ sessions, settings: { ...settings, group: true } }, '');
  assert.equal(ids(grouped), 'a1 a2 b1 b2');
  // one divider, between the two projects; none when not grouped
  assert.match(barHtml(grouped, null, '', true), /data-id="a2">.*?<\/div><hr><div[^>]*data-id="b1"/);
  assert.equal(barHtml(grouped, null, '', true).split('<hr>').length, 2);
  assert.ok(!barHtml(grouped, null, '').includes('<hr>'));
});

test('server: serves the bar page and the shared script, and nothing else from disk', async (t) => {
  const { base } = await boot(t);
  const bar = await fetch(base + '/bar?mode=dots');
  assert.equal(bar.status, 200);
  assert.match(bar.headers.get('content-type'), /^text\/html/);
  assert.match(bar.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(await bar.text(), /<script src="\/shared.js">/);
  const js = await fetch(base + '/shared.js');
  assert.match(js.headers.get('content-type'), /^text\/javascript/);
  assert.match(await js.text(), /function sortCards/);
  assert.match(await (await fetch(base + '/')).text(), /<script src="\/shared.js">/);
  for (const p of ['/server.js', '/public/index.html', '/..%2fserver.js', '/bar.html']) assert.equal((await fetch(base + p)).status, 404, p);
});

test('regression: the page script parses (a comment once swallowed the end of a line and left the board blank)', () => {
  for (const page of ['index.html', 'bar.html']) {
    const html = fs.readFileSync(path.join(__dirname, '../public', page), 'utf8');
    const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
    assert.doesNotThrow(() => new Function('return async () => {' + script + '\n}'), page);
  }
});

test('server: parking a chat by hand silences it (not marked new, no notification) until it is brought back into play', async (t) => {
  const { base, call, root, notes } = await boot(t);
  const live = (status) => fs.writeFileSync(path.join(root, 'live', process.pid + '.json'), JSON.stringify({ pid: process.pid, hostSessionId: 'local_a', status, waitingFor: 'input needed', statusUpdatedAt: Date.now() }));
  await call('PUT', '/api/settings', { notify: true });
  assert.equal((await firstEvent(base)).sessions[0].parked, false);
  assert.equal((await call('PUT', '/api/sessions/local_a', { parked: 'yes' })).status, 400);
  assert.equal((await call('PUT', '/api/sessions/local_a', { parked: true })).status, 200);
  assert.equal((await firstEvent(base)).sessions[0].parked, true);
  live('waiting');
  const ev = await eventWhere(base, (e) => e.sessions[0].status === 'needs_input');
  assert.equal(ev.sessions[0].isNew, false);
  assert.deepEqual(notes, []);
  live('busy');
  await eventWhere(base, (e) => e.sessions[0].status === 'working');
  await call('PUT', '/api/sessions/local_a', { parked: false });
  assert.equal((await firstEvent(base)).sessions[0].parked, false);
  live('waiting');
  await eventWhere(base, (e) => e.sessions[0].isNew);
  assert.equal(notes.length, 1);
});

test('bar and board: chats in play come first; parked ones follow as grey dots, or as one "+N parked" chip when not shown', () => {
  const sessions = [{ ...chat('old', 'needs_input', 9), parked: true }, chat('mine', 'idle', 3), { ...chat('pin', 'idle', 1, true), parked: true }, chat('run', 'working', 2)];
  const settings = { showIdle: false, showHidden: false, sort: 'status', order: [] };
  const front = shownChats({ sessions, settings }, '');
  assert.equal(ids(front), 'pin run mine'); // a parked chat that needs input still waits behind the ones you are on
  const all = shownChats({ sessions, settings: { ...settings, showIdle: true } }, '');
  assert.equal(ids(all), 'pin run mine old');
  const html = barHtml(all, 'old', '');
  assert.match(html, /data-id="mine">.*?<\/div><hr><div class="chip s-needs_input is-parked hot" data-id="old"/);
  assert.match(html, /class="chip s-idle is-pinned is-parked" data-id="pin"/);
  assert.match(html, /<b class="s-needs_input is-parked">Parked · needs input<\/b>/);
  assert.match(barHtml(front, null, '', false, 1), /data-id="mine">.*<div class="chip more"><span>\+1 parked<\/span>/);
  assert.ok(!barHtml([], null, '', false, 2).includes('No chats to show'));
  assert.equal(label(sessions[1]), 'Your turn'); // an idle chat you are on is no longer just "Idle"
  assert.equal(label({ status: 'idle', parked: true }), 'Parked');
});

test('server: a chat that stops working sends one notification (finished, or its Claude quit); going back to work sends none', async (t) => {
  const { base, call, root, dir, notes } = await boot(t);
  const file = path.join(root, 'live', process.pid + '.json');
  const live = (status) => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, hostSessionId: 'local_a', status, statusUpdatedAt: Date.now() }));
  await call('PUT', '/api/settings', { notify: true });
  live('busy');
  await eventWhere(base, (e) => e.sessions[0].status === 'working');
  assert.deepEqual(notes, []); // starting to work is not worth a notification
  fs.writeFileSync(path.join(dir, 'local_a.json'), JSON.stringify({ sessionId: 'local_a', title: 'Chat A', lastActivityAt: Date.now(), postTurnSummary: { status_category: 'review_ready', status_detail: 'Tests pass' } }));
  live('idle');
  await eventWhere(base, (e) => e.sessions[0].status === 'done');
  assert.deepEqual(notes, [['Chat A finished', 'Tests pass']]);
  live('busy');
  await eventWhere(base, (e) => e.sessions[0].status === 'working');
  fs.rmSync(file);
  await eventWhere(base, (e) => e.sessions[0].status === 'not_running');
  assert.deepEqual(notes.slice(1), [['Chat A stopped: Claude is not running', 'Tests pass']]);
});

test('regression: a page load dropped half-way leaves no file open (leaked handles once stopped the server from bringing Claude to the front)', async (t) => {
  const { port } = await boot(t);
  const open = () => fs.readdirSync('/dev/fd').length;
  const before = open();
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1', () => s.write('GET /bar HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\n\r\n', () => s.destroy()));
      s.on('close', resolve);
    });
  }
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(open() - before < 10, 'files left open: ' + (open() - before));
});

test('regression: a click does not list every process again (that listing took seconds on a busy Mac and made switching chats slow)', async () => {
  const instance = { label: 'Work', dataDir: '/tmp/Work-' + Date.now() };
  const calls = [];
  let pid = 4242;
  let answer = 'sent';
  const run = async (file, args) => {
    calls.push(path.basename(file));
    if (file === '/bin/ps') return pid + ' /Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=' + instance.dataDir + '\n';
    assert.equal(args[3], String(pid));
    return answer + '\n';
  };
  assert.equal(await focusInstance(instance, 'local_a', run), true);
  assert.equal(await focusInstance(instance, 'local_b', run), true);
  assert.deepEqual(calls, ['ps', 'osascript', 'osascript']);
  // Claude was restarted: the remembered process is gone, so it is looked up once more.
  calls.length = 0;
  const old = pid;
  const gone = async (file, args) => (file !== '/bin/ps' && args[3] === String(old) ? 'not-running\n' : run(file, args));
  pid = 5151;
  assert.equal(await focusInstance(instance, 'local_a', gone), true);
  assert.deepEqual(calls, ['ps', 'osascript']);
  // Claude is closed altogether.
  answer = 'not-running';
  assert.equal(await focusInstance(instance, 'local_a', run), false);
});
