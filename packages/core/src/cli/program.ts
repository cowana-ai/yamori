// The `yamori` command line (core spec §6), on commander. Every command resolves to an
// exit code: 0 ok, 1 error, 2 bad usage, 3 no map or no explanation, 4 no provider or
// logged out, 5 rate limited or declined.
import { Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { VERSION } from '../paths.ts';
import { DEFAULT_MODEL, MODELS } from '../watch/models.ts';
import { configGet, configPath, configSet } from './config.ts';
import { doctorCommand } from './doctor.ts';
import { explainCommand } from './explain.ts';
import { formatHelp } from './help.ts';
import { installCommand } from './install.ts';
import { asCliError, createIo, ErrorOutput, EXIT, type GlobalOptions, type Io, type Streams } from './io.ts';
import { openCommand } from './open.ts';
import { serveCommand } from './serve.ts';
import { changesCommand, generateCommand, stagesCommand } from './stages.ts';
import { createStyle, type Style } from './style.ts';
import { watchSetup, watchStatus } from './watch.ts';

const PROVIDERS = ['claude', 'codex', 'cursor'];
const EFFORTS = ['low', 'medium', 'high'];
const WATCH_MODELS =
  [DEFAULT_MODEL + ' (default)', ...Object.keys(MODELS).filter((model) => model !== DEFAULT_MODEL)].join(', ') +
  ', or your own .gguf in ~/.yamori/models';

const positive = (value: string): number => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new InvalidArgumentError('Use a whole number of 1 or more.');
  return number;
};

// How help (stdout) and errors (stderr) look, decided from the raw arguments: they are
// printed before (or instead of) a command, when no Io exists yet.
export function streamStyle(stream: 'stdout' | 'stderr', argv: string[], streams: Streams): Style {
  const target = streams[stream] as { isTTY?: boolean; columns?: number };
  const force = !!streams.env.FORCE_COLOR && streams.env.FORCE_COLOR !== '0';
  const color =
    !argv.includes('--no-color') &&
    !argv.includes('--json') &&
    !streams.env.NO_COLOR &&
    (force || (streams.env.TERM !== 'dumb' && !!target.isTTY));
  return createStyle({ color, ...(target.isTTY ? { columns: (streams.stdout as { columns?: number }).columns } : {}) });
}

// "error: unknown command 'stagez'\n(Did you mean stages?)" → "✗ Unknown command 'stagez'.
// Did you mean stages?", with the hint dimmed under it.
export function formatCommanderError(text: string, s: Style): string {
  const [first = '', ...rest] = text
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const message = first.replace(/^error:\s*/i, '');
  const said = message[0]?.toUpperCase() + message.slice(1) + (/[.?!]$/.test(message) ? '' : '.');
  const hints = rest.map((line) => line.replace(/^\((.*)\)$/, '$1'));
  return `${[`${s.mark('fail')} ${said}`, ...hints.map((line) => s.dim(`  ${line}`))].join('\n')}\n`;
}
export function formatFailure(message: string, hint: string | undefined, s: Style): string {
  const lines = [`${s.mark('fail')} ${s.wrap(message, 2, 0)}`];
  if (hint) lines.push(s.dim(s.wrap(hint, 2)));
  return `${lines.join('\n')}\n`;
}

