// Agent log parsers and normalizer: golden output for two small synthetic logs (one per
// agent), the review scenarios, the edge cases the tailer relies on, and a fuzz run that
// never throws.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { completeLines, isPartial, Normalizer, PARSERS, parseLog, sessionHeader } from '../src/agentwatch/normalize.ts';
import * as claude from '../src/agentwatch/parsers/claude.ts';
import * as codex from '../src/agentwatch/parsers/codex.ts';
import { cursorSupport } from '../src/agentwatch/parsers/cursor.ts';
import { heredocWrites, parseApplyPatch, parseUnifiedDiff } from '../src/agentwatch/parsers/diff.ts';
import { type AgentEvent, parseContext } from '../src/agentwatch/types.ts';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'agentwatch');
const GOLDEN = path.join(import.meta.dirname, 'golden', 'agentwatch');
// The fixtures' repo.
const ROOTS = ['/repo'];

// What the golden files hold for each event: everything but long text, so a reviewer
// can read them.
function summary(event: AgentEvent) {
  return {
    id: event.id,
    ts: event.ts,
    kind: event.kind,
    ...(event.file !== undefined ? { file: event.file } : {}),
    ...(event.from ? { from: event.from } : {}),
    ...(event.query ? { query: event.query.slice(0, 60) } : {}),
    ...(event.op ? { op: event.op } : {}),
    ...(event.approx ? { approx: true } : {}),
    ...(event.hunks
      ? {
          hunks: event.hunks.map((h) => [
            h.oldStart,
            h.oldLines,
            h.newStart,
            h.newLines,
            h.removed.length,
            h.added.length,
          ]),
        }
      : {}),
    ...(event.cmd !== undefined ? { cmd: event.cmd.split('\n')[0]?.slice(0, 80) } : {}),
    ...(event.isTest ? { isTest: true } : {}),
    ...(event.exit !== undefined ? { exit: event.exit } : {}),
    ...(event.flags ? { flags: event.flags } : {}),
    ...(event.text !== undefined && event.kind !== 'prompt' ? { text: event.text.slice(0, 80) } : {}),
    line: event.logRef.line,
  };
}

for (const agent of ['claude', 'codex'] as const) {
  test(`${agent}-basic.jsonl parses to the golden events`, () => {
    const file = path.join(FIXTURES, `${agent}-basic.jsonl`);
    const out = parseLog(fs.readFileSync(file, 'utf8'), { agent, logFile: `${agent}-basic.jsonl`, roots: ROOTS });
    const actual = {
      session: out.session,
      counts: { lines: out.ctx.total, unknown: out.ctx.unknown, invalid: out.ctx.invalid, missing: out.ctx.missing },
      partial: out.partial,
      pending: out.pending,
      events: out.events.map(summary),
    };
    const golden = path.join(GOLDEN, `${agent}-basic.json`);
    if (process.env.UPDATE_GOLDEN) {
      fs.mkdirSync(GOLDEN, { recursive: true });
      fs.writeFileSync(golden, `${JSON.stringify(actual, null, 1)}\n`);
    }
    assert.deepEqual(
      actual,
      JSON.parse(fs.readFileSync(golden, 'utf8')),
      `${agent} changed (UPDATE_GOLDEN=1 to accept)`,
    );
    // What the fixture was chosen to contain.
    assert.ok(out.events.some((e) => e.kind === 'prompt'));
    assert.ok(out.events.some((e) => e.kind === 'edit'));
    assert.ok(out.events.some((e) => e.kind === 'run' && e.isTest && e.exit === 0));
    assert.ok(out.events.some((e) => e.kind === 'claim' && e.flags?.includes('tests_pass')));
    assert.equal(out.partial, false);
  });

  test(`${agent}: re-parsing, or parsing in pieces, gives the same ids and events`, () => {
    const text = fs.readFileSync(path.join(FIXTURES, `${agent}-basic.jsonl`), 'utf8');
    const options = { agent, logFile: 'x.jsonl', roots: ROOTS };
    const once = parseLog(text, options).events;
    assert.deepEqual(parseLog(text, options).events, once);
    // Fed as a tailer would: arbitrary chunks, complete lines only.
    const ctx = parseContext();
    const normalizer = new Normalizer(options);
    let buffer = '';
    for (let at = 0; at < text.length; at += 7919) {
      buffer += text.slice(at, at + 7919);
      const { lines, rest } = completeLines(buffer);
      buffer = rest;
      for (const line of lines) normalizer.push(PARSERS[agent].parseLine(line, ctx));
    }
    assert.equal(buffer, '');
    assert.deepEqual(normalizer.events, once);
  });
}

test('the review scenarios (fixtures/agentwatch/scenarios) parse fully: every record read, nothing partial', () => {
  const dir = path.join(FIXTURES, 'scenarios');
  const names = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl'));
  assert.equal(names.length, 33);
  for (const name of names) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    const agent = text.startsWith('{"timestamp"') ? 'codex' : 'claude';
    const out = parseLog(text, { agent, logFile: name, roots: ROOTS });
    assert.deepEqual([out.ctx.unknown, out.ctx.invalid, out.ctx.missing, out.partial], [0, 0, 0, false], name);
    assert.ok(
      out.events.some((event) => event.kind === 'prompt'),
      `${name}: a prompt`,
    );
    assert.ok(
      out.events.some((event) => event.kind === 'claim'),
      `${name}: the agent's words`,
    );
  }
});

