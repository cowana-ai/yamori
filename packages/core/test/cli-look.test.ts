// How the `yamori` command line looks to a person: grouped help with examples, one error
// format, progress that redraws in place only on a terminal, and `find` laid out for a
// person at a terminal while agents and pipes keep its plain text. Plain output stays
// within 80 columns and carries no escape codes.
import assert from 'node:assert/strict';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

const { runCli } = await import('../src/cli/program.ts');
const { createIo } = await import('../src/cli/io.ts');
const { createStyle, hasColor, strip, tilde } = await import('../src/cli/style.ts');
const { humanTerminal, renderFindStyled } = await import('../src/cli/render-find.ts');
const { renderFind } = await import('../src/mcp/tools/find.ts');
const { VERSION } = await import('../src/paths.ts');

// Streams that record what is written; `tty` makes them look like a terminal.
function streams({ tty = false, columns = 80, env = {} as Record<string, string> } = {}) {
  const text = { stdout: '', stderr: '' };
  const sink = (key: 'stdout' | 'stderr') =>
    Object.assign(new PassThrough(), {
      isTTY: tty,
      columns,
      write(chunk: string) {
        text[key] += String(chunk);
        return true;
      },
    });
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  return { text, streams: { stdout: sink('stdout'), stderr: sink('stderr'), stdin, env } as never };
}
const run = async (argv: string[], options?: Parameters<typeof streams>[0]) => {
  const { text, streams: io } = streams(options);
  const code = await runCli(argv, io);
  return { code, ...text };
};
const widest = (text: string) =>
  Math.max(
    ...strip(text)
      .split('\n')
      .map((line) => [...line].length),
  );

