'use strict';
// The agent view's words (agentwatch/words.ts): the model task per session, an answer kept
// to what was asked, and the screen with it (reworded items, confirmed leftovers only,
// parts no request was about, a line per part). And the controller: it asks only while
// the agent view is open, once per session's work, and keeps the answer in the map's meta.
require('./helpers/user-dir.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const { available } = require('../src/stages/db.ts');
const { createStages } = require('../src/stages/controller.ts');
const { applyWords, parseWords, wordsTask } = require('../src/agentwatch/words.ts');
const { mapped } = require('./helpers/mapped.cjs');

const T0 = Date.parse('2026-12-05T23:10:00Z'), M = 60_000;
const ref = line => ({ file: 'c1.jsonl', line });
const screenOf = () => ({
  from: T0, to: T0 + 30 * M,
  sessions: [{ id: 'c1', agent: 'claude', title: 'Rename the plan file', startedAt: T0, lastEventAt: T0 + 30 * M, state: 'done' }],
  moves: { c1: [] },
  changed: [
    { sessionId: 'c1', file: 'agent/planner.py', ts: T0 + 5 * M, eventId: 'c1:5', log: ref(6), diff: ['-PLAN_FILE = "plan.md"', '+PLAN_FILE = "steps.md"'] },
    { sessionId: 'c1', file: 'agent/actor.py', ts: T0 + 9 * M, eventId: 'c1:9', log: ref(10), diff: ['-RETRIES = 2', '+RETRIES = 5'] },
  ],
  requests: { c1: [{ ts: T0, text: 'Rename plan.md to steps.md.', eventId: 'c1:1', log: ref(1) }] },
  sentences: [
    { id: 'lo1', kind: 'leftover', sessionId: 'c1', agent: 'claude', ts: T0 + 5 * M, file: 'docs/old.md', text: 't', did: 'd', why: 'w', checked: 'c', reply: 'r', question: 'q', log: [],
      rename: { from: 'plan.md', to: 'steps.md' }, candidates: [{ file: 'docs/history.md', line: 3, text: 'wrote plan.md' }, { file: 'agent/evaluator.py', line: 12, text: 'open("plan.md")' }] },
    { id: 'lo2', kind: 'leftover', sessionId: 'c1', agent: 'claude', ts: T0 + 6 * M, text: 't', did: 'd', why: 'w', checked: 'c', reply: 'r', question: 'q', log: [],
      rename: { from: 'plan_file', to: 'steps_file' }, candidates: [{ file: 'agent/x.py', line: 1, text: 'plan_file' }] },
    { id: 'set1', kind: 'setting', sessionId: 'c1', agent: 'claude', ts: T0 + 9 * M, file: 'agent/planner.py', text: 'Claude Code now sets retries to 5 instead of 2, in actor.py.', did: 'd', why: 'w', checked: 'c', reply: 'r', question: 'q', log: [] },
  ],
  lastTest: { ts: T0 + 20 * M, cmd: 'pytest', passed: true, result: 'all 12 tests passed', afterLastChange: true },
  accepted: { sessions: {}, sentences: [] },
});
const places = { 'agent/planner.py': [{ part: 'run-agent', stage: 'plan' }], 'agent/actor.py': [{ part: 'tools', stage: 'act' }] };
const parts = new Map([['run-agent', { id: 'run-agent', name: 'Run agent', summary: 'Plans and acts.' }], ['tools', { id: 'tools', name: 'Tools', summary: 'Runs tools.' }]]);
const ANSWER = {
  did: 'renamed the plan file and raised the retries.',
  parts: [{ part: 'run-agent', line: 'Saves the plan as steps.md.' }, { part: 'nowhere', line: 'invented' }],
  items: [{ id: 'set1', text: 'Claude Code now retries a failed tool 5 times. It was 2.' }, { id: 'zzz', text: 'invented' }],
  leftovers: [{ id: 'lo1', keep: [1, 7], text: '' }],
  outside: [{ part: 'tools', why: 'It changed how often a failed tool is retried.' }, { part: 'ghost', why: 'invented' }, { part: 'Run agent', why: 'Told already.' }],
};

test('the task holds the requests, the changed parts with their changes, the items and the leftover lines', () => {
  const task = wordsTask(screenOf(), 'c1', places, parts);
  assert.deepEqual(task.parts.sort(), ['run-agent', 'tools']);
  assert.deepEqual(task.items, ['set1']);
  assert.deepEqual(task.leftovers, { lo1: 2, lo2: 1 });
  assert.match(task.prompt, /^You are Yamori\. A person handed work to a coding agent \(Claude Code\)/);
  for (const part of ['"text": "Rename plan.md to steps.md."', '"name": "Run agent"', '-RETRIES = 2', '"renamed": "plan.md → steps.md"', '"where": "agent/evaluator.py line 12"'])
    assert.ok(task.prompt.includes(part), part);
  assert.equal(wordsTask(screenOf(), 'c1', places, parts).key, task.key, 'the same work gives the same key');
  const changed = screenOf(); changed.changed[0].diff.push('+EXTRA = 1');
  assert.notEqual(wordsTask(changed, 'c1', places, parts).key, task.key);
});

test('the answer keeps only what was asked; the screen gets reworded items, confirmed leftovers, parts outside the requests', () => {
  const task = wordsTask(screenOf(), 'c1', places, parts);
  assert.equal(parseWords('not json', task), undefined);
  const words = parseWords('```json\n' + JSON.stringify(ANSWER) + '\n```', task);
  assert.equal(words.did, 'renamed the plan file and raised the retries');
  assert.deepEqual(words.parts.map(item => item.part), ['run-agent']);
  assert.deepEqual(words.items.map(item => item.id), ['set1']);
  assert.deepEqual(words.leftovers, [{ id: 'lo1', keep: [1], text: '' }]);
  assert.deepEqual(words.outside.map(item => item.part), ['tools', 'run-agent'], 'a part named by its name counts too');
  const screen = applyWords(screenOf(), { c1: words }, places, parts);
  assert.deepEqual(screen.did, { c1: 'renamed the plan file and raised the retries' });
  assert.deepEqual(screen.partLines, { 'run-agent': 'Saves the plan as steps.md.' });
  // Run agent already has an item (the setting): it is not told again as outside the requests.
  assert.deepEqual(screen.sentences.map(item => item.kind).sort(), ['leftover', 'outside', 'setting']);
  const [leftover, setting, outside] = ['leftover', 'setting', 'outside'].map(kind => screen.sentences.find(item => item.kind === kind));
  assert.equal(leftover.text, 'Claude Code renamed plan.md to steps.md, but one place in the code still uses the old name: evaluator.py line 12.');
  assert.deepEqual(leftover.code, [{ file: 'agent/evaluator.py', line: 12, text: 'open("plan.md")' }]);
  assert.equal(leftover.file, 'agent/evaluator.py');
  assert.equal(leftover.candidates, undefined);
  assert.equal(setting.text, 'Claude Code now retries a failed tool 5 times. It was 2.');
  assert.equal(outside.text, 'Claude Code also changed Tools, which none of your requests asked for. It changed how often a failed tool is retried.');
  assert.equal(outside.file, 'agent/actor.py');
  assert.deepEqual(outside.log.map(line => [line.what, line.line]), [['You asked', 1], ['The change, in agent/actor.py', 10]]);
  assert.match(outside.reply, /^I didn't ask you to change Tools\. Undo your changes to actor\.py/);
  // Without words: no leftover is shown (none is confirmed), nothing else changes.
  assert.deepEqual(applyWords(screenOf(), {}, places, parts).sentences.map(item => item.id), ['set1']);
});

test('the controller asks the model only while the agent view is open, once per session, and keeps the answer', { skip: !available() && 'node:sqlite is not available' }, async () => {
  const ctx = await mapped();
  const posted = [], prompts = [];
  const entry = { root: { fsPath: ctx.root, toString: () => 'file://' + ctx.root }, graph: ctx.graph, notes: { files: {} }, explanations: {} };
  const map = {
    connection: async () => ({ provider: 'claude', model: 'small', cliPath: 'claude' }),
    requestStructured: async ({ prompt }) => { prompts.push(prompt); return { raw: JSON.stringify({ ...ANSWER, parts: [{ part: 'run-agent', line: 'Saves the plan as steps.md.' }], outside: [] }) }; },
  };
  const make = () => createStages({ ui: {}, trust: { isTrusted: () => true }, map, setting: (name, fallback) => (name === 'map.bins' ? true : fallback), gitOperationInProgress: async () => false });
  let screen = make();
  const last = () => posted.filter(message => message.type === 'map/agentView').at(-1)?.agentView;
  try {
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    const data = screenOf();
    data.changed = data.changed.slice(0, 1);
    screen.agents(entry, data);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(prompts.length, 0, 'closed: no model call');
    assert.deepEqual(last().partLines, {});
    await screen.message(entry, { type: 'agentView/mode', open: true });
    for (let i = 0; i < 50 && !last()?.did?.c1; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(prompts.length, 1);
    assert.deepEqual(last().did, { c1: 'renamed the plan file and raised the retries' });
    assert.deepEqual(last().partLines, { 'run-agent': 'Saves the plan as steps.md.' });
    assert.equal(last().words.busy, false);
    // The same work again, and a new controller (a reload): the kept answer, no new call.
    screen.agents(entry, data);
    screen.dispose();
    screen = make();
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    screen.agents(entry, data);
    await screen.message(entry, { type: 'agentView/mode', open: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(prompts.length, 1);
    assert.deepEqual(last().did, { c1: 'renamed the plan file and raised the retries' });
  } finally { screen.dispose(); ctx.cleanup(); }
});

test('with no AI CLI the controller asks once, posts a few times (not in a loop), and says once that plain words need an AI CLI', { skip: !available() && 'node:sqlite is not available' }, async () => {
  const ctx = await mapped();
  const posted = [];
  let asked = 0;
  const entry = { root: { fsPath: ctx.root, toString: () => 'file://' + ctx.root }, graph: ctx.graph, notes: { files: {} }, explanations: {} };
  const map = {
    connection: async () => { asked++; throw new Error('Claude Code was not found on this computer. Use Set up AI to install it, or set its executable path in Yamori settings.'); },
    requestStructured: async () => { throw new Error('never reached'); },
  };
  const screen = createStages({ ui: {}, trust: { isTrusted: () => true }, map, setting: (name, fallback) => (name === 'map.bins' ? true : fallback), gitOperationInProgress: async () => false });
  try {
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    screen.agents(entry, screenOf());
    await screen.message(entry, { type: 'agentView/mode', open: true });
    await new Promise(resolve => setTimeout(resolve, 300));
    const views = posted.filter(message => message.type === 'map/agentView');
    assert.ok(views.length <= 4, `posted ${views.length} times in 300 ms`);
    assert.equal(asked, 1, 'asked once');
    const last = views.at(-1).agentView;
    assert.equal(last.words.busy, false);
    assert.equal(last.words.error, 'Plain words need an AI CLI. This is from the code and logs only.');
    // The code-only results are still there.
    assert.deepEqual(last.sentences.map(item => item.id), ['set1']);
    // New work from the agent asks again (once).
    const more = screenOf();
    more.changed.push({ sessionId: 'c1', file: 'agent/new.py', ts: T0 + 20 * M, eventId: 'c1:20', log: ref(20), diff: ['+X = 1'] });
    screen.agents(entry, more);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(asked, 2);
  } finally { screen.dispose(); ctx.cleanup(); }
});

test('what needs you is decided once: the posted view numbers exactly needsYou(), and the controller hands the same list to the versions view', { skip: !available() && 'node:sqlite is not available' }, async () => {
  const { needsYou } = require('../src/agentwatch/needs.ts');
  const ctx = await mapped();
  const posted = [];
  const entry = { root: { fsPath: ctx.root, toString: () => 'file://' + ctx.root }, graph: ctx.graph, notes: { files: {} }, explanations: {} };
  const map = { connection: async () => { throw new Error('Claude Code was not found on this computer.'); } };
  const screen = createStages({ ui: {}, trust: { isTrusted: () => true }, map, setting: (name, fallback) => (name === 'map.bins' ? true : fallback), gitOperationInProgress: async () => false });
  try {
    screen.attach(entry, { postMessage: message => { posted.push(message); return Promise.resolve(true); } });
    const data = screenOf();
    data.accepted = { sessions: {}, sentences: [] };
    screen.agents(entry, data);
    await new Promise(resolve => setTimeout(resolve, 20));
    const last = posted.filter(message => message.type === 'map/agentView').at(-1).agentView;
    // The unconfirmed leftovers are not needs; the setting is.
    assert.deepEqual(last.needs, ['set1']);
    assert.deepEqual(last.needs, needsYou(last.sentences, data.accepted.sentences).map(item => item.id));
    assert.deepEqual(screen.needs(entry, 'c1').map(item => item.id), ['set1']);
    assert.deepEqual(screen.needs(entry, 'other'), []);
    // Kept by the person: not a need anywhere.
    data.accepted.sentences = ['set1'];
    screen.agents(entry, data);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(posted.filter(message => message.type === 'map/agentView').at(-1).agentView.needs, []);
    assert.deepEqual(screen.needs(entry, 'c1'), []);
  } finally { screen.dispose(); ctx.cleanup(); }
});