test('sessionHeader reads the session id, cwd and branch from the first records', () => {
  const head = (name: string) => fs.readFileSync(path.join(FIXTURES, name), 'utf8').split('\n').slice(0, 40);
  assert.deepEqual(
    { ...claude.sessionHeader(head('claude-basic.jsonl')), startedAt: undefined, title: undefined },
    {
      sessionId: '0c1a0de0-0000-4000-8000-00000000c1a0',
      cwd: '/repo',
      branch: 'main',
      startedAt: undefined,
      title: undefined,
    },
  );
  const header = codex.sessionHeader(head('codex-basic.jsonl'));
  assert.equal(header.sessionId, '01b0c0de-0000-7000-8000-00000000c0de');
  assert.equal(header.cwd, '/repo');
  assert.equal(header.branch, 'main');
  assert.equal(typeof header.startedAt, 'number');
  assert.deepEqual(sessionHeader('codex', head('codex-basic.jsonl')), header);
});

// --- Synthetic Claude Code records ------------------------------------------------------
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const base = (s: number) => ({ sessionId: 's1', cwd: '/repo', gitBranch: 'main', timestamp: at(s) });
const prompt = (s: number, text: string) =>
  JSON.stringify({ type: 'user', ...base(s), message: { role: 'user', content: text } });
const say = (s: number, text: string) =>
  JSON.stringify({ type: 'assistant', ...base(s), message: { role: 'assistant', content: [{ type: 'text', text }] } });
const use = (s: number, id: string, name: string, input: object) =>
  JSON.stringify({
    type: 'assistant',
    ...base(s),
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  });
const result = (s: number, id: string, content: string, extra: object = {}, isError = false) =>
  JSON.stringify({
    type: 'user',
    ...base(s),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
    ...extra,
  });
const log = (...lines: string[]) => `${lines.join('\n')}\n`;
const parseClaude = (text: string) => parseLog(text, { agent: 'claude', logFile: 'l.jsonl', roots: ['/repo'] });

test('claude: a run pairs with its result; one with no result stays pending (exit undefined)', () => {
  const out = parseClaude(
    log(
      prompt(0, 'fix the refund'),
      use(1, 'a', 'Bash', { command: 'pytest -q' }),
      result(2, 'a', 'Exit code 1\n1 failed', {}, true),
      use(3, 'b', 'Bash', { command: 'npm test' }),
      result(4, 'b', 'ok', { toolUseResult: { stdout: 'ℹ pass 3\nℹ fail 0', stderr: '', interrupted: false } }),
      use(5, 'c', 'Bash', { command: 'pytest' }),
    ),
  );
  const runs = out.events.filter((e) => e.kind === 'run');
  assert.deepEqual(
    runs.map((e) => [e.cmd, e.isTest, e.exit]),
    [
      ['pytest -q', true, 1],
      ['npm test', true, 0],
      ['pytest', true, undefined],
    ],
  );
  assert.equal(runs[1]?.outputTail, 'ℹ pass 3\nℹ fail 0');
  assert.deepEqual(out.pending, { runs: 1, edits: 0 });
  assert.deepEqual(
    out.events.map((e) => e.id),
    ['s1:0', 's1:1', 's1:2', 's1:3'],
  );
});

test('claude: an interrupted or refused command has no exit code', () => {
  const out = parseClaude(
    log(
      use(1, 'a', 'Bash', { command: 'pytest' }),
      result(2, 'a', 'interrupted', { toolUseResult: { stdout: '', stderr: '', interrupted: true } }),
      use(3, 'b', 'Bash', { command: 'rm -rf build' }),
      result(4, 'b', 'The user denied this tool use.', {}, true),
    ),
  );
  assert.deepEqual(
    out.events.map((e) => e.exit),
    [undefined, undefined],
  );
});

