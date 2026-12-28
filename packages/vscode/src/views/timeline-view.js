'use strict';
// "Your project's history" (DESIGN.md v5, timeline.png): the map on top, tilted a little,
// and under it the time river: a day axis, a node per commit (a faint tick for one that
// changed no step card), "now", and a lane per author (You, then Claude Code, Codex and
// Cursor) where sessions are glowing footprint trails and each agent's gecko sits where it
// last worked, crawling while the line is inside one of its sessions. Dragging the line
// picks the latest commit at or before it that changed a step card: its steps glow on the
// map with a beam from the node to each (at most 3, else the job glows), earlier changes
// keep a faint afterglow (at most 6 steps, fading over 5 days), and the card on the right
// says what it changed. Clicking a job, stage or step on the map filters to every change to
// it: other commits, lanes and jobs dim, and the card becomes a newest-first list, one
// sentence a row (at most 8), the open row with its digest; Show all, Esc, the same part
// again or the empty map clear it. The line starts where it was when the map was last
// opened (while you were away). Shift with a click, a drag or the arrows selects a range;
// Copy PR description copies its sentences and digests with their shas and log lines (it
// only copies). Data: core timeline/requests.ts (map/timeline,
// map/timelineCards, map/timelineDigest). Self-contained: the webview inlines it (stages.js).
//
// One screen (v8 U1): the river is always under the map (it folds to a thin strip) and the
// card is the one panel on the right, following focus: now, "From your agents’ logs" (what
// Yamori found reading them: the problems the agent view decides; "Nothing in them needs you"
// when none is open); in a part, its rules and
// problems and every change to it; with the line dragged back, that commit's digest and any
// problem found in it, while the map shows the project as it was (a banner says so, steps
// added later are dashed ghosts) until Now or End brings it back. One marker on the river:
// a red dot over a change where a problem was found. Another branch is the river of that
// branch (its chip in the river's label), not a mode.

/**
 * @param {{ h: Function, s: Function, el: any, nodes: () => Map<string, any>, send: (type: string, payload?: any) => void, sprite: (tint: string) => string, frameKeys: string[], reduced: () => boolean, openVersions: (id: string, session: any, redo?: string) => void, project: () => string, fit?: () => void, now?: () => number }} env
 */
