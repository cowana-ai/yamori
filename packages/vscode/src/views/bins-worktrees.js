'use strict';
// Who is working, and where: the features on the map, when agents work in other checkouts of this
// repo. One line above the map, one row high, says who is at work now, and after that who stopped
// earlier today (the agent's gecko, then "live-alerts · still working"); what does not fit waits
// behind "3 more", and an older checkout is found by the search only. A part a feature is changing carries that
// feature's name; two names on one part is where two features meet. Click a feature and the map
// shows its work: the steps it changed say what they do now, the rest steps back, and the card
// beside the map has two tabs: how it changes, and the chat. How it changes has a sentence or two for
// the whole, then each part with the steps that change what it does: what each did and what it does
// now. A part and a step open on the map. What the map has no part for is told in the account's
// sentences, never step by step. Opening a feature takes the map out of the place it was in. Click a part two are
// changing and the card says what the step does in each, and whether git can merge them.
//
// Who changes what, how each agent stands and git's answer come from core with no model
// (agentwatch/worktree-view.ts). What each step does now is read from that feature's own code by the
// map (stages/worktree-changes.ts); its sentence is written by the quick model, once, in a trusted
// folder, and only for what someone opened. Until there is one a box says "live-alerts is changing
// this", never what the step does in the project. The sentences for the whole are written by the quick
// model from all of it (stages/worktree-account.ts). Neither ever has the name of a file. Nothing here writes a file or tells an agent anything.
//
// Like the other bins-* parts: createBinsWorktrees gets what it uses from the map, and the page
// script defines it beside createBinsView (stagesClient), so it uses no other names.

