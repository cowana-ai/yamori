// Writes docs/mcp.md, the MCP tool reference, from the tool definitions themselves (zod
// schemas, descriptions, annotations, budgets), so it can't drift from the server.
// npm run docs:tools            (from the repo root) rewrites it
// npm run docs:tools -- --check fails when it is out of date (CI runs this)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const CORE = path.join(import.meta.dirname, '..');
const OUT = path.join(CORE, '..', '..', 'docs', 'mcp.md');
const require = createRequire(import.meta.url);
const { LEAN } = await import('../src/mcp/tools/index.ts');
const { BUDGETS, CAPS, tokens } = await import('../src/mcp/budgets.ts');
const { EDITOR_TOOLS, LEAN_INSTRUCTIONS } = await import('../src/mcp/profiles.ts');
const { leanInputSchema } = await import('../src/mcp/server.ts');
const { NOTES_PER_HOUR } = await import('../src/mcp/tools/add-note.ts');
const editorTools = require('../src/mcp/editor-tools.cjs');

// What each error code means, for agents and for anyone reading a failed call. Every code
// errors.ts defines must be here.
const ERRORS = {
  no_map: 'The project has no stage map yet. Map it with `yamori stages generate --entry <file>` or the extension.',
  no_stage: 'No stage with that id or name in the part. The hint lists the stages.',
  no_workflow: 'No part (workflow) with that id. The hint lists the parts.',
  ambiguous_workflow: 'The project has several parts; pass `workflow`.',
  not_found: 'A file, symbol or argument was not found or is not valid.',
  outside_root: 'The path is outside the project, or a symlink leads out of it.',
  no_provider: 'No signed-in Claude Code, Codex, Cursor, Grok or Antigravity was found (costly tools only).',
  provider_logged_out: 'The provider CLI is installed but not signed in.',
  rate_limited: '`add_note` or `propose_change` was called too often.',
  declined: 'A costly step was not confirmed.',
  too_large: 'A file or an argument is over its size limit.',
  schema_too_new: 'The project map was written by a newer Yamori; this one reads it but does not write.',
  busy: 'Something else went wrong; try again, and run `yamori doctor` if it repeats.',
  restart_needed:
    "Yamori was updated while this server was running, so it can't load its own files. Restart its MCP server (reconnect it in the agent, or start a new session); retrying won't help.",
  secrets_unavailable: 'A secrets store was needed outside the editor. Yamori stores no keys.',
};
const BUDGET_OF = {
  explain_file: BUDGETS.explainFile,
  find: BUDGETS.find,
  list_stages: BUDGETS.listStages,
  get_stage: BUDGETS.getStage,
  what_changed: BUDGETS.whatChanged,
  add_note: BUDGETS.addNote,
  propose_change: BUDGETS.proposeChange,
  past_sessions: BUDGETS.pastSessions,
  task_brief: BUDGETS.taskBrief,
  review_worktree: BUDGETS.reviewWorktree,
};
const LIMITS = {
  add_note: `At most ${NOTES_PER_HOUR} notes an hour per project; the note is tagged with the agent's name.`,
  propose_change: 'Calls your provider (costly): at most 20 a day per project, 30 seconds apart.',
  past_sessions:
    'At most 5 sessions. Reads .yamori/yamori.db read-only: it never reads an agent log or makes a table; with none indexed it says so. Give at least one of step, file or query.',
  task_brief:
    "Name the worker's worktree by its folder name, branch or path (it may not exist yet), and `files` to make them the whole scope; without files, the scope is where the task's words are found and those stages. Changes no source file: it adds one line to `<git folder>/yamori/worktree-events.jsonl`, shared by every worktree (the last 2,000 are kept).",
  review_worktree:
    'Without `worktree`: the one the server runs in. Compared with the branch it was cut from, else the default branch; `base` overrides. Sessions are those Yamori has read (its map open, or VS Code). It says what changed, never whether to take it. Adds one line to the same log.',
};

function kind(tool) {
  const a = tool.annotations || {};
  if (a.openWorldHint) return 'calls a model';
  if (a.readOnlyHint) return 'read-only, no model call';
  return tool.name === 'add_note'
    ? 'writes to the stage store, no model call'
    : 'changes no source file, no model call';
}
function typeOf(schema) {
  if (schema.enum) return schema.enum.map((value) => `\`${JSON.stringify(value)}\``).join(' \\| ');
  if (schema.type === 'array') return `${typeOf(schema.items || {})}[]`;
  return schema.type || 'any';
}
function limits(schema) {
  const out = [];
  if (schema.minLength !== undefined && schema.minLength > 1) out.push(`at least ${schema.minLength} characters`);
  if (schema.maxLength !== undefined) out.push(`at most ${schema.maxLength} characters`);
  const safe = (n) => Math.abs(n) < Number.MAX_SAFE_INTEGER;
  if (schema.minimum !== undefined && safe(schema.minimum)) out.push(`≥ ${schema.minimum}`);
  if (schema.maximum !== undefined && safe(schema.maximum)) out.push(`≤ ${schema.maximum}`);
  return out.join(', ');
}
const budgetText = (budget) =>
  typeof budget === 'number'
    ? `${budget} tokens`
    : Object.entries(budget)
        .map(([mode, value]) => `${mode} ${value}`)
        .join(', ') + ' tokens';
