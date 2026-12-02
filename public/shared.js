'use strict';
// What the board (index.html) and the floating bar (bar.html) share: which chats are shown, in what order, and the bar's markup.
const LABEL = { needs_input: 'Needs input', working: 'Working', done: 'Done', idle: 'Your turn', not_running: 'Not running' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RANK = { needs_input: 0, working: 1, done: 2, idle: 3, not_running: 4 };
const name = (s) => s.nickname || s.title;
// Parked: you have not written in it for half a day, or put it aside by hand. Its own status is second to that.
const label = (s) => (s.parked ? 'Parked' + (s.status === 'idle' || s.status === 'not_running' ? '' : ' · ' + LABEL[s.status].toLowerCase()) : LABEL[s.status]);
const back = (s) => !!s.parked && !s.pinned; // shown after the chats in play, or not at all; a pin keeps a parked chat at the front
// A long name keeps its start and its end: chats of one piece of work often differ only in one of the two.
const short = (text, max = 26) => (text.length > max ? text.slice(0, 14).trimEnd() + '…' + text.slice(15 - max).trimStart() : text);
const QUIET = 'No output for a while. It may be waiting on a permission prompt.';

// The order of the cards. Pinned chats always come first, whatever the sort; the sort decides the rest. `order` is the hand-made order: chat ids, first card first.
function sortCards(list, sort, order) {
  const place = new Map((order || []).map((id, i) => [id, i]));
  const at = (s) => (place.has(s.id) ? place.get(s.id) : -1); // a chat you have not placed yet goes first
  const recent = (a, b) => b.lastActivityAt - a.lastActivityAt;
  const by = {
    status: (a, b) => RANK[a.status] - RANK[b.status] || recent(a, b),
    recent,
    name: (a, b) => name(a).localeCompare(name(b)),
    account: (a, b) => a.account.localeCompare(b.account) || RANK[a.status] - RANK[b.status],
    manual: (a, b) => at(a) - at(b) || recent(a, b),
  }[sort];
  // Among pinned chats the newest pin leads; in "my order" your own order decides instead.
  const pins = (a, b) => (sort === 'manual' ? 0 : (b.pinnedAt || 0) - (a.pinnedAt || 0));
  return list.sort((a, b) => !!b.pinned - !!a.pinned || (a.pinned ? pins(a, b) : 0) || by(a, b));
}

// The chats to show, in order. `q` is the lower-case search text ('' for none); a search also finds parked chats.
// The chats in play come first, the parked ones after them (only with "Show parked" on).
function shownChats(data, q) {
  const { showIdle, showHidden, sort, order, group } = data.settings;
  const list = data.sessions.filter((s) => {
    if (s.hidden && !showHidden) return false;
    if (q) return [s.title, s.nickname, s.note, s.cwd, s.account, s.statusText, s.lastMessage, s.lastReply, s.branch].join('\n').toLowerCase().includes(q);
    return !back(s) || showIdle || (s.hidden && showHidden);
  });
  const sorted = sortCards(list, sort, order);
  const arrange = (part) => (group ? [...byProject(part).values()].flat() : part);
  return [...arrange(sorted.filter((s) => !back(s))), ...arrange(sorted.filter(back))];
}

// "Group by project": the chats of each project folder, the folders in the order their first chat appears, so the most urgent project leads.
function byProject(list) {
  const groups = new Map();
  for (const s of list) { const k = s.cwd || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
  return groups;
}

// The floating bar: one small chip per chat (a status dot and its name), and under them one line about the chat the pointer is on.
// A thin divider goes before the parked chats and, when `grouped` (the list is in project order), where the project changes.
// Parked chats are grey dots without a name; `more` is how many of them are not shown at all.
function barHtml(list, hot, note, grouped, more) {
  const chips = list.map((s, i) => (i && (back(s) !== back(list[i - 1]) || (grouped && (s.cwd || '') !== (list[i - 1].cwd || ''))) ? '<hr>' : '')
    + `<div class="chip s-${s.status}${s.quiet ? ' is-quiet' : ''}${s.pinned ? ' is-pinned' : ''}${s.parked ? ' is-parked' : ''}${s.isNew ? ' is-new' : ''}${s.id === hot ? ' hot' : ''}" data-id="${esc(s.id)}"><i></i><span>${s.pinned ? '★ ' : ''}${esc(short(name(s)))}</span></div>`).join('');
  const s = list.find((x) => x.id === hot);
  const text = s && (note || (s.quiet ? QUIET : s.statusText));
  const detail = s ? `<div id="detail"><b class="s-${s.status}${s.parked ? ' is-parked' : ''}">${label(s)}${s.quiet ? ' · quiet' : ''}${s.isNew ? ' · new' : ''}</b> ${esc(name(s))}${text ? ' — ' + esc(text) : ''}</div>` : '';
  return `<div id="chips">${chips || (more ? '' : '<div class="chip none"><span>No chats to show</span></div>')}${more ? `<div class="chip more"><span>+${more} parked</span></div>` : ''}</div>${detail}`;
}

if (typeof module !== 'undefined') module.exports = { LABEL, esc, RANK, name, label, back, short, QUIET, sortCards, shownChats, byProject, barHtml };
