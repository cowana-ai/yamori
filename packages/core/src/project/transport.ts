// Yamori's own requests to an agent CLI (the chat panel, planning): its instructions and the
// conversation so far, with the person's request at the end as `CURRENT USER REQUEST: "…"`.
// Only that request is what the person asked; the rest is transport. Read by chat import
// (sessions.ts) and by the agent-log reader (agentwatch/normalize.ts), which would otherwise
// show the instructions as what the person asked.
export function isTransportPrompt(text: unknown): boolean {
  return (
    typeof text === 'string' &&
    (text.includes('PROJECT CONVERSATION (history is context') ||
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
