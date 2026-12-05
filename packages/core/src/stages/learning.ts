// Personal canvas history in this checkout's local map database. Changes to meta
// do not invalidate map layers or trigger mapping work.
type Visit = { part: string; stage: string; title: string; stageName: string; file?: string; symbol?: string; path: string[]; understood: boolean };
type Trail = { version: number; visits: Visit[] };
const slot = 'canvasLearning:v1';

export function learningTrail(db: any): Trail {
  try {
    const state = JSON.parse(db.meta(slot) || 'null');
    if (Number.isSafeInteger(state?.version) && Array.isArray(state.visits)) return state;
  } catch { /* Start fresh if an older record is unreadable. */ }
  return { version: 0, visits: [] };
}

export function recordLearning(db: any, value: any): Trail {
  return db.transaction(() => {
    const state = learningTrail(db);
    if (value.action === 'clear') {
      state.visits = [];
    } else {
      const stage = db.stage(value.part, value.stage);
      if (!stage || !Array.isArray(value.path) || !value.path.length || value.path.length > 32 ||
        !value.path.every((key: unknown) => typeof key === 'string' && key.length <= 2048) ||
        value.path.find((key: string) => key.startsWith('job:')) !== 'job:' + value.part || !value.path.includes('stage:' + value.stage)) return state;
      const step = value.symbol && db.steps(value.part, value.stage).find((row: any) =>
        row.position === value.position && row.file === value.file && row.symbol === value.symbol);
      if ((value.symbol && !step) || (value.action !== 'visit' && !(step && typeof value.understood === 'boolean' && value.action === 'mark'))) return state;
      const previous = state.visits.find(v => v.part === value.part && v.stage === value.stage &&
        v.file === step?.file && v.symbol === step?.symbol && v.path.at(-1) === value.path.at(-1));
      const understood = value.action === 'mark' ? value.understood : previous?.understood || false;
      if (previous && previous === state.visits[0] && previous.understood === understood && JSON.stringify(previous.path) === JSON.stringify(value.path)) return state;
      const entry = { part: value.part, stage: value.stage, stageName: stage.name, file: step?.file, symbol: step?.symbol,
        title: step?.symbol || stage.name, path: value.path, understood };
      let recent = 0;
      state.visits = [entry, ...state.visits.filter(v => v !== previous)].filter(v => v.understood || ++recent <= 60);
    }
    state.version++;
    db.setMeta(slot, JSON.stringify(state));
    return state;
  });
}
