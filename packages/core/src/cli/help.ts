// How `yamori --help` and every `yamori <command> --help` look: a title, the usage line,
// commands in groups by what you want to do, options with their terms in one column, and
// examples to copy. Built from commander's own lists (Help), so a new option shows up by
// itself; only the groups and examples are written here. Plain text when color is off.
import type { Argument, Command, Help, Option } from 'commander';
import { VERSION } from '../paths.ts';
import { type Style, visible } from './style.ts';

export const DOCS_URL = 'https://github.com/cowana-ai/yamori#readme';

// The root page's command groups, by command path. Commands not listed here (the hooks
// agents run, `hook history`) still have their own --help but stay off the first page.
const GROUPS: [heading: string, paths: string[]][] = [
  ['Understand your project', ['open', 'stages', 'explain', 'find', 'changes', 'serve']],
  ['Connect your agents', ['mcp install', 'hook install', 'mcp']],
  ['Local agent', ['watch status', 'watch setup']],
  ['Setup', ['doctor', 'config get', 'config set', 'config path', 'stages generate']],
];

// Examples per command path: [command line, what it does].
const EXAMPLES: Record<string, [string, string?][]> = {
  '': [
    ['yamori stages', 'every part at a glance'],
    ['yamori find "where is the loss computed"', 'functions, with code'],
    ['yamori explain src/train.py --outline', "a file's pseudocode"],
    ['yamori open', 'the map in your browser'],
    ['yamori mcp install claude', 'connect Claude Code'],
  ],
  stages: [
    ['yamori stages', 'every part'],
    ['yamori stages training', "one part's stages"],
    ['yamori stages training --stage train-loop', 'steps and notes'],
  ],
  'stages generate': [['yamori stages generate --entry src/main.py:run', 'starts at run()']],
  explain: [
    ['yamori explain model.py', 'every block'],
    ['yamori explain model.py --outline', 'block titles only'],
    ['yamori explain model.py --symbol GPT', 'one class or function'],
  ],
  find: [
    ['yamori find "how is the learning rate scheduled"'],
    ['yamori find get_lr --brief', 'locations only, no code'],
  ],
  changes: [['yamori changes --all', 'every change, reviewed or not']],
  open: [['yamori open', "this project's map"], ['yamori open ~/code/app']],
  serve: [
    ['yamori serve', 'this project'],
    ['yamori serve ~/code/app --editor cursor', 'links open in Cursor'],
  ],
  mcp: [['yamori mcp --tools editor', 'agents start this']],
  'mcp install': [
    ['yamori mcp install claude'],
    ['yamori mcp install codex --print', 'change nothing'],
    ['yamori mcp install cursor --remove'],
  ],
  'hook install': [['yamori hook install claude --print', 'change nothing']],
  'config get': [['yamori config get provider']],
  'config set': [['yamori config set provider codex'], ['yamori config set provider', 'no value: back to the default']],
  'watch setup': [['yamori watch setup --model qwen3-4b']],
};

// "stages generate" for a subcommand, "" for the program itself.
export function commandPath(command: Command): string {
  const names: string[] = [];
  for (let at: Command | null = command; at?.parent; at = at.parent) names.unshift(at.name());
  return names.join(' ');
}
const sentence = (text: string) => (text ? text[0]?.toUpperCase() + text.slice(1) : text);
const argTerm = (arg: Argument) => {
  const name = `${arg.name()}${arg.variadic ? '…' : ''}`;
  return arg.required ? `<${name}>` : `[${name}]`;
};
// A command as you would type it: path and arguments, no "[options]".
const term = (command: Command) =>
  [commandPath(command), ...command.registeredArguments.map(argTerm)].filter(Boolean).join(' ');

function find(root: Command, path: string): Command | undefined {
  let at: Command | undefined = root;
  for (const name of path.split(' ')) at = at?.commands.find((command) => command.name() === name);
  return at;
}

// Term and description in two columns; descriptions wrap under themselves. Text in
// parentheses at the end ("(default: lean)", "(choices: …)") is dimmed.
function table(
  s: Style,
  rows: [string, string][],
  paint: (text: string) => string = (text) => text,
  column?: number,
): string {
  const width = column ?? Math.min(30, Math.max(...rows.map(([left]) => left.length)));
  return rows
    .map(([left, right]) => {
      // Commander's "(choices: "a", "b")" and "(default: "x")", shorter and dimmed.
      const choices = (list: string) => list.replace(/"/g, '').replace(/, /g, ' | ');
      const plain = sentence(right)
        .replace(
          /\(choices: ([^()]*?), default: "?([^()"]*)"?\)/,
          (_all, list: string, value: string) => `(${choices(list)}; default ${value})`,
        )
        .replace(/\(choices: ([^()]*)\)/, (_all, list: string) => `(${choices(list)})`)
        .replace(/\(default: "?([^()"]*)"?\)/, '(default $1)');
      const description = plain.replace(/\s*(\([^()]*\)\s*)+$/, (tail) => ` ${s.dim(tail.trim())}`);
      if (left.length > width) return `  ${paint(left)}\n${s.wrap(description, width + 6)}`;
      return `  ${paint(left.padEnd(width))}    ${s.wrap(description, width + 6).slice(width + 6)}`;
    })
    .join('\n');
}

