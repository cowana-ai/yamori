'use strict';
// The agent view (docs: the agent view brief, ~/.yamori-review/design): what coding agents
// did, on the bins map. Plain sentences only; each comes from the agent's log or the code
// now (core agentwatch/detect), worded by one model call per session (agentwatch/words.ts).
// One screen (v8 U1): no bar, no panel of its own and no replay. It gives the map's one
// panel (the timeline's card) the problems to list (v8 U3: each with Send, Evidence, Dismiss
// and ⋯ Put it back), puts a numbered badge on the bins a problem is about and the geckos on
// the bins, follows the river's time, and opens a session as versions (a zoom with Back).
// With no agent data the map is unchanged.

// Yamori's pixel gecko, 30x20 per frame (rows joined by '/'). f0 rests, f1-f6 crawl, f7 blinks:
// the same pixels as the sprite in bins-view.js (test/agent-view.test.js checks). The rest
// come from f0: tongue out, eye glint, tail curl, tail flick.
const GECKO_FRAMES = {
  f0: '............................../............................../............................../................444.........../.....444........131.........../.....131.......121............/.....121.......11111111......./......121....113343511311...../.1.....111113333334003311...../121...1334333433333303331...../.121.133343333233343353331..../.1221123333433333333300331..../..112211233332331133330p1...../....111111111111311113331...../......131......131.111......../......131.......131.........../......141........141........../......444........444........../............................../..............................',
  f1: '............................../............................../............................../...................444......../....444...........1131......../....131..........1221........./.....121.......11111111......./.....1211....113343511311...../.1....1111113333334003311...../121...1334333433333303331...../.121.133343333233343353331..../.1221123333433333333300331..../..112211233332331133330p1...../....1111111111111.1113331...../.......131....131..111......../........131....131............/.........141....141.........../.........444....444.........../............................../..............................',
  f2: '............................../............................../............................../..................444........./..................131........./...444...........121........../...1321........11111111......./....11211....113343511311...../......1111113333334003311...../......1334333433333303331...../.1...133343333233343353331..../121.1123333433333333300331..../.1212211233332331133330p1...../.1221111111111111.1113331...../..11...131....131..111......../.......131.....141............/........141....444............/........444.................../............................../..............................',
  f3: '............................../............................../............................../................444.........../................131.........../...............121............/.....444.......11111111......./.....1321....113343511311...../......1111113333334003311...../......1334333433333303331...../.1...133343333233343353331..../121.1123333433333333300331..../.1212211233332331133330p1...../.122111111111111311113331...../..11..131......1334111......../......131.......1444........../......141...................../......444...................../............................../..............................',
  f4: '............................../............................../............................../...............444............/........444....131............/........131....121............/.......121....111111111......./.......121...113343511311...../.1.....111113333334003311...../121...1334333433333303331...../.121.133343333233343353331..../.1221123333433333333300331..../..112211233332331133330p1...../....111311111111131113331...../.....131........133111......../.....131.........11311......../.....141...........1341......./.....444............444......./............................../..............................',
  f5: '............................../............................../............................../............................../.......444....444............./.......131....131............./.1.....121....111111111......./121....121...113343511311...../.121...111113333334003311...../.121..1334333433333303331...../..121133343333233343353331..../...12123333433333333300331..../....1211233332331133330p1...../.....11311111111131113331...../.....131........131111......../....141..........1331........./....444...........1141......../...................444......../............................../..............................',
  f6: '............................../............................../............................../............................../.....444....................../.....131........444.........../.1...121.......11111111......./121...121....113343511311...../.121...111113333334003311...../.121..1334333433333303331...../..121133343333233343353331..../...12123333433333333300331..../....1211233332331133330p1...../.....11111111111311113331...../......141......131.111......../......444.......131.........../.................141........../.................444........../............................../..............................',
  f7: '............................../............................../............................../................444.........../.....444........131.........../.....131.......121............/.....121.......11111111......./......121....113343311311...../.1.....111113333334003311...../121...1334333433333333331...../.121.133343333233343333331..../.1221123333433333333300331..../..112211233332331133333p1...../....111111111111311113331...../......131......131.111......../......131.......131.........../......141........141........../......444........444........../............................../..............................',
  tongue1: '............................../............................../............................../................444.........../.....444........131.........../.....131.......121............/.....121.......11111111......./......121....113343511311...../.1.....111113333334003311...../121...1334333433333303331...../.121.133343333233343353331..../.1221123333433333333300331..../..112211233332331133330p1p..../....111111111111311113331...../......131......131.111......../......131.......131.........../......141........141........../......444........444........../............................../..............................',
  tongue2: '............................../............................../............................../................444.........../.....444........131.........../.....131.......121............/.....121.......11111111......./......121....113343511311...../.1.....111113333334003311...../121...1334333433333303331...../.121.133343333233343353331..../.1221123333433333333300331.p../..112211233332331133330p1pp.../....111111111111311113331..p../......131......131.111......../......131.......131.........../......141........141........../......444........444........../............................../..............................',
  glint: '............................../............................../............................../................444.........../.....444........131.........../.....131.......121............/.....121.......11111111......./......121....113343511311...../.1.....111113333334053311...../121...1334333433333303331...../.121.133343333233343353331..../.1221123333433333333300331..../..112211233332331133330p1...../....111111111111311113331...../......131......131.111......../......131.......131.........../......141........141........../......444........444........../............................../..............................',
  curl: '............................../............................../............................../................444.........../.....444........131.........../.....131.......121............/.1...121.......11111111......./12....121....113343511311...../.11....111113333334003311...../.121..1334333433333303331...../..22.133343333233343353331..../..111123333433333333300331..../....2211233332331133330p1...../....111111111111311113331...../......131......131.111......../......131.......131.........../......141........141........../......444........444........../............................../..............................',
  flick: '............................../............................../............................../................444.........../.....444........131.........../.....131.......121............/.....121.......11111111......./......121....113343511311...../.......111113333334003311...../.11...1334333433333303331...../1221.133343333233343353331..../.1221123333433333333300331..../.1112211233332331133330p1...../....111111111111311113331...../......131......131.111......../......131.......131.........../......141........141........../......444........444........../............................../..............................',
};

/**
 * The agent view on the bins map: each agent is a gecko on the part it is working on,
 * changed parts light up and the rest dim, numbered badges match the note on the right,
 * and a scrubber replays the sessions. Everything comes from the agents payload
 * (core agentwatch/screen.ts); nothing shows until there is one. Self-contained: the
 * webview inlines it (stages.js) with GECKO_FRAMES.
 * @param {{ h: Function, el: any, world: any, nodes: () => Map<string, any>, partName: (part: string) => string, send: (type: string, payload?: any) => void, still: () => boolean, frames: Record<string, string>, now?: () => number, fit?: () => void }} env
 */
