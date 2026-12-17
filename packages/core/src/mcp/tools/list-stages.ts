import * as z from 'zod/v4';
import { mapAddress } from '../../host/single.ts';
import { capped } from '../../stages/wiring-facts.ts';
import type { SystemView, WorkflowView } from '../../types.ts';
import { BUDGETS, CAPS, fit, less } from '../budgets.ts';
import { defineTool, WORKFLOW } from '../tool.ts';

const STAGE = z.object({
  id: z.string(),
  name: z.string(),
  gist: z.string().optional(),
  needsUpdate: z.boolean().optional(),
  in: z.string().optional(),
  out: z.string().optional(),
  files: z.array(z.string()).optional(),
  pinned: z.boolean().optional(),
  pending: z.number().optional(),
});

export const listStages = defineTool({
  name: 'list_stages',
  description: "The founder's map: all parts, or one part's stages in order with one-line gists.",
  input: z.strictObject({ workflow: WORKFLOW, detail: z.enum(['brief', 'full']).optional() }),
  output: z.union([
    z.object({
      workflow: z.string(),
      part: z.string(),
      does: z.string().optional(),
      stages: z.array(STAGE).optional(),
      more: z.number().optional(),
      notes: z.string().optional(),
      // From the code, no model: the parts calling into this one and the parts it calls.
      wiring: z.object({ calledBy: z.array(z.string()).optional(), calls: z.array(z.string()).optional() }).optional(),
      map: z.string().optional(),
    }),
    z.object({
      system: z.string().optional(),
      notes: z.string().optional(),
      parts: z
        .array(
          z.object({
            workflow: z.string(),
            part: z.string(),
            does: z.string().optional(),
            stages: z.array(z.string()).optional(),
          }),
        )
        .optional(),
      links: z.array(z.string()).optional(),
      more: z.number().optional(),
      map: z.string().optional(),
    }),
  ]),
  annotations: { readOnlyHint: true },
  run({ yamori, root }, args) {
    const full = args.detail === 'full';
    // Where the person can see this map in the browser (an open map host), for the agent to
    // give them when they want to look.
    const map = mapAddress(root);
    const parts = yamori.stages.workflows();
    if (args.workflow || parts.length === 1) {
      const view = yamori.stages.list(args.workflow || parts[0]?.id) as WorkflowView;
      const stages = view.stages
        .slice(0, CAPS.stages)
        .map((stage) =>
          full
            ? stage
            : { id: stage.id, name: stage.name, gist: stage.gist, ...(stage.needsUpdate ? { needsUpdate: true } : {}) },
        );
      const answer = {
        workflow: view.workflow.id,
        part: view.workflow.name,
        does: view.workflow.summary,
        stages,
        more: view.stages.length - stages.length,
        ...(view.wiring
          ? {
              wiring: {
                calledBy: capped(view.wiring.calledBy, full ? CAPS.wiringFull : CAPS.wiringBrief),
                calls: capped(view.wiring.calls, full ? CAPS.wiringFull : CAPS.wiringBrief),
              },
            }
          : {}),
        ...(map ? { map } : {}),
      };
      return fit(answer, full ? BUDGETS.listStages.full : BUDGETS.listStages.brief, (value) => {
        if (value.wiring && (less(value.wiring.calledBy, 2) || less(value.wiring.calls, 2))) return true;
        if (value.stages.length <= 1) return false;
        value.stages.pop();
        value.more++;
        return true;
      });
    }
    const system = yamori.stages.list() as SystemView;
    const names = new Map(system.parts.map((item) => [item.workflow.id, item.workflow.name]));
    const shown = system.parts.slice(0, CAPS.parts).map((item) => ({
      workflow: item.workflow.id,
      part: item.workflow.name,
      ...(full ? { does: item.workflow.summary } : {}),
      stages: item.stageNames,
    }));
    const answer = {
      system: system.summary,
      ...(full ? { notes: system.notes } : {}),
      parts: shown,
      // A call seen in the code reads "A → B: calls tool x"; a model's link "A hands leads to B".
      links: system.links.map((link) =>
        link.found
          ? `${names.get(link.from) ?? link.from} → ${names.get(link.to) ?? link.to}: ${link.label}`
          : `${names.get(link.from) ?? link.from} ${link.label || 'uses'} ${names.get(link.to) ?? link.to}`,
      ),
      more: system.parts.length - shown.length,
      ...(map ? { map } : {}),
    };
    return fit(answer, full ? BUDGETS.listStages.full : BUDGETS.listStages.brief, (value) => {
      // A part already cut ends in "+N more": cut the next one, not the same one again.
      const long = value.parts.find(
        (item) => item.stages.length > 3 && !/^\+\d+ more$/.test(item.stages[item.stages.length - 1] ?? ''),
      );
      if (long) {
        long.stages = [...long.stages.slice(0, 3), `+${long.stages.length - 3} more`];
        return true;
      }
      // Then links down to six, each part's stages to a count, links to three; only then a
      // part goes: an agent needs every part's id to ask for its stages.
      if (less(value.links, 6)) return true;
      const named = value.parts.findLast((item) => item.stages.length > 1);
      if (named) {
        const count = named.stages.reduce((sum, name) => sum + (Number(/^\+(\d+) more$/.exec(name)?.[1]) || 1), 0);
        named.stages = [`${count} stages`];
        return true;
      }
      if (less(value.links, 3)) return true;
      if (value.parts.length <= 1) return false;
      value.parts.pop();
      value.more++;
      return true;
    });
  },
});
