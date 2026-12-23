'use strict';
// The repo's worktrees on the map, when agents work in two or more at once. Each one is a version
// of the project that is coming: a pill in the top bar, marks on the parts each one changes and the
// parts two change at once, and a stream each on the timeline (timeline-view.js). Pick one and the
// map shows the project as it will be with that work: the steps it changes say what they will do,
// the rest step back, and a card beside the map says what was asked, what changes (what a step did,
// what it does now) and what its sessions' logs show.
//
// Who changes what, the brief, tests and overlaps come from core with no model
// (agentwatch/worktree-view.ts); what changes in behaviour and its words from the map
// (stages/worktree-changes.ts: the words by the quick model, once, in a trusted folder). Nothing
// here writes anything or sends anything to an agent.
//
// Like the other bins-* parts: createBinsWorktrees gets what it uses from the map, and the page
// script defines it beside createBinsView (stagesClient), so it uses no other names.

function createBinsWorktrees({ agentView, announce, dockBranch, goPath, h, icon, nextSeq, onChange, plural, project, send }) {
  const panel = h('aside', { id: 'bn-wt-panel', class: 'bn-asset-panel bn-wt-panel', 'aria-labelledby': 'bn-wt-heading' });
  panel.hidden = true;
  const menu = h('div', { id: 'bn-wt-menu', class: 'bn-wt-menu', role: 'dialog', 'aria-label': 'Worktrees', hidden: true });
  menu.hidden = true;
  // In place of the map's caption ("PROJECT · NOW") while one is picked: this is not the project as it is now.
  const bar = h('div', { class: 'bn-wt-bar', role: 'status', hidden: true });
  bar.hidden = true;
  const pill = h('button', { type: 'button', class: 'bn-btn sm bn-wt-pill', data: { bins: 'worktreeMenu' }, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'bn-wt-menu', title: 'Worktrees of this repo with work in them' });
  pill.hidden = true;
  // Asked again when the agents did something, never more often than this.
  const REFRESH_MS = 15_000;
  const NAMES = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', cursor: 'Cursor' };
  // list: what core said (undefined until it did); sel: the one the map shows, or all; review: its facts;
  // tab: the card's side in view (the thread of messages, or the changes); thread: its messages;
  // heard: the ones already shown (a new one comes in softly); pinned: the thread stays at its newest.
  // plan: the files the plan it wrote says it will change, placed on the map.
  const st = { list: undefined, tag: undefined, req: 0, at: 0, timer: undefined, sel: undefined, review: undefined, reviewReq: 0, by: new Map(), plan: undefined, planReq: 0, planKey: '', more: new Set(), tab: 'thread', thread: undefined, threadReq: 0, heard: undefined, pinned: true };
  // Every worktree at once: the project as it will be with all of their work.
  const ALL = '*';
  // The one picked (not all), and the ones the map shows the work of.
  const one = () => (st.sel && st.sel !== ALL ? st.sel : undefined);
  const picked = () => (st.sel === ALL ? all().map(item => item.name) : st.sel ? [st.sel] : []);
  // What the map read of each worktree: facts (its changes), words (what each did and does), writes (where the words are).
  const slot = name => st.by.get(name) || st.by.set(name, { facts: undefined, words: undefined, writes: 'done', factsReq: 0, wordsReq: 0 }).get(name);
  const cur = () => (one() ? slot(one()) : undefined);

  const all = () => st.list?.worktrees || [];
  // One worktree is just the project: nothing is shown for it.
  const on = () => all().length > 1;
  const shown = () => (on() ? all().filter(item => !one() || item.name === st.sel) : []);
  const overlaps = () => (on() ? (st.list.overlaps || []).filter(over => !one() || over.worktrees.includes(st.sel)) : []);
  const minutes = ms => {
    const gone = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (gone < 1) return 'just now';
    if (gone < 60) return gone + ' min ago';
    if (gone < 48 * 60) return Math.round(gone / 60) + ' h ago';
    return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  };
  const agentIcon = agent => (agent && agentView.icon ? agentView.icon(agent) : undefined);
  // The agent a worktree is shown by: the one open in Orca now, else the one of its latest session.
  const agentOf = item => inOrca(item)?.agent || item?.sessions?.[0]?.agent;
  // Who works there and what it is doing, from its latest session.
  // In Orca, the agent open there now says more than a log: working first, then waiting.
  const inOrca = item => { const agents = item?.orca?.agents || []; return agents.find(agent => agent.state === 'working') || agents.find(agent => agent.state === 'waiting') || agents[0]; };
  const agentWords = item => {
    const live = inOrca(item);
    if (live) {
      const state = live.state === 'working' ? 'working' : live.state === 'waiting' ? 'waiting for an answer' : live.state + (live.since ? ' ' + minutes(live.since) : '');
      return (NAMES[live.agent] || live.agent) + ' · ' + state + ' · in Orca' + (item.orca.agents.length > 1 ? ' · +' + (item.orca.agents.length - 1) + ' more' : '');
    }
    const session = item?.sessions?.[0];
    if (!session) return 'No agent session on record';
    const state = session.state === 'working' ? 'working' : session.state === 'waiting' ? 'waiting for an answer' : 'done ' + minutes(item.lastAt);
    return (NAMES[session.agent] || session.agent) + ' · ' + state;
  };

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
  function take(message) {
    if (message.req !== st.req) return;
    // Agents did something: the thread in view is read again, whatever the list says.
    if (st.sel && (!one() || st.tab === 'thread')) askThread();
    if (message.same) return;
    st.list = message;
    st.tag = message.tag;
    if (st.sel && (one() ? !all().some(item => item.name === st.sel) : !on())) { st.sel = undefined; draw(); }
    drawPill();
    if (!menu.hidden) drawMenu();
    if (one()) { askReview(); askChanges(st.sel); } else if (st.sel) { for (const item of all()) askChanges(item.name); draw(); }
    onChange();
  }

  // --- the top bar -------------------------------------------------------------------------
  function drawPill() {
    pill.hidden = !on();
    if (!on()) { toggleMenu(false); return; }
    const both = (st.list.overlaps || []).length;
    pill.replaceChildren(h('span', {}, 'Worktrees ' + all().length), ...(both ? [h('span', { class: 'bn-wt-pill-over' }, ' · ' + both + ' overlap')] : []),
      ...(st.sel ? [h('span', { class: 'bn-wt-pill-only' }, ' · ' + (one() || 'all together'))] : []));
    pill.setAttribute('aria-label', plural(all().length, 'worktree') + (both ? ', ' + plural(both, 'file') + ' changed in more than one' : '') + (st.sel ? ', showing ' + (one() || 'all of them together') : ''));
  }
  function toggleMenu(open = menu.hidden) {
    menu.hidden = !open;
    pill.setAttribute('aria-expanded', String(open));
    if (!open) return;
    drawMenu();
    placeMenu();
    ask();
    menu.querySelector?.('button')?.focus?.({ preventScroll: true });
  }
  // Under its pill, inside the map.
  function placeMenu() {
    const wrap = menu.parentNode?.getBoundingClientRect?.(), at = pill.getBoundingClientRect?.();
    if (!wrap?.width || !at) return;
    menu.style.left = Math.max(12, Math.min(at.left - wrap.left, wrap.width - menu.offsetWidth - 12)) + 'px';
    menu.style.right = 'auto';
  }
  function drawMenu() {
    const quiet = (st.list?.total || 0) - all().length;
    const row = (name, mark, title, sub, right) => h('button', { type: 'button', class: 'bn-wt-row' + ((st.sel || '') === name ? ' on' : ''), data: { bins: 'worktreeOnly', name }, 'aria-pressed': String((st.sel || '') === name) },
      h('span', { class: 'bn-wt-row-mark', 'aria-hidden': 'true' }, mark),
      h('span', { class: 'bn-wt-row-text' }, h('span', { class: 'bn-wt-row-name' }, title), h('span', { class: 'bn-wt-row-sub' }, sub)), right ? h('span', { class: 'bn-wt-row-over' }, right) : undefined);
    menu.replaceChildren(...[
      row('', undefined, 'The project now', plural(all().length, 'worktree') + ' with work in them'),
      h('p', { class: 'bn-wt-menu-cap' }, 'As it will be with'),
      row(ALL, undefined, 'All of them together', 'Everything they change, and where they meet'),
      ...all().map(item => {
        const both = (st.list.overlaps || []).filter(one => one.worktrees.includes(item.name)).length;
        return row(item.name, agentIcon(agentOf(item)), item.main ? item.name + ' (main checkout)' : item.name,
          [agentWords(item), plural(item.changed, 'file') + ' changed'].join(' · '), both ? both + ' overlap' : undefined);
      }),
      quiet > 0 ? h('p', { class: 'bn-wt-quiet' }, plural(quiet, 'other worktree') + ' with no work this week') : undefined,
    ].filter(Boolean));
  }

  // --- the map: which worktrees change a box ---------------------------------------------------
  const isBox = item => !!item?.part && ['job', 'stage', 'step'].includes(item.kind);
  function marksOf(item) {
    if (!on() || !isBox(item)) return undefined;
    const here = place => place.part === item.part && (item.kind === 'job' || place.stage === item.stage);
    const touches = one => (item.kind === 'step' ? !!item.file && one.files.includes(item.file) : one.stages.some(here));
    const names = shown().filter(touches).map(one => one.name);
    if (!names.length) return undefined;
    const both = overlaps().filter(one => (item.kind === 'step' ? one.file === item.file : one.stages.some(here)));
    const outside = shown().filter(one => (item.kind === 'step' ? one.drift.includes(item.file) : one.outside.some(here))).map(one => one.name);
    return { names, overlap: [...new Set(both.flatMap(one => one.worktrees))], files: both.map(one => one.file), outside };
  }
  // What the picked one changes in this box, once the map has read it.
  const read = (name = one()) => { const facts = name ? st.by.get(name)?.facts : undefined; return facts && !facts.missing ? facts.changes : undefined; };
  const sameStep = (row, item) => row.file === item.file && (row.symbol === item.symbol || String(item.symbol || '').endsWith('.' + row.symbol));
  function rowsOf(item) {
    const loaded = picked().map(name => read(name)).filter(Boolean);
    if (!loaded.length || !isBox(item)) return undefined;
    return loaded.flat().filter(row => (item.kind === 'step' ? sameStep(row, item) : row.part === item.part && (item.kind === 'job' || row.stage === item.stage)));
  }
  const wordsOf = row => st.by.get(row.by)?.words?.[row.key];
  // "Overlap · 3 worktrees", or how many of them git cannot merge: "Won’t merge · 2 of 3 worktrees".
  const overWords = (marks, clash) => (!clash ? 'Overlap · ' + marks.overlap.length + ' worktrees' : 'Won’t merge · ' + (clash.names.length < marks.overlap.length ? clash.names.length + ' of ' : '') + marks.overlap.length + ' worktrees');
  // Two of these that git cannot merge, where the files it could not combine are this box's.
  function clashOf(marks) {
    if (!marks?.overlap.length) return undefined;
    const pairs = (st.list.merges || []).filter(pair => !pair.clean && pair.worktrees.every(name => marks.overlap.includes(name)) && pair.files.some(file => marks.files.includes(file)));
    return pairs.length ? { names: [...new Set(pairs.flatMap(pair => pair.worktrees))], files: [...new Set(pairs.flatMap(pair => pair.files))] } : undefined;
  }
  const behaves = row => !wordsOf(row)?.same;
  // The picked one's boxes stand out the way a compared branch's do; the rest step back.
  function classOf(item) {
    const marks = marksOf(item), over = marks?.overlap.length ? ' bn-wt-overlap' : '';
    if (!st.sel || !on()) return over.trim();
    if (!isBox(item)) return '';
    const rows = rowsOf(item);
    const touched = rows ? rows.length > 0 : !!marks;
    if (!touched) return plannedIn(item).length ? 'bn-wt-planned' : 'br-dim';
    return 'br-mark ' + (rows?.length && rows.every(row => row.added) ? 'br-new' : 'br-changed') + over;
  }
  function badges(item) {
    const marks = marksOf(item);
    const open = (name, cls, words, title) => h('button', { type: 'button', class: 'bn-badge bn-wt-badge ' + cls, data: { bins: 'worktreeOpen', name }, title }, words);
    const clash = clashOf(marks);
    if (st.sel) {
      const rows = rowsOf(item);
      const later = one() ? plannedIn(item).length : 0;
      const soon = later ? h('span', { class: 'bn-badge bn-wt-badge plan', title: 'Its plan says it will change this. It has not yet.' }, item.kind === 'step' ? 'planned' : later + ' planned') : undefined;
      if (!rows?.length && !marks) return soon ? [soon] : [];
      const others = one() ? (marks?.overlap || []).filter(name => name !== st.sel) : [], many = !one() && marks?.overlap.length;
      const fresh = (rows || []).filter(row => row.added).length, edited = (rows || []).length - fresh;
      const count = item.kind === 'step' ? (fresh && !edited ? 'New' : 'Changes') : [edited ? plural(edited, 'step') + (edited === 1 ? ' changes' : ' change') : '', fresh ? fresh + ' new' : ''].filter(Boolean).join(' · ');
      return [
        rows?.length ? h('span', { class: 'bn-badge bn-wt-badge now', title: 'With ' + [...new Set(rows.map(row => row.by))].join(' and ') + '’s work' }, count) : undefined,
        soon,
        others.length ? open(others.length > 1 ? ALL : others[0], 'over', (clash?.names.includes(st.sel) ? 'Won’t merge with ' : 'Also in ') + (others.length > 1 ? others.length + ' others' : others[0]), others.join(' and ') + ' also change ' + marks.files.join(', ') + (clash ? '. Git cannot merge ' + clash.names.join(' and ') + ' there' : '') + ' · show it') : undefined,
        many ? h('span', { class: 'bn-badge bn-wt-badge over', title: marks.overlap.join(' and ') + ' change ' + marks.files.join(', ') + (clash ? '. Git cannot merge ' + clash.names.join(' and ') + ' there.' : '. Git can merge them.') }, overWords(marks, clash)) : undefined,
        marks?.outside.length ? h('span', { class: 'bn-badge bn-wt-badge out', title: 'Its brief did not name this' }, 'outside brief') : undefined,
      ].filter(Boolean);
    }
    if (!marks) return [];
    const first = marks.names[0];
    return [
      marks.overlap.length ? open(ALL, 'over', overWords(marks, clash), marks.overlap.join(' and ') + ' both change ' + marks.files.join(', ') + (clash ? '. Git cannot merge ' + clash.names.join(' and ') + ' there' : '') + ' · show them together')
        : open(first, 'one', marks.names.length > 1 ? marks.names.length + ' worktrees' : first, 'Changed in ' + marks.names.join(', ') + ' · show the map as it will be'),
      marks.outside.length ? open(marks.outside[0], 'out', 'outside brief', marks.outside.join(', ') + ' changed this, and its brief did not name it') : undefined,
    ].filter(Boolean);
  }
  // A step the picked one changes says what it will do, in place of what it does now.
  function gist(item) {
    if (!st.sel || item?.kind !== 'step') return undefined;
    const row = rowsOf(item)?.find(one => wordsOf(one)?.now);
    const words = row && wordsOf(row);
    return words ? { text: words.now, title: (words.was ? 'Now: ' + words.was + '\n' : '') + 'With ' + row.by + ': ' + words.now } : undefined;
  }
  const words = item => {
    const marks = marksOf(item);
    if (st.sel) { const rows = rowsOf(item), who = one() || 'all the worktrees'; return rows?.length ? plural(rows.length, 'change') + ' with ' + who : marks ? 'changed in ' + (one() || marks.names.join(', ')) : one() && plannedIn(item).length ? 'planned in ' + st.sel + ', not started' : ''; }
    return !marks ? '' : [marks.overlap.length ? 'changed in ' + marks.overlap.length + ' worktrees at once: ' + marks.overlap.join(', ') : 'changed in ' + marks.names.join(', '), marks.outside.length ? 'outside the brief' : ''].filter(Boolean).join(', ');
  };
  const legend = () => (!on() ? [] : st.sel ? [h('span', { class: 'bn-wt-key' }, h('i', { class: 'wt' }), 'Changes with ' + (one() || 'their work')), h('span', { class: 'bn-wt-key' }, h('i', { class: 'over' }), one() ? 'Another worktree changes it too' : 'Changed in more than one')]
    : [h('span', { class: 'bn-wt-key' }, h('i', { class: 'wt' }), 'Changed in a worktree'), h('span', { class: 'bn-wt-key' }, h('i', { class: 'over' }), 'Overlap')]);
  const footer = sessions => [on() ? plural(all().length, 'worktree') : undefined, sessions ? plural(sessions, 'past session') : undefined].filter(Boolean).join(' · ');
  // The timeline's streams: where each left the line, which session runs where, what was handed over.
  const river = () => (on() ? { worktrees: all().map(({ name, branch, base, main, sessions, stages, forkedAt, plan }) => ({ name, branch, base, main, sessions, stages, forkedAt, plan })), handoffs: st.list.handoffs || [], only: one(), merges: st.list.merges || [] } : undefined);
  function search(q) {
    const parts = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!parts.length || !on()) return [];
    return all().filter(item => { const text = [item.name, item.branch, item.brief?.task, 'worktree'].filter(Boolean).join(' ').toLowerCase(); return parts.every(part => text.includes(part)); })
      .map(item => ({ kind: 'worktree', title: item.name, where: [item.branch, plural(item.changed, 'file') + ' changed'].filter(Boolean).join(' · '), keys: [...new Set(item.stages.flatMap(place => ['job:' + place.part, 'stage:' + place.stage]))], worktree: item.name }));
  }

  // --- one worktree: the map as it will be, and its card -----------------------------------------
  function open(name) {
    if (name === ALL ? !on() : !all().some(item => item.name === name)) return;
    if (st.sel !== name) { st.review = undefined; st.plan = undefined; st.planKey = ''; st.orca = undefined; st.thread = undefined; st.heard = undefined; st.more.clear(); }
    st.pinned = true;
    st.sel = name;
    if (name === ALL) for (const item of all()) askChanges(item.name);
    else { askReview(); askChanges(name); }
    askThread();
    drawPill();
    draw();
    onChange();
    panel.querySelector?.('#bn-wt-heading')?.focus?.({ preventScroll: true });
    announce('The map shows ' + (project() || 'the project') + ' as it will be with ' + (name === ALL ? 'all the worktrees’ work.' : name + '’s work.'));
  }
  function close() {
    if (!st.sel) return;
    st.sel = undefined;
    drawPill();
    draw();
    onChange();
    announce('The map shows the project as it is now.');
  }
  function askThread() {
    st.threadReq = nextSeq();
    send('map/worktreeThread', { req: st.threadReq, name: st.sel });
  }
  function takeThread(message) {
    if (message.req !== st.threadReq || message.name !== st.sel) return;
    // What was on screen before this answer is not new.
    if (st.thread?.name === st.sel) st.heard = new Set([...(st.heard || []), ...st.thread.messages.map(one => one.id)]);
    st.thread = message.error ? { name: st.sel, error: message.error, messages: [] } : message;
    if (!one() || st.tab === 'thread') draw();
  }
  function askReview() {
    st.reviewReq = nextSeq();
    send('map/worktreeReview', { req: st.reviewReq, name: st.sel });
  }
  function takeReview(message) {
    if (message.req !== st.reviewReq || message.name !== st.sel) return;
    st.review = message;
    // The plan it wrote: which files it names and where they are on the map, asked once per plan.
    const text = message.plan?.text, key = text ? st.sel + ':' + text.length + ':' + text.slice(0, 60) : '';
    if (key && key !== st.planKey) { st.planKey = key; st.planReq = nextSeq(); send('map/worktreePlan', { req: st.planReq, name: st.sel, text }); }
    draw();
  }
  function takePlan(message) {
    if (message.req !== st.planReq || message.name !== st.sel) return;
    st.plan = message;
    draw();
    onChange();
  }
  // What its plan names and it has not touched yet.
  const planSteps = () => (st.plan?.name === st.sel && st.plan.status === 'read' ? st.plan.steps : []);
  function planned() {
    const changed = new Set(all().find(one => one.name === st.sel)?.files || []), rows = read();
    // A function the plan names counts as started once that function changed; a file, once the file did.
    return planSteps().filter(step => (step.symbol && rows ? !rows.some(row => sameStep(row, step)) : !changed.has(step.file)));
  }
  const plannedIn = item => (isBox(item) ? planned().filter(step => (item.kind === 'step' ? step.file === item.file && (!step.symbol || sameStep(step, item)) : step.part === item.part && (item.kind === 'job' || step.stage === item.stage))) : []);
  function askChanges(name) {
    const mine = slot(name);
    mine.factsReq = nextSeq();
    send('map/worktreeChanges', { req: mine.factsReq, name });
  }
  function takeChanges(message) {
    const mine = st.by.get(message.name);
    if (!mine || message.req !== mine.factsReq) return;
    mine.facts = message.status === 'read' ? message : { name: message.name, missing: true };
    // Each row knows whose change it is, for the map with all of them.
    for (const row of mine.facts.changes || []) row.by = message.name;
    mine.words = message.words;
    mine.writes = message.writes || 'done';
    if (mine.writes === 'asked') { mine.wordsReq = nextSeq(); send('map/worktreeWords', { req: mine.wordsReq, name: message.name }); }
    if (!picked().includes(message.name)) return;
    draw();
    onChange();
  }
  function takeWords(message) {
    const mine = st.by.get(message.name);
    if (!mine || message.req !== mine.wordsReq) return;
    mine.writes = message.status === 'written' ? 'done' : message.status === 'untrusted' ? 'untrusted' : 'failed';
    if (message.words) mine.words = message.words;
    if (!picked().includes(message.name)) return;
    draw();
    onChange();
    if (message.words && one()) announce('What ' + st.sel + ' changes is written.');
  }

  // A list with its first rows; the rest behind "N more".
  const ROWS = 8;
  function some(id, rows, draw_, cls = 'bn-wt-list') {
    const cut = st.more.has(id) ? rows : rows.slice(0, ROWS);
    return [h('ul', { class: cls }, cut.map(draw_)),
      rows.length > cut.length ? h('button', { type: 'button', class: 'bn-wt-more', data: { bins: 'worktreeMore', id } }, (rows.length - cut.length) + ' more') : undefined];
  }
  const section = (title, ...body) => h('section', { class: 'bn-wt-sec' }, h('h4', {}, title), ...body.flat().filter(Boolean));
  const none = text => h('p', { class: 'bn-muted' }, text);
  const placeLink = (place, label) => h('button', { type: 'button', class: 'bn-wt-place', data: { bins: 'worktreePlace', part: place.part, stage: place.stage }, title: 'Show it on the map' }, label || place.label);
  const tag = (cls, text, title) => h('span', { class: 'bn-wt-tag ' + cls, title }, text);
  const ARROW = 'M12 5v14m-5-5 5 5 5-5';
  // A step the map has no words for is called by its name, read as words: send_reply, sendReply → Send reply.
  const named = row => { const text = String(row.symbol || '').split('.').pop().replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\W]+/g, ' ').trim().toLowerCase(); return text ? text[0].toUpperCase() + text.slice(1) : 'A step with no name'; };

  function drawBar() {
    bar.hidden = !st.sel;
    if (!st.sel) { bar.replaceChildren(); return; }
    bar.replaceChildren(h('span', { class: 'bn-wt-bar-text' }, (project() || 'The project') + ' · ', h('b', {}, 'as it will be with ' + (one() || 'all ' + all().length))),
      h('button', { type: 'button', class: 'bn-wt-back', data: { bins: 'worktreeOnly', name: '' }, title: 'Show the project as it is now (Esc)' }, 'Back to now'));
  }
  function draw() {
    panel.hidden = !st.sel;
    drawBar();
    dockBranch();
    if (!st.sel) { panel.replaceChildren(); return; }
    if (!one()) { drawAll(); return; }
    const item = all().find(one => one.name === st.sel), review = st.review;
    const facts = review && !review.error ? review : undefined;
    const git = [item?.branch || 'detached', item?.base ? 'left ' + item.base : undefined, item ? plural(item.commits, 'commit') : undefined, item?.uncommitted ? plural(item.uncommitted, 'file') + ' not committed' : undefined];
    const head = h('div', { class: 'bn-asset-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'As it will be with'), h('h3', { id: 'bn-wt-heading', tabindex: '-1' }, st.sel),
        h('p', { class: 'bn-wt-agent' }, agentIcon(agentOf(item)), h('span', {}, agentWords(item))),
        h('p', { class: 'bn-wt-sub' }, git.filter(Boolean).join(' · '))),
      h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'worktreeClose' }, 'aria-label': 'Back to the project as it is now', title: 'Back to now (Esc)' }, '×')));
    if (review?.error) { panel.replaceChildren(head, h('p', { class: 'bn-muted', role: 'status' }, review.error)); return; }
    const session = item?.sessions?.[0];
    const go = h('div', { class: 'bn-wt-go' },
      item?.orca ? h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'worktreeOrca', name: st.sel }, disabled: !!st.orca?.asking, title: 'Bring this worktree and its agent to the front in Orca' }, 'Open in Orca') : undefined,
      session ? h('button', { type: 'button', class: 'bn-btn sm', data: { bins: 'sessionOpen', id: session.id, agent: session.agent, title: item.brief?.task || '' }, title: 'What it did, step by step' }, 'Open its session') : undefined,
      st.orca?.notice ? h('span', { class: 'bn-muted', role: 'status' }, st.orca.notice) : undefined);
    panel.replaceChildren(...[head, go, tabs([['thread', 'Thread'], ['changes', 'Changes']]),
      ...(st.tab === 'thread' ? [threadPart()] : [planPart(facts?.plan || item?.plan), changesPart(facts), factsPart(facts)])].filter(Boolean));
    stay();
  }
  // The card's two sides. The thread is what was said and done; the other is what it adds up to.
  const tabs = list => h('div', { class: 'bn-wt-tabs', role: 'tablist' }, list.map(([id, label]) => h('button', { type: 'button', role: 'tab', class: 'bn-wt-tab' + (st.tab === id ? ' on' : ''), 'aria-selected': String(st.tab === id), data: { bins: 'worktreeTab', tab: id } }, label)));
  // The thread stays at its newest message unless you scrolled up to read.
  panel.addEventListener?.('scroll', () => { if (st.tab === 'thread') st.pinned = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 48; });
  function stay() { if (one() && st.tab === 'thread' && st.pinned && panel.scrollHeight) panel.scrollTop = panel.scrollHeight; }
  const clock = ms => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const dayOf = ms => {
    const at = new Date(ms), now = new Date();
    const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(at.getFullYear(), at.getMonth(), at.getDate())) / 86400000);
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  };
  const SAID = new Set(['asked', 'said', 'brief', 'mail']);
  const MARK = { ok: 'M5 12.5l4.5 4.5L19 7.5', bad: 'M7 7l10 10M17 7L7 17', none: 'M12 11.5a.5.5 0 1 0 0 1 .5.5 0 0 0 0-1' };
  // Words someone wrote are a bubble (yours on the right); what happened is a line between them.
  function messageRow(message) {
    const fresh = st.heard && !st.heard.has(message.id) ? ' new' : '';
    const where = st.sel === ALL ? h('span', { class: 'bn-wt-msg-in' }, ' · ' + message.worktree) : undefined;
    const time = message.at ? h('time', { class: 'bn-wt-msg-time', title: new Date(message.at).toLocaleString() }, clock(message.at)) : undefined;
    if (SAID.has(message.kind)) {
      const mine = message.from === 'you';
      return h('li', { class: 'bn-wt-msg ' + (mine ? 'out' : 'in') + fresh },
        mine ? undefined : h('span', { class: 'bn-wt-msg-who', 'aria-hidden': 'true' }, agentIcon(message.from)),
        h('div', { class: 'bn-wt-bubble' },
          h('div', { class: 'bn-wt-msg-head' }, h('b', {}, message.fromName), message.toName ? h('span', {}, ' to ' + message.toName) : undefined, where, message.note ? tag('', message.note) : undefined, time),
          h('p', {}, message.text)));
    }
    return h('li', { class: 'bn-wt-did' + (message.tone ? ' ' + message.tone : '') + fresh },
      h('span', { class: 'bn-wt-did-mark', 'aria-hidden': 'true' }, icon(MARK[message.tone] || MARK.none, 12)),
      h('span', { class: 'bn-wt-did-text' }, h('b', {}, message.fromName), ' ' + message.text.charAt(0).toLowerCase() + message.text.slice(1), message.note ? h('span', { class: 'bn-wt-did-note' }, ' · ' + message.note) : undefined, where),
      time);
  }
  function threadPart() {
    const thread = st.thread?.name === st.sel ? st.thread : undefined;
    if (!thread) return h('p', { class: 'bn-muted', role: 'status' }, 'Reading what was said and done…');
    if (thread.error) return h('p', { class: 'bn-muted', role: 'status' }, thread.error);
    const rows = thread.earlier ? [h('li', { class: 'bn-wt-day' }, plural(thread.earlier, 'earlier message') + ' not shown')] : [];
    let day = '';
    for (const message of thread.messages) {
      const label = message.at ? dayOf(message.at) : '';
      if (label && label !== day) { day = label; rows.push(h('li', { class: 'bn-wt-day' }, label)); }
      rows.push(messageRow(message));
    }
    // At it right now: the last line of the thread, as someone typing is in a messenger.
    for (const live of thread.live || [])
      rows.push(h('li', { class: 'bn-wt-msg in live' }, h('span', { class: 'bn-wt-msg-who', 'aria-hidden': 'true' }, agentIcon(live.agent)),
        h('div', { class: 'bn-wt-bubble' }, live.state === 'working' ? h('span', { class: 'bn-wt-typing', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')) : undefined,
          h('span', { class: 'bn-wt-live-words' }, (NAMES[live.agent] || live.agent) + (live.state === 'waiting' ? ' is waiting for an answer' : ' is working') + (st.sel === ALL ? ' in ' + live.worktree : '')))));
    if (!rows.length) return none(st.sel === ALL ? 'Nothing on record yet: no agent session, brief or message in these worktrees.' : 'Nothing on record yet: no agent session, brief or message for this worktree.');
    return h('ol', { class: 'bn-wt-thread', role: 'log', 'aria-label': 'What was said and done, oldest first' }, rows);
  }
  // The agent's own task list, by its own account: what is done, the step it is on, what is left.
  function planPart(plan) {
    if (!plan) return undefined;
    const steps = plan.steps || [];
    if (!steps.length) return section('Its plan', h('p', { class: 'bn-muted' }, 'It wrote a plan and keeps no task list, so how far it is is not on record.'));
    const done = steps.filter(step => step.status === 'done');
    // Many done steps fold into one line; the step it is on and what is left always show.
    const fold = done.length > 3 && !st.more.has('plan');
    const rows = fold ? steps.filter(step => step.status !== 'done') : steps;
    const said = { done: 'Done', now: 'Now', left: 'Left' };
    return h('section', { class: 'bn-wt-sec' }, h('h4', {}, 'Its plan', h('span', { class: 'bn-wt-count' }, done.length + ' of ' + (steps.length + (plan.more || 0)) + ' done')),
      fold ? h('button', { type: 'button', class: 'bn-wt-more', data: { bins: 'worktreeMore', id: 'plan' } }, plural(done.length, 'step') + ' done') : undefined,
      h('ol', { class: 'bn-wt-plan' }, rows.map(step => h('li', { class: step.status }, h('span', { class: 'bn-wt-plan-mark', 'aria-hidden': 'true' }), h('span', { class: 'bn-wt-plan-text' }, h('span', { class: 'bn-wt-sr' }, said[step.status] + ': '), step.text)))),
      plan.more ? h('p', { class: 'bn-muted' }, plural(plan.more, 'more step') + ' in its list.') : undefined);
  }
  // What a step did and what it does with this work; before the words are there, the map's own words.
  function changeRow(row) {
    const said = wordsOf(row), outside = st.review?.drift?.some(one => one.file === row.file);
    return h('li', { class: 'bn-wt-change' },
      h('div', { class: 'bn-wt-change-top' },
        row.part ? placeLink({ part: row.part, stage: row.stage }, row.partName + ' › ' + row.stageName) : h('span', { class: 'bn-muted' }, 'Not on the map'),
        row.added ? tag('new', 'New step') : undefined,
        row.ai?.length ? tag('ai', 'AI', (row.ai[0].how === 'makes' ? 'It asks an AI model: ' : 'It feeds what an AI call is told: ') + row.ai.map(one => one.words || one.models.join(', ') || 'an AI call').join('; ')) : undefined,
        outside && st.review?.brief ? tag('out', 'outside brief', 'Its brief did not name this file') : undefined,
        planSteps().length && !planSteps().some(step => step.file === row.file) ? tag('out', 'not in its plan', 'The plan it wrote does not name this file') : undefined),
      said?.now ? [said.was ? h('p', { class: 'bn-wt-was' }, said.was) : undefined, said.was ? h('span', { class: 'bn-wt-becomes', 'aria-label': 'becomes' }, icon(ARROW, 12)) : undefined, h('p', { class: 'bn-wt-now' }, said.now)]
        : h('p', { class: 'bn-wt-now plain' }, row.words || named(row), h('span', { class: 'bn-wt-state' }, row.added ? 'new' : 'changed')));
  }
  function changesPart(facts) {
    const rows = read();
    if (!rows) {
      // The map could not read it (no map of this project yet): the changed functions, as core lists them.
      if (!cur()?.facts?.missing || !facts) return section('What changes', h('p', { class: 'bn-muted', role: 'status' }, 'Reading what it changes…'));
      const list = [...facts.changed, ...facts.files.map(file => ({ file: file.path, whole: { A: 'new file', D: 'deleted', R: 'renamed' }[file.status] || 'changed' }))];
      return section('What changes', list.length ? some('changed', list, one => h('li', { class: 'bn-wt-change' },
        h('div', { class: 'bn-wt-change-top' }, one.place ? placeLink(one.place) : h('span', { class: 'bn-muted' }, one.file)),
        h('p', { class: 'bn-wt-now plain' }, one.what || one.name || one.file, h('span', { class: 'bn-wt-state' }, one.whole || one.state))), 'bn-wt-changes') : none('Nothing changed against its base.'));
    }
    const real = rows.filter(behaves), tidied = rows.length - real.length, later = planned();
    const writes = cur()?.writes;
    const status = writes === 'asked' ? h('p', { class: 'bn-muted bn-wt-writing', role: 'status' }, 'Putting each change in plain words…')
      : writes === 'untrusted' ? h('p', { class: 'bn-muted' }, 'Trust this folder to have each change put in plain words.')
      : writes === 'failed' ? h('p', { class: 'bn-muted' }, 'Your AI CLI did not answer, so the changes are not put in words yet. Each step is listed as the map knows it.') : undefined;
    const others = (facts?.files || []).length;
    return section('What changes', status,
      real.length ? some('changed', real, changeRow, 'bn-wt-changes') : none(rows.length ? 'Nothing behaves differently.' : 'No function changed against its base.'),
      tidied ? h('p', { class: 'bn-muted' }, plural(tidied, 'more step') + (tidied === 1 ? ' was' : ' were') + ' only tidied and ' + (tidied === 1 ? 'behaves' : 'behave') + ' the same.') : undefined,
      others ? h('p', { class: 'bn-muted' }, plural(others, 'other file') + ' changed with no function in ' + (others === 1 ? 'it' : 'them') + ': ' + facts.files.slice(0, 4).map(file => file.path).join(', ') + (others > 4 ? ' +' + (others - 4) + ' more' : '') + '.') : undefined,
      real.some(row => wordsOf(row)?.now) ? h('p', { class: 'bn-wt-by' }, 'Words by your AI CLI’s quick model, from the code.') : undefined,
      later.length ? [h('h5', {}, 'Planned, not started'), some('planned', later, step => h('li', { class: 'bn-wt-change planned' },
        h('div', { class: 'bn-wt-change-top' }, step.part ? placeLink({ part: step.part, stage: step.stage }, step.partName + ' › ' + step.stageName) : h('span', { class: 'bn-muted' }, step.newFile ? 'A new file' : 'Not on the map')),
        h('p', { class: 'bn-wt-now plain' }, step.title)), 'bn-wt-changes'), h('p', { class: 'bn-wt-by' }, 'From the plan it wrote, read by your AI CLI’s quick model.')] : undefined);
  }
  function factsPart(facts) {
    if (!facts) return section('Facts', h('p', { class: 'bn-muted', role: 'status' }, 'Reading its sessions…'));
    const session = facts.sessions[0], tests = session?.tests, mine = all().find(item => item.name === st.sel);
    // Git's answer for this file: whether the picked one and the others that change it merge.
    const fitWords = over => {
      const pairs = (st.list.merges || []).filter(pair => pair.worktrees.includes(st.sel) && over.with.some(item => pair.worktrees.includes(item.name)));
      if (!pairs.length) return undefined;
      const no = pairs.filter(pair => !pair.clean && pair.files.includes(over.file)).map(pair => pair.worktrees.find(name => name !== st.sel));
      return h('span', { class: no.length ? 'hit' : 'bn-muted' }, no.length ? '. Git cannot merge it with ' + no.join(' or ') + ' here.' : '. Git can merge them.');
    };
    const fact = (key, ...value) => h('div', { class: 'bn-wt-fact' }, h('dt', {}, key), h('dd', {}, ...value.flat().filter(Boolean)));
    const other = name => h('button', { type: 'button', class: 'bn-wt-place', data: { bins: 'worktreeOpen', name }, title: 'Show the map as it will be with ' + name }, name);
    return section('Facts', h('dl', { class: 'bn-wt-facts' },
      fact('Tests', tests ? h('span', { class: tests.exit ? 'bad' : '' }, (tests.exit ? 'Failed (exit ' + tests.exit + ')' : 'Passed') + ': ' + tests.cmd + '.' + (tests.editedAfter ? ' It edited after that.' : ''))
        : session?.untested ? 'It edited files and ran no tests.' : 'No test run on record.'),
      facts.overlaps.length ? fact('Overlap', some('overlap', facts.overlaps, over => h('li', {}, ...over.with.flatMap((item, index) => [index ? ', ' : '', other(item.name)]), ' ' + (over.with.length > 1 ? 'change ' : 'changes ') + over.file + ' too',
        over.places[0] ? [' · ', placeLink(over.places[0])] : undefined, fitWords(over)))) : fact('Overlap', 'No other worktree changes the same files.'),
      landWords(mine?.lands) ? fact('Merging', h('span', { class: mine.lands.clean ? '' : 'hit' }, landWords(mine.lands))) : undefined,
      facts.brief ? fact('Its brief', facts.drift.length ? some('drift', facts.drift, one => h('li', {}, 'Outside it: ' + one.file, one.places[0] ? [' · ', placeLink(one.places[0])] : undefined)) : 'Every change is inside it.') : undefined,
      ...(session?.problems || []).filter(problem => !(tests?.exit && problem.includes(tests.cmd))).slice(0, 4).map(problem => fact('Its log', h('span', { class: 'bad' }, problem)))));
  }

  // Whether its work still goes into the branch it left, as git says.
  const landWords = lands => (!lands ? '' : !lands.clean ? 'No longer merges into ' + lands.base + ': git cannot combine ' + lands.files.join(', ') + '.'
    : lands.behind ? lands.base + ' has moved on by ' + plural(lands.behind, 'commit') + '. Its work still merges.' : 'Merges into ' + lands.base + '.');
  // All of them together: who is at work, whether their work fits together, and the steps two change.
  function drawAll() {
    const list = all(), pairs = st.list.merges, overs = st.list.overlaps || [];
    const head = h('div', { class: 'bn-asset-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'As it will be with'), h('h3', { id: 'bn-wt-heading', tabindex: '-1' }, 'All ' + list.length + ' worktrees'),
        h('p', { class: 'bn-wt-sub' }, 'Nothing is merged yet.')),
      h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'worktreeClose' }, 'aria-label': 'Back to the project as it is now', title: 'Back to now (Esc)' }, '×')));
    // Who is at work: one row each, with how far its own plan is; a click shows the map with its work.
    const roster = h('ul', { class: 'bn-wt-list bn-wt-roster', 'aria-label': 'Who is at work' }, list.map(item => {
      const steps = item.plan?.steps || [], behind = item.lands && (item.lands.behind || !item.lands.clean) ? landWords(item.lands) : '';
      return h('li', {}, h('button', { type: 'button', class: 'bn-wt-row', data: { bins: 'worktreeOpen', name: item.name }, title: 'Show the map as it will be with ' + item.name },
        h('span', { class: 'bn-wt-row-mark', 'aria-hidden': 'true' }, agentIcon(agentOf(item))),
        h('span', { class: 'bn-wt-row-text' }, h('span', { class: 'bn-wt-row-name' }, item.name), h('span', { class: 'bn-wt-row-sub' }, agentWords(item)),
          behind ? h('span', { class: 'bn-wt-row-sub' + (item.lands.clean ? '' : ' hit') }, behind) : undefined),
        steps.length ? h('span', { class: 'bn-wt-row-over plain' }, steps.filter(step => step.status === 'done').length + ' of ' + (steps.length + (item.plan.more || 0)) + ' done') : undefined));
    }));
    // Where two of them collide. A step both change: what it does today, and what each makes it do.
    const rows = list.flatMap(item => read(item.name) || []).filter(behaves), steps = new Map();
    for (const row of rows) steps.set(row.file + '#' + row.symbol, [...(steps.get(row.file + '#' + row.symbol) || []), row]);
    const shared = [...steps.values()].filter(group => new Set(group.map(row => row.by)).size > 1);
    const blocked = (names, file) => (pairs || []).find(pair => !pair.clean && pair.worktrees.every(name => names.includes(name)) && (!file || pair.files.includes(file)));
    const side = (name, words_) => h('button', { type: 'button', class: 'bn-wt-side', data: { bins: 'worktreeOpen', name }, title: 'Show the map as it will be with ' + name },
      h('span', { class: 'bn-wt-side-who' }, agentIcon(agentOf(list.find(item => item.name === name))), h('b', {}, name)), words_ ? h('span', { class: 'bn-wt-side-now' }, words_) : undefined);
    const verdict = (pair, names) => (pair ? h('p', { class: 'bn-wt-clash-git hit' }, 'Git can’t combine ' + (names.length > 2 ? pair.worktrees.join(' and ') : 'the two') + ' as they are.')
      : pairs ? h('p', { class: 'bn-wt-clash-git' }, 'Git can merge these changes.') : undefined);
    const covered = new Set();
    const clashes = shared.map(group => {
      const first = group[0], names = [...new Set(group.map(row => row.by))], pair = blocked(names, first.file);
      const was = group.map(row => wordsOf(row)?.was).find(Boolean) || first.words;
      if (pair) covered.add(pair);
      return h('section', { class: 'bn-wt-clash' },
        h('h4', {}, names.length + ' agents change the same step', first.part ? placeLink({ part: first.part, stage: first.stage }, first.partName + ' › ' + first.stageName) : undefined),
        was ? h('p', { class: 'bn-wt-clash-was' }, h('span', { class: 'bn-wt-clash-k' }, 'Today'), was) : undefined,
        h('div', { class: 'bn-wt-sides' }, names.map(name => { const row = group.find(one => one.by === name); return side(name, wordsOf(row)?.now || row.words || named(row)); })),
        verdict(pair, names));
    });
    // Two whose changes git can't combine, where no one step is known to be theirs both.
    for (const pair of (pairs || []).filter(one => !one.clean && !covered.has(one))) {
      const at = overs.find(over => over.file === pair.files[0])?.stages[0];
      clashes.push(h('section', { class: 'bn-wt-clash' },
        h('h4', {}, '2 agents change the same file', at ? placeLink(at, 'Show where') : undefined),
        h('p', { class: 'bn-wt-clash-was' }, pair.files.join(', ')),
        h('div', { class: 'bn-wt-sides' }, pair.worktrees.map(name => side(name))), verdict(pair, pair.worktrees)));
    }
    const waiting = overs.length > 0 && list.some(item => !st.by.get(item.name)?.facts);
    const quiet = clashes.length ? undefined
      : waiting ? h('p', { class: 'bn-muted', role: 'status' }, 'Reading what each changes…')
      : !overs.length ? h('p', { class: 'bn-muted' }, 'Their work doesn’t collide: no two change the same file.')
      : pairs ? h('p', { class: 'bn-muted' }, 'They change ' + plural(overs.length, 'file') + ' in common, in different places. Git can merge all of it.')
      : h('p', { class: 'bn-muted' }, 'They change ' + plural(overs.length, 'file') + ' in common. Git could not say whether that merges (it takes git 2.38 or newer).');
    panel.replaceChildren(...[head, roster, ...clashes, quiet, h('h4', { class: 'bn-wt-thread-cap' }, 'What was said and done'), threadPart()].filter(Boolean));
  }

  // The map's clicks: true when one was this part's.
  function act(what, target) {
    const { name } = target.dataset;
    if (what === 'worktreeMenu') { toggleMenu(); return true; }
    if (what === 'worktreeOnly') { toggleMenu(false); if (name) open(name); else close(); return true; }
    // The same one again: back to now.
    if (what === 'worktreeOpen' && name) { if (name === st.sel && target.classList?.contains?.('bn-tl-wtlabel')) close(); else open(name); return true; }
    if (what === 'worktreeClose') { close(); return true; }
    if (what === 'worktreeTab') { st.tab = target.dataset.tab === 'changes' ? 'changes' : 'thread'; st.pinned = true; if (st.tab === 'thread') askThread(); draw(); return true; }
    if (what === 'worktreeMore') { st.more.add(target.dataset.id); draw(); return true; }
    if (what === 'worktreeOrca' && name) { st.orca = { asking: nextSeq() }; send('map/worktreeOrca', { req: st.orca.asking, name }); draw(); return true; }
    if (what === 'worktreePlace') { void goPath(['job:' + target.dataset.part, 'stage:' + target.dataset.stage]); return true; }
    return false;
  }
  function receive(kind, message) {
    if (kind === 'worktrees') take(message);
    else if (kind === 'worktreeReview') takeReview(message);
    else if (kind === 'worktreeChanges') takeChanges(message);
    else if (kind === 'worktreeWords') takeWords(message);
    else if (kind === 'worktreePlan') takePlan(message);
    else if (kind === 'worktreeThread') takeThread(message);
    else if (kind === 'worktreeOrca') { if (message.req === st.orca?.asking) { st.orca = { notice: message.notice }; draw(); announce(message.notice); } }
    else return false;
    return true;
  }
  return { panel, menu, pill, bar, act, ask, badges, classOf, close, footer, gist, isOpen: () => !!st.sel, legend, menuOpen: () => !menu.hidden, on, open, receive, refresh, river, search, toggleMenu, words };
}

