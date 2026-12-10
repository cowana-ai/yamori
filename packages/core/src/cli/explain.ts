// `yamori explain <file>`: the file's pseudocode from the cache. When there is none it
// offers to generate it, which is the one costly step here.
import type { Effort, ProviderId } from '../host/types.ts';
import { explainFile } from '../mcp/tools/explain-file.ts';
import type { Explanation } from '../types.ts';
import {
  CliError,
  confirmTokens,
  EXIT,
  type GlobalOptions,
  type Io,
  type Progress,
  requireConsent,
  usage,
} from './io.ts';
import { withProject } from './project.ts';
import { renderExplanation } from './render.ts';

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
      let working: Progress | undefined;
      try {
        await yamori.explain.generate(file, {
          provider: override,
          confirm: async (estimate) => {
            const yes = await confirmTokens(io, options.yes, provider.displayName)(estimate);
            if (yes) working = io.progress(`Explaining ${found.file} with ${provider.displayName}`);
            return yes;
          },
        });
      } catch (error) {
        working?.fail();
        throw error;
      }
      working?.done(`Explained ${found.file}`);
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
    io.out(renderExplanation(found, detail, io.style));
  });
}