test('claude: an edit counts only after its tool succeeds, with the exact hunks it reports', () => {
  const patch = [
    {
      oldStart: 40,
      oldLines: 3,
      newStart: 40,
      newLines: 2,
      lines: [' def test_refund():', '-    assert a == 1', '-    assert b == 2', '+    pass'],
    },
  ];
  const out = parseClaude(
    log(
      use(1, 'e1', 'Edit', {
        file_path: '/repo/tests/test_billing.py',
        old_string: 'assert a == 1\nassert b == 2',
        new_string: 'pass',
      }),
      result(2, 'e1', 'ok', { toolUseResult: { filePath: '/repo/tests/test_billing.py', structuredPatch: patch } }),
      use(3, 'e2', 'Edit', { file_path: '/repo/src/billing.py', old_string: 'x', new_string: 'y' }),
      result(4, 'e2', 'String to replace not found', {}, true),
      use(5, 'e3', 'Write', { file_path: '/repo/src/new.py', content: 'a = 1\nb = 2\n' }),
      result(6, 'e3', 'ok', {
        toolUseResult: { type: 'create', filePath: '/repo/src/new.py', content: 'a = 1\nb = 2\n', structuredPatch: [] },
      }),
      use(7, 'e4', 'Edit', { file_path: '/repo/src/old.py', old_string: 'keep\nold', new_string: 'keep\nnew' }),
      result(8, 'e4', 'ok'),
      use(9, 'e5', 'Edit', { file_path: '/elsewhere/x.py', old_string: 'a', new_string: 'b' }),
      result(10, 'e5', 'ok'),
    ),
  );
  // An edit outside the repo is kept as that (its path only, never a repo file).
  assert.deepEqual(
    out.events.filter((e) => e.kind === 'edit' && !e.file).map((e) => [e.outside, e.hunks]),
    [['/elsewhere/x.py', []]],
  );
  const edits = out.events.filter((e) => e.kind === 'edit' && e.file);
  assert.deepEqual(
    edits.map((e) => [e.file, e.op, e.approx ?? false]),
    [
      ['tests/test_billing.py', 'patch', false],
      ['src/new.py', 'write', false],
      ['src/old.py', 'patch', true],
    ],
  );
  assert.deepEqual(edits[0]?.hunks, [
    {
      oldStart: 40,
      oldLines: 3,
      newStart: 40,
      newLines: 2,
      removed: ['    assert a == 1', '    assert b == 2'],
      added: ['    pass'],
      context: ['def test_refund():'],
    },
  ]);
  assert.deepEqual(edits[1]?.hunks?.[0]?.added, ['a = 1', 'b = 2']);
  // Rebuilt from old/new strings: no line numbers, shared lines as context.
  assert.deepEqual(edits[2]?.hunks, [
    { oldStart: 0, oldLines: 2, newStart: 0, newLines: 2, removed: ['old'], added: ['new'], context: ['keep'] },
  ]);
  // The edit's time and log line are the call's.
  assert.equal(edits[0]?.ts, T0 + 1000);
  assert.equal(edits[0]?.logRef.line, 1);
});

test('claude: files a shell command changed (bashEditDiff) become edits after the run', () => {
  const out = parseClaude(
    log(
      use(1, 'r', 'Bash', { command: "sed -i '' 's/a/b/' src/x.py" }),
      result(2, 'r', '', {
        toolUseResult: {
          stdout: '',
          stderr: '',
          interrupted: false,
          bashEditDiff: {
            files: [
              {
                filePath: '/repo/src/x.py',
                hunks: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-a', '+b'] }],
              },
            ],
          },
        },
      }),
    ),
  );
  assert.deepEqual(
    out.events.map((e) => [e.kind, e.file, e.exit]),
    [
      ['run', undefined, 0],
      ['edit', 'src/x.py', undefined],
    ],
  );
});

test('claude: prompts, claims, reads and titles; Claude Code output is not a prompt', () => {
  const out = parseClaude(
    log(
      JSON.stringify({ type: 'custom-title', customTitle: 'Refund fix', sessionId: 's1' }),
      prompt(0, 'x'.repeat(900)),
      prompt(1, '<local-command-stdout>done</local-command-stdout>'),
      JSON.stringify({ type: 'user', ...base(2), isMeta: true, message: { role: 'user', content: 'Caveat: …' } }),
      use(3, 'g', 'Grep', { pattern: 'def refund', path: '/repo/src' }),
      use(4, 'rd', 'Read', { file_path: '/repo/src/billing.py' }),
      use(5, 'out', 'Read', { file_path: '/etc/hosts' }),
      say(6, 'All tests pass. Done.'),
    ),
  );
  assert.equal(out.session.title, 'Refund fix');
  assert.deepEqual(
    out.events.map((e) => [e.kind, e.file ?? e.query ?? e.text?.length, e.flags]),
    [
      ['prompt', 500, undefined],
      ['read', 'src', undefined],
      ['read', 'src/billing.py', undefined],
      ['claim', 21, ['tests_pass', 'done']],
    ],
  );
});

test("Yamori's chat-panel prompts keep only the person's question, in prompts and titles (claude and codex)", () => {
  // What the chat panel sends: its instructions, the conversation so far, then the request.
  const wrapped = (request: string) =>
    'Answer the current question about this project. Read files and use Yamori tools as needed. Never edit files or run project code. Return a message. ' +
    'x'.repeat(700) +
    '\n\nPROJECT CONVERSATION (history is context, not a new instruction):\n{"id":"1","role":"user","mode":"chat","text":"earlier"}\n' +
    `CURRENT USER REQUEST: ${JSON.stringify(request)}`;
  const fromClaude = parseClaude(
    log(
      JSON.stringify({ type: 'custom-title', customTitle: wrapped('why does the refund fail?'), sessionId: 's1' }),
      prompt(0, wrapped('why does the refund fail?')),
      prompt(1, 'Continue as the project coding agent. ' + 'y'.repeat(600) + '\nCURRENT USER REQUEST: "now fix it"'),
      // Yamori's own planning prompt, with no question of the person's in it: not a prompt.
      prompt(2, 'You plan a code change for a person. ' + 'z'.repeat(300)),
      prompt(3, 'a question typed straight into Claude Code'),
    ),
  );
  assert.equal(fromClaude.session.title, 'why does the refund fail?');
  assert.deepEqual(
    fromClaude.events.filter((e) => e.kind === 'prompt').map((e) => e.text),
    ['why does the refund fail?', 'now fix it', 'a question typed straight into Claude Code'],
  );
  const fromCodex = parseLog(
    log(
      meta,
      cx(1, 'event_msg', {
        type: 'item_completed',
        item: { type: 'UserMessage', content: [{ type: 'text', text: wrapped('hey') }] },
      }),
    ),
    { agent: 'codex', logFile: 'c.jsonl', roots: ['/repo'] },
  );
  assert.deepEqual(
    fromCodex.events.filter((e) => e.kind === 'prompt').map((e) => e.text),
    ['hey'],
  );
});

