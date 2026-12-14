// Yamori's geckos while a project is mapped (views/search-party.js): each gecko is one AI
// call at work and goes to what that call works on (a stage or part on the map, else a tile
// naming it with the files it reads); with no call it rests; a resting one visits a part that
// appears; reduced motion places them without walking. The Map my system card shows the
// calls' tiles and how far mapping is.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSearchParty, jobTitle } = require('../src/views/search-party');
const { GECKO_FRAMES } = require('../src/views/agent-view');

// Just enough DOM for the party: elements that record their animations.
function fakeH(log) {
  const make = (tag, attrs = {}, ...children) => {
    const classes = new Set(String(attrs.class || '').split(' ').filter(Boolean));
    const node = {
      tag, hidden: 'hidden' in attrs, style: {}, children: [], parent: undefined, clientWidth: 600, clientHeight: 150, textContent: '',
      get className() { return [...classes].join(' '); },
      classList: { add: name => classes.add(name), contains: name => classes.has(name) },
      append(...items) { for (const item of items) { item.parent = node; node.children.push(item); } },
      remove() { if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node); },
      querySelectorAll(selector) { const cls = selector.replace(/^\./, ''); const out = []; const walk = item => { for (const child of item.children || []) { if (typeof child === 'object') { if (child.classList?.contains(cls)) out.push(child); walk(child); } } }; walk(node); return out; },
      animate(keyframes, options) {
        const entry = { node, keyframes, options, cancelled: false };
        log.push(entry);
        let finish;
        const finished = new Promise((resolve, reject) => { finish = resolve; entry.reject = reject; if (options.iterations !== Infinity) setTimeout(resolve, Math.min(5, options.duration || 1)); });
        // As in browsers, a cancelled animation's finished promise rejects without an unhandled rejection.
        finished.catch(() => {});
        return { currentTime: 0, finished, cancel() { entry.cancelled = true; entry.reject?.(new Error('cancelled')); finish = undefined; } };
      },
    };
    for (const child of children.flat()) if (child !== undefined) node.append(child);
    return node;
  };
  return make;
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const walksOf = log => log.filter(entry => entry.node.classList.contains('yp-gecko') && entry.keyframes[0]?.transform);
const at = transform => { const match = /translate(?:3d)?\(([-\d.]+)px, ([-\d.]+)px/.exec(transform); return match ? { x: Number(match[1]), y: Number(match[2]) } : undefined; };
const lastGoal = log => at(walksOf(log).at(-1).keyframes[1].transform);
// A fixed, varied sequence instead of Math.random.
const seeded = () => { let n = 7; return () => (n = (n * 9301 + 49297) % 233280) / 233280; };
const party = (options = {}) => { const log = []; return { log, party: createSearchParty({ h: fakeH(log), frames: GECKO_FRAMES, random: seeded(), ...options }) }; };

test('a job is a gecko at a tile naming it, reading its files in turn; no job, it rests', async () => {
  const { log, party: p } = party();
  assert.equal(p.el.hidden, true, 'hidden until mapping starts');
  p.start();
  assert.equal(p.el.hidden, false);
  assert.equal(p.el.querySelectorAll('.yp-gecko').length, 1, 'one gecko waits');
  await sleep(30);
  assert.equal(walksOf(log).length, 0, 'with no work, nothing walks');
  p.work([{ id: 1, title: 'Email helper › Answer', files: ['agents/email/run.py', 'agents/email/inbox.py'] }]);
  const [tile] = p.el.querySelectorAll('.yp-tile');
  assert.equal(tile.children[0].textContent, 'Email helper › Answer');
  assert.equal(tile.children[1].textContent, 'agents/email/run.py', 'the file that call reads');
  await sleep(30);
  const goal = lastGoal(log), place = at(tile.style.transform);
  assert.ok(Math.abs(goal.x - (place.x - 42 + 4)) < 0.5 && Math.abs(goal.y - (place.y + 6)) < 0.5, 'the gecko works beside its tile');
  assert.ok(log.some(entry => entry.node.classList.contains('yp-sprite') && entry.keyframes.some(frame => /%/.test(frame.backgroundPosition) && frame.backgroundPosition !== '0% 0')), 'it reads (tongue flicks)');
  // The call ends: its tile goes and the gecko rests where it is.
  p.work([]);
  const walks = walksOf(log).length;
  await sleep(400);
  assert.equal(p.el.querySelectorAll('.yp-tile').filter(node => !node.classList.contains('gone')).length, 0);
  assert.equal(walksOf(log).length, walks, 'resting: no walking');
  p.stop();
  assert.equal(p.el.hidden, true);
});

test('work on something on the map: the gecko perches on its top edge; two calls on one part line up', async () => {
  const { log, party: p } = party();
  p.start();
  const part = { x: 100, y: 60, w: 240, h: 80 };
  p.work([{ id: 1, title: 'Lead scoring › Score', target: part }, { id: 2, title: 'Lead scoring › Save', target: part }]);
  await sleep(30);
  assert.equal(p.el.querySelectorAll('.yp-tile').length, 0, 'no tile: the bin is the place');
  const goals = walksOf(log).map(entry => at(entry.keyframes[1].transform));
  assert.deepEqual(goals.map(goal => [Math.round(goal.x), Math.round(goal.y)]).sort((a, b) => b[0] - a[0]), [[292, 39], [248, 39]], 'right corner first, then beside it, on the top edge');
  // The map panned: they follow.
  p.work([{ id: 1, title: 'Lead scoring › Score', target: { ...part, x: 60 } }, { id: 2, title: 'Lead scoring › Save', target: { ...part, x: 60 } }]);
  await sleep(30);
  assert.deepEqual(walksOf(log).slice(-2).map(entry => Math.round(at(entry.keyframes[1].transform).x)).sort((a, b) => b - a), [252, 208]);
  p.stop();
});

test('a gecko whose call ends on a card steps off it to rest', async () => {
  let cards = [];
  const { log, party: p } = party({ keepOff: () => cards });
  p.start();
  p.work([{ id: 1, title: 'Lead scoring › Score', target: { x: 100, y: 60, w: 240, h: 80 } }]);
  await sleep(30);
  // The map redrew: a card now covers where it works.
  cards = [{ x: 260, y: 0, w: 340, h: 150 }];
  p.work([]);
  await sleep(40);
  const goal = lastGoal(log);
  assert.ok(goal.x + 42 <= 260, 'it rests clear of the card, at ' + goal.x);
  p.stop();
});

test('at most four geckos; more calls wait for one', async () => {
  const { party: p } = party();
  p.start();
  p.work(Array.from({ length: 6 }, (_, index) => ({ id: index + 1, title: 'Part ' + index, files: ['a.py'] })));
  await sleep(20);
  assert.equal(p.el.querySelectorAll('.yp-gecko').length, 4);
  assert.equal(p.el.querySelectorAll('.yp-tile').length, 4, 'a tile for each call with a gecko');
  p.stop();
});

test('tiles stay off the cards', async () => {
  const { party: p } = party({ keepOff: () => [{ x: 0, y: 0, w: 250, h: 150 }] });
  p.start();
  p.work([{ id: 1, title: 'Finding the parts', files: ['main.py'] }]);
  const place = at(p.el.querySelectorAll('.yp-tile')[0].style.transform);
  assert.ok(place.x - 42 >= 250, 'the tile and its gecko are beside the card, the tile at ' + place.x);
  p.stop();
});

test('a part appears: a resting gecko runs to its top corner and glints; a working one stays at work', async () => {
  const { log, party: p } = party();
  p.start();
  p.work([{ id: 1, title: 'Finding the parts', files: ['main.py'] }]);
  await sleep(20);
  const before = walksOf(log).length;
  await p.found({ x: 400, y: 60, w: 150, h: 80 });
  assert.equal(walksOf(log).length, before, 'the only gecko is at work: no visit');
  p.work([]);
  await sleep(20);
  await p.found({ x: 400, y: 60, w: 150, h: 80 });
  const goal = lastGoal(log);
  assert.deepEqual([Math.round(goal.x), Math.round(goal.y)], [500, 39]);
  assert.ok(log.some(entry => entry.node.classList.contains('yp-sprite') && entry.keyframes.some(frame => frame.backgroundPosition === `${(10 / 11) * 100}% 0`)), 'it glints');
  p.stop();
});

test('reduced motion: placed where they work, nothing animates, files listed not cycled', async () => {
  const { log, party: p } = party({ still: () => true });
  p.start();
  p.work([{ id: 1, title: 'Email helper › Answer', files: ['run.py', 'inbox.py'] }]);
  await sleep(50);
  assert.equal(log.length, 0, 'no animation at all');
  assert.equal(p.el.querySelectorAll('.yp-tile')[0].children[1].textContent, 'run.py +1');
  const gecko = p.el.querySelectorAll('.yp-gecko')[0], tile = p.el.querySelectorAll('.yp-tile')[0];
  assert.equal(Math.round(at(gecko.style.transform).x), Math.round(at(tile.style.transform).x - 38));
  p.stop();
});

test('each call in words', () => {
  assert.equal(jobTitle({ kind: 'find' }), 'Finding the parts');
  assert.equal(jobTitle({ kind: 'plan', partName: 'Email helper' }), 'Email helper · planning its stages');
  assert.equal(jobTitle({ kind: 'gaps', part: 'email-helper' }), 'email-helper · placing what the plan left out');
  assert.equal(jobTitle({ kind: 'steps', partName: 'Email helper', stageName: 'Answer' }), 'Email helper › Answer');
});

test('the start screen: the plan and cost beside a resting gecko; pressed, the same field goes to work and the steps become a checklist', async () => {
  const { fakeDocument } = require('./helpers/fake-dom');
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument(), root = doc.createElement('section');
  const view = mountStages(root, () => {});
  const text = node => (typeof node === 'string' ? node : node.text !== undefined ? node.text : [node.textContent || '', ...(node.children || []).map(text)].join(' '));
  const steps = () => root.querySelectorAll('li.st-start-step').map(node => node.className.replace('st-start-step ', ''));
  // Before: what it will do and what it costs, and a gecko resting beside the outline of a map.
  view.update({ layered: true, mapped: false, repo: 'nanoGPT', estimate: { calls: 5, tokens: 108000, candidates: 12, areas: 4 } });
  assert.match(text(root), /See how nanoGPT fits together/);
  assert.match(text(root), /reads the 12 places your code could start/);
  assert.match(text(root), /About 4 parts/);
  assert.match(text(root), /About 5 AI calls .*About 108k tokens .*Later, only code you change/);
  assert.match(text(root), /Map my system/);
  assert.deepEqual(steps(), ['todo', 'todo', 'todo']);
  const field = root.querySelector('div.st-search-field');
  assert.ok(field && root.querySelectorAll('div.st-ghost').length === 4, 'the outline of a map');
  assert.equal(field.querySelectorAll('div.yp-gecko').length, 1, 'a gecko waits there');
  assert.ok(!field.classList.contains('working'));
  // Pressed: the same field, its outline gone, the call's tile; step one is under way.
  view.update({ layered: true, mapped: false, repo: 'nanoGPT', busy: 'Finding the parts of your system…', mapping: { phase: 'finding', done: 0, total: 0, jobs: [{ id: 1, kind: 'find', files: ['server/app.py', 'agents/email/run.py'] }] } });
  assert.equal(root.querySelector('div.st-search-field'), field, 'the same field: its gecko keeps going');
  assert.ok(field.classList.contains('working'), 'the outline dissolves');
  assert.match(text(root), /Finding the parts of nanoGPT/);
  assert.match(text(root), /Finding the parts .*server\/app\.py/, "the call's tile and the file it reads");
  assert.deepEqual(steps(), ['now', 'todo', 'todo']);
  assert.doesNotMatch(text(root), /Map my system/, 'no button while it maps');
  view.update({ layered: true, mapped: false, repo: 'nanoGPT', busy: 'Mapping steps 1/3…', mapping: { phase: 'parts', done: 1, total: 3, jobs: [{ id: 4, kind: 'steps', part: 'email-helper', partName: 'Email helper', stage: 'answer', stageName: 'Answer', files: ['agents/email/run.py'] }] } });
  assert.match(text(root), /Mapping 3 parts/);
  assert.match(text(root), /1 part of 3 done/);
  assert.match(text(root), /Email helper › Answer/);
  assert.deepEqual(steps(), ['done', 'now', 'todo']);
  const bar = root.querySelector('div.st-search-bar');
  assert.equal(bar.attributes['aria-valuenow'] ?? bar.getAttribute?.('aria-valuenow'), '1');
  assert.equal(bar.children[0].style.width, '33%');
  // Stopped before any part: the start again.
  view.update({ layered: true, mapped: false, repo: 'nanoGPT', estimate: { calls: 5, tokens: 108000 } });
  assert.ok(!field.classList.contains('working'));
  assert.match(text(root), /Map my system/, 'the button is back');
});

test("the start screen's gecko keeps off the map outline, read from the page as browsers give it (a NodeList, not an array)", () => {
  const { fakeDocument } = require('./helpers/fake-dom');
  const { mountStages } = require('../src/views/stages');
  const doc = fakeDocument();
  // As in a browser: every element has a size, and querySelectorAll gives a NodeList
  // (indexed, iterable, forEach; no array methods).
  const asked = [];
  const create = doc.createElement.bind(doc);
  doc.createElement = (...args) => {
    const node = create(...args);
    const all = node.querySelectorAll.bind(node);
    node.querySelectorAll = selector => {
      const found = all(selector);
      return Object.assign(Object.create({ item: i => found[i] ?? null, forEach: fn => found.forEach(fn), [Symbol.iterator]: () => found[Symbol.iterator]() }), found, { length: found.length });
    };
    node.querySelector = selector => all(selector)[0] || null;
    node.getBoundingClientRect = () => {
      if (node.classList?.contains('st-ghost')) asked.push(node.className);
      return { left: 0, top: 0, width: 600, height: 300 };
    };
    return node;
  };
  const root = doc.createElement('section');
  const view = mountStages(root, () => {});
  assert.doesNotThrow(() => view.update({ layered: true, mapped: false, repo: 'nanoGPT', estimate: { calls: 5, tokens: 108000 } }));
  assert.ok(asked.length > 0, 'the outline was measured');
});
