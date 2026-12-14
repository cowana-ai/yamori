'use strict';
// Yamori's geckos while a project is being mapped. Each gecko is one AI call at work (up to
// four at once): it goes to what that call works on and works there until the call ends. A
// stage or part already on the map is the place (the gecko perches on its top edge); work on
// a part not drawn yet gets a small tile in open space, naming the part and stage and
// showing the files that call reads. A gecko with no call rests; when a part appears on the
// map, a resting gecko runs to it and glints. Movement means work: nothing walks for show.
//
// Self-contained: the webview inlines it (stages.js) with GECKO_FRAMES, as agent-view.js.
// Movement is the Web Animations API (no frame loop); tiles and resting geckos stay in open
// space (keepOff), never on a card's words. Reduced motion: geckos and tiles are placed, not
// walked, and nothing loops.

const SEARCH_STYLE = `
.yp-party { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
.yp-party[hidden] { display: none; }
.yp-gecko { position: absolute; left: 0; top: 0; width: 42px; height: 28px; z-index: 2; will-change: transform; }
.yp-sprite { display: block; width: 100%; height: 100%; image-rendering: pixelated; background-repeat: no-repeat; background-position: 0 0; }
.yp-tile { position: absolute; left: 0; top: 0; z-index: 1; box-sizing: border-box; width: 214px; height: 40px; padding: 4px 10px; border-radius: 8px; display: grid; align-content: center;
  color: var(--yp-ink, #d8f6dd); background: var(--yp-chip, rgba(16, 38, 29, .92)); border: 1px solid var(--yp-edge, rgba(108, 210, 148, .5)); box-shadow: 0 4px 14px #0005; }
.yp-tile b, .yp-tile code { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.yp-tile b { font: 600 11.5px/16px var(--vscode-font-family, system-ui, sans-serif); }
.yp-tile code { font: 11px/15px var(--vscode-editor-font-family, ui-monospace, monospace); opacity: .78; }
.yp-tile.gone { opacity: 0; transition: opacity .3s ease; }
@media (prefers-reduced-motion: reduce) { .yp-tile.gone { transition: none; } }
`;

