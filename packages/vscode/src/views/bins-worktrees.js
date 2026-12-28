'use strict';
// Who is working, and what it changes: the features on the map, when agents work in other checkouts of this
// repo. One line above the map, one row high, says who is at work now, and after that who stopped
// earlier today (the agent's gecko, then "live-alerts · still working"); what does not fit waits
// behind "3 more", and an older checkout is found by the search only.
//
// At first look the map is just the system: each part's name and what it does. Press a feature and every
// part it changes lights up, with no word on it. One part: Yamori's gecko sits on it and says what the
// feature is changing. Several: each has a small gecko and its own change in one line, and the speaking gecko
// says how many. Press a lit part and the card beside the map tells its story: before, after, and how it runs,
// in words that agree with each other (stages/worktree-story.ts); the rest is folded. The card of the feature
// itself has two tabs: how it changes, and the chat. A part and a step open on the map. What the map has no
// part for is told in the account's sentences, never step by step.
//
// Two features also meet when one uses what the other changes, in other files and though git can merge
// them (stages/worktree-meets.ts, from the code, no model). Then Yamori's gecko says it, beside its
// button: first the result a person would get, and on "Why?" what each side now does. Both parts light
// up and say what they do now and did before, and a line between them carries what one hands the other
// (bins-view.js draws it). The words come from core (meets-words.ts). Only a wrong result, or a plan that
// waits for the person, is said before anything is pressed. Not known to be bad: it is on the feature's card,
// with no result. Nothing says that a meeting is safe: git's answer is git's, apart from it. When git cannot
// join the two, the gecko says it once, with both names, when either is pressed, and the parts both change carry
// a mark; nothing here joins anything.
//
// What it says of two features, or a question about one, can be sent to an agent open in Orca: the person
// chooses which, can change the message, and presses Send (bins-send.js). Core adds where to look in the code
// and sends it once (stages/send-desk.ts). That, what to look at before a feature is joined, and the order in which
// the features could land (bins-landing.js) are folded on its card: none of it is there at first look.
//
// Who changes what, how each agent stands and git's answer come from core with no model
// (agentwatch/worktree-view.ts). What each step does now is read from that feature's own code by the
// map (stages/worktree-changes.ts); its sentence is written by the quick model, once, in a trusted
// folder, and only for what someone opened. Until there is one a box says "live-alerts is changing
// this", never what the step does in the project. The sentences for the whole are written by the quick
// model from all of it (stages/worktree-account.ts). Neither ever has the name of a file. Nothing here writes a file, and
// nothing is told to an agent without a press.
//
// Like the other bins-* parts: createBinsWorktrees gets what it uses from the map, and the page
// script defines it beside createBinsView (stagesClient), so it uses no other names than its two parts:
// bins-landing.js (what to look at, landing order), bins-send.js (sending to an agent in Orca) and bins-reply.js
// (answering one in the Chat tab).

const { createBinsLanding } = require('./bins-landing');
const { createBinsReply } = require('./bins-reply');
const { createBinsSend } = require('./bins-send');