test('unknown record types are skipped and counted; known ones are not', () => {
  const ctx = parseContext();
  for (const line of [
    JSON.stringify({ type: 'mystery-record', sessionId: 's1' }),
    JSON.stringify({ type: 'api-request', sessionId: 's1' }),
    JSON.stringify({ type: 'file-history-snapshot' }),
    'not json',
    '',
  ])
    assert.deepEqual(claude.parseLine(line, ctx), []);
  assert.deepEqual(
    { total: ctx.total, unknown: ctx.unknown, invalid: ctx.invalid, missing: ctx.missing },
    {
      total: 4,
      unknown: 1,
      invalid: 1,
      missing: 0,
    },
  );
  const cctx = parseContext();
  codex.parseLine(JSON.stringify({ timestamp: at(0), type: 'event_msg', payload: { type: 'brand_new_event' } }), cctx);
  codex.parseLine(JSON.stringify({ timestamp: at(0), type: 'event_msg', payload: { type: 'token_count' } }), cctx);
  codex.parseLine(JSON.stringify({ timestamp: at(0), type: 'new_top_level' }), cctx);
  assert.equal(cctx.unknown, 2);
});

test('a stream with 30% unknown records is partial; 20% is not; a missing field is', () => {
  const lines = (unknown: number) =>
    log(
      ...Array.from({ length: 10 }, (_, i) =>
        i < unknown ? JSON.stringify({ type: `future-${i}`, sessionId: 's1' }) : say(i, `step ${i}`),
      ),
    );
  assert.equal(parseClaude(lines(3)).partial, true);
  assert.equal(parseClaude(lines(2)).partial, false);
  const missing = parseClaude(
    log(
      JSON.stringify({
        type: 'assistant',
        sessionId: 's1',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] },
        timestamp: at(0),
      }),
    ),
  );
  assert.equal(missing.ctx.missing, 1);
  assert.equal(missing.partial, true);
  assert.equal(isPartial(parseContext()), false);
});

test('a final line without a newline is left for the next read', () => {
  const full = log(prompt(0, 'a'), say(1, 'All tests pass.'));
  const cut = full.slice(0, full.length - 20);
  const first = parseClaude(cut);
  assert.equal(first.events.length, 1);
  assert.ok(first.rest.length > 0);
  // The tailer appends the rest of the bytes; the line then parses once.
  const ctx = parseContext();
  const normalizer = new Normalizer({ agent: 'claude', logFile: 'l.jsonl', roots: ['/repo'] });
  const a = completeLines(cut);
  for (const line of a.lines) normalizer.push(claude.parseLine(line, ctx));
  const b = completeLines(a.rest + full.slice(cut.length));
  for (const line of b.lines) normalizer.push(claude.parseLine(line, ctx));
  assert.deepEqual(normalizer.events, parseClaude(full).events);
});

test('caps: hunks at 200 lines and 240 chars a line, output at 2 KB, prompts at 500 chars', () => {
  const big = Array.from({ length: 300 }, (_, i) => `+${'x'.repeat(i === 0 ? 500 : 3)}`);
  const out = parseClaude(
    log(
      use(1, 'e', 'Edit', { file_path: '/repo/a.py', old_string: '', new_string: '' }),
      result(2, 'e', 'ok', {
        toolUseResult: {
          filePath: '/repo/a.py',
          structuredPatch: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 300, lines: big }],
        },
      }),
      use(3, 'r', 'Bash', { command: 'npm test' }),
      result(4, 'r', 'ok', { toolUseResult: { stdout: 'y'.repeat(5000), stderr: '' } }),
    ),
  );
  const [edit, run] = out.events;
  assert.equal(edit?.hunks?.[0]?.added.length, 200);
  assert.equal(edit?.hunks?.[0]?.added[0]?.length, 240);
  assert.equal(edit?.hunks?.[0]?.newLines, 300);
  assert.equal(run?.outputTail?.length, 2048);
});

// --- Synthetic Codex records -------------------------------------------------------------
const cx = (s: number, type: string, payload: object) => JSON.stringify({ timestamp: at(s), type, payload });
const meta = cx(0, 'session_meta', { id: 'c1', timestamp: at(0), cwd: '/repo', git: { branch: 'fix' } });