const fieldsOf = (schema) => {
  const variants = schema.anyOf || schema.oneOf || [schema];
  return [...new Set(variants.flatMap((variant) => Object.keys(variant.properties || {})))];
};

const lines = [];
const out = (text = '') => lines.push(text);
const fullInput = (tool) => tool.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
const fullOutput = (tool) => tool.output['~standard'].jsonSchema.output({ target: 'draft-2020-12' });
const listed = {
  tools: LEAN.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: leanInputSchema(tool),
    annotations: tool.annotations,
  })),
};

out('# Yamori MCP tools');
out();
out('[← Yamori](../README.md) · [Agents](agents.md) · [CLI](cli.md) · [Architecture](architecture.md)');
out();
out('<!-- Generated by `npm run docs:tools` from packages/core/src/mcp. Edit the tool definitions, not this file. -->');
out();
out(
  "`yamori mcp` is Yamori's MCP server on stdio. Every answer is one block of minified JSON with no empty fields, kept under a token budget; a long answer is cut at a whole item and says how many it left out (`more`).",
);
out();
out('```sh');
out('npx -y yamori mcp                    # the lean tools, for any agent');
out('npx -y yamori mcp --tools editor     # what the VS Code extension registers');
out('npx -y yamori mcp --root <dir>       # a project other than the current folder');
out('```');
out();
out(
  'Register it with `yamori mcp install claude|codex|cursor` (`--print` shows the command first). The project is `--root`, else the first folder the agent shares as an MCP root, else the project around the folder the server starts in.',
);
out();
out('## Profiles');
out();
out('| Profile | Tools | For |');
out('|---|---|---|');
out(
  `| \`lean\` (default) | ${LEAN.map((tool) => `\`${tool.name}\``).join(', ')} | Any agent through \`npx yamori mcp\` |`,
);
out(
  `| \`editor\` | The lean tools, plus ${EDITOR_TOOLS.map((name) => `\`${name}\``).join(', ')} | The extension's terminal chat and **Connect agents** |`,
);
out('| `all` | Every tool the server has, under its older names too | Comparisons in the benchmark |');
out();
out(
  `The lean \`tools/list\` is ${tokens(JSON.stringify(listed))} tokens (budget ${BUDGETS.toolsList}); the server's instructions are ${tokens(LEAN_INSTRUCTIONS)} tokens (budget ${BUDGETS.instructions}):`,
);
out();
out(`> ${LEAN_INSTRUCTIONS}`);
out();
out('## Lean tools');
for (const tool of LEAN) {
  const schema = fullInput(tool);
  const required = new Set(schema.required || []);
  out();
  out(`### \`${tool.name}\``);
  out();
  out(tool.description);
  out();
  out(
    `*${kind(tool)}* · answer budget: ${budgetText(BUDGET_OF[tool.name])}${LIMITS[tool.name] ? ` · ${LIMITS[tool.name]}` : ''}`,
  );
  out();
  const properties = Object.entries(schema.properties || {});
  if (properties.length) {
    out('| Argument | Type | Required | Limits |');
    out('|---|---|---|---|');
    for (const [name, property] of properties)
      out(`| \`${name}\` | ${typeOf(property)} | ${required.has(name) ? 'yes' : ''} | ${limits(property)} |`);
    out();
  }
  out(
    `Answer fields: ${fieldsOf(fullOutput(tool))
      .map((field) => `\`${field}\``)
      .join(', ')}.`,
  );
}
out();
out(
  'Caps inside the budgets: ' +
    Object.entries(CAPS)
      .map(([name, value]) => `${name} ${value}`)
      .join(', ') +
    '.',
);
out();
out('## Errors');
out();
out(
  'A failed call answers `isError` with `{"error": code, "message": …, "hint": …}`, at most 80 tokens, with no stack trace and no path outside the project.',
);
out();
out('| Code | Meaning |');
out('|---|---|');
const codes = fs
  .readFileSync(path.join(CORE, 'src', 'errors.ts'), 'utf8')
  .match(/const CODES[^=]*=\s*\[([^\]]*)\]/)[1]
  .match(/'([a-z_]+)'/g)
  .map((code) => code.slice(1, -1));
for (const code of codes) {
  if (!ERRORS[code]) throw new Error(`gen-tool-docs: no description for error code ${code}`);
  out(`| \`${code}\` | ${ERRORS[code]} |`);
}
out();
out('## Editor profile tools');
out();
out(
  'The extension keeps its own tools on top of the lean set. They need the editor (what is open, the Plan canvas) or write pseudocode:',
);
out();
const shapes = editorTools.createServer({ root: CORE });
out('| Tool | What it does |');
out('|---|---|');
for (const name of EDITOR_TOOLS) {
  const tool = shapes.tools.find((item) => item.name === name);
  if (!tool) throw new Error(`gen-tool-docs: the editor profile lists ${name}, which the server doesn't define`);
  out(`| \`${name}\` | ${String(tool.description).replace(/\s+/g, ' ').replace(/\|/g, '\\|')} |`);
}
out();

const text = `${lines.join('\n')}\n`;
if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (current !== text) {
    console.error('docs/mcp.md is out of date. Run: npm run docs:tools');
    process.exit(1);
  }
  console.log('docs/mcp.md is current.');
} else {
  fs.writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(process.cwd(), OUT)}`);
}
