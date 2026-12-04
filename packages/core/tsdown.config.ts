import { defineConfig } from 'tsdown';

// Core's npm build: ESM plus declarations. `index` is the API, `bin` the `yamori`
// command (the MCP server is `yamori mcp`). Dependencies stay external; assets
// (tree-sitter) ship next to dist/ and are found from paths.ts.
export default defineConfig({
  entry: { index: 'src/index.ts', bin: 'src/bin.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  dts: { entry: ['src/index.ts'] },
  fixedExtension: false,
  outDir: 'dist',
  clean: true,
});