function createBinsWorktrees({ agentView, announce, dockBranch, goPath, goStep, goWhole, h, leaveStep, line, markdownNodes, nextSeq, partName, plural, send, onChange }) {
  const panel = h('aside', { id: 'bn-wt-panel', class: 'bn-asset-panel bn-wt-panel', 'aria-labelledby': 'bn-wt-heading' });
  panel.hidden = true;
  // In place of the map's caption ("PROJECT · NOW") while one feature is shown.
  const bar = h('div', { class: 'bn-wt-bar', role: 'status', hidden: true });
  bar.hidden = true;
  line.hidden = true;
  // Asked again when the agents did something, never more often than this; the sentences less often,
  // since an agent at work changes the same step many times.
  const REFRESH_MS = 15_000, WORDS_MS = 60_000;
  // Work that ended longer ago than this is not news: it leaves the line and the map. A question that
  // waits for you stays longer.
  const HOUR = 60 * 60_000, ENDED_MS = 12 * HOUR, ASKED_MS = 24 * HOUR;
  const NAMES = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', cursor: 'Cursor' };
  const STANDS = { waiting: 'waiting for you', working: 'still working', failed: 'tests failed', done: 'done' };
  // list: what core said (undefined until it did); sel: the feature the map shows; meet: the box whose
  // features the card compares; by: what the map read of each feature; more: the card compares every step.
  // tab: which of a feature's two readings is open. thread: its conversation; heard: the messages already shown (a new one comes in softly); long: the
  // long ones opened whole; pinned: it stays at its newest. others: the features that did not fit are listed.
  const st = { list: undefined, tag: undefined, req: 0, at: 0, timer: undefined, sel: undefined, meet: undefined, by: new Map(), placed: new Map(), more: false, tab: 'how', thread: undefined, heard: undefined, long: new Set(), pinned: true, others: false };
  // facts: its changes; words: what each step does now, by change; writes: where the words are.
  // account: how it changes the system, with its own writes. later: how often it could not be read yet.
  const slot = name => st.by.get(name) || st.by.set(name, { facts: undefined, words: undefined, writes: 'done', account: undefined, factsReq: 0, later: 0, asks: {} }).get(name);

  const all = () => st.list?.worktrees || [];
  // At work now, or stopped a few hours ago, and someone is known to be on it. What waits for you
  // comes first, so it is never the one that did not fit.
  const RANK = { waiting: 0, working: 1, failed: 2, done: 3 };
  const current = () => all().filter(item => item.who && (item.who.state === 'working' || Date.now() - item.lastAt < (item.who.state === 'waiting' ? ASKED_MS : ENDED_MS))).sort((a, b) => RANK[a.who.state] - RANK[b.who.state]);
  // The project's own checkout alone is just the project: nothing is shown for it.
  const on = () => current().some(item => !item.main);
  // What the map names: those, and an older one opened from the search.
  const shown = () => { const list = on() ? current() : [], one = st.sel && find(st.sel); return one && !list.includes(one) ? [...list, one] : list; };
  const find = name => all().find(item => item.name === name);
  // A feature is called by its folder; the main checkout by the branch it is on.
  const labelOf = item => (item?.main && item.branch) || item?.name || '';
  const join = names => (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0] || '');
  const isChanging = names => join(names) + (names.length > 1 ? ' are' : ' is') + ' changing this';

  // --- where a feature is --------------------------------------------------------------------
  const read = name => { const facts = st.by.get(name)?.facts; return facts && !facts.missing ? facts.changes : undefined; };
  // The places of its changes. A file that holds steps of several parts counts where a changed step
  // is, once the map has read them; until then nothing is said of it rather than a wrong part.
  function placesOf(item) {
    if (st.placed.has(item.name)) return st.placed.get(item.name);
    const rows = read(item.name) || [], loaded = !!st.by.get(item.name)?.facts;
    const found = (item.places || []).flatMap(({ file, at }) => {
      const own = rows.filter(row => row.file === file && row.part);
      return own.length ? own : loaded || new Set(at.map(place => place.part)).size === 1 ? at : [];
    });
    st.placed.set(item.name, found);
    return found;
  }
  // The part with most of its changes first.
  function partsOf(item) {
    const count = new Map();
    for (const { part } of placesOf(item)) count.set(part, (count.get(part) || 0) + 1);
    return [...count.keys()].sort((a, b) => count.get(b) - count.get(a));
  }
  const isBox = item => !!item?.part && ['job', 'stage', 'step'].includes(item.kind);
  const sameStep = (row, item) => row.file === item.file && (row.symbol === item.symbol || String(item.symbol || '').endsWith('.' + row.symbol));
  const inside = (place, item) => place.part === item.part && (item.kind === 'job' || place.stage === item.stage);
  // What a feature changes in a box, most-run first.
  const rowsIn = (name, item) => (read(name) || []).filter(row => (item.kind === 'step' ? sameStep(row, item) : inside(row, item)));
  function changes(one, item) {
    // A crowded level folds its boxes into groups: a group has what its boxes have.
    if (item?.kind === 'group') return (item.members || []).some(member => changes(one, member));
    if (!isBox(item)) return false;
    if (item.kind !== 'step') return placesOf(one).some(place => inside(place, item));
    return rowsIn(one.name, item).length > 0 || (!!st.by.get(one.name)?.facts?.missing && one.files.includes(item.file));
  }
  const whoIn = item => shown().filter(one => changes(one, item));

  // --- what a changed step does now ------------------------------------------------------------
  const wordsOf = row => st.by.get(row.by)?.words?.[row.key];
  const behaves = row => !wordsOf(row)?.same;
  // A step that changes what its part does, for someone who uses it: not one that only supports another.
  const noticed = row => behaves(row) && !wordsOf(row)?.inner;
  // Its sentence from that feature's code. Only tidied: what the map says still holds. No sentence
  // yet: who is changing it, since the project's own sentence may no longer be true there.
  const sentence = row => wordsOf(row)?.now || (wordsOf(row)?.same && row.words) || isChanging([labelOf(find(row.by))]);
  // The fact of a changed step, for the card: what it does now, and what it did when that is known and
  // was something else. Without a sentence of its own: what its author wrote on it, and for a new step
  // what the map says of it. Undefined: there is none yet.
  function factOf(row) {
    const { was, now = row.says || (row.added && row.words) } = wordsOf(row) || {};
    return now ? { now, ...(was && !row.added && was !== now ? { was } : {}) } : undefined;
  }
  // As many sentences as an account has (worktree-account.ts); what commits say can be longer.
  const SHORT = 12;
  const SAME = 'It does the same as before.';
  // For a box on the map while one feature is shown.
  function says(item) {
    if (!st.sel || item?.kind !== 'step') return undefined;
    const row = rowsIn(st.sel, item)[0];
    return row && sentence(row);
  }

  // --- asking core -------------------------------------------------------------------------
  function ask() {
    clearTimeout(st.timer);
    st.timer = undefined;
    st.at = Date.now();
    st.req = nextSeq();
    send('map/worktrees', { req: st.req, ...(st.tag ? { tag: st.tag } : {}) });
  }
  // Agents did something: read again, soon but not at every line they write.
  function refresh() {
    if (st.timer) return;
    const wait = st.at + REFRESH_MS - Date.now();
    if (wait <= 0) { ask(); return; }
    st.timer = setTimeout(ask, wait);
    st.timer.unref?.();
  }
  // The features the card is about: their sentences are worth asking for.
  const opened = () => (st.sel ? [st.sel] : st.meet ? whoIn(st.meet).map(item => item.name) : []);
  function take(message) {
    if (message.req !== st.req) return;
    if (st.sel) askThread();
    // Nothing moved between parts, but a step open here may have been changed again.
    if (message.same) { for (const name of opened()) askChanges(name); return; }
    st.list = message;
    st.tag = message.tag;
    st.placed.clear();
    for (const item of shown()) askChanges(item.name);
    settle();
  }
  // What is shown may be gone: the feature was merged, or the two no longer meet there.
  function settle() {
    if (st.sel && !find(st.sel)) st.sel = undefined;
    if (st.meet && whoIn(st.meet).length < 2) st.meet = undefined;
    draw();
    onChange();
  }
  function askChanges(name) {
    const mine = slot(name);
    mine.factsReq = nextSeq();
    send('map/worktreeChanges', { req: mine.factsReq, name });
  }
  // What the quick model writes, only of what is open: the account of the feature on the card, and what
  // each changed step does. Each is asked for at most once a minute.
  const WRITES = {
    account: { type: 'map/worktreeAccount', wanted: (mine, name) => name === st.sel && mine.account?.writes === 'asked' },
    words: { type: 'map/worktreeWords', wanted: mine => mine.writes === 'asked' && !!mine.facts?.changes?.length },
  };
  function askWords(name) {
    const mine = slot(name);
    for (const [kind, { type, wanted }] of Object.entries(WRITES)) {
      const ask = (mine.asks[kind] ||= { req: 0, at: 0, timer: undefined });
      clearTimeout(ask.timer);
      ask.timer = undefined;
      if (!opened().includes(name) || !wanted(mine, name)) continue;
      const wait = ask.at + WORDS_MS - Date.now();
      if (wait > 0) { ask.timer = setTimeout(() => askWords(name), wait); ask.timer.unref?.(); continue; }
      ask.at = Date.now();
      ask.req = nextSeq();
      send(type, { req: ask.req, name });
    }
  }
  // The project's own code is read first, after a start: asked again until this can be, less and less often.
  const LATER_MS = 2000, LATER_MOST = 7;
  function takeChanges(message) {
    const mine = st.by.get(message.name);
    if (!mine || message.req !== mine.factsReq) return;
    if (message.status === 'later' && mine.later < LATER_MOST) {
      setTimeout(() => { if (mine.factsReq === message.req) askChanges(message.name); }, LATER_MS * 2 ** mine.later++).unref?.();
      return;
    }
    mine.later = 0;
    mine.facts = message.status === 'read' ? message : { name: message.name, missing: true };
    // Each row knows whose change it is.
    for (const row of mine.facts.changes || []) row.by = message.name;
    mine.writes = message.writes || 'done';
    mine.account = message.account;
    // While a changed step is worded again, what was said of this feature's code a moment ago stays.
    if (message.words || mine.writes !== 'asked') mine.words = message.words;
    st.placed.delete(message.name);
    askWords(message.name);
    settle();
  }
  function takeWords(kind, message) {
    const mine = st.by.get(message.name);
    if (!mine || message.req !== mine.asks[kind]?.req) return;
    if (kind === 'account') mine.account = message.account || (mine.account && { ...mine.account, writes: 'failed' });
    // Many steps are worded a few at a time: more are on their way. None came: what is known stands.
    else { if (message.status !== 'writing') mine.writes = 'done'; mine.words = message.words || mine.words; }
    if (!opened().includes(message.name)) return;
    draw();
    onChange();
  }
  // Any answer about the feature shown will do: one that comes after it was asked for again is still
  // its conversation, and dropping it would leave the card waiting while the project is busy.
  const askThread = () => send('map/worktreeThread', { req: nextSeq(), name: st.sel });
  function takeThread(message) {
    if (message.name !== st.sel) return;
    // What was on screen before this answer is not new.
    if (st.thread?.name === st.sel) st.heard = new Set([...(st.heard || []), ...st.thread.messages.map(one => one.id)]);
    st.thread = message.error ? { name: st.sel, error: message.error, messages: [] } : message;
    draw();
  }

  // --- the line above the map ----------------------------------------------------------------
  // Whose work it is (an older one with nobody on it: whose session it was), and how it stands.
  const agentOf = item => item.who?.agent || item.sessions?.[0]?.agent;
  const standing = item => [NAMES[agentOf(item)] || agentOf(item), item.who && STANDS[item.who.state]].filter(Boolean);
  // For the search: the part it changes most, then how many others.
  function placeWords(item) {
    const parts = partsOf(item).map(partName);
    return parts.length > 2 ? parts[0] + ' and ' + (parts.length - 1) + ' other parts' : join(parts);
  }
  const row = h('div', { class: 'bn-wt-row' });
  const othersButton = h('button', { type: 'button', class: 'bn-wt-others', data: { bins: 'worktreeOthers' }, 'aria-expanded': 'false' });
  othersButton.hidden = true;
  const others = h('div', { class: 'bn-wt-list' });
  others.hidden = true;
  line.append(row, othersButton, others);
  const rowOf = name => (name ? [...row.children].find(node => node.dataset.name === name) : undefined);
  // Why each is there, said once before them: at work now, or stopped earlier.
  const whenOf = item => (item.who.state === 'waiting' || item.who.state === 'working' ? 'now' : 'earlier');
  const whenWords = (when, list) => (when === 'now' ? 'Now' : list.every(item => whenOf(item) === 'now' || dayOf(item.lastAt) === 'Today') ? 'Earlier today' : 'Earlier');
  const grouped = list => ['now', 'earlier'].flatMap(when => {
    const own = list.filter(item => whenOf(item) === when);
    return own.length ? [h('span', { class: 'bn-wt-when', data: { when } }, whenWords(when, current())), ...own.map(feature)] : [];
  });
  const feature = item => {
    // The gecko says whose it is; a pointer or a screen reader gets the name.
    return h('button', { type: 'button', class: 'bn-wt-feature' + (item.name === st.sel ? ' on' : ''), data: { bins: 'worktreeOpen', name: item.name, when: whenOf(item) }, 'aria-pressed': String(item.name === st.sel),
      title: standing(item).join(' · '), 'aria-label': [labelOf(item), ...standing(item)].join(', ') },
      agentIcon(agentOf(item)), h('b', {}, labelOf(item)), item.who ? ' · ' + STANDS[item.who.state] : undefined);
  };
  let drawn = '';
  function drawLine() {
    line.hidden = !on();
    const list = on() ? current() : [];
    // Drawn again only when a word changes, so a row keeps the keyboard's focus while agents work.
    const now = JSON.stringify([st.sel, list.map(item => [whenOf(item), labelOf(item), ...standing(item)]), whenWords('earlier', list)]);
    if (now === drawn) return;
    drawn = now;
    const held = heldIn(line)?.dataset;
    row.replaceChildren(...grouped(list));
    fit();
    if (held?.name) (rowOf(held.name)?.hidden ? [...others.children].find(node => node.dataset.name === held.name) || othersButton : rowOf(held.name))?.focus?.({ preventScroll: true });
  }
  // One row, always: the features that do not fit wait behind how many they are. The one shown on the
  // map stays in the row.
  const GAP = 6;
  function fit() {
    const all = [...row.children], nodes = all.filter(node => node.dataset.name), leadOf = node => all.find(one => !one.dataset.name && one.dataset.when === node.dataset.when);
    for (const node of all) node.hidden = false;
    othersButton.hidden = true;
    const wide = new Map(all.map(node => [node, node.scrollWidth + GAP]));
    const kept = new Set(all);
    if (row.clientWidth > 0 && [...wide.values()].reduce((sum, one) => sum + one, 0) > row.clientWidth + GAP) {
      othersButton.hidden = false;
      othersButton.textContent = (nodes.length - 1) + ' more';
      let left = row.clientWidth + GAP;
      kept.clear();
      // One is there whatever its length: cut short, never gone.
      const first = rowOf(st.sel) || nodes[0];
      for (const node of [first, ...nodes.filter(one => one !== first)]) {
        const lead = leadOf(node);
        left -= wide.get(node) + (kept.has(lead) ? 0 : wide.get(lead));
        if (left < 0 && node !== first) break;
        kept.add(lead).add(node);
      }
    }
    for (const node of all) node.hidden = !kept.has(node);
    const count = nodes.filter(node => node.hidden).length;
    othersButton.hidden = !count;
    othersButton.textContent = count + ' more';
    if (!count) st.others = false;
    drawOthers();
  }
  function drawOthers() {
    others.hidden = !st.others;
    othersButton.setAttribute('aria-expanded', String(st.others));
    others.replaceChildren(...(st.others ? grouped([...row.children].filter(node => node.hidden && node.dataset.name).map(node => find(node.dataset.name))) : []));
  }
  function setOthers(open) {
    if (st.others === open) return;
    const held = !open && heldIn(others);
    st.others = open;
    drawOthers();
    if (held) othersButton.focus?.({ preventScroll: true });
  }
  line.addEventListener('keydown', event => { if (event.key === 'Escape' && st.others) { event.preventDefault?.(); event.stopPropagation?.(); setOthers(false); } });
  // A press anywhere else puts the list away.
  line.ownerDocument?.addEventListener?.('pointerdown', event => { if (st.others && !line.contains(event.target)) setOthers(false); }, true);
  function drawBar() {
    bar.hidden = !st.sel;
    bar.replaceChildren(...(st.sel ? [h('span', {}, 'Showing ' + labelOf(find(st.sel))), h('button', { type: 'button', class: 'bn-wt-back', data: { bins: 'worktreeClose' }, title: 'Esc' }, 'The project')] : []));
  }

  // --- the map ---------------------------------------------------------------------------------
  // The features changing a box, by name: the only mark they leave on it.
  function names(item) {
    const list = whoIn(item);
    if (!list.length) return undefined;
    const said = list.map(labelOf);
    if (list.length > 1 && item.kind === 'group') return h('span', { class: 'bn-wt-names' }, join(said));
    return h('button', { type: 'button', class: 'bn-wt-names', title: isChanging(said),
      data: list.length > 1 ? { bins: 'worktreeMeet', kind: item.kind, part: item.part, stage: item.stage, file: item.file, symbol: item.symbol } : { bins: 'worktreeOpen', name: list[0].name } }, join(said));
  }
  const words = item => { const list = whoIn(item); return list.length ? isChanging(list.map(labelOf)) : ''; };
  // While one feature is shown, the boxes it does not change step back.
  const classOf = item => { const one = st.sel && find(st.sel); return one && !changes(one, item) ? 'br-dim bn-wt-rest' : ''; };
  const meets = item => isBox(item) && whoIn(item).length > 1;
  // The timeline's lanes: where each left the line, which session ran where.
  const river = () => (shown().length ? { worktrees: shown().map(({ name, branch, base, main, sessions, stages, forkedAt, lastAt, plan }) => ({ name, branch, base, main, sessions, stages, forkedAt, lastAt, plan })), only: st.sel, merges: st.list.merges || [] } : undefined);
  function search(q) {
    const parts = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!parts.length || all().length < 2) return [];
    return all().filter(item => { const text = [labelOf(item), item.branch, item.asked].filter(Boolean).join(' ').toLowerCase(); return parts.every(part => text.includes(part)); })
      .map(item => ({ kind: 'worktree', title: labelOf(item), where: [...standing(item), placeWords(item)].filter(Boolean).join(' · '), keys: [...new Set(placesOf(item).flatMap(place => ['job:' + place.part, 'stage:' + place.stage]))], worktree: item.name }));
  }

  // --- opening and closing -----------------------------------------------------------------------
  function show(next, said) {
    // A step opened from the card is over it: what is shown now is not that.
    leaveStep();
    const other = st.sel !== next.sel;
    if (other) { st.thread = undefined; st.heard = undefined; st.long.clear(); st.pinned = true; }
    st.sel = next.sel;
    st.meet = next.meet;
    st.more = false;
    st.tab = 'how';
    if (other && st.sel) {
      askThread();
      // An older one, found by the search: its changes were not read yet.
      if (!st.by.get(st.sel)?.facts) askChanges(st.sel);
    }
    draw();
    for (const name of opened()) askWords(name);
    onChange();
    announce(said);
  }
  const focusCard = () => panel.querySelector?.('#bn-wt-heading')?.focus?.({ preventScroll: true });
  // here: opened from a box on the map that it changes: the map is in the right place already.
  function open(name, here = false) {
    if (!find(name)) return;
    if (!here) goWhole();
    setOthers(false);
    show({ sel: name }, 'Showing ' + labelOf(find(name)));
    focusCard();
  }
  // A part (or a stage or step in it) two features change: what it does in each. True when the card
  // was not on that part yet, so a first click shows it and the next goes inside.
  function meet(item, focus = false) {
    if (!meets(item)) return false;
    const first = st.meet?.part !== item.part;
    show({ meet: { kind: item.kind, part: item.part, stage: item.stage, file: item.file, symbol: item.symbol } }, meetWords(whoIn(item), item.part));
    if (focus) focusCard();
    return first;
  }
  // The keyboard goes back to the row, or the part, it came from.
  function close() {
    if (!st.sel && !st.meet) return;
    const { sel, meet: at } = st, held = heldIn(panel) || heldIn(bar);
    show({}, 'The project');
    if (held) (sel ? (rowOf(sel)?.hidden ? othersButton : rowOf(sel)) : [...(line.parentNode?.querySelectorAll?.('[data-bin]') || [])].find(node => node.dataset.bin === 'job:' + at.part))?.focus?.({ preventScroll: true });
  }

  // --- the card -----------------------------------------------------------------------------------
  const meetWords = (list, part) => (list.length === 2 ? 'Both are' : join(list.map(labelOf)) + ' are') + ' changing ' + partName(part);
  const head = (title, sub) => h('div', { class: 'bn-asset-head' },
    h('div', { class: 'bn-asset-title' }, h('h3', { id: 'bn-wt-heading', tabindex: '-1' }, title), sub?.length ? h('p', { class: 'bn-wt-sub' }, sub) : undefined),
    h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'worktreeClose' }, 'aria-label': 'The project', title: 'The project' }, '×')));
  const more = count => (count > 0 ? h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeMore' } }, count + ' more') : undefined);
  function draw() {
    drawLine();
    drawBar();
    panel.hidden = !st.sel && !st.meet;
    const before = body(), was = before && before.dataset.of === st.sel + '\n' + st.tab ? before.scrollTop : 0;
    const held = heldIn(panel);
    panel.classList.toggle('chat', !!st.sel);
    panel.replaceChildren(...(st.sel ? featureCard(find(st.sel)) : st.meet ? meetCard() : []).filter(Boolean));
    dockBranch();
    const next = body();
    if (next) {
      // Drawn anew while you read: it stays where you were. The chat stays at its newest message unless
      // you scrolled up.
      next.dataset.of = st.sel + '\n' + st.tab;
      next.scrollTop = st.tab === 'chat' && st.pinned ? next.scrollHeight : was;
      if (st.tab === 'chat') next.addEventListener('scroll', () => { st.pinned = next.scrollHeight - next.scrollTop - next.clientHeight < 48; });
    }
    if (held) (held.id ? panel.querySelector('#' + held.id) : [...panel.querySelectorAll('button')].find(node => sameButton(node, held)) || panel.querySelector('#bn-wt-heading'))?.focus?.({ preventScroll: true });
  }
  // What scrolls in the open tab.
  const body = () => panel.querySelector?.('.bn-wt-scroll') || undefined;
  // What the keyboard is on in the card, to find it again when the card is drawn anew.
  const heldIn = box => { const node = box.ownerDocument?.activeElement; return node && node !== box && box.contains?.(node) ? node : undefined; };
  const sameButton = (one, other) => ['bins', 'name', 'part', 'id', 'tab', 'file', 'symbol'].every(key => one.dataset[key] === other.dataset[key]);
  // The card's room changed: a chat at its newest message stays there.
  function refit() {
    if (!line.hidden) fit();
    const open = body();
    if (open && st.tab === 'chat' && st.pinned) open.scrollTop = open.scrollHeight;
  }
  // One feature: who is on it, and two readings of it, one at a time, each with the whole card under its
  // name: how it changes, and the chat.
  const TABS = { how: 'How it changes', chat: 'Chat' };
  const featureCard = item => [head(labelOf(item), [agentIcon(agentOf(item)), standing(item).join(' · ')].filter(Boolean)),
    h('div', { class: 'bn-wt-tabs', role: 'tablist', 'aria-label': labelOf(item) }, Object.entries(TABS).map(([tab, words]) => h('button', { type: 'button', id: 'bn-wt-tab-' + tab, class: 'bn-wt-tab' + (tab === st.tab ? ' on' : ''), role: 'tab',
      data: { bins: 'worktreeTab', tab }, 'aria-selected': String(tab === st.tab), tabindex: tab === st.tab ? '0' : '-1', ...(tab === st.tab ? { 'aria-controls': 'bn-wt-body' } : {}) }, words))),
    h('div', { id: 'bn-wt-body', class: 'bn-wt-body' + (st.tab === 'how' ? ' bn-wt-note bn-wt-scroll' : ''), role: 'tabpanel', 'aria-labelledby': 'bn-wt-tab-' + st.tab, ...(st.tab === 'how' ? { tabindex: '0' } : {}) },
      st.tab === 'how' ? noteOf(item) : threadPart(item.sessions[0], item))];
  function openTab(tab, focus) {
    if (!TABS[tab] || !st.sel) return;
    // The chat opens at its newest message.
    if (tab !== st.tab) { st.tab = tab; st.pinned = true; draw(); }
    if (focus) panel.querySelector('#bn-wt-tab-' + tab)?.focus?.({ preventScroll: true });
  }
  // The arrow keys go from one tab to the other, as in any row of tabs.
  panel.addEventListener('keydown', event => {
    const on = event.target?.closest?.('.bn-wt-tab')?.dataset.tab, names = Object.keys(TABS);
    if (!on || event.metaKey || event.ctrlKey || event.altKey) return;
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    const next = step ? names[(names.indexOf(on) + step + names.length) % names.length] : { Home: names[0], End: names.at(-1) }[event.key];
    if (!next) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    openTab(next, true);
  });
  // What the page it opens has (agent-view.js): the request, and the changes it made.
  const sessionLink = (session, item) => h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'sessionOpen', id: session.id, agent: session.agent, title: item.asked || '' } },
    (NAMES[session.agent] || session.agent) + '’s session: what it was asked and what it changed');
  // How the feature changes the system, for someone who does not read code: a sentence or two for the
  // whole (the account, stages/worktree-account.ts, the most telling first), then each part with the
  // steps that change what it does. What is on no part of the map is the rest of the account, never a
  // list of steps: that is the inside of the program. Never a file's name, and never how many.
  function noteOf(item) {
    const mine = st.by.get(item.name), all = read(item.name) || [], account = mine?.account;
    // Types, values and tests are no steps of the program: said only when nothing else changed.
    const stepsOf = rows => { const steps = rows.filter(row => !row.detail); return steps.length ? steps : rows; };
    const lines = (account?.lines || []).slice(0, SHORT), whole = lines.slice(0, 2).map(one => one.text);
    // What stands until the account is written is said as it is; what comes is on its way.
    const writing = !mine?.facts || (account?.writes === 'asked' && !!account.plain), wording = !writing && mine.writes === 'asked';
    const first = part => { const at = (account?.lines || []).findIndex(one => one.part === part); return at < 0 ? Infinity : at; };
    const also = part => whoIn({ kind: 'job', part }).filter(one => one !== item);
    // Where another feature is changing the same part comes first, then what matters most.
    const parts = partsOf(item).sort((a, b) => !!also(b).length - !!also(a).length || (first(a) === first(b) ? 0 : first(a) - first(b)));
    const blocks = parts.map(part => {
      const own = stepsOf(all.filter(row => row.part === part)), real = own.filter(noticed);
      // A step of the map is there to open, with or without a sentence; those with one come first.
      const facts = real.filter(row => row.step || factOf(row)).sort((a, b) => !!factOf(b) - !!factOf(a)).map(row => factRow(row, item));
      return h('section', { class: 'bn-wt-part' },
        h('h4', {}, h('button', { type: 'button', class: 'bn-wt-go', data: { bins: 'worktreePlace', part }, title: 'Show ' + partName(part) + ' on the map' }, partName(part))),
        facts.length ? h('ul', { class: 'bn-wt-facts' }, facts) : h('p', { class: 'bn-wt-quiet' }, own.length && !own.some(behaves) ? SAME : own.length && !real.length ? 'Only how it works inside changes here.' : isChanging([labelOf(item)]) + ' part.'),
        alsoRow(also(part), item, part));
    });
    // What the map has no part for: how the system changes there, in the rest of the account.
    const rest = lines.slice(2).filter(one => !parts.length || !one.part).map(one => h('li', {}, one.text)), off = rest.length ? h('ul', { class: 'bn-wt-lines' }, rest) : undefined;
    const same = !!mine?.facts && !writing && !whole.length && !parts.length && !!account && (account.quiet || !account.plain);
    return [
      whole.length ? h('div', { class: 'bn-wt-whole' }, whole.map(text => h('p', {}, text))) : undefined,
      writing ? h('p', { class: 'bn-muted', role: 'status' }, 'Reading how it changes the system…') : undefined,
      ...blocks,
      same ? h('p', {}, SAME) : !parts.length && mine?.facts ? h('p', { class: 'bn-wt-quiet' }, 'What it is changing is not on the map yet.') : undefined,
      parts.length && off ? h('section', { class: 'bn-wt-part' }, h('h4', {}, 'Not on the map yet'), off) : off,
      !same && !parts.length && mine?.facts && !writing && !whole.length ? h('p', {}, 'How it changes the system is not known yet.') : undefined,
      wording && parts.length ? h('p', { class: 'bn-muted', role: 'status' }, 'Reading what each step does…') : undefined,
    ].filter(Boolean);
  }
  // One changed step: what it did, and what it does now. A button when the map has it.
  function factRow(row, item) {
    const fact = factOf(row), say = (label, words, kind) => h('span', { class: 'bn-wt-say ' + kind }, label ? h('i', {}, label) : undefined, ' ', h('span', {}, words));
    const said = fact ? [fact.was ? say('Did', fact.was, 'did') : undefined, row.added ? say('New', fact.now, 'new') : say('Now', fact.now, 'now')].filter(Boolean)
      // Which step it is, in the map's words for it: what it does by now is not known yet.
      : [say('', isChanging([labelOf(item)]) + ' step' + (row.words ? ': “' + row.words.replace(/\.$/, '') + '”' : '') + '.', 'wait')];
    return h('li', { class: 'bn-wt-fact' }, row.step
      ? h('button', { type: 'button', class: 'bn-wt-go', data: { bins: 'worktreeStep', part: row.part, stage: row.stage, file: row.file, symbol: row.symbol, line: row.line }, title: 'Show this step on the map, and how it works' }, said)
      : h('div', {}, said));
  }
  // Who else is changing the part, and git's answer: one quiet line.
  function alsoRow(others, item, part) {
    if (!others.length) return undefined;
    return h('p', { class: 'bn-wt-quiet bn-wt-also' }, h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeMeet', kind: 'job', part } }, isChanging(others.map(labelOf)) + ' too.'),
      mergeWords([item, ...others], item).map(text => ' ' + text));
  }
  // Two features in one place: the step both change, as each has it. When they change different steps
  // there, each one's own.
  function meetCard() {
    const list = whoIn(st.meet), mine = new Map(list.map(item => [item.name, rowsIn(item.name, st.meet).sort((a, b) => behaves(b) - behaves(a))]));
    const steps = new Map();
    for (const row of [...mine.values()].flat()) steps.set(row.file + '#' + row.symbol, [...(steps.get(row.file + '#' + row.symbol) || []), row]);
    const shared = [...steps.values()].filter(group => new Set(group.map(row => row.by)).size > 1)
      .sort((a, b) => b.filter(behaves).length - a.filter(behaves).length);
    const pair = (items, group) => h('dl', { class: 'bn-wt-each' }, items.flatMap(item => {
      const row = group?.find(one => one.by === item.name) || mine.get(item.name)[0];
      return [h('dt', {}, h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeOpen', name: item.name } }, labelOf(item))),
        h('dd', {}, row ? sentence(row) : isChanging([labelOf(item)]))];
    }));
    const rest = shared.slice(1);
    return [head(meetWords(list, st.meet.part)), pair(list, shared[0]),
      ...(st.more ? rest.map(group => pair(list.filter(item => group.some(row => row.by === item.name)), group)) : [more(rest.length)]),
      ...mergeWords(list).map(text => h('p', { class: 'bn-wt-merge' }, text))];
  }
  // Git's own answer, of `about` and the others when the card is one feature's. None: nothing is said.
  function mergeWords(list, about) {
    const known = (st.list.merges || []).filter(pair => pair.worktrees.every(name => list.some(item => item.name === name)));
    const no = known.filter(pair => !pair.clean && (!about || pair.worktrees.includes(about.name)));
    if (list.length === 2) return known.length ? [no.length ? 'Git cannot merge these two yet.' : 'These two can be merged.'] : [];
    if (no.length) return no.map(pair => 'Git cannot merge ' + join(pair.worktrees.map(name => labelOf(find(name)))) + ' yet.');
    return known.length === list.length * (list.length - 1) / 2 && known.every(pair => pair.clean) ? ['These can all be merged.'] : [];
  }

  // --- the conversation ------------------------------------------------------------------------------
  const agentIcon = agent => (agent && agentView.icon ? agentView.icon(agent) : undefined);
  const clock = ms => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const dayOf = ms => {
    const at = new Date(ms), now = new Date();
    const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(at.getFullYear(), at.getMonth(), at.getDate())) / 86400000);
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  };
  // Only what someone said: what the agent did is under "Everything it did".
  const SAID = new Set(['asked', 'said', 'mail']);
  // Longer than this and a message is folded, with the rest a press away.
  const LONG = 700, LONG_LINES = 14;
  // What was asked is on the right, what the agent said on the left; the name is said when the
  // speaker changes.
  function messageRow(message, first) {
    const fresh = st.heard && !st.heard.has(message.id) ? ' new' : '', asked = message.kind === 'asked';
    const long = message.text.length > LONG || message.text.split('\n').length > LONG_LINES, open = st.long.has(message.id);
    const who = message.fromName + (message.kind === 'mail' && message.toName ? ' to ' + message.toName : '');
    return h('li', { class: 'bn-wt-msg ' + (asked ? 'out' : 'in') + (first ? ' first' : '') + fresh },
      h('div', { class: 'bn-wt-who' + (first ? '' : ' same') }, asked ? undefined : agentIcon(message.from), who),
      h('div', { class: 'bn-wt-bubble' },
        h('div', { class: 'bn-md bn-wt-text' + (long && !open ? ' cut' : '') }, markdownNodes(message.text, h)),
        h('div', { class: 'bn-wt-end' },
          long ? h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeLong', id: message.id }, 'aria-expanded': String(open) }, open ? 'Show less' : 'Read more') : undefined,
          message.at ? h('time', { title: new Date(message.at).toLocaleString() }, clock(message.at)) : undefined)));
  }
  function threadPart(session, item) {
    const thread = st.thread?.name === st.sel ? st.thread : undefined;
    const plain = text => [h('p', { class: 'bn-wt-thread-none bn-muted', role: 'status' }, text), session && h('div', { class: 'bn-wt-foot' }, sessionLink(session, item))];
    if (!thread || thread.error) return plain(thread?.error || 'Reading the chat…');
    const said = thread.messages.filter(message => SAID.has(message.kind));
    if (!said.length && !thread.live?.length) return plain('Nothing has been said here yet.');
    const rows = thread.earlier ? [h('li', { class: 'bn-wt-day' }, plural(thread.earlier, 'earlier message') + ' not shown')] : [];
    let day = '', before;
    for (const message of said) {
      const label = message.at ? dayOf(message.at) : '';
      if (label && label !== day) { day = label; before = undefined; rows.push(h('li', { class: 'bn-wt-day' }, label)); }
      const speaker = [message.kind === 'asked', message.fromName, message.kind === 'mail' && message.toName].join('\n');
      rows.push(messageRow(message, speaker !== before));
      before = speaker;
    }
    // At it right now: the last line, as someone typing is in a messenger.
    for (const live of thread.live || [])
      rows.push(h('li', { class: 'bn-wt-live' }, live.state === 'working' ? h('span', { class: 'bn-wt-typing', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')) : undefined,
        (NAMES[live.agent] || live.agent) + ' is ' + STANDS[live.state]));
    // After the last message, not under them: a line there would take the messages' room for good.
    if (session) rows.push(h('li', { class: 'bn-wt-foot' }, sessionLink(session, item)));
    return [h('ol', { id: 'bn-wt-log', class: 'bn-wt-thread bn-wt-scroll', role: 'log', tabindex: '0', 'aria-label': 'Chat, oldest first' }, rows)];
  }

  // The map's clicks.
  function act(what, target) {
    const { name, kind, part, stage, file, symbol } = target.dataset;
    const onMap = !!target.closest?.('.bn-wt-names');
    // The same feature again: back to the project.
    if (what === 'worktreeOpen') { if (name === st.sel) close(); else open(name, onMap); }
    else if (what === 'worktreeMeet') { if (!onMap) goWhole(); meet({ kind, part, stage, file, symbol }, true); }
    // The project, all of it; the card's × only puts the card away.
    else if (what === 'worktreeClose') { if (target.closest?.('.bn-wt-bar')) goWhole(); close(); }
    else if (what === 'worktreeOthers') setOthers(!st.others);
    else if (what === 'worktreeTab') openTab(target.dataset.tab);
    else if (what === 'worktreeMore') { st.more = !st.more; draw(); }
    else if (what === 'worktreeLong') { const { id } = target.dataset; if (!st.long.delete(id)) st.long.add(id); st.pinned = false; draw(); }
    else if (what === 'worktreePlace') void goPath(['job:' + part]);
    else if (what === 'worktreeStep') void goStep({ part, stage, file, symbol, line: Number(target.dataset.line) || undefined },
      // The way back from it: the card, at the step it was opened from.
      { label: labelOf(find(st.sel)), focus: () => ([...panel.querySelectorAll('button')].find(node => sameButton(node, target)) || panel.querySelector('#bn-wt-heading'))?.focus?.({ preventScroll: true }) });
  }
  function receive(kind, message) {
    if (kind === 'worktrees') take(message);
    else if (kind === 'worktreeChanges') takeChanges(message);
    else if (kind === 'worktreeWords') takeWords('words', message);
    else if (kind === 'worktreeAccount') takeWords('account', message);
    else if (kind === 'worktreeThread') takeThread(message);
    else return false;
    return true;
  }
  return { panel, bar, act, classOf, close, isOpen: () => !!(st.sel || st.meet), meet, meets, names, on, open, receive, refit, refresh, river, says, search, words };
}

const BINS_WORKTREES_STYLE = `
/* The line of features above the map: plain words in one row, and how many more there are. */
.st-bins .bn-wt-line { position: relative; z-index: 31; flex: none; display: flex; align-items: center; gap: 6px; padding: 4px 8px; border-bottom: 1px solid var(--bn-hair); background: var(--bn-chrome); font-size: 12.5px; }
.st-bins :is(.bn-wt-line, .bn-wt-bar)[hidden], .st-bins .bn-wt-panel[hidden] { display: none; }
.st-bins .bn-wt-row { flex: 1 1 0; min-width: 0; display: flex; gap: 6px; }
.st-bins :is(.bn-wt-feature, .bn-wt-others) { all: unset; box-sizing: border-box; cursor: pointer; padding: 4px 8px; border-radius: 6px; color: var(--bn-muted); }
.st-bins .bn-wt-row .bn-wt-feature { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-wt-when { flex: none; align-self: center; padding-left: 8px; font-size: 11.5px; color: var(--bn-faint, var(--bn-muted)); white-space: nowrap; }
.st-bins .bn-wt-row .bn-wt-feature + .bn-wt-when { margin-left: 8px; padding-left: 16px; border-left: 1px solid var(--bn-hair); }
.st-bins .bn-wt-list .bn-wt-when { justify-self: start; align-self: auto; padding: 4px 8px 0; }
.st-bins .bn-wt-others { flex: none; white-space: nowrap; }
.st-bins :is(.bn-wt-feature, .bn-wt-when, .bn-wt-others, .bn-wt-list)[hidden] { display: none; }
.st-bins .bn-wt-list { position: absolute; top: calc(100% + 2px); right: 8px; box-sizing: border-box; max-width: calc(100% - 16px); max-height: 50vh; overflow: auto; display: grid; gap: 2px; padding: 4px; border: 1px solid var(--bn-border); border-radius: 8px; background: var(--bn-surface); box-shadow: 0 8px 24px rgba(0, 0, 0, .18); }
.st-bins .bn-wt-list .bn-wt-feature { overflow-wrap: anywhere; }
.st-bins .bn-wt-feature b { font-weight: 600; color: var(--bn-ink); }
/* The agent's gecko, the size it has in the chat. */
.st-bins :is(.bn-wt-who, .bn-wt-feature, .bn-wt-sub) .bn-av-icon { width: 14px; height: 14px; }
.st-bins .bn-wt-feature .bn-av-icon { margin-right: 6px; vertical-align: -2px; }
.st-bins button:is(.bn-wt-feature, .bn-wt-others):hover:not(:disabled) { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); }
.st-bins .bn-wt-feature.on { background: color-mix(in oklch, var(--bn-ink) 11%, transparent); color: var(--bn-ink); }
.st-bins :is(.bn-wt-feature, .bn-wt-others, .bn-wt-names, .bn-wt-back, .bn-wt-link, .bn-wt-go):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; border-radius: 4px; }
.st-bins :is(.bn-wt-feature, .bn-wt-go):focus-visible { outline-offset: -2px; }
/* A box says who is changing it, under its title: words, no pill and no border. */
.st-bins .bn-wt-names { all: unset; box-sizing: border-box; flex: none; max-width: 100%; font-size: 12px; line-height: 1.4; font-weight: 600; color: var(--bn-ink); overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.st-bins button.bn-wt-names { cursor: pointer; }
.st-bins button:is(.bn-wt-names, .bn-wt-back, .bn-wt-link):hover:not(:disabled) { background: none; text-decoration: underline; }
/* A short box keeps its name and who is on it, and leaves its sentence out. */
.st-bins .bn-bin.compact:not(.two-gist):has(.bn-wt-names) .bn-gist { display: none; }
.st-bins .bn-head > .bn-wt-names { flex: 0 1 auto; -webkit-line-clamp: 1; }
/* Where the map's caption is while one feature is shown: the same small line, so it covers no box. */
.st-bins .bn-wt-bar { position: absolute; left: 16px; top: 5px; z-index: 4; box-sizing: border-box; max-width: calc(100% - var(--tl-card, var(--br-panel)) - 32px); min-height: 24px; display: flex; align-items: center; gap: 12px; padding: 0 6px; border-radius: 6px; background: var(--bn-page); font-size: 12px; color: var(--bn-ink); }
.st-bins .bn-wt-bar > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-wt-back { all: unset; flex: none; cursor: pointer; color: var(--bn-link); white-space: nowrap; }
.st-bins:has(.bn-wt-bar:not([hidden])) .bn-tl-cap { visibility: hidden; }
/* What it does not change steps back; hover or the keyboard brings a box up again. */
.st-bins .bn-bin.bn-wt-rest:not(:hover, :focus-visible) > * { opacity: .6; }
/* The card: a title, then plain sentences under hairlines. */
.st-bins .bn-wt-panel { z-index: 29; display: flex; flex-direction: column; align-items: stretch; gap: 10px; }
.st-bins .bn-wt-panel .bn-asset-head { margin: 0; }
.st-bins .bn-wt-panel .bn-asset-head + * { padding-top: 0; border-top: 0; }
.st-bins .bn-wt-panel h3 { margin: 0; outline: none; overflow-wrap: anywhere; }
.st-bins .bn-wt-panel :is(h4, p, dl, dd) { margin: 0; overflow-wrap: anywhere; }
.st-bins .bn-wt-sub { display: flex; align-items: center; gap: 5px; margin-top: 2px; font-size: 12.5px; color: var(--bn-muted); }
.st-bins .bn-wt-each dt { font-size: 12px; font-weight: 600; color: var(--bn-muted); }
.st-bins .bn-wt-link { all: unset; cursor: pointer; justify-self: start; align-self: flex-start; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-link:hover { color: var(--bn-ink); }
.st-bins .bn-wt-each { display: grid; gap: 3px; padding-top: 10px; border-top: 1px solid var(--bn-hair); font-size: 13px; line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-wt-each dd + dt { margin-top: 8px; }
.st-bins .bn-wt-merge { padding-top: 10px; border-top: 1px solid var(--bn-hair); font-size: 13px; font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-merge + .bn-wt-merge { padding-top: 0; border-top: 0; }
/* One feature: its name on top, its two tabs, and under them the open one with all the rest of the card. */
.st-bins .bn-wt-panel.chat { gap: 0; padding: 0; overflow: hidden; container: bn-wt / size; }
.st-bins .bn-wt-panel.chat .bn-asset-head { flex: none; padding: 12px 14px 6px; border-bottom: 0; }
.st-bins .bn-wt-tabs { flex: none; display: flex; gap: 18px; padding: 0 14px; border-bottom: 1px solid var(--bn-hair); }
.st-bins .bn-wt-tab { all: unset; box-sizing: border-box; cursor: pointer; margin-bottom: -1px; padding: 5px 0 7px; border-bottom: 1.5px solid transparent; font-size: 12.5px; line-height: 1.4; color: var(--bn-muted); white-space: nowrap; }
.st-bins button.bn-wt-tab:hover:not(:disabled) { background: none; color: var(--bn-ink); }
.st-bins .bn-wt-tab.on { border-bottom-color: var(--bn-ink); font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-tab:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 3px; }
.st-bins .bn-wt-panel.chat .bn-wt-body { flex: 1 1 0; min-height: 0; padding: 0; display: flex; flex-direction: column; }
.st-bins .bn-wt-panel.chat .bn-wt-note { overflow: auto; overscroll-behavior: contain; box-sizing: border-box; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; align-content: start; padding: 12px 14px 16px; font-size: 13px; line-height: 1.5; }
.st-bins .bn-wt-note:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; }
.st-bins .bn-wt-whole { display: grid; gap: 6px; font-size: 13.5px; }
.st-bins .bn-wt-quiet { color: var(--bn-muted); }
/* A part of the map: its name, then its changed steps, inside a light edge. */
.st-bins .bn-wt-part { min-width: 0; padding: 4px; border: 1px solid var(--bn-hair); border-radius: 8px; }
.st-bins .bn-wt-part > h4 { font-size: 13px; font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-part > h4:not(:has(button)), .st-bins .bn-wt-part > .bn-wt-quiet { padding: 6px 8px; }
.st-bins .bn-wt-also { font-size: 12px; }
.st-bins .bn-wt-facts { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }
.st-bins .bn-wt-fact > div { padding: 6px 8px; }
/* The rest of the account, where the map has no part: one change, one sentence, each with its own mark. */
.st-bins .bn-wt-lines { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.st-bins .bn-wt-part > .bn-wt-lines { padding: 2px 8px 8px; }
.st-bins .bn-wt-lines li { position: relative; padding-left: 14px; overflow-wrap: anywhere; }
.st-bins .bn-wt-lines li::before { content: ''; position: absolute; left: 3px; top: .62em; width: 4px; height: 4px; border-radius: 50%; background: var(--bn-muted); }
/* What opens a place on the map: the whole row, with a small arrow at its end. */
.st-bins .bn-wt-go { all: unset; box-sizing: border-box; cursor: pointer; position: relative; display: block; width: 100%; padding: 6px 22px 6px 8px; border-radius: 6px; }
.st-bins .bn-wt-go::after { content: '›'; position: absolute; right: 9px; top: 5px; color: var(--bn-muted); opacity: .7; }
.st-bins button.bn-wt-go:hover:not(:disabled) { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); }
.st-bins .bn-wt-go:hover::after { color: var(--bn-ink); opacity: 1; }
/* What a step did, then what it does now, one under the other. */
.st-bins .bn-wt-say { display: grid; grid-template-columns: 30px minmax(0, 1fr); overflow-wrap: anywhere; }
.st-bins .bn-wt-say + .bn-wt-say { margin-top: 2px; }
.st-bins .bn-wt-say i { font-style: normal; font-size: 11.5px; line-height: 1.7; color: var(--bn-muted); }
.st-bins .bn-wt-say.new i { color: var(--br-new-c); }
.st-bins .bn-wt-say.now i { color: var(--br-changed-c); }
.st-bins .bn-wt-say:is(.did, .wait) { color: var(--bn-muted); }
.st-bins .bn-wt-say.wait { display: block; }
/* A shorter card: less around the words, and long messages folded sooner, so the newest one and its
   "Read more" are in sight. */
@container bn-wt (max-height: 460px) {
  .st-bins .bn-wt-panel.chat .bn-asset-head { padding-block: 7px 2px; }
  .st-bins .bn-wt-panel.chat .bn-asset-title { display: flex; align-items: baseline; gap: 8px; }
  .st-bins .bn-wt-tab { padding: 3px 0 5px; }
  .st-bins .bn-wt-panel.chat .bn-wt-note { gap: 10px; padding-block: 9px 12px; }
  .st-bins .bn-wt-panel.chat .bn-wt-thread { padding-block: 8px; }
  .st-bins .bn-wt-text.bn-wt-text.cut { max-height: 7.3em; }
}
@container bn-wt (max-height: 240px) { .st-bins .bn-wt-text.bn-wt-text.cut { max-height: 4.4em; } }
/* Under the map in a narrow pane, a feature's card starts taller than other panels; dragging its edge
   still decides (bins-edges.js writes --dock-h). Set inside .st-bins: that is the container asked. */
@container (max-width: 760px) { .st-bins .bn-mapwrap:has(.bn-wt-panel.chat:not([hidden])) { --dock-rest: .68; } }
.st-bins .bn-wt-thread { flex: 1 1 0; min-height: 0; list-style: none; margin: 0; padding: 12px 14px; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 3px; font-size: 13px; }
/* A short conversation sits at the bottom, next to what comes next. */
.st-bins .bn-wt-thread > :first-child { margin-top: auto; }
.st-bins .bn-wt-thread-none { flex: 1 1 0; display: grid; place-items: center; padding: 14px; text-align: center; font-size: 13px; }
.st-bins .bn-wt-day { align-self: center; padding: 10px 0 2px; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-wt-msg { position: relative; flex: none; align-self: flex-start; display: flex; flex-direction: column; align-items: flex-start; max-width: 88%; }
.st-bins .bn-wt-msg.out { align-self: flex-end; align-items: flex-end; }
.st-bins .bn-wt-msg.first { margin-top: 9px; }
.st-bins .bn-wt-day + .bn-wt-msg.first { margin-top: 0; }
.st-bins .bn-wt-who:not(.same) { display: flex; align-items: center; gap: 5px; margin: 0 4px 3px; font-size: 11.5px; font-weight: 600; color: var(--bn-muted); }
/* Said once for several messages in a row; a screen reader hears it with each. */
.st-bins .bn-wt-who.same { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.st-bins .bn-wt-bubble { min-width: 0; max-width: 100%; box-sizing: border-box; padding: 7px 11px 6px; border-radius: 14px; background: color-mix(in srgb, var(--bn-ink) 7%, var(--bn-surface)); }
.st-bins .bn-wt-msg.out .bn-wt-bubble { background: color-mix(in srgb, var(--bn-link) 20%, var(--bn-surface)); }
.st-bins .bn-wt-msg.in.first .bn-wt-bubble { border-top-left-radius: 4px; }
.st-bins .bn-wt-msg.out.first .bn-wt-bubble { border-top-right-radius: 4px; }
/* Ordinary text: a heading in a message is a bold line, not a title. */
.st-bins .bn-wt-text { line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-wt-text > * { margin-bottom: 6px !important; }
.st-bins .bn-wt-text > :last-child { margin-bottom: 0 !important; }
.st-bins .bn-wt-text :is(h2, h3, h4, h5, h6).bn-md-h { margin: 8px 0 2px; padding: 0; border: 0; font-size: 13px; font-weight: 600; color: inherit; }
/* No colours of the reader's: only its shapes. */
.st-bins .bn-wt-text :is(strong, em, li, code, .bn-md-label, .bn-md-link) { color: inherit; }
.st-bins .bn-wt-text :not(pre) > code { background: color-mix(in srgb, var(--bn-ink) 9%, transparent); }
.st-bins .bn-wt-text li::marker { color: inherit; }
.st-bins .bn-wt-text .bn-md-code { border-left: 0; }
.st-bins .bn-wt-text > :first-child { margin-top: 0 !important; }
.st-bins .bn-wt-text :is(pre, table) { max-width: 100%; overflow: auto; }
.st-bins .bn-wt-text.cut { max-height: 13.2em; overflow: hidden; mask-image: linear-gradient(#000 78%, transparent); }
.st-bins .bn-wt-end { display: flex; align-items: baseline; justify-content: flex-end; gap: 12px; margin-top: 2px; font-size: 10.5px; line-height: 1.4; color: var(--bn-muted); font-variant-numeric: tabular-nums; }
.st-bins .bn-wt-end .bn-wt-link { margin-right: auto; font-size: 12px; color: var(--bn-ink); }
.st-bins .bn-wt-live { display: flex; align-items: center; gap: 8px; margin-top: 9px; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-typing { display: inline-flex; gap: 3px; }
.st-bins .bn-wt-typing i { width: 5px; height: 5px; border-radius: 50%; background: var(--bn-muted); }
.st-bins .bn-wt-foot { flex: none; display: flex; padding: 8px 14px; }
.st-bins .bn-wt-thread > .bn-wt-foot { padding: 12px 4px 0; }
.st-bins .bn-wt-thread:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; }
body.vscode-high-contrast .st-bins .bn-wt-bubble, body.vscode-high-contrast-light .st-bins .bn-wt-bubble { border: 1px solid var(--bn-border); }
@media (prefers-reduced-motion: no-preference) {
  .st-bins .bn-wt-typing i { animation: bn-wt-type 1.2s ease-in-out infinite; }
  .st-bins .bn-wt-typing i:nth-child(2) { animation-delay: .15s; }
  .st-bins .bn-wt-typing i:nth-child(3) { animation-delay: .3s; }
  .st-bins .bn-wt-msg.new { animation: bn-wt-in .28s ease-out; }
}
@keyframes bn-wt-type { 0%, 60%, 100% { opacity: .35; transform: none; } 30% { opacity: 1; transform: translateY(-2px); } }
@keyframes bn-wt-in { from { opacity: 0; transform: translateY(6px); } }
`;

module.exports = { createBinsWorktrees, BINS_WORKTREES_STYLE };
