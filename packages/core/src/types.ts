// The shapes of Yamori's public API (core spec §4). Everything not exported from
// index.ts is internal and may change in any release.
import type { Host } from './host/types.ts';
import type { Provider, ProviderConfig, ProviderId, ProviderRegistry } from './provider/types.ts';

export interface OpenOptions {
  // The project folder; resolved with realpath.
  root: string;
  // Default ~/.yamori, or $YAMORI_HOME.
  home?: string;
  // Tree-sitter WASM; default next to the package.
  assetsDir?: string;
  // Defaults to the Node host.
  host?: Partial<Host>;
  // Tests only.
  providers?: Partial<Record<ProviderId | 'stub', Provider>>;
  // Recorded on writes and events.
  source?: 'extension' | 'mcp' | 'cli' | 'serve';
  clock?: () => Date;
}

export interface Yamori {
  readonly root: string;
  readonly project: ProjectApi;
  readonly explain: ExplainApi;
  readonly stages: StagesApi;
  readonly changes: ChangesApi;
  readonly notes: NotesApi;
  readonly providers: ProviderRegistry;
  readonly events: EventsApi;
  close(): Promise<void>;
}

export interface ProjectApi {
  // Tree-sitter, no AI.
  scan(opts?: { signal?: AbortSignal }): Promise<{ files: number; changed: number }>;
  // `also`: up to four more queries answered in the same bundle, duplicates removed.
  find(
    query: string,
    opts?: { limit?: number; code?: boolean; also?: string[] },
  ): Promise<{ hits: FindHit[]; more: number; confidence: 'high' | 'low'; check?: string }>;
  // The same question answered from the map's graph as plain text, each hit headed by its place
  // on the map (internal: task_brief reads it).
  findText?(query: string, opts?: { limit?: number; code?: boolean }): Promise<string>;
  // Inside root only.
  readSource(file: string, range?: { start: number; end: number }): Promise<string>;
  // Files a watcher saw change (absolute or relative to the root): the next find
  // re-checks only these, plus the whole folder once a minute.
  noteChanges?(paths: string[]): void;
  // The outline of a file the code index knows (a path, or the end of one); undefined
  // when none matches.
  outline?(file: string): Promise<Outline | undefined>;
  // The code index, brought up to date (internal: the hooks read it); undefined without
  // node:sqlite.
  codeIndex?(): Promise<import('./codeindex/store.ts').CodeIndex | undefined>;
}

export interface ExplainApi {
  // Never calls a model. Returns what the cache has.
  get(
    file: string,
    opts?: { line?: number; symbol?: string; detail?: 'outline' | 'block' | 'full' },
  ): Promise<Explanation>;
  // Calls the provider; costs tokens. Asks `confirm` with an estimate first.
  generate(
    file: string,
    opts?: {
      provider?: Partial<ProviderConfig>;
      confirm?: (estimateTokens: number) => Promise<boolean>;
      signal?: AbortSignal;
      // text: the reply so far (when it streams); update: the phase and size (parts written in parallel).
      onProgress?: (text: string, update?: { phase?: string; characters?: number }) => void;
    },
  ): Promise<Explanation>;
}

export interface StagesApi {
  workflows(): Workflow[];
  // One part, or all parts.
  list(workflow?: string): WorkflowView | SystemView;
  get(stage: string, opts?: { workflow?: string; pseudocode?: boolean }): StageView;
  generate(
    entry: { file: string; symbol?: string },
    opts?: {
      provider?: Partial<ProviderConfig>;
      confirm?: (estimateTokens: number) => Promise<boolean>;
      signal?: AbortSignal;
    },
  ): Promise<WorkflowView>;
  // Rate limited.
  propose(
    stage: string,
    intent: string,
    opts?: { workflow?: string; provider?: Partial<ProviderConfig> },
  ): Promise<Proposal>;
}

export interface ChangesApi {
  list(opts?: { workflow?: string; since?: 'review' | 'all'; limit?: number }): {
    workflowId: string;
    since?: string;
    changes: Change[];
    more: number;
  };
  decide(id: number, status: 'approved' | 'rejected', why?: string): void;
}

export interface NotesApi {
  add(
    stage: string,
    text: string,
    opts?: { workflow?: string; author?: string },
  ): { stageId: string; stageName: string };
  // Founder notes, plain text.
  forStage(stage: string, opts?: { workflow?: string }): string;
}

export interface EventsApi {
  // Events other processes commit to the project's map, about a second after they land.
  subscribe(listener: (event: YamoriEvent) => void): { dispose(): void };
}
interface EventBase {
  source: string;
  seq: number;
  at?: string;
}
export type YamoriEvent =
  | (EventBase & { kind: 'stages-changed'; workflowId: string; stageIds: string[] })
  | (EventBase & { kind: 'change-added' | 'change-decided'; workflowId: string; changeId: number; stageId?: string })
  | (EventBase & { kind: 'note-added'; workflowId: string; stageId: string })
  | (EventBase & { kind: 'explanation-updated'; file: string });

