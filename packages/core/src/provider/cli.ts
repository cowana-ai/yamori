// One provider over the engine's CLI functions; claude.ts, codex.ts and cursor.ts
// name it. No behavior of its own: status, models and structured requests are the
// engine's, with the program path from locate.ts.
import engine from '../engine/engine.cjs';
import type { ProviderId } from '../host/types.ts';
import { configuredPath, type LocateOptions, searchSource } from './locate.ts';
import type { Provider, ProviderStatus, StructuredRequest, StructuredResult } from './types.ts';

// What the engine's functions return, as far as a provider reads them.
interface EngineStatus {
  installed: boolean;
  path?: string;
  signedIn?: boolean | null;
  problem?: string;
  detail?: string;
}
interface EngineResult {
  raw: string;
  actualModel?: string;
  usage?: StructuredResult['usage'];
}
type EngineRequest = Parameters<typeof engine.requestStructured>[0];

export function cliProvider(id: ProviderId, options: LocateOptions = {}): Provider {
  const configured = () => configuredPath(id, options);
  return {
    id,
    displayName: engine.PROVIDERS[id],
    async status({ fresh = false } = {}): Promise<ProviderStatus> {
      const where = configured();
      const status = (await engine.providerStatus(id, where.path || '', { fresh })) as unknown as EngineStatus;
      if (!status.installed) return { found: false, loggedIn: false, problem: status.problem || status.detail };
      return {
        found: true,
        path: status.path,
        pathSource: where.source ?? searchSource(status.path || '', options.env),
        loggedIn: status.signedIn === true,
        ...(status.signedIn === true ? {} : { problem: status.problem || 'Not signed in' }),
      };
    },
    async models() {
      const list = (await engine.listModels(id, configured().path || '', undefined)) as {
        id: unknown;
        label?: unknown;
      }[];
      return list.map((item) => ({ id: String(item.id), label: String(item.label || item.id) }));
    },
    async requestStructured(req: StructuredRequest): Promise<StructuredResult> {
      // The engine's generated declarations list every option as required; it takes a subset.
      const options = {
        prompt: req.prompt,
        schema: req.schema,
        provider: id,
        cliPath: configured().path || '',
        model: req.model || '',
        ...(req.effort ? { effort: req.effort } : {}),
        signal: req.signal,
        showPreview: false,
        readRoot: req.cwd,
        ...(req.onText
          ? { onProgress: (progress: { reply?: string }) => progress?.reply && req.onText?.(progress.reply) }
          : {}),
      };
      const result = (await engine.requestStructured(options as unknown as EngineRequest)) as unknown as EngineResult;
      return {
        raw: result.raw,
        ...(result.actualModel ? { actualModel: result.actualModel } : {}),
        ...(result.usage ? { usage: result.usage } : {}),
      };
    },
  };
}
