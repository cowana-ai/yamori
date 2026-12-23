'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createNativePlanReader, planFromMarkdown, claudeFolder } = require('../src/project/native-plans');
const { normalizePlan } = require('yamori/internal/project/plan');
const { adoptPlan } = require('yamori/internal/project/session-tools');
const journal = require('yamori/internal/project/conversation');

const graph = { files: {
  'app/model.py': { lines: 120, defs: [{ name: 'Config', kind: 'class', start: 5, end: 12 }, { name: 'Net', kind: 'class', start: 20, end: 90 }, { name: 'forward', kind: 'function', start: 60, end: 90 }, { name: 'forward', kind: 'function', start: 100, end: 110 }] },
  'train.py': { lines: 300, defs: [] },
  'README.md': { lines: 40, defs: [] }
} };

const CLAUDE_PLAN = `# Add caching to the model

## Context
Every call recomputes the features. A cache keeps them between calls.

## Changes

### 1. \`model.py\`
- **Config**: add \`cache_size: int = 0\`.
- **Net.forward**: look the input up before computing.
  - store the result after.
- \`_init\`: no change needed, defaults still hold.

### 2. Training
- Pass \`cache_size\` from \`train.py:40-44\` into the model.
- New \`app/cache_store.py\` with a small LRU.
- Mention it somewhere in the docs.

## Verification
- Run \`train.py\` once and compare.
`;

test('a plan written in Markdown becomes steps over mapped files, with lines from the map', () => {
  const raw = planFromMarkdown(CLAUDE_PLAN, graph, { agent: 'claude' });
  assert.equal(raw.goal, 'Add caching to the model');
  assert.match(raw.summary, /recomputes the features/);
  const steps = raw.steps;
  assert.deepEqual(steps.map(step => step.file), ['app/model.py', 'app/model.py', 'app/model.py', 'train.py', 'app/cache_store.py']);
  assert.deepEqual([steps[0].startLine, steps[0].endLine], [5, 12], 'Config resolves to its class');
  assert.deepEqual([steps[1].startLine, steps[1].endLine], [60, 90], 'Net.forward is the forward inside Net');
  assert.match(steps[1].change, /store the result after/, 'sub-items stay with their item');
  assert.equal(steps[2].status, 'skipped', 'items that leave code alone are kept but skipped');
  assert.deepEqual([steps[3].startLine, steps[3].endLine], [40, 44], 'file:lines is used as given');
  assert.equal(steps[4].newFile, true);
  assert.ok(!steps.some(step => /compare/.test(step.change)), 'verification sections are not changes');
  assert.deepEqual(raw.unplaced, ['Mention it somewhere in the docs.']);
  const { plan, dropped } = normalizePlan({ ...raw, origin: 'native', native: { agent: 'claude', hash: 'abc', at: 1 } }, graph);
  assert.deepEqual(dropped, []);
  assert.equal(plan.steps.length, 5);
  assert.equal(plan.origin, 'native'); assert.equal(plan.native.hash, 'abc');
});