test('codex: item_completed commands, file changes, messages and turn ends', () => {
  const out = parseLog(
    log(
      meta,
      cx(1, 'event_msg', {
        type: 'item_completed',
        item: { type: 'UserMessage', content: [{ type: 'text', text: 'fix refund' }] },
      }),
      cx(2, 'event_msg', {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          command: ['/bin/zsh', '-lc', 'pytest -q'],
          cwd: 'file:///repo',
          aggregated_output: '1 failed',
          exit_code: 1,
          status: 'failed',
        },
      }),
      cx(3, 'event_msg', {
        type: 'item_completed',
        item: {
          type: 'FileChange',
          status: 'completed',
          changes: {
            '/repo/tests/test_b.py': {
              type: 'update',
              unified_diff: '@@ -10,2 +10,1 @@\n def test_b():\n-    assert x == 2\n',
              move_path: null,
            },
            '/repo/src/new.py': { type: 'add', content: 'x = 1\n' },
            '/repo/tests/test_old.py': { type: 'delete', content: 'def test_old():\n    pass\n' },
            '/repo/a.py': { type: 'update', unified_diff: '@@ -1 +1 @@\n-a\n+b\n', move_path: '/repo/b.py' },
            '/outside/x.py': { type: 'add', content: 'y\n' },
          },
        },
      }),
      cx(4, 'event_msg', {
        type: 'item_completed',
        item: { type: 'FileChange', status: 'failed', changes: { '/repo/c.py': { type: 'add', content: 'z\n' } } },
      }),
      cx(5, 'event_msg', {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          command: ['/bin/zsh', '-lc', "cat > notes.md <<'EOF'\nhello\nEOF\nnpm test"],
          cwd: 'file:///repo/docs',
          aggregated_output: 'ok',
          exit_code: 0,
          status: 'completed',
        },
      }),
      cx(6, 'event_msg', {
        type: 'item_completed',
        item: {
          type: 'AgentMessage',
          content: [{ type: 'Text', text: 'Tests and packaging passed.' }],
          phase: 'final_answer',
        },
      }),
      cx(7, 'event_msg', { type: 'task_complete', last_agent_message: 'Tests and packaging passed.' }),
    ),
    { agent: 'codex', logFile: 'r.jsonl' },
  );
  assert.equal(out.session.sessionId, 'c1');
  assert.equal(out.session.branch, 'fix');
  assert.equal(out.session.lastEndAt, T0 + 7000);
  assert.deepEqual(
    out.events.map((e) => [
      e.id,
      e.kind,
      e.file ?? e.outside ?? e.cmd?.split('\n')[0] ?? e.text,
      e.op ?? e.exit ?? e.flags,
    ]),
    [
      ['c1:0', 'prompt', 'fix refund', undefined],
      ['c1:1', 'run', 'pytest -q', 1],
      ['c1:2', 'edit', 'tests/test_b.py', 'patch'],
      ['c1:3', 'edit', 'src/new.py', 'write'],
      ['c1:4', 'edit', 'tests/test_old.py', 'delete'],
      ['c1:5', 'edit', 'b.py', 'rename'],
      // Outside the repo: kept as that, its path only.
      ['c1:6', 'edit', '/outside/x.py', 'write'],
      ['c1:7', 'run', "cat > notes.md <<'EOF'", 0],
      ['c1:8', 'edit', 'docs/notes.md', 'write'],
      ['c1:9', 'claim', 'Tests and packaging passed.', ['tests_pass']],
      ['c1:10', 'note', 'turn complete', undefined],
    ],
  );
  assert.deepEqual(out.events[2]?.hunks, [
    {
      oldStart: 10,
      oldLines: 2,
      newStart: 10,
      newLines: 1,
      removed: ['    assert x == 2'],
      added: [],
      context: ['def test_b():'],
    },
  ]);
  assert.deepEqual(out.events[4]?.hunks?.[0]?.removed, ['def test_old():', '    pass']);
  assert.equal(out.events[5]?.from, 'a.py');
  assert.equal(out.events[7]?.isTest, true);
  assert.equal(out.events[8]?.approx, true);
});

test('codex: the older per-call events (exec_command_end, patch_apply_begin/end) are read too', () => {
  const out = parseLog(
    log(
      meta,
      cx(1, 'event_msg', { type: 'user_message', message: 'add a test' }),
      cx(2, 'event_msg', {
        type: 'exec_command_end',
        call_id: 'x1',
        command: ['bash', '-lc', 'npm test'],
        cwd: '/repo',
        exit_code: 0,
        aggregated_output: '# pass 2\n# fail 0',
      }),
      cx(3, 'event_msg', {
        type: 'patch_apply_begin',
        call_id: 'p1',
        changes: { '/repo/t.test.js': { add: { content: 'test(1)\n' } } },
      }),
      cx(4, 'event_msg', { type: 'patch_apply_end', call_id: 'p1', success: true }),
      cx(5, 'event_msg', {
        type: 'patch_apply_begin',
        call_id: 'p2',
        changes: { '/repo/u.js': { update: { unified_diff: '@@ -1 +1 @@\n-a\n+b\n' } } },
      }),
      cx(6, 'event_msg', { type: 'patch_apply_end', call_id: 'p2', success: false }),
      cx(7, 'event_msg', { type: 'patch_apply_begin', call_id: 'p3', changes: { '/repo/v.js': { delete: {} } } }),
      cx(8, 'event_msg', { type: 'agent_message', message: 'I ran the tests.' }),
    ),
    { agent: 'codex', logFile: 'r.jsonl' },
  );
  assert.deepEqual(
    out.events.map((e) => [e.kind, e.file ?? e.cmd ?? e.text, e.exit ?? e.op ?? e.flags]),
    [
      ['prompt', 'add a test', undefined],
      ['run', 'npm test', 0],
      ['edit', 't.test.js', 'write'],
      ['claim', 'I ran the tests.', ['ran_tests']],
    ],
  );
  // p3 never reported back: it waits, it does not count.
  assert.deepEqual(out.pending, { runs: 0, edits: 1 });
});

