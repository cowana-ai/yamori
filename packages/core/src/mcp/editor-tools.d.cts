// Declarations for editor-tools.cjs (the editor profile's tools), kept by hand until
// the file is converted to TypeScript (core spec C12).
interface ToolShape {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean };
}
interface ToolReply {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}
interface EditorServer {
  call(name: string, args: Record<string, unknown>): Promise<ToolReply>;
  tools: ToolShape[];
  all: ToolShape[];
  callable: ToolShape[];
  ready(): Promise<void>;
  initialize(clientInfo: { name?: string; version?: string } | undefined): void;
  instructions: string;
  standing: boolean;
  located(): { root: string; dir: string } | undefined;
}
declare function createServer(options: { store?: string; root?: string; log?: string; cache?: string }): EditorServer;
declare function options(argv: string[]): { store?: string; root?: string; log?: string; cache?: string };
declare function agentName(info: { name?: string } | undefined): string;
declare const AGENT_RULES: string;
declare const TOOLS: ToolShape[];
declare const WRITE_TOOLS: ToolShape[];
declare const RESCAN_MS: number;
declare const _exports: {
  createServer: typeof createServer;
  options: typeof options;
  agentName: typeof agentName;
  AGENT_RULES: string;
  TOOLS: ToolShape[];
  WRITE_TOOLS: ToolShape[];
  RESCAN_MS: number;
};
export = _exports;
