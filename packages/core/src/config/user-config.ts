// Per-user, per-project settings that must never come from the project itself:
// which AI provider stage work uses, and where the notes folder is. They live in
// the user's home (~/.yamori/projects/<id>.json, mode 0600), not in the repo, so
// a cloned project cannot choose a program to run or a folder to write to.
// A file rather than VS Code's globalState, because the MCP server runs outside
// VS Code and has to read them too.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { homeDir } from '../paths.ts';

const PROVIDERS = ['claude', 'codex', 'cursor', 'grok', 'antigravity'];
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// ~/.yamori, or $YAMORI_HOME (YAMORI_USER_DIR in tests); see paths.ts.
const userDir = homeDir;
const realRoot = (root: any) => { try { return fs.realpathSync(root); } catch { return path.resolve(root); } };
function projectConfigPath(root: any) {
  const id = crypto.createHash('sha256').update(realRoot(root)).digest('hex').slice(0, 16);
  return path.join(userDir(), 'projects', id + '.json');
}
// {} when missing or unreadable; only known, well-formed values come back.
function readProjectConfig(root: any) {
  let value;
  try { value = JSON.parse(fs.readFileSync(projectConfigPath(root), 'utf8')); } catch { return {}; }
  return clean(value);
}
function clean(value: any) {
  const out: any = {};
  const connection = cleanConnection(value?.connection);
  if (connection) out.connection = connection;
  const pseudocode = cleanPseudocodeSettings(value?.pseudocode);
  if (pseudocode && (pseudocode.provider || pseudocode.speed !== 'default')) out.pseudocode = pseudocode;
  if (typeof value?.vaultDir === 'string' && path.isAbsolute(value.vaultDir)) out.vaultDir = value.vaultDir;
  return out;
}

type PseudocodeSettings = { provider: string; model: string; speed: 'default' | 'fast' | 'main' };

function cleanPseudocodeSettings(value: unknown): PseudocodeSettings | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { provider, model, speed } = value as Record<string, unknown>;
  if (typeof provider !== 'string' || (provider && !PROVIDERS.includes(provider))) return undefined;
  if (typeof model !== 'string' || (model && (!provider || !/^[a-z0-9][\w.:/@+-]{0,99}$/i.test(model)))) return undefined;
  if (speed !== 'default' && speed !== 'fast' && speed !== 'main') return undefined;
  return { provider, model, speed };
}
// A provider Yamori knows, a plain model name and a known effort. Never a program path.
function cleanConnection(value: any) {
  if (!value || !PROVIDERS.includes(value.provider)) return undefined;
  const model = typeof value.model === 'string' && /^[\w.:/@+-]{1,100}$/.test(value.model) ? value.model : '';
  const effort = EFFORTS.includes(value.effort) ? value.effort : null;
  return { provider: value.provider, model, effort };
}
// Merges patch into the file: written to a temp file, then renamed over it.
function writeProjectConfig(root: any, patch: any) {
  const file = projectConfigPath(root), next = clean({ ...readProjectConfig(root), ...patch });
  if (JSON.stringify(next) === JSON.stringify(readProjectConfig(root)) && fs.existsSync(file)) return next;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  fs.writeFileSync(temp, JSON.stringify({ root: realRoot(root), ...next }, null, 2) + '\n', { mode: 0o600 });
  try { fs.chmodSync(temp, 0o600); } catch { /* Windows has no POSIX modes. */ }
  fs.renameSync(temp, file);
  return next;
}

export { projectConfigPath, readProjectConfig, writeProjectConfig, cleanConnection, cleanPseudocodeSettings, PROVIDERS };
