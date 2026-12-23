// biome-ignore-all lint/suspicious/noExplicitAny: events and handoffs made by hand, in their shapes.
// A worktree's work as a thread of messages (agentwatch/worktree-thread.ts): who asked what, what the
// agent said and did, a manager's brief and review, and Orca's mail, in the order it happened.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createOrca } from '../src/agentwatch/orca.ts';
import { worktreeThread } from '../src/agentwatch/worktree-thread.ts';

const T = Date.parse('2026-12-01T09:00:00Z');
const at = (minutes: number) => T + minutes * 60_000;
const event = (minutes: number, kind: string, extra: object = {}): any => ({
  id: `e${minutes}`,
  sessionId: 's',
  seq: minutes,
  ts: at(minutes),
  agent: 'claude',
  kind,
  logRef: { file: 'l', line: 1 },
  ...extra,
});
const PLACES: Record<string, string> = {
  'src/price.ts': 'Shop › Work out the price',
  'src/mail.ts': 'Shop › Send the receipt',
};
const worktree = { name: 'students', path: '/w/students' };

test('a thread: the manager’s brief becomes the first thing asked, then what the agent said and did, in order', () => {
  const thread = worktreeThread({
    worktree,
    placeOf: (file) => PLACES[file],
    handoffs: [
      { kind: 'task_brief', id: 'b1', at: at(0), by: 'Grok', worktree: 'students', task: 'Student price' },
      {
        kind: 'review_worktree',
        id: 'r1',
        at: at(40),
        by: 'Grok',
        worktree: 'students',
        found: { changed: 2, overlaps: 1, drift: 0 },
      },
    ],
    steps: [
      { text: 'Add the student rate', status: 'done', at: at(12) },
      { text: 'Run the tests', status: 'now' },
    ],
    sessions: [
      {
        id: 's',
        agent: 'claude',
        events: [
          event(1, 'prompt', { text: 'Students get 15% off.   Change only the price.' }),
          event(3, 'read', { file: 'src/price.ts' }),
          event(5, 'edit', { file: 'src/price.ts', hunks: [] }),
          event(6, 'edit', { file: 'src/price.ts', hunks: [] }),
          event(7, 'edit', { file: 'src/mail.ts', hunks: [] }),
          event(8, 'edit', { file: 'notes/todo.txt', hunks: [] }),
          event(9, 'run', { cmd: 'npm test', exit: 1, isTest: true }),
          event(10, 'run', { cmd: 'ls', exit: 0 }),
          event(11, 'run', { cmd: 'npx tsc --noEmit', exit: 2 }),
          event(13, 'run', { cmd: 'npm test', isTest: true }),
          event(14, 'claim', { text: 'Students now get 15% off. One test still fails.' }),
          event(20, 'prompt', { text: 'Fix the failing test' }),
        ],
      },
    ],
  });
  assert.deepEqual(
    thread.map((one) => [one.kind, one.fromName, one.toName, one.text, one.note, one.tone]),
    [
      ['asked', 'Grok', 'Claude Code', 'Students get 15% off. Change only the price.', undefined, undefined],
      [
        'did',
        'Claude Code',
        undefined,
        'Changed Shop › Work out the price, Shop › Send the receipt, todo.txt',
        undefined,
        undefined,
      ],
      ['tests', 'Claude Code', undefined, 'Ran the tests: they failed (exit 1)', 'npm test', 'bad'],
      ['failed', 'Claude Code', undefined, 'Had a command fail (exit 2)', 'npx tsc --noEmit', 'bad'],
      ['step', 'Claude Code', undefined, 'Finished: Add the student rate', undefined, 'ok'],
      ['said', 'Claude Code', undefined, 'Students now get 15% off. One test still fails.', undefined, undefined],
      ['asked', 'You', 'Claude Code', 'Fix the failing test', undefined, undefined],
      ['review', 'Grok', undefined, 'Reviewed the work', '2 changed, 1 overlap, 0 outside the brief', undefined],
    ],
  );
  assert.deepEqual(
    [thread[0]?.from, thread[1]?.from, thread[6]?.from, thread[0]?.worktree],
    ['grok', 'claude', 'you', 'students'],
  );
  assert.equal(new Set(thread.map((one) => one.id)).size, thread.length);
});

