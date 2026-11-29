// `yamori explain <file>`: the file's pseudocode from the cache. When there is none it
// offers to generate it, which is the one costly step here.
import type { Effort, ProviderId } from '../host/types.ts';
import { explainFile } from '../mcp/tools/explain-file.ts';
import type { Explanation } from '../types.ts';
import { CliError, confirmTokens, EXIT, type GlobalOptions, type Io, requireConsent, usage } from './io.ts';
import { withProject } from './project.ts';

export interface ExplainOptions {
  line?: number;
  symbol?: string;
  outline?: boolean;
  full?: boolean;
  generate?: boolean;
  provider?: ProviderId;
  model?: string;
  effort?: Effort;
  yes?: boolean;
}

type Detail = 'outline' | 'block' | 'full';

export function detailOf(options: ExplainOptions): Detail {
  if (options.outline && options.full) throw usage('Use --outline or --full, not both.');
  if (options.line !== undefined && options.symbol) throw usage('Use --line or --symbol, not both.');
  if (options.outline) return 'outline';
  if (options.line !== undefined || options.symbol) return options.full ? 'full' : 'block';
  return 'full';
}

// " (L4-5)" at the end of a step becomes a dim "L4–5" mark.
function step(io: Io, text: string): string {
  const mark = /\s\(L(\d+)(?:-(\d+))?\)$/.exec(text);
  if (!mark) return text;
  const lines = mark[2] ? `L${mark[1]}–${mark[2]}` : `L${mark[1]}`;
  return `${text.slice(0, mark.index)}  ${io.dim(lines)}`;
}

export function printExplanation(io: Io, found: Explanation, detail: Detail): void {
  const head = [found.file, found.language, found.status === 'outdated' ? 'outdated' : undefined].filter(Boolean);
  const size = found.tokens
    ? io.dim(`  pseudocode ~${found.tokens.pseudocode} tokens, source ~${found.tokens.source}`)
    : '';
  io.out(`${io.bold(head.join(' · '))}${size}`);
  if (found.status === 'outdated') io.out('The source changed since this was written; check the lines before editing.');
  if (detail === 'block' && !found.blocks.length) io.out('No block covers that line or symbol.');
  for (const block of found.blocks) {
    io.out('');
    io.out(`${block.n}. ${io.bold(block.title)}  ${io.dim(`L${block.lines[0]}–${block.lines[1]}`)}`);
    for (const text of block.steps ?? []) io.out(`   ${step(io, text)}`);
  }
}

export async function explainCommand(file: string, options: ExplainOptions, global: GlobalOptions, io: Io) {
  const detail = detailOf(options);
  const query = {
    ...(options.line !== undefined ? { line: options.line } : {}),
    ...(options.symbol ? { symbol: options.symbol } : {}),
    detail,
  };
  await withProject(global.root, async (yamori, context) => {
    let found = await yamori.explain.get(file, query);
    if (found.status === 'missing') {
      if (options.generate === false)
        throw new CliError(
          EXIT.missing,
          'not_found',
          `No Yamori pseudocode for ${found.file} yet.`,
          'Run without --no-generate to generate it (costly), or open it in the Yamori extension.',
        );
      requireConsent(io, options.yes, `Explaining ${found.file}`);
      const override = {
        ...(options.provider ? { provider: options.provider } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.effort ? { effort: options.effort } : {}),
      };
      const { provider } = await yamori.providers.resolve(override);
      await yamori.explain.generate(file, {
        provider: override,
        confirm: async (estimate) => {
          const yes = await confirmTokens(io, options.yes, provider.displayName)(estimate);
          if (yes) io.note(`Explaining ${found.file} with ${provider.displayName}…`);
          return yes;
        },
      });
      found = await yamori.explain.get(file, query);
    }
    if (io.json) {
      io.value(
        explainFile.output,
        await explainFile.run(context, {
          path: file,
          ...(options.line !== undefined ? { line: options.line } : {}),
          ...(options.symbol ? { symbol: options.symbol } : {}),
          detail,
        }),
      );
      return;
    }
    printExplanation(io, found, detail);
  });
}