// onChange: the problems or the open item changed, so the map's panel draws them again.
// dock: the Yamori button's gecko, for Yamori's own walk: home() is where it sits in
// the map's coordinates ([x, y, zoom], or nothing when the map is hidden), away(true) hides
// it while the gecko is out at a job, and peek(node) / peek() open and close what it is doing
// while you point at the walking gecko.
function createAgentView({ h, s, el, world, nodes, partName, send, still, frames, now = () => Date.now(), fit = () => {}, onChange = () => {}, suggestion = () => undefined, dock = { home: () => undefined, away: () => {}, peek: () => {} } }) {
  // The map's small stroked icons (24-unit), in place of text symbols such as ⋯ and ▸.
  const GLYPHS = { right: 'M9 6l6 6-6 6', more: 'M5 12h.01M12 12h.01M19 12h.01' };
  const glyph = (name, cls = '') => (s ? s('svg', { class: ('bn-ico ' + cls).trim(), viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: GLYPHS[name] })) : h('span', { class: ('bn-ico ' + cls).trim(), 'aria-hidden': 'true' }));
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : fn => setTimeout(fn, 16);
  const clock = () => (typeof performance === 'object' ? performance.now() : Date.now());
  const NAMES = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', antigravity: 'Antigravity', cursor: 'Cursor' };
  // Items with a number in the note and on the map; retries is a plain line under them.
  // Gecko sizes (sprite pixels per frame pixel): an agent (about the map's own Yamori
  // gecko), and its helper.
  const BIG = 1.4, SMALL = 0.9;
  const QUIET_MS = 2 * 60_000;
  const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

  // --- the gecko: Yamori's sprite as one sheet per tint, frames by background position ---
  const KEYS = Object.keys(frames);
  const PW = 30, PH = 20;
  const BASE = { 0: '#10261d', 1: '#1b4135', 2: '#429e70', 3: '#6cd294', 4: '#b0f5ab', 5: '#effec6', p: '#eea48f' };
  const SHIFT = { yamori: 0, claude: -123, codex: 83, grok: -162, antigravity: 51, cursor: 123 };
  const GLOW = { cyan: '114,228,255', amber: '255,189,90', mint: '98,230,172' };
  const TRAIL = { yamori: '#6cd294', claude: '#f0a77c', codex: '#a8b8ff', grok: '#f08fb0', antigravity: '#7ad7f0', cursor: '#c9a6ff' };
  const sheets = {};
  function shade(hex, shift) {
    const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    let hue = 0, sat = 0;
    if (max !== min) {
      const d = max - min; sat = l > .5 ? d / (2 - max - min) : d / (max + min);
      hue = (max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
    }
    return 'hsl(' + (((hue + shift) % 360) + 360) % 360 + ' ' + Math.round(sat * 85) + '% ' + Math.round(l * 100) + '%)';
  }
  function sheet(tint) {
    if (sheets[tint]) return sheets[tint];
    const shift = SHIFT[tint] || 0, colour = {};
    for (const key of Object.keys(BASE)) colour[key] = key === 'p' || !shift ? BASE[key] : shade(BASE[key], shift);
    let rects = '';
    KEYS.forEach((key, index) => frames[key].split('/').forEach((row, y) => {
      for (let x = 0; x < row.length;) {
        const c = row[x]; let w = 1;
        if (c === '.') { x++; continue; }
        while (row[x + w] === c) w++;
        rects += '<rect x="' + (index * PW + x) + '" y="' + y + '" width="' + w + '" height="1" fill="' + colour[c] + '"/>';
        x += w;
      }
    }));
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + PW * KEYS.length + ' ' + PH + '" shape-rendering="crispEdges">' + rects + '</svg>';
    return (sheets[tint] = 'data:image/svg+xml,' + encodeURIComponent(svg));
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const drop = node => { if (node.remove) node.remove(); else if (node.parentNode?.children) node.parentNode.children = node.parentNode.children.filter(child => child !== node); };
  const ease = p => p < .5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
  const bump = (v, a, b) => v < a || v > b ? 0 : Math.sin((v - a) / (b - a) * Math.PI);
  function along(points, p) {
    const lengths = []; let total = 0;
    for (let i = 1; i < points.length; i++) { const l = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]); lengths.push(l); total += l; }
    let d = p * total;
    for (let i = 0; i < lengths.length; i++) {
      if (d <= lengths[i] || i === lengths.length - 1) {
        const q = lengths[i] ? clamp(d / lengths[i], 0, 1) : 0, a = points[i], b = points[i + 1];
        return { x: a[0] + (b[0] - a[0]) * q, y: a[1] + (b[1] - a[1]) * q, h: Math.atan2(b[1] - a[1], b[0] - a[0]) };
      }
      d -= lengths[i];
    }
    return { x: points[0][0], y: points[0][1], h: 0 };
  }
  // A pose at `tau` ms into a state: the bins map's own crawl (six steps of 92 ms with a
  // sideways sway) plus the states of the brief. `stay` is reduced motion: one still pose.
  function pose(seg, tau, stay, px) {
    const P = { frame: 'f0', angle: seg.angle || 0, flip: 1, glow: 0, glowColor: '', dx: 0, dy: 0, cone: 0 };
    const at = seg.at || (seg.path ? seg.path[seg.path.length - 1] : seg.to) || [0, 0];
    P.x = at[0]; P.y = at[1];
    const blink = (period, off = 0) => (tau + off) % period < 130;
    if (seg.s === 'rest') {
      if (!stay) { if (blink(4200, 2100)) P.frame = 'f7'; else if (tau % 7000 > 2600 && tau % 7000 < 4600) P.frame = 'curl'; P.dy = Math.sin(tau / 900) * .4; }
    } else if (seg.s === 'crawl' || seg.s === 'edit') {
      // A looping edit goes to and fro along its path (turning at each end) until it is told otherwise.
      const d = seg.d || 1, lap = seg.loop && !stay ? Math.floor(tau / d) : 0, path = seg.path || [seg.from, seg.to];
      const points = lap % 2 ? path.slice().reverse() : path, into = tau - lap * d;
      const p = stay ? 1 : seg.s === 'crawl' ? ease(clamp(into / d, 0, 1)) : clamp(into / d, 0, 1);
      const q = along(points, p); P.x = q.x; P.y = q.y; P.angle = q.h * 180 / Math.PI;
      if (seg.s === 'edit') { P.glow = .45; P.glowColor = 'cyan'; }
      if (!stay && (seg.loop || tau < d)) {
        const phase = Math.floor(tau / (seg.s === 'edit' ? 150 : 92)) % 6, sway = Math.sin(phase * Math.PI / 3) * Math.sin(p * Math.PI);
        P.x += -Math.sin(q.h) * sway * 1.3 * px; P.y += Math.cos(q.h) * sway * 1.3 * px; P.angle += sway * 4; P.frame = 'f' + (phase + 1);
      }
    } else if (seg.s === 'read') {
      P.glow = .35; P.glowColor = 'cyan';
      if (!stay) {
        P.angle += -8 * bump(tau % 3200, 200, 1200);
        const t = tau % 2600;
        if (t > 1500 && t < 1560) P.frame = 'tongue1'; else if (t >= 1560 && t < 1680) P.frame = 'tongue2'; else if (t >= 1680 && t < 1740) P.frame = 'tongue1';
        else if (tau % 1900 > 500 && tau % 1900 < 800) P.frame = 'glint'; else if (blink(5200, 3000)) P.frame = 'f7';
        P.glow = .3 + .12 * Math.sin(tau / 500);
      }
    } else if (seg.s === 'scan') {
      P.glow = .35; P.glowColor = 'cyan'; P.cone = .9;
      if (!stay) {
        const m = tau % 3600;
        if (m < 1000) P.angle += -12 + 24 * ease(m / 1000); else if (m < 1250) P.angle += 12; else if (m < 2300) P.flip = -1; else P.angle += 12 * (1 - ease(clamp((m - 2300) / 700, 0, 1)));
        P.cone = P.flip === -1 ? .4 : .9;
        if (blink(3600, 1150)) P.frame = 'f7';
      }
    } else if (seg.s === 'stuck') {
      P.glow = .7; P.glowColor = 'amber';
      const r = 16 * px / 2, c = seg.at;
      if (stay) { P.x = c[0] + r; P.angle = 90; } else {
        const m = tau % 6200; let th = 0;
        if (m < 5200) { th = m / 2600 * Math.PI * 2; P.frame = 'f' + (Math.floor(m / 92) % 6 + 1); } else P.frame = Math.floor((m - 5200) / 170) % 2 ? 'flick' : 'f0';
        P.x = c[0] + Math.cos(th) * r; P.y = c[1] + Math.sin(th) * r; P.angle = th * 180 / Math.PI + 90; P.glow = .55 + .2 * Math.sin(tau / 400);
      }
    } else if (seg.s === 'decide') {
      P.glow = .8; P.glowColor = 'amber';
      if (!stay) {
        const m = tau % 1600, tap = bump(m, 0, 260) + bump(m, 320, 560) * .7, a = P.angle * Math.PI / 180;
        P.dx = Math.cos(a) * tap * 1.1 * px; P.dy = Math.sin(a) * tap * 1.1 * px;
        if (blink(4000, 2000)) P.frame = 'f7';
        P.glow = .6 + .3 * (.5 + .5 * Math.sin(tau / 450));
      }
    } else if (seg.s === 'done') {
      P.glowColor = 'mint';
      if (stay) P.glow = .4; else {
        P.glow = .75 * (1 - clamp(tau / 1800, 0, 1));
        if ((tau > 250 && tau < 380) || (tau > 600 && tau < 730)) P.frame = 'f7';
        else if (tau > 2000) { if (blink(4200, 1000)) P.frame = 'f7'; else if (tau % 7000 > 3000 && tau % 7000 < 5000) P.frame = 'curl'; }
      }
    }
    return P;
  }
  function gecko(tint, px) {
    const w = PW * px, ht = PH * px;
    const glow = h('span', { class: 'bn-av-glow' }), cone = h('span', { class: 'bn-av-cone' }), body = h('span', { class: 'bn-av-body' }), label = h('span', { class: 'bn-av-gklabel' });
    Object.assign(glow.style, { left: -w * .9 + 'px', top: -ht * .9 + 'px', width: w * 1.8 + 'px', height: ht * 1.8 + 'px' });
    Object.assign(cone.style, { top: -ht * .9 + 'px', width: w * 1.6 + 'px', height: ht * 1.8 + 'px' });
    Object.assign(body.style, { left: -w * .45 + 'px', top: -ht * .55 + 'px', width: w + 'px', height: ht + 'px', backgroundImage: 'url("' + sheet(tint) + '")', backgroundSize: KEYS.length * 100 + '% 100%' });
    return { node: h('div', { class: 'bn-av-gk', 'aria-hidden': 'true' }, glow, cone, body, label), glow, cone, body, label, px, tint, frame: '', text: '', seg: undefined, next: undefined, since: 0, x: 0, y: 0 };
  }
  function render(g, t) {
    if (g.next && t - g.since >= g.seg.d) { g.seg = g.next; g.next = undefined; g.since = t; }
    const seg = g.seg; if (!seg) return;
    const P = pose(seg, t - g.since, still(), g.px);
    g.x = P.x; g.y = P.y;
    g.node.style.transform = 'translate(' + (P.x + P.dx).toFixed(1) + 'px,' + (P.y + P.dy).toFixed(1) + 'px)';
    g.body.style.transform = 'rotate(' + P.angle.toFixed(1) + 'deg) scaleX(' + P.flip + ')';
    if (P.frame !== g.frame) { g.frame = P.frame; g.body.style.backgroundPosition = KEYS.indexOf(P.frame) / (KEYS.length - 1) * 100 + '% 0'; }
    g.glow.style.opacity = String(P.glow);
    g.glow.style.background = P.glowColor ? 'radial-gradient(closest-side, rgba(' + GLOW[P.glowColor] + ',.38), rgba(' + GLOW[P.glowColor] + ',.1) 55%, transparent)' : 'none';
    g.cone.style.opacity = String(P.cone ? P.cone * .7 : 0);
    g.cone.style.transform = 'rotate(' + (P.angle + (P.flip === -1 ? 180 : 0)).toFixed(1) + 'deg)';
    // Words only while it is doing something; waiting or done, its bin's badge and the
    // panel say the rest.
    const text = ['crawl', 'decide', 'done', 'rest'].includes(seg.s) ? '' : seg.label || '';
    if (text !== g.text) { g.text = text; g.label.replaceChildren(text); g.label.className = 'bn-av-gklabel' + (seg.tone ? ' ' + seg.tone : '') + (text ? '' : ' empty'); }
    // On the first half of its walk along a bin the words go ahead of it, then behind: over their own bin.
    if (text) g.node.classList?.toggle('ahead', !!seg.path && P.x < (seg.path[0][0] + seg.path[1][0]) / 2);
  }

  // --- what the payload says at a time T (live: now) ----------------------------------
  let data, T, selected, mounted = false, layer, told = false, ticking = false;
  // Quiet: nothing of the agents is drawn on the boxes as they are now (the timeline's past still is).
  let quiet = false;
  const hushed = () => quiet && T === undefined;
  const drawnSessions = () => (hushed() ? [] : data.sessions);
  const geckos = new Map();
  const at = () => T ?? Math.max(data?.to || 0, now());
  const placesOf = file => (file && data?.places?.[file]) || [];
  // The bins that hold a file: its steps when a stage is open, else its stages and parts.
  // Each bin once: a file in several stages of one part names that part once.
  const keysOf = file => [...new Set([...(file ? [...(nodes()?.keys?.() || [])].filter(key => key.startsWith('step:' + file + '#')) : []),
    ...placesOf(file).flatMap(place => ['job:' + place.part, 'stage:' + place.stage])])];
  const tintOf = session => (data.sessions.length > 1 ? session.agent : 'yamori');
  const hm = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const dayWord = ms => {
    const d = new Date(ms), today = new Date(now()), y = new Date(now() - 86400000);
    const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    return same(d, today) ? 'Today' : same(d, y) ? (d.getHours() >= 18 ? 'Last night' : 'Yesterday') : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  const span = () => { const a = dayWord(data.from), b = dayWord(data.to); return a === b || (a === 'Last night' && b === 'Today') ? a + ', ' + hm(data.from) + '–' + hm(data.to) : a + ' ' + hm(data.from) + ' – ' + b.toLowerCase() + ' ' + hm(data.to); };
  // The problems (core problems/screen.ts): newest first, at most five not sent yet, and the
  // ones sent lately (one line each). Only the ones not sent are numbered, on the map too.
  // pb: what you did here (evidence open, a Send box and its words, sent, dismissed, put back).
  const pb = { evidence: new Set(), boxes: new Map(), sent: new Map(), gone: new Set(), menu: undefined, putBack: new Map(), kept: new Map() };
  const numbered = () => (data?.problems || []).filter(item => !pb.gone.has(item.id));
  const sentOf = item => pb.sent.get(item.id) || item.sentLine;
  // A decision you agree with (Keep it): what you clicked here, else what the host remembers.
  const keptOf = item => (pb.kept.has(item.id) ? pb.kept.get(item.id) : !!item.kept);
  const waiting = () => numbered().filter(item => !sentOf(item) && !keptOf(item) && !item.settled);
  const shown = () => waiting().filter(item => item.ts <= at());
  const numberOf = item => waiting().indexOf(item) + 1;
  // Where a problem sits: its file's bins; with no file (a promised test), the bins its
  // session changed; else its part.
  const sessionFile = item => (data?.changed || []).find(change => change.sessionId === item.sessionId && placesOf(change.file).length)?.file;
  const partOfItem = item => item.part || placesOf(item.file)[0]?.part || placesOf(sessionFile(item))[0]?.part;
  const binsOf = item => {
    const keys = keysOf(item.file).length ? keysOf(item.file) : keysOf(sessionFile(item));
    return keys.length ? keys : item.part ? ['job:' + item.part] : [];
  };
  const showing = () => !!data;

  // A gecko's state at T: rest, a move to its part, read, edit, test, going in circles, a
  // question for you (it walks to its item in the panel), or done.
  function stateOf(session) {
    const t = at(), moves = (data.moves[session.id] || []).filter(move => move.ts <= t && !move.sub);
    if (!moves.length) return undefined;
    const last = moves[moves.length - 1];
    const placed = [...moves].reverse().find(move => keysOf(move.file).some(key => nodes()?.has?.(key)) || placesOf(move.file).length);
    const file = placed?.file;
    // Going in circles from its third failure on (the replay counts only failures so far).
    const circles = (data.sentences || []).find(item => item.sessionId === session.id && item.kind === 'retries' && item.log.filter(line => line.ts <= t).length >= 3 && t <= item.ts + QUIET_MS);
    if (circles) return { s: 'stuck', file, tone: 'amber', label: 'Failing the same way: ' + (circles.log[0]?.words || '').slice(0, 48) };
    const quiet = t - last.ts > QUIET_MS || (session.state === 'done' && t >= session.lastEventAt);
    if (quiet) {
      const ask = shown().find(item => item.sessionId === session.id);
      // It waits on the bin its item is about.
      if (ask) return { s: 'decide', item: ask.id, tone: 'amber', label: 'Problem ' + numberOf(ask), file: ask.file || sessionFile(ask) || file };
      return last.kind === 'done' ? { s: 'done', file, tone: 'mint', label: last.label } : { s: 'rest', file };
    }
    const s = { read: 'read', edit: 'edit', test: 'scan', run: 'read', done: 'done', say: 'rest' }[last.kind] || 'rest';
    return { s, file, label: last.label, tone: s === 'done' ? 'mint' : '' };
  }
  function helperOf(session) {
    const t = at(), moves = (data.moves[session.id] || []).filter(move => move.ts <= t);
    const last = moves[moves.length - 1];
    return last?.sub && t - last.ts < QUIET_MS ? last : undefined;
  }

  // --- in the map: badges and geckos on the bins -----------------------------------------
  function mount() { mounted = true; }
  // The map as the base draws it: no marks, lines, badges or geckos.
  function clear() {
    for (const g of geckos.values()) drop(g.node);
    geckos.clear();
    for (const node of nodes()?.values?.() || []) {
      for (const old of node.querySelectorAll?.('.bn-av-line, .bn-av-nums') || []) drop(old);
      node.classList?.remove('bn-av-lit', 'bn-av-warm', 'bn-av-dim', 'bn-av-has');
    }
    if (layer) { drop(layer); layer = undefined; }
  }
  function unmount() {
    if (!mounted) return;
    clear();
    closeVersions();
    if (vsEl) { drop(vsEl); vsEl = undefined; }
    // The geckos sent to files go too; reads from before the agents show again are history.
    for (const item of [...darts]) { darts.delete(item); drop(item.g.node); }
    readSeen.clear();
    mounted = false;
    // Yamori's own gecko is not the agents': it stays at its job.
    placeLocal();
  }
  // Words are asked for while there is agent work on the map (core: the controller's agentView/mode).
  function tell() {
    const open = showing();
    if (told !== open) { told = open; send('agentView/mode', { open }); }
  }

  // --- the panel ------------------------------------------------------------------------
  function copy(text, button) {
    try { void navigator.clipboard?.writeText?.(text)?.catch?.(() => {}); } catch { /* The host copies too. */ }
    send('agentView/copy', { text });
    if (button) { button.replaceChildren('Copied'); setTimeout(() => button.replaceChildren(button.dataset.label || 'Copy'), 1500); }
  }
  // A session's request in a few words: its first sentence, cut at a word (the versions view).
  const brief = title => {
    const first = (title || 'an untitled session').split(/(?<=[.!?])\s/)[0].replace(/[.!]+$/, '');
    return '“' + (first.length > 52 ? first.slice(0, 52).replace(/\s+\S*$/, '') + '…' : first) + '”';
  };
  function icon(agent) {
    const node = h('span', { class: 'bn-av-icon', 'aria-hidden': 'true' });
    node.style.backgroundImage = 'url("' + sheet((data?.sessions?.length || 0) > 1 ? agent : 'yamori') + '")';
    node.style.backgroundSize = KEYS.length * 100 + '% 100%';
    return node;
  }
  // The agent's gecko, in its own colours (the Send button).
  function agentIcon(agent) {
    const node = h('span', { class: 'bn-av-icon', 'aria-hidden': 'true' });
    node.style.backgroundImage = 'url("' + sheet(agent in SHIFT ? agent : 'yamori') + '")';
    node.style.backgroundSize = KEYS.length * 100 + '% 100%';
    return node;
  }
  // --- the problems, in the map's panel: one plain sentence each, one button to send it back
  const quote = text => "'" + String(text).replace(/'/g, "'\\''") + "'";
  const when = ms => { const day = dayWord(ms); return (day === 'Today' ? '' : day + ' ') + hm(ms); };
  // A badge on the map: its item, with its evidence open.
  function select(id) {
    if (!numbered().some(item => item.id === id)) return;
    selected = id;
    pb.evidence.add(id);
    onChange();
    apply();
    raf(() => el.querySelector?.('.bn-pb.sel')?.scrollIntoView?.({ block: 'nearest' }));
  }
  function rows(items) {
    const list = items.map(item => numbered().find(entry => entry.id === item.id)).filter(Boolean);
    return list.length ? [h('ol', { class: 'bn-av-items bn-pb-list' }, list.map(problemItem))] : [];
  }
  function problemItem(item) {
    // Crossed off: the work since settled it (the code no longer has it, or your AI CLI found
    // the commit). Struck through, with the commit that did it.
    if (item.settled) {
      const done = item.settled, sha = done.commit ? done.commit.slice(0, 7) : '';
      const where = sha ? 'Settled in ' + sha + (done.subject ? ' “' + done.subject + '”' : '') + '.' : done.why;
      return h('li', { class: 'bn-av-item bn-pb sent settled', data: { id: item.id } }, h('span', { class: 'bn-pb-check', 'aria-hidden': 'true' }, '✓'),
        h('div', { class: 'bn-pb-settledline' }, h('p', { class: 'bn-pb-struck' }, h('s', {}, item.sentence)),
          h('p', { class: 'bn-pb-sent', role: 'status' }, ...[where, done.how === 'agent' && done.why && sha ? ' ' + done.why : ''].filter(Boolean))));
    }
    // Kept: one line, what you agreed with, and Undo.
    if (keptOf(item)) {
      const undo = h('button', { type: 'button', class: 'bn-pb-link quiet' }, 'Undo');
      undo.addEventListener('click', () => { pb.kept.set(item.id, false); send('agentView/problemUnkeep', { id: item.id }); onChange(); apply(); });
      const what = (item.facts?.behaviour || item.sentence || '').replace(/[.!]+$/, '');
      return h('li', { class: 'bn-av-item bn-pb sent kept', data: { id: item.id } }, h('span', { class: 'bn-pb-check', 'aria-hidden': 'true' }, '✓'),
        h('div', { class: 'bn-pb-keptline' }, h('div', { class: 'bn-pb-keptwords' }, h('p', { class: 'bn-pb-sent', role: 'status' }, 'Kept. You agree with this: ' + what.charAt(0).toLowerCase() + what.slice(1) + '.')), undo));
    }
    const done = sentOf(item);
    // Sent: one line, and the suggested rule under it when it has one (rules-view.js).
    if (done) return h('li', { class: 'bn-av-item bn-pb sent', data: { id: item.id } }, h('span', { class: 'bn-pb-check', 'aria-hidden': 'true' }, '✓'), h('p', { class: 'bn-pb-sent', role: 'status' }, done),
      suggestion(item.suggestion, partOfItem(item)));
    const name = NAMES[item.agent] || 'the agent', part = partOfItem(item);
    const box = pb.boxes.get(item.id), evidence = pb.evidence.has(item.id), back = pb.putBack.get(item.sessionId);
    const sendButton = h('button', { type: 'button', class: 'bn-btn bn-av-primary bn-pb-send', 'aria-expanded': String(!!box) }, agentIcon(item.agent), 'Send to ' + (NAMES[item.agent] || 'agent'));
    sendButton.addEventListener('click', () => {
      if (pb.boxes.has(item.id)) pb.boxes.delete(item.id); else pb.boxes.set(item.id, { text: item.message || '' });
      onChange();
      raf(() => pb.boxes.get(item.id)?.area?.focus?.());
    });
    // Icons, not text symbols (ui-ux-pro-max): a chevron that turns when the evidence is open.
    const ev = h('button', { type: 'button', class: 'bn-pb-link', 'aria-expanded': String(evidence) }, 'Evidence', glyph('right', 'bn-pb-chev'));
    ev.addEventListener('click', () => { if (evidence) pb.evidence.delete(item.id); else pb.evidence.add(item.id); onChange(); });
    const dismiss = h('button', { type: 'button', class: 'bn-pb-link quiet' }, 'Dismiss');
    dismiss.addEventListener('click', () => { pb.gone.add(item.id); pb.boxes.delete(item.id); send('agentView/problemDismiss', { id: item.id }); onChange(); apply(); });
    // Something it decided on its own that you agree with: Keep it (it stays, and is not raised again).
    const keep = item.kind === 'assumed' ? h('button', { type: 'button', class: 'bn-pb-link', title: 'You agree with this behaviour: it stays, and Yamori won’t raise it again.' }, 'Keep it') : undefined;
    keep?.addEventListener('click', () => { pb.kept.set(item.id, true); pb.boxes.delete(item.id); send('agentView/problemKeep', { id: item.id }); onChange(); apply(); });
    const more = h('button', { type: 'button', class: 'bn-pb-more', 'aria-haspopup': 'menu', 'aria-expanded': String(pb.menu === item.id), 'aria-label': 'More for this problem', title: 'More for this problem' }, glyph('more'));
    more.addEventListener('click', () => { pb.menu = pb.menu === item.id ? undefined : item.id; onChange(); });
    return h('li', { class: 'bn-av-item bn-pb' + (selected === item.id ? ' sel' : ''), data: { id: item.id } },
      h('span', { class: 'bn-av-num', 'aria-hidden': 'true' }, String(numberOf(item))),
      h('div', { class: 'bn-av-body2' },
        h('p', { class: 'bn-pb-text' }, item.sentence),
        h('div', { class: 'bn-av-meta' }, name + ' · ' + when(item.ts) + (part ? ' · ' + partName(part) : '')),
        evidence ? evidenceOf(item, name) : undefined,
        box ? sendBox(item, box, name) : undefined,
        back ? putBackNote(item, back, name) : undefined,
        // Evidence and Dismiss stay together: in a narrow panel they wrap as a pair.
        h('div', { class: 'bn-pb-acts' }, box ? undefined : sendButton, h('span', { class: 'bn-pb-links' }, ev, keep, dismiss)),
        pb.menu === item.id ? menuOf(item) : undefined,
        // The same correction as one you sent before: the suggested rule (rules-view.js).
        suggestion(item.suggestion, partOfItem(item))),
      more);
  }
  // The log lines, the diff lines and the rule's words it rests on.
  function evidenceOf(item, name) {
    return h('div', { class: 'bn-pb-ev' }, (item.evidence || []).map(piece => {
      if (piece.type === 'rule') return h('p', { class: 'bn-pb-log' }, h('span', { class: 'bn-av-ltime' }, 'Your rule  '), '“' + piece.text + '”');
      if (piece.type === 'diff') return h('div', {}, h('span', { class: 'bn-av-ltime' }, (piece.file || 'The change') + (piece.line ? ' · line ' + piece.line : '')),
        piece.text ? h('p', { class: 'bn-pb-log' }, piece.text) : undefined,
        piece.lines?.length ? h('pre', { class: 'bn-av-diff' }, piece.lines.slice(0, 12).map(text => h('span', { class: text[0] === '+' ? 'add' : text[0] === '-' ? 'del' : '' }, text + '\n'))) : undefined);
      return h('div', {}, h('span', { class: 'bn-av-ltime', title: piece.file ? piece.file + (piece.line ? ', line ' + piece.line : '') : '' }, (piece.ts ? when(piece.ts) + ' · ' : '') + name + '’s log' + (piece.line ? ', line ' + piece.line : '')),
        h('p', { class: 'bn-pb-log' }, piece.text));
    }));
  }
  // The box Send opens: the message (yours to edit), where it goes, and one click to send.
  function sendBox(item, box, name) {
    const route = item.route || { how: 'copy', subtitle: 'Copy this and paste it into ' + name + '.' };
    const manualResume = route.how === 'resume' && route.manual && route.command;
    const command = () => route.command + ' ' + quote(box.text.trim());
    // Kept across redraws (a new post while you type keeps your words, focus and caret).
    const had = typeof document === 'object' && box.area && document.activeElement === box.area ? [box.area.selectionStart, box.area.selectionEnd] : undefined;
    if (!box.area) {
      box.area = h('textarea', { class: 'bn-pb-msg', rows: '4', 'aria-label': 'Message to ' + name });
      box.area.value = box.text;
      box.area.addEventListener('input', () => { box.text = box.area.value; if (box.cmd) box.cmd.replaceChildren(command()); });
      box.area.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation?.(); pb.boxes.delete(item.id); onChange(); } });
    }
    if (had) raf(() => { box.area.focus?.({ preventScroll: true }); box.area.setSelectionRange?.(had[0], had[1]); });
    box.cmd = manualResume ? h('pre', { class: 'bn-pb-cmd' }, command()) : undefined;
    const label = route.how === 'copy' ? 'Copy message' : manualResume ? 'Copy command' : route.manual ? 'Make the copy' : 'Send';
    const go = h('button', { type: 'button', class: 'bn-btn bn-av-primary bn-pb-go', disabled: !!box.busy, data: { label } }, box.busy ? 'Sending…' : label);
    go.addEventListener('click', () => {
      const text = box.text.trim();
      if (!text || box.busy) return;
      if (route.how === 'copy') return copy(text, go);
      if (manualResume) return copy(command(), go);
      box.busy = true;
      box.notice = undefined;
      onChange();
      send('agentView/problemSend', { id: item.id, text });
    });
    const instead = route.how === 'copy' ? undefined : h('button', { type: 'button', class: 'bn-pb-link', data: { label: 'Copy instead' } }, 'Copy instead');
    instead?.addEventListener('click', () => copy(box.text.trim(), instead));
    const cancel = h('button', { type: 'button', class: 'bn-pb-link quiet' }, 'Cancel');
    cancel.addEventListener('click', () => { pb.boxes.delete(item.id); onChange(); });
    return h('div', { class: 'bn-pb-box' }, box.area, h('p', { class: 'bn-pb-where' }, route.subtitle), box.cmd,
      box.notice ? h('p', { class: 'bn-pb-note', role: 'status' }, box.notice) : undefined,
      h('div', { class: 'bn-pb-acts' }, go, instead, cancel));
  }
  // ⋯: Put it back (Yamori history's Reject, undoable) and the session as versions.
  function menuOf(item) {
    const putBack = h('button', { type: 'button', role: 'menuitem', disabled: !item.canPutBack, title: item.canPutBack ? '' : 'Yamori history has no snapshots of this session' }, 'Put it back');
    putBack.addEventListener('click', () => { pb.menu = undefined; pb.putBack.set(item.sessionId, { confirm: true }); onChange(); });
    const versions = (data?.history?.[item.sessionId] || 0) >= 2 ? h('button', { type: 'button', role: 'menuitem' }, 'See this session as versions') : undefined;
    versions?.addEventListener('click', () => { pb.menu = undefined; onChange(); openVersions(item.sessionId); });
    const menu = h('div', { class: 'bn-pb-menu', role: 'menu', 'aria-label': 'More for this problem' }, putBack, versions);
    menu.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation?.(); pb.menu = undefined; onChange(); } });
    return menu;
  }
  function putBackNote(item, back, name) {
    const note = (text, ...buttons) => h('div', { class: 'bn-pb-box' }, h('p', { class: 'bn-pb-note', role: 'status' }, text), buttons.length ? h('div', { class: 'bn-pb-acts' }, ...buttons) : undefined);
    const button = (label, primary, fn) => { const node = h('button', { type: 'button', class: primary ? 'bn-btn bn-av-primary' : 'bn-pb-link quiet' }, label); node.addEventListener('click', fn); return node; };
    if (back.confirm) return note('This puts the files ' + name + ' changed in this session back as they were before it. Files changed after its last turn stay as they are, and you can undo it.',
      button('Put it back', true, () => { pb.putBack.set(item.sessionId, { busy: true }); onChange(); send('agentView/reject', { sessionId: item.sessionId }); }),
      button('Cancel', false, () => { pb.putBack.delete(item.sessionId); onChange(); }));
    if (back.busy) return note(back.undoing ? 'Bringing the files back…' : 'Putting the files back…');
    return note(back.notice, ...[back.undo ? button('Undo', false, () => { pb.putBack.set(item.sessionId, { busy: true, undoing: true }); onChange(); send('agentView/undoReject', { sessionId: item.sessionId }); }) : undefined].filter(Boolean));
  }

  // --- versions: one session as versions of the product (Yamori history; states.png) --------
  // Over the map, as the map's own settings panel is; Back returns to the map. One grid: the
  // notes over the arrows they are about, the cards and arrows, what happened under each
  // arrow, and what it noticed but left under its card; the lines between them are drawn
  // after layout. Redo from here opens a panel with the reply (states-redo.png).
  let vs, vsEl;
  // Also from the timeline: a session the panel may not list (`fallback`), and Redo from
  // here at one snapshot (`redo`: its panel opens on the version that ends there).
  function openVersions(sessionId, fallback, redo) {
    const session = data?.sessions.find(item => item.id === sessionId) || fallback;
    const host = el.querySelector?.('.bn-mapwrap');
    if (!session || !host) return;
    vs = { sessionId, session, view: undefined, open: -1, full: {}, redo: -1, reply: '', ...(redo ? { wantRedo: redo } : {}) };
    if (!vsEl) {
      vsEl = h('section', { class: 'bn-av-versions', role: 'region', 'aria-label': 'Versions of your product', tabindex: '-1' });
      vsEl.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation?.();
        if (vs && vs.redo >= 0) { vs.redo = -1; drawVersions(); } else closeVersions();
      });
      host.append(vsEl);
    }
    vsEl.hidden = false;
    drawVersions();
    send('agentView/versions', { sessionId });
    vsEl.querySelector?.('.bn-av-vback')?.focus?.();
  }
  function closeVersions() {
    vs = undefined;
    if (vsEl) { vsEl.hidden = true; vsEl.replaceChildren(); }
  }
  // A Yamori history action: the host answers with the versions view and a notice.
  function act(type, payload = {}) {
    if (!vs || vs.busy) return;
    vs.busy = type;
    vs.confirm = false;
    drawVersions();
    send(type, { sessionId: vs.sessionId, ...payload });
  }
  // The reply a Redo starts the agent with: back to that version, the request, and what
  // Yamori noted after it. The person edits it before the copy opens.
  function redoReply(view, index) {
    const version = view.versions[index];
    const notes = view.notes.filter(note => note.version >= index).map(note => note.text);
    const asked = view.asked ? ' and redo this: “' + view.asked.replace(/[.!]+$/, '') + '”.' : ' and redo the work from there.';
    return ['Go back to how it was at ' + hm(version.ts) + ' (' + version.id + ')' + asked, notes.length ? 'Last time: ' + notes.join(' ') : ''].filter(Boolean).join(' ');
  }
  const named = names => names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0] || '';
  // A card's mini map: the parts the session changed, a bar per changed step, lit when this
  // version changed it; empty places keep the map's shape.
  function miniMap(view, version) {
    const lit = new Set(version.steps);
    const parts = view.parts.map(part => h('div', { class: 'bn-av-vpart' + (part.steps.some(step => lit.has(step.id)) ? ' on' : '') },
      h('span', {}, part.name),
      part.steps.map(step => h('i', { class: lit.has(step.id) ? 'lit' : '', title: step.words }))));
    while (parts.length < 3) parts.push(h('div', { class: 'bn-av-vpart empty', 'aria-hidden': 'true' }));
    return h('div', { class: 'bn-av-vmap', 'aria-hidden': 'true' }, parts);
  }
  // A note on the graph: its time and kind, its words, and the agent's own where it decided.
  function graphNote(note, kind) {
    const label = hm(note.ts) + (kind === 'beyond' ? ' · where it decided' : kind === 'left' ? ' · left as it was' : '');
    return h('div', { class: 'bn-av-vnote ' + kind },
      h('span', { class: 'bn-av-vtime' }, label),
      h('p', {}, note.text),
      note.quote ? h('blockquote', { class: 'bn-av-words', title: 'Line ' + note.quote.line + ' of its log' }, '“' + note.quote.text.replace(/^["“]|["”]$/g, '') + '”') : undefined);
  }
  // One arrow's box: when, what happened, and on demand its log lines with the real diff
  // under the first edit (cut at 40 lines; the full diff opens in the editor).
  function arrowBox(view, arrow, index) {
    const on = vs.open === index;
    const toggle = h('button', { type: 'button', class: 'bn-av-vtoggle', 'aria-expanded': String(on) }, on ? 'Hide the log ▴' : 'Show the log ▸');
    toggle.addEventListener('click', () => { vs.open = on ? -1 : index; drawVersions(); });
    const key = arrow.from + '..' + arrow.to, full = vs.full[key];
    const openFull = () => {
      const button = h('button', { type: 'button', class: 'bn-av-vlinkbtn' }, 'open full diff');
      button.addEventListener('click', () => send('agentView/diff', { a: arrow.from, b: arrow.to }));
      return button;
    };
    const diffText = full ?? arrow.diff.text;
    const diff = () => [
      diffText ? h('pre', { class: 'bn-av-diff bn-av-vdiff' }, diffText.split('\n').map(text => h('span', { class: text.startsWith('+') && !text.startsWith('+++') ? 'add' : text.startsWith('-') && !text.startsWith('---') ? 'del' : '' }, text + '\n'))) : undefined,
      full === undefined && arrow.diff.more ? h('p', { class: 'bn-av-vmore' }, arrow.diff.more + ' more lines of ' + arrow.diff.files + (arrow.diff.files === 1 ? ' file' : ' files') + ' · ', openFull()) : undefined,
    ];
    const edit = arrow.log.findIndex(line => line.what.startsWith('Edited'));
    const lines = arrow.log.map((line, at) => h('li', { class: at === edit ? 'key' : '' },
      h('span', { class: 'bn-av-ltime', title: line.log.file + ', line ' + line.log.line }, hm(line.ts)), ' ',
      h('span', {}, line.what === 'Its words' ? 'Its words:' : line.what === 'You asked' ? 'You asked:' : line.what),
      at === edit ? h('span', { class: 'bn-av-vmore' }, ' · ' + arrow.fromId + ' → ' + arrow.toId + ' · ', openFull()) : undefined,
      line.words ? h('blockquote', { class: line.what === 'Its words' ? 'bn-av-words' : 'bn-av-asked' }, '“' + line.words + '”') : undefined,
      at === edit ? diff() : undefined));
    return h('section', { class: 'bn-av-varrowbox' + (on ? ' on' : ''), data: { arrow: String(index) } },
      h('p', { class: 'bn-av-vtime' }, hm(arrow.start) + (hm(arrow.end) !== hm(arrow.start) ? ' – ' + hm(arrow.end) : '')),
      h('p', { class: 'bn-av-vline' }, arrow.line),
      toggle,
      ...(on ? [h('ol', { class: 'bn-av-lines' }, lines), ...(edit < 0 ? diff() : [])] : []));
  }
  // A session Yamori history has no snapshots of (an older one): what its log says, read from
  // the agent tables (core agentwatch/past.ts). No diffs: those need snapshots.
  const day = ms => { const d = new Date(ms); return d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]; };
  function pastSession(past) {
    const section = (title, ...body) => h('section', { class: 'bn-av-psec' }, h('h3', { class: 'bn-av-phead' }, title), ...body);
    const more = (n, what) => n ? h('p', { class: 'bn-av-vmore' }, '+' + n + ' more ' + what) : undefined;
    const prompts = past.prompts?.length ? past.prompts : past.request ? [past.request] : [];
    return h('div', { class: 'bn-av-past' }, ...[
      h('p', { class: 'bn-av-pnote' }, 'File diffs aren’t available for this session: Yamori history has no snapshots of it. This is what its log says.'),
      section(prompts.length > 1 ? 'What you asked' : 'What you asked for',
        prompts.length ? h('ol', { class: 'bn-av-plist' }, prompts.map((text, k) => h('li', { class: k ? '' : 'first' }, '“' + text + '”'))) : h('p', { class: 'bn-av-vmore' }, 'Its log has no request.')),
      section('Files it edited', past.edits?.length
        ? h('ul', { class: 'bn-av-plist' }, past.edits.map(one => h('li', {}, h('code', {}, one.file), h('span', { class: 'bn-av-vmore' }, ' · ' + (one.edits === 1 ? '1 edit' : one.edits + ' edits') + (one.added || one.removed ? ' · +' + one.added + ' −' + one.removed : '')))))
        : h('p', { class: 'bn-av-vmore' }, 'It edited no files.'), more(past.more?.files, 'files')),
      past.steps?.length ? section('Steps it changed on the map', h('ul', { class: 'bn-av-plist' }, past.steps.map(step => h('li', {}, step.label)))) : undefined,
      past.failed?.length ? section('Commands that failed', h('ul', { class: 'bn-av-plist' }, past.failed.map(run => h('li', {}, h('code', {}, run.cmd), h('span', { class: 'bn-av-vmore' }, ' · exit ' + run.exit)))), more(past.more?.failed, 'failed commands')) : undefined,
      past.problems?.length ? section('Problems found in it', h('ul', { class: 'bn-av-plist' }, past.problems.map(text => h('li', {}, text)))) : undefined,
    ].filter(Boolean));
  }
  function drawVersions() {
    if (!vs || !vsEl) return;
    const { session, view } = vs, name = NAMES[session.agent] || session.agent;
    const back = h('button', { type: 'button', class: 'bn-btn sm bn-av-vback' }, '← Back to the map');
    back.addEventListener('click', () => closeVersions());
    const past = view?.past;
    const span = view?.session ? hm(view.session.from) + ' – ' + hm(view.session.to)
      : past?.ts ? (past.startedAt ? day(past.startedAt) + ' ' + hm(past.startedAt) + ' – ' + hm(past.ts) : day(past.ts) + ' ' + hm(past.ts)) : '';
    const top = h('header', { class: 'bn-av-vtop' }, back,
      h('span', { class: 'bn-av-vwho' }, icon(session.agent), [name, brief(session.title || past?.request || '').slice(1, -1), span].filter(Boolean).join(' · ')),
      h('span', { class: 'bn-av-vsaved' }, past ? 'From its log on this computer' : 'Saved in Yamori history on this computer, outside your branches'));
    if (past) { vsEl.replaceChildren(top, pastSession(past)); return; }
    if (!view || view.error) {
      vsEl.replaceChildren(top, h('p', { class: 'bn-av-vwait', role: 'status' }, view?.error || 'Reading Yamori history…'));
      return;
    }
    const n = view.versions.length, deps = view.dependents;
    // Columns: two halves per card, one per arrow, then the parts that use the change.
    const cols = [];
    for (let k = 0; k < n; k++) { if (k) cols.push('72px'); cols.push('minmax(112px, 1fr)', 'minmax(112px, 1fr)'); }
    if (deps) cols.push('minmax(190px, 1.15fr)');
    const cell = (node, col, span, row) => { node.style.gridColumn = col + ' / span ' + span; node.style.gridRow = String(row); return node; };
    const items = [], links = [];
    view.versions.forEach((version, k) => {
      const head = version.before ? 'Before' : hm(version.ts) + (version.final ? ' · Final' : '');
      const picked = vs.redo === k;
      const redo = version.before ? undefined : h('button', { type: 'button', class: 'bn-av-vlinkbtn bn-av-vredo' + (picked ? ' on' : ''), disabled: !!vs.busy, 'aria-pressed': String(picked) }, '↻ Redo from here');
      redo?.addEventListener('click', () => {
        vs.redo = picked ? -1 : k;
        vs.reply = picked ? '' : redoReply(view, k);
        drawVersions();
        if (!picked) vsEl.querySelector?.('.bn-av-vreply')?.focus?.();
      });
      const id = (version.before && view.branch ? view.branch + ' ' : '') + version.id;
      const card = h('article', { class: 'bn-av-vcard' + (version.final ? ' final' : '') + (picked ? ' picked' : ''), data: { commit: version.commit, version: String(k) } },
        ...[h('header', {}, h('span', { class: 'bn-av-vhead' }, head), h('code', { class: 'bn-av-vid', title: version.commit }, id)),
          view.parts.length ? miniMap(view, version) : undefined,
          version.line ? h('p', {}, version.line) : undefined, redo].filter(Boolean));
      items.push(cell(card, 3 * k + 1, 2, 2));
      if (k) {
        // The arrow into this version: a dot where a note is about it.
        const noted = view.notes.some(note => (note.kind === 'beyond' || note.kind === 'need') && note.version === k);
        const arrow = h('button', { type: 'button', class: 'bn-av-varrow' + (vs.open === k - 1 ? ' on' : '') + (noted ? ' noted' : ''), 'aria-expanded': String(vs.open === k - 1), 'aria-label': 'What happened between ' + view.versions[k - 1].id + ' and ' + version.id, data: { arrow: String(k - 1) } },
          h('i', { 'aria-hidden': 'true' }), noted ? h('b', { 'aria-hidden': 'true' }) : undefined);
        arrow.addEventListener('click', () => { vs.open = vs.open === k - 1 ? -1 : k - 1; drawVersions(); });
        items.push(cell(arrow, 3 * k, 1, 2));
        // Where it decided, then what needs you (the panel's own list) at this version.
        const above = ['beyond', 'need'].flatMap(kind => view.notes.filter(note => note.kind === kind && note.version === k).map(note => graphNote(note, kind)));
        if (above.length) {
          const box = cell(h('div', { class: 'bn-av-vabove' }, above), 3 * k - 1, 3, 1);
          items.push(box); links.push({ from: box, to: arrow, kind: 'note' });
        }
        const box = view.arrows[k - 1] ? cell(arrowBox(view, view.arrows[k - 1], k - 1), 3 * k - 1, 3, 3) : undefined;
        if (box) { items.push(box); links.push({ from: arrow, to: box, kind: 'log' }); }
      }
      const left = view.notes.filter(note => note.kind === 'left' && note.version === k);
      if (left.length) {
        const box = cell(h('div', { class: 'bn-av-vbelow' }, left.map(note => graphNote(note, 'left'))), 3 * k + 1, Math.min(3, 3 * n - 1 - 3 * k), 4);
        items.push(box); links.push({ from: card, to: box, kind: 'left' });
      }
    });
    if (deps) {
      const last = items.find(node => node.dataset?.version === String(n - 1));
      const boxes = [...deps.names, ...(deps.more ? ['and ' + deps.more + ' more'] : [])].map(text => h('li', {}, text));
      items.push(cell(h('aside', { class: 'bn-av-vdeps' }, h('p', {}, deps.lead), h('ul', {}, boxes)), 3 * n, 1, 2));
      for (const box of boxes) links.push({ from: last, to: box, kind: 'dep' });
    }
    const grid = h('div', { class: 'bn-av-vgrid' }, items);
    grid.style.gridTemplateColumns = cols.join(' ');
    const title = 'What ' + name + ' did' + (view.parts.length && view.parts.length <= 2 ? ' to ' + named(view.parts.map(part => part.name)) : '') + ', as versions of your product';
    vsEl.replaceChildren(...[top,
      h('div', { class: 'bn-av-vbody' }, ...[
        h('div', { class: 'bn-av-vhead2' }, h('h2', { class: 'bn-av-vtitle', tabindex: '-1' }, title),
          view.asked ? h('p', { class: 'bn-av-vasked' }, h('b', {}, 'You asked: '), '“' + view.asked + '”') : undefined),
        view.wording?.busy ? h('p', { class: 'bn-av-vmore', role: 'status' }, 'Putting each version in plain words…') : view.wording?.note ? h('p', { class: 'bn-av-vmore' }, view.wording.note) : view.wording?.error ? h('p', { class: 'bn-av-vmore' }, 'Yamori could not put the versions in plain words: ' + view.wording.error) : undefined,
        h('div', { class: 'bn-av-vscroll' }, grid),
        view.arrows.length ? undefined : h('p', { class: 'bn-av-vwait' }, view.accepted ? 'No step of the map changed since you accepted it (' + view.accepted + ').' : 'No step of the map changed in this session yet.'),
        view.alsoChanged ? h('p', { class: 'bn-av-vmore' }, view.alsoChanged) : undefined,
        vs.redo >= 0 && view.versions[vs.redo] ? redoPanel(view, name) : footer(view, name),
      ].filter(Boolean))].filter(Boolean));
    if (view.notice) vsEl.querySelector?.('.bn-av-vbody')?.insertBefore?.(h('p', { class: 'bn-av-vnotice', role: 'status' }, view.notice), vsEl.querySelector('.bn-av-vbody').children?.[0]);
    wire(grid, links);
  }
  // The lines between the notes, arrows, boxes and cards, drawn once the grid has its size
  // (and again when it changes): solid to a note's dot, dotted to the log, dashed elsewhere.
  function wire(grid, links) {
    const doc = grid.ownerDocument;
    if (!links.length || !doc?.createElementNS || !grid.getBoundingClientRect) return;
    const NS = 'http://www.w3.org/2000/svg';
    const draw = () => {
      if (!grid.isConnected) return;
      grid.querySelector(':scope > svg')?.remove();
      const box = grid.getBoundingClientRect();
      const svg = doc.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'bn-av-vwires');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('width', String(grid.scrollWidth)); svg.setAttribute('height', String(grid.scrollHeight));
      for (const link of links) {
        if (!link.from || !link.to) continue;
        const a = link.from.getBoundingClientRect(), b = link.to.getBoundingClientRect();
        const dot = link.kind === 'note' ? link.to.querySelector('b') : link.kind === 'log' ? link.from.querySelector('b') : undefined;
        const d = dot?.getBoundingClientRect();
        const x = link.kind === 'left' ? a.left + a.width / 2 : d ? d.left + d.width / 2 : (link.kind === 'note' ? b : a).left + (link.kind === 'note' ? b : a).width / 2;
        const path = doc.createElementNS(NS, 'path');
        let p;
        if (link.kind === 'note') p = 'M' + (x - box.left) + ' ' + (a.bottom - box.top) + 'V' + ((d ? d.top + d.height / 2 : b.top + b.height / 2) - box.top);
        else if (link.kind === 'log') p = 'M' + (x - box.left) + ' ' + ((d ? d.bottom : a.top + a.height / 2 + 4) - box.top) + 'V' + (b.top - box.top);
        else if (link.kind === 'left') p = 'M' + (x - box.left) + ' ' + (a.bottom - box.top) + 'V' + (b.top - box.top);
        else {
          const x1 = a.right - box.left, y1 = a.top + a.height / 2 - box.top, x2 = b.left - box.left, y2 = b.top + b.height / 2 - box.top;
          p = 'M' + x1 + ' ' + y1 + 'C' + (x1 + (x2 - x1) * .55) + ' ' + y1 + ' ' + (x1 + (x2 - x1) * .45) + ' ' + y2 + ' ' + x2 + ' ' + y2;
        }
        path.setAttribute('d', p);
        path.setAttribute('class', link.kind);
        svg.append(path);
      }
      grid.append(svg);
    };
    raf(draw);
    if (typeof ResizeObserver === 'function') {
      vs.wires?.disconnect?.();
      vs.wires = new ResizeObserver(() => raf(draw));
      vs.wires.observe(grid);
    }
  }
  // Redo from here (states-redo.png): the version, what Yamori does, the reply to edit, and
  // the copy opens only on the button. Copy the reply only leaves everything as it is.
  function redoPanel(view, name) {
    const version = view.versions[vs.redo];
    const reply = h('textarea', { class: 'bn-av-vreply', rows: '2', 'aria-label': 'The reply ' + name + ' starts with', spellcheck: 'false' });
    reply.value = vs.reply;
    reply.addEventListener('input', () => { vs.reply = reply.value; });
    const start = h('button', { type: 'button', class: 'bn-btn bn-av-primary', disabled: !!vs.busy }, vs.busy === 'agentView/redo' ? 'Opening the copy…' : view.redoTerminal === false ? 'Make the copy' : 'Open the copy and start ' + name);
    start.addEventListener('click', () => { if (vs.reply.trim()) act('agentView/redo', { commit: version.commit, reply: vs.reply.trim() }); });
    const copyOnly = h('button', { type: 'button', class: 'bn-av-vlinkbtn' }, 'Copy the reply only');
    copyOnly.addEventListener('click', () => copy(vs.reply, copyOnly));
    return h('footer', { class: 'bn-av-vlast bn-av-vredopanel' },
      h('div', { class: 'bn-av-vredotext' },
        h('p', { class: 'bn-av-vmore' }, 'Redo from the ' + hm(version.ts) + ' version (' + version.id + '). Yamori opens a separate copy at that version, so your folder stays as it is.'),
        reply),
      h('div', { class: 'bn-av-vredoacts' }, start, copyOnly));
  }
  // The bottom bar: what it last said; Accept this change; put the files back (asks once); undo that.
  function footer(view, name) {
    const words = view.last ? view.last.words + (/[.!?]$/.test(view.last.words) ? '' : '.') : '';
    const said = view.last ? [name + ' finished at ' + hm(view.last.ts) + ' and said ', h('b', {}, '“' + words + '”'), ' Pick any version above to redo from there.'] : ['Pick any version above to redo from there.'];
    const changed = view.arrows.length > 0, busy = !!vs.busy;
    const accept = changed ? h('button', { type: 'button', class: 'bn-btn bn-av-primary', disabled: busy }, vs.busy === 'agentView/historyAccept' ? 'Accepting…' : 'Accept this change') : undefined;
    accept?.addEventListener('click', () => act('agentView/historyAccept'));
    const back = changed && !view.rejected ? h('button', { type: 'button', class: 'bn-btn', disabled: busy }, vs.confirm ? 'Put them back' : vs.busy === 'agentView/reject' ? 'Putting back…' : 'Put back the files ' + name + ' changed') : undefined;
    back?.addEventListener('click', () => { if (vs.confirm) act('agentView/reject'); else { vs.confirm = true; drawVersions(); } });
    const keep = vs.confirm ? h('button', { type: 'button', class: 'bn-btn' }, 'Keep them') : undefined;
    keep?.addEventListener('click', () => { vs.confirm = false; drawVersions(); });
    const undo = view.rejected ? h('button', { type: 'button', class: 'bn-btn', disabled: busy }, 'Undo the put-back') : undefined;
    undo?.addEventListener('click', () => act('agentView/undoReject'));
    return h('footer', { class: 'bn-av-vlast' }, ...[h('p', {}, ...said),
      vs.confirm ? h('p', { class: 'bn-av-vmore' }, 'This puts the files ' + name + ' changed back as they were before it. Files changed after its last turn stay as they are, and you can undo this.') : undefined,
      h('div', { class: 'bn-av-dacts' }, ...[accept, keep, back, undo].filter(Boolean))].filter(Boolean));
  }

  // --- the map: marked and dimmed bins (as Compare marks them), trails, geckos -------------
  const rectOf = node => {
    const scale = Number(/scale\(([\d.]+)\)/.exec(node.style.transform || '')?.[1]) || 1;
    return { x: parseFloat(node.style.left) || 0, y: parseFloat(node.style.top) || 0, w: (parseFloat(node.style.width) || 0) * scale, h: (parseFloat(node.style.height) || 0) * scale };
  };
  // The bins an item is about: an amber edge and its number (they match the panel). No
  // other marks: what changed is the river's to show, not the map's at rest.
  function marks() {
    const shownNodes = [...(nodes()?.entries?.() || [])].filter(([key]) => /^(job|stage|step):/.test(key));
    const badges = new Map();
    // One badge per problem on a bin.
    for (const item of hushed() ? [] : shown()) for (const key of binsOf(item)) { if (!badges.has(key)) badges.set(key, []); if (!badges.get(key).includes(item)) badges.get(key).push(item); }
    for (const [key, node] of shownNodes) {
      for (const old of node.querySelectorAll?.('.bn-av-line, .bn-av-nums') || []) drop(old);
      const items = badges.get(key) || [];
      node.classList.remove('bn-av-lit', 'bn-av-dim', 'bn-av-has');
      node.classList.toggle('bn-av-warm', items.length > 0);
      if (key.startsWith('step:') || !items.length) continue;
      // One group, so a card's numbers stay side by side wherever its header puts them.
      const group = h('span', { class: 'bn-av-nums' });
      for (const item of items.slice(0, 3)) {
        const badge = h('button', { type: 'button', class: 'bn-av-badge' + (selected === item.id ? ' sel' : ''), 'aria-label': 'Problem ' + numberOf(item) + ': ' + item.sentence }, String(numberOf(item)));
        badge.addEventListener('click', event => { event.stopPropagation?.(); select(item.id); });
        group.append(badge);
      }
      (node.querySelector?.('.bn-head') || node).append(group);
    }
    return new Map(shownNodes);
  }
  function trails(shownNodes) {
    const dots = [];
    const t = at();
    for (const session of drawnSessions()) {
      const done = new Set();
      for (const move of data.moves[session.id] || []) {
        if (move.kind !== 'edit' || move.ts > t) continue;
        for (const key of keysOf(move.file)) {
          const node = shownNodes.get(key);
          if (!node || done.has(key)) continue;
          done.add(key);
          const r = rectOf(node), lane = data.sessions.indexOf(session);
          for (let x = r.x + 14, i = 0; x < r.x + r.w - 40; x += 16, i++) {
            const dot = h('i', { class: 'bn-av-print' });
            Object.assign(dot.style, { left: x.toFixed(1) + 'px', top: (r.y + r.h + 6 + lane * 5 + (i % 2) * 3).toFixed(1) + 'px', background: TRAIL[tintOf(session)] });
            dots.push(dot);
          }
        }
      }
    }
    return dots;
  }
  function place(g, target, seg, t) {
    const [x, y] = target;
    if (!g.seg) { g.seg = { ...seg, at: target }; g.since = t; return; }
    // Already on its way there: it keeps walking, and does the latest thing when it arrives.
    const heading = g.seg.s === 'crawl' && t - g.since < g.seg.d ? g.seg.to : undefined;
    const from = heading || [g.x, g.y];
    const moved = Math.hypot(x - from[0], y - from[1]) > 30;
    const same = g.seg.s === seg.s && g.seg.label === seg.label && g.seg.item === seg.item;
    if (moved) {
      const d = Math.round(Math.max(780, Math.min(2700, Math.hypot(x - g.x, y - g.y) * 5.4)));
      g.seg = { s: 'crawl', from: [g.x, g.y], to: target, d }; g.next = { ...seg, at: target }; g.since = t;
    } else if (heading) g.next = { ...seg, at: g.seg.to };
    else if (!same && !g.next) { g.seg = { ...seg, at: [g.x, g.y] }; g.since = t; }
  }
  function placeGeckos(shownNodes) {
    const t = clock(), on = new Set(), crowd = new Map();
    for (const session of drawnSessions()) {
      const state = stateOf(session);
      const node = state && keysOf(state.file).map(key => shownNodes.get(key)).find(Boolean);
      const id = session.id, helper = helperOf(session);
      if (!state || !node) continue;
      on.add(id);
      let g = geckos.get(id);
      if (!g) { g = gecko(tintOf(session), BIG); geckos.set(id, g); }
      if (g.node.parentNode !== layer) { layer.append(g.node); g.seg = undefined; }
      // On its bin's bottom-right corner, off the bin's words. A gecko with a question for
      // you stays there too, its label naming the item (highlighted in the panel).
      const r = rectOf(node), n = crowd.get(node) || 0;
      crowd.set(node, n + 1);
      let target = [r.x + r.w - 24 - n * 40, r.y + r.h - 2];
      if (state.s === 'decide') state.angle = 0;
      if (state.s === 'edit') { state.path = [[r.x + 30, r.y + r.h - 2], target]; state.d = 5200; target = state.path[0]; }
      place(g, target, state, t);
      // A helper (subagent) is a small gecko just behind its parent.
      const hid = id + '~helper';
      if (helper) {
        on.add(hid);
        let small = geckos.get(hid);
        if (!small) { small = gecko(tintOf(session), SMALL); geckos.set(hid, small); layer.append(small.node); }
        place(small, [target[0] - 30, target[1] + 4], { s: helper.kind === 'edit' ? 'rest' : 'read', label: '' }, t);
      }
    }
    for (const [id, g] of geckos) if (!on.has(id)) { drop(g.node); geckos.delete(id); }
  }
  // --- Yamori's own gecko at a job ----------------------------------------------------------
  // When Yamori works (your AI CLI writing words for the map one call at a time, or past agent
  // sessions being read), the gecko on Yamori's button walks out to the bin the job is about
  // (the step, else its stage, else its part) and does the job there the way it goes: it reads
  // (sways, tongue out) while it reads or thinks; it crawls to and fro along the bin's
  // description while it writes one (a story, a summary, Yamori asks' words). Done: a mint glow,
  // then on to the next job's bin, or back to its button. Skipped: straight back. Its label is
  // one word for what it is doing (the strip under the map has the rest), so it stays on its
  // own bin. Reduced motion: it stays on its button (the bin's "working" mark and the strip
  // say it).
  const local = { g: undefined, act: undefined, keys: [], timer: undefined, homeward: false, glowing: false };
  const LOCAL_DONE_MS = 1400;
  // The jobs that write a description; the rest check something (what depends on a change, the
  // latest commits, where a step belongs, whether a note still holds).
  const WRITES = new Set(['enrich', 'draft', 'step']);
  function localSeg(act, node) {
    const r = rectOf(node), spot = [r.x + 26, r.y + r.h - 2];
    const answering = act.word === 'Drafting' || act.word === 'Checking';
    if (answering && WRITES.has(act.kind)) {
      // Along the description's last line (or the bin's bottom edge when it has none yet).
      const gist = node.querySelector?.('.bn-gist'), scale = r.w / (parseFloat(node.style.width) || r.w || 1);
      const y = gist?.offsetHeight ? r.y + (gist.offsetTop + gist.offsetHeight) * scale + 3 : spot[1];
      const path = [[r.x + 26, y], [r.x + Math.max(60, r.w - 64), y]];
      return { seg: { s: 'edit', path, d: 3800, loop: true, label: 'Writing' }, target: path[0] };
    }
    if (answering) return { seg: { s: 'scan', label: 'Checking' }, target: spot };
    return { seg: { s: 'read', label: act.word === 'Reading' ? 'Reading' : 'Thinking' }, target: spot };
  }
  const localNode = () => { const shown = nodes(); return local.keys.map(key => shown?.get?.(key)).find(Boolean); };
  function ensureLayer() {
    layer = layer && layer.parentNode === world ? layer : h('div', { class: 'bn-av-layer', 'aria-hidden': 'true' });
    if (layer.parentNode !== world) world.append(layer);
  }
  function localGone() {
    clearTimeout(local.timer);
    if (local.g) { drop(local.g.node); dock.peek?.(); }
    local.g = undefined; local.homeward = false; local.glowing = false;
    dock.away(false);
  }
  // Back to its button; there the button's own gecko shows again.
  function localBack() {
    const g = local.g;
    if (!g || local.homeward) return;
    clearTimeout(local.timer); local.glowing = false;
    const home = dock.home();
    if (!home || still() || !g.seg || !layer || layer.parentNode !== world || g.node.parentNode !== layer) { localGone(); return; }
    local.homeward = true;
    place(g, [home[0], home[1]], { s: 'rest', label: '' }, clock());
    local.timer = setTimeout(() => { if (local.g === g) localGone(); }, (g.seg.s === 'crawl' ? g.seg.d : 0) + 60);
    if (!ticking) frame();
  }
  function placeLocal() {
    const act = local.act, node = act && !still() ? localNode() : undefined, home = node && dock.home();
    // Its bin is not on the map now (another part is open, or the map is hidden): it goes back.
    if (!node || !home) {
      if (act?.state === 'done') { local.act = undefined; local.keys = []; }
      localBack();
      return;
    }
    ensureLayer();
    const t = clock();
    let g = local.g;
    if (!g) {
      // As big on screen as the button's gecko, whatever the zoom.
      g = local.g = gecko('yamori', clamp(1.07 / (home[2] || 1), .8, 2.6));
      g.node.classList.add('local');
      // Its words sit above it, on its own bin, not under it on the next bin's title.
      Object.assign(g.label.style, { top: 'auto', bottom: (PH * g.px * .55 + 3).toFixed(1) + 'px' });
      // Pointing at it opens what it is doing (bins-view's card).
      const body = g.body;
      body.addEventListener?.('pointerenter', () => dock.peek?.(body));
      body.addEventListener?.('pointerleave', () => dock.peek?.());
      layer.append(g.node);
      g.x = home[0]; g.y = home[1]; g.seg = { s: 'rest', at: [home[0], home[1]] }; g.since = t;
      dock.away(true);
    }
    // The map was drawn again: straight to its place, no walk across the new layout.
    if (g.node.parentNode !== layer) { layer.append(g.node); g.seg = undefined; g.next = undefined; }
    if (local.homeward) { local.homeward = false; clearTimeout(local.timer); }
    if (act.state === 'done') {
      // A mint glow where it is, then home (or the next job's bin, if one comes first).
      const glow = { s: 'done', label: '' };
      if (!g.seg) place(g, localSeg({ ...act, state: 'working' }, node).target, glow, t);
      else if (g.next) { if (g.next.s !== 'done') g.next = { ...glow, at: g.next.at }; }
      else if (g.seg.s !== 'done') { g.seg = { ...glow, at: [g.x, g.y] }; g.since = t; }
      if (!local.glowing) {
        local.glowing = true;
        local.timer = setTimeout(() => { local.act = undefined; local.keys = []; localBack(); }, LOCAL_DONE_MS);
      }
    } else {
      if (local.glowing) { local.glowing = false; clearTimeout(local.timer); }
      const { seg, target } = localSeg(act, node);
      place(g, target, seg, t);
    }
    if (!ticking) frame();
  }
  // Each of Yamori's jobs (bins-view: keys, most specific bin first).
  function localWork(act, keys = []) {
    if (!act || act.state === 'quiet' || act.state === 'skipped') {
      // A done job keeps its glow until its own time is up.
      if (act?.state === 'quiet' && local.act?.state === 'done') return;
      local.act = undefined; local.keys = [];
      localBack();
      return;
    }
    local.act = act; local.keys = keys;
    placeLocal();
  }

  // --- a gecko to each file your agents read (live) ----------------------------------------
  // Each new read of a file on the map sends a small gecko, in its session's colour, from the
  // session's gecko to that file's bin: it reads there a moment, then fades. Read after read,
  // at most DART_MAX at once (the oldest goes first), none for a file one is already reading.
  // Live only: not for history the session had when it first showed, nor on the river's past.
  // Reduced motion: no gecko, the bin glows a moment instead.
  const darts = new Set(), readSeen = new Map();
  const DART_MAX = 3, DART_READ_MS = 1800, DART_FRESH_MS = 60_000, PING_MS = 1200;
  function dartNode(file) { return keysOf(file).map(key => nodes()?.get?.(key)).find(Boolean); }
  function dartGone(dart) {
    darts.delete(dart);
    dart.g.node.classList?.add('leaving');
    setTimeout(() => drop(dart.g.node), 260);
  }
  function sendDarts() {
    if (!data || !mounted || T !== undefined) return;
    const t = now();
    for (const session of data.sessions) {
      const moves = data.moves[session.id] || [];
      const latest = moves.length ? moves[moves.length - 1].ts : 0, seen = readSeen.get(session.id);
      readSeen.set(session.id, Math.max(seen ?? 0, latest));
      if (seen === undefined) continue;
      const fresh = moves.filter(move => move.ts > seen && move.kind === 'read' && move.file && t - move.ts < DART_FRESH_MS);
      for (const move of fresh.slice(-DART_MAX)) dart(session, move.file);
    }
  }
  function dart(session, file) {
    const node = dartNode(file);
    if (!node || hushed() || [...darts].some(item => item.file === file)) return;
    if (still()) {
      // No motion: the bin glows a moment.
      node.classList?.add('bn-av-readping');
      setTimeout(() => node.classList?.remove('bn-av-readping'), PING_MS);
      return;
    }
    if (darts.size >= DART_MAX) dartGone([...darts][0]);
    ensureLayer();
    const r = rectOf(node), parent = geckos.get(session.id), t = clock();
    const from = parent?.seg ? [parent.x, parent.y] : dock.home() || [r.x - 48, r.y + r.h / 2];
    const g = gecko(tintOf(session), SMALL);
    g.node.classList?.add('bn-av-dart');
    g.x = from[0]; g.y = from[1]; g.seg = { s: 'rest', at: from }; g.since = t;
    layer.append(g.node);
    // On the bin's bottom edge, right of its words and left of the session gecko's corner.
    const left = r.x + r.w * 0.55, right = Math.max(left, r.x + r.w - 72);
    place(g, [left + Math.random() * (right - left), r.y + r.h - 2], { s: 'read', label: '' }, t);
    darts.add({ g, file, until: t + (g.seg.s === 'crawl' ? g.seg.d : 0) + DART_READ_MS });
    if (!ticking) frame();
  }
  // Every gecko at rest (a breath and a blink now and then), none sent to a file and Yamori's
  // own gecko not out at a job: 10 frames a second look the same as 60 and spare the CPU and
  // the battery. Anything that moves brings it back to every frame within IDLE_FRAME_MS.
  // A hidden page draws nothing (requestAnimationFrame waits while it is hidden).
  const IDLE_FRAME_MS = 100;
  let drawn = 0;
  const idle = () => !darts.size && !local.g && [...geckos.values()].every(g => g.seg?.s === 'rest' && !g.next);
  function frame() {
    ticking = false;
    if (!geckos.size && !local.g && !darts.size) return;
    drawn++;
    const t = clock();
    for (const g of geckos.values()) render(g, t);
    if (local.g) render(local.g, t);
    for (const item of [...darts]) {
      // The map was drawn again without it, or its read is over.
      if (!layer || item.g.node.parentNode !== layer) darts.delete(item);
      else if (t >= item.until) dartGone(item);
      else render(item.g, t);
    }
    if (still()) return;
    ticking = true;
    if (idle()) setTimeout(() => raf(frame), IDLE_FRAME_MS);
    else raf(frame);
  }
  // After each draw of the bins (they are rebuilt), and when T or the payload changes.
  function apply() {
    if (showing() && mounted) {
      const shownNodes = marks();
      ensureLayer();
      for (const old of [...(layer.children || [])].filter(child => child.classList?.contains('bn-av-print'))) drop(old);
      const prints = trails(shownNodes);
      layer.prepend ? layer.prepend(...prints) : prints.forEach(dot => layer.append(dot));
      placeGeckos(shownNodes);
    }
    if (local.act) placeLocal();
    // On its way home when the map was drawn again: it is simply back.
    else if (local.g && (!layer || layer.parentNode !== world || local.g.node.parentNode !== layer)) localGone();
    if (!ticking) frame();
  }
  function refresh() {
    if (!data) return;
    apply();
  }

  return {
    update(next) {
      const valid = next && Array.isArray(next.sessions) && next.sessions.length > 0;
      data = valid ? next : undefined;
      if (!data) { T = undefined; unmount(); tell(); onChange(); return; }
      if (T !== undefined && T > data.to) T = undefined;
      // The host has your Keep it / Undo now: what it posts is the truth.
      pb.kept.clear();
      mount();
      refresh();
      sendDarts();
      tell();
      onChange();
    },
    apply,
    // Yamori's own jobs: its gecko walks to the job's bin and does the job there.
    local: localWork,
    // How many frames the geckos have been drawn (tests: resting geckos draw 10 a second).
    get drawn() {
      return drawn;
    },
    // Where Yamori's gecko is and what it is doing (tests).
    get localGecko() {
      const g = local.g;
      return g && { s: g.seg?.s, label: g.seg?.label || '', next: g.next?.s, nextLabel: g.next?.label || '', at: [g.x, g.y], to: g.seg?.to, d: g.seg?.d, px: g.px, homeward: local.homeward };
    },
    // The river's time (undefined: now): the geckos and badges as they were then.
    setTime(next) {
      const value = next === undefined || !data || next >= data.to ? undefined : next;
      if (value === T) return;
      T = value;
      if (data) apply();
    },
    quiet(on) { if (quiet === on) return; quiet = on; if (data) apply(); },
    // The problems, newest first (core problems/screen.ts), as the panel lists them: the text
    // is the sentence; `sent` ones are one line; part: where its file sits.
    problems: () => (data ? numbered().map(item => ({ ...item, text: item.sentence, part: partOfItem(item), sent: !!sentOf(item) || keptOf(item) || !!item.settled })) : []),
    rows: items => rows(items),
    // A badge's item, with its evidence open.
    select,
    // An agent's gecko in its colours (the agents' chips and cards, bins-agents.js).
    icon: agentIcon,
    // The agents with a session on the map, and those working now (their log is still growing).
    agentsSeen: () => [...new Set((data?.sessions || []).map(session => session.agent))],
    liveAgents: () => [...new Set((data?.sessions || []).filter(session => session.state === 'live').map(session => session.agent))],
    // Whose logs Yamori read (the panel says so under its heading): the agents of the sessions shown.
    readFrom: () => Object.entries(NAMES).filter(([agent]) => [...(data?.sessions || []), ...(data?.problems || [])].some(item => item.agent === agent)).map(([, name]) => name),
    // Where a Send went (or why it did not), from the host: the item is then one line.
    answer(result) {
      const box = pb.boxes.get(result?.id);
      if (result?.ok && result.how && !result.manual) { pb.sent.set(result.id, result.notice || 'Sent.'); pb.boxes.delete(result.id); }
      else if (box) { box.busy = false; box.notice = result?.notice; }
      onChange();
      apply();
    },
    // Yamori history: the versions of one session, and a full diff (the browser host sends it).
    versions(view) {
      // Put it back (Reject) and its Undo answer with the versions view and a notice.
      const back = view?.sessionId ? pb.putBack.get(view.sessionId) : undefined;
      if (back?.busy) {
        pb.putBack.set(view.sessionId, { notice: view.error || view.notice || 'Done.', undo: !back.undoing && !view.error && /^Put back/.test(view.notice || '') });
        onChange();
      }
      if (!vs || view?.sessionId !== vs.sessionId) return;
      const first = !vs.view;
      vs.view = view;
      // Opened by Redo from here on the timeline: its panel, on the version ending at that snapshot.
      if (first && vs.wantRedo && Array.isArray(view.versions) && view.versions.length > 1) {
        const at = view.versions.findIndex(version => version.commit === vs.wantRedo);
        vs.redo = at > 0 ? at : view.versions.length - 1;
        vs.reply = redoReply(view, vs.redo);
        vs.wantRedo = undefined;
      }
      // A Redo that opened its copy is done; the panel closes.
      if (vs.busy === 'agentView/redo' && !view.notice?.startsWith('That didn')) vs.redo = -1;
      vs.busy = undefined;
      drawVersions();
      if (first) vsEl?.querySelector?.('.bn-av-vtitle')?.focus?.();
    },
    diff(payload) {
      if (!vs || typeof payload?.text !== 'string') return;
      vs.full[payload.a + '..' + payload.b] = payload.text;
      drawVersions();
    },
    openVersions,
    get versionsOpen() { return !!vs; },
    // Yamori's gecko sprite sheet for a tint, and its frame order (the timeline's lane geckos).
    sprite: tint => sheet(tint),
    frameKeys: KEYS,
    get active() { return !!data; },
  };
}

