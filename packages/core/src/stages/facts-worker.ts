// Worker thread for the map's reads: works out what each file it is sent holds and posts it back.
// facts: the wiring's entry for a file (fileEntry: code facts, logic, file reads and writes);
// extract: the code graph's definitions, uses and imports of a file (Indexer.extract). Its
// tree-sitter memory is freed when the pool ends it after a quiet spell.
import { parentPort } from 'node:worker_threads';
import project from '../project/graph.cjs';
import { fileEntry } from './wiring.ts';

const indexer = new project.Indexer();
type Message = { id: number; kind: 'facts' | 'extract'; items: { file: string; text: string }[] };
parentPort?.on('message', async (message: Message) => {
  try {
    const out = [];
    for (const item of message.items) out.push(message.kind === 'extract' ? await indexer.extract(item.file, item.text) : { file: item.file, ...(await fileEntry(indexer, item.file, item.text)) });
    parentPort?.postMessage({ id: message.id, out });
  } catch (error) {
    parentPort?.postMessage({ id: message.id, error: String((error as Error)?.message ?? error) });
  }
});
