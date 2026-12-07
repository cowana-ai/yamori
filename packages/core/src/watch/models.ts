// The local agent's models (local agent spec §4.2): an opt-in download under
// ~/.yamori/models/, shown with its size first and checked against its sha256. No
// weights ship with Yamori. A BYO model is any other .gguf already in that folder,
// named without the extension; it is the user's own file, so it is not checked.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../paths.ts';
import { type DownloadAsset, type DownloadOptions, downloadChecked } from './download.ts';

export { ChecksumError } from './download.ts';

export interface CatalogModel extends DownloadAsset {
  id: 'qwen3.5-4b' | 'qwen3-4b' | 'qwen3-8b';
  file: string;
  // Memory the server needs with this model loaded (weights plus context), for the gate.
  memory: number;
  // Chat template switches for models that think by default.
  template?: Record<string, unknown>;
}

const GB = 1e9;
export const MODELS: Record<CatalogModel['id'], CatalogModel> = {
  'qwen3.5-4b': {
    id: 'qwen3.5-4b',
    label: 'Qwen3.5-4B (Q4_K_M)',
    file: 'Qwen3.5-4B-Q4_K_M.gguf',
    url: 'https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF/resolve/8d43d974efc48399cb58957ad49c8b26bf5a109c/Qwen3.5-4B-Q4_K_M.gguf',
    bytes: 3_032_091_584,
    sha256: '217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14',
    memory: 5 * GB,
    template: { enable_thinking: false },
  },
  'qwen3-4b': {
    id: 'qwen3-4b',
    label: 'Qwen3-4B Instruct (Q4_K_M)',
    file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    bytes: 2_497_281_120,
    sha256: '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597',
    memory: 4 * GB,
  },
  'qwen3-8b': {
    id: 'qwen3-8b',
    label: 'Qwen3-8B (Q4_K_M)',
    file: 'Qwen3-8B-Q4_K_M.gguf',
    url: 'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
    bytes: 5_027_783_488,
    sha256: 'd98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785',
    memory: 7 * GB,
    template: { enable_thinking: false },
  },
};
export const DEFAULT_MODEL = 'qwen3.5-4b';

export const modelsDir = (home = homeDir()): string => path.join(home, 'models');
export const catalogModel = (name: string): CatalogModel | undefined =>
  Object.hasOwn(MODELS, name) ? MODELS[name as CatalogModel['id']] : undefined;
export const formatBytes = (bytes: number): string =>
  bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

// A catalog model counts as installed once its download was verified (a .verified file
// beside it records the sum, so the 2.5 GB file is not hashed on every start).
export function installedModel(
  name: string,
  home = homeDir(),
): { path: string; model?: CatalogModel; memory: number } | undefined {
  const dir = modelsDir(home);
  const model = catalogModel(name);
  if (model) {
    const file = path.join(dir, model.file);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    let verified = '';
    try {
      verified = fs.readFileSync(`${file}.verified`, 'utf8').trim();
    } catch {
      /* Not verified yet. */
    }
    return stat?.size === model.bytes && verified === model.sha256
      ? { path: file, model, memory: model.memory }
      : undefined;
  }
  // BYO: a plain name, never a path, matched to a .gguf in the models folder.
  if (!/^[\w.-]+$/.test(name) || name.startsWith('.')) return undefined;
  const file = path.join(dir, name.endsWith('.gguf') ? name : `${name}.gguf`);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() ? { path: file, memory: Math.max(4 * GB, stat.size * 1.6) } : undefined;
}

// Each attempt writes to a private file. Only a verified download becomes visible to the watcher.
export async function downloadModel(
  name: string,
  options: DownloadOptions & { consent: boolean; home?: string; catalog?: CatalogModel },
): Promise<string> {
  const model = options.catalog ?? catalogModel(name);
  if (!model)
    throw new Error(`${name} is not a model Yamori can download. Put your own .gguf in ${modelsDir(options.home)}.`);
  if (options.consent !== true)
    throw new Error(`Downloading ${model.label} (${formatBytes(model.bytes)}) needs your OK first.`);
  const dir = modelsDir(options.home);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, model.file);
  const part = `${target}.${randomUUID()}.part`;
  try {
    await downloadChecked(model, part, options);
    options.signal?.throwIfAborted();
    fs.renameSync(part, target);
    fs.writeFileSync(`${target}.verified`, `${model.sha256}\n`);
    return target;
  } finally {
    fs.rmSync(part, { force: true });
  }
}
