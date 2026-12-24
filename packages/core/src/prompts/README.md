# Prompts

Every instruction Yamori sends to a model or to the founder's terminal agent.

- `<area>/<name>.md` is one prompt (or one reusable piece of one). It is sent
  exactly as written, except that `{{name}}` is replaced by a value the code
  supplies; the file's final newline is not sent.
- `<area>/tools.json` holds MCP tool descriptions, keyed by tool name.
- `index.ts` loads them, from `prompts.gen.ts` (`npm run gen` after an edit): `render(name, values)`, `text(name)`, and
  `descriptions(file)` for tool lists. A missing value throws, so a renamed
  placeholder cannot silently send `{{name}}` to a model.

Areas: `engine` (pseudocode, reviews, plans, flows), `planning` (project chat
and implementation runs), `stages` (Your System mapping and steering),
`reader` (step edits and questions about code), `agent` (the terminal agent
session), `mcp` and `session` (the MCP server's tools and rules).

Changing wording changes what models see; cached pseudocode is keyed by
`PROMPT_FORMAT_VERSION` in `src/engine/engine.cjs`, so bump it for changes that
should regenerate explanations.