test('plan mode logs: Claude Code ExitPlanMode and Codex <proposed_plan>, only for this project and only once', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-native-')), root = path.join(home, 'work', 'my project');
  const claude = claudeFolder(root, home); fs.mkdirSync(claude, { recursive: true });
  const now = new Date(), day = path.join(home, '.codex', 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
  fs.mkdirSync(day, { recursive: true });
  const at = new Date().toISOString();
  const claudeLog = path.join(claude, 's1.jsonl');
  fs.writeFileSync(claudeLog, JSON.stringify({ type: 'user', cwd: root, timestamp: at, message: { content: 'plan it' } }) + '\n');
  const codexLog = path.join(day, 'rollout-a.jsonl'), otherLog = path.join(day, 'rollout-b.jsonl');
  fs.writeFileSync(codexLog, JSON.stringify({ type: 'session_meta', payload: { cwd: root } }) + '\n');
  fs.writeFileSync(otherLog, JSON.stringify({ type: 'session_meta', payload: { cwd: path.join(home, 'elsewhere') } }) + '\n');
  const reader = createNativePlanReader({ root, home, since: Date.now() - 60000 });
  assert.deepEqual(reader.read(), []);
  fs.appendFileSync(claudeLog, JSON.stringify({ type: 'assistant', cwd: root, sessionId: 's1', timestamp: at, message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan: CLAUDE_PLAN } }] } }) + '\n');
  const codexReply = 'Here is the plan.\n\n<proposed_plan>\n# Faster training\n\n- Use `train.py:10` warmup.\n</proposed_plan>\n';
  fs.appendFileSync(codexLog, JSON.stringify({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: codexReply }] } }) + '\n');
  fs.appendFileSync(otherLog, JSON.stringify({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: codexReply }] } }) + '\n');
  const found = reader.read();
  assert.deepEqual(found.map(plan => plan.agent).sort(), ['claude', 'codex']);
  assert.equal(found.find(plan => plan.agent === 'codex').text, '# Faster training\n\n- Use `train.py:10` warmup.');
  assert.deepEqual(reader.read(), [], 'lines already read are not read again');
  // A half-written line waits until it is complete.
  const line = JSON.stringify({ type: 'event_msg', timestamp: at, payload: { type: 'agent_message', message: '<proposed_plan>\n# Second\n- `README.md`: add a section\n</proposed_plan>' } });
  fs.appendFileSync(codexLog, line.slice(0, 30));
  assert.deepEqual(reader.read(), []);
  fs.appendFileSync(codexLog, line.slice(30) + '\n');
  assert.deepEqual(reader.read().map(plan => plan.text.split('\n')[0]), ['# Second']);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('plan mode on disk: Grok\'s plan.md when it calls exit_plan_mode, Antigravity\'s implementation plan when it asks for review; only this project\'s', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-native-')), root = path.join(home, 'work', 'my project');
  fs.mkdirSync(root, { recursive: true });
  const seconds = Math.floor(Date.now() / 1000);
  // Grok: sessions/<the folder, URL-encoded>/<session>/updates.jsonl and plan.md beside it.
  const grok = path.join(home, '.grok', 'sessions', encodeURIComponent(root), 'g1');
  fs.mkdirSync(grok, { recursive: true });
  const update = (s, value) => JSON.stringify({ timestamp: seconds + s, timestamp_us: (seconds + s) * 1e6, method: 'session/update', params: { sessionId: 'g1', update: value } }) + '\n';
  fs.writeFileSync(path.join(grok, 'updates.jsonl'), update(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'plan it' } }));
  // Antigravity: its conversation list names each conversation's workspace.
  const ag = path.join(home, '.gemini', 'antigravity');
  for (const id of ['a1', 'a2']) fs.mkdirSync(path.join(ag, 'brain', id), { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(ag, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, parent_conversation_id TEXT)');
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?)').run('a1', JSON.stringify([require('node:url').pathToFileURL(root).href]), null);
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?)').run('a2', JSON.stringify([require('node:url').pathToFileURL(path.join(home, 'elsewhere')).href]), null);
  db.close();
  const reader = createNativePlanReader({ root, home, since: Date.now() - 60000 });
  assert.deepEqual(reader.read(), []);
  // Grok writes its plan, then presents it.
  fs.writeFileSync(path.join(grok, 'plan.md'), '# Retry the tool call\n\n- In `train.py:10`, try three times.\n');
  fs.appendFileSync(path.join(grok, 'updates.jsonl'), update(5, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', rawInput: { variant: 'ExitPlanMode' } }));
  // Antigravity writes a plan for review here, and one in another project.
  const linked = `# Add a cache\n\n- Change [\`app/model.py\`](${require('node:url').pathToFileURL(path.join(root, 'app', 'model.py')).href}#L5-L12) to keep features.\n`;
  for (const [id, text] of [['a1', linked], ['a2', '# Elsewhere\n']]) {
    fs.writeFileSync(path.join(ag, 'brain', id, 'implementation_plan.md'), text);
    fs.writeFileSync(path.join(ag, 'brain', id, 'implementation_plan.md.metadata.json'), JSON.stringify({ summary: 's', updatedAt: new Date().toISOString(), requestFeedback: true, userFacing: true }));
  }
  const found = reader.read();
  assert.deepEqual(found.map(plan => plan.agent).sort(), ['antigravity', 'grok']);
  const grokPlan = found.find(plan => plan.agent === 'grok');
  assert.equal(grokPlan.text.split('\n')[0], '# Retry the tool call');
  assert.equal(Math.round(grokPlan.at / 1000), seconds + 5, 'its seconds, read as such');
  assert.equal(path.basename(grokPlan.file), 'updates.jsonl');
  const agPlan = found.find(plan => plan.agent === 'antigravity');
  assert.match(agPlan.text, /\[`app\/model\.py`\]\(app\/model\.py:5-12\)/, 'a link into the project reads as its path and lines');
  assert.equal(path.basename(agPlan.file), 'transcript_full.jsonl');
  assert.equal(agPlan.hash, require('../src/project/native-plans').hashOf(linked), 'known by the text it wrote, as its transcript holds it');
  assert.deepEqual(planFromMarkdown(agPlan.text, graph, { agent: 'antigravity' }).steps.map(step => [step.file, step.startLine, step.endLine]), [['app/model.py', 5, 12]]);
  assert.deepEqual(reader.read(), [], 'read once');
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('an Antigravity link into the project is its path and lines, on Windows too; any other link stays', () => {
  const { antigravityText } = require('../src/project/native-plans');
  const windows = ['C:\\Users\\Mina\\my shop'];
  assert.equal(antigravityText('See [a](file:///C:/Users/Mina/my%20shop/app/model.py#L5-L12).', windows), 'See [a](app/model.py:5-12).');
  assert.equal(antigravityText('[a](file:///c:/users/mina/my%20shop/app.py#L3)', windows), '[a](app.py:3)', 'any case');
  assert.equal(antigravityText('[a](file:///C:/Users/Mina/my%20shop)', windows), '[a](.)');
  for (const other of ['[a](file:///C:/Users/Mina/my%20shop-2/app.py)', '[a](file:///D:/x.py)']) assert.equal(antigravityText(other, windows), other);
  assert.equal(antigravityText('[a](file:///work/shop/app.py#L2)', ['/work/shop/']), '[a](app.py:2)');
  assert.equal(antigravityText('[a](file:///work/shopping/app.py)', ['/work/shop']), '[a](file:///work/shopping/app.py)');
});

test('a Claude Code plan made after a cd into a subfolder is still this project\'s, but not one made in a checkout inside it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-native-')), root = path.join(home, 'work', 'my project');
  const sub = path.join(root, 'server', 'api'), nested = path.join(root, '.claude', 'worktrees', 'other'), sibling = path.join(home, 'work', 'my project-2');
  for (const folder of [sub, nested, sibling]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(nested, '.git'), 'gitdir: elsewhere\n');
  const claude = claudeFolder(root, home); fs.mkdirSync(claude, { recursive: true });
  const log = path.join(claude, 's1.jsonl'), at = new Date().toISOString();
  fs.writeFileSync(log, '');
  const reader = createNativePlanReader({ root, home, since: Date.now() - 60000 });
  assert.deepEqual(reader.read(), []);
  const plan = (cwd, title) => JSON.stringify({ type: 'assistant', cwd, sessionId: 's1', timestamp: at, message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan: '# ' + title + '\n\n- `train.py`: change it' } }] } }) + '\n';
  fs.appendFileSync(log, plan(sub, 'From a subfolder') + plan(nested, 'From a worktree inside') + plan(sibling, 'From a sibling folder') + plan(root, 'From the root'));
  assert.deepEqual(reader.read().map(found => found.text.split('\n')[0]), ['# From a subfolder', '# From the root']);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('adopting a plan keeps the old one in history and notes it in the conversation', () => {
  const plans = {};
  const first = normalizePlan(planFromMarkdown(CLAUDE_PLAN, graph), graph).plan;
  adoptPlan(plans, first, 'Claude Code plan mode', journal);
  assert.equal(plans.current, first);
  const empty = normalizePlan({ goal: 'Nothing mapped', steps: [] }, graph).plan;
  adoptPlan(plans, empty, 'Codex plan mode', journal);
  assert.equal(plans.current, first, 'a plan with no mapped steps does not replace the canvas');
  assert.equal(plans.conversation.mode, 'plan');
  assert.ok(plans.conversation.messages.some(message => message.text === 'Codex plan mode'));
});

