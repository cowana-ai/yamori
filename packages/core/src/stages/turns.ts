// Whose turn it is on the one thread the map is served from: a click before everything read in the
// background. Whoever answers a click says so with `answering`; background work asks for its `turn`
// between two small pieces, and waits while a click is being answered or another has just been.

// Pieces of background work shorter than this run on without asking.
const PIECE_MS = 12;
// One click brings a few requests, one after the other: this long after an answer the next may come.
const SETTLE_MS = 120;
// Background work is late, never stuck.
const MOST_MS = 1500;

let answers = 0;
let last = 0;
let since = 0;

export async function answering<T>(work: () => Promise<T>): Promise<T> {
  answers++;
  try {
    return await work();
  } finally {
    answers--;
    last = Date.now();
  }
}

const clicked = () => answers > 0 || Date.now() - last < SETTLE_MS;

/** Between two pieces of background work: lets what has come in be answered first. */
export async function turn(): Promise<void> {
  if (!answers && Date.now() - since < PIECE_MS) return;
  const began = Date.now();
  do await new Promise<void>((resolve) => (clicked() ? setTimeout(resolve, 10) : setImmediate(resolve)));
  while (clicked() && Date.now() - began < MOST_MS);
  since = Date.now();
}

/** Between two pieces of work a click may itself be waiting for: others get in, and it goes on at once. */
export async function pause(): Promise<void> {
  if (Date.now() - since < PIECE_MS) return;
  await new Promise<void>((resolve) => setImmediate(resolve));
  since = Date.now();
}