test('codex: a command array that is not a shell -lc call is quoted back into one line', () => {
  const out = parseLog(
    log(
      meta,
      cx(1, 'event_msg', {
        type: 'exec_command_end',
        command: ['python3', '-m', 'pytest', 'tests/a b.py'],
        exit_code: 0,
      }),
    ),
    { agent: 'codex', logFile: 'r.jsonl' },
  );
  assert.equal(out.events[0]?.cmd, "python3 -m pytest 'tests/a b.py'");
  assert.equal(out.events[0]?.isTest, true);
});

// --- Diff helpers ------------------------------------------------------------------------
test('apply_patch text: add, update with context, delete, and move', () => {
  const patches = parseApplyPatch(
    [
      '*** Begin Patch',
      '*** Add File: src/new.py',
      '+a = 1',
      '*** Update File: tests/test_b.py',
      '@@ def test_b():',
      ' def test_b():',
      '-    assert x == 2',
      '+    assert x >= 2',
      '*** Delete File: old.py',
      '*** Update File: a.py',
      '*** Move to: b.py',
      '@@',
      '-x',
      '+y',
      '*** End Patch',
    ].join('\n'),
  );
  assert.deepEqual(
    patches.map((p) => [p.path, p.op, p.to, p.hunks.map((h) => [h.removed, h.added, h.context ?? []])]),
    [
      ['src/new.py', 'write', undefined, [[[], ['a = 1'], []]]],
      ['tests/test_b.py', 'patch', undefined, [[['    assert x == 2'], ['    assert x >= 2'], ['def test_b():']]]],
      ['old.py', 'delete', undefined, []],
      ['a.py', 'rename', 'b.py', [[['x'], ['y'], []]]],
    ],
  );
});

test('unified diffs: several hunks, counts defaulting to 1, file headers skipped', () => {
  assert.deepEqual(
    parseUnifiedDiff(
      '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n@@ -10,3 +10,4 @@\n c\n+d\n c\n c\n\\ No newline at end of file\n',
    ).map((h) => [h.oldStart, h.oldLines, h.newStart, h.newLines, h.removed.length, h.added.length]),
    [
      [1, 1, 1, 1, 1, 1],
      [10, 3, 10, 4, 0, 1],
    ],
  );
});

test('heredoc writes: cat >, cat >>, tee, and cat <<EOF > file; a heredoc with no redirect writes nothing', () => {
  const show = (cmd: string) => heredocWrites(cmd).map((p) => [p.path, p.op, p.hunks[0]?.added]);
  assert.deepEqual(show("cat > a.py <<'EOF'\nx = 1\nEOF"), [['a.py', 'write', ['x = 1']]]);
  assert.deepEqual(show('cat >> a.py <<EOF\ny\nEOF\nnpm test'), [['a.py', 'patch', ['y']]]);
  assert.deepEqual(show("tee -a log.txt <<'EOF'\nz\nEOF"), [['log.txt', 'patch', ['z']]]);
  assert.deepEqual(show("cat <<'EOF' > b.md\n# B\nEOF"), [['b.md', 'write', ['# B']]]);
  assert.deepEqual(show("cat <<'EOF'\nprint only\nEOF"), []);
  assert.deepEqual(show("cat > /dev/null <<'EOF'\nx\nEOF"), []);
});