export function buildProgram(streams: Streams, done: (code: number) => void, argv: string[] = []): Command {
  const program = new Command('yamori');
  const helpStyle = streamStyle('stdout', argv, streams);
  const errorStyle = streamStyle('stderr', argv, streams);
  let io: Io | undefined;
  const ioFor = (command: Command): Io => {
    io ||= createIo(command.optsWithGlobals() as GlobalOptions, streams);
    return io;
  };
  // Runs a command's work and reports how it ended.
  const action =
    <A extends unknown[]>(work: (io: Io, global: GlobalOptions, ...args: A) => unknown) =>
    async (...args: unknown[]) => {
      const command = args[args.length - 1] as Command;
      const global = command.optsWithGlobals() as GlobalOptions;
      if (global.verbose) streams.env.YAMORI_LOG = 'debug';
      const out = ioFor(command);
      const code = await work(out, global, ...(args.slice(0, -1) as A));
      done(typeof code === 'number' ? code : EXIT.ok);
    };

  program
    .description('A plain-language map of your project, for you and your agents.')
    .version(VERSION, '--version', 'print the version')
    .helpOption('-h, --help', 'show help')
    .option('--root <dir>', "the project folder (default: the one you're in)")
    .option('--json', 'machine-readable output')
    .option('--quiet', 'print only the answer')
    .option('--verbose', 'debug logging on stderr')
    .option('--no-color', 'no colors (NO_COLOR also works)')
    .configureHelp({ formatHelp: (command, helper) => formatHelp(command, helper, helpStyle) })
    .configureOutput({
      writeOut: (text) => streams.stdout.write(text),
      writeErr: (text) => streams.stderr.write(text),
      outputError: (text, write) => write(formatCommanderError(text, errorStyle)),
      // Commander strips color from help it thinks a stream can't show: it asks here.
      getOutHasColors: () => helpStyle.color,
      getErrHasColors: () => errorStyle.color,
    })
    .exitOverride();

  program
    .command('explain')
    .description("print a file's pseudocode (written by your AI CLI when none is saved yet)")
    .summary("Print a file's pseudocode")
    .argument('<file>', 'a file in the project')
    .option('--line <n>', 'the block around this line', positive)
    .option('--symbol <name>', 'the block for this function or class')
    .option('--outline', 'block titles only')
    .option('--full', 'every block in full (the default without --line or --symbol)')
    .option('--no-generate', 'never call a model; exit 3 when there is no pseudocode')
    .addOption(new Option('--provider <id>', 'the AI CLI to use').choices(PROVIDERS))
    .option('--model <model>', 'the model to generate with')
    .addOption(new Option('--effort <level>', 'how hard the model thinks').choices(EFFORTS))
    .option('--yes', 'skip the token confirmation')
    .action(action((io, global, file: string, options) => explainCommand(file, options as never, global, io)));

  const stages = program
    .command('stages')
    .description("list the project's parts, or one part's stages")
    .summary("List the parts, or one part's stages")
    .argument('[part]', 'a part id, as `yamori stages` lists them')
    .option('--stage <id>', 'one stage: its steps and founder notes')
    .option('--full', 'everything in each stage')
    .option('--pseudocode', "with --stage: each step's pseudocode")
    .action(
      action((io, global, workflow: string | undefined, options) =>
        stagesCommand(workflow, options as never, global, io),
      ),
    );
  stages
    .command('generate')
    .description('map a new part from where it starts (uses your AI CLI)')
    .summary('Map a new part from where it starts')
    .requiredOption('--entry <file[:symbol]>', 'where the part starts, as in src/main.py:run')
    .addOption(new Option('--provider <id>', 'the AI CLI to use').choices(PROVIDERS))
    .option('--model <model>', 'the model to map with')
    .option('--yes', 'skip the token confirmation')
    .action(action((io, global, options) => generateCommand(options as never, global, io)));

  program
    .command('changes')
    .description('what changed in the stages since your last review')
    .summary('What changed since your last review')
    .option('--workflow <id>', 'a part (workflow) id')
    .option('--all', 'every change, not only since the review')
    .option('--limit <n>', 'at most this many (1-50, default 10)', positive)
    .action(action((io, global, options) => changesCommand(options as never, global, io)));

  // Help only: main.ts runs `yamori hook` and `yamori hook install` itself.
  const hook = program
    .command('hook')
    .description("Yamori inside Claude Code's and Codex's own loop (what their hooks run; reads JSON on stdin)")
    .action(
      action(async () => {
        const { hookCommand } = await import('./hook.ts');
        return hookCommand();
      }),
    );
  hook
    .command('install')
    .description("add Yamori's grep and read hooks to Claude Code or Codex")
    .summary("Add Yamori's grep and read hooks")
    .argument('<agent>', 'claude or codex')
    .option('--events <list>', 'grep, read, edit (default: all three)')
    .option('--print', 'show the entries, change nothing')
    .option('--remove', 'take Yamori’s hooks out')
    .option('--history', 'Yamori history’s hooks instead (Claude Code: PostToolUse on edits and Bash, and Stop)')
    .action(
      action(
        async (
          _io,
          _global,
          agent: string,
          options: { events?: string; print?: boolean; remove?: boolean; history?: boolean },
        ) => {
          const { hookInstallCommand } = await import('./hook-install.ts');
          return hookInstallCommand([
            agent,
            ...(options.events ? ['--events', options.events] : []),
            ...(options.print ? ['--print'] : []),
            ...(options.remove ? ['--remove'] : []),
            ...(options.history ? ['--history'] : []),
          ]);
        },
      ),
    );
  hook
    .command('history')
    .description('a Yamori history snapshot from a Claude Code hook (PostToolUse or Stop JSON on stdin)')
    .action(
      action(async () => {
        const { historyHookCommand } = await import('../history/hook.ts');
        return historyHookCommand();
      }),
    );

  // Help only: main.ts runs `yamori find` itself, before the command line loads.
  program
    .command('find')
    .description('where or how something works: the functions, their code, callers and callees')
    .summary('Find where or how something works')
    .argument('<query...>', 'a question or a name, such as "where is the loss computed" or get_lr')
    .option('--also <query>', 'one more query in the same answer (up to two)')
    .option('--limit <n>', 'at most this many hits (1-10, default 5)', positive)
    .option('--brief', 'locations and signatures, no code')
    .action(
      action(async (_io, global, query: string[], options: { also?: string; limit?: number; brief?: boolean }) => {
        const { findCommand } = await import('./find.ts');
        return findCommand([
          ...query,
          ...(options.also ? ['--also', options.also] : []),
          ...(options.limit ? ['--limit', String(options.limit)] : []),
          ...(options.brief ? ['--brief'] : []),
          ...(global.json ? ['--json'] : []),
          ...(global.root ? ['--root', global.root] : []),
        ]);
      }),
    );

  program
    .command('serve')
    .description('serve the map in your browser, on this machine (until Ctrl-C)')
    .summary('Serve the map here (until Ctrl-C)')
    .argument('[folder]', 'the project folder (default: --root, or the current folder)')
    .option('--port <n>', 'the first port to try (default 4820)', positive)
    .addOption(new Option('--theme <theme>', 'the page colors').choices(['dark', 'light', 'hc']))
    .option('--editor <command>', 'open code links with this editor command, such as code or cursor')
    .option('--open', 'open it in your browser too')
    .option('--no-agents', "don't read this folder's Claude Code and Codex logs for the map")
    .action(
      action((io, global, folder: string | undefined, options) => serveCommand(folder, options as never, global, io)),
    );

  program
    .command('open')
    .description(
      "open the project's map in your browser: the one an agent's session or yamori serve already serves, else serve it here",
    )
    .summary('Open the map in your browser')
    .argument('[folder]', 'the project folder (default: --root, or the project you are in)')
    .option('--no-agents', "don't read this folder's Claude Code and Codex logs for the map (when it starts here)")
    .action(
      action((io, global, folder: string | undefined, options) =>
        openCommand(folder, global, io, options as { agents?: boolean }),
      ),
    );

  const mcp = program
    .command('mcp')
    .description("run Yamori's MCP server on stdio (what agents start)")
    .summary('Run the MCP server (agents start it)')
    .addOption(
      new Option('--tools <profile>', 'which tools agents see').choices(['lean', 'editor', 'all']).default('lean'),
    )
    .option('--log-file [path]', 'also log to a file (default ~/.yamori/logs/yamori.log)')
    .allowUnknownOption()
    .action(async (options: { tools: string; logFile?: string | boolean }, command: Command) => {
      const global = command.optsWithGlobals() as GlobalOptions;
      const { main } = await import('../mcp/main.ts');
      await main([
        '--tools',
        options.tools,
        ...(global.root ? ['--root', global.root] : []),
        ...(options.logFile === true ? ['--log-file'] : options.logFile ? ['--log-file', options.logFile] : []),
      ]);
    });
  mcp
    .command('install')
    .description('connect Claude Code, Codex or Cursor to Yamori')
    .summary('Connect Claude Code, Codex or Cursor')
    .argument('<agent>', 'claude, codex or cursor')
    .option('--print', 'show the command or config; change nothing')
    .addOption(new Option('--scope <scope>', 'Claude Code: for you, or for this project').choices(['user', 'project']))
    .option('--remove', 'unregister it instead')
    .option('--no-hooks', 'Claude Code and Codex: register the server only, without the grep and read hooks')
    .action(action((io, _global, agent: string, options) => installCommand(agent, options as never, io)));

  const config = program.command('config').description('read or change your settings in ~/.yamori/config.json');
  config
    .command('get')
    .description('print one setting, or all of them')
    .summary('Print one setting, or all of them')
    .argument('[key]', 'such as provider, model, effort or providerPaths.claude')
    .action(action(async (io, _global, key: string | undefined) => configGet(key, io)));
  config
    .command('set')
    .description('change a setting (no value resets it)')
    .summary('Change a setting')
    .argument('<key>', 'such as provider, model, effort or providerPaths.claude')
    .argument('[value]', 'the new value')
    .action(action(async (io, _global, key: string, value: string | undefined) => configSet(key, value, io)));
  config
    .command('path')
    .description("print the config file's path")
    .summary("Print the config file's path")
    .action(action(async (io) => configPath(io)));

  const watch = program.command('watch').description("the local agent's runtime and model");
  watch
    .command('status')
    .description("the local agent's runtime and model, and whether it can work now")
    .summary("Show the local agent's runtime and model")
    .option('--model <name>', WATCH_MODELS)
    .option('--endpoint <url>', 'auto (default) or a server on this machine')
    .action(action((io, _global, options) => watchStatus(options as never, io)));
  watch
    .command('setup')
    .description('download and set up the local runtime and model')
    .summary('Download the local runtime and model')
    .option('--model <name>', WATCH_MODELS)
    .option('--endpoint <url>', 'auto (default) or a server on this machine')
    .option('--yes', 'agree to the download without asking')
    .action(action((io, _global, options) => watchSetup(options as never, io)));

  program
    .command('doctor')
    .description("check Node, SQLite, your AI CLIs and this project's map")
    .summary("Check your setup and this project's map")
    .action(action((io, global) => doctorCommand(global, io)));

  return program;
}

