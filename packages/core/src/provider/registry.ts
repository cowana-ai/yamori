// Which provider, model and effort a request uses, highest first (core spec §7):
// the caller's override (a CLI flag) → the per-project user config
// (~/.yamori/projects/<id>.json) → ~/.yamori/config.json → the editor's user
// setting → the first provider that is found and signed in (claude, codex, cursor,
// grok, antigravity). Repo files never take part. Only those five are allowed.

import { PROVIDER_IDS, readGlobalConfig } from '../config/global-config.ts';
import { readProjectConfig } from '../config/user-config.ts';
import type { ProviderId, Settings } from '../host/types.ts';
import { createAntigravityProvider } from './antigravity.ts';
import { createClaudeProvider } from './claude.ts';
import { createCodexProvider } from './codex.ts';
import { createCursorProvider } from './cursor.ts';
import { createGrokProvider } from './grok.ts';
import type { LocateOptions } from './locate.ts';
import type { Provider, ProviderConfig, ProviderRegistry } from './types.ts';

export class NoProviderError extends Error {
  readonly code = 'no_provider';
  readonly hint: string;
  constructor(
    message: string,
    hint = 'Install and sign in to Claude Code, Codex, Cursor, Grok or Antigravity, then run `yamori doctor`.',
  ) {
    super(message);
    this.hint = hint;
  }
}

export interface RegistryOptions extends LocateOptions {
  root?: string;
  editor?: Settings;
  providers?: Partial<Record<ProviderId, Provider>>;
}

const isProvider = (value: unknown): value is ProviderId => PROVIDER_IDS.includes(value as ProviderId);

export function createRegistry(options: RegistryOptions = {}): ProviderRegistry {
  const locate: LocateOptions = {
    ...(options.env ? { env: options.env } : {}),
    ...(options.configFile ? { configFile: options.configFile } : {}),
    editorPath: options.editorPath ?? ((id) => options.editor?.get('providerPaths')?.[id]),
  };
  const made = new Map<ProviderId, Provider>();
  const build: Record<ProviderId, () => Provider> = {
    claude: () => createClaudeProvider(locate),
    codex: () => createCodexProvider(locate),
    cursor: () => createCursorProvider(locate),
    grok: () => createGrokProvider(locate),
    antigravity: () => createAntigravityProvider(locate),
  };
  function get(id: ProviderId): Provider {
    if (!isProvider(id))
      throw new NoProviderError(`Unknown provider: ${String(id)}.`, 'Use claude, codex, cursor, grok or antigravity.');
    let provider = options.providers?.[id] ?? made.get(id);
    if (!provider) {
      provider = build[id]();
      made.set(id, provider);
    }
    return provider;
  }
  async function resolve(override: Partial<ProviderConfig> = {}) {
    const project = options.root ? readProjectConfig(options.root).connection : undefined;
    const global = readGlobalConfig(options.configFile);
    const layers: Partial<ProviderConfig>[] = [
      override,
      project ?? {},
      { provider: global.provider, model: global.model, effort: global.effort } as Partial<ProviderConfig>,
      {
        provider: options.editor?.get('provider'),
        model: options.editor?.get('model'),
        effort: options.editor?.get('effort'),
      } as Partial<ProviderConfig>,
    ];
    if (override.provider !== undefined && !isProvider(override.provider))
      throw new NoProviderError(
        `Unknown provider: ${String(override.provider)}.`,
        'Use claude, codex, cursor, grok or antigravity.',
      );
    // The provider comes from the first layer that names one; model and effort only
    // from layers that agree with it, so a model meant for Codex never reaches Claude.
    const from = layers.find((layer) => isProvider(layer.provider));
    let id = from?.provider as ProviderId | undefined;
    if (!id) {
      for (const candidate of PROVIDER_IDS) {
        const status = await get(candidate).status();
        if (status.found && status.loggedIn) {
          id = candidate;
          break;
        }
      }
    }
    if (!id) throw new NoProviderError('No signed-in Claude Code, Codex, Cursor, Grok or Antigravity was found.');
    const same = layers.filter((layer) => !layer.provider || layer.provider === id);
    const model = same.map((layer) => layer.model).find(Boolean);
    const effort = same.map((layer) => layer.effort).find(Boolean);
    const config: ProviderConfig = { provider: id, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    return { provider: get(id), config };
  }
  return { get, resolve };
}