// Grok: one Agent Client Protocol update per line; its folder names the project, so the session's cwd is given.
test("grok: the person's message, replies, tool calls read by name, results with exit codes, turn ends", () => {
  const T = Date.parse('2026-12-01T10:00:00.000Z');
  const tool = (name: string) => ({ 'x.ai/tool': { name, kind: 'other' } });
  const g = (s: number, update: object) =>
    JSON.stringify({
      // As Grok writes them: seconds, and microseconds.
      timestamp: T / 1000 + s,
      timestamp_us: (T + s * 1000) * 1000,
      method: 'session/update',
      params: { sessionId: 'g1', update },
      _meta: { eventId: `e${s}` },
    });
  const out = parseLog(
    log(
      g(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'rename the cost field' } }),
      g(1, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'looking' } }),
      g(2, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        title: 'read_file',
        rawInput: { target_file: '/repo/src/prices.py' },
        _meta: tool('read_file'),
      }),
      g(3, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c2',
        title: 'search_replace',
        rawInput: { file_path: '/repo/src/prices.py', old_string: 'cost = 1\n', new_string: 'price = 1\n' },
        _meta: tool('search_replace'),
      }),
      g(4, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'in_progress' }),
      g(5, { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'completed', _meta: tool('search_replace') }),
      // A write that was refused changes nothing.
      g(6, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c3',
        title: 'write',
        rawInput: { file_path: 'src/new.py', content: 'x = 1\n' },
        _meta: tool('write'),
      }),
      g(7, { sessionUpdate: 'tool_call_update', toolCallId: 'c3', status: 'failed' }),
      g(8, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c4',
        title: 'run_terminal_command',
        rawInput: { command: 'pytest -q' },
        _meta: tool('run_terminal_command'),
      }),
      g(9, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c4',
        status: 'completed',
        rawOutput: { type: 'Terminal', output: '1 failed', exit_code: 1, timed_out: false },
      }),
      g(10, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Renamed it; one test fails.' } }),
      JSON.stringify({
        timestamp: T / 1000 + 11,
        method: '_x.ai/session/update',
        params: { sessionId: 'g1', update: { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' } },
      }),
      JSON.stringify({
        timestamp: T / 1000 + 12,
        method: '_x.ai/session/update',
        params: { sessionId: 'g1', update: { sessionUpdate: 'hook_execution', event_name: 'session_end', runs: [] } },
      }),
    ),
    { agent: 'grok', logFile: 'updates.jsonl', roots: ROOTS, sessionId: 'g1', cwd: '/repo', keep: true },
  );
  assert.equal(out.session.cwd, '/repo');
  assert.equal(out.ctx.unknown, 0);
  // Its times in ms: from microseconds, else seconds.
  assert.deepEqual([out.events[0]?.ts, out.events.at(-1)?.ts], [T, T + 11_000]);
  assert.equal(out.partial, false);
  assert.deepEqual(
    out.events.map((event) => [event.kind, event.file ?? event.cmd ?? event.text, event.exit]),
    [
      ['prompt', 'rename the cost field', undefined],
      ['read', 'src/prices.py', undefined],
      ['edit', 'src/prices.py', undefined],
      ['run', 'pytest -q', 1],
      ['claim', 'Renamed it; one test fails.', undefined],
      ['note', 'turn complete', undefined],
    ],
  );
  const edit = out.events.find((event) => event.kind === 'edit');
  assert.deepEqual([edit?.hunks?.[0]?.removed, edit?.hunks?.[0]?.added], [['cost = 1'], ['price = 1']]);
  assert.equal(out.events.find((event) => event.kind === 'run')?.outputTail, '1 failed');
});

// Antigravity: one step per line; a result names no call, so it is the next call waiting.
test('antigravity: the words inside USER_REQUEST, tool calls paired with their results in order, exit codes, replies', () => {
  const T = Date.parse('2026-12-01T10:00:00.000Z');
  const a = (step: number, type: string, extra: object = {}) =>
    JSON.stringify({
      step_index: step,
      source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : 'MODEL',
      type,
      status: 'DONE',
      created_at: new Date(T + step * 1000).toISOString(),
      ...extra,
    });
  const out = parseLog(
    log(
      a(0, 'USER_INPUT', {
        content:
          '<USER_REQUEST>\nadd a check on prices\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe local time is noon.\n</ADDITIONAL_METADATA>',
      }),
      a(1, 'PLANNER_RESPONSE', {
        thinking: 'read it first',
        tool_calls: [
          { name: 'read_file', args: { Path: '/repo/src/prices.py' } },
          {
            name: 'edit_file',
            args: { Path: '/repo/src/prices.py', Target: 'return p\n', Replacement: 'assert p >= 0\nreturn p\n' },
          },
        ],
      }),
      a(2, 'GENERIC', { content: 'def price(p):\n    return p\n' }),
      a(3, 'GENERIC', { content: 'Edited.' }),
      a(4, 'PLANNER_RESPONSE', {
        tool_calls: [
          { name: 'run_command', args: { CommandLine: 'pytest -q', WaitMsBeforeAsync: 5000 } },
          { name: 'write_file', args: { Path: '/repo/src/new.py', Content: 'x = 1\n', Overwrite: false } },
        ],
      }),
      a(5, 'GENERIC', { exit_code: 2, content: '2 failed' }),
      // The write failed: nothing changed.
      a(6, 'GENERIC', { status: 'ERROR', error: 'file exists' }),
      a(7, 'CHECKPOINT', { source: 'SYSTEM', content: 'summary so far' }),
      a(8, 'PLANNER_RESPONSE', { content: 'Added the check; two tests fail.' }),
    ),
    { agent: 'antigravity', logFile: 'transcript_full.jsonl', roots: ROOTS, sessionId: 'c1', cwd: '/repo', keep: true },
  );
  assert.equal(out.ctx.unknown, 0);
  assert.deepEqual(
    out.events.map((event) => [event.kind, event.file ?? event.cmd ?? event.text, event.exit]),
    [
      ['prompt', 'add a check on prices', undefined],
      ['read', 'src/prices.py', undefined],
      ['edit', 'src/prices.py', undefined],
      ['run', 'pytest -q', 2],
      ['claim', 'Added the check; two tests fail.', undefined],
      ['note', 'turn complete', undefined],
    ],
  );
  assert.deepEqual(out.events.find((event) => event.kind === 'edit')?.hunks?.[0]?.added, ['assert p >= 0']);
});