// Parses argv (without node and the script) and runs one command. Resolves to the exit
// code; the MCP server resolves once it is serving.
export async function runCli(argv: string[], streams: Streams): Promise<number> {
  let code: number = EXIT.ok;
  const program = buildProgram(
    streams,
    (value) => {
      code = value;
    },
    argv,
  );
  try {
    if (!argv.length) {
      program.outputHelp();
      return EXIT.usage;
    }
    await program.parseAsync(argv, { from: 'user' });
    return code;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (
        error.code === 'commander.helpDisplayed' ||
        error.code === 'commander.version' ||
        error.code === 'commander.help'
      )
        return EXIT.ok;
      // Which page helps: the command typed, as far as it is a command.
      const words: string[] = [];
      let at: Command | undefined = program;
      for (const word of argv) {
        if (word.startsWith('-')) continue;
        const next: Command | undefined = at?.commands.find((command) => command.name() === word);
        if (!next) break;
        words.push(word);
        at = next;
      }
      const s = streamStyle('stderr', argv, streams);
      streams.stderr.write(s.dim(`  Run ${['yamori', ...words, '--help'].join(' ')} for usage.\n`));
      return EXIT.usage;
    }
    const failure = asCliError(error);
    const json = argv.includes('--json');
    if (json)
      streams.stdout.write(
        `${JSON.stringify(
          ErrorOutput.parse({
            error: failure.code,
            message: failure.message,
            ...(failure.hint ? { hint: failure.hint } : {}),
          }),
          null,
          2,
        )}\n`,
      );
    else streams.stderr.write(formatFailure(failure.message, failure.hint, streamStyle('stderr', argv, streams)));
    if (process.env.YAMORI_LOG === 'debug' && error instanceof Error && error.stack)
      streams.stderr.write(`${error.stack}\n`);
    return failure.exitCode;
  }
}