function optionRows(helper: Help, options: readonly Option[]): [string, string][] {
  return options.map((option) => [helper.optionTerm(option), helper.optionDescription(option)]);
}

function examples(s: Style, path: string): string[] {
  const list = EXAMPLES[path];
  if (!list?.length) return [];
  const width = Math.max(...list.map(([line]) => line.length));
  const fits = 4 + width + 4 + Math.max(...list.map(([, what]) => (what ? what.length + 2 : 0))) <= s.width;
  return [
    '',
    s.heading('Examples'),
    ...list.map(([line, what]) => {
      const command = `  ${s.dim('$')} ${s.code(line)}`;
      if (!what) return command;
      return fits
        ? `${command}${' '.repeat(width - line.length + 4)}${s.dim(`# ${what}`)}`
        : `${command}\n    ${s.dim(`# ${what}`)}`;
    }),
  ];
}

export function formatHelp(command: Command, helper: Help, s: Style): string {
  const path = commandPath(command);
  const root = !path;
  const out: string[] = [];
  if (root) out.push(`${s.title('Yamori')} ${s.dim(VERSION)}`, s.wrap(command.description(), 0));
  // A subcommand's page opens with its description, as a sentence.
  else out.push(s.wrap(sentence(command.description()), 0));
  out.push(
    '',
    s.heading('Usage'),
    `  ${s.dim('$')} ${root ? 'yamori <command> [options]' : helper.commandUsage(command)}`,
  );

  const args = helper.visibleArguments(command);
  if (args.length) {
    out.push('', s.heading('Arguments'));
    out.push(
      table(
        s,
        args.map((arg) => [helper.argumentTerm(arg), helper.argumentDescription(arg)]),
        s.code,
      ),
    );
  }

  if (root) {
    const groups = GROUPS.map(
      ([heading, paths]) =>
        [
          heading,
          paths
            .map((item) => find(command, item))
            .filter((sub): sub is Command => !!sub)
            .map((sub) => [term(sub), sub.summary() || sub.description()] as [string, string]),
        ] as const,
    );
    // One column for every group, so the page reads as one list.
    const column = Math.min(30, Math.max(...groups.flatMap(([, rows]) => rows.map(([left]) => left.length))));
    for (const [heading, rows] of groups)
      if (rows.length) out.push('', s.heading(heading), table(s, rows, s.code, column));
  } else {
    const subs = helper.visibleCommands(command).filter((sub) => sub.name() !== 'help');
    if (subs.length)
      out.push(
        '',
        s.heading('Commands'),
        table(
          s,
          subs.map((sub) => [term(sub), sub.summary() || sub.description()]),
          s.code,
        ),
      );
  }

  const options = helper.visibleOptions(command);
  if (options.length)
    out.push('', s.heading(root ? 'Global options' : 'Options'), table(s, optionRows(helper, options)));

  out.push(...examples(s, path));
  out.push('');
  if (root)
    out.push(
      s.dim(`Run ${s.code('yamori <command> --help')} for a command's options.`),
      s.dim('Docs: ') + s.link(DOCS_URL),
    );
  else {
    if (helper.visibleCommands(command).some((sub) => sub.name() !== 'help'))
      out.push(s.dim(`Run ${s.code(`yamori ${path} <command> --help`)} for a command's options.`));
    // The program's own options work with every command.
    let program = command;
    while (program.parent) program = program.parent;
    const global = helper
      .visibleOptions(program)
      .filter((option) => !['--version', '--help'].includes(option.long ?? ''))
      .map((option) => option.long);
    if (global.length) out.push(s.dim(`Also works here: ${global.join(', ')}.`));
  }
  // One trailing newline; no line ends in spaces.
  return `${out
    .join('\n')
    .split('\n')
    .map((line) => (visible(line.trimEnd()) ? line.trimEnd() : ''))
    .join('\n')
    .replace(/\n+$/, '')}\n`;
}