test('a brief with no session yet stands as it is; mail is the worktree’s own, with what kind it is', () => {
  const mail = [
    {
      at: at(2),
      from: { name: 'grok', agent: 'grok', path: '/w/main' },
      to: { name: 'claude', agent: 'claude', path: '/w/students' },
      subject: 'Status',
      text: 'How far are you?',
      type: 'question',
    },
    {
      at: at(4),
      from: { name: 'claude', agent: 'claude', path: '/w/students' },
      to: { name: 'the coordinator' },
      text: 'Two of three steps done.',
    },
    { at: at(5), from: { name: 'codex', agent: 'codex', path: '/w/other' }, text: 'Not about this one' },
  ];
  const thread = worktreeThread({
    worktree,
    placeOf: () => undefined,
    sessions: [],
    mail,
    handoffs: [{ kind: 'task_brief', id: 'b1', at: at(0), by: 'Grok', worktree: 'students', task: 'Student price' }],
  });
  assert.deepEqual(
    thread.map((one) => [one.kind, one.fromName, one.toName, one.text, one.note]),
    [
      ['brief', 'Grok', undefined, 'Student price', undefined],
      ['mail', 'Grok', 'Claude Code', 'Status: How far are you?', 'a question'],
      ['mail', 'Claude Code', 'the coordinator', 'Two of three steps done.', undefined],
    ],
  );
});

test('Orca’s mail: each handle is the agent that has it, bodies are made safe, and a closed Orca has none', async () => {
  const answer = (result: object) => ({ code: 0, out: JSON.stringify({ ok: true, result }) });
  const calls: string[] = [];
  const orca = createOrca({
    run: async (args) => {
      calls.push(args.slice(0, 2).join(' '));
      if (args[0] === 'status') return answer({ app: { running: true }, runtime: { reachable: true } });
      if (args[1] === 'ps')
        return answer({
          worktrees: [
            {
              path: '/w/main',
              hostId: 'local',
              displayName: 'main',
              agents: [{ agentType: 'grok', state: 'working', address: 'term_boss' }],
            },
            {
              path: '/w/students',
              hostId: 'local',
              displayName: 'students',
              agents: [{ agentType: 'claude', state: 'working', orcaSessionId: 'abc' }],
            },
          ],
        });
      return answer({
        messages: [
          {
            from: 'orca_session_id:abc',
            to: 'run:r1',
            body: 'Done.  token ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            created_at: '2026-12-01T09:05:00Z',
          },
          {
            from: 'term_boss',
            to: 'orca_session_id:abc',
            subject: 'Status',
            body: 'How far?',
            type: 'question',
            created_at: '2026-12-01T09:02:00Z',
          },
          { from: 'term_gone', subject: '', body: '' },
        ],
      });
    },
  });
  const mail = await orca.mail();
  assert.deepEqual(
    mail?.map((one) => [
      one.from.agent ?? one.from.name,
      one.from.path,
      one.to?.agent ?? one.to?.name,
      one.subject,
      one.type,
      new Date(one.at).toISOString().slice(11, 16),
    ]),
    [
      ['grok', '/w/main', 'claude', 'Status', 'question', '09:02'],
      ['claude', '/w/students', 'the coordinator', undefined, undefined, '09:05'],
    ],
  );
  assert.doesNotMatch(mail?.[1]?.text ?? '', /ghp_aaaa/);
  assert.deepEqual(calls, ['status --json', 'worktree ps', 'orchestration inbox']);
  const closed = createOrca({ run: async () => answer({ app: { running: false } }) });
  assert.equal(await closed.mail(), undefined);
});