export interface Workflow {
  id: string;
  name: string;
  summary?: string;
  entryFile: string;
  entrySymbol?: string;
  reviewedAt?: string;
}
export interface StageSummary {
  id: string;
  name: string;
  gist?: string;
  in?: string;
  out?: string;
  files?: string[];
  needsUpdate?: boolean;
  pinned?: boolean;
  pending?: number;
}
// How a part or a stage calls and is called by others, from the code (no model): one line per
// caller or callee, the files read and written, and where a model is asked.
export interface PartWiring {
  calledBy: string[];
  calls: string[];
}
// A step that asks a model: the model and the setting that names it (when the code names
// one), the prompt files, and whether it gets text or a picture back. likely: the setting was
// matched by name, not followed in the code. note: the map's own line on what it asks.
export interface AiCall {
  symbol: string;
  file: string;
  line: number;
  output: 'text' | 'image';
  models: { value: string; key: string; file: string; line: number }[];
  prompts: string[];
  // Files pasted into its message (a list of questions, a profile), as the card's Pasted in.
  inputs?: string[];
  likely?: boolean;
  note?: string;
}
// A step's logic, read from the code (logic.ts): where it asks a model, the rules it decides by
// (choices, tables, limits, checks, retries, runs at the same time), and the calls into functions
// that do more, in the order of its lines.
export interface StepLogic {
  symbol: string;
  marks: { kind: 'ai' | 'ml' | 'rule' | 'call'; text: string; ai?: boolean }[];
}
export interface StageWiring extends PartWiring {
  reads: string[];
  writes: string[];
  ai: AiCall[];
  logic?: StepLogic[];
  // How many AI calls, ML models and rules its steps' code holds, with what it calls.
  logicCounts?: { ai: number; ml: number; rules: number; models?: string[] };
}
export interface WorkflowView {
  workflow: Workflow;
  stages: StageSummary[];
  wiring?: PartWiring;
}
export interface SystemView {
  summary?: string;
  notes?: string;
  parts: { workflow: Workflow; stageNames: string[] }[];
  // found: seen in the code (a call, a request, a run, a file handed over), not told by a model.
  links: { from: string; to: string; label?: string; found?: true }[];
}
export interface Step {
  file: string;
  symbol: string;
  lines: [number, number];
  does?: string;
  depth?: number;
  calledBy?: string;
  behaviors?: string[];
  missing?: boolean;
  pseudocode?: string;
  pseudocodeOutdated?: boolean;
}
export interface StageView extends StageSummary {
  workflowId: string;
  notes: string;
  steps: Step[];
  pendingSummaries: string[];
  wiring?: StageWiring;
}
export interface Change {
  id: number;
  workflowId: string;
  stageId: string;
  at: string;
  summary: string;
  status: 'pending' | 'approved' | 'rejected';
  by?: 'agent' | 'steer' | 'founder' | 'unknown';
  why?: string;
}
export interface Proposal {
  stage: string;
  summary: string;
  steps: { file: string; symbol: string; change: string; lines?: [number, number]; outsideStage?: boolean }[];
  constraints: string[];
  notes: string;
}
export interface Block {
  n: number;
  title: string;
  lines: [number, number];
  steps?: string[];
}
export interface Explanation {
  file: string;
  status: 'current' | 'outdated' | 'missing';
  // On a missing one: how many of the project's files have pseudocode.
  explained?: number;
  language?: string;
  tokens?: { pseudocode: number; source: number };
  blocks: Block[];
  more: number;
}
// Exact lines of one function, method or block, as they are on disk now.
export interface CodeSpan {
  file: string;
  symbol: string;
  lines: [number, number];
  // Numbered lines ("58  text"), with no gaps.
  code: string;
  // The whole unit is shown; otherwise `omitted` is the range left out.
  complete: boolean;
  omitted?: [number, number];
  // 8 hex characters of the unit's text (sha256), to tell whether it changed since.
  sha: string;
  // Sent earlier in this MCP session with the same sha: the code is left out.
  repeat?: boolean;
}
export interface FindHit {
  file: string;
  symbol: string;
  lines: [number, number];
  does?: string;
  part?: string;
  stage?: string;
  // "file:symbol" of each caller.
  callers: string[];
  calls: string[];
  // The top hits only: the unit's lines (see CodeSpan), whole when it fits.
  code?: string;
  complete?: boolean;
  omitted?: [number, number];
  sha?: string;
  // The first line of the unit, for hits shown without code.
  signature?: string;
  // "file:line (caller) | the calling line".
  callerLines?: string[];
  // The callees most related to the query, with their code (the top hit only).
  callees?: CodeSpan[];
  // The file on disk is what the map was built from.
  fresh?: boolean;
  coverage?: { pseudocode: 'current' | 'outdated' | 'none'; steps: boolean };
  score?: number;
  // Sent earlier in this MCP session with the same sha: the code is left out.
  repeat?: boolean;
}
// A file's functions, methods, classes and script sections, in order (find on a path).
export interface Outline {
  file: string;
  lines: number;
  units: { label: string; kind: string; lines: [number, number]; sig: string }[];
}