function createBinsWorktrees({ agentView, aheadOf, announce, copyText, dockBranch, goPath, goStep, goWhole, h, icon, leaveStep, line, markdownNodes, nextSeq, partLine = () => '', partName, plural, send, onChange }) {
  const panel = h('aside', { id: 'bn-wt-panel', class: 'bn-asset-panel bn-wt-panel', 'aria-labelledby': 'bn-wt-heading' });
  panel.hidden = true;
  // At the end of the line, off the map, so that nothing on the map is ever over it or under it.
  const bar = h('div', { class: 'bn-wt-bar', role: 'status', hidden: true });
  bar.hidden = true;
  line.hidden = true;
  // Asked again when the agents did something, never more often than this; the sentences less often,
  // since an agent at work changes the same step many times.
  const REFRESH_MS = 15_000, WORDS_MS = 60_000;
  // Work that ended longer ago than this is not news: it leaves the line and the map. A question that
  // waits for you stays longer.
  const HOUR = 60 * 60_000, ENDED_MS = 12 * HOUR, ASKED_MS = 24 * HOUR;
  const BAD = 'M12 4 3 19.5h18zM12 10v4.5M12 17.2v.1', CLASH = 'M4 5h4l3 5M4 19h4l3-5M20 12h-3M13.5 9.5l5 5M18.5 9.5l-5 5';
  const NAMES = { claude: 'Claude', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', cursor: 'Cursor' };
  const STANDS = { waiting: 'waiting for you', working: 'still working', failed: 'tests failed', done: 'done' };
  // list: what core said (undefined until it did); sel: the feature the map shows; meet: the box whose
  // features the card compares; by: what the map read of each feature; more: the card compares every step.
  // tab: which of a feature's two readings is open. thread: its conversation; heard: the messages already shown (a new one comes in softly); long: the
  // long ones opened whole; pinned: it stays at its newest. others: the features that did not fit are listed.
  const st = { list: undefined, tag: undefined, req: 0, at: 0, timer: undefined, sel: undefined, meet: undefined, by: new Map(), placed: new Map(), more: false, tab: 'how', thread: undefined, heard: undefined, long: new Set(), pinned: true, others: false,
    // Where two of them meet, by pair: what core said, the request, and its tag.
    // metAsked: when it was asked, until it is answered whole; metAgain: something changed meanwhile.
    // told: the meeting the gecko speaks of, by its key; why: it says the reason too; hushed: put away.
    told: undefined, why: false, hushed: new Set(), spokeOf: undefined,
    met: new Map(), metReq: 0, metTag: undefined, metAsked: 0, metAgain: false,
    // folded: what is put away on a card, of what is open at first. path: where the map is; step: the step opened
    // from the card last, until the map has left it.
    // unfolded: what is opened whole, of what is short at first: a feature's reasons and its agent's decisions.
    folded: new Set(), unfolded: new Set(), path: [], step: undefined,
    // order: the landing order is open. decided: what agents decided by themselves, as it was drawn last.
    order: false, decided: '',
    // part: the part whose story the card tells, of the feature shown. back: the feature a plan or a meeting
    // was opened from. quiet: the features whose words the person put away.
    part: undefined, back: undefined, quiet: new Set() };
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
    const rows = read(item.name) || [], unread = !!st.by.get(item.name)?.facts?.missing;
    const found = (item.places || []).flatMap(({ file, at }) => {
      const own = rows.filter(row => row.file === file && row.part);
      // Read, and none of its changed code is in a step: a file of several parts says nothing of which.
      return own.length ? own : unread || new Set(at.map(place => place.part)).size === 1 ? at : [];
    });
    // Code that was moved since: its file has another name here, its step is on the map.
    found.push(...rows.filter(row => row.part && row.from));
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

  // --- where two of them meet ------------------------------------------------------------------
  const pairOf = (one, other) => [one.name, other.name].sort().join('\n');
  // Open features: those at work, and one with work of today whose agent is not known.
  const openOnes = () => { const list = current(); return [...list, ...all().filter(item => !list.includes(item) && !item.who && !item.main && Date.now() - item.lastAt < ENDED_MS)]; };
  const WORST = { bad: 0, unknown: 1, fine: 2 };
  // Where each side of it is on the map: the step one changed, and the step of the other that uses it.
  const endsOf = meet => (meet.ends ? Object.entries(meet.ends).map(([name, at]) => ({ name, at })) : meet.at ? meet.names.map(name => ({ name, at: meet.at })) : []);
  const endIn = (at, item) => (item?.kind === 'group' ? (item.members || []).some(member => endIn(at, member)) : isBox(item) && at.part === item.part && (item.kind === 'job' || (at.stage === item.stage && (item.kind === 'stage' || sameStep(at, item)))));
  // Whether it is in this box. A part both change, or a file, is no meeting on one stage unless both change that.
  const isAt = (meet, item) => endsOf(meet).some(end => endIn(end.at, item)) && (item.kind === 'job' || meet.how === 'use' || meet.how === 'step' || meet.names.every(name => changes(find(name), item)));
  const allMeets = () => [...st.met.values()].filter(pair => pair.names.every(find)).flatMap(pair => pair.meets.map(meet => ({ ...meet, names: pair.names }))).sort((a, b) => WORST[a.state] - WORST[b.state]);
  // The meetings in a box, the worst first.
  function meetsIn(item) {
    if (item?.kind === 'group') return [...new Set((item.members || []).flatMap(meetsIn))].sort((a, b) => WORST[a.state] - WORST[b.state]);
    return st.met.size && isBox(item) ? allMeets().filter(meet => isAt(meet, item)) : [];
  }
  // One to tell of for each two places and what is said of them: a feature uses many steps of another.
  const keyOf = meet => [meet.names.join('+'), meet.state, ...endsOf(meet).map(end => end.at.part + '/' + end.at.stage).sort(), meet.tale?.first || ''].join('\n');
  // Equally bad: one between two parts, then one the map can show at all, before the rest.
  const shows = meet => (2 - endsOf(meet).length) * 2 + (2 - new Set(endsOf(meet).map(end => end.at.part)).size) + (meet.how === 'use' ? 0 : 1);
  // One the map cannot show, and not known to go wrong, is told of only where the two have no other, and
  // once: the rest is on the feature's card.
  const placed = meet => endsOf(meet).length > 0;
  const worthTelling = (meet, at, list) => { if (meet.state === 'bad' || placed(meet)) return true; const theirs = list.filter(one => pairKey(one) === pairKey(meet)); return !theirs.some(placed) && theirs[0] === meet; };
  const pairKey = meet => [...meet.names].sort().join('\n');
  const spots = () => allMeets().filter(meet => meet.tale && (!st.sel || meet.names.includes(st.sel))).filter(worthTelling).filter((meet, at, list) => list.findIndex(one => keyOf(one) === keyOf(meet)) === at)
    .sort((a, b) => WORST[a.state] - WORST[b.state] || shows(a) - shows(b));
  // The meeting the gecko speaks of: the one asked for, else the worst that was not put away.
  function telling() {
    // While a feature is shown the gecko speaks of that.
    if (st.sel) return undefined;
    const list = spots(), told = list.find(meet => keyOf(meet) === st.told);
    return told || (clashPairs().some(pair => pair.told === st.told) ? undefined : list.find(meet => urgent(meet) && !st.hushed.has(keyOf(meet))));
  }
  // Said before anything is pressed: a wrong result, and then two jobs git cannot join.
  const urgent = meet => meet.state === 'bad';
  // Every two open jobs git cannot join, a plan to decide on first. Known from git's answer alone, before the two
  // were compared. One whose result is wrong too is told of with that. Put away, it is told of again once there
  // is a plan.
  function clashPairs() {
    const bad = new Set(allMeets().filter(meet => urgent(meet) && meet.tale).map(pairKey)), found = new Map();
    for (const item of openOnes()) for (const { other, clash } of clashesOf(item)) {
      const key = pairKey({ names: [item.name, other.name] }), names = key.split('\n').sort((a, b) => !!find(a).main - !!find(b).main);
      if (!bad.has(key) && !found.has(key)) found.set(key, { key, names, clash, told: 'clash\n' + key, hush: 'clash\n' + key + (planOf(key) ? '\nplan' : '') });
    }
    return [...found.values()].sort((a, b) => !!planOf(b.key) - !!planOf(a.key));
  }
  // The two the gecko says it of, while no job is shown and no meeting is told of.
  function clashing() {
    if (st.sel || telling()) return undefined;
    const list = clashPairs();
    return list.find(pair => pair.told === st.told) || list.find(pair => !st.hushed.has(pair.hush));
  }
  // What waits to be told of at first look: its key, and what is read out.
  const waiting = () => [...spots().filter(meet => urgent(meet) && !st.hushed.has(keyOf(meet))).map(meet => ({ key: keyOf(meet), said: 'Another place where two jobs meet. ' + meet.tale.first, meet: true })),
    ...clashPairs().filter(pair => !st.hushed.has(pair.hush)).map(pair => ({ key: pair.told, said: clashSays(pair) }))];

  // What is between a feature and the other open ones, the worst first: a result that comes out wrong, code
  // git cannot join, or a meeting of which neither is known.
  const TROUBLE = { bad: 'Wrong result with ', clash: 'Clash with ', open: 'Meets ' };
  function troubles(item) {
    // Git's answer of two open ones that were not compared yet counts too; an older checkout is no trouble to anyone.
    const names = [item, ...openOnes()].map(one => one.name), known = [...st.met.values()], merges = (st.list?.merges || []).filter(pair => pair.clean === false && pair.worktrees.every(name => names.includes(name)) && !known.some(one => one.clean !== undefined && pair.worktrees.every(name => one.names.includes(name)))).map(pair => ({ names: pair.worktrees, clean: false, meets: known.find(one => pair.worktrees.every(name => one.names.includes(name)))?.meets || [] }));
    const pairs = [...known.filter(pair => !merges.some(one => one.names.every(name => pair.names.includes(name)))), ...merges].filter(pair => pair.names.includes(item.name) && pair.names.every(find));
    const is = { bad: pair => pair.meets.some(meet => meet.state === 'bad'), clash: pair => pair.clean === false, open: pair => pair.clean !== false && !is.bad(pair) && pair.meets.some(meet => meet.state === 'unknown') };
    return Object.keys(TROUBLE).flatMap(kind => pairs.filter(is[kind]).map(pair => { const other = find(pair.names.find(name => name !== item.name)); return { kind, other, words: TROUBLE[kind] + labelOf(other) }; }));
  }
  const troubleMark = (kind, size = 13) => h('span', { class: 'bn-wt-mark ' + kind, 'aria-hidden': 'true' }, icon({ bad: BAD, clash: CLASH, open: 'M9 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12M15 6a6 6 0 1 1 0 12 6 6 0 0 1 0-12' }[kind], size));

  // Its changes there do what they did before: next to someone who does change something, it is not named.
  function onlyTidies(one, item, others) {
    const rows = item.kind === 'group' ? [] : rowsIn(one.name, item);
    return rows.length > 0 && others.some(other => { const tidy = st.met.get(pairOf(one, other))?.tidy?.[one.name]; return tidy && rows.every(row => tidy.some(step => sameStep(row, step))); });
  }
  function whoIn(item) {
    const list = shown().filter(one => changes(one, item));
    const real = list.length > 1 ? list.filter(one => !onlyTidies(one, item, list.filter(other => other !== one))) : list;
    // Whose side of a meeting is in this box: the other one's name is on its own part.
    const met = new Set(meetsIn(item).flatMap(meet => endsOf(meet).filter(end => endIn(end.at, item)).map(end => end.name))), named = real.length ? real : list;
    return [...named, ...[...met].map(find).filter(one => !named.includes(one))];
  }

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
  // The story of a part (stages/worktree-story.ts): what was true, what is true now, how it runs.
  const storyOf = (item, part) => st.by.get(item?.name)?.story?.parts?.find(one => one.part === part);
  const reading = item => { const mine = st.by.get(item?.name); return !mine?.facts || mine.writes === 'asked' || mine.story?.writes === 'asked'; };
  // What a box says of its own change: one line, true on its own.
  const lineOf = (item, part) => storyOf(item, part)?.line || (reading(item) ? 'Reading what changes here…' : 'Something changes here. Yamori cannot say what yet.');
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
    if (st.list && decidedAll() !== st.decided) draw();
    if (st.timer) return;
    const wait = st.at + REFRESH_MS - Date.now();
    if (wait <= 0) { ask(); return; }
    st.timer = setTimeout(ask, wait);
    st.timer.unref?.();
  }
  // The features the card is about: their sentences are worth asking for.
  const opened = () => [...new Set([...asked(), ...(st.why ? telling()?.names || [] : [])])];
  const asked = () => (st.sel ? [st.sel, ...allMeets().filter(meet => meet.names.includes(st.sel)).flatMap(meet => meet.names.filter(name => name !== st.sel))].filter((name, at, list) => list.indexOf(name) === at) : st.meet ? [...new Set([...whoIn(st.meet).map(item => item.name), ...meetsIn(st.meet).flatMap(meet => meet.names)])] : []);
  function take(message) {
    if (message.req !== st.req) return;
    if (st.sel) askThread();
    if (st.sel && st.tab === 'chat') replier.ask(st.sel);
    // Nothing moved between parts, but a step open here may have been changed again.
    if (message.same) { askMeets(); for (const name of opened()) askChanges(name); return; }
    st.list = message;
    st.tag = message.tag;
    st.placed.clear();
    askMeets();
    for (const item of shown()) askChanges(item.name);
    settle();
  }
  // Where they meet: from the code alone, so the marks come first and the sentences after.
  const ANSWER_MS = 120_000;
  function askMeets() {
    const names = openOnes().map(item => item.name);
    if (names.length < 2) { st.met.clear(); st.metTag = undefined; return; }
    // One question at a time: the first look at big features takes a while, and agents keep saving.
    if (st.metAsked && Date.now() - st.metAsked < ANSWER_MS) { st.metAgain = true; return; }
    st.metAsked = Date.now();
    st.metAgain = false;
    st.metReq = nextSeq();
    send('map/worktreeMeets', { req: st.metReq, names, ...(st.metTag ? { tag: st.metTag } : {}) });
  }
  function takeMeets(message) {
    if (message.req !== st.metReq) return;
    if (message.status !== 'reading') { st.metAsked = 0; if (st.metAgain) setTimeout(askMeets, 0); }
    if (message.same || message.status === 'missing') return;
    const pairs = (message.pairs || []).map(pair => [[...pair.names].sort().join('\n'), pair]);
    // Read pair by pair: what was known of the others stands until the last one is in.
    st.met = new Map(message.status === 'reading' ? [...st.met, ...pairs] : pairs);
    if (message.status !== 'reading') st.metTag = message.tag;
    for (const name of opened()) if (!st.by.get(name)?.facts) askChanges(name); else askWords(name);
    settle();
  }
  // A save, a commit or a merge changed what the meetings are read from: asked again now, and the list
  // with it, which says what has landed.
  function meetsChanged() {
    if (Date.now() - st.at > 2000) ask(); else { askMeets(); refresh(); }
  }
  // What is shown may be gone: the feature was merged, or the two no longer meet there.
  function settle() {
    if (st.sel && !find(st.sel)) st.sel = undefined;
    if (!st.sel || !partsOf(find(st.sel)).includes(st.part)) st.part = undefined;
    if (st.meet && !meets(st.meet)) st.meet = undefined;
    if (st.plan && !planOf(st.plan)) st.plan = undefined;
    // The two no longer meet as it was told: the feature it was opened from.
    if (seeing() && !spots().some(meet => keyOf(meet) === st.told)) { st.sel = find(st.back)?.name; st.back = st.told = undefined; }
    draw();
    onChange();
    readySteps();
  }
  // The steps on the card, there before one is pressed.
  const readySteps = () => aheadOf?.((st.by.get(st.sel)?.facts?.changes || []).filter(row => row.step));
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
    // The story is written from the steps' words: after them.
    story: { type: 'map/worktreeStory', wanted: (mine, name) => name === st.sel && mine.writes !== 'asked' && mine.story?.writes === 'asked' },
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
    mine.story = message.story;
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
    else if (kind === 'story') mine.story = message.story || (mine.story && { ...mine.story, writes: 'failed' });
    // Many steps are worded a few at a time: more are on their way. None came: what is known stands.
    else { if (message.status !== 'writing') mine.writes = 'done'; mine.words = message.words || mine.words; if (message.status !== 'writing') { if (message.status === 'written' && mine.story?.writes === 'done') mine.story = { ...mine.story, writes: 'asked' }; askWords(message.name); } }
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
    replier.heard(st.sel, st.thread.messages);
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
  const agentIcon = agent => (agent && agentView.icon ? agentView.icon(agent) : undefined);
  const landing = createBinsLanding({ agentIcon, h, join, plural });
  const row = h('div', { class: 'bn-wt-row' });
  const othersButton = h('button', { type: 'button', class: 'bn-wt-others', data: { bins: 'worktreeOthers' }, 'aria-expanded': 'false' });
  othersButton.hidden = true;
  const others = h('div', { class: 'bn-wt-list' });
  others.hidden = true;
  const orderButton = h('button', { type: 'button', class: 'bn-wt-land', data: { bins: 'worktreeOrder' }, 'aria-expanded': 'false', 'aria-haspopup': 'dialog' });
  orderButton.hidden = true;
  const order = h('div', { class: 'bn-wt-order', role: 'dialog', 'aria-labelledby': 'bn-wt-order-title' });
  order.hidden = true;
  line.append(row, othersButton, bar, orderButton, others, order);
  const rowOf = name => (name ? [...row.children].find(node => node.dataset.name === name) : undefined);
  // Why each is there, said once before them: at work now, or stopped earlier.
  const whenOf = item => (item.who.state === 'waiting' || item.who.state === 'working' ? 'now' : 'earlier');
  const whenWords = (when, list) => (when === 'now' ? 'Now' : list.every(item => whenOf(item) === 'now' || dayOf(item.lastAt) === 'Today') ? 'Earlier today' : 'Earlier');
  const grouped = list => ['now', 'earlier'].flatMap(when => {
    const own = list.filter(item => whenOf(item) === when);
    return own.length ? [h('span', { class: 'bn-wt-when', data: { when } }, whenWords(when, current())), ...own.map(feature)] : [];
  });
  // How an agent stands, in words, with a dot in the colour of it.
  const stand = state => h('span', { class: 'bn-wt-stand ' + state }, STANDS[state] || state);
  const feature = item => {
    // One mark for each kind of trouble it has with another, so that it is seen before anything is opened.
    const list = troubles(item), kinds = [...new Set(list.map(one => one.kind))], said = list.map(one => one.words);
    // The gecko says whose it is; a pointer or a screen reader gets the name.
    return h('button', { type: 'button', class: 'bn-wt-feature' + (item.main ? ' base' : '') + (item.name === st.sel ? ' on' : ''), data: { bins: 'worktreeOpen', name: item.name, when: whenOf(item) }, 'aria-pressed': String(item.name === st.sel),
      title: [...standing(item), ...said].join(' · '), 'aria-label': [labelOf(item), ...(item.main ? ['the project’s own folder'] : []), ...standing(item), ...said].join(', ') },
      agentIcon(agentOf(item)), h('b', {}, labelOf(item)), item.main ? h('span', { class: 'bn-wt-base' }, 'base') : undefined, item.who ? stand(item.who.state) : undefined, kinds.map(kind => troubleMark(kind)));
  };
  let drawn = '';
  function drawLine() {
    // With only an older one open, from the search, the line is there for the way back.
    line.hidden = !on() && !st.sel;
    const list = on() ? current() : [];
    // Drawn again only when a word changes, so a row keeps the keyboard's focus while agents work.
    const now = JSON.stringify([st.sel, list.map(item => [whenOf(item), labelOf(item), ...standing(item), ...troubles(item).map(one => one.words)]), whenWords('earlier', list)]);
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
  // --- which could land first -------------------------------------------------------------------------
  // What an agent wrote it assumed by itself, and nobody answered: in its words, without the name of a file.
  const FILE = /[\w./-]*\w\.(?:[cm]?[jt]sx?|json|css|s[ac]ss|html|md|py|go|rs|rb|java|kt|swift|sql|ya?ml|toml|sh|vue|svelte)\b/g;
  // lead: what it settled, short enough to take in at a glance; whole and asked: all of it, and what the request
  // said on it, when that says more.
  const decidedBy = item => (agentView.problems?.() || []).filter(one => one.kind === 'assumed' && !one.sent && one.text && item.sessions?.some(session => session.id === one.sessionId)).map(({ text, facts = {} }) => {
    const quiet = words => String(words || '').replace(FILE, 'a file').trim(), whole = quiet(facts.behaviour || (facts.setting ? '' : facts.quote) || text), lead = leadOf(whole), asked = quiet(facts.asked);
    return { lead, ...(lead !== whole ? { whole } : {}), ...(asked ? { asked: /^you /i.test(asked) ? asked : 'You asked: “' + asked + '”' } : {}) };
  });
  // The first sentence; a long one ends where its next clause starts, else after a word. What is left out is
  // marked, and there to open.
  const GLANCE = 90;
  function leadOf(text) {
    const first = /^.*?[.!?](?=["”’)]*\s+\S)/s.exec(text)?.[0] || text;
    if (first.length <= GLANCE) return first;
    const clause = [...first.slice(0, GLANCE + 20).matchAll(/(?:[;:]| [—–])\s|,\s(?=(?:and|but|so|while|which|where)\s)/g)].map(one => one.index).filter(at => at >= 30 && !/,\s/.test(first.slice(0, at)));
    return first.slice(0, clause[0] ?? first.lastIndexOf(' ', GLANCE)).replace(/[\s,;:—–-]+$/, '') + '…';
  }
  const decidedAll = () => JSON.stringify(openOnes().map(decidedBy));
  const changedAny = item => (item.changed ?? item.files?.length ?? 0) > 0;
  // All that is known of a feature, for its risk and its place in the order.
  function caseOf(item, more) {
    const unread = openOnes().filter(one => one !== item && !one.main && !st.met.has(pairOf(one, item)));
    return { name: item.name, label: labelOf(item), agent: agentOf(item), state: item.who?.state, tests: item.tests, files: item.files, loaded: !!st.by.get(item.name)?.facts, assumed: decidedBy(item).length,
      // Compared with every other open one: core answered of all of them, and nothing changed since.
      checking: unread.length > 0 && (!!st.metAsked || !st.metTag), troubles: troubles(item).map(({ kind, other }) => ({ kind, other: other.name, label: labelOf(other), means: meansOf(kind, item, other) })), ...baseOf(item), parts: partsOf(item).length, ...more };
  }
  // What is known of the two already: why git cannot merge them, or the result that comes out wrong.
  const noMerge = (words, how) => words[0].toUpperCase() + words.slice(1) + ', so git can’t merge ' + (how === 'lines' ? 'them' : 'that') + ' by itself.';
  function meansOf(kind, item, other) {
    if (kind === 'clash') {
      const { how, at = [] } = st.met.get(pairOf(item, other))?.clash || (st.list?.merges || []).find(one => one.clean === false && [item, other].every(two => one.worktrees.includes(two.name))) || {};
      return noMerge(didWhat([item.name, other.name], { how, gone: at.find(one => one.how === 'gone')?.gone }, ''), how);
    }
    return allMeets().find(meet => kindOf(meet) === kind && [item, other].every(two => meet.names.includes(two.name)))?.tale?.first;
  }
  function baseOf({ lands, ...item }) {
    if (lands?.clean !== false) return {};
    const base = lands.base || 'the project', how = lands.how || 'other';
    return { base, baseMeans: noMerge(sides(base, labelOf(item), how), how) };
  }
  const landable = () => openOnes().filter(item => !item.main && changedAny(item)).map(item => caseOf(item));
  let ordered = '';
  function drawOrder() {
    const list = on() ? landable() : [], counts = landing.counts(list);
    st.decided = decidedAll();
    // Not on the line: a feature's card opens it, under what to look at before it is joined.
    orderButton.hidden = !list.length || !st.order;
    if (!list.length) st.order = false;
    const rows = st.order ? landing.orderOf(list).map(({ one, group, why, at }) => [one.name, one.label, one.agent, group, why, at, sender.state(aboutCase(one).key, 'order')]) : [];
    const now = JSON.stringify([counts, st.order, rows, orderButton.hidden]);
    if (now === ordered) return;
    ordered = now;
    const held = heldIn(order), back = sender.hold(order);
    orderButton.replaceChildren(h('span', {}, 'Land order'), landing.dots(list));
    orderButton.setAttribute('aria-expanded', String(st.order));
    orderButton.setAttribute('aria-label', ['Land order', ...counts.map(one => one.words)].join(', '));
    orderButton.title = counts.map(one => one.words).join(' · ');
    order.hidden = !st.order;
    sender.start();
    order.replaceChildren(...(st.order ? landing.orderPart(list, one => sender.part(aboutCase(one), 'order')) : []));
    const left = sender.left('order');
    if (left && st.order) order.insertBefore(left, order.children[1] || null);
    if (held && st.order && !back?.()) ([...order.querySelectorAll('button')].find(node => sameButton(node, held)) || order.querySelector('#bn-wt-order-title'))?.focus?.({ preventScroll: true });
  }
  function setOrder(open) {
    if (st.order === open) return;
    const held = !open && heldIn(order);
    st.order = open;
    if (!open) sender.drop('order'); else setOthers(false);
    drawOrder();
    if (open) order.querySelector('#bn-wt-order-title')?.focus?.({ preventScroll: true }); else if (held) (orderButton.hidden ? [...panel.querySelectorAll('button')].find(node => node.dataset.bins === 'worktreeOrder') : orderButton)?.focus?.({ preventScroll: true });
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
    if (open) setOrder(false);
    drawOthers();
    if (held) othersButton.focus?.({ preventScroll: true });
  }
  line.addEventListener('keydown', event => { if (event.key === 'Escape' && (st.others || st.order)) { event.preventDefault?.(); event.stopPropagation?.(); setOthers(false); setOrder(false); } });
  // A press anywhere else puts the list away.
  line.ownerDocument?.addEventListener?.('pointerdown', event => { if (line.contains(event.target)) return; if (st.others) setOthers(false); if (st.order) setOrder(false); }, true);
  function drawBar() {
    bar.hidden = !st.sel;
    bar.replaceChildren(...(st.sel ? [h('span', {}, 'Showing ' + labelOf(find(st.sel))), h('button', { type: 'button', class: 'bn-wt-back', data: { bins: 'worktreeClose' }, title: 'Esc' }, 'The project')] : []));
  }

  // --- the map ---------------------------------------------------------------------------------
  // A part of the system says what it does and nothing else: who changes it is seen when a feature is pressed.
  const isPart = item => item?.kind === 'job' || (item?.kind === 'group' && item.level === 'system');
  // Further in, the features changing a box, by name: a quiet mark of who is working there.
  function names(item) {
    const list = isPart(item) ? [] : whoIn(item);
    if (!list.length) return undefined;
    const about = { class: 'bn-wt-names', title: isChanging(list.map(labelOf)) }, said = join(list.map(labelOf));
    if (list.length > 1 && item.kind === 'group') return h('span', about, said);
    return h('button', { type: 'button', ...about,
      data: meets(item) ? { bins: 'worktreeMeet', kind: item.kind, part: item.part, stage: item.stage, file: item.file, symbol: item.symbol } : { bins: 'worktreeOpen', name: list[0].name } }, said);
  }
  const badMark = () => h('span', { class: 'bn-wt-bad-mark' }, icon(BAD, 13));
  // For who cannot see the map. Two on one part and nothing known of how they meet yet: only who is changing it.
  function words(item) {
    const one = st.sel && find(st.sel), list = one && isPart(item) ? [one].filter(own => changes(own, item)) : whoIn(item);
    return [list.length ? isChanging(list.map(labelOf)) : '', ...linesIn(item).map(line => line.text), clashIn(item) ? 'part of the clash' : ''].filter(Boolean).join('. ');
  }
  // The meeting a box speaks of: the gecko's, else the worst there.
  function shownIn(item) {
    const list = meetsIn(item).filter(meet => meet.tale), now = telling();
    return (now && list.find(meet => keyOf(meet) === keyOf(now))) || list[0];
  }
  // The one meeting the gecko speaks of lights its parts, and no other: a picture of one thing at a time.
  function litIn(item) {
    const now = telling();
    return now && meetsIn(item).find(meet => keyOf(meet) === keyOf(now));
  }
  // What a lit box says of the meeting: what it does now, and what it did. Both sides in one box: a line each.
  function linesIn(item) {
    const meet = litIn(item);
    if (!meet || item.kind === 'group') return [];
    const here = endsOf(meet).filter(end => endIn(end.at, item)).sort((a, b) => (b.name === meet.by) - (a.name === meet.by)).map(end => sideOf(meet, end.name)).filter(Boolean);
    return here.length > 1 ? here.map((side, at) => ({ text: (meet.by ? '' : at ? 'The other: ' : 'One: ') + (meet.by ? side.now : side.now[0].toLowerCase() + side.now.slice(1)), kind: side.wrong ? 'now wrong' : 'now' })).filter((one, at, list) => list.findIndex(two => two.text === one.text) === at)
      : here.flatMap(side => [{ text: side.now, kind: side.wrong ? 'now wrong' : 'now' }, side.was ? { text: side.was, kind: 'was' } : undefined]).filter(Boolean);
  }
  const plainly = text => String(text).trim().replace(/\.$/, '');
  // One side of it, in core's words: what it does in this meeting, never what else it changes.
  // The same words as Why: with those of exactly this change, where there are some.
  function sideOf(meet, name) {
    const side = meet.tale?.sides?.[name], known = side && meet.how === 'use' && meet.tale.lines?.some(line => line.of === name) && changeIn(meet, name);
    return known ? { now: 'With this change: ' + quietly(known.now), was: known.was ? 'Before: ' + quietly(known.was) : side.now } : side;
  }
  // --- where git cannot combine the two --------------------------------------------------------------
  // Not the meeting: that is whether the work fits, this is whether git can join the code. Of the two the
  // gecko speaks of, on every part that holds a file git gave up on; its own colour and shape, and in words.
  const pairOfMeet = meet => meet && st.met.get(pairOf(...meet.names.map(name => ({ name }))));
  const clashOf = meet => { const pair = pairOfMeet(meet); return pair?.clean === false ? pair.clash || { how: 'other', at: [] } : undefined; };
  const clashAt = (clash, item) => (item?.kind === 'group' ? (item.members || []).flatMap(member => clashAt(clash, member)) : item?.part && (item.kind === 'job' || item.kind === 'stage') ? clash.at.filter(at => inside(at, item)) : []);
  // What the two did, by why git could not join it. `where`: said after it.
  function didWhat(names, { how, gone }, where) {
    const [one, other] = names.map(name => labelOf(find(name)));
    if (how === 'gone') return gone ? labelOf(find(names.find(name => name !== gone))) + ' changed what ' + labelOf(find(gone)) + ' removed' + where : (where === ' here' ? 'One of ' : 'one of ') + one + ' and ' + other + ' changed what the other removed' + where;
    return sides(one, other, how) + where;
  }
  const sides = (one, other, how) => (how === 'gone' ? 'One of ' + one + ' and ' + other + ' changed what the other removed' : one + ' and ' + other + (how === 'lines' ? ' changed the same lines' : ' both changed the same thing'));
  // On the parts both jobs change, else wherever git gave up: of the job that is shown and the others, or of the
  // two the gecko speaks of when none is shown.
  function clashIn(item) {
    const one = st.sel && find(st.sel), told = !one && telling(), pair = !one && !told && clashing();
    if (told) { const clash = clashOf(told); return !!clash && clashAt(clash, item).length > 0; }
    return (one ? clashesOf(one).map(({ other, clash }) => ({ names: [one.name, other.name], clash })) : pair ? [pair] : []).some(({ names, clash }) => {
      const both = clash.at.filter(at => names.every(name => changes(find(name), { kind: 'job', part: at.part })));
      return clashAt({ at: both.length ? both : clash.at }, item).length > 0;
    });
  }
  // Every open feature git cannot join with this one, and what is known of why.
  const clashesOf = item => troubles(item).filter(one => one.kind === 'clash').map(({ other }) => {
    const known = st.met.get(pairOf(item, other))?.clash, { how = 'other', at = [] } = (st.list?.merges || []).find(pair => pair.clean === false && [item, other].every(own => pair.worktrees.includes(own.name))) || {};
    return { other, clash: known || { how, at: at.map(place => ({ ...place, how })) } };
  });
  // What git cannot do, once: a job, and every other one it cannot be joined with.
  function cannotJoin(item, own) {
    const [first] = own, name = labelOf(item), lines = own.every(one => one.clash.how === 'lines'), gone = first.clash.how === 'gone' && first.clash.at.find(at => at.how === 'gone' && at.gone)?.gone;
    if (own.length > 1) return name + (lines ? ' changed the same lines as ' : ' changed the same things as ') + join([...own.slice(0, 2).map(one => labelOf(one.other)), ...(own.length > 2 ? [own.length - 2 + ' others'] : [])]) + '. Git cannot join them.';
    return gone ? didWhat([item.name, first.other.name], { how: 'gone', gone }, '') + '. Git cannot join that.' : sides(name, labelOf(first.other), first.clash.how) + '. Git cannot join ' + (lines ? 'them' : 'that') + '.';
  }
  const clashSays = ({ names: [one, other], clash }) => cannotJoin(find(one), [{ other: find(other), clash }]);
  // Under it: a clash says nothing of the result, so what is known of that; and what the manager is doing about it.
  function clashMeans({ key, clash }) {
    const pair = st.met.get(key), next = clash.next?.state;
    return (pair?.clean === undefined ? 'Yamori is still comparing the two.' : pair.meets.some(meet => meet.state !== 'fine') ? 'Yamori cannot tell whether a result is wrong.' : 'This alone does not mean a result is wrong.') + (next && next !== 'you' ? nextSays(clash) : '');
  }
  const clashMark = size => h('span', { class: 'bn-wt-clash-mark', 'aria-hidden': 'true' }, icon(CLASH, size));
  // A mark and no words: the gecko says it, once.
  const clash = item => (clashIn(item) ? h('span', { class: 'bn-wt-clash', title: 'Part of the clash' }, clashMark(15)) : undefined);
  // The one line of a part's own change, on its box: of a feature that changes several. With one part the gecko says it.
  function after(item) {
    const one = st.sel && isPart(item) && find(st.sel);
    if (!one || partsOf(one).length < 2 || !changes(one, item)) return undefined;
    if (item.kind === 'job') return lineOf(one, item.part);
    // A few parts in one box: which of them, and its change.
    const { part } = item.members.find(member => changes(one, member));
    return partName(part) + ': ' + lineOf(one, part);
  }
  const mini = item => (after(item) ? h('span', { class: 'bn-yamori-gecko bn-wt-mini', 'aria-hidden': 'true' }) : undefined);
  // The part the speaking gecko sits on: the only one the feature shown changes.
  function perch() {
    const parts = st.sel && find(st.sel) ? partsOf(find(st.sel)) : [];
    return parts.length === 1 && !talk.hidden ? 'job:' + parts[0] : undefined;
  }
  function tells(item) {
    const lines = linesIn(item);
    return lines.length ? h('div', { class: 'bn-wt-tells' }, lines.map(one => h('p', { class: one.kind }, one.kind === 'now wrong' ? [badMark(), ' '] : undefined, one.text))) : undefined;
  }
  // The line between the two parts: which boxes it joins, and what goes along it.
  function link() {
    const meet = telling(), over = meet?.tale?.link, at = name => endsOf(meet).find(end => end.name === name)?.at;
    if (!over || !at(over.from) || !at(over.to)) return undefined;
    return { state: meet.state, value: over.value, words: over.words, from: item => endIn(at(over.from), item), to: item => endIn(at(over.to), item) };
  }
  // While one feature is shown, the boxes it changes light up and the others step back, still readable. Both
  // parts of a meeting light up: known to be bad in the colour of a problem, not known quieter; two that fit
  // wear no mark.
  const classOf = item => {
    const one = st.sel && find(st.sel), meet = litIn(item), lit = one && changes(one, item);
    return [lit ? 'bn-wt-on' + (item.kind === 'job' && st.part === item.part ? ' bn-wt-open' : '') : one ? 'bn-wt-rest' : '', clashIn(item) ? 'bn-wt-clashes' : '',
      meet && meet.state !== 'fine' ? 'bn-wt-lit' + (meet.state === 'bad' ? ' bad' : '') : ''].filter(Boolean).join(' ');
  };

  // --- the gecko -------------------------------------------------------------------------------
  // Beside Yamori's button: first the result, then why when it is asked, then git's own answer.
  const talk = h('div', { class: 'bn-wt-talk', role: 'group', 'aria-label': 'Yamori says', hidden: true });
  talk.hidden = true;
  // What a job changes in exactly this step, as its code was worded: said where core has no words for it.
  function changeIn(meet, name) {
    const [step] = meet.steps[name] || [], row = step && (read(name) || []).find(one => (one.from || one.file) === step.file && one.symbol === step.symbol), words = row && wordsOf(row);
    return words?.now && !words.same ? { now: words.now, ...(words.was && words.was !== words.now ? { was: words.was } : {}) } : undefined;
  }
  const quietly = text => { const said = plainly(text); return /^[A-Z][a-z ]/.test(said) ? said[0].toLowerCase() + said.slice(1) : said; };
  // Why, a sentence or two for each side of this meeting, and then what a person can take from it.
  function reasons(meet) {
    const { why, take, lines = [] } = meet.tale, known = lines.map(line => line.of && changeIn(meet, line.of));
    const told = known.some(Boolean) || meet.how === 'use' ? lines.map((line, at) => (known[at] ? line.lead + ' ' + quietly(known[at].now) + '.' + (known[at].was ? ' Before: ' + quietly(known[at].was) + '.' : '') : line.text)) : [];
    return [...(told.length ? told : [why]), take].filter(Boolean);
  }
  // Of the feature shown: what it is changing, in one sentence, and then, once, what git cannot join it with.
  function speech(item) {
    const parts = partsOf(item), name = labelOf(item), story = st.by.get(item.name)?.story, about = story?.about;
    const bad = allMeets().filter(meet => meet.state === 'bad' && meet.names.includes(item.name) && meet.tale?.first);
    const own = clashesOf(item);
    const what = parts.length > 1 ? name + ' is changing ' + parts.length + ' parts.'
      : about ? name + ' is changing ' + about + '.' + (parts.length ? '' : ' The map does not show where.')
      : reading(item) && !(parts.length && storyOf(item, parts[0])?.after) ? 'Reading what ' + name + ' is changing…'
      : parts.length ? name + ' is changing ' + partName(parts[0]) + '.' : name + ' is changing something the map does not show.';
    return { what, bad: bad[0]?.tale.first, meet: bad.find(placeOfMeet), clash: own.length ? cannotJoin(item, own) : '', about: aboutJob(item, own), plan: own.map(({ other }) => pairKey({ names: [item.name, other.name] })).find(planOf) };
  }
  let talked = '';
  function drawJobTalk(item) {
    const said = speech(item), about = !st.quiet.has(item.name) && said.about, picking = !!about && sender.isOpen('talk', about.key);
    const now = JSON.stringify(['job', item.name, said.what, said.bad, said.clash, said.plan, about && [about.key, about.note, sender.state(about.key, 'talk')]]);
    st.spokeOf = undefined;
    talk.hidden = st.quiet.has(item.name);
    if (strayed(picking)) return;
    if (now === talked) return;
    const same = talked.startsWith(JSON.stringify(['job', item.name]).slice(0, -1));
    talked = now;
    const held = heldIn(talk), back = sender.hold(talk), send = about && sender.part(about, 'talk');
    talk.classList.toggle('picking', picking);
    talk.classList.toggle('clashing', !!about);
    talk.replaceChildren(...[
      h('button', { type: 'button', class: 'bn-wt-hush', data: { bins: 'worktreeHush' }, 'aria-label': 'Put this away', title: 'Put this away' }, '×'),
      h('div', { class: 'bn-wt-said' }, h('p', { class: 'first' }, said.what), said.bad ? h('p', { class: 'wrong' }, badMark(), ' ', said.bad) : undefined),
      said.clash ? h('p', { class: 'git clash' }, clashMark(15), ' ', said.clash) : undefined,
      picking ? send : undefined,
      !picking && (send || said.plan || said.meet) ? h('div', { class: 'bn-wt-talk-end' }, send, said.plan ? planLink(said.plan.split('\n')) : undefined,
        said.meet ? h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeSee', name: keyOf(said.meet) } }, 'Why?') : undefined) : undefined,
    ].filter(Boolean));
    if (same && !talk.hidden) announce(said.what);
    if (held && !back?.()) ([...talk.querySelectorAll('button')].find(node => sameButton(node, held)) || talk.querySelector('button'))?.focus?.({ preventScroll: true });
  }
  // What a message is about can change while it is being written: the message stays, and that is said. Else a
  // choice that is not of what the gecko says now is put away.
  function strayed(picking) {
    if (picking) return false;
    if (!sender.isOpen('talk')) { sender.drop('talk'); return false; }
    const back = sender.hold(talk);
    sender.start();
    talked = '';
    talk.hidden = false;
    talk.classList.add('picking');
    talk.replaceChildren(h('button', { type: 'button', class: 'bn-wt-hush', data: { bins: 'worktreeHush' }, 'aria-label': 'Put this away', title: 'Put this away' }, '×'),
      h('div', { class: 'bn-wt-said' }, h('p', { class: 'first' }, 'This has changed since you opened it.')), sender.left('talk'));
    back?.();
    return true;
  }
  // At first look, two jobs git cannot join: who, what both did, what is known of the result, and the way to send it.
  function drawClashTalk(pair) {
    const text = clashSays(pair), means = clashMeans(pair), about = st.plan === pair.key ? aboutPlan(pair.key) : aboutJoin(pair.names, [pair]), picking = sender.isOpen('talk', about.key), next = pair.clash.next?.state;
    if (pair.told !== st.spokeOf) { st.spokeOf = pair.told; st.why = false; announce(text + ' ' + means); }
    else if (next !== st.nextOf) announce(nextSays(pair.clash).trim());
    st.nextOf = next;
    talk.hidden = false;
    if (strayed(picking)) return;
    const more = waiting().some(one => one.key !== pair.told), now = JSON.stringify([pair.told, text, means, more, about.key, about.note, sender.state(about.key, 'talk')]);
    if (now === talked) return;
    talked = now;
    const held = heldIn(talk), back = sender.hold(talk), send = sender.part(about, 'talk');
    talk.classList.toggle('picking', picking);
    talk.classList.add('clashing');
    talk.replaceChildren(...[
      h('button', { type: 'button', class: 'bn-wt-hush', data: { bins: 'worktreeHush' }, 'aria-label': 'Put this away', title: 'Put this away' }, '×'),
      h('div', { class: 'bn-wt-said' }, h('p', { class: 'first' }, clashMark(16), ' ', text)),
      h('p', { class: 'git' }, means),
      picking ? send : h('div', { class: 'bn-wt-talk-end keep' }, send, planOf(pair.key) ? planLink(pair.key.split('\n')) : undefined,
        more ? h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeNext' } }, 'Next') : undefined),
    ]);
    if (held && !back?.()) ([...talk.querySelectorAll('button')].find(node => sameButton(node, held)) || talk.querySelector('button'))?.focus?.({ preventScroll: true });
  }
  function drawTalk() {
    if (st.sel && find(st.sel)) { drawJobTalk(find(st.sel)); return; }
    const pair = clashing();
    if (pair) { drawClashTalk(pair); return; }
    const meet = telling(), key = meet && keyOf(meet);
    if (key !== st.spokeOf) { st.spokeOf = key; st.why = false; st.again = false; if (meet) announce([meet.tale.first, gitSays(meet)?.text].filter(Boolean).join(' ')); }
    // What became of the clash meanwhile: said once, of the one being told.
    else if (meet && clashOf(meet)?.next?.state !== st.nextOf) announce(nextSays(clashOf(meet) || {}).trim());
    st.nextOf = meet && clashOf(meet)?.next?.state;
    talk.hidden = !meet;
    const more = meet ? waiting().filter(one => one.key !== key) : [];
    const why = meet && st.why ? reasons(meet) : [], git = meet && gitSays(meet);
    const about = meet && aboutMeet(meet), picking = !!about && sender.isOpen('talk', about.key);
    if (strayed(picking)) return;
    const now = JSON.stringify([key, st.again, meet?.tale.first, st.why, why, git, more.length > 0, about && sender.state(about.key, 'talk')]);
    if (now === talked) return;
    talked = now;
    const held = heldIn(talk), back = sender.hold(talk);
    // While an agent is chosen, there is room for that and the first words.
    talk.classList.toggle('picking', picking);
    talk.classList.remove('clashing');
    talk.replaceChildren(...(meet ? [
      h('button', { type: 'button', class: 'bn-wt-hush', data: { bins: 'worktreeHush' }, 'aria-label': 'Put this away', title: 'Put this away' }, '×'),
      // The words scroll where there is little room; git's answer and what to press stay in view.
      h('div', { class: 'bn-wt-said', tabindex: st.why ? '0' : undefined }, st.again ? h('p', { class: 'again' }, 'Another place where two jobs meet') : undefined,
        h('p', { class: 'first' }, meet.tale.first), ...why.map(text => h('p', { class: 'why' }, text))),
      git ? h('p', { class: git.clash ? 'git clash' : 'git' }, git.clash ? [clashMark(15), ' '] : undefined, git.text) : undefined,
      h('div', { class: 'bn-wt-talk-end' },
        git?.plan ? planLink([...meet.names].sort()) : undefined,
        st.why ? undefined : h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeWhy' } }, 'Why?'),
        more.length ? h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeNext' } }, 'Next') : undefined),
      sender.part(about, 'talk'),
    ] : []).filter(Boolean));
    if (held && !back?.()) ([...talk.querySelectorAll('button')].find(node => sameButton(node, held)) || talk.querySelector('button'))?.focus?.({ preventScroll: true });
  }
  const speakOf = (meet, why) => speak(meet && keyOf(meet), why);
  function speak(key, why = false) {
    st.told = key;
    st.hushed.delete(key);
    st.spokeOf = st.told;
    st.why = why;
    st.again = false;
  }
  // Two change it and core did not say of them yet: that is where they meet, as far as is known.
  const meets = item => isBox(item) && (meetsIn(item).length > 0 || whoIn(item).some((one, at, list) => list.slice(at + 1).some(other => !st.met.has(pairOf(one, other)))));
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
    sender.drop('card');
    setOrder(false);
    if (other) { sender.drop('talk'); st.thread = undefined; st.heard = undefined; st.long.clear(); st.pinned = true; }
    st.back = next.sel ? undefined : st.sel || (next.meet || next.plan ? st.back : undefined);
    if (!next.meet && !next.plan) { st.told = undefined; st.back = undefined; }
    if (other && next.sel) st.quiet.delete(next.sel);
    st.sel = next.sel;
    st.part = next.sel ? next.part : undefined;
    st.meet = next.meet;
    st.plan = next.plan;
    st.more = false;
    st.tab = 'how';
    if (other && st.sel) {
      askThread();
      // An older one, found by the search: its changes were not read yet.
      if (!st.by.get(st.sel)?.facts) askChanges(st.sel);
    }
    draw();
    for (const name of opened()) if (st.by.get(name)?.facts) askWords(name); else if (name !== st.sel) askChanges(name);
    onChange();
    readySteps();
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
  // A part pressed while a feature is shown: its story there. False: the feature does not change it, or its story
  // is open already, and the press goes inside.
  function press(item) {
    if (item?.kind !== 'job') return false;
    const one = st.sel && find(st.sel);
    if (!one || !changes(one, item) || st.part === item.part) return false;
    openPart(one.name, item.part);
    return true;
  }
  function openPart(name, part) {
    show({ sel: name, part }, [partName(part), storyOf(find(name), part)?.after].filter(Boolean).join('. '));
    focusCard();
  }
  // Of a step or a stage two features change: what it does in each. True when the card
  // was not on that part yet, so a first click shows it and the next goes inside.
  function meet(item, focus = false) {
    if (!meets(item)) return false;
    const first = st.meet?.part !== item.part;
    const told = shownIn(item);
    if (told) speakOf(told, st.why && keyOf(told) === st.told);
    show({ meet: { kind: item.kind, part: item.part, stage: item.stage, file: item.file, symbol: item.symbol } }, told ? told.tale.first : meetWords(whoIn(item), item.part));
    if (focus) focusCard();
    return first;
  }
  // A meeting from a feature's card: both parts lit, the line between them, and the gecko's words for it. No card
  // says the same beside it. Put away, the feature is back.
  function see(meet) {
    const from = st.sel;
    show({}, meet.tale.first);
    speakOf(meet, true);
    st.back = from;
    draw();
    for (const name of opened()) if (st.by.get(name)?.facts) askWords(name); else askChanges(name);
    onChange();
    talk.querySelector('button')?.focus?.({ preventScroll: true });
  }
  const seeing = () => !st.sel && !st.meet && !st.plan && !!st.back && !!st.told;
  // The keyboard goes back to the row, or the part, it came from.
  function close() {
    if (!st.sel && !st.meet && !st.plan && !seeing()) return;
    // Back to the feature a plan or a meeting was opened from.
    if (!st.sel && st.back && find(st.back)) { show({ sel: st.back }, 'Showing ' + labelOf(find(st.back))); focusCard(); return; }
    const { sel, meet: at } = st, held = heldIn(panel) || heldIn(bar);
    show({}, 'The project');
    if (held) (!sel && !at ? talk.querySelector('[data-bins="worktreePlan"]') : sel ? (rowOf(sel)?.hidden ? othersButton : rowOf(sel)) : [...(line.parentNode?.querySelectorAll?.('[data-bin]') || [])].find(node => node.dataset.bin === 'job:' + at.part))?.focus?.({ preventScroll: true });
  }

  // --- the card -----------------------------------------------------------------------------------
  const meetWords = (list, part) => (list.length === 2 ? 'Both are' : join(list.map(labelOf)) + ' are') + ' changing ' + partName(part);
  const head = (title, sub) => h('div', { class: 'bn-asset-head' },
    h('div', { class: 'bn-asset-title' }, h('h3', { id: 'bn-wt-heading', tabindex: '-1' }, title), sub?.length ? h('p', { class: 'bn-wt-sub' }, sub) : undefined),
    h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'worktreeClose' }, 'aria-label': 'The project', title: 'The project' }, '×')));
  const more = count => (count > 0 ? h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeMore' } }, count + ' more') : undefined);
  function draw() {
    if (replier.later(draw)) return;
    // The bar first: the row has the room it leaves.
    drawBar();
    drawOrder();
    drawLine();
    drawTalk();
    panel.hidden = !st.sel && !st.meet && !st.plan;
    const before = body(), was = before && before.dataset.of === [st.sel, st.part, st.tab].join('\n') ? before.scrollTop : 0;
    const held = heldIn(panel), back = sender.hold(panel) || replier.hold(panel);
    panel.classList.toggle('chat', !!st.sel);
    sender.start();
    panel.replaceChildren(...(st.sel ? featureCard(find(st.sel)) : st.meet ? meetCard() : st.plan ? planCard(st.plan) : []).filter(Boolean));
    // A message being written stays, whatever became of what it is about.
    const left = sender.left('card'), room = st.sel ? body() : panel;
    if (left && room) room.insertBefore(left, room.children[st.sel ? 0 : 1] || null);
    dockBranch();
    const next = body();
    if (next) {
      // Drawn anew while you read: it stays where you were. The chat stays at its newest message unless
      // you scrolled up.
      next.dataset.of = [st.sel, st.part, st.tab].join('\n');
      next.scrollTop = st.tab === 'chat' && st.pinned ? next.scrollHeight : was;
      if (st.tab === 'chat') next.addEventListener('scroll', () => { st.pinned = next.scrollHeight - next.scrollTop - next.clientHeight < 48; });
    }
    mark();
    if (held && !back?.()) (held.id ? panel.querySelector('#' + held.id) : [...panel.querySelectorAll('button')].find(node => sameButton(node, held)) || panel.querySelector('#bn-wt-heading'))?.focus?.({ preventScroll: true });
  }
  // What scrolls in the open tab.
  const body = () => panel.querySelector?.('.bn-wt-scroll') || undefined;
  // What the keyboard is on in the card, to find it again when the card is drawn anew.
  const heldIn = box => { const node = box.ownerDocument?.activeElement; return node && node !== box && box.contains?.(node) ? node : undefined; };
  const sameButton = (one, other) => ['bins', 'name', 'key', 'where', 'part', 'id', 'tab', 'file', 'symbol'].every(key => one.dataset[key] === other.dataset[key]);
  // The card's room changed: a chat at its newest message stays there.
  function refit() {
    if (!line.hidden) fit();
    toNewest();
  }
  function toNewest() {
    const open = body();
    if (open && st.tab === 'chat' && st.pinned) open.scrollTop = open.scrollHeight;
  }
  // One feature: who is on it, and two readings of it, one at a time, each with the whole card under its
  // name: how it changes, and the chat.
  const TABS = { how: 'How it changes', chat: 'Chat' };
  const featureCard = item => (st.part ? partCard(item, st.part) : [head(labelOf(item), [agentIcon(agentOf(item)), standing(item).join(' · ')].filter(Boolean)),
    h('div', { class: 'bn-wt-tabs', role: 'tablist', 'aria-label': labelOf(item) }, Object.entries(TABS).map(([tab, words]) => h('button', { type: 'button', id: 'bn-wt-tab-' + tab, class: 'bn-wt-tab' + (tab === st.tab ? ' on' : ''), role: 'tab',
      data: { bins: 'worktreeTab', tab }, 'aria-selected': String(tab === st.tab), tabindex: tab === st.tab ? '0' : '-1', ...(tab === st.tab ? { 'aria-controls': 'bn-wt-body' } : {}) }, words))),
    h('div', { id: 'bn-wt-body', class: 'bn-wt-body' + (st.tab === 'how' ? ' bn-wt-note bn-wt-scroll' : ''), role: 'tabpanel', 'aria-labelledby': 'bn-wt-tab-' + st.tab, ...(st.tab === 'how' ? { tabindex: '0' } : {}) },
      st.tab === 'how' ? noteOf(item) : threadPart(item.sessions[0], item))]);
  function openTab(tab, focus) {
    if (!TABS[tab] || !st.sel) return;
    // The chat opens at its newest message.
    if (tab !== st.tab) { sender.drop('card'); st.tab = tab; st.pinned = true; if (tab === 'chat') replier.ask(st.sel); draw(); }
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
  // Before and after, one under the other: read alone, they are the whole change. Never a made-up before.
  function pairOf2(item, part) {
    const story = storyOf(item, part), wait = !story?.after && reading(item);
    const box = (kind, label, text, known) => h('div', { class: kind + (known ? '' : ' unknown') }, h('h4', {}, label), h('p', {}, text));
    return h('div', { class: 'bn-wt-pair', role: 'group', 'aria-label': 'Before and after' },
      box('before', 'Before', story?.before || (wait ? 'Reading…' : 'Yamori cannot tell what was true before.'), !!story?.before),
      box('after', 'After', story?.after || (wait ? 'Reading…' : 'Something changes here. Yamori cannot say what yet.'), !!story?.after));
  }
  // A longer story, put away until it is opened; `open`: there from the start, until it is put away.
  function fold(id, title, kids, open = false) {
    const inside = kids.filter(Boolean), key = [st.sel, st.part || '', id].join('\n'), shown = open ? !st.folded.has(key) : st.unfolded.has(key);
    if (!inside.length) return undefined;
    return h('section', { class: 'bn-wt-more', data: { fold: id } }, h('h4', {}, h('button', { type: 'button', class: 'bn-wt-fold', data: { bins: open ? 'worktreeFold' : 'worktreeUnfold', id: key }, 'aria-expanded': String(shown) }, icon('M9 6l6 6-6 6', 13), title)),
      shown ? h('div', { class: 'bn-wt-inside' }, inside) : undefined);
  }
  // The changed steps of a part a person would notice, each a press away from its place on the map.
  function factsOf(item, part) {
    // Types, values and tests are no steps of the program: said only when nothing else changed.
    const own = (read(item.name) || []).filter(row => row.part === part), steps = own.filter(row => !row.detail), real = (steps.length ? steps : own).filter(noticed);
    const rows = real.filter(row => row.step || factOf(row)).sort((a, b) => !!factOf(b) - !!factOf(a));
    return rows.length ? h('ul', { class: 'bn-wt-facts' }, rows.map(row => factRow(row)))
      : own.length ? h('p', { class: 'bn-wt-quiet' }, own.some(behaves) ? 'Only how it works inside changes here.' : SAME) : undefined;
  }
  // The parts it changes, what matters most first.
  function inOrder(item) {
    const lines = st.by.get(item.name)?.account?.lines || [], first = part => { const at = lines.findIndex(one => one.part === part); return at < 0 ? Infinity : at; };
    return partsOf(item).sort((a, b) => (first(a) === first(b) ? 0 : first(a) - first(b)));
  }
  // How the feature changes the system, for someone who does not read code. One part: its before and after.
  // Several: a sentence for the whole; each part's story is a press on the map away. The rest is folded: more of
  // the change, what is between it and another feature, and what to look at before it is joined. Never a file's
  // name, and never how many steps.
  function noteOf(item) {
    const mine = st.by.get(item.name), account = mine?.account, parts = inOrder(item), lines = (account?.lines || []).slice(0, SHORT);
    // What stands until the account is written is said as it is; what comes is on its way.
    const writing = !mine?.facts || (account?.writes === 'asked' && !!account.plain), one = parts.length === 1 ? parts[0] : undefined;
    const lead = one ? [] : lines.slice(0, parts.length ? 1 : 2), rest = lines.filter(line => !lead.includes(line)), told = [lead.map(line => h('p', {}, line.text))].flat();
    const same = !!mine?.facts && !writing && !lines.length && !parts.length && !!account && (account.quiet || !account.plain);
    const decided = decidedBy(item), go = (part, words) => h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreePart', name: item.name, part } }, words);
    return [
      one ? pairOf2(item, one) : told.length ? h('div', { class: 'bn-wt-whole' }, told) : undefined,
      writing && !one ? h('p', { class: 'bn-muted', role: 'status' }, 'Reading how it changes the system…') : undefined,
      one ? h('p', { class: 'bn-wt-quiet' }, 'This happens in ', go(one, partName(one)), '.')
        : parts.length ? h('p', { class: 'bn-wt-quiet' }, 'The lit boxes are the parts it is changing. Press one for that part’s story.')
        : same ? h('p', {}, SAME)
        : mine?.facts ? h('p', { class: 'bn-wt-quiet' }, 'What it is changing is not on the map yet.') : undefined,
      !same && !parts.length && mine?.facts && !writing && !lines.length ? h('p', {}, 'How it changes the system is not known yet.') : undefined,
      fold('more', 'More about this change', [
        rest.length ? h('ul', { class: 'bn-wt-lines' }, rest.map(line => h('li', {}, line.text))) : undefined,
        parts.length > 1 ? h('ul', { class: 'bn-wt-parts' }, parts.map(part => h('li', { data: { part } }, h('button', { type: 'button', class: 'bn-wt-go', data: { bins: 'worktreePart', name: item.name, part } }, h('b', {}, partName(part)), h('span', {}, lineOf(item, part)))))) : one ? factsOf(item, one) : undefined,
        decided.length ? decidedPart(item, decided) : undefined]),
      ...betweenOf(item),
      changedAny(item) ? fold('join', 'Before it is joined', joinPart(item)) : undefined,
    ].filter(Boolean);
  }
  // A part's story, of the feature shown: what the part does, before and after, and how it runs. The rest folded.
  function partCard(item, part) {
    const story = storyOf(item, part), does = partLine(part), others = shown().filter(one => one !== item && partsOf(one).includes(part));
    const link = (words, data) => h('button', { type: 'button', class: 'bn-wt-link', data }, words);
    return [head(partName(part), [link('← ' + labelOf(item), { bins: 'worktreeBack' })]),
      h('div', { id: 'bn-wt-body', class: 'bn-wt-body bn-wt-note bn-wt-scroll', tabindex: '0' }, [
        does ? h('p', { class: 'bn-wt-does' }, does) : undefined,
        pairOf2(item, part),
        story?.runs ? fold('runs', 'How it runs', [h('p', {}, story.runs)], true) : undefined,
        ...others.map(one => h('p', { class: 'bn-wt-quiet' }, link(labelOf(one), { bins: 'worktreePart', name: one.name, part }), ' is changing this part too.')),
        fold('more', 'More about this change', [factsOf(item, part), link('Look inside this part', { bins: 'worktreePlace', part })]),
        ...betweenOf(item, part)].filter(Boolean))];
  }
  // What is between it and another open feature, one fold each: what is known of the meeting, what happens next,
  // and what a person can do. That git cannot join them is said by the gecko, which also has the button to send it
  // to an agent, and not again here. `part`: only what is in that part.
  function betweenOf(item, part) {
    const clashes = new Map(clashesOf(item).map(one => [one.other, one.clash])), met = allMeets().filter(meet => meet.names.includes(item.name) && meet.state !== 'fine');
    const others = [...new Set([...clashes.keys(), ...met.map(meet => otherOf(meet, item))])];
    return others.map(other => {
      const clash = clashes.get(other), here = part && { kind: 'job', part }, own = met.filter(meet => otherOf(meet, item) === other && (!part || isAt(meet, here)));
      if (part && !own.length && !(clash && clashAt(clash, here).length)) return undefined;
      const bad = own.find(meet => meet.state === 'bad'), first = bad || own[0], seen = own.find(meet => meet.tale && placeOfMeet(meet)), key = pairKey({ names: [item.name, other.name] });
      const next = clash ? nextSays(clash).trim() : '', known = first?.tale?.first || clash?.next;
      return fold('with ' + other.name, (bad ? 'What goes wrong with ' : clash ? 'The clash with ' : 'Where it meets ') + labelOf(other), [
        first?.tale?.first ? h('p', { class: bad ? 'wrong' : undefined }, first.tale.first) : undefined,
        clash && !known ? h('p', { class: 'bn-muted' }, 'Yamori is still comparing the two.') : undefined,
        clash ? h('p', {}, next, next && !/joined\.$/.test(next) ? ' ' : '', /joined\.$/.test(next) ? '' : 'Nothing is joined until you agree.') : undefined,
        h('div', { class: 'bn-wt-do' }, planOf(key) ? planLink(key.split('\n')) : undefined,
          seen ? h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeSee', name: keyOf(seen) } }, 'Show both sides') : undefined),
        clash && !st.quiet.has(item.name) ? undefined : sender.part(first ? aboutMeet(first, item) : aboutJoin([item.name, other.name], [{ names: [item.name, other.name], clash }]), 'card')]);
    }).filter(Boolean);
  }
  // What to look at before it is joined, and who could go first.
  function joinPart(item) {
    const one = caseOf(item), checks = landing.checks(one, one.troubles.some(({ kind, label }) => kind === 'clash' && label === one.base));
    return [...checks, landable().length ? h('div', { class: 'bn-wt-do' }, h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeOrder' } }, 'Which could go first')) : undefined, checks.length ? sender.part(aboutRisk(one), 'card') : undefined];
  }
  // Something long is short until it is opened; `id`: what it is of.
  const unfoldButton = (id, words, label) => h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeUnfold', id }, 'aria-expanded': String(st.unfolded.has(id)), 'aria-label': label }, words);
  // What its agent settled without asking: a line for each, the rest of it and the others a press away.
  const DECIDED = 3;
  function decidedPart(item, decided) {
    const all = item.name + '\ndecided', open = st.unfolded.has(all), rest = decided.length - DECIDED;
    return h('section', { class: 'bn-wt-decided', 'aria-label': 'Decided on its own' }, h('h4', {}, 'Decided on its own'),
      h('ul', {}, (open ? decided : decided.slice(0, DECIDED)).map(({ lead, whole, asked }) => {
        const id = all + '\n' + lead, more = st.unfolded.has(id);
        return h('li', {}, h('p', {}, more && whole ? whole : lead), more && asked ? h('p', { class: 'bn-wt-quiet' }, asked) : undefined, whole || asked ? unfoldButton(id, more ? 'Less' : 'More', (more ? 'Less' : 'More') + ' about: ' + lead) : undefined);
      })),
      h('div', { class: 'bn-wt-decidedend' }, rest > 0 ? unfoldButton(all, open ? 'Show fewer' : 'Show ' + rest + ' more') : undefined, sender.part(aboutDecided(item, decided), 'card')));
  }
  const kindOf = meet => (meet.state === 'bad' ? 'bad' : clashOf(meet) ? 'clash' : meet.state === 'unknown' ? 'open' : 'fine');
  // One changed step: a mark for what kind of change it is, what it does now, and under that, quieter, what it
  // did. A button when the map has it.
  const pill = (kind, words) => h('i', { class: 'bn-wt-pill ' + kind }, words);
  const say = (kind, label, words) => h('span', { class: 'bn-wt-say ' + kind }, label, ' ', h('span', {}, words));
  const factParts = (row, fact) => (fact ? [say('now', row.added ? pill('new', 'New') : pill('changed', 'Changed'), fact.now), fact.was ? say('did', h('i', {}, 'Did'), fact.was) : undefined]
    // Which step it is, in the map's words for it: what it does by now is not known yet.
    : [say('wait', pill('wait', 'Changing'), row.words ? '“' + row.words.replace(/\.$/, '') + '”' : 'A step of this part')]);
  function factRow(row) {
    const fact = factOf(row), said = factParts(row, fact), kind = !fact ? 'wait' : row.added ? 'new' : 'changed';
    return h('li', { class: 'bn-wt-fact ' + kind }, row.step
      ? h('button', { type: 'button', class: 'bn-wt-go', data: { bins: 'worktreeStep', part: row.part, stage: row.stage, file: row.file, symbol: row.symbol, line: row.line }, title: 'Show this step on the map, and how it works' }, said)
      : h('div', {}, said));
  }
  // On the step's own page: that this feature changed it, and what it did before. What it does now is there.
  function changed(item) {
    const row = st.sel && item?.kind === 'step' ? rowsIn(st.sel, item)[0] : undefined, fact = row && factOf(row);
    if (!row || wordsOf(row)?.same) return undefined;
    return h('div', { class: 'bn-wt-here' }, h('p', {}, row.added ? pill('new', 'New') : fact ? pill('changed', 'Changed') : pill('wait', 'Changing'), ' in ' + labelOf(find(st.sel))), fact?.was ? h('p', { class: 'bn-wt-quiet' }, h('i', {}, 'Did'), ' ' + fact.was) : undefined);
  }
  // The step the map is on is marked in the card, however the map got there. One that is the whole of its stage
  // has no page of its own: the stage is it, for as long as the map is there.
  function at(path) {
    st.path = path;
    const opened = st.step && path.at(-1)?.stage === st.step.stage && path.at(-1)?.part === st.step.part;
    if (st.step && st.step.there && !opened) st.step = undefined;
    else if (opened) st.step.there = true;
    talk.classList.toggle('small', path.at(-1)?.position !== undefined && path.at(-1)?.kind === 'step');
    mark();
  }
  function mark() {
    const nodes = [...panel.querySelectorAll('button')].filter(node => node.dataset.bins === 'worktreeStep');
    const on = [...st.path].reverse().filter(item => item.kind === 'step' && item.symbol).map(item => nodes.find(node => sameStep(node.dataset, item))).find(Boolean)
      || (st.step?.there ? nodes.find(node => node.dataset.file === st.step.file && node.dataset.symbol === st.step.symbol) : undefined);
    for (const node of nodes) {
      node.classList.toggle('here', node === on);
      if (node === on) node.setAttribute('aria-current', 'true'); else node.removeAttribute?.('aria-current');
    }
  }
  // --- what is said of a meeting --------------------------------------------------------------------
  const otherOf = (meet, item) => find(meet.names.find(name => name !== item.name));
  // Two features in one place: the step both change, as each has it. When they change different steps
  // there, each one's own.
  function meetCard() {
    const met = meetsIn(st.meet);
    if (met.length) return metCard(met);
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
  // What core knows of the place, a second look at what the gecko says: the result, why, and what each
  // of the two does there. The worst first; the others wait behind how many they are.
  function metCard(met) {
    const first = shownIn(st.meet) || met[0], rest = met.filter(meet => keyOf(meet) !== keyOf(first)).filter((meet, at, list) => list.findIndex(one => keyOf(one) === keyOf(meet)) === at);
    const title = meet => join([...new Set(endsOf(meet).sort((a, b) => (b.name === meet.by) - (a.name === meet.by)).map(end => partName(end.at.part)))]);
    // Both sides, when each has its own to say; of one place both change, the words above say it.
    const each = meet => meet.names.every(name => sideOf(meet, name)) && h('dl', { class: 'bn-wt-each' }, [...meet.names].sort((a, b) => (b === meet.by) - (a === meet.by)).flatMap(name => {
      const side = sideOf(meet, name);
      return [h('dt', {}, h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreeOpen', name } }, labelOf(find(name)))), h('dd', {}, h('p', {}, side.now + '.'), side.was ? h('p', { class: 'bn-wt-quiet' }, side.was + '.') : undefined)];
    }));
    const stands = meet => h('div', { class: 'bn-wt-stands ' + meet.state }, h('p', { class: 'bn-wt-state' }, meet.state === 'bad' ? [badMark(), ' '] : undefined, meet.tale?.first), ...(meet.tale ? reasons(meet) : []).map(text => h('p', {}, text)));
    // Git's answer is of the two: with the first of their meetings here. A clash the gecko is telling is not said twice.
    const told = new Set(), git = meet => { const key = meet.names.join('\n'); if (told.has(key)) return []; told.add(key); const git = gitSays(meet), now = telling(); return git && !(git.clash && (now ? pairKey(now) : clashing()?.key) === pairKey(meet)) ? [h('p', { class: 'bn-wt-merge' + (git.clash ? ' clash' : '') }, git.clash ? [clashMark(15), ' '] : undefined, git.text), git.plan && planLink([...meet.names].sort())] : []; };
    return [head(title(first) || partName(st.meet.part)), stands(first), each(first), ...git(first), sender.part(aboutMeet(first), 'card'),
      ...(st.more ? rest.flatMap(meet => [h('h4', { class: 'bn-wt-next' }, title(meet)), stands(meet), each(meet), ...git(meet), sender.part(aboutMeet(meet), 'card')]) : [more(rest.length)])].filter(Boolean);
  }
  // Git's answer, and what it means for the person: it is about joining the code, nothing else.
  const GIT_CAN = 'Git can join these two jobs.', CHOOSE = { lines: 'how they go together', gone: 'what stays', other: 'how the two go together' };
  // Of the two in a meeting, whole: who, what both did, where, what git cannot do, that this is not the
  // meeting's result, and what happens next: the manager of the two plans it, or the person chooses.
  function gitSays(meet) {
    const pair = pairOfMeet(meet), clash = clashOf(meet);
    if (pair?.clean === undefined) return undefined;
    if (!clash) return { text: GIT_CAN + ' That only means the code goes together, not that the result is right.' };
    const main = clash.at.filter(at => at.how === clash.how), parts = [...new Set(main.map(at => at.part))].map(partName);
    const where = !parts.length ? '' : parts.length > 3 ? ' in the marked parts' : ' in ' + join(parts);
    const unseen = !clash.off ? '' : clash.at.length ? ' The map cannot show all of it.' : ' The map cannot show where.';
    return { clash: true, text: 'Two jobs clash: ' + didWhat(meet.names, { how: clash.how, gone: main[0]?.gone }, where) + '. Git cannot join ' + (clash.how === 'lines' ? 'those lines' : 'that') + ' by itself.' + unseen
      + ' This clash alone does not mean a result is wrong.' + nextSays(clash), ...(clash.next?.plan ? { plan: true } : {}) };
  }
  // Known a moment after the clash itself: until then nothing is said of it.
  function nextSays({ how, next }) {
    const goes = how === 'gone' ? 'what stays' : how === 'lines' ? 'how the lines go together' : 'how the two go together';
    if (next?.state === 'telling') return ' Yamori is telling the manager of both jobs, who will plan ' + goes + '.';
    if (next?.state === 'planning') return ' The manager is planning ' + goes + ', and will bring the plan back here.';
    if (next?.state === 'plan') return ' The manager has a plan for you to decide on. Nothing has been joined.';
    if (next?.state === 'none') return next.why ? ' The manager could not write a plan: ' + quietly(next.why) + '. Nothing has been joined.' : ' The manager has not brought a plan back. Nothing has been joined.';
    return next?.state === 'you' ? ' You have to choose ' + CHOOSE[how] + '.' : '';
  }
  const planLink = names => h('button', { type: 'button', class: 'bn-wt-link', data: { bins: 'worktreePlan', name: names.join('\n') } }, 'Read the plan');
  // What the manager proposes, in its words, for the person to decide on. Nothing here does it.
  const planOf = key => { const pair = key && st.met.get(key); return pair?.clean === false && pair.names.every(find) ? pair.clash?.next?.plan : undefined; };
  function planCard(key) {
    const { names } = st.met.get(key), plan = planOf(key), both = join(names.map(name => labelOf(find(name))));
    const part = (title, text) => (text ? [h('h4', {}, title), h('p', {}, text)] : []);
    return [head('The manager’s plan', both),
      h('div', { class: 'bn-wt-plan' }, ...part('What each job changed', plan.changed), ...part('What the plan keeps', plan.keeps), ...part('What you need to decide', plan.decide), ...(plan.text ? [h('p', {}, plan.text)] : []),
        h('p', { class: 'bn-wt-quiet' }, 'Nothing has been joined. The manager waits for your answer in its chat.')), clashing()?.key === key ? undefined : sender.part(aboutPlan(key), 'card')];
  }
  // Beside its plan, the gecko's own button is about the plan, and the card has none.
  function aboutPlan(key) {
    const { names } = st.met.get(key), plan = planOf(key), both = join(names.map(name => labelOf(find(name)))), meet = allMeets().find(one => pairKey(one) === key && one.tale?.first);
    return { strong: true, key: key + '\nplan', names, first: meet?.tale.first, prefer: names[0], note: 'This is about the plan for ' + both + '.' + (plan.decide ? '\nWhat I need to decide: ' + plan.decide : '') + '\n\nTell me in ordinary words what each choice would mean for someone using the project, and which you would take. Do not change anything until I agree.' };
  }
  const cannot = (names, how) => didWhat(names, { how }, '') + ', and git cannot join ' + (how === 'lines' ? 'them' : 'that') + ' by itself.';
  // Git's own answer, of `about` and the others when the card is one feature's. None: nothing is said.
  function mergeWords(list, about) {
    const read = [...st.met.values()].filter(pair => pair.clean !== undefined).map(pair => ({ worktrees: pair.names, clean: pair.clean, how: pair.clash?.how }));
    const known = [...read, ...(st.list.merges || []).filter(pair => !read.some(one => pair.worktrees.every(name => one.worktrees.includes(name))))].filter(pair => pair.worktrees.every(name => list.some(item => item.name === name)));
    const no = known.filter(pair => !pair.clean && (!about || pair.worktrees.includes(about.name)));
    const told = clashing()?.key;
    if (no.length) return no.filter(pair => [...pair.worktrees].sort().join('\n') !== told).map(pair => cannot(pair.worktrees, pair.how));
    if (list.length === 2) return known.length ? [GIT_CAN] : [];
    return known.length === list.length * (list.length - 1) / 2 && known.every(pair => pair.clean) ? ['Git can join all of these.'] : [];
  }

  // --- sending it to an agent ----------------------------------------------------------------------------
  // The person sends what Yamori says of two features, or a question about one, to an agent open in Orca that
  // they choose (bins-send.js). It is there wherever that is said, with a message they can change.
  const boxOf = where => ({ talk, order })[where] || panel;
  // `where` it changed; none: wherever it may be said.
  const redrawOf = where => { if (where === 'talk') drawTalk(); else if (where === 'order') drawOrder(); else draw(); };
  const sender = createBinsSend({ agentIcon, announce, boxOf, copyText, h, icon, join, names: NAMES, nextSeq, redraw: redrawOf, send, stands: STANDS });
  for (const box of [talk, panel, order]) box.addEventListener('keydown', sender.keys);
  // The chat's own line to write in. Once sent, the chat is at its newest and read again: at once, and when the
  // agent has had a moment to take it.
  const replier = createBinsReply({ announce, h, icon, names: NAMES, nextSeq, onSize: () => toNewest(), send,
    redraw: name => { if (st.sel === name && st.tab === 'chat') draw(); },
    onSent: name => { if (st.sel !== name) return; st.pinned = true; draw(); askThread(); setTimeout(() => { if (st.sel === name) askThread(); }, 2000).unref?.(); } });
  const LOOK = 'Look at both sides and tell me, in ordinary words, what is wrong if anything is, and what you would do about it. Do not change anything until I agree.';
  // A meeting or a clash. `from`: the feature it is sent from, whose agent is chosen at first.
  function aboutMeet(meet, from) {
    if (!meet.tale?.first || kindOf(meet) === 'fine') return undefined;
    const clash = clashOf(meet), names = [...meet.names].sort((a, b) => (b === from?.name) - (a === from?.name));
    return { strong: !!clash, key: [pairKey(meet), meet.tale.first].join('\n'), names, first: meet.tale.first, prefer: names[0],
      note: meet.tale.first + '\nThe two jobs are ' + join(names.map(name => labelOf(find(name)))) + '.' + (clash ? ' ' + cannot(meet.names, clash.how) : '') + '\n\n' + LOOK };
  }
  // Two that git cannot join, and nothing else is known of them.
  const aboutClash = (name, other) => aboutJoin([name, other], [{ names: [name, other], clash: { how: 'other' } }]);
  // The same clash, whichever of its jobs it is sent from: what was sent of it is seen from the other too.
  const aboutJoin = (names, pairs) => ({ strong: true, key: [...[...names].sort(), 'clash'].join('\n'), names, prefer: names[0], note: pairs.map(pair => cannot(pair.names, pair.clash.how)).join('\n') + '\n\n' + LOOK });
  // Of a job that is shown: every clash it has, with the wrong result between the same two where there is one.
  function aboutJob(item, own) {
    if (!own.length) return undefined;
    const bad = own.length === 1 && allMeets().find(meet => meet.state === 'bad' && meet.tale?.first && [item, own[0].other].every(one => meet.names.includes(one.name)));
    return bad ? aboutMeet(bad, item) : aboutJoin([item.name, ...own.map(one => one.other.name)], own.map(({ other, clash }) => ({ names: [item.name, other.name], clash })));
  }
  // One feature in the landing order: about what is in its way.
  function aboutCase(one) {
    const item = find(one.name), first = one.troubles[0], met = first && allMeets().filter(meet => meet.names.includes(one.name) && meet.names.includes(first.other)).map(meet => aboutMeet(meet, item)).find(Boolean);
    if (met) return met;
    if (first) return aboutClash(one.name, first.other);
    if (one.base) return { key: one.name + '\nbase', names: [one.name], prefer: one.name, note: 'Git cannot join ' + one.label + ' with ' + one.base + ' by itself. Tell me, in ordinary words, what each side changed and how you would put them together. Do not change anything until I agree.' };
    if (landing.failedOf(one)) return { key: one.name + '\nfailed', names: [one.name], prefer: one.name, note: 'The last test run for ' + one.label + ' failed. Find out why, tell me in ordinary words, and fix it. Then run the tests again and tell me what passed.' };
    return { key: one.name + '\nleft', names: [one.name], prefer: one.name, note: 'What is left before ' + one.label + ' can be joined into the project? Tell me in ordinary words what is done, what is not, and anything you decided by yourself that I should know of.' };
  }
  // Its risk: every reason, with what to do about it. Nothing to ask of an agent: no button.
  function aboutRisk(one) {
    const { fix, note } = landing.riskNote(one) || {};
    return note && { key: one.name + '\nrisk', names: [one.name, ...(one.troubles[0] ? [one.troubles[0].other] : [])], prefer: one.name, strong: true, label: fix ? 'Fix with agent' : 'Check with agent', note };
  }
  const aboutDecided = (item, decided) => ({ key: item.name + '\ndecided', names: [item.name], prefer: item.name, label: decided.length > 1 ? 'Ask agent about these' : 'Ask agent about this',
    note: 'You decided ' + (decided.length > 1 ? 'these' : 'this') + ' by yourself in ' + labelOf(item) + ':\n' + decided.map(({ lead, whole }) => '- ' + (whole || lead)).join('\n') + '\n\nTell me in ordinary words why' + (decided.length > 1 ? ', for each,' : '') + ' and what else it could have been. Do not change anything until I agree.' });

  // --- the conversation ------------------------------------------------------------------------------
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
    const plain = text => [h('p', { class: 'bn-wt-thread-none bn-muted', role: 'status' }, text), session && h('div', { class: 'bn-wt-foot' }, sessionLink(session, item)), !thread?.error && replier.part(item.name)];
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
    return [h('ol', { id: 'bn-wt-log', class: 'bn-wt-thread bn-wt-scroll', role: 'log', tabindex: '0', 'aria-label': 'Chat, oldest first' }, rows), replier.part(item.name)];
  }

  // The map's clicks.
  function act(what, target) {
    const { name, kind, part, stage, file, symbol } = target.dataset;
    const onMap = !!target.closest?.('.bn-wt-names');
    // The same feature again: back to the project.
    if (what === 'worktreeOpen') { if (name === st.sel && !st.part) close(); else if (name === st.sel) toFeature(); else open(name, onMap); }
    else if (what === 'worktreePart') { goWhole(); openPart(name || st.sel, part); }
    else if (what === 'worktreeSee') { const seen = allMeets().find(one => keyOf(one) === name); if (seen) { goWhole(); see(seen); } }
    else if (what === 'worktreeMeet') { if (!onMap) goWhole(); meet({ kind, part, stage, file, symbol }, true); }
    // The project, all of it; the card's × only puts the card away.
    else if (what === 'worktreeClose') { if (target.closest?.('.bn-wt-bar')) goWhole(); close(); }
    // The gecko: why; the next meeting; or enough of this one.
    else if (what === 'worktreeWhy') { st.why = true; draw(); for (const name of telling()?.names || []) if (st.by.get(name)?.facts) askWords(name); else askChanges(name); }
    else if (what === 'worktreeNext') { const list = waiting(), at = list.findIndex(one => one.key === st.spokeOf), next = list[(at + 1) % list.length]; speak(next.key); st.again = !!next.meet; draw(); onChange(); announce(next.said); }
    else if (what === 'worktreeHush' && sender.isOpen('talk')) { sender.drop('talk'); draw(); onChange(); }
    else if (what === 'worktreeHush' && st.sel) { st.quiet.add(st.sel); draw(); onChange(); }
    else if (what === 'worktreeHush' && seeing()) close();
    else if (what === 'worktreeHush') { const pair = clashing(); if (pair || st.spokeOf) st.hushed.add(pair ? pair.hush : st.spokeOf); st.told = undefined; draw(); onChange(); }
    else if (what === 'worktreePlan') { if (planOf(name)) { const pair = clashPairs().find(one => one.key === name); if (pair) { st.told = pair.told; st.hushed.delete(pair.hush); } show({ plan: name }, 'The manager’s plan'); focusCard(); } }
    else if (what === 'worktreeOthers') setOthers(!st.others);
    else if (what === 'worktreeTab') openTab(target.dataset.tab);
    else if (what === 'worktreeMore') { st.more = !st.more; draw(); }
    else if (what === 'worktreeLong') { const { id } = target.dataset; if (!st.long.delete(id)) st.long.add(id); st.pinned = false; draw(); }
    // The gecko keeps to what it is being sent from.
    else if (what === 'worktreeSendTo' && target.dataset.where === 'talk' && !st.sel && st.spokeOf) { speak(st.spokeOf, st.why); sender.act(what, target.dataset); }
    else if (sender.act(what, target.dataset) || replier.act(what, st.sel)) return;
    else if (what === 'worktreeOrder') setOrder(!st.order);
    else if (what === 'worktreeLanding') { setOrder(false); if (name !== st.sel) open(name); else focusCard(); }
    else if (what === 'worktreeUnfold') { const { id } = target.dataset; if (!st.unfolded.delete(id)) st.unfolded.add(id); draw(); }
    else if (what === 'worktreeFold') { const { id } = target.dataset; if (!st.folded.delete(id)) st.folded.add(id); draw(); }
    else if (what === 'worktreeBack') toFeature();
    else if (what === 'worktreePlace') void goPath(['job:' + part]);
    else if (what === 'worktreeStep') { st.step = { part, stage, file, symbol }; void goStep({ part, stage, file, symbol, line: Number(target.dataset.line) || undefined },
      // The way back from it: the card, at the step it was opened from.
      { label: labelOf(find(st.sel)), focus: () => ([...panel.querySelectorAll('button')].find(node => sameButton(node, target)) || panel.querySelector('#bn-wt-heading'))?.focus?.({ preventScroll: true }) }); }
  }
  // From a part's story back to its feature's card.
  const toFeature = () => { const part = st.part; show({ sel: st.sel }, 'Showing ' + labelOf(find(st.sel))); ([...panel.querySelectorAll('button')].find(node => node.dataset.bins === 'worktreePart' && node.dataset.part === part) || panel.querySelector('#bn-wt-heading'))?.focus?.({ preventScroll: true }); };
  // Where a meeting is, for its card: the part that changed.
  const placeOfMeet = meet => { const ends = endsOf(meet), at = (ends.find(end => end.name === meet.by) || ends[0])?.at; return at ? { kind: 'job', part: at.part } : undefined; };
  function receive(kind, message) {
    if (kind === 'worktrees') take(message);
    else if (kind === 'worktreeMeets') takeMeets(message);
    else if (kind === 'worktreeMeetsChanged') meetsChanged();
    else if (kind === 'worktreeChanges') takeChanges(message);
    else if (kind === 'worktreeWords') takeWords('words', message);
    else if (kind === 'worktreeAccount') takeWords('account', message);
    else if (kind === 'worktreeStory') takeWords('story', message);
    else if (kind === 'worktreeThread') takeThread(message);
    else if (kind === 'worktreeAgents') { sender.takeAgents(message); replier.takeAgents(message); }
    else if (kind === 'worktreeSend') { sender.takeSend(message); replier.takeSend(message); }
    else return false;
    return true;
  }
  return { panel, talk, act, after, at, changed, classOf, close, clash, hint: () => on() && !st.sel && !st.meet && !st.plan && !seeing(), isOpen: () => !!(st.sel || st.meet || st.plan) || seeing(), back: () => (st.sel && st.part ? toFeature() : close()), leave: () => { st.back = undefined; close(); }, link, meet, meets, mini, names, on, open, perch, press, receive, refit, refresh, river, says, search, tells, words };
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
/* How an agent stands: a dot in its colour, and the word. */
.st-bins .bn-wt-stand { --tone: var(--bn-muted); flex: none; font-size: 11.5px; color: var(--bn-muted); white-space: nowrap; }
.st-bins .bn-wt-stand::before { content: ''; display: inline-block; box-sizing: border-box; width: 7px; height: 7px; margin-right: 5px; border: 1.5px solid var(--tone); border-radius: 50%; background: var(--tone); }
.st-bins .bn-wt-stand.working { --tone: var(--bn-link); }
.st-bins .bn-wt-stand.done { --tone: var(--br-new-c); }
.st-bins .bn-wt-stand.done::before { background: none; }
.st-bins .bn-wt-stand.waiting { --tone: var(--bn-changed); color: var(--bn-ink); }
.st-bins .bn-wt-stand.failed { --tone: var(--bn-danger); color: var(--bn-ink); }
.st-bins .bn-wt-stand.failed::before { border-radius: 1.5px; }
.st-bins .bn-wt-feature .bn-wt-stand { margin-left: 8px; }
/* The project's own folder is no feature: outlined, and called what it is. */
.st-bins .bn-wt-feature.base { box-shadow: inset 0 0 0 1px var(--bn-hair); }
.st-bins .bn-wt-base { margin-left: 6px; padding: 0 5px; border-radius: 4px; font-size: 10.5px; line-height: 15px; display: inline-block; background: color-mix(in srgb, var(--bn-ink) 9%, transparent); color: var(--bn-muted); }
/* What it has with another: a wrong result, a clash in git, or a meeting nobody knows the end of. */
.st-bins .bn-wt-mark { flex: none; display: inline-block; line-height: 0; vertical-align: -2px; color: var(--bn-muted); }
.st-bins .bn-wt-feature .bn-wt-mark { margin-left: 7px; }
.st-bins .bn-wt-mark.bad { color: var(--bn-danger); }
.st-bins .bn-wt-mark.clash { color: var(--bn-changed); }
.st-bins :is(.bn-wt-feature, .bn-wt-others, .bn-wt-names, .bn-wt-back, .bn-wt-link, .bn-wt-go):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; border-radius: 4px; }
.st-bins :is(.bn-wt-feature, .bn-wt-go):focus-visible { outline-offset: -2px; }
/* A box says who is changing it, under its title: words, no pill and no border. */
.st-bins .bn-wt-names { all: unset; box-sizing: border-box; flex: none; max-width: 100%; font-size: 12px; line-height: 1.4; font-weight: 600; color: var(--bn-ink); overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.st-bins button.bn-wt-names { cursor: pointer; }
.st-bins .bn-wt-stands.bad .bn-wt-state { color: var(--bn-danger); font-weight: 600; }
.st-bins .bn-wt-bad-mark { display: inline-block; vertical-align: -2px; line-height: 0; }
/* The map stays dark under a light editor, whose red is too dark to read on it. */
body.vscode-light:not([data-palette="paper"]) .st-bins { --bn-danger: #e0706a; }
/* Where two features meet both parts light up: in the colour of a problem when it is one, else quieter. */
.st-bins .bn-bin.bn-wt-lit:not(.bn-container) { --lit: var(--bn-ink); background: color-mix(in srgb, var(--lit) 5%, var(--bn-surface)); border-color: color-mix(in srgb, var(--lit) 45%, var(--bn-border)); }
.st-bins .bn-bin.bn-wt-lit.bad:not(.bn-container) { --lit: var(--bn-danger); background: color-mix(in srgb, var(--lit) 14%, var(--bn-surface)); border-color: color-mix(in srgb, var(--lit) 65%, var(--bn-border)); }
/* A part the feature shown changes: lit, in a warm light, with no word for it. The one whose story is open has a
   line around it. The others are quieter, and still read. */
.st-bins { --bn-wt-warm: #d7b15a; }
.st-bins .bn-bin.bn-wt-on:not(.bn-container) { border-color: color-mix(in srgb, var(--bn-wt-warm) 62%, var(--bn-border)); background: color-mix(in srgb, var(--bn-wt-warm) 10%, var(--bn-surface)); box-shadow: 0 0 0 1px color-mix(in srgb, var(--bn-wt-warm) 26%, transparent), 0 0 28px color-mix(in srgb, var(--bn-wt-warm) 16%, transparent); }
.st-bins .bn-bin.bn-wt-on.bn-wt-clashes:not(.bn-container) { border-color: color-mix(in srgb, #d0634a 62%, var(--bn-border)); }
.st-bins .bn-bin.bn-wt-open:not(.bn-container) { outline: 1.5px solid color-mix(in srgb, var(--bn-ink) 60%, transparent); outline-offset: 2px; }
.st-bins .bn-bin.bn-wt-rest:not(:hover, :focus-visible) { opacity: .72; }
.st-bins .bn-bin.bn-wt-rest.shared:not(:hover, :focus-visible) { opacity: .5; }
.st-bins .bn-gist.bn-wt-after { color: var(--bn-ink); }
/* A small gecko on each of several, clear of the words. */
.st-bins .bn-bin .bn-wt-mini { position: absolute; right: 8px; bottom: 5px; width: 32px; height: 24px; pointer-events: none; }
.st-bins .bn-bin:is(.snug, .tiny):has(> .bn-wt-mini) { padding-right: 40px; }
/* In a low box the words end beside the small gecko, never under it. */
.st-bins .bn-bin.low:has(> .bn-wt-mini) > .bn-gist { margin-right: 26px; }
.st-bins .bn-bin:is(.low, .tiny) .bn-wt-mini { width: 24px; height: 18px; bottom: 2px; right: 6px; }
/* The one that speaks sits on the corner of the part it speaks of. */
.st-bins .bn-yamori > .bn-wt-perch { position: absolute; z-index: 1; width: 52px; height: 39px; pointer-events: none; }
.st-bins .bn-yamori > .bn-wt-perch[hidden] { display: none; }
.st-bins .bn-wt-talk.perched { max-width: min(340px, calc(100% - 16px)); border-radius: 14px 14px 14px 4px; }
.st-bins .bn-wt-talk.perched::after { display: none; }
/* Git cannot join two features here: a small mark in the corner, and no words. */
.st-bins .bn-wt-clash { position: absolute; left: 12px; bottom: 9px; line-height: 0; }
.st-bins .bn-bin.low .bn-wt-clash { left: auto; right: 10px; top: 12px; bottom: auto; }
.st-bins .bn-bin.low:has(> .bn-wt-clash) > .bn-head { padding-right: 22px; }
.st-bins .bn-bin.tiny .bn-wt-clash { position: static; flex: none; margin-left: auto; }
/* At first look: the parts of the clash the gecko tells of stand out. */
.st-bins .bn-bin.bn-wt-clashes:not(.bn-container, .bn-wt-on, .bn-wt-lit) { background: color-mix(in srgb, var(--bn-changed) 7%, var(--bn-surface)); border-color: color-mix(in srgb, var(--bn-changed) 60%, var(--bn-border)); }
.st-bins .bn-wt-clash-mark { flex: none; display: inline-block; line-height: 0; vertical-align: -3px; color: var(--bn-changed); }
.st-bins .bn-wt-tells { flex: 0 1 auto; min-height: 0; overflow: hidden; margin-top: 4px; }
.st-bins .bn-wt-tells p { margin: 0; overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; font-size: 14px; line-height: 1.4; font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-tells p + p { margin-top: 3px; }
.st-bins .bn-wt-tells p.was { -webkit-line-clamp: 2; font-size: 12.5px; font-weight: 400; color: var(--bn-muted); }
.st-bins .bn-wt-tells p.wrong { color: var(--bn-danger); }
.st-bins .bn-bin.roomy .bn-wt-tells p { font-size: 16px; }
.st-bins .bn-bin.roomy .bn-wt-tells p.was { font-size: 13.5px; }
.st-bins .bn-bin:is(.compact, .tiny) .bn-wt-tells { margin-top: 0; }
.st-bins .bn-bin:is(.compact, .tiny) .bn-wt-tells p { font-size: 12.5px; -webkit-line-clamp: 2; }
.st-bins .bn-bin.compact:has(.bn-wt-tells) .bn-gist { display: none; }
.st-bins .bn-bin.tiny .bn-wt-tells { display: none; }
/* It speaks for itself: no file and no count under it. */
.st-bins .bn-bin:has(> .bn-wt-tells) > .bn-meta { display: none; }
/* The line between them, and what goes along it. */
.st-bins .bn-links.bn-meet-layer { --lit: var(--bn-ink); color: var(--lit); }
.st-bins .bn-links.bn-meet-layer.bad { --lit: var(--bn-danger); }
.st-bins .bn-links path.bn-meet-line { fill: none; stroke: var(--lit); stroke-width: 2.2; }
.st-bins .bn-links.bn-meet-layer:not(.bad) path.bn-meet-line { stroke-width: 1.6; opacity: .7; }
.st-bins .bn-meet-tag rect { fill: var(--bn-surface); stroke: var(--lit); stroke-width: 1.2; }
.st-bins .bn-meet-tag text { font: 500 11.5px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; fill: var(--bn-ink); }
.st-bins .bn-meet-tag text.value { font-size: 15px; font-weight: 700; fill: var(--lit); }
/* The gecko's words, beside its button: a speech bubble that points at it. */
.st-bins .bn-wt-talk { position: absolute; right: 122px; bottom: 14px; box-sizing: border-box; width: max-content; max-width: min(384px, calc(100% - 136px)); max-height: calc(100% - 28px); overflow: visible; pointer-events: auto; display: grid; grid-template-rows: minmax(0, 1fr); grid-auto-rows: auto; gap: 6px; padding: 10px 32px 10px 14px; border: 1px solid var(--bn-border); border-radius: 14px 14px 4px 14px; background: var(--bn-surface); box-shadow: 0 6px 22px #0004; color: var(--bn-ink); }
.st-bins .bn-wt-talk::after { content: ''; position: absolute; right: -6px; bottom: 11px; width: 10px; height: 10px; border: solid var(--bn-border); border-width: 1px 1px 0 0; background: var(--bn-surface); transform: rotate(45deg); }
/* While an agent is chosen: room for that, and the first words. On a step's own page: the first words, and the
   rest when the pointer or the keyboard is on it. */
.st-bins .bn-wt-talk.picking { width: min(400px, calc(100% - 136px)); max-width: none; overflow-y: auto; }
.st-bins .bn-wt-talk.picking > :is(.git, .bn-wt-talk-end) { display: none; }
.st-bins .bn-wt-talk.picking p.first { font-size: 13px; }
/* However short the window, what sends it and what puts it away stay in sight; the list and the message scroll. */
.st-bins .bn-wt-talk.picking .bn-wt-sendend { position: sticky; bottom: -10px; margin: 0 -8px -8px; padding: 6px 8px 8px; border-radius: 0 0 8px 8px; background: var(--bn-surface); }
#stages-view .bn-wt-talk.picking .bn-wt-note-text { min-height: 72px; }
.st-bins .bn-wt-talk.small:not(.picking, :hover, :focus-within) { max-width: min(300px, calc(100% - 136px)); }
.st-bins .bn-wt-talk.small:not(.picking, :hover, :focus-within) > :not(.bn-wt-said, .bn-wt-hush, .keep), .st-bins .bn-wt-talk.small:not(.picking, :hover, :focus-within) .bn-wt-said p:not(.first) { display: none; }
.st-bins .bn-wt-talk.small:not(.picking, :hover, :focus-within) p.first { font-size: 12.5px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.st-bins .bn-wt-talk.wide { max-width: min(600px, calc(100% - 136px)); }
/* Two jobs git cannot join: the button to send it is always in sight, beside the words where there is more room
   across than down. */
.st-bins .bn-wt-talk.clashing > .bn-wt-talk-end { align-items: center; padding-top: 2px; }
.st-bins .bn-wt-talk.clashing.wide:not(.picking) { max-width: min(720px, calc(100% - 136px)); grid-template-columns: minmax(0, 1fr) auto; column-gap: 18px; row-gap: 2px; }
.st-bins .bn-wt-talk.clashing.wide:not(.picking) > :not(.bn-wt-talk-end) { grid-column: 1; }
.st-bins .bn-wt-talk.clashing.wide:not(.picking) > p.clash { padding-top: 0; border-top: 0; }
.st-bins .bn-wt-talk.clashing.tight:not(.picking):has(> p.clash) > .bn-wt-said, .st-bins .bn-wt-talk.clashing.tight:not(.picking):not(:has(> p.clash)) > p.git { display: none; }
.st-bins .bn-wt-talk.clashing.wide:not(.picking) > .bn-wt-talk-end { grid-column: 2; grid-row: 1 / span 2; align-self: center; padding-top: 0; }
.st-bins .bn-wt-talk.aside { border-radius: 14px; }
.st-bins .bn-wt-talk.aside::after { display: none; }
.st-bins .bn-wt-talk[hidden] { display: none; }
.st-bins .bn-wt-said { min-height: 0; overflow-y: auto; display: grid; align-content: start; gap: 6px; }
.st-bins .bn-wt-talk p { margin: 0; font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
.st-bins .bn-wt-talk p.again { font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-talk p.wrong { color: var(--bn-danger); }
.st-bins .bn-wt-talk p.first { font-size: 14.5px; font-weight: 600; }
.st-bins .bn-wt-talk-end { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 14px; }
.st-bins .bn-wt-talk p.git:not(.clash) { font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-talk p.clash { padding-top: 8px; border-top: 1.5px dashed var(--bn-changed); }
.st-bins .bn-wt-talk .bn-wt-link { font-size: 12.5px; font-weight: 600; color: var(--bn-link); }
.st-bins .bn-wt-hush { all: unset; cursor: pointer; position: absolute; top: 6px; right: 6px; width: 22px; height: 22px; border-radius: 6px; text-align: center; font-size: 15px; line-height: 22px; color: var(--bn-muted); }
.st-bins .bn-wt-hush:hover { color: var(--bn-ink); }
.st-bins .bn-wt-hush:focus-visible { outline: 2px solid var(--bn-focus); }
/* Its notes take its place while they are open, and its words the place of the key to the marks. */
.st-bins .bn-yamori:has(> .bn-yamori-pin:not([hidden])) .bn-wt-talk { display: none; }
.st-bins .bn-mapwrap:has(.bn-wt-talk:not([hidden])) .bn-canvas-key { visibility: hidden; }
.st-bins button:is(.bn-wt-names, .bn-wt-back, .bn-wt-link):hover:not(:disabled) { background: none; text-decoration: underline; }
/* A short box keeps its name and who is on it, and leaves its sentence out. */
.st-bins .bn-bin.compact:not(.two-gist):has(.bn-wt-names) .bn-gist { display: none; }
.st-bins .bn-head > .bn-wt-names { flex: 0 1 auto; -webkit-line-clamp: 1; }
/* At the end of the line, off the map: what is shown, and the way back. */
.st-bins .bn-wt-bar { flex: 0 1 auto; min-width: 0; max-width: 45%; min-height: 24px; box-sizing: border-box; display: flex; align-items: center; gap: 10px; padding: 0 8px; border-left: 1px solid var(--bn-hair); font-size: 12px; color: var(--bn-ink); }
.st-bins .bn-wt-bar > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-wt-back { all: unset; flex: none; cursor: pointer; color: var(--bn-link); white-space: nowrap; }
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
.st-bins .bn-wt-plan { display: grid; gap: 4px; font-size: 13px; line-height: 1.5; color: var(--bn-ink); }
.st-bins .bn-wt-plan p + h4 { margin-top: 10px; }
.st-bins .bn-wt-plan .bn-wt-quiet { margin-top: 12px; }
.st-bins .bn-wt-stands { display: grid; gap: 4px; font-size: 13px; line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-wt-where { font-size: 13px; line-height: 1.45; color: var(--bn-muted); }
.st-bins .bn-wt-next { padding-top: 12px; border-top: 1px solid var(--bn-hair); font-size: 13px; }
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
.st-bins .bn-wt-panel.chat .bn-wt-note { overflow: auto; overscroll-behavior: contain; position: relative; box-sizing: border-box; gap: 14px; padding: 12px 14px 16px; font-size: 13px; line-height: 1.5; }
.st-bins .bn-wt-note > * { flex: none; }
.st-bins .bn-wt-note:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; }
.st-bins .bn-wt-whole { display: grid; gap: 6px; font-size: 13.5px; }
.st-bins .bn-wt-quiet { color: var(--bn-muted); }
/* Before and after: two boxes, what is true now in the light the part has on the map. */
.st-bins .bn-wt-pair { display: grid; gap: 8px; }
.st-bins .bn-wt-pair > div { border: 1px solid var(--bn-border); border-radius: 12px; padding: 9px 12px 10px; }
.st-bins .bn-wt-pair h4 { margin-bottom: 3px; font-size: 11px; font-weight: 500; color: var(--bn-muted); }
.st-bins .bn-wt-pair p { font-size: 13.5px; line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-wt-pair .before p, .st-bins .bn-wt-pair .unknown p { color: var(--bn-muted); }
.st-bins .bn-wt-pair .after:not(.unknown) { border-color: color-mix(in srgb, var(--bn-wt-warm) 55%, var(--bn-border)); background: color-mix(in srgb, var(--bn-wt-warm) 9%, var(--bn-surface)); }
/* What is put away: a line to press, and under it the rest. */
.st-bins .bn-wt-more { padding-top: 10px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-wt-more + .bn-wt-more { margin-top: -4px; }
.st-bins .bn-wt-fold { all: unset; box-sizing: border-box; cursor: pointer; display: flex; align-items: center; gap: 6px; width: 100%; padding: 2px 0; font-size: 13px; font-weight: 500; color: var(--bn-muted); }
.st-bins button.bn-wt-fold:hover:not(:disabled) { background: none; color: var(--bn-ink); }
.st-bins .bn-wt-fold[aria-expanded="true"] svg { transform: rotate(90deg); }
.st-bins .bn-wt-fold:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 4px; }
.st-bins .bn-wt-inside { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 8px 0 4px; }
.st-bins .bn-wt-inside p.wrong { color: var(--bn-danger); }
.st-bins .bn-wt-do { display: flex; flex-wrap: wrap; gap: 6px 16px; }
.st-bins .bn-wt-do:empty { display: none; }
.st-bins .bn-wt-note .bn-wt-quiet .bn-wt-link { display: inline; font-size: inherit; color: var(--bn-ink); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--bn-ink) 35%, transparent); text-underline-offset: 2px; }
.st-bins .bn-wt-parts { list-style: none; margin: 0 -8px; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }
.st-bins .bn-wt-parts :is(b, span) { display: block; }
.st-bins .bn-wt-parts b { font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-parts span { color: var(--bn-muted); }
/* What its agent settled without asking. */
.st-bins .bn-wt-decided { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }
.st-bins .bn-wt-decided h4 { font-size: 12px; font-weight: 600; color: var(--bn-muted); }
.st-bins .bn-wt-decided ul { list-style: none; margin: 0; padding: 0; }
.st-bins .bn-wt-decided li { padding: 7px 0; line-height: 1.4; overflow-wrap: anywhere; }
.st-bins .bn-wt-decided li + li { border-top: 1px solid var(--bn-hair); }
.st-bins .bn-wt-decided li p { display: inline; margin: 0; color: var(--bn-ink); }
.st-bins .bn-wt-decided li p + .bn-wt-link { margin-left: 6px; }
.st-bins .bn-wt-decided li p.bn-wt-quiet { display: block; margin: 3px 0; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-decided li p.bn-wt-quiet + .bn-wt-link { margin-left: 0; }
.st-bins .bn-wt-decidedend { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
/* One changed step to a row, a hairline between them. */
.st-bins .bn-wt-facts { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); }
.st-bins .bn-wt-facts[hidden] { display: none; }
.st-bins .bn-wt-fact { border-top: 1px solid var(--bn-hair); }
.st-bins .bn-wt-fact:first-child { border-top: 0; }
.st-bins .bn-wt-fact > :is(div, .bn-wt-go) { padding: 9px 22px 9px 0; }
.st-bins .bn-wt-fact > .bn-wt-go { border-radius: 0; }
.st-bins .bn-wt-fact > .bn-wt-go::after { top: 8px; right: 4px; }
/* The one that is open on the map. */
.st-bins .bn-wt-fact > .bn-wt-go.here { background: color-mix(in srgb, var(--bn-link) 15%, transparent); box-shadow: inset 0 0 0 1.5px var(--bn-link); }
.st-bins .bn-wt-fact > .bn-wt-go.here::after { color: var(--bn-link); opacity: 1; }
/* The rest of the account, where the map has no part: one change, one sentence, each with its own mark. */
.st-bins .bn-wt-lines { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.st-bins .bn-wt-lines li { position: relative; padding-left: 14px; overflow-wrap: anywhere; }
.st-bins .bn-wt-lines li::before { content: ''; position: absolute; left: 3px; top: .62em; width: 4px; height: 4px; border-radius: 50%; background: var(--bn-muted); }
/* What opens a place on the map: the whole row, with a small arrow at its end. */
.st-bins .bn-wt-go { all: unset; box-sizing: border-box; cursor: pointer; position: relative; display: block; width: 100%; padding: 6px 22px 6px 8px; border-radius: 6px; }
.st-bins .bn-wt-go::after { content: '›'; position: absolute; right: 9px; top: 5px; color: var(--bn-muted); opacity: .7; }
.st-bins button.bn-wt-go:hover:not(:disabled) { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); }
.st-bins .bn-wt-go:hover::after { color: var(--bn-ink); opacity: 1; }
/* What kind of change it is, what the step does now, and under that, quieter, what it did. */
.st-bins .bn-wt-say { display: grid; grid-template-columns: 58px minmax(0, 1fr); gap: 0 9px; overflow-wrap: anywhere; color: var(--bn-ink); }
.st-bins .bn-wt-say + .bn-wt-say { margin-top: 3px; }
.st-bins .bn-wt-say i { font-style: normal; }
.st-bins .bn-wt-say > i:not(.bn-wt-pill) { justify-self: end; padding-right: 7px; font-size: 11px; line-height: 18px; }
.st-bins .bn-wt-say.did { font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-say.wait { color: var(--bn-muted); }
.st-bins .bn-wt-pill { --tone: var(--bn-muted); font-style: normal; display: inline-block; justify-self: start; align-self: start; box-sizing: border-box; padding: 0 6px; border-radius: 9px; font-size: 10.5px; line-height: 17px; font-weight: 600; white-space: nowrap; background: color-mix(in srgb, var(--tone) 18%, transparent); color: color-mix(in srgb, var(--tone) 45%, var(--bn-ink)); }
.st-bins .bn-wt-pill.new { --tone: var(--br-new-c); }
.st-bins .bn-wt-pill.changed { --tone: var(--br-changed-c); }
.st-bins .bn-wt-pill.wait { background: none; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tone) 45%, transparent); }
/* The same on a step's own page, under what it does now. */
.st-bins .bn-wt-here { display: grid; gap: 3px; margin: 6px 0; font-size: 12.5px; line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-wt-here p { margin: 0; overflow-wrap: anywhere; }
.st-bins .bn-wt-here i:not(.bn-wt-pill) { font-style: normal; font-size: 11px; }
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
@container (max-width: 760px) { .st-bins .bn-wt-talk { max-width: min(300px, calc(100% - 136px)); padding-block: 7px; } .st-bins .bn-wt-talk p.first { font-size: 13px; } .st-bins .bn-wt-talk p { font-size: 12px; }
  .st-bins .bn-mapwrap:has(.bn-wt-panel.chat:not([hidden])) { --dock-rest: .68; } }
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
:is(body.vscode-high-contrast, body.vscode-high-contrast-light) .st-bins :is(.bn-wt-bubble, .bn-wt-pill, .bn-wt-pair > div) { border: 1px solid var(--bn-border); }
@media (prefers-reduced-motion: no-preference) {
  .st-bins .bn-wt-typing i { animation: bn-wt-type 1.2s ease-in-out infinite; }
  .st-bins .bn-wt-typing i:nth-child(2) { animation-delay: .15s; }
  .st-bins .bn-wt-typing i:nth-child(3) { animation-delay: .3s; }
  .st-bins .bn-wt-msg.new { animation: bn-wt-in .28s ease-out; }
  .st-bins .bn-wt-fold svg { transition: transform .12s; }
}
@keyframes bn-wt-type { 0%, 60%, 100% { opacity: .35; transform: none; } 30% { opacity: 1; transform: translateY(-2px); } }
@keyframes bn-wt-in { from { opacity: 0; transform: translateY(6px); } }
`;

module.exports = { createBinsWorktrees, BINS_WORKTREES_STYLE };
