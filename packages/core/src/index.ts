// Yamori's public API (core spec §4). Everything else is internal and may change in
// any release; the VS Code extension still reaches some of it through `yamori/internal/*`.
export { openYamori } from './api.ts';
export { type ErrorCode, YamoriError } from './errors.ts';
export type {
  Effort,
  Host,
  Logger,
  ProviderId,
  Secrets,
  Settings,
  Trust,
  UserSettings,
  WatcherFactory,
} from './host/types.ts';
export { VERSION } from './paths.ts';
export type {
  Provider,
  ProviderConfig,
  ProviderRegistry,
  ProviderStatus,
  StructuredRequest,
  StructuredResult,
} from './provider/types.ts';
export type {
  Block,
  Change,
  ChangesApi,
  CodeSpan,
  EventsApi,
  ExplainApi,
  Explanation,
  FindHit,
  NotesApi,
  OpenOptions,
  ProjectApi,
  Proposal,
  StageSummary,
  StagesApi,
  StageView,
  Step,
  SystemView,
  Workflow,
  WorkflowView,
  Yamori,
  YamoriEvent,
} from './types.ts';
