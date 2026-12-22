// Yamori never holds an API key: a provider is the user's own Claude Code, Codex,
// Cursor, Grok or Antigravity CLI, run the way the engine always has (core spec section 8).
import type { Effort, ProviderId } from '../host/types.ts';

export type { Effort, ProviderId };
export interface ProviderConfig {
  provider: ProviderId;
  model?: string;
  effort?: Effort;
}
export type PathSource = 'env' | 'user-config' | 'editor-setting' | 'path' | 'known-folder';
export interface ProviderStatus {
  found: boolean;
  path?: string;
  pathSource?: PathSource;
  loggedIn: boolean;
  version?: string;
  problem?: string;
}
export interface StructuredRequest {
  prompt: string;
  schema: object;
  cwd: string;
  model?: string;
  effort?: Effort;
  signal?: AbortSignal;
  onText?: (text: string) => void;
  timeoutMs?: number;
}
export interface StructuredResult {
  raw: string;
  actualModel?: string;
  usage?: { input: number; output: number; cached?: number };
}
export interface Provider {
  readonly id: ProviderId;
  readonly displayName: string;
  status(opts?: { fresh?: boolean }): Promise<ProviderStatus>;
  models(): Promise<{ id: string; label: string }[]>;
  requestStructured(req: StructuredRequest): Promise<StructuredResult>;
}
export interface ProviderRegistry {
  get(id: ProviderId): Provider;
  resolve(override?: Partial<ProviderConfig>): Promise<{ provider: Provider; config: ProviderConfig }>;
}