const BINS_WORKTREES_STYLE = `
.st-bins .bn-wt-pill { white-space: nowrap; border-color: var(--bn-hair); }
.st-bins .bn-wt-pill[hidden], .st-bins .bn-wt-menu[hidden], .st-bins .bn-wt-bar[hidden] { display: none; }
.st-bins .bn-wt-pill[aria-expanded="true"] { border-color: var(--bn-link); }
.st-bins .bn-wt-pill-over { color: var(--av-amber); }
.st-bins .bn-wt-pill-only { color: var(--bn-link); }
.st-bins .bn-wt-menu { position: absolute; right: 12px; top: 6px; z-index: 50; box-sizing: border-box; width: min(400px, calc(100% - 24px)); max-height: calc(100% - var(--tl-river, 0px) - 12px); overflow: auto; padding: 6px; display: grid; gap: 2px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-surface); box-shadow: 0 12px 32px rgba(0, 0, 0, .28); }
.st-bins .bn-wt-row { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; align-items: center; gap: 10px; min-height: 40px; padding: 6px 10px; border-radius: 6px; font-size: 12.5px; }
.st-bins .bn-wt-row:hover { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); }
.st-bins .bn-wt-row.on { background: var(--bn-here-bg); }
.st-bins :is(.bn-wt-row, .bn-wt-place, .bn-wt-more):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; border-radius: 4px; }
.st-bins .bn-wt-row-mark { display: grid; place-items: center; }
.st-bins .bn-wt-row-mark .bn-av-icon, .st-bins .bn-wt-agent .bn-av-icon { width: 18px; height: 18px; }
.st-bins .bn-wt-row-text { display: grid; gap: 1px; min-width: 0; }
.st-bins .bn-wt-row-name { font-weight: 600; color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-wt-row-sub { font-size: 11.5px; color: var(--bn-muted); overflow-wrap: anywhere; }
.st-bins .bn-wt-row-over { font-size: 11.5px; color: var(--av-amber); white-space: nowrap; }
.st-bins .bn-wt-menu-cap, .st-bins .bn-wt-quiet { margin: 6px 10px 2px; font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-wt-quiet { margin-bottom: 6px; }
.st-bins .bn-badge.bn-wt-badge { box-sizing: border-box; max-width: 190px; overflow: hidden; text-overflow: ellipsis; font: 600 10.5px/1.1 inherit; font-size: 10.5px; border-radius: 999px; padding: 3px 8px; color: var(--bn-link); border-color: color-mix(in srgb, var(--bn-link) 55%, transparent); background: color-mix(in srgb, var(--bn-link) 10%, transparent); }
.st-bins button.bn-badge.bn-wt-badge { cursor: pointer; }
.st-bins .bn-badge.bn-wt-badge.now { color: var(--br-changed-c, var(--bn-link)); border-color: color-mix(in srgb, var(--br-changed-c, var(--bn-link)) 55%, transparent); background: transparent; }
.st-bins .bn-badge.bn-wt-badge.over { color: var(--av-amber); border-color: color-mix(in srgb, var(--av-amber) 60%, transparent); background: color-mix(in srgb, var(--av-amber) 12%, transparent); }
.st-bins .bn-badge.bn-wt-badge.out { color: var(--bn-muted); border-color: var(--bn-border); border-style: dashed; background: transparent; }
.st-bins .bn-badge.bn-wt-badge:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-bin.bn-wt-overlap { border-color: var(--av-amber); box-shadow: 0 0 0 1px color-mix(in srgb, var(--av-amber) 40%, transparent); }
/* A step's box shows only its name; with a worktree picked it also says what the step will do. */
.st-bins .bn-bin .bn-gist.bn-wt-will, .st-bins .bn-bin.step:not(.bn-container) > .bn-gist.bn-wt-will { display: -webkit-box; color: var(--bn-ink); }
.st-bins .bn-canvas-key i.wt { width: 9px; height: 7px; border-radius: 4px; border: 1px solid var(--bn-link); background: color-mix(in srgb, var(--bn-link) 20%, transparent); }
.st-bins .bn-canvas-key i.over { width: 9px; height: 7px; border-radius: 2px; border: 1px solid var(--av-amber); }
/* Where the map's caption is while one is picked: the same small line, so it covers no box. */
.st-bins .bn-wt-bar { position: absolute; left: 16px; top: 6px; z-index: 4; box-sizing: border-box; max-width: calc(100% - var(--br-panel) - 32px); min-height: 24px; display: flex; align-items: center; gap: 12px; padding: 0 6px; border-radius: 6px; background: var(--bn-page); }
.st-bins .bn-wt-bar-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 500 10.5px/1 var(--bn-mono); letter-spacing: .14em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-wt-bar-text b { font-weight: 600; color: var(--av-cyan); }
.st-bins .bn-wt-back { all: unset; flex: none; cursor: pointer; min-height: 24px; display: inline-flex; align-items: center; font-size: 11.5px; color: var(--bn-link); white-space: nowrap; }
.st-bins .bn-wt-back:hover { text-decoration: underline; }
.st-bins .bn-wt-back:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 4px; }
.st-bins:has(.bn-wt-bar:not([hidden])) .bn-tl-cap { visibility: hidden; }
/* The card: flat sections under hairlines, no boxes inside boxes. */
.st-bins .bn-wt-panel { z-index: 29; display: flex; flex-direction: column; gap: 0; }
.st-bins .bn-wt-panel[hidden] { display: none; }
.st-bins .bn-wt-panel h3 { margin: 0; outline: none; overflow-wrap: anywhere; }
.st-bins .bn-wt-panel p { margin: 0; overflow-wrap: anywhere; }
.st-bins .bn-wt-agent { display: flex; align-items: center; gap: 8px; margin-top: 6px; font-size: 12.5px; color: var(--bn-ink); }
.st-bins .bn-wt-sub { margin-top: 2px; font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-wt-sec { display: grid; gap: 8px; padding: 12px 0; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-wt-sec h4 { margin: 0; font-size: 11.5px; font-weight: 600; color: var(--bn-muted); }
.st-bins .bn-wt-go { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 0 0 10px; font-size: 11.5px; }
/* The card's two sides, and the thread: bubbles for words, lines for what happened. */
.st-bins .bn-wt-tabs { display: flex; gap: 2px; padding: 2px; margin: 0 0 10px; border: 1px solid var(--bn-hair); border-radius: 8px; background: var(--bn-page); position: sticky; top: -12px; z-index: 2; }
.st-bins .bn-wt-tab { all: unset; box-sizing: border-box; flex: 1; min-height: 26px; display: grid; place-items: center; cursor: pointer; border-radius: 6px; font-size: 12px; font-weight: 600; color: var(--bn-muted); }
.st-bins .bn-wt-tab:hover { color: var(--bn-ink); }
.st-bins .bn-wt-tab.on { background: var(--bn-surface); color: var(--bn-ink); box-shadow: 0 0 0 1px var(--bn-border); }
.st-bins .bn-wt-tab:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-wt-thread { list-style: none; margin: 0; padding: 0 0 4px; display: flex; flex-direction: column; gap: 8px; font-size: 12.5px; }
.st-bins .bn-wt-day { align-self: center; padding: 2px 0; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-wt-msg { display: flex; align-items: flex-end; gap: 6px; max-width: 94%; }
.st-bins .bn-wt-msg.out { align-self: flex-end; }
.st-bins .bn-wt-msg-who { flex: none; width: 20px; display: grid; place-items: center; padding-bottom: 4px; }
.st-bins .bn-wt-msg-who .bn-av-icon { width: 18px; height: 18px; }
.st-bins .bn-wt-bubble { min-width: 0; padding: 7px 10px 8px; border-radius: 12px 12px 12px 4px; background: var(--bn-page); border: 1px solid var(--bn-hair); }
.st-bins .bn-wt-msg.out .bn-wt-bubble { border-radius: 12px 12px 4px 12px; background: color-mix(in srgb, var(--bn-link) 14%, var(--bn-surface)); border-color: color-mix(in srgb, var(--bn-link) 30%, var(--bn-hair)); }
.st-bins .bn-wt-msg-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 6px; font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-wt-msg-head b { font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-msg-time { margin-left: auto; padding-left: 8px; font-size: 10.5px; color: var(--bn-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.st-bins .bn-wt-bubble p { margin: 2px 0 0; line-height: 1.45; color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-wt-did { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 6px; align-items: baseline; padding: 0 2px; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-did b { font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-did-mark { display: grid; place-items: center; align-self: center; }
.st-bins .bn-wt-did.ok .bn-wt-did-mark { color: var(--bn-add); }
.st-bins .bn-wt-did.bad .bn-wt-did-mark, .st-bins .bn-wt-did.bad .bn-wt-did-text { color: var(--bn-danger); }
.st-bins .bn-wt-did.bad b { color: var(--bn-danger); }
.st-bins .bn-wt-did-text { overflow-wrap: anywhere; }
.st-bins .bn-wt-did-note { font-family: var(--bn-mono); font-size: 11px; }
.st-bins .bn-wt-msg.live .bn-wt-bubble { display: flex; align-items: center; gap: 8px; color: var(--bn-muted); }
.st-bins .bn-wt-typing { display: inline-flex; gap: 3px; }
.st-bins .bn-wt-typing i { width: 5px; height: 5px; border-radius: 50%; background: var(--bn-muted); }
@media (prefers-reduced-motion: no-preference) {
  .st-bins .bn-wt-typing i { animation: bn-wt-type 1.2s ease-in-out infinite; }
  .st-bins .bn-wt-typing i:nth-child(2) { animation-delay: .15s; }
  .st-bins .bn-wt-typing i:nth-child(3) { animation-delay: .3s; }
  .st-bins :is(.bn-wt-msg, .bn-wt-did).new { animation: bn-wt-in .28s ease-out; }
}
@keyframes bn-wt-type { 0%, 60%, 100% { opacity: .35; transform: none; } 30% { opacity: 1; transform: translateY(-2px); } }
@keyframes bn-wt-in { from { opacity: 0; transform: translateY(6px); } }
.st-bins .bn-wt-go:empty { display: none; }
.st-bins :is(.bn-wt-list, .bn-wt-changes) { list-style: none; margin: 0; padding: 0; display: grid; font-size: 12.5px; }
.st-bins .bn-wt-list { gap: 4px; }
.st-bins .bn-wt-change { display: grid; gap: 3px; padding: 10px 0; border-top: 1px solid var(--bn-hair); min-width: 0; }
.st-bins .bn-wt-change:first-child { border-top: 0; padding-top: 2px; }
.st-bins .bn-wt-change-top { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 11.5px; }
.st-bins .bn-wt-was { color: var(--bn-muted); font-size: 12.5px; line-height: 1.45; }
.st-bins .bn-wt-becomes { display: flex; color: var(--bn-faint, var(--bn-muted)); }
.st-bins .bn-wt-now { color: var(--bn-ink); font-size: 13px; line-height: 1.45; font-weight: 500; }
.st-bins .bn-wt-now.plain { font-weight: 400; }
.st-bins .bn-wt-state { margin-left: 8px; font-size: 11px; font-weight: 400; color: var(--bn-muted); }
.st-bins .bn-wt-tag { font-size: 10.5px; font-weight: 600; line-height: 1.5; padding: 0 6px; border: 1px solid var(--bn-border); border-radius: 4px; color: var(--bn-muted); white-space: nowrap; }
.st-bins .bn-wt-tag.new { color: var(--bn-add); border-color: color-mix(in srgb, var(--bn-add) 45%, transparent); }
.st-bins .bn-wt-tag.ai { color: var(--bn-link); border-color: color-mix(in srgb, var(--bn-link) 45%, transparent); }
.st-bins .bn-wt-tag.out { border-style: dashed; }
.st-bins .bn-wt-by { font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-wt-sec h4 { display: flex; justify-content: space-between; gap: 8px; }
.st-bins .bn-wt-sec h5 { margin: 6px 0 0; font-size: 11.5px; font-weight: 600; color: var(--bn-muted); }
.st-bins .bn-wt-count { font-weight: 400; font-variant-numeric: tabular-nums; }
.st-bins .bn-wt-plan { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; font-size: 12.5px; }
.st-bins .bn-wt-plan li { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 8px; align-items: baseline; color: var(--bn-muted); }
.st-bins .bn-wt-plan li.now { color: var(--bn-ink); font-weight: 600; }
.st-bins .bn-wt-plan li.done { color: var(--bn-ink); }
.st-bins .bn-wt-plan-mark { box-sizing: border-box; width: 9px; height: 9px; border-radius: 50%; border: 1.5px solid var(--bn-muted); justify-self: center; transform: translateY(1px); }
.st-bins .bn-wt-plan li.done .bn-wt-plan-mark { background: var(--bn-muted); }
.st-bins .bn-wt-plan li.now .bn-wt-plan-mark { border-color: var(--av-cyan); box-shadow: 0 0 0 3px color-mix(in srgb, var(--av-cyan) 22%, transparent); }
.st-bins .bn-wt-plan-text { overflow-wrap: anywhere; }
.st-bins .bn-wt-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.st-bins .bn-bin.bn-wt-planned { border-style: dashed; border-color: color-mix(in srgb, var(--bn-link) 60%, var(--bn-border)); }
.st-bins .bn-badge.bn-wt-badge.plan { color: var(--bn-link); border-style: dashed; background: transparent; }
.st-bins .bn-wt-facts { margin: 0; display: grid; gap: 8px; font-size: 12.5px; }
.st-bins .bn-wt-fact { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 10px; }
.st-bins .bn-wt-fact dt { color: var(--bn-muted); }
.st-bins .bn-wt-fact dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.st-bins .bn-wt-fact .bad { color: var(--bn-danger); }
.st-bins .bn-wt-panel .hit { color: var(--av-amber); }
.st-bins .bn-wt-row-over.plain { color: var(--bn-muted); font-variant-numeric: tabular-nums; }
.st-bins .bn-wt-panel .bn-wt-row { width: 100%; padding: 6px 4px; }
.st-bins .bn-wt-roster { gap: 0; margin: 0 0 12px; }
.st-bins .bn-wt-row-sub.hit { color: var(--av-amber); }
/* Where two agents collide: the step today, then what each makes it do, side by side. */
.st-bins .bn-wt-clash { display: grid; gap: 8px; margin: 0 0 12px; padding: 12px; border: 1px solid var(--bn-border); border-radius: 10px; background: var(--bn-page); }
.st-bins .bn-wt-clash h4 { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 10px; font-size: 13px; font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-wt-clash-was { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--bn-muted); overflow-wrap: anywhere; }
.st-bins .bn-wt-clash-k { margin-right: 8px; font-size: 10.5px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.st-bins .bn-wt-sides { display: grid; grid-template-columns: repeat(auto-fit, minmax(128px, 1fr)); gap: 8px; }
.st-bins .bn-wt-side { all: unset; box-sizing: border-box; cursor: pointer; display: grid; align-content: start; gap: 6px; padding: 9px 10px; border: 1px solid var(--bn-hair); border-radius: 8px; background: var(--bn-surface); min-width: 0; }
.st-bins .bn-wt-side:hover { border-color: var(--bn-link); }
.st-bins .bn-wt-side:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-wt-side-who { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--bn-muted); min-width: 0; }
.st-bins .bn-wt-side-who b { font-weight: 600; overflow-wrap: anywhere; }
.st-bins .bn-wt-side-who .bn-av-icon { width: 16px; height: 16px; flex: none; }
.st-bins .bn-wt-side-now { font-size: 12.5px; line-height: 1.45; font-weight: 500; color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-wt-clash-git { margin: 0; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-wt-thread-cap { margin: 4px 0 10px; padding-top: 12px; border-top: 1px solid var(--bn-hair); font-size: 11.5px; font-weight: 600; color: var(--bn-muted); }
.st-bins :is(.bn-wt-place, .bn-wt-more) { all: unset; cursor: pointer; font-size: 11.5px; color: var(--bn-link); }
.st-bins .bn-wt-fact .bn-wt-place { font-size: inherit; }
.st-bins :is(.bn-wt-place, .bn-wt-more):hover { text-decoration: underline; }
@media (prefers-reduced-motion: no-preference) {
  .st-bins .bn-wt-writing { animation: bn-wt-wait 1.6s ease-in-out infinite; }
}
@keyframes bn-wt-wait { 50% { opacity: .55; } }
`;

module.exports = { createBinsWorktrees, BINS_WORKTREES_STYLE };
