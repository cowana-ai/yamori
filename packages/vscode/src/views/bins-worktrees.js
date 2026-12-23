'use strict';
// The repo's worktrees on the map, when agents work in two or more at once: a pill in the top bar
// with a filter, marks on the parts each one changes, the parts two change at once, a lane each on
// the timeline (timeline-view.js), and one worktree's review docked beside the map. What is known
// comes from core (agentwatch/worktree-view.ts: git, the map, the agent logs and the handoff log);
// nothing here asks a model, and nothing is sent to an agent without the Send button.
//
// Like the other bins-* parts: createBinsWorktrees gets what it uses from the map, and the page
// script defines it beside createBinsView (stagesClient), so it uses no other names.

function createBinsWorktrees({ agentView, announce, copyText, dockBranch, goPath, h, nextSeq, onChange, plural, send, ui }) {
  const panel = h('aside', { id: 'bn-wt-panel', class: 'bn-asset-panel bn-wt-panel', 'aria-labelledby': 'bn-wt-heading' });
  panel.hidden = true;
  const menu = h('div', { id: 'bn-wt-menu', class: 'bn-wt-menu', role: 'dialog', 'aria-label': 'Worktrees', hidden: true });
  menu.hidden = true;
  const pill = h('button', { type: 'button', class: 'bn-btn sm bn-wt-pill', data: { bins: 'worktreeMenu' }, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'bn-wt-menu', title: 'Worktrees of this repo with work in them' });
  pill.hidden = true;
  // Asked again when the agents did something, never more often than this.
  const REFRESH_MS = 15_000;
  // list: what core said (undefined until it did); only: the one shown on the map (undefined: all);
  // open: the one whose review is docked; review: its facts; draft: your words, kept while it is open.
  const st = { list: undefined, tag: undefined, req: 0, at: 0, timer: undefined, only: undefined, open: undefined, review: undefined, reviewReq: 0, draft: undefined, sent: undefined, sending: 0, more: new Set() };

  const all = () => st.list?.worktrees || [];
  // One worktree is just the project: nothing is shown for it.
  const on = () => all().length > 1;
  const shown = () => (on() ? all().filter(item => !st.only || item.name === st.only) : []);
  const overlaps = () => (on() ? (st.list.overlaps || []).filter(one => !st.only || one.worktrees.includes(st.only)) : []);
  const minutes = ms => {
    const gone = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (gone < 1) return 'just now';
    if (gone < 60) return gone + ' min ago';
    if (gone < 48 * 60) return Math.round(gone / 60) + ' h ago';
    return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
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
    if (message.req !== st.req || message.same) return;
    st.list = message;
    st.tag = message.tag;
    if (st.only && !all().some(item => item.name === st.only)) st.only = undefined;
    drawPill();
    if (!menu.hidden) drawMenu();
    if (st.open) askReview();
    onChange();
  }

  // --- the top bar -------------------------------------------------------------------------
  function drawPill() {
    pill.hidden = !on();
    if (!on()) { toggleMenu(false); return; }
    const both = (st.list.overlaps || []).length;
    pill.replaceChildren(h('span', {}, 'Worktrees ' + all().length), ...(both ? [h('span', { class: 'bn-wt-pill-over' }, ' · ' + both + ' overlap')] : []),
      ...(st.only ? [h('span', { class: 'bn-wt-pill-only' }, ' · ' + st.only)] : []));
    pill.setAttribute('aria-label', plural(all().length, 'worktree') + (both ? ', ' + plural(both, 'file') + ' changed in more than one' : '') + (st.only ? ', showing ' + st.only : ''));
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
    const row = (name, title, sub, right) => h('button', { type: 'button', class: 'bn-wt-row' + ((st.only || '') === name ? ' on' : ''), data: { bins: 'worktreeOnly', name }, 'aria-pressed': String((st.only || '') === name) },
      h('span', { class: 'bn-wt-row-text' }, h('span', { class: 'bn-wt-row-name' }, title), h('span', { class: 'bn-wt-row-sub' }, sub)), right ? h('span', { class: 'bn-wt-row-over' }, right) : undefined);
    menu.replaceChildren(...[
      row('', 'All worktrees', plural(all().length, 'worktree') + ' with work in them'),
      ...all().map(item => {
        const both = (st.list.overlaps || []).filter(one => one.worktrees.includes(item.name)).length;
        return row(item.name, item.main ? item.name + ' (main checkout)' : item.name,
          [item.branch || 'detached', plural(item.changed, 'file') + ' changed', minutes(item.lastAt)].join(' · '), both ? both + ' overlap' : undefined);
      }),
      quiet > 0 ? h('p', { class: 'bn-wt-quiet' }, plural(quiet, 'other worktree') + ' with no work this week') : undefined,
    ].filter(Boolean));
  }

  // --- the map: which worktrees change a box ---------------------------------------------------
  function marksOf(item) {
    if (!on() || !item?.part || !['job', 'stage', 'step'].includes(item.kind)) return undefined;
    const here = place => place.part === item.part && (item.kind === 'job' || place.stage === item.stage);
    const touches = one => (item.kind === 'step' ? !!item.file && one.files.includes(item.file) : one.stages.some(here));
    const names = shown().filter(touches).map(one => one.name);
    if (!names.length) return undefined;
    const both = overlaps().filter(one => (item.kind === 'step' ? one.file === item.file : one.stages.some(here)));
    const outside = shown().filter(one => (item.kind === 'step' ? one.drift.includes(item.file) : one.outside.some(here))).map(one => one.name);
    return { names, overlap: [...new Set(both.flatMap(one => one.worktrees))], files: both.map(one => one.file), outside };
  }
  const classOf = item => (marksOf(item)?.overlap.length ? 'bn-wt-overlap' : '');
  function badges(item) {
    const marks = marksOf(item);
    if (!marks) return [];
    const open = (name, cls, words, title) => h('button', { type: 'button', class: 'bn-badge bn-wt-badge ' + cls, data: { bins: 'worktreeOpen', name }, title }, words);
    const first = marks.names[0];
    return [
      marks.overlap.length ? open(st.only || marks.overlap[0], 'over', 'Overlap · ' + marks.overlap.length + ' worktrees', marks.overlap.join(' and ') + ' both change ' + marks.files.join(', '))
        : open(first, 'one', marks.names.length > 1 ? marks.names.length + ' worktrees' : first, 'Changed in ' + marks.names.join(', ')),
      marks.outside.length ? open(marks.outside[0], 'out', 'outside brief', marks.outside.join(', ') + ' changed this, and its brief did not name it') : undefined,
    ].filter(Boolean);
  }
  const words = item => {
    const marks = marksOf(item);
    return !marks ? '' : [marks.overlap.length ? 'changed in ' + marks.overlap.length + ' worktrees at once: ' + marks.overlap.join(', ') : 'changed in ' + marks.names.join(', '), marks.outside.length ? 'outside the brief' : ''].filter(Boolean).join(', ');
  };
  const legend = () => (on() ? [h('span', { class: 'bn-wt-key' }, h('i', { class: 'wt' }), 'Changed in a worktree'), h('span', { class: 'bn-wt-key' }, h('i', { class: 'over' }), 'Overlap')] : []);
  const footer = sessions => [on() ? plural(all().length, 'worktree') : undefined, sessions ? plural(sessions, 'past session') : undefined].filter(Boolean).join(' · ');
  // The timeline's lanes: which session runs where, and what was handed over (timeline-view.js).
  const river = () => (on() ? { worktrees: all().map(({ name, branch, main, sessions, stages }) => ({ name, branch, main, sessions, stages })), handoffs: st.list.handoffs || [], only: st.only } : undefined);
  function search(q) {
    const parts = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!parts.length || !on()) return [];
    return all().filter(item => { const text = [item.name, item.branch, item.brief?.task, 'worktree'].filter(Boolean).join(' ').toLowerCase(); return parts.every(part => text.includes(part)); })
      .map(item => ({ kind: 'worktree', title: item.name, where: [item.branch, plural(item.changed, 'file') + ' changed'].filter(Boolean).join(' · '), keys: [...new Set(item.stages.flatMap(place => ['job:' + place.part, 'stage:' + place.stage]))], worktree: item.name }));
  }

  // --- one worktree's review, beside the map ---------------------------------------------------
  function open(name) {
    if (!all().some(item => item.name === name)) return;
    if (st.open !== name) { st.review = undefined; st.draft = undefined; st.sent = undefined; st.more.clear(); box = undefined; }
    st.open = name;
    askReview();
    draw();
    panel.querySelector?.('#bn-wt-heading')?.focus?.({ preventScroll: true });
    announce('What ' + name + ' changed.');
  }
  function close() {
    st.open = undefined;
    box = undefined;
    draw();
  }
  function askReview() {
    st.reviewReq = nextSeq();
    send('map/worktreeReview', { req: st.reviewReq, name: st.open });
  }
  function takeReview(message) {
    if (message.req !== st.reviewReq || message.name !== st.open) return;
    st.review = message;
    draw();
  }
  function sendWords() {
    if (st.sending || !st.review) return;
    st.sending = nextSeq();
    st.sent = undefined;
    send('map/worktreeSend', { req: st.sending, name: st.open, text: box?.value ?? '' });
    draw();
  }
  function takeSent(message) {
    if (message.req !== st.sending) return;
    st.sending = 0;
    if (message.name !== st.open) return;
    st.sent = message;
    draw();
    announce(message.notice);
    // The handoff log has it now: its line on the timeline.
    if (message.ok) ask();
  }

  // Your words stay in the one box while the facts around it are drawn again.
  let box;
  function messageBox(text) {
    if (!box) {
      box = h('textarea', { class: 'bn-wt-words', rows: '5', 'aria-label': 'Message to the agent', placeholder: 'What should it do next?' });
      box.value = text || '';
      box.addEventListener('input', () => { st.draft = box.value; });
    } else if (st.draft === undefined) box.value = text || '';
    return box;
  }
  // A list with its first rows; the rest behind "N more".
  const ROWS = 8;
  function some(id, rows, draw_) {
    const cut = st.more.has(id) ? rows : rows.slice(0, ROWS);
    return [h('ul', { class: 'bn-wt-list' }, cut.map(draw_)),
      rows.length > cut.length ? h('button', { type: 'button', class: 'bn-wt-more', data: { bins: 'worktreeMore', id } }, (rows.length - cut.length) + ' more') : undefined];
  }
  const card = (title, count, ...body) => h('section', { class: 'bn-wt-card' }, h('h4', {}, title, count ? h('span', { class: 'bn-wt-count' }, String(count)) : undefined), ...body.flat().filter(Boolean));
  const none = text => h('p', { class: 'bn-muted' }, text);
  const placeLink = place => h('button', { type: 'button', class: 'bn-wt-place', data: { bins: 'worktreePlace', part: place.part, stage: place.stage }, title: 'Show it on the map' }, place.label);

  function draw() {
    panel.hidden = !st.open;
    dockBranch();
    if (!st.open) { panel.replaceChildren(); return; }
    const item = all().find(one => one.name === st.open), review = st.review;
    const facts = review && !review.error ? review : undefined;
    const sub = facts ? [facts.branch || 'detached', facts.base ? 'against ' + facts.base : undefined, plural(facts.commits, 'commit'), facts.uncommitted ? plural(facts.uncommitted, 'file') + ' not committed' : undefined, minutes(facts.lastAt)]
      : [item?.branch || 'detached'];
    const head = h('div', { class: 'bn-asset-head' },
      h('div', { class: 'bn-asset-title' }, h('span', { class: 'bn-kicker' }, 'Worktree'), h('h3', { id: 'bn-wt-heading', tabindex: '-1' }, st.open), h('p', { class: 'bn-wt-sub' }, sub.filter(Boolean).join(' · '))),
      h('div', { class: 'bn-actions' }, h('button', { type: 'button', class: 'bn-btn sm bn-close', data: { bins: 'worktreeClose' }, 'aria-label': 'Close the worktree', title: 'Close (Esc)' }, '×')));
    if (!review) { panel.replaceChildren(head, h('p', { class: 'bn-muted', role: 'status' }, 'Reading what it changed…')); return; }
    if (!facts) { panel.replaceChildren(head, h('p', { class: 'bn-muted', role: 'status' }, review.error)); return; }
    const brief = facts.brief;
    panel.replaceChildren(...[head,
      h('p', { class: 'bn-wt-brief' }, ...(brief ? [h('span', { class: 'bn-wt-brief-by' }, (brief.by ? brief.by + ' asked' : 'Asked') + ', ' + minutes(brief.at) + ': '), '“' + brief.task + '”'] : [h('span', { class: 'bn-muted' }, 'No task brief on record for it.')])),
      changedCard(facts), overlapCard(facts), driftCard(facts), logCard(facts), sendCard(facts)]);
  }
  function changedCard({ changed, files }) {
    const rows = [...changed, ...files.map(file => ({ file: file.path, whole: { A: 'new file', D: 'deleted', R: 'renamed' }[file.status] || 'changed' }))];
    return card('Changed behavior', rows.length, rows.length ? some('changed', rows, one => h('li', {},
      h('span', { class: 'bn-wt-what' }, one.what || (one.name ? one.name : one.file), h('span', { class: 'bn-wt-state' + (one.state === 'new' ? ' new' : '') }, one.whole || (one.state === 'new' ? 'new' : 'changed'))),
      h('span', { class: 'bn-wt-at' }, one.place ? placeLink(one.place) : undefined, one.name ? h('code', {}, one.what ? one.name + ' · ' + one.file + ':' + one.line : one.file + ':' + one.line) : undefined)))
      : none('Nothing changed against its base.'));
  }
  function overlapCard(facts) {
    return card('Overlap', facts.overlaps.length, facts.overlaps.length ? some('overlap', facts.overlaps, one => h('li', { class: 'over' },
      h('code', {}, one.file), h('span', { class: 'bn-wt-at' }, 'also changed in ', ...one.with.flatMap((other, index) => [index ? ', ' : '', h('button', { type: 'button', class: 'bn-wt-place', data: { bins: 'worktreeOpen', name: other.name }, title: 'Open ' + other.name }, other.name)]),
        ...(one.places[0] ? [' · ', placeLink(one.places[0])] : []))))
      : none('No other worktree changes the same files.'));
  }
  function driftCard(facts) {
    return card('Scope drift', facts.drift.length, facts.drift.length ? some('drift', facts.drift, one => h('li', {}, h('code', {}, one.file), h('span', { class: 'bn-wt-at' }, one.places[0] ? placeLink(one.places[0]) : 'not on the map')))
      : none(facts.brief ? 'Every change is inside the brief.' : 'Without a brief there is no scope to compare with.'));
  }
  function logCard(facts) {
    return card('Session log', facts.sessions.length, facts.sessions.length ? h('ol', { class: 'bn-wt-list' }, facts.sessions.map(one => h('li', {},
      h('button', { type: 'button', class: 'bn-wt-session', data: { bins: 'sessionOpen', id: one.id, agent: one.agent, title: one.asked }, title: 'Open this session' },
        agentView.icon ? agentView.icon(one.agent) : undefined, h('span', {}, one.agentName), h('span', { class: 'bn-wt-when' }, minutes(one.last))),
      one.asked ? h('p', {}, '“' + one.asked + '”') : undefined,
      h('p', { class: one.tests?.exit ? 'bad' : '' }, one.tests ? (one.tests.exit ? 'Last test run failed (exit ' + one.tests.exit + '): ' : 'Last test run passed: ') + one.tests.cmd + (one.tests.editedAfter ? '. It edited after that.' : '') : one.untested ? 'It ran no tests.' : 'It edited nothing and ran no tests.'),
      // The failed test run is said once.
      ...one.problems.filter(problem => !(one.tests?.exit && problem.includes(one.tests.cmd))).map(problem => h('p', { class: 'bad' }, problem)))))
      : none('No agent session on record in this worktree.'));
  }
  function sendCard(facts) {
    const sent = st.sent;
    return card('Follow-up', 0, messageBox(facts.message),
      h('div', { class: 'bn-wt-send' }, h('button', { type: 'button', class: 'bn-btn sm primary', data: { bins: 'worktreeSend' }, disabled: !!st.sending || facts.route.how === 'copy' }, st.sending ? 'Sending…' : 'Send to agent'),
        h('span', { class: 'bn-muted' }, facts.route.manual && facts.to ? 'Shows the command that resumes ' + facts.to + '’s session in this worktree with your message.' : facts.route.subtitle)),
      sent ? h('p', { class: 'bn-wt-sent' + (sent.ok ? '' : ' no'), role: 'status' }, sent.notice) : undefined,
      sent?.command ? h('div', { class: 'bn-wt-command' }, h('code', {}, sent.command), h('button', { type: 'button', class: 'bn-wt-place', data: { bins: 'worktreeCopy' } }, 'Copy')) : undefined);
  }

  // The map's clicks: true when one was this part's.
  function act(what, target) {
    const { name } = target.dataset;
    if (what === 'worktreeMenu') { toggleMenu(); return true; }
    if (what === 'worktreeOnly') {
      st.only = name || undefined;
      toggleMenu(false);
      drawPill();
      if (name) open(name); else close();
      announce(name ? 'The map shows what ' + name + ' changes.' : 'The map shows every worktree.');
      onChange();
      return true;
    }
    if (what === 'worktreeOpen' && name) { open(name); return true; }
    if (what === 'worktreeClose') { close(); return true; }
    if (what === 'worktreeMore') { st.more.add(target.dataset.id); draw(); return true; }
    if (what === 'worktreePlace') { void goPath(['job:' + target.dataset.part, 'stage:' + target.dataset.stage]); return true; }
    if (what === 'worktreeSend') { sendWords(); return true; }
    if (what === 'worktreeCopy') { if (st.sent?.command) { copyText(st.sent.command); announce('Copied.'); } return true; }
    return false;
  }
  function receive(kind, message) {
    if (kind === 'worktrees') take(message);
    else if (kind === 'worktreeReview') takeReview(message);
    else if (kind === 'worktreeSent') takeSent(message);
    else return false;
    return true;
  }
  return { panel, menu, pill, act, ask, badges, classOf, close, footer, isOpen: () => !!st.open, legend, menuOpen: () => !menu.hidden, on, open, receive, refresh, river, search, toggleMenu, words };
}

