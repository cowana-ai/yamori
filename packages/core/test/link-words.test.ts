// biome-ignore-all lint/suspicious/noExplicitAny: hand-made wiring.
// A line between two parts in plain words: what the call reaches, by the map's words for it,
// never the tool's or function's name; the names stay for a hover.
import assert from 'node:assert/strict';
import test from 'node:test';
import { asTask, linkWords } from '../src/stages/link-words.ts';

test('a step\'s words as a task: third person to plain, a second verb after "and" too', () => {
  assert.equal(asTask('Writes the weekly report.'), 'write the weekly report');
  assert.equal(asTask('Reads the price list and trims extra spaces'), 'read the price list and trim extra spaces');
  assert.equal(asTask('Applies the fixes'), 'apply the fixes');
  assert.equal(asTask('Searches the web'), 'search the web');
  assert.equal(asTask('Check the list'), 'check the list');
  assert.equal(asTask('The price list as text'), undefined, 'a thing, not a task');
});

const site = (file: string, symbol: string | undefined, part: string) => ({
  file,
  line: 1,
  ...(symbol ? { symbol } : {}),
  part,
});
const link = (kind: string, name: string, from: string, to: any, extra: any = {}) => ({
  id: name,
  kind,
  name,
  from: site('a.py', 'caller', from),
  to,
  confidence: 'exact',
  evidence: '',
  ...extra,
});
const fn = (file: string, symbol: string, extra: any = {}) => ({
  key: `${file}#${symbol}`,
  file,
  symbol,
  line: 1,
  end: 10,
  ...extra,
});
const steps: Record<string, string> = {
  'tools.py#write_report': 'Writes the weekly report',
  'jobs.py#grade_tool': 'Grades the draft against the style rules',
  'runner.py#run_job': 'Runs a job while sending progress',
};
const stepWords = (file: string, symbol: string) => steps[`${file}#${symbol}`];

test("a tool call says what the tool does, in the map's words, and how many more", () => {
  const links: any[] = [
    link('tool', 'write_report', 'cli', site('tools.py', 'write_report', 'research')),
    link('tool', 'plan_week', 'cli', site('tools.py', 'plan_week', 'research')),
  ];
  const said = linkWords({ from: 'cli', to: 'research', kinds: ['tool'] }, links, {
    stepWords,
    logic: [fn('tools.py', 'write_report'), fn('tools.py', 'plan_week')],
  });
  assert.deepEqual(said, {
    say: 'asks it to write the weekly report (and 1 more)',
    names: ['write_report', 'plan_week'],
  });
  assert.doesNotMatch(said?.say ?? '', /write_report|plan_week/, 'no names in the words');
});

test("a tool handed to a runner many tools share speaks with the tool's own name, not the runner's words", () => {
  const runner = fn('runner.py', 'run_job');
  const handler = (name: string) =>
    fn('jobs.py', name, { returns: ['run_job'], calls: [{ key: runner.key, line: 2 }] });
  const logic = [runner, handler('review'), handler('file_notes'), handler('other')];
  const links: any[] = [link('tool', 'review', 'cli', site('jobs.py', 'review', 'style'))];
  assert.equal(
    linkWords({ from: 'cli', to: 'style', kinds: ['tool'] }, links, { stepWords, logic })?.say,
    'asks it to review',
  );
});

test("a name several parts offer: this part's own handler speaks for it", () => {
  const links: any[] = [
    link('tool', 'apply_notes', 'cli', site('a/tools.py', 'apply_notes', 'drafts'), {
      confidence: 'ambiguous',
      candidates: ['drafts', 'scripts'],
    }),
  ];
  const offers: any[] = [
    { kind: 'tool', name: 'apply_notes', site: site('a/tools.py', 'apply_notes', 'drafts'), rule: '' },
    { kind: 'tool', name: 'apply_notes', site: site('b/tools.py', 'apply_notes', 'scripts'), rule: '' },
  ];
  const words = (file: string, symbol: string) =>
    file === 'b/tools.py' ? 'Rewrites the script where the notes ask' : symbol ? 'Fixes the draft outline' : undefined;
  const logic = [fn('a/tools.py', 'apply_notes'), fn('b/tools.py', 'apply_notes')];
  assert.equal(
    linkWords({ from: 'cli', to: 'scripts', kinds: ['tool'] }, links, { stepWords: words, logic, offers })?.say,
    'asks it to rewrite the script where the notes ask',
  );
});

test('commands, shared code and files', () => {
  const command = linkWords(
    { from: 'board', to: 'cli', kinds: ['command'] },
    [link('command', 'cli', 'board', site('cli.py', undefined, 'cli'))] as any,
    { stepWords },
  );
  assert.equal(command?.say, 'starts it with its “cli” command');
  const script = linkWords(
    { from: 'board', to: 'show', kinds: ['command'] },
    [link('command', 'server.mjs', 'board', site('server.mjs', undefined, 'show'))] as any,
    { stepWords },
  );
  assert.equal(script?.say, 'starts it');
  const shared = linkWords(
    { from: 'drafts', to: 'research', kinds: ['import'] },
    [link('import', 'PriceError, read_prices', 'drafts', site('prices.py', undefined, 'research'))] as any,
    {
      stepWords: () => undefined,
      logic: [fn('prices.py', 'read_prices', { doc: 'The price list as text, stripped.' })],
    },
  );
  assert.equal(shared?.say, 'uses its code for the price list as text', 'a function it uses, not the error class');
  const file = linkWords(
    { from: 'drafts', to: 'show', kinds: ['file'] },
    [link('file', 'out/image.json', 'drafts', site('show.py', 'read', 'show'))] as any,
    { stepWords },
  );
  assert.equal(file?.say, 'hands over image.json');
});
