// `yamori find <question or name>`: the MCP `find` answer on the command line, for
// agents that work in a shell (Codex) or have no MCP server registered. It costs them
// no tool definitions in every request, only the call. Started straight from main.ts
// (not through commander), so a call is one Node start plus a search of the index.
//   yamori find "where is the loss computed" [--also "..."] [--limit n] [--brief]
//     [--json] [--root dir]

import { BUDGETS } from '../mcp/budgets.ts';
import { findTail, fitFind, fitFindAnswer } from '../mcp/tools/find.ts';
import { humanTerminal, renderFindStyled } from './render-find.ts';
import { createStyle } from './style.ts';

export interface FindArgs {
  query: string;
  also: string[];
  limit?: number;
  brief: boolean;
  json: boolean;
  root?: string;
  color: boolean;
}

export function parseFindArgs(argv: string[]): FindArgs {
  const words: string[] = [];
  const also: string[] = [];
  let limit: number | undefined;
  let root: string | undefined;
  let brief = false;
  let json = false;
  let color = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value.`);
      return value;
    };
    if (arg === '--also') also.push(next());
    else if (arg === '--limit') {
      limit = Number(next());
      if (!Number.isInteger(limit) || limit < 1 || limit > 10)
        throw new Error('--limit is a whole number from 1 to 10.');
    } else if (arg === '--root') root = next();
    else if (arg === '--brief') brief = true;
    else if (arg === '--json') json = true;
    else if (arg === '--no-color') color = false;
    else if (arg === '--') {
      words.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}.`);
    else words.push(arg);
  }
  const query = words.join(' ').trim();
  if (!query) throw new Error('Give a question or a name: yamori find "where is the loss computed"');
  return {
    query: query.slice(0, 200),
    also: also.slice(0, 2),
    ...(limit ? { limit } : {}),
    brief,
    json,
    ...(root ? { root } : {}),
    color,
  };
}

export async function findCommand(argv: string[]): Promise<number> {
  let args: FindArgs;
  try {
    args = parseFindArgs(argv);
  } catch (error) {
    process.stderr.write(`yamori find: ${(error as Error).message}\n`);
    return 2;
  }
  // One at a time: CommonJS parts of core can't be required while an import of them runs.
  const { openYamori } = await import('../api.ts');
  const { createNodeHost } = await import('../host/node-host.ts');
  const { findRoot } = await import('./project.ts');
  let root: string;
  try {
    root = await findRoot(args.root);
  } catch (error) {
    process.stderr.write(`yamori find: ${(error as Error).message}\n`);
    return 2;
  }
  const yamori = await openYamori({ root, source: 'cli', host: createNodeHost() });
  try {
    const answer = await yamori.project.find(args.query, {
      limit: args.limit ?? 5,
      code: !args.brief,
      ...(args.also.length ? { also: args.also } : {}),
    });
    const budget = args.brief ? BUDGETS.find.brief : BUDGETS.find.code;
    const stdout = process.stdout as { isTTY?: boolean; columns?: number };
    if (!args.json && humanTerminal(stdout, process.env)) {
      // The same hits, laid out for a person (color unless NO_COLOR or --no-color).
      const style = createStyle({ color: args.color && !process.env.NO_COLOR, columns: stdout.columns });
      process.stdout.write(`${renderFindStyled(fitFindAnswer(answer, budget), args.query, style, args.brief)}\n`);
      return answer.hits.length ? 0 : 3;
    }
    const text = fitFind(answer, budget);
    process.stdout.write(`${args.json ? JSON.stringify(findTail(text)) : text}\n`);
    return answer.hits.length ? 0 : 3;
  } catch (error) {
    process.stderr.write(`yamori find: ${(error as Error).message}\n`);
    return 1;
  } finally {
    await yamori.close();
  }
}