test('help: commands grouped by what you want to do, with examples, within 80 columns', async () => {
  const { code, stdout } = await run(['--help']);
  assert.equal(code, 0);
  assert.equal(hasColor(stdout), false, 'piped: plain');
  assert.ok(widest(stdout) <= 80, `a line is ${widest(stdout)} columns`);
  const headings = stdout.split('\n').filter((line) => /^[A-Z]/.test(line));
  assert.deepEqual(headings.slice(0, 8), [
    `Yamori ${VERSION}`,
    'A plain-language map of your project, for you and your agents.',
    'Usage',
    'Understand your project',
    'Connect your agents',
    'Local agent',
    'Setup',
    'Global options',
  ]);
  assert.match(stdout, /^ {2}mcp install <agent> +Connect Claude Code, Codex or Cursor$/m);
  assert.match(stdout, /^ {2}\$ yamori find "where is the loss computed" +# functions, with code$/m);
  assert.doesNotMatch(stdout, /^ {2}help \[command\]/m, 'commander’s own help entry stays off the page');
  assert.doesNotMatch(stdout, /^ {2}hook history/m, 'what hooks run stays off the first page');
  // A terminal gets color, and the same words.
  const colored = await run(['--help'], { tty: true });
  assert.equal(hasColor(colored.stdout), true);
  assert.equal(strip(colored.stdout), stdout);
  assert.equal(hasColor((await run(['--help', '--no-color'], { tty: true })).stdout), false);
  assert.equal(hasColor((await run(['--help'], { tty: true, env: { NO_COLOR: '1' } })).stdout), false);
});

test("help: a command's page has its own usage, choices in short, examples and the global options", async () => {
  const { stdout } = await run(['explain', '--help']);
  assert.ok(widest(stdout) <= 80);
  assert.match(stdout, /^Usage\n {2}\$ yamori explain \[options\] <file>$/m);
  assert.match(stdout, /--provider <id> +The AI CLI to use \(claude \| codex \| cursor\)/);
  assert.match(stdout, /^ {2}\$ yamori explain model\.py --outline +# block titles only$/m);
  assert.match(stdout, /Also works here: --root, --json, --quiet, --verbose, --no-color\./);
  const mcp = (await run(['mcp', '--help'])).stdout;
  assert.match(mcp, /Which tools agents see \(lean \| editor \| all; default\s+lean\)/);
});

test('errors: one format, the hint dimmed under it, and the page that helps', async () => {
  const unknown = await run(['stagez']);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.stderr, "✗ Unknown command 'stagez'.\n  Did you mean stages?\n  Run yamori --help for usage.\n");
  const missing = await run(['explain']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /^✗ Missing required argument 'file'\.\n {2}Run yamori explain --help for usage\.\n$/);
  const colored = await run(['stagez'], { tty: true });
  assert.equal(hasColor(colored.stderr), true);
  assert.equal(strip(colored.stderr), unknown.stderr);
});

test('progress: a spinner and bar redrawn in place at a terminal, plain lines elsewhere, nothing with --quiet', async () => {
  const piped = streams();
  const io = createIo({}, piped.streams);
  const download = io.progress('Downloading the model');
  download.bar(5e8, 1e9);
  download.bar(6e8, 1e9);
  download.done('Downloaded');
  assert.equal(piped.text.stderr, 'Downloading the model…\n  50% of 1.0 GB\n  60% of 1.0 GB\n✓ Downloaded\n');

  const terminal = streams({ tty: true });
  const live = createIo({}, terminal.streams).progress('Mapping train.py with Claude Code');
  live.bar(2.5e8, 1e9);
  live.fail('Stopped');
  // Each frame clears the line first ("\r" and ESC [2K), so the step redraws in place.
  const CLEAR = '\r\u001b[2K';
  const drawn = strip(terminal.text.stderr);
  assert.ok(drawn.startsWith(`${CLEAR}⠋ Mapping train.py with Claude Code`), JSON.stringify(drawn));
  assert.ok(drawn.endsWith(`${CLEAR}✗ Stopped\n`), 'the line is cleared before the end');

  const quiet = streams({ tty: true });
  createIo({ quiet: true }, quiet.streams).progress('Working').done();
  assert.equal(quiet.text.stderr, '');
});

test('find: laid out for a person at a terminal; agents and pipes get the plain text', () => {
  assert.equal(humanTerminal({ isTTY: true }, {}), true);
  assert.equal(humanTerminal({ isTTY: false }, {}), false, 'piped');
  assert.equal(humanTerminal({ isTTY: true }, { CLAUDECODE: '1' }), false, "Claude Code's shell");
  assert.equal(humanTerminal({ isTTY: true }, { CODEX_SANDBOX: 'seatbelt' }), false, "Codex's shell");
  assert.equal(humanTerminal({ isTTY: true }, { TERM: 'dumb' }), false);

  const answer = {
    confidence: 'high' as const,
    more: 3,
    hits: [
      {
        file: 'train.py',
        symbol: 'get_lr',
        lines: [231, 233] as [number, number],
        does: 'Sets the learning rate.',
        part: 'Training runner',
        stage: 'Train the model',
        callers: [],
        calls: [],
        callerLines: ['train.py:258 (training loop) | lr = get_lr(iter_num)'],
        code: '231  def get_lr(it):\n232      if it < warmup:\n233          return lr',
        complete: true,
        sha: 'fa9149e6',
      },
    ],
  };
  const text = renderFindStyled(answer, 'learning rate', createStyle({ color: false }));
  assert.equal(
    text,
    [
      'train.py:231–233  get_lr',
      '  Sets the learning rate.',
      '  Training runner › Train the model',
      '  Called from train.py:258 (training loop)',
      '',
      '  231 │ def get_lr(it):',
      '  232 │     if it < warmup:',
      '  233 │         return lr',
      '',
      '+3 more hits. Show up to 10 with --limit 10.',
    ].join('\n'),
  );
  // The agents' text for the same answer is untouched.
  assert.match(renderFind(answer), /^train\.py:231-233 · get_lr · Sets the learning rate\. · stage /);
  assert.equal(
    renderFindStyled({ confidence: 'low', more: 0, hits: [], check: 'rg -n lr' }, 'xyz', createStyle({ color: false })),
    '✗ No match in the map for "xyz".\n  Try: rg -n lr',
  );
});

test('rows line up labels and wrap values under themselves; paths under home read as ~', () => {
  const s = createStyle({ color: false, columns: 40 });
  assert.equal(
    s.rows([
      ['In', 'batches'],
      ['Out', 'a trained model that is long enough to wrap here'],
    ]),
    '  In    batches\n  Out   a trained model that is long\n        enough to wrap here',
  );
  assert.equal(s.rows([['Node', '22.13', 'ok']], { labelWidth: 6, marked: true }), '  ✓ Node     22.13');
  // In this platform's separators (\\ on Windows).
  const home = path.join(path.sep, 'home', 'me');
  assert.equal(tilde(path.join(home, '.yamori', 'cache'), home), path.join('~', '.yamori', 'cache'));
  assert.equal(tilde(home, home), '~');
  const other = path.join(path.sep, 'home', 'meow', 'x');
  assert.equal(tilde(other, home), other);
});

test('code in find is colored by language: keywords, strings, numbers, comments, names; plain stays plain', async () => {
  const { highlight, tokens } = await import('../src/cli/highlight.ts');
  const kinds = (line: string, file: string) =>
    tokens(line, file)
      .filter(([token]) => token)
      .map(([token, text]) => `${token}:${text.trim()}`);
  assert.deepEqual(kinds('def get_lr(it):  # warmup first', 'train.py'), [
    'keyword:def',
    'define:get_lr',
    'comment:# warmup first',
  ]);
  assert.deepEqual(kinds("    return f'{lr:.2f}' if self.on else None", 'a.py'), [
    'keyword:return',
    "string:f'{lr:.2f}'",
    'keyword:if',
    'self:self',
    'keyword:else',
    'constant:None',
  ]);
  assert.deepEqual(kinds('@torch.no_grad()', 'model.py'), ['decorator:@torch.no_grad']);
  assert.deepEqual(kinds('class GPT(nn.Module):', 'model.py'), ['keyword:class', 'type:GPT', 'type:Module']);
  assert.deepEqual(kinds('export async function load(path: string) { return 0x1F; } // ok', 'a.ts'), [
    'keyword:export',
    'keyword:async',
    'keyword:function',
    'define:load',
    'keyword:return',
    'number:0x1F',
    'comment:// ok',
  ]);
  assert.deepEqual(kinds('func (s *Server) Run() error { return nil }', 'main.go'), [
    'keyword:func',
    'type:Server',
    'call:Run',
    'keyword:return',
    'constant:nil',
  ]);
  assert.deepEqual(
    kinds('let n = v2 + 10;', 'x.rs'),
    ['keyword:let', 'number:10'],
    'a digit inside a name is not a number',
  );
  // A string or comment that spans lines keeps its color to its end.
  const strip = (await import('../src/cli/style.ts')).strip;
  const lines = ['x = """start', 'still the string', 'end""" + y', '/* a', 'b */ z'];
  const py = highlight(lines.slice(0, 3), 'a.py', true);
  assert.deepEqual(py.map(strip), lines.slice(0, 3), 'colors only: the text is the same');
  const ESC = '\u001b';
  assert.ok((py[1] ?? '').startsWith(`${ESC}[32mstill the string`), 'the string goes on');
  assert.ok((py[2] ?? '').endsWith('end"""\u001b[39m + y'), 'code after the string ends is not a string');
  const js = highlight(lines.slice(3), 'a.js', true);
  assert.ok((js[1] ?? '').startsWith(`${ESC}[90m${ESC}[3mb */`), 'the comment goes on');
  // No color, or a language it does not know: the lines as they are.
  assert.deepEqual(highlight(lines, 'a.py', false), lines);
  assert.deepEqual(highlight(lines, 'notes.txt', true), lines);
});
