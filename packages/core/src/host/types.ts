// What core needs from whoever runs it: the VS Code extension, the CLI, the MCP
// server. Each host implements these; core never imports an editor API.

export type ProviderId = 'claude' | 'codex' | 'cursor' | 'grok' | 'antigravity';
export type Effort = 'low' | 'medium' | 'high';

export interface UserSettings {
  provider?: ProviderId;
  model?: string;
  effort?: Effort;
  providerPaths?: Partial<Record<ProviderId, string>>;
  obsidianVault?: string;
  sendSource?: 'fallback' | 'never';
  autoUpdate?: boolean;
  // Whether the CLI says when a newer Yamori is out (cli/update-check.ts; default on).
  updateCheck?: boolean;
  // Describe: how many requests write one file at once, and the quick model (auto, or a name).
  parallelRequests?: number;
  fastModel?: string;
}
// Trusted, user-scope settings only: never a value a project folder can set.
export interface Settings {
  get<K extends keyof UserSettings>(key: K): UserSettings[K] | undefined;
}
export interface Secrets {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}
export interface Trust {
  isTrusted(): boolean;
  onDidChange?(listener: (trusted: boolean) => void): { dispose(): void };
}
export interface WatchOptions {
  ignore: RegExp;
  debounceMs?: number;
  recursive?: boolean;
}
export interface WatcherFactory {
  watch(dir: string, opts: WatchOptions, onChange: (paths: string[]) => void): { dispose(): void };
}
export interface Logger {
  debug(msg: string, data?: unknown): void;
  info(msg: string, data?: unknown): void;
  warn(msg: string, data?: unknown): void;
  error(msg: string, data?: unknown): void;
}
// Questions and navigation a screen asks of its editor (the stage map's rename,
// merge and open-note actions). A host without a UI leaves it out.
export interface Ui {
  input(options: { title: string; value?: string; prompt?: string }): Promise<string | undefined>;
  pick<T extends { label: string }>(items: T[], options: { title: string }): Promise<T | undefined>;
  confirm(message: string, action: string): Promise<string | undefined>;
  openFile(file: string, options?: { preview?: boolean; column?: unknown }): Promise<void>;
  openExternal?(url: string): Promise<boolean>;
  revealInOS?(path: string): Promise<void>;
  openSettings?(query: string): Promise<void>;
}
export interface Host {
  settings: Settings;
  secrets?: Secrets;
  trust: Trust;
  watcher: WatcherFactory;
  logger: Logger;
  ui?: Ui;
  notify?: (event: unknown) => void;
}
