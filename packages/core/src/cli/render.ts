// Text output for `yamori stages`, `stages <part>`, `stages --stage`, `explain` and `changes`:
// pure functions from a view to text, styled by a Style (plain when color is off).

import { aiLine } from '../stages/wiring-facts.ts';
import type { Change, Explanation, StageView, SystemView, WorkflowView } from '../types.ts';
import { pad, type Style, visible } from './style.ts';

const INDENT = 2;
const lines = (...parts: (string | false | undefined)[]) =>
  parts.filter((part) => part !== false && part !== undefined);
// Dims each line on its own, so a pager or a wrapped terminal keeps the style per line.
const dimLines = (s: Style, text: string) =>
  text
    .split('\n')
    .map((line) => (line.trim() ? s.dim(line) : line))
    .join('\n');

// Items on as few lines as fit, joined by `sep`, never breaking an item.
function joinWrapped(s: Style, items: string[], sep: string, indent: number): string {
  const out: string[] = [];
  let line = '';
  for (const item of items) {
    const next = line ? `${line}${sep}${item}` : item;
    if (line && indent + (out.length ? 2 : 0) + next.length > s.width) {
      out.push(line);
      line = item;
    } else line = next;
  }
  if (line) out.push(line);
  // A continued line starts with the separator, so it reads as the same list.
  const styledSep = s.dim(sep.trim());
  return out
    .map((row, index) => ' '.repeat(indent) + (index ? `${styledSep} ` : '') + row.split(sep).join(` ${styledSep} `))
    .join('\n');
}

// A script section's "symbol" is a label made from its comment; only real names are shown.
const entryOf = (workflow: { entryFile?: string; entrySymbol?: string }) =>
  workflow.entryFile
    ? `${workflow.entryFile}${workflow.entrySymbol && /^[\w$.]+$/.test(workflow.entrySymbol) ? `:${workflow.entrySymbol}` : ''}`
    : undefined;
// "feeds training data to" → "feeds training data": the arrow says where it goes.
const linkLabel = (label?: string) => (label || 'uses').replace(/\s+(to|into|with|for)$/i, '');

export function renderSystem(view: SystemView, project: string, s: Style): string {
  const names = new Map(view.parts.map((item) => [item.workflow.id, item.workflow.name]));
  const out: string[] = [s.bold(project)];
  if (view.summary) out.push(dimLines(s, s.wrap(view.summary, INDENT)));
  out.push('', s.rule(`Parts (${view.parts.length})`), '');
  for (const item of view.parts) {
    out.push(' '.repeat(INDENT) + s.title(item.workflow.name));
    out.push(' '.repeat(INDENT) + s.dim([item.workflow.id, entryOf(item.workflow)].filter(Boolean).join(' · ')));
    if (item.stageNames.length) out.push(joinWrapped(s, item.stageNames, ' › ', INDENT));
    out.push('');
  }
  if (view.links.length) {
    out.push(s.rule('Links'), '');
    // Grouped by where each link starts, in the order parts are listed.
    const order = new Map(view.parts.map((item, index) => [item.workflow.id, index]));
    const links = [...view.links].sort(
      (a, b) =>
        (order.get(a.from) ?? 99) - (order.get(b.from) ?? 99) || (order.get(a.to) ?? 99) - (order.get(b.to) ?? 99),
    );
    const from = (link: (typeof links)[number]) => names.get(link.from) ?? link.from;
    const arrow = (link: (typeof links)[number]) => `──${linkLabel(link.label)}──▶`;
    const fromWidth = Math.max(...links.map((link) => from(link).length));
    const arrowWidth = Math.max(...links.map((link) => arrow(link).length));
    const fits = INDENT + fromWidth + 2 + arrowWidth + 2 + 12 <= s.width;
    let previous: string | undefined;
    for (const link of links) {
      const source = from(link) === previous ? '' : from(link);
      if (source && previous !== undefined && !fits) out.push('');
      previous = from(link);
      const styledArrow = `${s.dim('──')}${linkLabel(link.label)}${s.dim('──▶')}`;
      const target = names.get(link.to) ?? link.to;
      if (fits)
        out.push(
          `${' '.repeat(INDENT)}${pad(source ? s.bold(source) : '', fromWidth)}  ${pad(styledArrow, arrowWidth)}  ${target}`,
        );
      else {
        if (source) out.push(' '.repeat(INDENT) + s.bold(source));
        out.push(`${' '.repeat(INDENT + 2)}${styledArrow}  ${target}`);
      }
    }
    out.push('');
  }
  out.push(s.dim(`${' '.repeat(INDENT)}yamori stages <part> for details`));
  return out.join('\n');
}