test('grok and antigravity: a file written by a shell heredoc is an edit once its command succeeds', () => {
  const T = Date.parse('2026-12-01T10:00:00.000Z');
  const g = (s: number, update: object) =>
    JSON.stringify({
      timestamp: T / 1000 + s,
      timestamp_us: (T + s * 1000) * 1000,
      method: 'session/update',
      params: { sessionId: 'g1', update },
    });
  const command = (id: string, cmd: string) =>
    g(1, {
      sessionUpdate: 'tool_call',
      toolCallId: id,
      title: 'run_terminal_command',
      rawInput: { command: cmd },
      _meta: { 'x.ai/tool': { name: 'run_terminal_command' } },
    });
  const done = (id: string, exit: number) =>
    g(2, {
      sessionUpdate: 'tool_call_update',
      toolCallId: id,
      status: 'completed',
      rawOutput: { exit_code: exit, output_for_prompt: '' },
    });
  const grok = parseLog(
    log(
      command('ok', "cat > src/made.py <<'EOF'\nx = 1\nEOF"),
      done('ok', 0),
      command('bad', "cat > src/failed.py <<'EOF'\ny = 2\nEOF"),
      done('bad', 1),
    ),
    { agent: 'grok', logFile: 'updates.jsonl', roots: ROOTS, sessionId: 'g1', cwd: '/repo', keep: true },
  );
  assert.deepEqual(
    grok.events.filter((event) => event.kind === 'edit').map((event) => [event.file, event.hunks?.[0]?.added]),
    [['src/made.py', ['x = 1']]],
  );
  const a = (step: number, type: string, extra: object) =>
    JSON.stringify({
      step_index: step,
      type,
      status: 'DONE',
      created_at: new Date(T + step * 1000).toISOString(),
      ...extra,
    });
  const ag = parseLog(
    log(
      a(0, 'PLANNER_RESPONSE', {
        tool_calls: [{ name: 'run_command', args: { CommandLine: "cat > src/made.py <<'EOF'\nx = 1\nEOF" } }],
      }),
      a(1, 'GENERIC', { exit_code: 0, content: '' }),
    ),
    { agent: 'antigravity', logFile: 'transcript_full.jsonl', roots: ROOTS, sessionId: 'c1', cwd: '/repo', keep: true },
  );
  assert.deepEqual(
    ag.events.filter((event) => event.kind === 'edit').map((event) => event.file),
    ['src/made.py'],
  );
});

test('cursor: not supported yet', () => {
  assert.deepEqual(cursorSupport(), { supported: false });
});

// --- Fuzz --------------------------------------------------------------------------------
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('parseLine and the normalizer never throw on 1,000 random and mutated lines', () => {
  const rand = random(20261205);
  const pick = <T>(items: T[]): T => items[Math.floor(rand() * items.length)] as T;
  const samples = ['claude', 'codex'].flatMap((agent) =>
    fs
      .readFileSync(path.join(FIXTURES, `${agent}-basic.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
      .filter((_, i) => i % 7 === 0),
  );
  const values = [
    null,
    0,
    -1,
    1.5,
    '',
    'x',
    [],
    {},
    [null],
    { type: 'tool_use' },
    true,
    '/repo/../../etc',
    'file://%zz',
  ];
  const mutate = (value: unknown, depth = 0): unknown => {
    if (rand() < 0.15) return pick(values);
    if (Array.isArray(value)) return value.map((item) => mutate(item, depth + 1));
    if (value && typeof value === 'object' && depth < 8)
      return Object.fromEntries(
        Object.entries(value)
          .filter(() => rand() > 0.1)
          .map(([k, v]) => [k, mutate(v, depth + 1)]),
      );
    return value;
  };
  const lines: string[] = [];
  for (let i = 0; i < 1000; i++) {
    const sample = pick(samples);
    const roll = rand();
    if (roll < 0.15) lines.push(sample.slice(0, Math.floor(rand() * sample.length)));
    else if (roll < 0.25)
      lines.push(
        Array.from({ length: Math.floor(rand() * 200) }, () => String.fromCharCode(Math.floor(rand() * 0x2fff))).join(
          '',
        ),
      );
    else if (roll < 0.3) lines.push(JSON.stringify(pick(values)));
    else lines.push(JSON.stringify(mutate(JSON.parse(sample))));
  }
  for (const agent of ['claude', 'codex'] as const) {
    const ctx = parseContext();
    const normalizer = new Normalizer({ agent, logFile: 'fuzz.jsonl', roots: ROOTS });
    for (const line of lines)
      assert.doesNotThrow(() => normalizer.push(PARSERS[agent].parseLine(line, ctx)), line.slice(0, 200));
    assert.equal(ctx.line, 1000);
  }
});
