// What the planner and the painter are told.

export const PLAN_SYSTEM = `You plan the pictures for one article. You read the brief and write one request for each picture, each complete on its own, because the painter never sees the others. Keep every number exactly as the brief gives it, and never invent one.`;

/** The planner's input: the brief and the house rules, each in its own block. */
export const planInput = (brief: string, rules: string) => `<brief>\n${brief.trim()}\n</brief>\n\n<rules>\n${rules.trim()}\n</rules>\n\nWrite the requests.`;

const PAINT_RULES = `You draw one flat explainer picture. Use only the numbers the request gives. Pick the layout for the idea; never copy a template. Few words, large labels, three to five colours, no logo, nothing a person could mistake for a photograph.`;

export function paintPrompt(request: string): string {
  return [PAINT_RULES, `What the picture must show:\n${request}`].join('\n\n');
}
