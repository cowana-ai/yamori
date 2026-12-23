const LABELS: Record<string, string> = { pass: 'passed', fail: 'failed' };

export function verdictLabel(verdict: string) {
  return LABELS[verdict] ?? 'reviewed';
}

export function stageWriter(stage: string) {
  return stage === 'visuals' ? 'artist' : 'writer';
}

export async function loadAll(ids: string[]) {
  return Promise.all(ids.map((id) => fetchOne(id)));
}

async function fetchOne(id: string) {
  return { id };
}

export function size(text: string) {
  if (text.length > 0) {
    return text.length;
  }
  return 0;
}

export function budget(words: number) {
  if (words > 300) {
    throw new Error('The section runs over its budget');
  }
  return words;
}
