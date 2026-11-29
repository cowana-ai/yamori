import { defineConfig } from 'tsdown';

// Core's npm build: ESM plus declarations. Entries grow with the CLI (bin.ts) and
// the MCP server (mcp.ts) in later milestones.
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  dts: true,
  fixedExtension: false,
  outDir: 'dist',
  clean: true,
});