// The frames the party uses, in sheet order: resting, the walk, a look-around, the tongue
// flick (reading), the glint (found it) and the curl (resting).
const PARTY_FRAMES = ['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'tongue1', 'tongue2', 'glint', 'curl'];

/**
 * @param {{ h: Function, frames: Record<string, string>, still?: () => boolean, random?: () => number, max?: number,
 *   keepOff?: () => {x: number, y: number, w: number, h: number}[], home?: (size: {w: number, h: number}) => {x: number, y: number} }} options
 * home: where the first gecko rests (default: the bottom left corner); the others join beside it.
 */
function createSearchParty({ h, frames, still = () => false, random = Math.random, max = 4, keepOff = () => [], home }) {
  const PW = 30, PH = 20, SCALE = 1.4, W = Math.round(PW * SCALE), H = Math.round(PH * SCALE);
  const TILE = { w: 214, h: 40 };
  const KEYS = PARTY_FRAMES.filter(key => frames[key]);
  const COLOURS = { 0: '#10261d', 1: '#1b4135', 2: '#429e70', 3: '#6cd294', 4: '#b0f5ab', 5: '#effec6', p: '#eea48f' };
  // Yamori's sprite as one sheet, a frame per 30 × 20 cell (as agent-view.js draws it).
  let rects = '';
  KEYS.forEach((key, index) => String(frames[key]).split('/').forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      const c = row[x]; let w = 1;
      if (c === '.') { x++; continue; }
      while (row[x + w] === c) w++;
      rects += '<rect x="' + (index * PW + x) + '" y="' + y + '" width="' + w + '" height="1" fill="' + (COLOURS[c] || COLOURS[1]) + '"/>';
      x += w;
    }
  }));
  const sheet = 'url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + PW * KEYS.length + ' ' + PH + '" shape-rendering="crispEdges">' + rects + '</svg>') + '")';
  const frameAt = key => (Math.max(0, KEYS.indexOf(key)) / Math.max(1, KEYS.length - 1) * 100) + '% 0';
  const WALK = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map(frameAt);
  // Reading: tongue flicks and a look about. Resting: still, a blink, a curl.
  const READ = [[['tongue1', 90], ['tongue2', 120], ['tongue1', 90], ['f0', 260], ['tongue1', 90], ['tongue2', 120], ['f0', 420]], [['f7', 140], ['f0', 380], ['tongue1', 90], ['tongue2', 120], ['f0', 520]]];
  const REST = [['f0', 2600], ['f7', 130], ['f0', 2200], ['curl', 1500]];

  const el = h('div', { class: 'yp-party', 'aria-hidden': 'true', hidden: '' });
  const geckos = [], tiles = new Map();
  let running = false;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const size = () => ({ w: el.clientWidth || 0, h: el.clientHeight || 0 });
  const transform = (p, flip, angle) => `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) scale(${flip}, 1) rotate(${angle.toFixed(1)}deg)`;
  const overlaps = (a, b, pad = 6) => a.x + a.w > b.x - pad && a.x < b.x + b.w + pad && a.y + a.h > b.y - pad && a.y < b.y + b.h + pad;

  function spawn() {
    const sprite = h('span', { class: 'yp-sprite' });
    sprite.style.backgroundImage = sheet;
    sprite.style.backgroundSize = (KEYS.length * 100) + '% 100%';
    sprite.style.backgroundPosition = frameAt('f0');
    const node = h('div', { class: 'yp-gecko' }, sprite);
    const { w, h: height } = size();
    // A new gecko comes in at home (the bottom left corner unless told), beside the others.
    const base = home ? home({ w, h: height }) : { x: 8, y: height - H - 6 };
    const gecko = { node, sprite, at: { x: base.x - (home ? 1 : -1) * geckos.length * (W + 6), y: Math.max(0, base.y) }, flip: home ? -1 : 1, angle: 0, task: 0, jobId: undefined, move: undefined, feet: undefined, pose: undefined };
    gecko.at.x = Math.max(0, Math.min(w - W - 4, gecko.at.x));
    node.style.transform = transform(gecko.at, gecko.flip, 0);
    geckos.push(gecko);
    el.append(node);
    return gecko;
  }

  // Where a gecko is now, mid-walk too.
  function where(gecko) {
    const walk = gecko.move;
    if (!walk?.anim) return gecko.at;
    const t = Math.max(0, Math.min(1, (Number(walk.anim.currentTime) || 0) / walk.duration));
    return { x: walk.from.x + (walk.to.x - walk.from.x) * t, y: walk.from.y + (walk.to.y - walk.from.y) * t };
  }
  function halt(gecko) {
    gecko.at = where(gecko);
    gecko.move?.anim?.cancel?.();
    gecko.feet?.cancel?.();
    gecko.pose?.cancel?.();
    gecko.move = gecko.feet = gecko.pose = undefined;
    gecko.node.style.transform = transform(gecko.at, gecko.flip, gecko.angle);
    gecko.sprite.style.backgroundPosition = frameAt('f0');
  }

  // A crawl to `to`: turn, walk with the six-step gait, arrive. Reduced motion: it is there.
  async function walk(gecko, to, msPerPx = 4.6) {
    const from = where(gecko), dx = to.x - from.x, dy = to.y - from.y, distance = Math.hypot(dx, dy);
    if (distance < 3) return true;
    const flip = Math.abs(dx) < 2 ? gecko.flip : dx < 0 ? -1 : 1;
    const angle = Math.max(-50, Math.min(50, Math.atan2(dy, Math.abs(dx) || 1) * 180 / Math.PI));
    if (still() || !gecko.node.animate) { gecko.at = to; gecko.flip = flip; gecko.angle = 0; gecko.node.style.transform = transform(to, flip, 0); return true; }
    const duration = Math.round(Math.max(420, Math.min(2800, distance * msPerPx)));
    gecko.flip = flip; gecko.angle = angle;
    const anim = gecko.node.animate([{ transform: transform(from, flip, angle) }, { transform: transform(to, flip, angle) }], { duration, easing: 'cubic-bezier(.3, 0, .7, 1)', fill: 'forwards' });
    gecko.move = { anim, from, to, duration };
    gecko.feet = gecko.sprite.animate(WALK.map(backgroundPosition => ({ backgroundPosition, easing: 'steps(1, end)' })), { duration: 552, iterations: Infinity });
    let done = true;
    try { await anim.finished; } catch { done = false; }
    if (gecko.move?.anim !== anim) return false;
    gecko.feet?.cancel?.();
    // Settled: level again, facing the way it came.
    gecko.at = to; gecko.angle = 0; gecko.move = gecko.feet = undefined;
    gecko.node.style.transform = transform(to, flip, 0);
    gecko.sprite.style.backgroundPosition = frameAt('f0');
    return done;
  }

  // A pose sequence on the sprite: [frame, ms] pairs.
  async function act(gecko, steps) {
    if (still() || !gecko.sprite.animate) { await sleep(steps.reduce((sum, [, ms]) => sum + ms, 0)); return; }
    const total = steps.reduce((sum, [, ms]) => sum + ms, 0);
    let at = 0;
    const keyframes = steps.map(([key, ms]) => { const frame = { offset: at / total, backgroundPosition: frameAt(key), easing: 'steps(1, end)' }; at += ms; return frame; });
    keyframes.push({ offset: 1, backgroundPosition: frameAt('f0') });
    gecko.pose = gecko.sprite.animate(keyframes, { duration: total });
    try { await gecko.pose.finished; } catch { /* Cut short. */ }
  }

  // A gecko's job: go to `goal` and read there until it is told otherwise.
  async function attend(gecko, goal) {
    const task = ++gecko.task;
    gecko.goal = goal;
    halt(gecko);
    await walk(gecko, goal);
    while (running && gecko.task === task) {
      await act(gecko, READ[Math.floor(random() * READ.length)]);
      if (still()) return;
    }
  }
  // No job: it rests (a blink, a curl now and then), first stepping off any card it is on.
  async function rest(gecko) {
    const task = ++gecko.task;
    gecko.goal = undefined;
    halt(gecko);
    // Inside the field (it may have changed size since).
    const { w, h: height } = size();
    if (w && height) {
      const inside = { x: Math.max(2, Math.min(w - W - 2, gecko.at.x)), y: Math.max(2, Math.min(height - H - 2, gecko.at.y)) };
      if (inside.x !== gecko.at.x || inside.y !== gecko.at.y) { gecko.at = inside; gecko.node.style.transform = transform(inside, gecko.flip, 0); }
    }
    const here = { ...gecko.at, w: W, h: H };
    if (keepOff().some(box => overlaps(here, box, 0))) {
      const spot = open({ w: 0, h: H }, undefined, gecko);
      if (spot) await walk(gecko, { x: spot.x - W, y: spot.y });
    }
    while (running && gecko.task === task && !still()) await act(gecko, REST);
  }

  // Somewhere open for a box of `box` size: inside the field, clear of what the caller keeps
  // free (cards), of the tiles and of the geckos. Undefined when there is no such place.
  function open(box, skip, self) {
    const { w, h: height } = size();
    const busy = [...keepOff(), ...[...tiles.values()].filter(tile => tile !== skip).map(tile => tile.rect), ...geckos.filter(gecko => gecko !== self).map(gecko => ({ ...where(gecko), w: W, h: H }))];
    for (let tries = 0; tries < 30; tries++) {
      const r = { x: W + 6 + random() * Math.max(0, w - box.w - W - 12), y: 6 + random() * Math.max(0, height - box.h - 12), w: box.w, h: box.h };
      // The tile and the gecko working beside it, on its left.
      const footprint = { x: r.x - W, y: r.y, w: r.w + W, h: r.h };
      if (!busy.some(other => overlaps(footprint, other))) return r;
    }
    return undefined;
  }

  // The tile for work on something not on the map: the part and stage, and the file it reads
  // (each of its files in turn). A tile that ends up over a card (the map redrew) moves.
  function tileFor(job) {
    let tile = tiles.get(job.id);
    if (tile && keepOff().some(box => overlaps({ x: tile.rect.x - W, y: tile.rect.y, w: tile.rect.w + W, h: tile.rect.h }, box, 2))) {
      const rect = open(TILE, tile);
      if (rect) { tile.rect = rect; tile.node.style.transform = `translate(${rect.x.toFixed(1)}px, ${rect.y.toFixed(1)}px)`; }
    }
    if (!tile) {
      const title = h('b', {}), file = h('code', {});
      const node = h('div', { class: 'yp-tile' }, title, file);
      const rect = open(TILE) || { x: W + 6, y: 6 + tiles.size * (TILE.h + 8), ...TILE };
      node.style.transform = `translate(${rect.x.toFixed(1)}px, ${rect.y.toFixed(1)}px)`;
      tile = { node, title, file, rect, files: [], index: 0, timer: undefined };
      tiles.set(job.id, tile);
      el.append(node);
    }
    tile.title.textContent = job.title || 'Working';
    const files = (job.files || []).filter(Boolean);
    if (files.join('\n') !== tile.files.join('\n')) {
      tile.files = files; tile.index = 0;
      clearInterval(tile.timer);
      const show = () => { tile.file.textContent = tile.files.length ? tile.files[tile.index++ % tile.files.length] + (still() && tile.files.length > 1 ? ' +' + (tile.files.length - 1) : '') : ''; };
      show();
      if (files.length > 1 && !still()) { tile.timer = setInterval(show, 1400); tile.timer.unref?.(); }
    }
    return tile;
  }
  function dropTile(id) {
    const tile = tiles.get(id);
    if (!tile) return;
    tiles.delete(id);
    clearInterval(tile.timer);
    tile.node.classList?.add('gone');
    setTimeout(() => tile.node.remove?.(), still() ? 0 : 320);
  }

  return {
    el,
    get running() { return running; },
    // Out they come: one gecko rests in the corner until there is work.
    start() {
      if (running) return;
      running = true;
      el.hidden = false;
      if (!geckos.length) spawn();
      for (const gecko of geckos) void rest(gecko);
    },
    // Mapping ended: every walk stops, the tiles go and the field hides.
    stop() {
      if (!running) return;
      running = false;
      for (const gecko of geckos) { gecko.task++; gecko.jobId = undefined; halt(gecko); }
      for (const id of [...tiles.keys()]) dropTile(id);
      el.hidden = true;
    },
    // The AI calls at work: [{ id, title, files, target }]. A target ({x, y, w, h} in field
    // coordinates) is the stage or part on the map; without one the work gets a tile. Call it
    // again whenever the calls or the targets change (a redraw, a pan): geckos that are
    // already where they should be carry on.
    work(jobs = []) {
      if (!running) return;
      const live = new Set(jobs.map(job => job.id));
      for (const gecko of geckos) if (gecko.jobId !== undefined && !live.has(gecko.jobId)) { gecko.jobId = undefined; void rest(gecko); }
      for (const id of [...tiles.keys()]) if (!live.has(id)) dropTile(id);
      // Geckos on one target line up along its top edge, from its right corner.
      const slots = new Map();
      for (const job of jobs.slice(0, max)) {
        let gecko = geckos.find(item => item.jobId === job.id) || geckos.find(item => item.jobId === undefined && !item.visiting);
        if (!gecko && geckos.length < max) gecko = spawn();
        if (!gecko) continue;
        gecko.jobId = job.id;
        let goal;
        if (job.target) {
          dropTile(job.id);
          const t = job.target, key = Math.round(t.x) + ',' + Math.round(t.y), slot = slots.get(key) || 0;
          slots.set(key, slot + 1);
          goal = { x: Math.max(2, Math.min(size().w - W - 2, t.x + t.w - W - 6 - slot * (W + 2))), y: Math.max(2, t.y - H + 7) };
        } else {
          const tile = tileFor(job);
          goal = { x: Math.max(0, tile.rect.x - W + 4), y: tile.rect.y + (TILE.h - H) / 2 };
        }
        if (!gecko.goal || Math.hypot(gecko.goal.x - goal.x, gecko.goal.y - goal.y) > 4) void attend(gecko, goal);
      }
    },
    // A part appeared at `rect` (field coordinates): a resting gecko runs to its top corner,
    // glints, and rests there.
    async found(rect) {
      if (!running || !rect) return;
      const gecko = geckos.find(item => item.jobId === undefined && !item.visiting);
      if (!gecko) return;
      gecko.visiting = true;
      const task = ++gecko.task;
      halt(gecko);
      await walk(gecko, { x: Math.max(2, Math.min(size().w - W - 2, rect.x + rect.w - W - 8)), y: Math.max(2, rect.y - H + 7) }, 3.4);
      if (gecko.task === task && running) await act(gecko, [['glint', 160], ['f7', 140], ['glint', 160], ['f0', 400]]);
      gecko.visiting = false;
      if (gecko.task === task && running && gecko.jobId === undefined) void rest(gecko);
    },
  };
}

// A mapping call in words, for its tile: what it works on, from the controller's job.
function jobTitle(job) {
  const part = job.partName || job.part || '';
  if (job.kind === 'find') return 'Finding the parts';
  if (job.kind === 'plan') return (part ? part + ' · ' : '') + 'planning its stages';
  if (job.kind === 'gaps') return (part ? part + ' · ' : '') + 'placing what the plan left out';
  if (job.kind === 'steps') return [part, job.stageName].filter(Boolean).join(' › ') || 'Describing steps';
  return part || 'Working';
}

module.exports = { createSearchParty, SEARCH_STYLE, PARTY_FRAMES, jobTitle };
