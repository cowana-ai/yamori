// biome-ignore-all lint/suspicious/noExplicitAny: events made by hand, in their shapes.
// A worktree's conversation (agentwatch/worktree-thread.ts): what the agent was asked, what it
// answered, and Orca's mail, in the order it was said.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOrca } from '../src/agentwatch/orca.ts';
import { wholeAsks, worktreeThread } from '../src/agentwatch/worktree-thread.ts';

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
const worktree = { name: 'students', path: '/w/students' };

test('a conversation: what the agent was asked and what it answered, in order, and nothing it did', () => {
  const thread = worktreeThread({
    worktree,
    sessions: [
      {
        id: 's',
        agent: 'claude',
        events: [
          event(1, 'prompt', { text: 'Students get 15% off.\n\n\n\n- Change only the price.' }),
          event(3, 'read', { file: 'src/price.ts' }),
          event(5, 'edit', { file: 'src/price.ts', hunks: [] }),
          event(9, 'run', { cmd: 'npm test', exit: 1, isTest: true }),
          event(14, 'claim', { text: 'Students now get 15% off. One test still fails.' }),
          event(20, 'prompt', { text: 'Fix the failing test' }),
        ],
      },
    ],
  });
  assert.deepEqual(
    thread.map((one) => [one.kind, one.from, one.fromName, one.toName, one.text]),
    [
      ['asked', 'you', 'You', 'Claude Code', 'Students get 15% off.\n\n- Change only the price.'],
      ['said', 'claude', 'Claude Code', undefined, 'Students now get 15% off. One test still fails.'],
      ['asked', 'you', 'You', 'Claude Code', 'Fix the failing test'],
    ],
  );
  assert.equal(thread[0]?.worktree, 'students');
  assert.equal(new Set(thread.map((one) => one.id)).size, thread.length);
});

const ORCA =
  'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nYour task ID is: task_1\n\n'.concat(
    '=== CLI COMMANDS ===\n',
    'orca orchestration send\n'.repeat(40),
    '=== TASK ===\n',
  );

test('a command is what was typed, and what the agent’s app wrote in your place is left out', () => {
  const said = (text: string) =>
    worktreeThread({ worktree, sessions: [{ id: 's', agent: 'claude', events: [event(1, 'prompt', { text })] }] }).map(
      (one) => one.text,
    );
  const command = (name: string, args = '') =>
    `<command-name>${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>`;
  assert.deepEqual(said(command('/compact')), ['/compact']);
  assert.deepEqual(said(command('/review', 'the price\nonly')), ['/review the price\nonly']);
  assert.deepEqual(said('<task-notification>\n<task-id>b1</task-id>\n</task-notification>'), []);
  assert.deepEqual(said('<bash-input>npm i</bash-input><bash-stdout>ok</bash-stdout>'), []);
  assert.deepEqual(said('<b>Bold</b> is how the title should look'), ['<b>Bold</b> is how the title should look']);
});

test('a task given through Orca is the task alone, whole, and not something you said', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-thread-'));
  try {
    const file = path.join(dir, 's.jsonl');
    const user = (text: string) =>
      JSON.stringify({ type: 'user', timestamp: '2026-12-01T09:00:00Z', message: { role: 'user', content: text } });
    fs.writeFileSync(file, `${user(`${ORCA}Give students 15% off.`)}\n${user('x'.repeat(600))}\n`);
    const cut = (text: string) => `${text.slice(0, 499)}…`;
    const events = [
      event(1, 'prompt', { text: cut(ORCA), logRef: { file, line: 1 } }),
      event(2, 'prompt', { text: cut('x'.repeat(600)), logRef: { file, line: 2 } }),
      event(3, 'prompt', { text: 'Thanks', logRef: { file, line: 9 } }),
    ];
    const known = new Map<string, string>();
    const said = async () =>
      worktreeThread({
        worktree,
        sessions: [{ id: 's', agent: 'claude', events: await wholeAsks(events, known) }],
      }).map((one) => [one.fromName, one.text]);
    const expected = [
      ['Another agent', 'Give students 15% off.'],
      ['You', 'x'.repeat(600)],
      ['You', 'Thanks'],
    ];
    assert.deepEqual(await said(), expected);
    // Read once: the log can go. Never read, and Orca's own instructions are not shown as a message.
    fs.rmSync(file);
    assert.deepEqual(await said(), expected);
    known.clear();
    assert.deepEqual(
      (await said()).map(([, text]) => text?.length),
      [500, 6],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('mail is the worktree’s own', () => {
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
    sessions: [],
    mail,
  });
  assert.deepEqual(
    thread.map((one) => [one.kind, one.fromName, one.toName, one.text]),
    [
      ['mail', 'Grok', 'Claude Code', 'Status: How far are you?'],
      ['mail', 'Claude Code', 'the coordinator', 'Two of three steps done.'],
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
