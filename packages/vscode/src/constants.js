'use strict';
// Names only the VS Code extension uses. Values shared with core (source globs,
// project folders, store files, the MCP server name) are in core's shared/constants.ts.

// Runs the editor's bundled runtime as plain Node.js.
const NODE_RUNTIME_ENV = { ELECTRON_RUN_AS_NODE: '1' };
// The stable launcher written into global storage (see writeLauncher).
const LAUNCHER = { dir: 'bin', script: 'yamori-mcp.js', hook: 'yamori-hook.js', current: 'current.json', cache: 'cache' };
// Preferences from versions that stored them in a file.
const MIGRATION_FILE = 'migration.json';

// The founder's agent session in the VS Code terminal.
const AGENT_SESSION = {
  terminalPrefix: 'Yamori chat · ',
  stateKey: 'agentSession:', // + project URI: the Claude Code session id to resume
  // A new terminal needs time before its prompt accepts text.
  firstPrefillDelayMs: 2500,
  // Enter goes separately so the prompt takes the text as typed, not as a paste.
  submitDelayMs: 150
};

module.exports = { NODE_RUNTIME_ENV, LAUNCHER, MIGRATION_FILE, AGENT_SESSION };
