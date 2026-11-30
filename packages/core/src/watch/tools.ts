// The local agent's tools: the editor profile's own handlers (mcp/editor-tools.cjs),
// called in-process in its read-only mode (a store folder given), never through an MCP
// server. Only the names a task asks for, all reads (READ_ONLY_TOOLS).
import { type AgentTool, assertReadOnly, READ_ONLY_TOOLS, type ReadOnlyTool } from '../ai/local-agent.ts';
import editorTools from '../mcp/editor-tools.cjs';

export interface ToolHost {
  tools(names: readonly ReadOnlyTool[]): AgentTool[];
}

// store: the project's cache folder (graph.json, explanations…); root: the project.
export function inProcessTools({ store, root }: { store: string; root: string }): ToolHost {
  const server = editorTools.createServer({ store, root });
  const specs = new Map(
    server.callable
      .filter((tool: { name: string }) => (READ_ONLY_TOOLS as readonly string[]).includes(tool.name))
      .map((tool: { name: string; description: string; inputSchema: Record<string, unknown> }) => [tool.name, tool]),
  );
  return {
    tools(names) {
      const tools = names.map((name) => {
        const spec = specs.get(name) as
          | { name: string; description: string; inputSchema: Record<string, unknown> }
          | undefined;
        if (!spec) throw new Error(`No read-only tool named ${name}.`);
        return {
          spec: { name, description: String(spec.description).slice(0, 400), parameters: spec.inputSchema },
          async run(args: Record<string, unknown>) {
            const result = await server.call(name, args);
            return { text: String(result?.content?.[0]?.text ?? ''), ...(result?.isError ? { isError: true } : {}) };
          },
        };
      });
      assertReadOnly(tools);
      return tools;
    },
  };
}
