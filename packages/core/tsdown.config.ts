import { defineConfig } from 'tsdown';

// Core's npm build: ESM plus declarations. `index` is the API, `bin` the `yamori`
// command (the MCP server is `yamori mcp`). Dependencies stay external; assets
// (tree-sitter) ship next to dist/ and are found from paths.ts. `parse-worker` is the
// code index's parsing thread (codeindex/pool.ts finds it next to the chunk that starts it);
// `facts-worker` the map's (stages/facts-pool.ts, found the same way).
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    bin: 'src/bin.ts',
    'parse-worker': 'src/codeindex/parse-worker.ts',
    'facts-worker': 'src/stages/facts-worker.ts',
  },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  dts: { entry: ['src/index.ts'] },
  fixedExtension: false,
  outDir: 'dist',
  clean: true,
});
