// Names and fixed values shared by Yamori's modules (the VS Code-only ones are
// in the extension's constants.js). Changing one changes
// where Yamori reads or writes, so keep them stable across versions.

// Files in a project's store (Yamori's global storage, one folder per project).
const STORE_FILES = {
  view: 'view.json', // what the founder has open, for the agent's get_view
  show: 'show.json', // what the agent asked Yamori to bring into view
  plan: 'plan.json',
  graph: 'graph.json',
  notes: 'notes.json',
  explanations: 'explanations.json'
};
// Store files the open project map reloads when another process writes them.
const RELOADED_STORE_FILES = [STORE_FILES.explanations, STORE_FILES.graph, STORE_FILES.notes, STORE_FILES.plan];

// The folder Yamori keeps inside a project, and what lives there.
const PROJECT_DIR = '.yamori';
const PROJECT_FILES = {
  db: 'yamori.db',
  agentDone: 'agent-done', // touched by the agent's done tool; the map refreshes once
  notes: 'notes'
};

// Yamori's MCP server, as registered with Claude Code and Codex.
const MCP_SERVER_NAME = 'yamori';
// Files Yamori reads as source, folders it never scans, and the largest
// source it sends to a model in one request.
const SOURCE_GLOB = '**/*.{ipynb,py,js,jsx,ts,tsx,mjs,cjs,go,rs,java,kt,scala,cs,c,cpp,cc,h,hpp,rb,php,swift,dart,r,R,sh,bash,lua,pl,sql,vue,svelte,md,mdx,txt,rst,json,yaml,yml,toml,ini,cfg}';
const EXCLUDED_DIRS = ['node_modules', '.git', '.venv', 'venv', 'env', 'dist', 'build', 'out', 'vendor', '.next', 'coverage', '__pycache__'];
const EXCLUDED_GLOB = '**/{' + EXCLUDED_DIRS.join(',') + '}/**';
// A changed path inside an excluded folder or Yamori's own folder never changes a map.
const IGNORED_CHANGE = new RegExp('[\\\\/](' + [...EXCLUDED_DIRS, '.yamori'].map(dir => dir.replace(/\./g, '\\.')).join('|') + ')[\\\\/]');
const MAX_SOURCE_BYTES = 120000;

export { SOURCE_GLOB, EXCLUDED_DIRS, EXCLUDED_GLOB, IGNORED_CHANGE, MAX_SOURCE_BYTES, STORE_FILES, RELOADED_STORE_FILES, PROJECT_DIR, PROJECT_FILES, MCP_SERVER_NAME };