export function renderPart(view: WorkflowView, s: Style, full = false): string {
  const number = String(view.stages.length).length;
  const body = INDENT + number + 2;
  const out: string[] = [s.title(view.workflow.name)];
  out.push(s.dim([view.workflow.id, entryOf(view.workflow)].filter(Boolean).join(' · ')));
  if (view.workflow.summary) out.push(dimLines(s, s.wrap(view.workflow.summary, 0)));
  out.push('', s.rule(`Stages (${view.stages.length})`), '');
  view.stages.forEach((stage, index) => {
    const marks = [
      stage.needsUpdate ? s.warn('needs update') : '',
      stage.pending ? s.warn(`${stage.pending} pending`) : '',
    ].filter(Boolean);
    out.push(
      `${' '.repeat(INDENT)}${s.accent(String(index + 1).padStart(number))}  ${s.bold(stage.name)}  ${s.dim(stage.id)}${marks.length ? `  ${marks.join(s.dim(' · '))}` : ''}`,
    );
    if (stage.gist) out.push(s.wrap(stage.gist, body));
    if (full) {
      if (stage.in || stage.out)
        out.push(
          dimLines(
            s,
            s.rows(
              [
                ['In', stage.in || '–'],
                ['Out', stage.out || '–'],
              ],
              { indent: body, gap: 2, dimLabels: true },
            ),
          ),
        );
      if (stage.files?.length) out.push(dimLines(s, s.wrap(stage.files.join(', '), body)));
    }
    out.push('');
  });
  // The stages end in a blank line already.
  if (view.wiring)
    out.push(
      ...wiringLines(s, [
        ['Called by', view.wiring.calledBy],
        ['Calls', view.wiring.calls],
      ]).slice(1),
      '',
    );
  out.push(s.dim(`${' '.repeat(INDENT)}yamori stages --stage <id> for a stage's steps and notes`));
  return out.join('\n');
}

// How a part or stage is wired, from the code: a ruled section per list that has lines.
function wiringLines(s: Style, lists: [string, string[]][]): string[] {
  const out: string[] = [];
  for (const [title, list] of lists) {
    if (!list.length) continue;
    out.push('', s.rule(`${title} · from the code`), '');
    for (const line of list) out.push(`${' '.repeat(INDENT)}${s.dim('•')} ${s.wrap(line, INDENT + 2, 0)}`);
  }
  return out;
}

export function renderStage(view: StageView, s: Style, full = false): string {
  const out: string[] = [s.title(view.name), s.dim(`${view.id} · part ${view.workflowId}`)];
  if (view.gist) out.push(s.wrap(view.gist, 0));
  if (view.in || view.out)
    out.push(
      '',
      s.rows(
        [
          ['In', view.in || '–'],
          ['Out', view.out || '–'],
        ],
        { indent: 0, dimLabels: true },
      ),
    );
  if (view.needsUpdate) out.push(s.warn('The code changed since this stage was mapped.'));
  out.push('', s.rule(`Steps (${view.steps.length})`), '');
  for (const step of view.steps) {
    out.push(
      `${' '.repeat(INDENT)}${s.accent(`${step.file}:${step.lines[0]}–${step.lines[1]}`)}  ${s.bold(step.symbol)}${step.missing ? `  ${s.warn('missing')}` : ''}`,
    );
    if (step.does) out.push(s.wrap(step.does, INDENT + 2));
    if (full && step.pseudocode)
      for (const line of step.pseudocode.split('\n'))
        if (line.trim()) out.push(s.dim(`${' '.repeat(INDENT + 4)}${line}`));
  }
  if (view.wiring)
    out.push(
      ...wiringLines(s, [
        ['Called by', view.wiring.calledBy],
        ['Calls', view.wiring.calls],
        ['Reads', view.wiring.reads],
        ['Writes', view.wiring.writes],
        // The steps above give each call's file; --full gives every path.
        ['AI calls', view.wiring.ai.map((call) => aiLine(call, { brief: !full }))],
      ]),
    );
  if (view.notes.trim()) {
    out.push('', s.rule('Founder notes · rules for edits here'), '');
    for (const line of view.notes.trim().split('\n')) out.push(s.wrap(line, INDENT + 2, INDENT));
  }
  if (view.pendingSummaries.length) {
    out.push('', s.rule(`Pending changes (${view.pendingSummaries.length})`), '');
    for (const summary of view.pendingSummaries)
      out.push(`${' '.repeat(INDENT)}${s.warn('•')} ${s.wrap(summary, INDENT + 2, 0)}`);
  }
  return out.join('\n');
}