function createTimelineView({ h, s, el, nodes, send, sprite, frameKeys, reduced, openVersions, project, openedBefore = () => 0, fit = () => {}, now = () => Date.now(),
  problems = () => [], problemRows = () => [], override = () => undefined, stepCount = () => undefined, onTime = () => {}, unfocus = () => {}, rules = () => [], pastSessions = () => undefined, toast = () => undefined, logsFrom = () => [], sideHidden = false, onSideHidden = () => {} }) {
  // The map's small stroked icons (24-unit), in place of text symbols such as › and ✕.
  const GLYPHS = { right: 'M9 6l6 6-6 6', left: 'M15 6l-6 6 6 6', close: 'M6 6l12 12M18 6L6 18' };
  const glyph = name => (s ? s('svg', { class: 'bn-ico', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: GLYPHS[name] })) : h('span', { class: 'bn-ico', 'aria-hidden': 'true' }));
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : fn => setTimeout(fn, 16);
  const DAY = 86_400_000;
  const COLOR = { people: '#dfe7f2', claude: '#f0a77c', codex: '#a8b8ff', grok: '#f08fb0', antigravity: '#7ad7f0', cursor: '#c9a6ff', more: '#8a93a6' };
  const NAMES = { people: 'People', claude: 'Claude Code', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', cursor: 'Cursor' };
  // People share one row (there may be hundreds): each of their commits is a circle with
  // their initials; the row's label opens a list to show or hide each person.
  const ORDER = ['people', 'claude', 'codex', 'grok', 'antigravity', 'cursor'];
  const STACK = 4, PICKER_ROWS = 200;
  // The branch the timeline reads (HEAD's first-parent line): its name, or the detached commit.
  const branchName = () => st.branch?.name || (st.branch?.detached ? 'detached at ' + st.branch.detached.slice(0, 7) : '');
  const branchTag = () => branchName() ? h('span', { class: 'bn-tl-branch', title: 'Only commits on this branch (its own line: a merged pull request is one commit)' }, h('i', { 'aria-hidden': 'true' }, '⎇'), branchName()) : undefined;
  // The river's branch: a chip that opens the branch list (Compare is the river of another
  // branch); while it reads another branch, ✕ goes back to the checkout's.
  const branchChip = () => h('span', { class: 'bn-tl-chipwrap' },
    h('button', { type: 'button', class: 'bn-tl-branch bn-tl-branchbtn' + (st.ref ? ' other' : ''), data: { bins: 'branchMenu' }, 'aria-haspopup': 'dialog', 'aria-controls': 'bn-branch-menu', title: 'Changes on this branch. Pick another branch or pull request to see its changes.' },
      h('i', { 'aria-hidden': 'true' }, '⎇'), branchName() || (st.loaded ? 'this folder' : 'reading…')),
    st.ref ? h('button', { type: 'button', class: 'bn-tl-branchx', data: { bins: 'branchClear' }, 'aria-label': 'Back to ' + (st.home || 'the checked-out branch'), title: 'Back to the checked-out branch' }, '✕') : undefined);
  const MAX_LANES = 5, MAX_BEAMS = 3, MAX_AFTER = 6, AFTER_DAYS = 5, VIEW_DAYS = 14, MAX_ROWS = 8;
  const MONTH_DAY = ms => { const d = new Date(ms); return d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]; };
  // River geometry (px): the label column, the axis, the spine and the lanes.
  // The label column is its own strip: date lines start at LEFT, so a branch name never
  // sits under a grid line. RIGHT keeps the Now pill and the "now" label inside the river.
  const LEFT = 200, RIGHT = 40, AXIS = 14, SPINE = 52, LANE0 = 94, LANE = 30;
  const PW = 30, PH = 20;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const pad = n => String(n).padStart(2, '0');
  const hm = ms => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const dayName = ms => { const d = new Date(ms); return WEEK[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()]; };
  const midnight = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const drop = node => { if (!node) return; if (node.remove) node.remove(); else if (node.parentNode?.children) node.parentNode.children = node.parentNode.children.filter(child => child !== node); };

  // T: the line's time; undefined is now (live). ref: the branch read, when not the checkout's.
  const st = { open: false, commits: [], sessions: [], cards: {}, digests: {}, now: now(), more: undefined, loading: false, T: undefined, view: undefined, selected: undefined, filter: undefined, range: undefined, away: undefined, copied: false, branch: {}, hidden: new Set(), peopleOpen: false, peopleQuery: '', collapsed: false, ref: undefined };
  const MAX_RANGE = 50;
  // The logs panel hidden (Hide in its header): the map takes its room and a tab brings it back.
  st.sideHidden = sideHidden === true;
  let sideTab, sideDot;
  let mapwrap, river, plot, card, overlay, cap, banner, head, headTag, hint, fold, nowButton, geckos = {}, dragging = false, looping = false, lit = new Set(), afterLit = new Set(), framed = new Set(), ghosted = new Set(), shown;
  const live = () => st.T === undefined;

  // --- data --------------------------------------------------------------------------
  // A commit's author is a person (not an agent session): "you" or "person:<email>".
  const isHuman = lane => lane === 'you' || String(lane).startsWith('person:');
  // Two or more worktrees with work in them (bins-worktrees.js): a lane each, and an agent's
  // session runs in the lane of the worktree it worked in.
  const MAX_ROWS_WITH_WORKTREES = 6, MAX_WORKTREES = 4;
  // The most recent ones (the picked one always), in the order they are listed.
  const worktreeLanes = () => {
    const list = st.worktrees?.worktrees || [], only = st.worktrees?.only;
    const kept = new Set([...list].sort((a, b) => (b.name === only) - (a.name === only) || (b.lastAt || 0) - (a.lastAt || 0)).slice(0, MAX_WORKTREES));
    return list.filter(item => kept.has(item)).map(item => 'wt:' + item.name);
  };
  const rowOfSession = session => st.homes?.get(session.id) || session.agent;
  const colorOf = agent => COLOR[agent] || COLOR.more;
  const rowOf = commit => (isHuman(commit.lane) ? 'people' : (commit.session && st.homes?.get(commit.session)) || commit.lane);
  const visible = commit => !isHuman(commit.lane) || !st.hidden.has(commit.lane);
  const visibleCommits = () => st.commits.filter(visible);
  const commitsByTime = visibleCommits;
  // Everyone who committed, You first, then by how many commits.
  const people = () => {
    const found = new Map();
    for (const commit of st.commits) {
      if (!isHuman(commit.lane)) continue;
      const person = found.get(commit.lane) || { key: commit.lane, name: commit.author.name, initials: commit.author.initials, count: 0, you: commit.lane === 'you' };
      person.count++;
      found.set(commit.lane, person);
    }
    return [...found.values()].sort((a, b) => Number(b.you) - Number(a.you) || b.count - a.count || a.name.localeCompare(b.name));
  };
  const changing = commit => st.cards[commit.sha] && !st.cards[commit.sha].small;
  // A step is under the filter: its job, its stage, or the step itself.
  const under = step => step.part === st.filter.part && (!st.filter.stage || step.stage === st.filter.stage) && (!st.filter.step || (step.file === st.filter.step.file && step.symbol === st.filter.step.symbol));
  const inFilter = commit => !st.filter || (st.cards[commit.sha]?.steps || []).some(under);
  const filtered = () => visibleCommits().filter(commit => changing(commit) && inFilter(commit)).sort((a, b) => b.ts - a.ts);
  const inRange = commit => !!st.range && commit.ts >= st.range.from && commit.ts <= st.range.to && inFilter(commit);
  // The range's commits, oldest first (the filter applies); small ones apart.
  const ranged = () => visibleCommits().filter(inRange).sort((a, b) => a.ts - b.ts);
  function setRange(from, to) {
    st.range = { from: Math.min(from, to), to: Math.max(from, to) };
    st.copied = false;
    drawRiver();
    // Their digests are read now, so Copy has them.
    for (const commit of ranged().filter(changing).slice(-MAX_RANGE)) if (!st.digests[commit.sha]) { st.digests[commit.sha] = { loading: true }; send('agentView/timelineDigest', { sha: commit.sha }); }
  }
  // The latest commit at or before T that changed a step card (in the filter).
  const pick = T => visibleCommits().filter(commit => commit.ts <= T && changing(commit) && inFilter(commit)).sort((a, b) => b.ts - a.ts)[0];
  const lanes = () => {
    const used = new Set(st.commits.map(rowOf));
    for (const session of st.sessions) used.add(rowOfSession(session));
    const own = worktreeLanes();
    const most = st.tall === undefined ? (own.length ? MAX_ROWS_WITH_WORKTREES : MAX_LANES) : Math.max(1, Math.floor((height() - LANE0 - 8) / LANE_MIN));
    const room = most - own.length;
    const known = ORDER.filter(lane => used.has(lane));
    const other = [...used].filter(lane => !ORDER.includes(lane) && !own.includes(lane)).sort();
    const list = [...known, ...other];
    if (list.length <= room) return [...list, ...own];
    return room > 0 ? [...list.slice(0, room - 1), 'more', ...own] : [...own.slice(0, most - 1), 'more'];
  };
  const laneOf = id => { const list = lanes(); return list.includes(id) ? id : list.includes('more') ? 'more' : id; };

  // --- geometry ------------------------------------------------------------------------
  // The river is as wide as its pane; by default it shows the days that fit (now always in view).
  const width = () => Math.max(320, river?.clientWidth || 1200);
  const fitDays = () => Math.max(4, Math.min(VIEW_DAYS, Math.floor((width() - LEFT - RIGHT) / 38)));
  const view = () => st.view || { from: st.now - fitDays() * DAY, to: st.now + DAY / 2 };
  const xOf = ts => { const v = view(); return LEFT + (ts - v.from) / (v.to - v.from) * (width() - LEFT - RIGHT); };
  const tOf = x => { const v = view(); return v.from + (x - LEFT) / (width() - LEFT - RIGHT) * (v.to - v.from); };
  const laneY = id => LANE0 + lanes().indexOf(laneOf(id)) * laneGap();
  // Folded: the axis and the spine only (the map gets the room).
  // Dragged (bins-edges.js), it is as tall as you left it, and never all of the page: the lanes share
  // the room, and those that no longer fit are counted in the last one.
  const STRIP = SPINE + 22, FOOT = 24, LANE_MIN = 22, LANE_MAX = 56, LOW = LANE0 + LANE_MIN + 8, MAP_MIN = 180;
  const tallest = () => (mapwrap?.clientHeight ? Math.max(LOW, mapwrap.clientHeight - MAP_MIN - FOOT) : Infinity);
  const height = () => (st.collapsed ? STRIP : Math.min(tallest(), st.tall ?? LANE0 + lanes().length * LANE + 8));
  const laneGap = () => (st.tall === undefined ? LANE : clamp((height() - LANE0 - 8) / lanes().length, LANE_MIN, LANE_MAX));

  // --- the gecko (Yamori's sprite, tinted per agent) -----------------------------------------
  function gecko(agent, scale, frame = 'f0') {
    const node = h('i', { class: 'bn-tl-gecko', 'aria-hidden': 'true' });
    paint(node, agent, scale, frame);
    return node;
  }
  function paint(node, agent, scale, frame) {
    const index = Math.max(0, frameKeys.indexOf(frame));
    node.style.width = PW * scale + 'px'; node.style.height = PH * scale + 'px';
    node.style.backgroundImage = 'url("' + sprite(agent === 'more' ? 'yamori' : agent) + '")';
    node.style.backgroundSize = frameKeys.length * PW * scale + 'px ' + PH * scale + 'px';
    node.style.backgroundPosition = -index * PW * scale + 'px 0';
  }
  const avatar = (initials, you = false) => h('span', { class: 'bn-tl-avatar' + (you ? ' you' : ''), 'aria-hidden': 'true' }, initials);
  const who = (lane, scale = 1) => gecko(lane, scale);
  // A commit's author: a person's initials, or the agent's gecko.
  const authorOf = (commit, scale = 1) => (isHuman(commit.lane) ? avatar(commit.author.initials, commit.lane === 'you') : gecko(laneOf(commit.lane), scale));

  // --- mounting ------------------------------------------------------------------------
  function mount() {
    mapwrap = el.querySelector('.bn-mapwrap');
    if (!mapwrap || river) return;
    cap = h('p', { class: 'bn-tl-cap', 'aria-live': 'polite' });
    banner = h('div', { class: 'bn-tl-banner', role: 'status', hidden: true });
    card = h('aside', { id: 'bn-side', class: 'bn-tl-card', 'aria-label': 'What Yamori found in your agents’ logs', 'aria-live': 'polite' });
    overlay = s('svg', { class: 'bn-tl-beams', 'aria-hidden': 'true' });
    plot = h('div', { class: 'bn-tl-plot' });
    headTag = h('span', { class: 'bn-tl-tag' });
    head = h('div', { class: 'bn-tl-head', role: 'slider', tabindex: '0', 'aria-label': 'Time in the project’s history' }, h('i', {}), headTag);
    hint = h('p', { class: 'bn-tl-hint' });
    fold = h('button', { type: 'button', class: 'bn-tl-fold', 'aria-expanded': 'true', 'aria-label': 'Fold the history to a thin strip' }, '▾');
    fold.addEventListener('click', event => { event.stopPropagation?.(); api.collapse(!st.collapsed); });
    fold.addEventListener('pointerdown', event => event.stopPropagation?.());
    nowButton = h('button', { type: 'button', class: 'bn-tl-nowbtn', hidden: true, title: 'Back to now (End)' }, 'Now ›');
    nowButton.addEventListener('click', event => { event.stopPropagation?.(); api.toNow(); });
    nowButton.addEventListener('pointerdown', event => event.stopPropagation?.());
    // One marker on the river: a red dot over a change where a problem was found.
    const legend = h('p', { class: 'bn-tl-legend' }, h('i', { 'aria-hidden': 'true' }), 'problem found');
    river = h('section', { class: 'bn-tl-river', 'aria-label': 'Your project’s history' }, plot, head, nowButton, fold, legend, hint);
    head.addEventListener('keydown', key);
    river.addEventListener('pointerdown', down);
    river.addEventListener('wheel', wheel, { passive: false });
    sideDot = h('i', { class: 'bn-tl-sidedot', 'aria-hidden': 'true', hidden: true });
    sideTab = h('button', { type: 'button', class: 'bn-tl-sidetab', hidden: true, 'aria-controls': 'bn-side', 'aria-expanded': 'false' },
      sideDot, glyph('left'), 'Agents’ logs');
    sideTab.addEventListener('click', event => { event.stopPropagation?.(); setSide(false); });
    sideTab.addEventListener('pointerdown', event => event.stopPropagation?.());
    mapwrap.append(cap, banner, overlay, card, sideTab, river);
    mapwrap.classList.add('bn-tl-on');
    // Esc anywhere in the map clears the filter before it does anything else.
    mapwrap.addEventListener('keydown', escape);
  }
  function unmount() {
    for (const node of [cap, banner, overlay, card, sideTab, river]) drop(node);
    sideTab = sideDot = undefined;
    mapwrap?.classList.remove('bn-tl-sidehid');
    picker = undefined; st.peopleOpen = false;
    unlight();
    mapwrap?.removeEventListener?.('keydown', escape);
    mapwrap?.classList.remove('bn-tl-on', 'bn-tl-past');
    mapwrap = river = plot = card = overlay = cap = banner = head = headTag = hint = fold = nowButton = undefined;
    geckos = {};
    setTimeout(fit, 160);
  }

  // --- the river: drawn when the data or the window changes ----------------------------------
  function drawRiver() {
    if (!plot) return;
    const W = width(), H = height(), v = view(), list = st.collapsed ? [] : lanes();
    river.classList?.toggle('folded', st.collapsed);
    fold?.setAttribute('aria-expanded', String(!st.collapsed));
    fold?.setAttribute('aria-label', st.collapsed ? 'Show the history: lanes and sessions' : 'Fold the history to a thin strip');
    fold?.replaceChildren(st.collapsed ? '▴' : '▾');
    river.style.height = H + 24 + 'px';
    river.style.setProperty?.('--tl-left', LEFT + 'px');
    mapwrap?.style.setProperty?.('--tl-river', H + 24 + 'px');
    const svg = s('svg', { class: 'bn-tl-svg', width: W, height: H, viewBox: '0 0 ' + W + ' ' + H });
    const days = [];
    for (let day = midnight(v.from); day <= v.to; day += DAY) days.push(day);
    let month = -1;
    const labels = [];
    for (const day of days) {
      const x = xOf(day);
      if (x >= LEFT - 1) svg.append(s('line', { class: 'bn-tl-grid' + (new Date(day).getDay() === 1 ? ' week' : ''), x1: x, x2: x, y1: AXIS + 14, y2: H - 4 }));
      const d = new Date(day), mid = xOf(day + DAY / 2);
      if (mid < LEFT || mid > W - RIGHT) continue;
      const first = d.getMonth() !== month; month = d.getMonth();
      // Narrow: no weekday (and every other day when very narrow), so labels never overlap.
      const perDay = xOf(day + DAY) - xOf(day);
      if (perDay < 30 && !first && d.getDate() % 2) continue;
      const label = h('span', { class: 'bn-tl-day' + (first ? ' month' : '') }, (first ? MONTHS[d.getMonth()].toUpperCase() + ' ' : '') + (perDay >= 84 ? WEEK[d.getDay()].toUpperCase() + ' ' : '') + d.getDate());
      label.style.left = mid + 'px';
      labels.push(label);
    }
    svg.append(s('line', { class: 'bn-tl-spine', x1: LEFT, x2: W - RIGHT, y1: SPINE, y2: SPINE }));
    for (const lane of list) {
      const stream = lane.startsWith('wt:') ? streamOf(lane, W) : undefined;
      svg.append(stream || s('line', { class: 'bn-tl-lane', x1: LEFT, x2: W - RIGHT, y1: laneY(lane), y2: laneY(lane) }));
      const dots = lane.startsWith('wt:') ? planDots(lane, W) : undefined;
      if (dots) svg.append(dots);
    }
    // Two streams git cannot merge: a dashed tie between them, just before now.
    (st.worktrees?.merges || []).filter(pair => !pair.clean).forEach((pair, index) => {
      const [a, b] = pair.worktrees.map(name => 'wt:' + name);
      if (!list.includes(a) || !list.includes(b)) return;
      const x = clamp(xOf(st.now), LEFT, W - RIGHT) - 18 - index * 12, mid = (laneY(a) + laneY(b)) / 2;
      svg.append(s('g', { class: 'bn-tl-knot', data: { worktrees: pair.worktrees.join('\n') } },
        s('title', {}, pair.worktrees.join(' and ') + (pair.how === 'lines' ? ' changed the same lines, and git cannot join them by itself' : ' changed the same code, and git cannot join it by itself')),
        s('line', { x1: x, x2: x, y1: laneY(a), y2: laneY(b) }), s('rect', { x: x - 3.5, y: mid - 3.5, width: 7, height: 7, transform: 'rotate(45 ' + x + ' ' + mid + ')' })));
    });
    // Where the line started: the last time the map was opened.
    const awayX = st.away ? xOf(st.away) : -1;
    if (awayX > LEFT && awayX < W - RIGHT) svg.append(s('rect', { class: 'bn-tl-awayband', x: awayX, y: AXIS + 12, width: Math.max(0, Math.min(xOf(st.now), W - RIGHT) - awayX), height: H - AXIS - 16 }), s('line', { class: 'bn-tl-away', x1: awayX, x2: awayX, y1: AXIS + 12, y2: H - 4 }), s('text', { class: 'bn-tl-nowtext', x: awayX + 5, y: H - 8 }, 'since you last looked'));
    // A selected range: a band on the spine.
    if (st.range) {
      const a = clamp(xOf(st.range.from), LEFT, W - RIGHT), b = clamp(xOf(st.range.to), LEFT, W - RIGHT);
      svg.append(s('rect', { class: 'bn-tl-range', x: a - 8, y: SPINE - 14, width: Math.max(16, b - a + 16), height: 28, rx: 14 }));
    }
    const nowX = xOf(st.now);
    if (nowX > LEFT && nowX < W) {
      // The word sits on the side that still has room, so the river's edge never cuts it off.
      const labelLeft = nowX + 36 > W - 4;
      svg.append(s('line', { class: 'bn-tl-now', x1: nowX, x2: nowX, y1: AXIS + 12, y2: H - 4 }),
        s('text', { class: 'bn-tl-nowtext', x: labelLeft ? nowX - 6 : nowX + 6, y: AXIS + 11, 'text-anchor': labelLeft ? 'end' : 'start' }, 'now'));
    }
    // Sessions: a glowing trail of footprints in their lane for each stretch it was active
    // (a session resumed days later is two trails); a worktree forks below it.
    for (const session of st.collapsed ? [] : st.sessions) {
      const row = rowOfSession(session), forked = session.worktree && !row.startsWith('wt:');
      const y = laneY(row), color = colorOf(session.agent), ty = forked ? y + 14 : y;
      const g = s('g', { class: 'bn-tl-trail', data: { session: session.id } });
      const spans = (session.spans?.length ? session.spans : [{ start: session.start, end: session.end }])
        .map(span => ({ a: xOf(span.start), b: Math.max(xOf(span.end), xOf(span.start) + 8) }))
        .filter(span => span.b >= LEFT && span.a <= W);
      for (const { a, b } of spans) {
        if (forked) g.append(s('path', { class: 'bn-tl-fork', d: 'M' + (a - 14) + ' ' + y + ' C ' + (a - 4) + ' ' + y + ',' + (a - 6) + ' ' + ty + ',' + (a + 4) + ' ' + ty + ' L ' + (b - 4) + ' ' + ty + ' C ' + (b + 6) + ' ' + ty + ',' + (b + 4) + ' ' + y + ',' + (b + 14) + ' ' + y, stroke: color }));
        g.append(s('rect', { class: 'bn-tl-glow', x: a, y: ty - 3, width: b - a, height: 6, rx: 3, fill: color }));
        g.append(s('rect', { x: a, y: ty - 1, width: b - a, height: 2, rx: 1, fill: color }));
        for (let x = a + 3, k = 0; x < b; x += 4.2, k++) g.append(s('rect', { class: 'bn-tl-step', x, y: ty + (k % 2 ? 3 : -5), width: 1.6, height: 1.6, fill: color }));
      }
      if (!spans.length) continue;
      if (forked) g.append(s('text', { class: 'bn-tl-forktext', x: spans.at(-1).b + 18, y: ty + 4 }, st.worktrees?.worktrees.find(item => item.sessions.some(one => one.id === session.id))?.name || 'own worktree'));
      svg.append(g);
    }
    // Commits: a node on the spine (a tick if it changed no card), a thread to its session.
    // People who committed close together get their own circle, a step apart, so initials never stack.
    const peopleAt = [];
    const placePerson = x => {
      let px = x;
      const clear = at => peopleAt.every(other => Math.abs(other - at) >= 24);
      if (!clear(px)) {
        for (let step = 24; step < 160 && !clear(px); step += 24) if (clear(x + step) && x + step < W - 12) px = x + step;
      }
      if (!clear(px)) {
        for (let step = 24; step < 160 && !clear(px); step += 24) if (clear(x - step) && x - step > LEFT + 12) px = x - step;
      }
      peopleAt.push(px);
      return px;
    };
    for (const commit of commitsByTime()) {
      const x = xOf(commit.ts);
      if (x < LEFT - 8 || x > W) continue;
      const row = rowOf(commit), color = colorOf(row === 'people' ? row : commit.lane), cards = st.cards[commit.sha];
      const personX = !st.collapsed && row === 'people' ? placePerson(x) : x;
      const g = s('g', { class: 'bn-tl-commit' + (cards ? cards.small ? ' small' : '' : ' reading'), data: { sha: commit.sha } });
      if (!st.collapsed && (commit.session || row === 'people')) g.append(s('line', { class: 'bn-tl-thread', x1: x, x2: personX, y1: SPINE + 7, y2: laneY(row) - (row === 'people' ? 9 : 4), stroke: color }));
      // A person's commit: their circle in the People row.
      if (!st.collapsed && row === 'people') g.append(s('circle', { class: 'bn-tl-person' + (commit.lane === 'you' ? ' you' : ''), cx: personX, cy: laneY(row), r: 8 }), s('text', { class: 'bn-tl-initials', x: personX, y: laneY(row) + 3 }, commit.author.initials));
      if (!cards || cards.small) g.append(s('rect', { class: 'bn-tl-tick', x: x - 1, y: SPINE - 5, width: 2, height: 10, rx: 1 }));
      else g.append(s('circle', { class: 'bn-tl-halo', cx: x, cy: SPINE, r: 15, fill: color }), s('circle', { class: 'bn-tl-ring', cx: x, cy: SPINE, r: 10, stroke: color }),
        s('circle', { class: 'bn-tl-node', cx: x, cy: SPINE, r: 5.5, stroke: color }), s('circle', { cx: x, cy: SPINE, r: 2.6, fill: color }));
      svg.append(g);
    }
    // A problem found: a red dot over the change it came with (its session's latest commit;
    // work not committed yet: over where the session ended). The only marker on the river.
    const dots = new Set();
    for (const problem of problems()) {
      const commit = commitsByTime().filter(item => item.session && item.session === problem.sessionId).sort((a, b) => b.ts - a.ts)[0];
      const session = st.sessions.find(item => item.id === problem.sessionId);
      const at = commit ? commit.ts : session ? session.end : problem.ts;
      const x = Math.round(xOf(at));
      if (x < LEFT - 8 || x > W || dots.has(x)) continue;
      dots.add(x);
      svg.append(s('circle', { class: 'bn-tl-problem', cx: x, cy: SPINE - 19, r: 4, data: { problem: problem.id } }, s('title', {}, 'Problem found: ' + problem.text)));
    }
    const rows = new Set([...st.commits.map(rowOf), ...st.sessions.map(rowOfSession)].filter(row => !row.startsWith('wt:')));
    const laneLabels = [h('span', { class: 'bn-tl-lanelabel spine', title: 'Changes on ' + (branchName() || 'this folder') }, 'Changes on ', branchChip()), ...list.map(lane => lane === 'people' ? peopleLabel() : lane.startsWith('wt:') ? worktreeLabel(lane)
      : h('span', { class: 'bn-tl-lanelabel', data: { lane } }, lane === 'more' ? undefined : who(lane, .8), lane === 'more' ? '+' + (rows.size + worktreeLanes().length - list.length + 1) + ' more' : NAMES[lane] || lane))];
    laneLabels[0].style.top = '28px';
    list.forEach((lane, index) => { laneLabels[index + 1].style.top = laneY(lane) - 10 + 'px'; });
    geckos = {};
    for (const lane of list) if (lane !== 'people' && lane !== 'more') geckos[lane] = gecko(lane.startsWith('wt:') ? lastAgent(lane) : lane, 1.1);
    plot.replaceChildren(svg, ...labels, ...laneLabels, ...Object.values(geckos));
    update();
  }

  // --- worktrees: a lane each
  const lastAgent = lane => st.worktrees?.worktrees.find(item => 'wt:' + item.name === lane)?.sessions[0]?.agent || 'more';
  // A worktree's work as a stream: it leaves the line of changes at the commit it was cut from and
  // runs in its own lane until now. Cut before the days in view, it comes in from the left.
  function streamOf(lane, W) {
    const item = st.worktrees.worktrees.find(one => 'wt:' + one.name === lane);
    if (!item?.forkedAt) return undefined;
    const y = laneY(lane), end = clamp(xOf(st.now), LEFT, W - RIGHT), from = xOf(item.forkedAt);
    if (end - LEFT < 24) return undefined;
    const bend = Math.min(26, Math.max(12, (end - from) / 2));
    const d = from < LEFT ? 'M' + LEFT + ' ' + y + ' H' + end
      : 'M' + from.toFixed(1) + ' ' + SPINE + ' C' + (from + bend * .7).toFixed(1) + ' ' + SPINE + ',' + (from + bend * .3).toFixed(1) + ' ' + y + ',' + (from + bend).toFixed(1) + ' ' + y + ' H' + Math.max(end, from + bend).toFixed(1);
    return s('path', { class: 'bn-tl-stream' + (st.worktrees.only === item.name ? ' on' : ''), d, data: { worktree: item.name } },
      s('title', {}, item.name + (item.base ? ': left ' + item.base : ': its own line of work') + (from < LEFT ? ' before these days' : '')));
  }
  // Its agent's own task list on the stream: a dot where each step was done, a ring at now for the
  // step it is on, and small hollow dots past now for what is left (three at most; the card has all).
  function planDots(lane, W) {
    const item = st.worktrees.worktrees.find(one => 'wt:' + one.name === lane), steps = item?.plan?.steps || [];
    if (!steps.length) return undefined;
    const y = laneY(lane), end = clamp(xOf(st.now), LEFT, W - RIGHT);
    const done = steps.filter(step => step.status === 'done'), now = steps.find(step => step.status === 'now'), left = steps.filter(step => step.status === 'left');
    const g = s('g', { class: 'bn-tl-plan' + (st.worktrees.only === item.name ? ' on' : ''), data: { worktree: item.name } },
      s('title', {}, item.name + ': ' + done.length + ' of ' + steps.length + ' steps done' + (now ? ' · now: ' + now.text : '')));
    for (const step of done) {
      const x = step.at ? xOf(step.at) : -1;
      if (x >= LEFT && x <= end - 7) g.append(s('circle', { class: 'bn-tl-plandot done', cx: x.toFixed(1), cy: y, r: 3.2 }, s('title', {}, 'Done: ' + step.text)));
    }
    if (now) g.append(s('circle', { class: 'bn-tl-plandot now', cx: end, cy: y, r: 5.5 }, s('title', {}, 'Now: ' + now.text)));
    left.slice(0, 3).forEach((step, index) => g.append(s('circle', { class: 'bn-tl-plandot left', cx: end + 11 + index * 8, cy: y, r: 2.4 }, s('title', {}, 'Left: ' + step.text))));
    return g;
  }
  function worktreeLabel(lane) {
    const item = st.worktrees.worktrees.find(one => 'wt:' + one.name === lane);
    const button = h('button', { type: 'button', class: 'bn-tl-lanelabel bn-tl-wtlabel' + (st.worktrees.only === item.name ? ' on' : ''), data: { lane, bins: 'worktreeOpen', name: item.name }, 'aria-pressed': String(st.worktrees.only === item.name), title: 'Show ' + item.name },
      h('span', { class: 'bn-tl-wtname' }, item.name));
    button.addEventListener('pointerdown', event => event.stopPropagation?.());
    return button;
  }

  // --- people: the row's label (the busiest few, and how many more) and the list to show or hide them
  function peopleLabel() {
    const everyone = people(), shownPeople = everyone.filter(person => !st.hidden.has(person.key));
    const only = everyone.length === 1 && everyone[0].you;
    const button = h('button', { type: 'button', class: 'bn-tl-lanelabel bn-tl-peoplebtn', data: { lane: 'people' }, 'aria-expanded': String(st.peopleOpen), 'aria-haspopup': 'dialog', title: 'Show or hide people' },
      h('span', { class: 'bn-tl-stack' }, shownPeople.slice(0, STACK).map(person => avatar(person.initials, person.you))),
      only ? 'You' : 'People' + (everyone.length > STACK ? ' +' + (everyone.length - Math.min(STACK, shownPeople.length)) : '') + (st.hidden.size ? ' · ' + st.hidden.size + ' hidden' : ''));
    button.addEventListener('click', event => { event.stopPropagation?.(); st.peopleOpen = !st.peopleOpen; drawRiver(); drawPeople(); });
    button.addEventListener('pointerdown', event => event.stopPropagation?.());
    return button;
  }
  // The list opens in the right-hand panel, in place of the card: the map and the river stay
  // in view, so hiding someone shows at once. The same element is kept while it is open, so
  // typing in its search box is never interrupted by a redraw.
  let picker;
  function drawPeople() {
    if (!card) return;
    if (!st.peopleOpen) { picker = undefined; update(); return; }
    if (!picker) {
      const search = h('input', { type: 'search', class: 'bn-tl-find', placeholder: 'Find a person', 'aria-label': 'Find a person' });
      search.value = st.peopleQuery;
      search.addEventListener('input', () => { st.peopleQuery = search.value; drawPeopleList(); });
      const done = h('button', { type: 'button', class: 'bn-tl-showall' }, 'Done');
      done.addEventListener('click', () => { st.peopleOpen = false; drawRiver(); drawPeople(); });
      picker = h('div', { class: 'bn-tl-people', role: 'region', 'aria-label': 'Show or hide people' },
        h('header', { class: 'bn-tl-fhead' }, h('h2', {}, 'People'), h('span', { class: 'bn-tl-count bn-tl-peoplecount' }), done),
        search, h('div', { class: 'bn-tl-peoplelist' }));
    }
    drawCard();
    drawPeopleList();
    picker.querySelector?.('.bn-tl-find')?.focus?.({ preventScroll: true });
  }
  function drawPeopleList() {
    const list = picker?.querySelector?.('.bn-tl-peoplelist');
    if (!list) return;
    const query = st.peopleQuery.trim().toLowerCase();
    const everyone = people(), found = everyone.filter(person => !query || person.name.toLowerCase().includes(query) || person.key.toLowerCase().includes(query) || (person.you && 'you'.includes(query)));
    const rows = found.slice(0, PICKER_ROWS).map(person => {
      const box = h('input', { type: 'checkbox', checked: !st.hidden.has(person.key), data: { person: person.key } });
      box.addEventListener('change', () => {
        if (st.hidden.has(person.key)) st.hidden.delete(person.key); else st.hidden.add(person.key);
        drawRiver();
        drawPeopleList();
      });
      return h('label', { class: 'bn-tl-personrow' }, box, avatar(person.initials, person.you), h('span', { class: 'bn-tl-personname' }, person.you ? 'You' : person.name), h('span', { class: 'bn-tl-count' }, String(person.count)));
    });
    picker.querySelector?.('.bn-tl-peoplecount')?.replaceChildren(everyone.length + (everyone.length === 1 ? ' person' : ' people') + (st.hidden.size ? ', ' + st.hidden.size + ' hidden' : ''));
    const showAll = st.hidden.size ? h('button', { type: 'button', class: 'bn-tl-showall bn-tl-everyone' }, 'Show everyone') : undefined;
    showAll?.addEventListener('click', () => { st.hidden.clear(); drawRiver(); drawPeopleList(); });
    list.replaceChildren(...[...rows, found.length > PICKER_ROWS ? h('p', { class: 'bn-tl-muted' }, (found.length - PICKER_ROWS) + ' more: type a name to find them.') : undefined,
      !found.length ? h('p', { class: 'bn-tl-muted' }, 'No one by that name.') : undefined, showAll].filter(Boolean));
  }

  // --- what changes with the line ------------------------------------------------------------
  function update() {
    if (!river) return;
    const T = st.T ?? st.now, x = xOf(T);
    head.style.left = x + 'px';
    head.classList?.toggle('live', live());
    // The pill is as wide as "Now · Sun 20 Dec · 13:06". Park it on the side that stays on screen.
    const end = x > width() - 176;
    head.classList?.toggle('end', end);
    head.classList?.toggle('start', !end && x < 150);
    headTag.replaceChildren((live() ? 'Now · ' : '') + dayName(T) + ' · ' + hm(T));
    head.setAttribute('aria-valuetext', (live() ? 'Now, ' : '') + dayName(T) + ', ' + hm(T));
    // Now: the map as it is, no commit picked; dragged back: the latest change at or before the line.
    const chosen = live() ? undefined : pick(T);
    if (nowButton) { nowButton.hidden = live(); nowButton.style.left = Math.min(xOf(st.now), width() - RIGHT) + 'px'; }
    if (chosen?.sha !== st.selected) {
      st.selected = chosen?.sha;
      if (chosen && !st.digests[chosen.sha]) { st.digests[chosen.sha] = { loading: true }; send('agentView/timelineDigest', { sha: chosen.sha }); }
    }
    for (const g of plot.querySelectorAll?.('.bn-tl-commit') || []) {
      const commit = st.commits.find(item => item.sha === g.dataset.sha);
      if (!commit) continue;
      g.classList.toggle('on', commit.sha === st.selected);
      g.classList.toggle('later', commit.ts > T);
      g.classList.toggle('out', !!st.filter && !inFilter(commit));
      g.classList.toggle('inrange', !!st.range && inRange(commit));
    }
    // Filtered: the lanes and sessions with no change to it dim.
    const keep = new Set(st.filter ? filtered().flatMap(commit => [laneOf(rowOf(commit)), commit.session]).filter(Boolean) : []);
    // A worktree that changes the part in focus keeps its lane, with its sessions.
    for (const item of st.filter ? st.worktrees?.worktrees || [] : [])
      if (item.stages?.some(place => place.part === st.filter.part && (!st.filter.stage || place.stage === st.filter.stage)))
        for (const id of ['wt:' + item.name, ...item.sessions.map(session => session.id)]) keep.add(id);
    for (const g of plot.querySelectorAll?.('.bn-tl-trail') || []) {
      const session = st.sessions.find(item => item.id === g.dataset.session);
      g.classList.toggle('later', !!session && session.start > T);
      g.classList.toggle('out', (!!st.filter && !keep.has(g.dataset.session)) || (!!st.worktrees?.only && !!session && rowOfSession(session).startsWith('wt:') && rowOfSession(session) !== 'wt:' + st.worktrees.only));
    }
    // One worktree shown on the map: the others' lanes dim.
    const aside = lane => !!st.worktrees?.only && lane?.startsWith('wt:') && lane !== 'wt:' + st.worktrees.only;
    for (const label of plot.querySelectorAll?.('.bn-tl-lanelabel') || []) if (label.dataset.lane) label.classList.toggle('out', aside(label.dataset.lane) || (!!st.filter && !keep.has(label.dataset.lane)));
    for (const [lane, node] of Object.entries(geckos)) node.classList.toggle('out', aside(lane) || (!!st.filter && !keep.has(lane)));
    for (const g of plot.querySelectorAll?.('.bn-tl-stream, .bn-tl-plan') || []) g.classList.toggle('out', aside('wt:' + g.dataset.worktree));
    for (const g of plot.querySelectorAll?.('.bn-tl-knot') || []) g.classList.toggle('out', !!st.worktrees?.only && !g.dataset.worktrees.split('\n').includes(st.worktrees.only));
    hint?.replaceChildren(live() ? 'Drag the line back to see ' + name() + ' as it was. Click a part to see its rules and history.' : 'The map shows ' + name() + ' as it was. Press Now or End to come back.');
    moveGeckos(T);
    light(T, chosen);
    ghosts(T);
    drawCard(chosen);
    drawBanner(T, chosen);
    beams();
    onTime(live() ? undefined : T);
  }
  const name = () => project() || 'Your project';
  const whenText = ms => { const d = new Date(ms); return WEEK[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ', ' + hm(ms); };
  // Now: a caption (where you are, since when); dragged back: a banner saying it is the past.
  function drawBanner(T, chosen) {
    if (!cap || !banner) return;
    cap.hidden = !live();
    banner.hidden = live();
    // The banner never covers the map: the map starts below it.
    mapwrap?.classList?.toggle('bn-tl-past', !live());
    // Over the whole system: what it is and what to press, in place of the project's name.
    cap.classList?.toggle('intro', live() && !!st.intro);
    if (live() && st.intro) { cap.hidden = !st.intro.length; cap.replaceChildren(...st.intro.map((text, at) => (at ? h('span', {}, ' ' + text) : text))); return; }
    if (live()) {
      cap.replaceChildren(...[name().toUpperCase(), st.filter ? ' › ' + st.filter.name.toUpperCase() : '', ' · ', h('b', {}, 'NOW'), st.away && !st.filter ? ' · SINCE YOU LAST LOOKED (' + whenText(st.away).toUpperCase() + ')' : ''].filter(Boolean));
      return;
    }
    const back = h('button', { type: 'button', class: 'bn-btn sm bn-tl-backnow' }, 'Back to now');
    back.addEventListener('click', () => api.toNow());
    banner.replaceChildren(h('span', { class: 'bn-tl-bannerclock', 'aria-hidden': 'true' }, '◷'),
      h('span', {}, name() + ' as it was on ', h('b', {}, whenText(chosen ? chosen.ts : T)), chosen ? ', right after this change. Nothing here is live.' : '. Nothing here is live.'), back);
  }

  // Each agent's gecko: where its latest session at or before the line is; crawling inside one.
  function moveGeckos(T) {
    for (const [lane, node] of Object.entries(geckos)) {
      // Its stretches at or before the line: inside one it crawls, else it rests where the last ended.
      const stretches = st.sessions.filter(session => laneOf(rowOfSession(session)) === lane)
        .flatMap(session => (session.spans?.length ? session.spans : [{ start: session.start, end: session.end }]).map(span => ({ ...span, agent: session.agent, worktree: session.worktree && !lane.startsWith('wt:') })))
        .filter(span => span.start <= T).sort((a, b) => a.end - b.end || a.start - b.start);
      const inside = stretches.find(span => T <= span.end);
      const last = inside || stretches.at(-1);
      if (!last) { node.style.opacity = '0'; continue; }
      const running = !!inside;
      const at = running ? T : last.end, y = laneY(lane) + (running && last.worktree ? 14 : 0);
      node.style.opacity = node.classList.contains('out') ? '.25' : '1';
      node.style.left = Math.max(LEFT, xOf(at) - (running ? 16 : 4)) + 'px';
      node.style.top = y - 14 + 'px';
      node.classList.toggle('crawl', running);
      paint(node, lane.startsWith('wt:') ? last.agent : lane, 1.1, running && !reduced() ? 'f' + (1 + Math.floor((typeof performance === 'object' ? performance.now() : Date.now()) / 92) % 6) : 'f0');
    }
    if (!reduced() && Object.values(geckos).some(node => node.classList.contains('crawl'))) loop();
  }
  function loop() {
    if (looping) return;
    looping = true;
    raf(() => { looping = false; if (river && st.open) { moveGeckos(st.T ?? st.now); beams(); } });
  }

  // --- the map: the selected commit's steps glow, earlier ones keep an afterglow ---------------------
  // A step's place on the map now: its own bin when its stage is open, else its stage, else the job.
  function placeOf(step) {
    const map = nodes();
    // Only what the map shows now.
    const shown = node => !!node && (!node.getBoundingClientRect || node.getBoundingClientRect().width > 0);
    const exact = [map?.get?.('step:' + step.file + '#' + step.symbol), map?.get?.('stage:' + step.stage)].find(shown);
    if (exact) return exact;
    return map?.get?.('job:' + step.part);
  }
  function unlight() {
    for (const node of ghosted) { node.classList?.remove('bn-tl-ghost'); if (node.dataset) delete node.dataset.tlAdded; }
    ghosted = new Set();
    for (const node of framed) node.classList?.remove('bn-tl-focus', 'bn-tl-dimj');
    framed = new Set();
    for (const node of lit) node.classList?.remove('bn-tl-lit');
    for (const node of afterLit) { node.classList?.remove('bn-tl-after'); node.style?.removeProperty?.('--tl-after'); }
    lit = new Set(); afterLit = new Set(); shown = undefined;
  }
  function light(T, chosen) {
    unlight();
    // Filtered: its job stands out, the other jobs dim.
    if (st.filter) for (const [key, node] of nodes()?.entries?.() || []) {
      if (!key.startsWith('job:')) continue;
      node.classList?.add(key === 'job:' + st.filter.part ? 'bn-tl-focus' : 'bn-tl-dimj');
      framed.add(node);
    }
    const steps = chosen ? st.cards[chosen.sha]?.steps || [] : [];
    const places = [...new Set(steps.map(placeOf).filter(Boolean))];
    // More than 3 steps: the job glows instead, with one beam.
    const targets = places.length > MAX_BEAMS ? [...new Set(steps.map(step => nodes()?.get?.('job:' + step.part)).filter(Boolean))] : places;
    for (const node of targets) { node.classList?.add('bn-tl-lit'); lit.add(node); }
    shown = chosen ? { sha: chosen.sha, targets: targets.slice(0, MAX_BEAMS) } : undefined;
    // Afterglow: steps earlier commits changed, newest first, fading over 5 days of scrub.
    const earlier = live() ? [] : visibleCommits().filter(commit => commit.ts <= T && commit.sha !== chosen?.sha && changing(commit) && inFilter(commit) && T - commit.ts < AFTER_DAYS * DAY).sort((a, b) => b.ts - a.ts);
    const seen = new Set(steps.map(step => step.id));
    for (const commit of earlier) {
      for (const step of st.cards[commit.sha].steps) {
        if (afterLit.size >= MAX_AFTER || seen.has(step.id)) continue;
        seen.add(step.id);
        const node = placeOf(step);
        if (!node || lit.has(node) || afterLit.has(node)) continue;
        node.classList?.add('bn-tl-after');
        node.style?.setProperty?.('--tl-after', String(Math.max(.15, .9 - (T - commit.ts) / DAY * .18).toFixed(2)));
        afterLit.add(node);
      }
    }
  }
  // Dragged back: steps a later commit added are dashed ghosts ("added 4 Dec"); a stage, or a
  // job, whose every step came later is a ghost too. Now: none.
  function ghosts(T) {
    if (live()) return;
    const added = new Map();
    for (const commit of visibleCommits().filter(item => item.ts > T)) for (const step of st.cards[commit.sha]?.steps || []) {
      if (!step.added) continue;
      const known = added.get(step.id);
      if (!known || commit.ts < known.ts) added.set(step.id, { step, ts: commit.ts });
    }
    if (!added.size) return;
    const map = nodes();
    const ghost = (node, ts) => { if (!node || ghosted.has(node)) return; node.classList?.add('bn-tl-ghost'); if (node.dataset) node.dataset.tlAdded = 'added ' + MONTH_DAY(ts); ghosted.add(node); };
    const byStage = new Map(), byPart = new Map();
    for (const { step, ts } of added.values()) {
      ghost(map?.get?.('step:' + step.file + '#' + step.symbol), ts);
      const stage = byStage.get(step.stage) || { part: step.part, n: 0, ts: 0 }; stage.n++; stage.ts = Math.max(stage.ts, ts); byStage.set(step.stage, stage);
      const part = byPart.get(step.part) || { n: 0, ts: 0 }; part.n++; part.ts = Math.max(part.ts, ts); byPart.set(step.part, part);
    }
    for (const [stage, info] of byStage) {
      const total = stepCount(info.part, stage);
      if (!total || info.n < total) continue;
      ghost(map?.get?.('stage:' + stage), info.ts);
    }
    for (const [part, info] of byPart) { const total = stepCount(part); if (total && info.n >= total) ghost(map?.get?.('job:' + part), info.ts); }
  }
  // Beams: from the selected node to each lit step's bottom edge (drawn after layout).
  let following = false;
  function beams() {
    if (!overlay || !mapwrap?.getBoundingClientRect) return;
    const box = mapwrap.getBoundingClientRect();
    overlay.replaceChildren();
    if (!shown) return;
    const node = plot?.querySelector?.('.bn-tl-commit.on .bn-tl-node');
    if (!node?.getBoundingClientRect) return;
    const a = node.getBoundingClientRect(), cx = a.left + a.width / 2 - box.left, cy = a.top - box.top;
    for (const target of shown.targets) {
      const r = target.getBoundingClientRect?.();
      if (!r || !r.width) continue;
      const tx = r.left + r.width / 2 - box.left, ty = r.bottom - box.top;
      const d = 'M' + cx + ' ' + cy + ' C ' + cx + ' ' + (cy - 90) + ', ' + tx + ' ' + (ty + 80) + ', ' + tx + ' ' + (ty + 2);
      overlay.append(s('path', { class: 'bn-tl-beamglow', d }), s('path', { class: 'bn-tl-beam', d }), s('circle', { class: 'bn-tl-beamend', cx: tx, cy: ty + 2, r: 2.5 }));
    }
  }

  // --- the card ----------------------------------------------------------------------
  function drawCard(chosen) {
    if (!card) return;
    // Hidden by you: the logs panel only. What you open in the panel (a change, a part, the
    // rules, people, a range of time, an Undo) shows it again for as long as it is open.
    const quiet = st.sideHidden && live() && !st.peopleOpen && !st.filter && !st.range && !override() && !toast();
    sideRoom(!quiet);
    if (quiet) { card.hidden = true; return; }
    // The people list holds the panel while it is open (kept as it is, focus and all).
    if (st.peopleOpen && picker) {
      card.hidden = false;
      card.classList?.add('list');
      if (card.children?.length !== 1 || card.children[0] !== picker) card.replaceChildren(picker);
      return;
    }
    card.hidden = false;
    // The rules sheet, or the rules view: they hold the panel until closed.
    const held = override();
    const foot = toast();
    if (held) { card.classList?.add('list'); card.replaceChildren(...(foot ? [foot] : []), ...held); return; }
    if (st.filter) drawList(chosen);
    else if (!live()) {
      card.classList?.remove('list');
      card.replaceChildren(...(chosen ? [...details(chosen, true), ...problemsIn(chosen)] : [h('p', { class: 'bn-tl-muted' }, 'No change to the map at or before this time.')]));
    } else drawNow();
    const range = rangeBar();
    if (range) { if (card.prepend) card.prepend(range); else card.replaceChildren(range, ...(card.children || [])); }
    // The small Undo after a rule changed: at the top of the panel, over nothing.
    if (foot) { if (card.prepend) card.prepend(foot); else card.replaceChildren(foot, ...(card.children || [])); }
  }
  // The panel's room on the map, and the tab while it is hidden (a red dot when a problem
  // was found, as on the river).
  function sideRoom(shown) {
    if (sideTab) {
      sideTab.hidden = shown;
      const found = !shown && problems().some(item => !item.sent);
      sideDot.hidden = !found;
      const words = 'Show what Yamori found in your agents’ logs' + (found ? ': problem found' : '');
      sideTab.setAttribute('aria-label', words);
      sideTab.setAttribute('title', words);
    }
    if (!mapwrap?.classList || mapwrap.classList.contains('bn-tl-sidehid') === !shown) return;
    mapwrap.classList.toggle('bn-tl-sidehid', !shown);
    setTimeout(fit, 160);
  }
  function setSide(hidden) {
    st.sideHidden = hidden;
    if (st.before) st.before.sideHidden = hidden;
    onSideHidden(hidden);
    update();
    raf(() => (hidden ? sideTab : card?.querySelector?.('.bn-tl-hide'))?.focus?.({ preventScroll: true }));
  }
  // Now: what needs your attention (the agent view's problems), nothing else. Sent ones
  // stay a while as one line each; with only those, nothing needs you.
  function drawNow() {
    const items = problems();
    card.classList?.add('list');
    const hide = h('button', { type: 'button', class: 'bn-tl-showall bn-tl-hide', 'aria-controls': 'bn-side', 'aria-expanded': 'true', title: 'Hide this panel: the map takes its room' }, 'Hide', glyph('right'));
    hide.addEventListener('click', () => setSide(true));
    // Where this comes from, said once: Yamori reads the agents' logs and checks them against the code.
    const names = logsFrom(), who = names.length ? 'your ' + (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]) : 'your agents’';
    card.replaceChildren(h('header', { class: 'bn-tl-fhead' }, h('h2', {}, 'From your agents’ logs'), hide),
      h('p', { class: 'bn-tl-muted bn-tl-source' }, 'Yamori reads ' + who + ' logs on this computer and checks what they did against your code.'),
      ...(items.some(item => !item.sent) ? [] : [h('p', { class: 'bn-tl-calm' }, 'Nothing in them needs you.')]),
      ...(items.length ? problemRows(items) : []));
  }
  // The problems found in the session a commit came from.
  function problemsIn(chosen) {
    const found = chosen.session ? problems().filter(problem => problem.sessionId === chosen.session) : [];
    return found.length ? [h('h3', { class: 'bn-tl-sub' }, 'Problem found in this change'), ...problemRows(found)] : [];
  }
  // The selected range: its dates and changes, Copy PR description, and ✕.
  function rangeBar() {
    if (!st.range) return undefined;
    const list = ranged(), changes = list.filter(changing), small = list.filter(commit => !changing(commit));
    const waiting = changes.filter(commit => !st.digests[commit.sha]?.digest && !st.digests[commit.sha]?.error).length;
    const copyButton = h('button', { type: 'button', class: 'bn-btn bn-av-primary', disabled: !list.length || waiting > 0 }, st.copied ? 'Copied' : waiting ? 'Reading ' + waiting + (waiting === 1 ? ' commit…' : ' commits…') : 'Copy PR description');
    copyButton.addEventListener('click', () => copyPr(copyButton));
    const clear = h('button', { type: 'button', class: 'bn-tl-showall bn-tl-iconbtn', 'aria-label': 'Clear the range', title: 'Clear the range' }, glyph('close'));
    clear.addEventListener('click', () => api.clearRange());
    return h('div', { class: 'bn-tl-rangebar' },
      h('p', {}, h('b', {}, MONTH_DAY(st.range.from) + (MONTH_DAY(st.range.from) === MONTH_DAY(st.range.to) ? '' : ' – ' + MONTH_DAY(st.range.to))),
        ' · ' + changes.length + (changes.length === 1 ? ' change' : ' changes') + (small.length ? ', ' + small.length + ' small' : '') + (st.filter ? ' to ' + st.filter.name : '')),
      h('div', { class: 'bn-tl-acts' }, copyButton, clear));
  }
  // The PR description: each change's sentence and digest, with its sha and log lines.
  function prText() {
    const list = ranged(), changes = list.filter(changing).slice(-MAX_RANGE), small = list.filter(commit => !changing(commit));
    // Log lines by file name (never the folder): "x5.jsonl:3,4".
    const logs = refs => {
      const byFile = new Map();
      for (const ref of refs || []) { const name = String(ref.file).split('/').pop(); byFile.set(name, [...new Set([...(byFile.get(name) || []), ref.line])].sort((a, b) => a - b)); }
      return [...byFile].map(([name, lines]) => name + ':' + lines.join(',')).join('; ');
    };
    const lines = ['## What changed' + (st.filter ? ' to ' + st.filter.name : '') + ' (' + MONTH_DAY(st.range.from) + (MONTH_DAY(st.range.from) === MONTH_DAY(st.range.to) ? '' : ' – ' + MONTH_DAY(st.range.to)) + ')', ''];
    for (const commit of changes) {
      const found = st.digests[commit.sha] || {}, digest = found.digest, session = found.session || st.sessions.find(item => item.id === commit.session);
      const who = session ? (NAMES[session.agent] || session.agent) : commit.author.name;
      lines.push('- ' + (digest?.sentence?.text || '(not read)') + ' `' + commit.sha.slice(0, 7) + '` · ' + who + ', ' + dayName(commit.ts) + ' ' + hm(commit.ts) + (digest?.codeOnly ? ' · from the code only' : ''));
      for (const row of digest?.rows || []) lines.push('  - ' + row.label + ': ' + row.text + (row.evidence?.logRefs?.length ? ' (log ' + logs(row.evidence.logRefs) + ')' : ''));
      if (digest?.tests) lines.push('  - ' + digest.tests.text + (digest.tests.evidence?.logRefs?.length ? ' (log ' + logs(digest.tests.evidence.logRefs) + ')' : ''));
    }
    if (small.length) lines.push('', 'Smaller commits (no step changed): ' + small.map(commit => '`' + commit.sha.slice(0, 7) + '`').join(', ') + '.');
    return lines.join('\n') + '\n';
  }
  function copyPr(button) {
    const text = prText();
    try { void navigator.clipboard?.writeText?.(text)?.catch?.(() => {}); } catch { /* The host copies too. */ }
    send('agentView/copy', { text, kind: 'pr' });
    st.copied = true;
    if (button) button.replaceChildren('Copied');
    setTimeout(() => { st.copied = false; if (st.open) update(); }, 1500);
  }
  // A commit's card: when, who, the sentence, the session rows, the test line, the actions.
  function details(chosen, full) {
    const found = st.digests[chosen.sha] || {}, digest = found.digest, session = found.session || st.sessions.find(item => item.id === chosen.session);
    const meta = h('div', { class: 'bn-tl-meta' }, h('span', {}, dayName(chosen.ts).toUpperCase() + ' · ' + hm(chosen.ts)), h('code', { class: 'bn-tl-sha', title: chosen.sha }, chosen.sha.slice(0, 7)));
    const author = h('div', { class: 'bn-tl-who' }, authorOf(chosen, 1.15), h('span', {}, session && chosen.session
      ? (NAMES[session.agent] || session.agent) + ' · session ' + (MONTH_DAY(session.start) === MONTH_DAY(session.end) && MONTH_DAY(session.end) === MONTH_DAY(chosen.ts) ? hm(session.start) + '–' + hm(session.end) : MONTH_DAY(session.start) + ' ' + hm(session.start) + ' – ' + MONTH_DAY(session.end) + ' ' + hm(session.end))
      : chosen.author.name));
    // The digest as the panel shows it (v8 U3): the sentence, You asked and It decided.
    const rows = (digest?.rows || []).filter(row => ['You asked', 'It decided'].includes(row.label)).flatMap(row => [h('dt', {}, row.label), h('dd', { class: row.label === 'It decided' ? 'decided' : '' }, row.text)]);
    // The session as versions (Redo in a separate copy is there), when Yamori history has them.
    const versions = session && session.snapshots > 1 ? h('button', { type: 'button', class: 'bn-av-vlinkbtn' }, 'See this session as versions') : undefined;
    versions?.addEventListener('click', () => openVersions(session.id, { id: session.id, agent: session.agent, title: session.title }));
    return [full ? meta : undefined, full ? author : undefined,
      found.error ? h('p', { class: 'bn-tl-muted' }, found.error) : digest?.sentence ? h('p', { class: 'bn-tl-sentence' }, digest.sentence.text) : h('p', { class: 'bn-tl-muted', role: 'status' }, 'Reading this commit…'),
      digest?.codeOnly ? h('p', { class: 'bn-tl-muted' }, digest.codeOnly) : undefined,
      found.wording?.busy ? h('p', { class: 'bn-tl-muted' }, 'Putting it in plain words…') : undefined,
      rows.length ? h('dl', { class: 'bn-tl-rows' }, rows) : undefined,
      versions || !full ? h('div', { class: 'bn-tl-acts' }, ...[versions, full ? undefined : h('code', { class: 'bn-tl-sha', title: chosen.sha }, chosen.sha.slice(0, 7))].filter(Boolean)) : undefined].filter(Boolean);
  }
  // Filtered: every change to it, newest first, one sentence a row (at most 8, around the
  // open one); a row opens on a click, with its digest.
  function drawList(chosen) {
    const list = filtered(), total = visibleCommits().length;
    card.hidden = false;
    card.classList?.add('list');
    const at = chosen ? list.findIndex(commit => commit.sha === chosen.sha) : 0;
    const start = clamp(at - 3, 0, Math.max(0, list.length - MAX_ROWS));
    const rows = list.slice(start, start + MAX_ROWS);
    for (const commit of rows) if (!st.digests[commit.sha]) { st.digests[commit.sha] = { loading: true }; send('agentView/timelineDigest', { sha: commit.sha }); }
    const showAll = h('button', { type: 'button', class: 'bn-tl-showall' }, 'Back to everything');
    showAll.addEventListener('click', () => unfocus());
    const items = rows.map(commit => {
      const open = commit.sha === chosen?.sha, found = st.digests[commit.sha] || {};
      const row = h('button', { type: 'button', class: 'bn-tl-rowbtn', 'aria-expanded': String(open), data: { sha: commit.sha } },
        h('span', { class: 'bn-tl-date' }, MONTH_DAY(commit.ts), open ? h('br', {}) : undefined, open ? hm(commit.ts) : undefined),
        authorOf(commit, .95),
        h('span', { class: 'bn-tl-rowtext' }, ...[found.digest?.sentence?.text || (found.error ? found.error : 'Reading this commit…'),
          !open && found.digest?.codeOnly ? h('span', { class: 'bn-tl-muted' }, ' From the code only.') : undefined].filter(Boolean)));
      row.addEventListener('click', () => { setT(commit.ts); });
      return h('li', { class: 'bn-tl-row' + (open ? ' open' : '') }, row, open ? h('div', { class: 'bn-tl-rowmore' }, details(commit, false).slice(1)) : undefined);
    });
    raf(() => card?.querySelector?.('.bn-tl-row.open')?.scrollIntoView?.({ block: 'nearest' }));
    // Its rules (plain sentences; then the whole repo's), the problems found in it, then
    // every change to it.
    const own = rules(st.filter), found = problems().filter(problem => problem.part === st.filter.part);
    card.replaceChildren(...[
      h('header', { class: 'bn-tl-fhead' }, h('h2', {}, st.filter.name), showAll),
      h('h3', { class: 'bn-tl-sub' }, 'Rules for agents here'),
      ...(own.length ? own : [h('p', { class: 'bn-tl-muted' }, 'No rules for ' + st.filter.name + ' yet.')]),
      found.length ? h('h3', { class: 'bn-tl-sub' }, 'Problems in ' + st.filter.name) : undefined,
      ...(found.length ? problemRows(found) : []),
      h('h3', { class: 'bn-tl-sub' }, 'Changes to ' + st.filter.name + (branchName() && st.branch?.name ? ' on ' + branchName() : '')),
      list.length ? h('ol', { class: 'bn-tl-list' }, items) : h('p', { class: 'bn-tl-muted' }, 'No commit read so far changed it.'),
      // The agent sessions that edited or read it (the map's own section, folded).
      pastSessions(st.filter)].filter(Boolean));
  }

  // --- input -------------------------------------------------------------------------
  // At or past now, the line is live again.
  function setT(T) { st.T = T >= st.now ? undefined : clamp(T, view().from, st.now); update(); }
  function down(event) {
    if (event.button !== undefined && event.button !== 0) return;
    const box = river.getBoundingClientRect?.() || { left: 0 };
    const x = (event.clientX ?? 0) - box.left;
    const sha = event.target?.closest?.('.bn-tl-commit')?.dataset?.sha;
    const commit = sha && st.commits.find(item => item.sha === sha);
    if (!commit && x < LEFT - 10) return;
    const at = commit ? commit.ts : tOf(x);
    // Shift: a range from the line to here (and on, while dragging).
    const anchor = event.shiftKey ? (st.range ? (Math.abs(at - st.range.from) < Math.abs(at - st.range.to) ? st.range.to : st.range.from) : st.T ?? st.now) : undefined;
    if (anchor !== undefined) setRange(anchor, at);
    else if (st.range) api.clearRange();
    setT(at);
    dragging = true;
    head?.focus?.({ preventScroll: true });
    const move = moved => { if (!dragging) return; const t = tOf((moved.clientX ?? 0) - box.left); if (anchor !== undefined) setRange(anchor, t); setT(t); };
    const up = () => { dragging = false; removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    if (typeof addEventListener === 'function') { addEventListener('pointermove', move); addEventListener('pointerup', up); }
  }
  // Left and right step through the commits that changed a card; Esc clears the filter.
  function key(event) {
    const list = visibleCommits().filter(commit => changing(commit) && inFilter(commit)).sort((a, b) => a.ts - b.ts);
    const T = st.T ?? st.now, at = live() ? -1 : list.findIndex(commit => commit.sha === st.selected);
    let next;
    if (event.key === 'ArrowLeft') next = at > 0 ? list[at - 1] : at < 0 ? [...list].reverse().find(commit => commit.ts < T) : undefined;
    else if (event.key === 'ArrowRight') next = at >= 0 ? list[at + 1] : list.find(commit => commit.ts > T);
    else if (event.key === 'Home') next = list[0];
    else if (event.key === 'End') { event.preventDefault?.(); if (st.range) api.clearRange(); api.toNow(); return; }
    else if (event.key === 'Escape' && st.range) { event.preventDefault?.(); event.stopPropagation?.(); api.clearRange(); return; }
    else return;
    event.preventDefault?.();
    if (!next) return;
    // Shift: the range grows (or shrinks) from where the line was.
    if (event.shiftKey) {
      const anchor = st.range ? (Math.abs(T - st.range.from) < Math.abs(T - st.range.to) ? st.range.to : st.range.from) : T;
      setRange(anchor, next.ts);
    } else if (st.range) api.clearRange();
    if (next.ts < view().from || next.ts > view().to) { const span = view().to - view().from; st.view = { from: next.ts - span / 2, to: next.ts + span / 2 }; drawRiver(); }
    setT(next.ts);
  }
  // Esc: the people list closes first, then the range; the focus is the map's own (Esc on
  // the map goes up a level, and the panel follows).
  function escape(event) {
    if (event.key !== 'Escape' || !(st.peopleOpen || st.range)) return;
    event.preventDefault?.(); event.stopPropagation?.();
    if (st.peopleOpen) { st.peopleOpen = false; drawRiver(); drawPeople(); } else api.clearRange();
  }
  // The wheel moves the window through time; reaching the oldest commit read asks for more.
  function wheel(event) {
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    event.preventDefault?.();
    const v = view(), span = v.to - v.from, shift = clamp(delta, -120, 120) / 120 * span * .12;
    const to = Math.min(st.now + DAY / 2, v.to + shift);
    st.view = { from: to - span, to };
    const oldest = st.commits.reduce((min, commit) => Math.min(min, commit.ts), Infinity);
    if (st.view.from < oldest && st.more && !st.loading) { st.loading = true; send('agentView/timeline', { cursor: st.more }); }
    drawRiver();
  }

  const api = {
    // The words over the map; [] none, undefined the project's name and the time.
    setIntro(words) {
      if (JSON.stringify(st.intro) === JSON.stringify(words)) return;
      st.intro = words;
      if (st.open) drawBanner();
    },
    get open() { return st.open; },
    toggle(on = !st.open) {
      st.open = on;
      if (on) { mount(); if (!st.commits.length) send('agentView/timeline', {}); drawRiver(); }
      else unmount();
      return on;
    },
    // A page of commits and the sessions (core timeline/requests.ts).
    page(message) {
      // An answer for another branch than the one asked for now: dropped.
      if ((message?.ref || undefined) !== st.ref) return;
      const page = message?.page || {};
      st.loaded = true;
      const fresh = (page.commits || []).filter(commit => !st.commits.some(item => item.sha === commit.sha));
      st.commits = message.cursor ? [...st.commits, ...fresh] : page.commits || [];
      if (!message.cursor) { st.cards = {}; st.digests = {}; }
      st.sessions = message.sessions || st.sessions;
      st.branch = message.branch || st.branch;
      st.now = Number(message.now) || now();
      st.more = page.more;
      st.loading = false;
      drawRiver();
    },
    cards(message) {
      Object.assign(st.cards, message?.cards || {});
      // The first time cards arrive, the line starts where it was when the map was last
      // opened, if a card changed since (while you were away); else at the latest change.
      // The line stays at now; what changed since you last looked is shaded on the river.
      if (st.away === undefined) {
        const away = Number(openedBefore()) || 0;
        st.away = away && st.commits.some(commit => commit.ts > away && changing(commit)) ? away : 0;
        if (st.away && st.away < view().from) st.view = { from: midnight(st.away), to: st.now + DAY / 2 };
      }
      drawRiver();
    },
    digest(message) {
      if (!message?.sha) return;
      st.digests[message.sha] = message;
      if (message.sha === st.selected || st.filter || st.range) drawCard(st.commits.find(commit => commit.sha === st.selected));
    },
    // A job, stage or step clicked on the map: every change to it (the same one again: all).
    filter(spec) {
      if (!st.open || !spec?.part) return;
      const same = st.filter && st.filter.part === spec.part && st.filter.stage === spec.stage && st.filter.step?.file === spec.step?.file && st.filter.step?.symbol === spec.step?.symbol;
      st.filter = same ? undefined : { part: spec.part, ...(spec.stage ? { stage: spec.stage } : {}), ...(spec.step ? { step: spec.step } : {}), name: spec.name || spec.part };
      // The line stays; with nothing under it before the line, the newest change opens.
      if (st.filter && !pick(st.T ?? st.now)) { const newest = filtered()[0]; if (newest) st.T = newest.ts; }
      drawRiver();
    },
    clearFilter() { st.filter = undefined; drawRiver(); },
    // The map's focus (the part, stage or step you are in): its rules, problems and changes.
    focus(spec) {
      const next = spec?.part ? { part: spec.part, ...(spec.stage ? { stage: spec.stage } : {}), ...(spec.step ? { step: spec.step } : {}), name: spec.name || spec.part } : undefined;
      if (JSON.stringify(next) === JSON.stringify(st.filter)) return;
      st.filter = next;
      if (st.open) drawRiver();
    },
    // The repo's worktrees with work in them (undefined: fewer than two).
    setWorktrees(worktrees) {
      st.worktrees = worktrees?.worktrees?.length > 1 ? worktrees : undefined;
      // The line above the map says who is at work, so the history starts folded and the logs wait
      // at their tab. What you open or close yourself stays that way.
      if (st.worktrees && !st.before) { st.before = { collapsed: st.collapsed, sideHidden: st.sideHidden }; st.collapsed = st.sideHidden = true; setTimeout(fit, 160); }
      else if (!st.worktrees && st.before) { Object.assign(st, st.before); st.before = undefined; setTimeout(fit, 160); }
      const lanesNow = worktreeLanes();
      st.homes = st.worktrees && new Map(st.worktrees.worktrees.flatMap(item => (lanesNow.includes('wt:' + item.name) ? item.sessions.map(session => [session.id, 'wt:' + item.name]) : [])));
      if (st.open) drawRiver();
    },
    // Now (or End): the line back at now, the map as it is.
    toNow() { st.T = undefined; if (st.range) st.range = undefined; if (st.open) drawRiver(); },
    get live() { return live(); },
    get sideHidden() { return st.sideHidden; },
    collapse(on = !st.collapsed) { st.collapsed = on; if (st.before) st.before.collapsed = on; if (st.open) { drawRiver(); setTimeout(fit, 160); } },
    // Its height on the page: now, and between which it can be dragged. The least is the folded strip.
    room: () => ({ now: height() + FOOT, min: STRIP + FOOT, max: tallest() + FOOT }),
    // By a drag (to this height) or a key (`by`: how much that is up or down). Under one lane there is
    // only the strip, so it folds there, and unfolds on the way up.
    resize(total, by = 0) {
      const next = Math.round(total - FOOT);
      const folded = by < 0 ? next < LOW : by > 0 ? false : next < (STRIP + LOW) / 2;
      st.collapsed = folded;
      if (st.before) st.before.collapsed = folded;
      // Unfolded with its button, it is as tall as its lanes again.
      st.tall = folded ? undefined : Math.max(LOW, Math.min(tallest(), next));
      drawRiver();
    },
    // Compare: the river of another branch (undefined: the checkout's own).
    setRef(ref, home) {
      if ((ref || undefined) === st.ref) return;
      st.ref = ref || undefined; st.home = home;
      st.commits = []; st.cards = {}; st.digests = {}; st.T = undefined; st.range = undefined; st.more = undefined; st.loaded = false;
      if (st.open) { send('agentView/timeline', st.ref ? { ref: st.ref } : {}); drawRiver(); }
    },
    // Search: changes by their subject or their sentence.
    search(q) {
      const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      return visibleCommits().map(commit => ({ commit, text: st.digests[commit.sha]?.digest?.sentence?.text || commit.subject || '' }))
        .filter(({ commit, text }) => words.every(word => (text + ' ' + (commit.subject || '')).toLowerCase().includes(word)))
        .sort((a, b) => b.commit.ts - a.commit.ts).slice(0, 8)
        .map(({ commit, text }) => ({ sha: commit.sha, ts: commit.ts, text, when: MONTH_DAY(commit.ts) }));
    },
    go(sha) {
      const commit = st.commits.find(item => item.sha === sha);
      if (!commit) return;
      if (commit.ts < view().from || commit.ts > view().to) { const span = view().to - view().from; st.view = { from: commit.ts - span / 2, to: Math.min(st.now + DAY / 2, commit.ts + span / 2) }; }
      setT(commit.ts); drawRiver();
    },
    clearRange(draw = true) { st.range = undefined; st.copied = false; if (draw) drawRiver(); },
    // A moment (a rule's source: the message you sent): the line there, the map as it was.
    at(ts) {
      if (!Number.isFinite(ts)) return;
      if (ts < view().from || ts > view().to) { const span = view().to - view().from; st.view = { from: ts - span / 2, to: Math.min(st.now + DAY / 2, ts + span / 2) }; }
      setT(ts); drawRiver();
    },
    // Tests: the PR description of the range as it stands.
    prText: () => (st.range ? prText() : ''),
    get filtered() { return !!st.filter; },
    // Tests and the map's redraws: what the timeline holds now.
    state: () => st,
    redraw: () => { if (st.open) drawRiver(); },
    // The map moved under the beams (pan, zoom, a part dragged or placed again): they follow,
    // once a frame at most.
    follow() {
      if (!st.open || !shown || following) return;
      following = true;
      raf(() => { following = false; beams(); });
    },
  };
  return api;
}