// Colours are the brief's (cyan: changed, amber: read before accepting, mint: done) mixed
// with the editor's own tokens, so light and high-contrast themes still read. Items sit in
// the map's one panel (the timeline's card); their bins carry an amber edge and a number.
const AGENT_VIEW_STYLE = `
.st-bins { --av-cyan: #58b6f5; --av-amber: #e5a93c; --av-mint: #6cd294; }
body[data-palette="paper"] .st-bins { --av-cyan: var(--read-ink); --av-amber: #8a6100; --av-mint: #21633e; }
body.vscode-high-contrast .st-bins, body.vscode-high-contrast-light .st-bins { --av-cyan: var(--vscode-focusBorder, var(--bn-ink)); --av-amber: var(--vscode-editorWarning-foreground, var(--bn-ink)); --av-mint: var(--vscode-testing-iconPassed, var(--bn-ink)); }
.st-bins .bn-av-icon { flex: none; display: inline-block; width: 21px; height: 16px; background-repeat: no-repeat; image-rendering: pixelated; }
.st-bins .bn-av-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.st-bins .bn-av-item { display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: 10px; padding: 9px 10px; border: 1px solid transparent; border-radius: var(--bn-r); }
.st-bins .bn-av-item.sel { background: var(--bn-surface-2); border-color: var(--bn-hair); }
.st-bins .bn-av-item.ask { border-color: color-mix(in oklch, var(--av-amber) 50%, var(--bn-hair)); }
.st-bins .bn-av-num, .st-bins .bn-av-badge { box-sizing: border-box; display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; font: 600 11px/1 var(--bn-mono); color: var(--av-amber); background: color-mix(in oklch, var(--av-amber) 12%, transparent); }
.st-bins .bn-av-text:focus-visible, .st-bins .bn-av-badge:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 3px; }
.st-bins .bn-av-meta { margin-top: 3px; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-pb-list { gap: 10px; }
.st-bins .bn-pb { grid-template-columns: 20px minmax(0, 1fr) auto; gap: 10px 8px; padding: 12px 8px 12px 10px; border-color: var(--bn-hair); background: var(--bn-surface); border-radius: var(--bn-r-lg); }
.st-bins .bn-pb.sel { border-color: color-mix(in oklch, var(--av-amber) 55%, var(--bn-hair)); }
.st-bins .bn-pb.sent { grid-template-columns: 20px minmax(0, 1fr); align-items: center; padding: 8px 10px; background: transparent; border-style: dashed; }
.st-bins .bn-pb-check { text-align: center; font-weight: 700; color: var(--av-mint); }
.st-bins .bn-pb-sent { margin: 0; font-size: 13px; color: var(--bn-muted); }
.st-bins .bn-pb-settledline { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.st-bins .bn-pb-struck { margin: 0; font-size: 12.5px; line-height: 1.4; color: var(--bn-muted); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.st-bins .bn-pb-struck s { text-decoration-thickness: 1px; }
.st-bins .bn-pb-keptline { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; min-width: 0; }
.st-bins .bn-pb.kept .bn-pb-sent { overflow-wrap: anywhere; }
.st-bins .bn-pb-keptwords { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.st-bins .bn-pb-keptnote { margin: 0; font-size: 12px; line-height: 1.4; color: var(--bn-muted); }
.st-bins .bn-pb-text { margin: 0; font-size: 14px; line-height: 1.45; color: var(--bn-ink); text-wrap: pretty; overflow-wrap: anywhere; }
.st-bins .bn-pb-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; margin-top: 10px; }
.st-bins .bn-pb-send { display: inline-flex; align-items: center; gap: 6px; padding-inline: 9px 11px; }
.st-bins .bn-pb-links { display: inline-flex; align-items: center; gap: 12px; white-space: nowrap; }
.st-bins .bn-pb-link { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; min-height: 24px; padding: 0 6px; margin: 0 -6px; border-radius: 4px; font-size: 12.5px; color: var(--bn-ink); }
.st-bins .bn-pb-link.quiet { color: var(--bn-muted); }
.st-bins .bn-pb-link:hover { background: var(--bn-surface-2); color: var(--bn-ink); }
.st-bins .bn-pb-chev { transition: transform .15s ease; }
.st-bins .bn-pb-link[aria-expanded="true"] .bn-pb-chev { transform: rotate(90deg); }
.st-bins .bn-pb-more { all: unset; box-sizing: border-box; cursor: pointer; align-self: start; display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 6px; color: var(--bn-muted); }
.st-bins .bn-pb-more .bn-ico { width: 18px; height: 18px; stroke-width: 3; }
@media (prefers-reduced-motion: reduce) { .st-bins .bn-pb-chev { transition: none; } }
.st-bins .bn-pb-more:hover, .st-bins .bn-pb-more[aria-expanded="true"] { color: var(--bn-ink); background: var(--bn-surface-2); }
.st-bins :is(.bn-pb-link, .bn-pb-more, .bn-pb-menu button):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 3px; }
.st-bins .bn-pb-menu { display: flex; flex-direction: column; margin-top: 6px; padding: 4px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-surface-2); }
.st-bins .bn-pb-menu button { all: unset; cursor: pointer; padding: 6px 8px; border-radius: 4px; font-size: 12.5px; color: var(--bn-ink); }
.st-bins .bn-pb-menu button:hover { background: var(--bn-surface); }
.st-bins .bn-pb-menu button[disabled] { cursor: default; color: var(--bn-muted); }
.st-bins .bn-pb-box { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; padding: 10px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); }
.st-bins .bn-pb-box .bn-pb-acts { margin-top: 0; }
.st-bins .bn-pb-msg { box-sizing: border-box; width: 100%; min-height: 84px; resize: vertical; padding: 8px 10px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-surface); color: var(--bn-ink); font: 13px/1.5 var(--vscode-font-family, system-ui, sans-serif); }
.st-bins .bn-pb-msg:focus { outline: 2px solid var(--bn-focus); outline-offset: -1px; }
.st-bins .bn-pb-where { margin: 0; font-size: 12px; line-height: 1.45; color: var(--bn-muted); }
.st-bins .bn-pb-cmd { margin: 0; padding: 8px 10px; border-radius: var(--bn-r); background: var(--bn-surface); white-space: pre-wrap; word-break: break-all; font: 11.5px/1.5 var(--bn-mono); color: var(--bn-ink); }
.st-bins .bn-pb-note { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--bn-ink); }
.st-bins .bn-pb-ev { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--bn-hair); }
.st-bins .bn-pb-log { margin: 2px 0 0; font-size: 12.5px; line-height: 1.45; color: var(--bn-ink); overflow-wrap: anywhere; }
.st-bins .bn-bin.bn-av-warm { border-color: color-mix(in oklch, var(--av-amber) 60%, var(--bn-border)); }
.st-bins .bn-av-badge { flex: none; padding: 0; border: 0; cursor: pointer; }
/* A card's problem numbers: whole circles, side by side, at the right end of the title's line. The
   name shortens for them. The AI and rules marks go on a line under both. Where a card has
   room for one line only they stay between the two while there is room, each whole or not at all. */
.st-bins .bn-av-nums { flex: none; display: inline-flex; gap: 4px; margin-inline-start: auto; }
.st-bins .bn-bin .bn-head:has(> .bn-av-nums) { flex-wrap: wrap; }
.st-bins .bn-bin > .bn-head:has(> .bn-av-nums) > .bn-title { flex: 1 1 0; min-width: 0; }
.st-bins .bn-bin:not(.roomy) > .bn-head:has(> .bn-av-nums) > .bn-title { -webkit-line-clamp: 1; }
.st-bins .bn-bin > .bn-head:has(> .bn-av-nums) > .bn-badges { order: 1; flex: 1 0 100%; justify-content: flex-end; }
.st-bins .bn-bin > .bn-head:has(> .bn-av-nums) > .bn-badges:empty { display: none; }
.st-bins .bn-bin:is(.compact:not(.tall), .tiny, .bn-container) > .bn-head:has(> .bn-av-nums) { flex-wrap: nowrap; align-items: center; }
.st-bins .bn-bin:is(.compact:not(.tall), .tiny, .bn-container) > .bn-head:has(> .bn-av-nums) > .bn-title { flex: 1 1 10ch; }
.st-bins .bn-bin:is(.compact:not(.tall), .tiny, .bn-container) > .bn-head:has(> .bn-av-nums) > .bn-badges { order: 0; flex: 0 1000 auto; min-width: 0; max-height: 20px; flex-wrap: wrap; row-gap: 32px; overflow: clip; overflow-clip-margin: 3px; }
.st-bins .bn-bin:is(.compact:not(.tall), .tiny, .bn-container) > .bn-head:has(> .bn-av-nums) > .bn-badges::before { content: ''; width: 0; margin-right: -6px; }
.st-bins .bn-bin:is(.compact:not(.tall), .tiny, .bn-container) > .bn-head:has(> .bn-av-nums) > .bn-badges > .bn-badge:not(.ai, .rules) { flex: 1 1 22px; max-width: max-content; }
.st-bins .bn-av-badge.sel { box-shadow: inset 0 0 0 1.5px var(--av-amber); }
.st-bins .bn-av-layer { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 3; pointer-events: none; }
.st-bins .bn-av-gk { position: absolute; left: 0; top: 0; width: 0; height: 0; will-change: transform; }
/* A gecko sent to a file an agent read: it fades out when the read is over. */
.st-bins .bn-av-gk.bn-av-dart { transition: opacity .25s ease; }
.st-bins .bn-av-gk.bn-av-dart.leaving { opacity: 0; }
/* Reduced motion: the bin of the file read glows a moment instead. */
.st-bins .bn-av-readping { box-shadow: 0 0 0 2px var(--bn-focus), 0 0 18px -4px var(--bn-focus); transition: box-shadow .3s ease; }
.st-bins .bn-av-gk > span { position: absolute; }
.st-bins .bn-av-glow { border-radius: 50%; opacity: 0; }
.st-bins .bn-av-cone { left: 0; opacity: 0; transform-origin: 0 50%; background: radial-gradient(ellipse at 0% 50%, rgba(114, 228, 255, .22), transparent 70%); clip-path: polygon(0 50%, 100% 0, 100% 100%); }
.st-bins .bn-av-body { background-repeat: no-repeat; image-rendering: pixelated; transform-origin: 45% 55%; }
/* Beside it, in the gap under its bin: never on the next bin's name and problem numbers. */
.st-bins .bn-av-gklabel { top: -2px; right: 20px; white-space: nowrap; padding: 4px 7px; border-radius: 6px; font-size: 11px; line-height: 1.2; color: var(--bn-ink); background: var(--bn-surface); box-shadow: inset 0 0 0 1px var(--bn-border), var(--bn-shadow); }
.st-bins .bn-av-gklabel.empty { display: none; }
.st-bins .bn-av-gk.ahead .bn-av-gklabel { right: auto; left: 24px; }
.st-bins .bn-av-gk.local .bn-av-gklabel { right: auto; left: -8px; }
.st-bins .bn-av-gk.local .bn-av-body { pointer-events: auto; cursor: default; }
.st-bins .bn-av-gklabel.amber { color: var(--av-amber); }
.st-bins .bn-av-gklabel.mint { color: var(--av-mint); }
.st-bins .bn-av-print { position: absolute; width: 3px; height: 3px; margin: -1.5px 0 0 -1.5px; border-radius: 50%; opacity: .5; }
.st-bins .bn-av-dacts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.st-bins .bn-av-primary { background: var(--bn-btn); color: var(--bn-on-btn); border-color: transparent; }
.st-bins .bn-av-ltime { font: 11.5px var(--bn-mono); color: var(--bn-muted); white-space: pre-wrap; }
.st-bins :is(.bn-av-words, .bn-av-asked) { margin: 6px 0 0; padding: 8px 10px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); }
.st-bins .bn-av-words { border-color: color-mix(in oklch, var(--av-amber) 40%, var(--bn-hair)); }
.st-bins .bn-av-diff { margin: 6px 0 0; padding: 8px 10px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); white-space: pre-wrap; font: 12px/1.55 var(--bn-mono); }
.st-bins .bn-av-diff .add { color: var(--bn-add, var(--av-mint)); }
.st-bins .bn-av-diff .del { color: var(--vscode-gitDecoration-deletedResourceForeground, #f38b8b); }
.st-bins :is(.bn-av-vlink, .bn-av-vtoggle, .bn-av-vlinkbtn):focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 3px; }
.st-bins .bn-av-versions { position: absolute; inset: 0; z-index: 40; overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; background: var(--bn-page); font-size: 13px; line-height: 1.5; }
.st-bins .bn-av-versions[hidden] { display: none; }
.st-bins .bn-av-vtop { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; padding: 10px 16px; border-bottom: 1px solid var(--bn-hair); background: var(--bn-page); font-size: 12.5px; }
.st-bins .bn-av-vwho { display: inline-flex; align-items: center; gap: 8px; color: var(--bn-ink); }
.st-bins .bn-av-vsaved { margin-inline-start: auto; color: var(--bn-muted); }
.st-bins .bn-av-vbody { box-sizing: border-box; width: 100%; padding: 18px 22px 26px; display: flex; flex-direction: column; gap: 14px; overflow-wrap: anywhere; }
.st-bins .bn-av-vhead2 { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 28px; }
.st-bins .bn-av-vasked { margin: 0; flex: 1 1 320px; color: var(--bn-muted); }
.st-bins .bn-av-vasked b { color: var(--bn-ink); font-weight: 500; }
.st-bins .bn-av-vscroll { overflow-x: auto; padding: 4px 2px 10px; }
.st-bins .bn-av-vgrid { position: relative; display: grid; gap: 22px 0; align-items: start; min-width: min-content; }
.st-bins .bn-av-vwires { position: absolute; inset: 0 auto auto 0; pointer-events: none; overflow: visible; }
.st-bins .bn-av-vwires path { fill: none; stroke-width: 1.3; }
.st-bins .bn-av-vwires .note { stroke: var(--av-amber); }
.st-bins .bn-av-vwires .log { stroke: var(--bn-muted); stroke-dasharray: 2 4; opacity: .7; }
.st-bins .bn-av-vwires .left { stroke: var(--av-amber); stroke-dasharray: 4 4; opacity: .8; }
.st-bins .bn-av-vwires .dep { stroke: var(--bn-muted); stroke-dasharray: 3 5; opacity: .7; }
.st-bins .bn-av-vabove { align-self: end; display: flex; flex-direction: column; gap: 10px; margin: 0 6px; }
.st-bins .bn-av-vbelow { display: flex; flex-direction: column; gap: 10px; margin: 0 6px; }
.st-bins .bn-av-vnote { margin: 0; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; border: 1px solid color-mix(in oklch, var(--av-amber) 45%, var(--bn-hair)); border-radius: var(--bn-r-lg); background: color-mix(in oklch, var(--av-amber) 6%, var(--bn-surface)); color: var(--bn-ink); }
.st-bins .bn-av-vnote p { margin: 0; }
.st-bins .bn-av-vnote.left { border-style: dashed; background: transparent; }
.st-bins .bn-av-vnote .bn-av-words { margin: 2px 0 0; padding: 2px 0 2px 10px; border: 0; border-left: 2px solid var(--av-amber); border-radius: 0; color: color-mix(in oklch, var(--av-amber) 70%, var(--bn-ink)); }
.st-bins .bn-av-vcard { position: relative; z-index: 1; box-sizing: border-box; min-height: 100%; display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; border: 1px solid var(--bn-border); border-radius: var(--bn-r-lg); background: var(--bn-surface); box-shadow: var(--bn-shadow-1, none); }
.st-bins .bn-av-vcard.picked { border-color: var(--av-cyan); box-shadow: 0 0 0 1px var(--av-cyan), 0 0 22px color-mix(in oklch, var(--av-cyan) 30%, transparent); }
.st-bins .bn-av-vmap { display: grid; grid-template-columns: 1fr 1.6fr 1fr; gap: 6px; padding: 8px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r); background: var(--bn-page); min-height: 58px; }
.st-bins .bn-av-vpart { display: flex; flex-direction: column; gap: 4px; padding: 5px 6px; border: 1px solid var(--bn-hair); border-radius: 5px; min-width: 0; }
.st-bins .bn-av-vpart span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 9.5px; line-height: 1.2; color: var(--bn-muted); }
.st-bins .bn-av-vpart i { display: block; height: 5px; border-radius: 2px; background: color-mix(in oklch, var(--bn-muted) 30%, transparent); }
.st-bins .bn-av-vpart i.lit { background: var(--av-cyan); }
.st-bins .bn-av-vpart.on { border-color: color-mix(in oklch, var(--av-cyan) 45%, var(--bn-hair)); }
.st-bins .bn-av-vpart.empty { border-style: dashed; opacity: .55; }
.st-bins .bn-av-varrow { position: relative; align-self: center; height: 28px; padding: 0; border: 0; background: transparent; cursor: pointer; }
.st-bins .bn-av-varrow i { position: absolute; left: 4px; right: 10px; top: 13px; height: 2px; background: var(--av-cyan); }
.st-bins .bn-av-varrow i::after { content: ''; position: absolute; right: -8px; top: -4px; border: 5px solid transparent; border-left: 7px solid var(--av-cyan); }
.st-bins .bn-av-varrow b { position: absolute; left: 50%; top: 10px; width: 9px; height: 9px; margin-left: -6px; border-radius: 50%; background: var(--av-amber); }
.st-bins .bn-av-varrow:is(.on, :hover) i { height: 3px; }
.st-bins .bn-av-vdeps { position: relative; z-index: 1; display: flex; flex-direction: column; gap: 8px; margin-left: 34px; }
.st-bins .bn-av-vdeps p { margin: 0; color: var(--bn-muted); }
.st-bins .bn-av-vdeps ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.st-bins .bn-av-vdeps li { padding: 8px 12px; border: 1px dashed var(--bn-border); border-radius: var(--bn-r-lg); color: var(--bn-ink); background: var(--bn-page); }
.st-bins .bn-av-varrowbox { position: relative; z-index: 1; margin: 0 6px; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 12px 14px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r-lg); background: var(--bn-surface); }
.st-bins .bn-av-varrowbox.on { border-color: color-mix(in oklch, var(--av-cyan) 45%, var(--bn-hair)); }
.st-bins .bn-av-vredo { margin-top: auto; align-self: flex-start; font-size: 12px; }
.st-bins .bn-av-vredo.on { text-decoration: underline; text-underline-offset: 3px; }
.st-bins .bn-av-vredopanel { align-items: stretch; }
.st-bins .bn-av-vredotext { flex: 1 1 420px; display: flex; flex-direction: column; gap: 8px; }
.st-bins .bn-av-vreply { box-sizing: border-box; width: 100%; min-height: 48px; resize: vertical; padding: 10px 12px; border: 1px solid var(--bn-border); border-radius: var(--bn-r); background: var(--bn-page); color: var(--bn-ink); font: 12.5px/1.5 var(--bn-mono); }
.st-bins .bn-av-vreply:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 1px; }
.st-bins .bn-av-vredoacts { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
.st-bins .bn-av-vtitle { margin: 0; font-size: 19px; font-weight: 600; letter-spacing: -.01em; color: var(--bn-ink); outline: none; text-wrap: pretty; }
.st-bins .bn-av-vcard.final { border-color: color-mix(in oklch, var(--av-cyan) 50%, var(--bn-border)); }
.st-bins .bn-av-vcard header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.st-bins .bn-av-vcard p { margin: 0; color: var(--bn-ink); }
.st-bins .bn-av-vhead { font: 600 11px/1.4 var(--bn-mono); letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-av-vid { padding: 1px 6px; border: 1px solid var(--bn-hair); border-radius: 5px; font: 11px var(--bn-mono); color: var(--bn-muted); }
.st-bins .bn-av-varrow:focus-visible { outline: 2px solid var(--bn-focus); outline-offset: 2px; border-radius: 4px; }
.st-bins .bn-av-varrowbox > * { align-self: stretch; }
.st-bins .bn-av-varrowbox > .bn-av-vtoggle { align-self: flex-start; }
.st-bins .bn-av-vtime { margin: 0; font: 11.5px var(--bn-mono); color: var(--bn-muted); white-space: pre-wrap; }
.st-bins .bn-av-vline { margin: 0; color: var(--bn-ink); }
.st-bins :is(.bn-av-vtoggle, .bn-av-vlinkbtn) { all: unset; cursor: pointer; font-size: 12.5px; color: var(--bn-link); }
.st-bins .bn-av-vmore { margin: 0; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-av-vlast { margin: 4px 0 0; padding: 12px 14px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; border: 1px solid var(--bn-hair); border-radius: var(--bn-r-lg); background: var(--bn-surface); color: var(--bn-muted); }
.st-bins .bn-av-vlast > p { margin: 0; flex: 1 1 320px; }
.st-bins .bn-av-vlast b { color: var(--bn-ink); font-weight: 500; }
.st-bins .bn-av-vredo:disabled { opacity: .5; cursor: default; }
.st-bins .bn-av-vnotice { margin: 0; padding: 10px 12px; border: 1px solid color-mix(in oklch, var(--av-mint) 35%, var(--bn-hair)); border-radius: var(--bn-r-lg); background: color-mix(in oklch, var(--av-mint) 6%, var(--bn-surface)); color: var(--bn-ink); }
.st-bins .bn-av-vwait { margin: 0; padding: 18px 22px; color: var(--bn-muted); }
/* A session with no snapshots: what its log says. */
.st-bins .bn-av-past { padding: 14px 22px 22px; display: grid; gap: 14px; max-width: 760px; }
.st-bins .bn-av-pnote { margin: 0; font-size: 12px; color: var(--bn-muted); }
.st-bins .bn-av-psec { display: grid; gap: 6px; }
.st-bins .bn-av-phead { margin: 0; font: 600 12px/1.4 var(--bn-mono); letter-spacing: .06em; text-transform: uppercase; color: var(--bn-muted); }
.st-bins .bn-av-plist { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
.st-bins .bn-av-plist li.first { color: var(--bn-ink); }
.st-bins .bn-av-plist code { font-size: 12px; overflow-wrap: anywhere; }
@container (max-width: 640px) { .st-bins .bn-av-facts { grid-template-columns: minmax(0, 1fr); } }
@media (prefers-reduced-motion: reduce) { .st-bins .bn-av-gk { will-change: auto; } }
`;

module.exports = { createAgentView, GECKO_FRAMES, AGENT_VIEW_STYLE };