test('with no model, a file is new only when the words beside it say so, and where the work goes is not a step', () => {
  const plan = `# Tidy the model

## Changes
- **Config** in \`app/model.py\`: a new default for cache_size.
- \`docs/guide.md\`: the guide becomes "Someone new to caching".
- Add \`app/cache_store.py\` (new) with a small LRU.

## Where it goes
A new branch \`feat/cache\`, built on \`notes.md\`.
`;
  const raw = planFromMarkdown(plan, graph, { agent: 'claude' });
  assert.deepEqual(raw.steps.map(step => [step.file, !!step.newFile]), [['app/model.py', false], ['app/cache_store.py', true]]);
  assert.ok(!raw.steps.some(step => step.file === 'notes.md'), '"a new branch" does not make notes.md a new file');
  assert.ok(raw.unplaced.some(text => /Someone new to caching/.test(text)), 'a file that is not on the map is listed, not made new');
});

test("a plan's steps from the model go on the canvas as they are, with what is not on the map; else the Markdown's", async () => {
  const { newNativePlans, placeNativePlans, adoptNativePlans } = require('../src/project/native-plans');
  const item = { agent: 'claude', hash: 'h-model', at: Date.now(), text: CLAUDE_PLAN };
  const other = { agent: 'codex', hash: 'h-rules', at: Date.now(), text: '# Faster training\n\n- Use `train.py:10` warmup.' };
  const plans = {};
  assert.deepEqual(newNativePlans(plans, [item, other]).map(plan => plan.hash), ['h-model', 'h-rules']);
  const calls = [];
  const read = async options => {
    calls.push(options);
    return options.hash === 'h-model'
      ? { steps: [{ file: 'train.py', title: 'Pass the cache size', change: 'Pass cache_size into the model.', why: '', startLine: 40, endLine: 44 }], unplaced: ['docs/caching.md: Mention the cache'] }
      : undefined;
  };
  const ask = async () => '{}';
  const placed = await placeNativePlans([item, other], graph, { root: '/work/demo', ask, read });
  assert.deepEqual(calls.map(call => [call.hash, call.ask === ask, call.root]), [['h-model', true, '/work/demo'], ['h-rules', true, '/work/demo']]);
  assert.deepEqual([...placed.keys()], ['h-model']);
  const shown = adoptNativePlans(plans, [item], graph, { placed });
  assert.deepEqual(shown.steps.map(step => [step.file, step.title, step.startLine, step.endLine]), [['train.py', 'Pass the cache size', 40, 44]]);
  assert.equal(shown.native.steps, 'model');
  assert.deepEqual(shown.unmapped, ['docs/caching.md: Mention the cache']);
  assert.equal(shown.goal, 'Add caching to the model', 'the goal is still the plan\'s own title');
  assert.match(plans.conversation.messages.at(-1).text, /\(1 step on the canvas\)[\s\S]*Not on the map: docs\/caching\.md: Mention the cache/);
  // The model had nothing for this one: its Markdown.
  const rules = adoptNativePlans(plans, [other], graph, { placed });
  assert.equal(rules.native.steps, 'rules');
  assert.deepEqual(rules.steps.map(step => step.file), ['train.py']);
  assert.deepEqual(newNativePlans(plans, [item, other]), [], 'both are on the canvas or in its history now');
});