const BINS_WORKTREES_STYLE = `
.st-bins .bn-wt-pill { white-space: nowrap; border-color: var(--bn-hair); }
.st-bins .bn-wt-pill[hidden], .st-bins .bn-wt-menu[hidden] { display: none; }
.st-bins .bn-wt-pill[aria-expanded="true"] { border-color: var(--bn-link); }
.st-bins .bn-wt-pill-over { color: var(--av-amber); }
.st-bins .bn-wt-pill-only { color: var(--bn-link); }
.st-bins .bn-wt-menu { position: absolute; right: 12px; top: 6px; z-index: 50; box-sizing: border-box; width: min(380px, calc(100% - 24px)); max-height: calc(100% - var(--tl-river, 0px) - 12px); overflow: auto; padding: 6px; display: grid; gap: 2px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-surface); box-shadow: var(--bn-popover); }
.st-bins .bn-wt-row { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 7px 10px; border-radius: 6px; font-size: 12.5px; }
.st-bins .bn-wt-row:hover { background: color-mix(in oklch, var(--bn-ink) 7%, transparent); }
.st-bins .bn-wt-row.on { background: var(--bn-here-bg); }
.st-bins :is(.bn-wt-row, .bn-wt-place, .bn-wt-more, .bn-wt-session):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-wt-row-text { display: grid; gap: 1px; min-width: 0; }
.st-bins .bn-wt-row-name { font-weight: 600; color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-wt-row-sub { font-size: 11.5px; color: var(--bn-muted); overflow-wrap: anywhere; }
.st-bins .bn-wt-row-over { font-size: 11.5px; color: var(--av-amber); white-space: nowrap; }
.st-bins .bn-wt-quiet { margin: 4px 10px 6px; font-size: 11.5px; color: var(--bn-muted); }
.st-bins .bn-badge.bn-wt-badge { box-sizing: border-box; max-width: 190px; overflow: hidden; text-overflow: ellipsis; cursor: pointer; font: 600 10.5px/1.1 inherit; font-size: 10.5px; border-radius: 999px; padding: 3px 8px; color: var(--bn-link); border-color: color-mix(in srgb, var(--bn-link) 45%, transparent); background: color-mix(in srgb, var(--bn-link) 10%, transparent); }
.st-bins .bn-badge.bn-wt-badge.over { color: var(--av-amber); border-color: color-mix(in srgb, var(--av-amber) 60%, transparent); background: color-mix(in srgb, var(--av-amber) 12%, transparent); }
.st-bins .bn-badge.bn-wt-badge.out { color: var(--bn-muted); border-color: var(--bn-border); border-style: dashed; background: transparent; }
.st-bins .bn-badge.bn-wt-badge:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-bin.bn-wt-overlap { border-color: var(--av-amber); box-shadow: 0 0 0 1px color-mix(in srgb, var(--av-amber) 40%, transparent); }
.st-bins .bn-canvas-key i.wt { width: 9px; height: 7px; border-radius: 4px; border: 1px solid var(--bn-link); background: color-mix(in srgb, var(--bn-link) 20%, transparent); }
.st-bins .bn-canvas-key i.over { width: 9px; height: 7px; border-radius: 2px; border: 1px solid var(--av-amber); }
.st-bins .bn-wt-panel { z-index: 29; display: flex; flex-direction: column; gap: 10px; }
.st-bins .bn-wt-panel[hidden] { display: none; }
.st-bins .bn-wt-panel h3 { margin: 0; outline: none; overflow-wrap: anywhere; }
.st-bins .bn-wt-sub { margin: 2px 0 0; font-size: 12px; color: var(--bn-muted); overflow-wrap: anywhere; }
.st-bins .bn-wt-brief { margin: 0; font-size: 13px; text-wrap: pretty; overflow-wrap: anywhere; }
.st-bins .bn-wt-brief-by { color: var(--bn-muted); }
.st-bins .bn-wt-card { flex: none; display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); }
.st-bins .bn-wt-card h4 { margin: 0; display: flex; gap: 8px; align-items: baseline; font-size: 12.5px; font-weight: 600; }
.st-bins .bn-wt-card p { margin: 0; font-size: 12.5px; overflow-wrap: anywhere; }
.st-bins .bn-wt-count { font-weight: 400; font-variant-numeric: tabular-nums; color: var(--bn-muted); }
.st-bins .bn-wt-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; font-size: 12.5px; }
.st-bins .bn-wt-list li { display: grid; gap: 2px; min-width: 0; }
.st-bins .bn-wt-list li.over { box-shadow: inset 2px 0 0 var(--av-amber); padding-left: 10px; }
.st-bins .bn-wt-panel code { font: 11.5px var(--bn-mono); overflow-wrap: anywhere; }
.st-bins .bn-wt-at { display: block; font-size: 11.5px; color: var(--bn-muted); overflow-wrap: anywhere; }
.st-bins .bn-wt-at > .bn-wt-place + code { margin-left: 8px; }
.st-bins .bn-wt-what { overflow-wrap: anywhere; }
.st-bins .bn-wt-state { margin-left: 8px; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-wt-state.new { color: var(--bn-add); }
.st-bins :is(.bn-wt-place, .bn-wt-more) { all: unset; cursor: pointer; font-size: 11.5px; color: var(--bn-link); }
.st-bins :is(.bn-wt-place, .bn-wt-more):hover { text-decoration: underline; }
.st-bins .bn-wt-session { all: unset; cursor: pointer; display: flex; align-items: center; gap: 7px; font-weight: 600; }
.st-bins .bn-wt-session:hover { color: var(--bn-link); }
.st-bins .bn-wt-session .bn-av-icon { width: 16px; height: 16px; }
.st-bins .bn-wt-when { margin-left: auto; font-size: 11px; font-weight: 400; color: var(--bn-muted); }
.st-bins .bn-wt-card p.bad { color: var(--bn-danger); }
#stages-view .st-bins textarea.bn-wt-words { box-sizing: border-box; width: 100%; resize: vertical; padding: 8px 10px; border: 1px solid var(--bn-border); border-radius: 6px; background: var(--bn-surface); font-size: 12.5px; line-height: 1.5; }
.st-bins .bn-wt-send { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 11.5px; }
.st-bins .bn-wt-sent { color: var(--bn-add); }
.st-bins .bn-wt-sent.no { color: var(--bn-ink); }
.st-bins .bn-wt-command { display: flex; align-items: flex-start; gap: 10px; padding: 8px 10px; border: 1px solid var(--bn-hair); border-radius: 6px; }
.st-bins .bn-wt-command code { flex: 1; min-width: 0; user-select: all; }
`;

module.exports = { createBinsWorktrees, BINS_WORKTREES_STYLE };
