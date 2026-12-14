// `yamori stages [workflow]`, `yamori stages generate` and `yamori changes`: the
// founder's map, read from the project's stage store. --json answers have the MCP
// tools' shapes (list_stages, get_stage, what_changed); text output is the whole view.

import path from 'node:path';
import type { ProviderId } from '../host/types.ts';
import { getStage } from '../mcp/tools/get-stage.ts';
import { listStages } from '../mcp/tools/list-stages.ts';
import { whatChanged } from '../mcp/tools/what-changed.ts';
import type { SystemView, WorkflowView } from '../types.ts';
import { confirmTokens, type GlobalOptions, type Io, type Progress, requireConsent, usage } from './io.ts';
import { withProject } from './project.ts';
import { renderChanges, renderPart, renderStage, renderSystem } from './render.ts';

export interface StagesOptions {
  stage?: string;
  full?: boolean;
  pseudocode?: boolean;
}

export async function stagesCommand(
  workflow: string | undefined,
  options: StagesOptions,
  global: GlobalOptions,
  io: Io,
): Promise<void> {
  const full = !!options.full || !!options.pseudocode;
  if (options.pseudocode && !options.stage) throw usage('--pseudocode goes with --stage <id>.');
  await withProject(global.root, async (yamori, context) => {
    if (options.stage) {
      if (io.json) {
        io.value(
          getStage.output,
          getStage.run(context, {
            stage: options.stage,
            ...(workflow ? { workflow } : {}),
            detail: full ? 'full' : 'brief',
            ...(options.pseudocode ? { pseudocode: true } : {}),
          }),
        );
        return;
      }
      io.out(
        renderStage(
          yamori.stages.get(options.stage, { ...(workflow ? { workflow } : {}), pseudocode: !!options.pseudocode }),
          io.style,
          full,
        ),
      );
      return;
    }
    if (io.json) {
      io.value(
        listStages.output,
        listStages.run(context, { ...(workflow ? { workflow } : {}), detail: full ? 'full' : 'brief' }),
      );
      return;
    }
    const parts = yamori.stages.workflows();
    if (workflow || parts.length === 1)
      io.out(renderPart(yamori.stages.list(workflow || parts[0]?.id) as WorkflowView, io.style, full));
    else io.out(renderSystem(yamori.stages.list() as SystemView, path.basename(context.root), io.style));
  });
}

export interface GenerateOptions {
  entry: string;
  provider?: ProviderId;
  model?: string;
  yes?: boolean;
}

// "src/main.py:run" → file and symbol. A Windows drive letter is not a symbol.
export function parseEntry(entry: string): { file: string; symbol?: string } {
  const match = /^(.+):([A-Za-z_$][\w$.]*)$/.exec(entry.trim());
  if (match?.[1] && match[2] && !/^[A-Za-z]$/.test(match[1])) return { file: match[1], symbol: match[2] };
  return { file: entry.trim() };
}

export async function generateCommand(options: GenerateOptions, global: GlobalOptions, io: Io): Promise<void> {
  const entry = parseEntry(options.entry);
  if (!entry.file) throw usage('--entry needs a file, as in --entry src/main.py:run.');
  requireConsent(io, options.yes, `Mapping ${entry.file}`);
  const override = {
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.model ? { model: options.model } : {}),
  };
  await withProject(global.root, async (yamori, context) => {
    const { provider } = await yamori.providers.resolve(override);
    let working: Progress | undefined;
    const view = await yamori.stages
      .generate(entry, {
        provider: override,
        confirm: async (estimate) => {
          const yes = await confirmTokens(io, options.yes, provider.displayName)(estimate);
          if (yes) working = io.progress(`Mapping ${entry.file} with ${provider.displayName}`);
          return yes;
        },
      })
      .catch((error: unknown) => {
        working?.fail();
        throw error;
      });
    working?.done(`Mapped ${view.workflow.name}`);
    if (io.json) {
      io.value(listStages.output, listStages.run(context, { workflow: view.workflow.id, detail: 'full' }));
      return;
    }
    io.out(renderPart(view, io.style));
  });
}

export interface ChangesOptions {
  workflow?: string;
  all?: boolean;
  limit?: number;
}

export async function changesCommand(options: ChangesOptions, global: GlobalOptions, io: Io): Promise<void> {
  const limit = options.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw usage('--limit is a number from 1 to 50.');
  await withProject(
    global.root,
    async (yamori, context) => {
      if (io.json) {
        io.value(
          whatChanged.output,
          whatChanged.run(context, {
            ...(options.workflow ? { workflow: options.workflow } : {}),
            since: options.all ? 'all' : 'review',
            limit,
          }),
        );
        return;
      }
      const listed = yamori.changes.list({
        ...(options.workflow ? { workflow: options.workflow } : {}),
        since: options.all ? 'all' : 'review',
        limit,
      });
      io.out(renderChanges(listed, io.style, !!options.all));
    },
    { scan: false },
  );
}
