// Yamori's own requests to an agent CLI (the chat panel, planning): its instructions and the
// conversation so far, with the person's request at the end as `CURRENT USER REQUEST: "…"`.
// Only that request is what the person asked; the rest is transport. Read by chat import
// (sessions.ts) and by the agent-log reader (agentwatch/normalize.ts), which would otherwise
// show the instructions as what the person asked.
// How what Yamori tells an agent in Orca starts (stages/clash-desk.ts, stages/send-desk.ts): not a
// request typed in its chat.
export const POKE = 'This is Yamori, the map the person is looking at';
// Some agents' logs put a time and a tag before what they were told.
const POKED = new RegExp(`^\\s*(?:<timestamp>[^<]*</timestamp>\\s*)?(?:<user_query>\\s*)?${POKE}`);
export function isTransportPrompt(text: unknown): boolean {
  return (
    typeof text === 'string' &&
    (POKED.test(text) ||
      text.includes('PROJECT CONVERSATION (history is context') ||
      /^(?:The user approved this Yamori plan\.|Answer the current question about this project\.|Continue as the project coding agent\.|Discuss this project using read-only Yamori tools\.|You plan a code change for a person)/.test(
        text.trimStart(),
      ))
  );
}

// The person's request inside one of those prompts, or undefined when it holds none.
export function requestOf(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  const match = /\nCURRENT (?:USER REQUEST|QUESTION):\s*([\s\S]+)$/.exec(text);
  if (!match) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(match[1]!.trim());
  } catch {
    return undefined;
  }
  return typeof value === 'string' && value.trim() && !isTransportPrompt(value) ? value : undefined;
}

// A task one agent gives another through Orca comes after Orca's own instructions to the agent that
// gets it (its command lines, how to report back): the task alone, '' when the text was cut before it
// came, or undefined when this is no such message.
export function taskOf(text: unknown): string | undefined {
  if (typeof text !== 'string' || !/^\s*You are working inside Orca\b/.test(text)) return undefined;
  return /(?:^|\n)=== TASK ===\n([\s\S]*)$/.exec(text)?.[1]?.trim() ?? '';
}