// One pseudocode line: its card keyword dimmed, checks colored, the L-mark dimmed after
// two spaces (on the last line when it fits, else on a line of its own).
function styleStep(s: Style, text: string, indent: number): string {
  const mark = /\s\(L(\d+)(?:-(\d+))?\)$/.exec(text);
  const body = mark ? text.slice(0, mark.index) : text;
  const lines = mark ? (mark[2] ? `L${mark[1]}–${mark[2]}` : `L${mark[1]}`) : '';
  const lead = /^\s*/.exec(body)?.[0].length ?? 0;
  const rows = s.wrap(body.trim(), indent + lead + 2, indent + lead).split('\n');
  const styled = rows.map((row, index) =>
    index
      ? row
      : row
          .replace(
            /^(\s*)(PURPOSE:|INPUTS:|RETURNS:|STEPS:|SIDE EFFECTS:|EDGE CASES:|WHY:|SHAPES:|FORMULA:)/,
            (_m, space, key) => space + s.dim(key),
          )
          .replace(/^(\s*)(✓)/, (_m, space, sign) => space + s.good(sign))
          .replace(/^(\s*)(⚠)/, (_m, space, sign) => space + s.warn(sign))
          .replace(/^(\s*)(#.*)$/, (_m, space, comment) => space + s.dim(comment)),
  );
  if (lines) {
    const last = rows.length - 1;
    if ((rows[last] ?? '').length + 2 + lines.length <= s.width) styled[last] = `${styled[last]}  ${s.dim(lines)}`;
    else styled.push(' '.repeat(indent + lead + 2) + s.dim(lines));
  }
  return styled.join('\n');
}

export function renderExplanation(found: Explanation, detail: 'outline' | 'block' | 'full', s: Style): string {
  const out: string[] = [
    s.title(found.file) +
      s.dim(
        [found.language, found.status === 'outdated' ? undefined : found.status]
          .filter(Boolean)
          .map((v) => ` · ${v}`)
          .join(''),
      ),
  ];
  if (found.tokens) out.push(s.dim(`pseudocode ~${found.tokens.pseudocode} tokens · source ~${found.tokens.source}`));
  if (found.status === 'outdated')
    out.push(s.warn('Outdated: the source changed since this was written; check the lines before editing.'));
  if (detail === 'block' && !found.blocks.length) out.push('', 'No block covers that line or symbol.');
  const number = Math.max(...found.blocks.map((block) => String(block.n).length), 1);
  for (const [index, block] of found.blocks.entries()) {
    // An outline is a compact list; blocks with steps get a blank line between them.
    if (block.steps?.length || index === 0) out.push('');
    out.push(
      `${s.accent(`${String(block.n).padStart(number)}.`)} ${s.bold(block.title)}  ${s.dim(`L${block.lines[0]}–${block.lines[1]}`)}`,
    );
    for (const text of block.steps ?? []) out.push(styleStep(s, text, number + 2));
  }
  return out.join('\n');
}

export interface ChangeList {
  workflowId: string;
  since?: string;
  changes: Change[];
  more: number;
}
export function renderChanges(listed: ChangeList, s: Style, all = false): string {
  const since = all
    ? 'all changes'
    : listed.since
      ? `since your review on ${listed.since.slice(0, 10)}`
      : 'not reviewed yet';
  const out: string[] = [s.title('Stage changes') + s.dim(` · ${listed.workflowId} · ${since}`)];
  if (!listed.changes.length) return [...out, '', s.dim(`${' '.repeat(INDENT)}No stage changes.`)].join('\n');
  out.push('');
  const status = (value: Change['status']) =>
    value === 'approved' ? s.good(value) : value === 'rejected' ? s.bad(value) : s.warn(value);
  const idWidth = Math.max(...listed.changes.map((change) => `#${change.id}`.length));
  for (const change of listed.changes) {
    out.push(
      lines(
        `${' '.repeat(INDENT)}${s.dim(`#${change.id}`.padEnd(idWidth))}  ${s.dim(change.at.slice(0, 10))}  ${s.accent(change.stageId)}  ${status(change.status)}${change.by ? s.dim(` · by ${change.by}`) : ''}`,
        s.wrap(change.summary, INDENT + idWidth + 2),
      ).join('\n'),
    );
  }
  if (listed.more) out.push('', s.dim(`${' '.repeat(INDENT)}… ${listed.more} more (--limit, --all)`));
  return out.join('\n');
}

export { visible };
