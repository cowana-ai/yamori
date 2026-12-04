// @ts-check

// Other processes' changes reach the open map: an agent's note through its MCP
// server, a decision in the CLI. One openYamori() per project the map shows; its
// events (other processes' commits, about a second apart) post the panel again.

/**
 * @param {{ open: (root: string) => Promise<any>, onEvent: (entry: any, event: any) => void, logger?: { warn(msg: string, data?: unknown): void } }} options
 */
function createLiveMap({ open, onEvent, logger }) {
  /** @type {Map<string, { yamori?: any, subscription?: { dispose(): void }, closed?: boolean }>} */
  const live = new Map();
  return {
    /** @param {any} entry */
    async follow(entry) {
      const root = entry?.root?.fsPath;
      if (!root || live.has(root)) return;
      const slot = {};
      live.set(root, slot);
      try {
        const yamori = await open(root);
        if (slot.closed) return void (await yamori.close());
        slot.yamori = yamori;
        slot.subscription = yamori.events.subscribe((/** @type {any} */ event) => onEvent(entry, event));
      } catch (error) {
        live.delete(root);
        logger?.warn(
          'Yamori could not follow changes from agents for this project',
          /** @type {Error} */ (error)?.message,
        );
      }
    },
    dispose() {
      for (const slot of live.values()) {
        slot.closed = true;
        slot.subscription?.dispose();
        void slot.yamori?.close();
      }
      live.clear();
    },
  };
}

module.exports = { createLiveMap };
