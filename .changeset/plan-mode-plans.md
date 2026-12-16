---
"yamori": patch
"yamori-vscode": patch
---

**A plan from Claude Code's plan mode reaches the map after a `cd`.** The map reads plans from Claude Code's session log, but it only took a plan written while Claude's shell sat in the project's top folder. Once Claude had moved into a subfolder (`cd server/api`), its plan was skipped and never reached the Plan canvas. Plans from any folder inside the project now count, except a git worktree or nested repository inside it, which has a map of its own. This applies in VS Code and in the browser map.

**A Yamori MCP server that an update replaced says to restart it.** After `npm install -g yamori` replaced the package under a running `yamori mcp`, every call failed with "busy … Cannot find module", and `yamori doctor`, which checks the new install, said all was well. Such a call now answers with the new error code `restart_needed`, both versions, and how to restart the server.

**Agents learn that plan-mode plans show by themselves.** The MCP server's instructions, and the editor profile's rules, now say that a plan finished in the agent's own plan mode appears on Yamori's map with no tool call, so an agent no longer looks for a tool to show it. The instructions budget goes from 80 to 100 tokens (95 used).
