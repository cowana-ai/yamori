// The local agent's models (local agent spec §4.2): an opt-in download under
// ~/.yamori/models/, shown with its size first and checked against its sha256. No
// weights ship with Yamori. A BYO model is any other .gguf already in that folder,
// named without the extension; it is the user's own file, so it is not checked.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../paths.ts';

export interface CatalogModel {
  id: 'qwen3-4b' | 'qwen3-8b';
  label: string;
  file: string;
  url: string;
  bytes: number;
  sha256: string;
  // Memory the server needs with this model loaded (weights plus context), for the gate.
  memory: number;
  // Chat template switches the server should pass (Qwen3-8B thinks unless told not to).
  template?: Record<string, unknown>;
}

const GB = 1e9;
export const MODELS: Record<CatalogModel['id'], CatalogModel> = {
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
export const DEFAULT_MODEL = 'qwen3-4b';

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

export class ChecksumError extends Error {
  readonly code = 'checksum';
}

// Downloads a catalog model once the user agreed to its size (consent must be true).
// Streams to <file>.part while hashing; a wrong size or sum deletes the part and throws.
export async function downloadModel(
  name: string,
  options: {
    consent: boolean;
    home?: string;
    fetch?: typeof globalThis.fetch;
    signal?: AbortSignal;
    onProgress?: (received: number, total: number) => void;
    // Tests pass a small entry in place of the catalog's.
    catalog?: CatalogModel;
  },
): Promise<string> {
  const model = options.catalog ?? catalogModel(name);
  if (!model)
    throw new Error(`${name} is not a model Yamori can download. Put your own .gguf in ${modelsDir(options.home)}.`);
  if (options.consent !== true)
    throw new Error(`Downloading ${model.label} (${formatBytes(model.bytes)}) needs your OK first.`);
  const dir = modelsDir(options.home);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, model.file);
  const part = `${target}.part`;
  const response = await (options.fetch ?? globalThis.fetch)(model.url, {
    redirect: 'follow',
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok || !response.body) throw new Error(`The model download failed (HTTP ${response.status}).`);
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part);
  let received = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      received += chunk.length;
      if (!out.write(chunk)) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
      options.onProgress?.(received, model.bytes);
    }
    await new Promise<void>((resolve, reject) =>
      out.end((error?: Error | null) => (error ? reject(error) : resolve())),
    );
  } catch (error) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw error;
  }
  const sum = hash.digest('hex');
  if (received !== model.bytes || sum !== model.sha256) {
    fs.rmSync(part, { force: true });
    throw new ChecksumError(
      `The downloaded ${model.label} did not match its checksum (${formatBytes(received)}, sha256 ${sum.slice(0, 12)}…). Nothing was kept.`,
    );
  }
  fs.renameSync(part, target);
  fs.writeFileSync(`${target}.verified`, `${sum}\n`);
  return target;
}
