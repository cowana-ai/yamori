// `yamori stages [workflow]`, `yamori stages generate` and `yamori changes`: the
// founder's map, read from the project's stage store. --json answers have the MCP
// tools' shapes (list_stages, get_stage, what_changed); text output is the whole view.
import type { ProviderId } from '../host/types.ts';
import { getStage } from '../mcp/tools/get-stage.ts';
import { listStages } from '../mcp/tools/list-stages.ts';
import { whatChanged } from '../mcp/tools/what-changed.ts';
import type { StageView, SystemView, WorkflowView } from '../types.ts';
import { confirmTokens, type GlobalOptions, type Io, requireConsent, usage } from './io.ts';
import { withProject } from './project.ts';

export interface StagesOptions {
  stage?: string;
  full?: boolean;
  pseudocode?: boolean;
}

function printPart(io: Io, view: WorkflowView, full: boolean): void {
  io.out(`${io.bold(view.workflow.name)} ${io.dim(`(${view.workflow.id})`)}`);
  if (view.workflow.summary) io.out(view.workflow.summary);
  io.out('');
  view.stages.forEach((stage, index) => {
    const marks = [stage.needsUpdate ? 'needs update' : '', stage.pending ? `${stage.pending} pending` : '']
      .filter(Boolean)
      .join(', ');
    io.out(
      `${index + 1}. ${io.bold(stage.name)} ${io.dim(`(${stage.id})`)}${stage.gist ? ` — ${stage.gist}` : ''}${marks ? `  [${marks}]` : ''}`,
    );
    if (full) {
      if (stage.in || stage.out) io.out(`   in: ${stage.in || '–'} · out: ${stage.out || '–'}`);
      if (stage.files?.length) io.out(`   ${io.dim(stage.files.join(', '))}`);
    }
  });
}

function printSystem(io: Io, view: SystemView): void {
  if (view.summary) io.out(view.summary);
  const names = new Map(view.parts.map((item) => [item.workflow.id, item.workflow.name]));
  io.out(io.bold('Parts'));
  for (const item of view.parts)
    io.out(`  ${item.workflow.name} ${io.dim(`(${item.workflow.id})`)}: ${item.stageNames.join(' → ')}`);
  if (view.links.length) {
    io.out(io.bold('Links'));
    for (const link of view.links)
      io.out(`  ${names.get(link.from) ?? link.from} ${link.label || 'uses'} ${names.get(link.to) ?? link.to}`);
  }
  io.out(io.dim('Run `yamori stages <part>` for one part’s stages.'));
}

function printStage(io: Io, view: StageView, full: boolean): void {
  io.out(`${io.bold(view.name)} ${io.dim(`(${view.id} · ${view.workflowId})`)}`);
  if (view.gist) io.out(view.gist);
  if (view.in || view.out) io.out(`in: ${view.in || '–'} · out: ${view.out || '–'}`);
  if (view.needsUpdate) io.out('The code changed since this stage was mapped.');
  io.out('');
  io.out(io.bold('Steps'));
  for (const step of view.steps) {
    const where = `${step.file}:${step.lines[0]}–${step.lines[1]}`;
    io.out(
      `  ${io.dim(where)}  ${step.symbol}${step.does ? ` — ${step.does}` : ''}${step.missing ? '  [missing]' : ''}`,
    );
    if (full && step.pseudocode)
      for (const line of step.pseudocode.split('\n')) if (line.trim()) io.out(`      ${line}`);
  }
  if (view.notes.trim()) {
    io.out('');
    io.out(io.bold('Founder notes (rules for edits here)'));
    for (const line of view.notes.trim().split('\n')) io.out(`  ${line}`);
  }
  if (view.pendingSummaries.length) {
    io.out('');
    io.out(io.bold('Pending changes'));
    for (const summary of view.pendingSummaries) io.out(`  - ${summary}`);
  }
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
      printStage(
        io,
        yamori.stages.get(options.stage, { ...(workflow ? { workflow } : {}), pseudocode: !!options.pseudocode }),
        full,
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
      printPart(io, yamori.stages.list(workflow || parts[0]?.id) as WorkflowView, full);
    else printSystem(io, yamori.stages.list() as SystemView);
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
    const view = await yamori.stages.generate(entry, {
      provider: override,
      confirm: async (estimate) => {
        const yes = await confirmTokens(io, options.yes, provider.displayName)(estimate);
        if (yes) io.note(`Mapping ${entry.file} with ${provider.displayName}…`);
        return yes;
      },
    });
    if (io.json) {
      io.value(listStages.output, listStages.run(context, { workflow: view.workflow.id, detail: 'full' }));
      return;
    }
    printPart(io, view, false);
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
      const since = options.all ? '' : listed.since ? ` since the review on ${listed.since.slice(0, 10)}` : '';
      if (!listed.changes.length) {
        io.out(`No stage changes in ${listed.workflowId}${since}.`);
        return;
      }
      io.out(io.bold(`Stage changes in ${listed.workflowId}${since}`));
      for (const change of listed.changes) {
        const tags = [change.status, change.by ? `by ${change.by}` : ''].filter(Boolean).join(', ');
        io.out(`  #${change.id} ${io.dim(change.at.slice(0, 10))} ${change.stageId} [${tags}] ${change.summary}`);
      }
      if (listed.more) io.out(io.dim(`  … ${listed.more} more (--limit, --all)`));
    },
    { scan: false },
  );
}