const TIMELINE_STYLE = `
/* The panel beside the map: never narrower than 300px; in a narrow pane it goes under the
   map (full width, above the river) and the map shrinks above it, so nothing is covered. */
.st-bins .bn-mapwrap.bn-tl-on { --tl-card: min(var(--logs-w, clamp(300px, 36%, 420px)), calc(100% - 360px)); --tl-band: 0px; }
/* The plan view too: the agents' logs and the river never cover its steps. */
.st-bins .bn-mapwrap.bn-tl-on > :is(.st-canvas2, .bn-yamori, .bn-planview) { bottom: calc(var(--tl-river, 240px) + var(--tl-band)); right: var(--tl-card); height: auto !important; width: auto !important; }
/* Yamori's suggestion card sits on the map, above the river (and the panel when it is under the map). */
.st-bins .bn-mapwrap.bn-tl-on .bn-prediction { bottom: calc(var(--tl-river, 240px) + var(--tl-band) + 10px); max-width: min(292px, calc(100% - var(--tl-card) - 170px)); }
/* Clear of the Yamori button at the map's other bottom corner; in a very narrow pane, above it. */
@container (max-width: 520px) { .st-bins .bn-mapwrap.bn-tl-on .bn-prediction { bottom: calc(var(--tl-river, 240px) + var(--tl-band) + 62px); max-width: calc(100% - 20px); } }
.st-bins .bn-tl-cap { position: absolute; left: 16px; top: 8px; z-index: 3; margin: 0; padding: 5px 6px; border-radius: 6px; background: var(--bn-page); font: 500 10.5px/1 var(--bn-mono); letter-spacing: .14em; color: var(--bn-muted); pointer-events: none; }
.st-bins .bn-tl-cap[hidden], .st-bins .bn-tl-banner[hidden], .st-bins .bn-tl-nowbtn[hidden] { display: none; }
.st-bins .bn-tl-banner { position: absolute; left: 14px; right: calc(var(--tl-card) + 6px); top: 10px; z-index: 6; display: flex; align-items: center; gap: 10px; padding: 7px 8px 7px 14px; border: 1px solid color-mix(in oklch, var(--av-cyan) 45%, var(--bn-hair)); border-radius: var(--bn-r-lg); background: color-mix(in oklch, var(--av-cyan) 8%, var(--bn-surface)); font-size: 13px; color: var(--bn-ink); }
.st-bins .bn-tl-banner > span:nth-child(2) { flex: 1; min-width: 0; }
.st-bins .bn-mapwrap.bn-tl-past > :is(.st-canvas2, .bn-yamori) { top: 58px; height: auto !important; }
.st-bins .bn-tl-banner b { font-weight: 600; }
.st-bins .bn-tl-bannerclock { color: var(--av-cyan); }
.st-bins .bn-bin.bn-tl-ghost { border-style: dashed !important; opacity: .55; background: transparent !important; box-shadow: none !important; }
.st-bins .bn-bin.bn-tl-ghost::after { content: attr(data-tl-added); position: absolute; right: 10px; top: 10px; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-tl-awayband { fill: color-mix(in oklch, var(--av-cyan) 4%, transparent); }
.st-bins .bn-tl-problem { fill: var(--bn-danger, #f26d6d); stroke: var(--bn-page); stroke-width: 1.5; }
.st-bins .bn-tl-legend { position: absolute; left: 18px; bottom: 4px; margin: 0; display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--bn-muted); pointer-events: none; }
.st-bins .bn-tl-legend i { width: 7px; height: 7px; border-radius: 50%; background: var(--bn-danger, #f26d6d); }
.st-bins .bn-tl-fold { position: absolute; left: 4px; top: 4px; z-index: 5; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--bn-muted); cursor: pointer; font-size: 12px; }
.st-bins .bn-tl-fold:hover { color: var(--bn-ink); background: var(--tl-hover, color-mix(in oklch, var(--bn-ink) 6%, transparent)); }
.st-bins .bn-tl-fold:focus-visible, .st-bins .bn-tl-nowbtn:focus-visible, .st-bins .bn-tl-branchbtn:focus-visible, .st-bins .bn-tl-branchx:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; }
.st-bins .bn-tl-river.folded :is(.bn-tl-legend, .bn-tl-hint) { display: none; }
.st-bins .bn-tl-nowbtn { position: absolute; top: 3px; z-index: 5; transform: translateX(-50%); padding: 2px 8px; border: 1px solid var(--bn-border); border-radius: 6px; background: var(--bn-surface); color: var(--bn-ink); font: 500 10.5px var(--bn-mono); cursor: pointer; }
.st-bins .bn-tl-chipwrap { display: inline-flex; align-items: center; gap: 2px; }
.st-bins .bn-tl-branchbtn { cursor: pointer; background: transparent; }
.st-bins .bn-tl-branchbtn.other { border-color: color-mix(in oklch, var(--av-amber) 55%, var(--bn-hair)); }
.st-bins .bn-tl-branchx { all: unset; cursor: pointer; padding: 0 4px; font-size: 11px; color: var(--bn-muted); }
.st-bins .bn-tl-sub { margin: 8px 0 0; font: 600 12px/1.4 var(--bn-mono); letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-tl-cap.intro { font: 14px/1.4 var(--vscode-font-family, system-ui, sans-serif); letter-spacing: 0; color: var(--bn-ink); background: none; }
.st-bins .bn-tl-cap.intro span { color: var(--bn-muted); }
.st-bins .bn-tl-cap b { color: var(--bn-ink); font-weight: 500; }
.st-bins .bn-tl-branch { display: inline-flex; align-items: center; gap: 4px; max-width: 220px; height: 20px; padding: 0 7px; border: 1px solid var(--bn-hair); border-radius: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; font: 500 11px/1 var(--bn-mono); letter-spacing: 0; text-transform: none; color: var(--bn-ink); background: var(--bn-page); }
.st-bins .bn-tl-branch i { font-style: normal; color: var(--av-cyan); }
.st-bins .bn-tl-lanelabel.spine { left: 28px; height: auto; flex-direction: column; align-items: flex-start; justify-content: center; gap: 3px; max-width: calc(var(--tl-left, 200px) - 40px); overflow: hidden; }
.st-bins .bn-tl-lanelabel.spine .bn-tl-chipwrap { max-width: 100%; min-width: 0; }
.st-bins .bn-tl-lanelabel.spine .bn-tl-branch { max-width: 100%; }
.st-bins .bn-tl-beams { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 4; pointer-events: none; overflow: visible; }
.st-bins .bn-tl-beam { fill: none; stroke: color-mix(in oklch, var(--av-cyan) 70%, transparent); stroke-width: 1.2; }
.st-bins .bn-tl-beamglow { fill: none; stroke: color-mix(in oklch, var(--av-cyan) 20%, transparent); stroke-width: 7; filter: blur(4px); }
.st-bins .bn-tl-beamend { fill: var(--av-cyan); }
.st-bins .bn-bin.bn-tl-lit { border-color: var(--av-cyan) !important; box-shadow: 0 0 0 4px color-mix(in oklch, var(--av-cyan) 10%, transparent), 0 0 26px color-mix(in oklch, var(--av-cyan) 50%, transparent); }
.st-bins .bn-bin.bn-tl-after { box-shadow: 0 0 0 1px color-mix(in oklch, var(--av-cyan) calc(var(--tl-after, .5) * 45%), transparent), 0 0 14px color-mix(in oklch, var(--av-cyan) calc(var(--tl-after, .5) * 25%), transparent); }
.st-bins .bn-tl-card { position: absolute; right: 0; top: 0; z-index: 6; box-sizing: border-box; width: var(--tl-card); max-height: calc(100% - var(--tl-river, 240px)); overflow: auto; padding: 0 0 12px; display: flex; flex-direction: column; gap: 10px; border: 0; border-left: 1px solid var(--bn-hair); border-radius: 0; background: var(--bn-chrome); box-shadow: none; color: var(--bn-ink); font-size: 12.5px; line-height: 1.45; }
.st-bins .bn-tl-card[hidden] { display: none; }
.st-bins .bn-mapwrap.bn-tl-on.bn-tl-sidehid { --tl-card: 0px; --tl-band: 0px; }
/* A docked panel is in its place: the map makes room for that one. */
.st-bins .bn-mapwrap.bn-tl-on.bn-br-docked { --tl-card: var(--br-panel); }
/* The plan on its own canvas: the agents' logs step aside while it is open (Back to the map
   brings them back); the river stays under it. */
.st-bins .bn-mapwrap.bn-tl-on:has(> .bn-planview:not([hidden])) { --tl-card: 0px; --tl-band: 0px; }
.st-bins .bn-mapwrap:has(> .bn-planview:not([hidden])) :is(.bn-tl-card, .bn-tl-sidetab, .bn-tl-cap) { display: none; }
.st-bins .bn-tl-sidetab { all: unset; position: absolute; right: 14px; top: 12px; z-index: 6; display: inline-flex; align-items: center; gap: 7px; padding: 6px 12px; border: 1px solid var(--bn-border); border-radius: 999px; background: color-mix(in oklch, var(--bn-surface) 92%, transparent); box-shadow: var(--bn-shadow-2, 0 20px 50px -30px rgba(0,0,0,.6)); color: var(--bn-ink); font-size: 12px; line-height: 1.4; cursor: pointer; }
/* With features named on the boxes it keeps to the caption's line, off them. */
.st-bins:has(.bn-wt-line:not([hidden])) .bn-tl-sidetab { top: 4px; padding: 2px 10px; box-shadow: none; }
.st-bins .bn-tl-sidetab[hidden], .st-bins .bn-mapwrap.bn-br-docked .bn-tl-sidetab { display: none; }
.st-bins .bn-tl-sidetab:hover { background: var(--bn-surface); }
.st-bins .bn-tl-sidetab:focus-visible, .st-bins .bn-tl-hide:focus-visible { outline: 2px solid var(--vscode-focusBorder, #0078d4); outline-offset: 2px; }
.st-bins .bn-tl-sidedot { width: 7px; height: 7px; border-radius: 50%; background: var(--bn-danger, #f26d6d); }
.st-bins .bn-tl-sidedot[hidden] { display: none; }
.st-bins .bn-tl-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; font: 500 10.5px var(--bn-mono); letter-spacing: .06em; color: var(--bn-muted); }
.st-bins .bn-tl-sha { padding: 1px 6px; border: 1px solid var(--bn-hair); border-radius: 5px; font: 11px var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-tl-who { display: flex; align-items: center; gap: 8px; color: var(--bn-muted); }
.st-bins .bn-tl-sentence { margin: 0; font-size: 13px; line-height: 1.45; letter-spacing: -.01em; color: var(--bn-ink); text-wrap: pretty; }
.st-bins .bn-tl-muted { margin: 0; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-tl-rows { margin: 2px 0 0; padding-top: 10px; border-top: 1px solid var(--bn-hair); display: grid; grid-template-columns: 82px minmax(0, 1fr); gap: 7px 10px; font-size: 12.5px; }
.st-bins .bn-tl-rows dt { color: var(--bn-muted); }
.st-bins .bn-tl-rows dd { margin: 0; color: var(--bn-ink); }
.st-bins .bn-tl-rows dd.decided { color: color-mix(in oklch, var(--av-amber) 70%, var(--bn-ink)); }
.st-bins .bn-tl-acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
/* The strip in the map's own cool obsidian tones. Mixed in oklch, these near-greys lose their hue
   (the browser keeps it as "none", drawn as red), so the river and its label column drifted warm.
   Paper and high contrast keep their own mixes below. */
.st-bins { --tl-bg: var(--bn-page); --tl-side: var(--bn-chrome); --tl-grid: var(--bn-hair); --tl-grid-week: var(--bn-border); --tl-now: color-mix(in srgb, var(--bn-ink) 30%, transparent); --tl-hover: color-mix(in srgb, var(--bn-ink) 6%, transparent); }
body[data-palette="paper"] .st-bins, body.vscode-high-contrast .st-bins, body.vscode-high-contrast-light .st-bins { --tl-bg: initial; --tl-side: initial; --tl-grid: initial; --tl-grid-week: initial; --tl-now: initial; --tl-hover: initial; }
.st-bins .bn-tl-river { position: absolute; left: 0; right: 0; bottom: 0; z-index: 5; border-top: 1px solid var(--bn-hair); background: var(--tl-bg, color-mix(in oklch, var(--bn-page) 94%, transparent)); user-select: none; touch-action: none; }
.st-bins .bn-tl-plot { position: absolute; inset: 0; overflow: hidden; }
.st-bins .bn-tl-plot::before { content: ''; position: absolute; z-index: 2; left: 0; top: 0; bottom: 0; width: var(--tl-left, 200px); background: var(--tl-side, color-mix(in oklch, var(--bn-page) 96%, var(--bn-ink))); border-right: 1px solid var(--bn-hair); pointer-events: none; }
.st-bins .bn-tl-svg { position: absolute; left: 0; top: 0; overflow: visible; }
.st-bins .bn-tl-grid { stroke: var(--tl-grid, color-mix(in oklch, var(--bn-muted) 14%, transparent)); }
.st-bins .bn-tl-grid.week { stroke: var(--tl-grid-week, color-mix(in oklch, var(--bn-muted) 26%, transparent)); }
.st-bins .bn-tl-spine { stroke: color-mix(in oklch, var(--av-cyan) 55%, transparent); stroke-width: 1.6; }
.st-bins .bn-tl-lane { stroke: color-mix(in oklch, var(--bn-muted) 18%, transparent); stroke-dasharray: 2 6; }
.st-bins .bn-tl-now { stroke: var(--tl-now, color-mix(in oklch, var(--bn-ink) 30%, transparent)); stroke-dasharray: 2 3; }
.st-bins .bn-tl-nowtext, .st-bins .bn-tl-forktext { fill: var(--bn-muted); font: 10px var(--bn-mono); }
.st-bins .bn-tl-day { position: absolute; top: 8px; transform: translateX(-50%); font: 500 10px var(--bn-mono); letter-spacing: .04em; color: var(--bn-muted); white-space: nowrap; }
.st-bins .bn-tl-day.month { color: var(--bn-ink); }
.st-bins .bn-tl-lanelabel { position: absolute; z-index: 3; left: 18px; height: 20px; display: flex; align-items: center; gap: 8px; max-width: calc(var(--tl-left, 200px) - 28px); font-size: 12px; color: var(--bn-muted); white-space: nowrap; }
.st-bins .bn-tl-lanelabel.spine { color: var(--bn-ink); }
.st-bins button.bn-tl-wtlabel { padding: 0; border: 0; background: transparent; cursor: pointer; text-align: left; }
.st-bins button.bn-tl-wtlabel:hover, .st-bins button.bn-tl-wtlabel.on { color: var(--bn-ink); }
.st-bins .bn-tl-wtname { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins button.bn-tl-wtlabel.on { font-weight: 600; }
.st-bins button.bn-tl-wtlabel:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 4px; }
.st-bins .bn-tl-stream { fill: none; stroke: color-mix(in oklch, var(--bn-muted) 55%, transparent); stroke-width: 1.4; stroke-linecap: round; transition: stroke .16s ease-out, opacity .16s ease-out; }
.st-bins .bn-tl-stream.on { stroke: var(--av-cyan); stroke-width: 2; }
.st-bins .bn-tl-stream.out { opacity: .35; }
.st-bins .bn-tl-plandot.done { fill: var(--bn-muted); }
.st-bins .bn-tl-plandot.now { fill: var(--bn-page); stroke: var(--bn-ink); stroke-width: 1.6; }
.st-bins .bn-tl-plandot.left { fill: var(--bn-page); stroke: var(--bn-muted); stroke-width: 1.2; }
.st-bins .bn-tl-plan.on .bn-tl-plandot.done { fill: var(--av-cyan); }
.st-bins .bn-tl-plan.on .bn-tl-plandot.now { stroke: var(--av-cyan); }
.st-bins .bn-tl-plan.out { opacity: .3; }
.st-bins .bn-tl-knot line { stroke: var(--av-amber); stroke-width: 1.2; stroke-dasharray: 3 3; }
.st-bins .bn-tl-knot rect { fill: var(--av-amber); }
.st-bins .bn-tl-knot.out { opacity: .25; }
.st-bins .bn-tl-avatar.you { box-shadow: 0 0 0 2px color-mix(in oklch, var(--av-cyan) 70%, transparent); }
.st-bins .bn-tl-person { fill: #dfe7f2; stroke: var(--bn-page); stroke-width: 1.5; }
.st-bins .bn-tl-person.you { stroke: var(--av-cyan); stroke-width: 1.6; }
.st-bins .bn-tl-initials { fill: #061018; font: 600 7px var(--bn-sans, sans-serif); text-anchor: middle; pointer-events: none; }
.st-bins .bn-tl-peoplebtn { all: unset; position: absolute; z-index: 3; left: 18px; height: 20px; display: flex; align-items: center; gap: 8px; max-width: calc(var(--tl-left, 200px) - 28px); overflow: hidden; font-size: 12px; color: var(--bn-muted); white-space: nowrap; cursor: pointer; }
.st-bins .bn-tl-peoplebtn:hover, .st-bins .bn-tl-peoplebtn[aria-expanded="true"] { color: var(--bn-ink); }
.st-bins .bn-tl-peoplebtn:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 4px; }
.st-bins .bn-tl-stack { display: inline-flex; }
.st-bins .bn-tl-stack .bn-tl-avatar { width: 18px; height: 18px; font-size: 7.5px; border: 1.5px solid var(--bn-page); }
.st-bins .bn-tl-stack .bn-tl-avatar + .bn-tl-avatar { margin-left: -6px; }
.st-bins .bn-tl-people { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.st-bins .bn-tl-find { box-sizing: border-box; width: 100%; padding: 6px 9px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-page); color: var(--bn-ink); font-size: 12.5px; }
.st-bins .bn-tl-peoplelist { display: flex; flex-direction: column; gap: 2px; }
.st-bins .bn-tl-everyone { margin: 6px 0 0 4px; }
.st-bins .bn-tl-personrow { display: grid; grid-template-columns: 16px 20px minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 4px 4px; border-radius: 6px; font-size: 12.5px; color: var(--bn-ink); cursor: pointer; }
.st-bins .bn-tl-personrow:hover { background: color-mix(in oklch, var(--bn-ink) 6%, transparent); }
.st-bins .bn-tl-personname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-bins .bn-tl-avatar { width: 20px; height: 20px; flex: none; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font: 600 8.5px var(--bn-sans, inherit); color: #061018; background: #dfe7f2; }
.st-bins .bn-tl-gecko { display: inline-block; flex: none; background-repeat: no-repeat; image-rendering: pixelated; }
.st-bins .bn-tl-plot > .bn-tl-gecko { position: absolute; z-index: 1; pointer-events: none; transition: left .12s linear; }
.st-bins .bn-tl-trail { opacity: 1; }
.st-bins .bn-tl-trail.later { opacity: .35; }
.st-bins .bn-tl-glow { opacity: .45; filter: blur(3px); }
.st-bins .bn-tl-step { opacity: .7; }
.st-bins .bn-tl-fork { fill: none; stroke-opacity: .55; stroke-width: 1.4; }
.st-bins .bn-tl-thread { stroke-opacity: .22; stroke-dasharray: 1 3; }
.st-bins .bn-tl-commit { cursor: pointer; }
.st-bins .bn-tl-commit.later { opacity: .55; }
.st-bins .bn-tl-commit.out { opacity: .18; }
.st-bins .bn-tl-tick { fill: color-mix(in oklch, var(--bn-muted) 45%, transparent); }
.st-bins .bn-tl-commit.reading .bn-tl-tick { fill: color-mix(in oklch, var(--bn-muted) 25%, transparent); }
.st-bins .bn-tl-node { fill: var(--bn-page); stroke-width: 1.6; }
.st-bins .bn-tl-halo { opacity: 0; filter: blur(3px); }
.st-bins .bn-tl-ring { fill: none; stroke-width: 1.2; opacity: 0; }
.st-bins .bn-tl-commit.on .bn-tl-halo { opacity: .7; }
.st-bins .bn-tl-commit.on .bn-tl-ring { opacity: .9; }
.st-bins .bn-tl-head { position: absolute; top: 0; bottom: 0; width: 0; z-index: 4; outline: none; }
.st-bins .bn-tl-head > i { position: absolute; left: -1px; top: 24px; bottom: 6px; width: 2px; background: linear-gradient(180deg, transparent, var(--av-cyan) 18%, color-mix(in oklch, var(--av-cyan) 50%, transparent) 70%, transparent); box-shadow: 0 0 14px color-mix(in oklch, var(--av-cyan) 60%, transparent); }
.st-bins .bn-tl-tag { position: absolute; top: 4px; transform: translateX(calc(-100% - 10px)); padding: 0 9px; height: 22px; display: inline-flex; align-items: center; border-radius: 5px; font: 500 11.5px/1 var(--bn-sans, sans-serif); white-space: nowrap; color: #0d2230; background: #bfe6fb; box-shadow: none; }
.st-bins .bn-tl-head.end .bn-tl-tag { transform: translateX(calc(-100% - 10px)); }
.st-bins .bn-tl-head.start .bn-tl-tag { transform: translateX(10px); }
.st-bins .bn-tl-head:focus-visible .bn-tl-tag { outline: 2px solid var(--bn-focus); outline-offset: 2px; }
.st-bins .bn-tl-hint { position: absolute; right: 20px; bottom: 4px; max-width: calc(100% - 170px); margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--bn-muted); pointer-events: none; }
.st-bins .bn-tl-lanelabel.out, .st-bins .bn-tl-plot > .bn-tl-gecko.out { opacity: .3; }
.st-bins .bn-tl-away { stroke: color-mix(in oklch, var(--av-amber) 55%, transparent); stroke-dasharray: 2 3; }
.st-bins .bn-tl-range { fill: color-mix(in oklch, var(--av-cyan) 10%, transparent); stroke: color-mix(in oklch, var(--av-cyan) 45%, transparent); }
.st-bins .bn-tl-commit.inrange .bn-tl-node { stroke-width: 2.2; }
.st-bins .bn-tl-rangebar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid var(--bn-hair); }
.st-bins .bn-tl-rangebar p { margin: 0; font-size: 12.5px; color: var(--bn-muted); }
.st-bins .bn-tl-rangebar b { color: var(--bn-ink); font-weight: 500; }
.st-bins .bn-tl-rangebar .bn-tl-acts { margin: 0; align-items: center; }
.st-bins .bn-tl-trail.out { opacity: .15; }
.st-bins .bn-bin.bn-tl-dimj { opacity: .28; }
.st-bins .bn-bin.bn-tl-focus { border-color: color-mix(in oklch, var(--av-cyan) 55%, var(--bn-border)) !important; box-shadow: 0 0 0 6px color-mix(in oklch, var(--av-cyan) 6%, transparent), 0 24px 60px -30px color-mix(in oklch, var(--av-cyan) 45%, transparent); }
.st-bins .bn-tl-card.list { gap: 6px; }
.st-bins .bn-tl-source { margin: -2px 0 4px; font-size: 12px; line-height: 1.45; }
.st-bins .bn-tl-calm { margin: 0 0 4px; font-size: 13px; color: var(--bn-ink); }
.st-bins .bn-tl-fhead { position: sticky; top: 0; z-index: 1; display: flex; align-items: baseline; gap: 10px; margin: 0; padding: 14px 16px 10px; border-bottom: 1px solid var(--bn-hair); background: var(--bn-chrome); }
.st-bins .bn-tl-fhead h2 { margin: 0; font-size: 13px; font-weight: 600; color: var(--bn-ink); }
.st-bins .bn-tl-card > :not(.bn-tl-fhead) { margin-left: 16px; margin-right: 16px; }
.st-bins .bn-tl-count { font-size: 12px; color: var(--bn-muted); }
/* Text buttons in the panel headers: 24 px targets (ui-ux-pro-max web-target-size), an icon
   beside the word, a hover background and a focus ring. */
.st-bins .bn-tl-showall { all: unset; box-sizing: border-box; margin-left: auto; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; min-height: 24px; padding: 0 6px; border-radius: 4px; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-tl-showall:hover { color: var(--bn-ink); background: var(--bn-surface-2); }
.st-bins .bn-tl-showall:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-tl-iconbtn { width: 24px; padding: 0; justify-content: center; }
.st-bins .bn-tl-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.st-bins .bn-tl-list { gap: 8px; }
.st-bins .bn-tl-row { margin: 0; padding: 0; border: 1px solid var(--bn-hair); border-radius: 8px; background: var(--bn-surface-2); }
.st-bins .bn-tl-row.open { border-color: color-mix(in oklch, var(--av-cyan) 40%, var(--bn-hair)); background: var(--bn-surface); box-shadow: none; }
.st-bins .bn-tl-row.open + .bn-tl-row { border-top-color: var(--bn-hair); }
.st-bins .bn-tl-rowbtn { all: unset; box-sizing: border-box; width: 100%; display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; gap: 8px; align-items: start; padding: 10px 10px 8px; cursor: pointer; font-size: 12.5px; line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-tl-row .bn-tl-date { grid-column: 2; grid-row: 1; font: 500 11px/18px var(--vscode-font-family, system-ui, sans-serif); letter-spacing: 0; color: var(--bn-muted); }
.st-bins .bn-tl-row .bn-tl-avatar, .st-bins .bn-tl-row .bn-tl-gecko { grid-column: 1; grid-row: 1; }
.st-bins .bn-tl-row .bn-tl-rowtext { grid-column: 1 / -1; color: var(--bn-ink); font-size: 12.5px; line-height: 1.45; }
.st-bins .bn-tl-row.open .bn-tl-rowbtn { color: var(--bn-ink); font-size: 13px; padding: 10px 10px 4px; }
.st-bins .bn-tl-rowbtn:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: -2px; border-radius: var(--bn-r); }
.st-bins .bn-tl-date { font: 500 10.5px/18px var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-tl-rowmore { padding: 0 10px 10px 18px; display: flex; flex-direction: column; gap: 8px; }
.st-bins .bn-tl-rowmore .bn-tl-acts { align-items: center; }
.st-bins .bn-tl-rowmore .bn-tl-sha { margin-left: auto; }
@container (max-width: 760px) {
  .st-bins .bn-mapwrap.bn-tl-on { --tl-card: 0px; --tl-band: calc((100% - var(--tl-river, 240px)) * var(--logs-h, .45)); }
  .st-bins .bn-mapwrap.bn-tl-on.bn-br-docked { --tl-card: 0px; --tl-band: calc((100% - var(--tl-river, 240px)) * var(--dock-h, var(--dock-rest, .45))); }
  .st-bins .bn-tl-card { left: 0; right: 0; width: auto; top: auto; bottom: var(--tl-river, 240px); height: var(--tl-band); max-height: none; border-left: 0; border-top: 1px solid var(--bn-hair); }
  .st-bins .bn-tl-banner { right: 14px; }
}
@container (max-width: 560px) { .st-bins .bn-tl-hint { display: none; } }
@media (prefers-reduced-motion: reduce) { .st-bins .bn-tl-plot > .bn-tl-gecko { transition: none; } }
`;

module.exports = { createTimelineView, TIMELINE_STYLE };
