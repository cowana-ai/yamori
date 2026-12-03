// Worker thread for the code index: parses the files it is sent and posts the rows
// back. Its tree-sitter memory (tens of MB of WebAssembly heap that never shrinks) is
// freed when the pool ends it after a quiet spell.
import { parentPort, workerData } from 'node:worker_threads';
import { newExtractor, parseMany } from './parse.ts';

const extractor = newExtractor(workerData?.assets);
parentPort?.on('message', async (message: { id: number; root: string; rels: string[] }) => {
  try {
    parentPort?.postMessage({ id: message.id, results: await parseMany(message.root, message.rels, extractor) });
  } catch (error) {
    parentPort?.postMessage({ id: message.id, error: String((error as Error)?.message ?? error) });
  }
});
