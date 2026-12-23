// A function's own parameters, and its text past them: so a parameter is never taken for a
// function the body hands over (pool.submit(work, …)), whatever its name. Used by the AI
// search (wiring.ts) and the map's catch-up (reconcile.ts). No model, no parser: brackets.
export function splitSignature(body: string): { params: string[]; rest: string } {
  // Past any decorators: the parentheses after def/function/func/fn, else the first ones.
  const keyword = /\b(?:def|function|func|fn)\b/.exec(body);
  const lead = keyword ? keyword.index : body.replace(/^(?:\s*@[^\n]*\n)+/, (text) => ' '.repeat(text.length)).search(/\S/);
  const open = body.indexOf('(', Math.max(0, lead));
  if (open < 0) return { params: [], rest: body };
  let depth = 0;
  for (let end = open; end < body.length; end++) {
    const char = body[end];
    if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') depth--;
    if (depth === 0) {
      const params = [...body.slice(open + 1, end).matchAll(/(?:^|,)\s*(?:\*{1,2}|\.\.\.)?([A-Za-z_$][\w$]*)/g)].map((match) => match[1] as string);
      return { params, rest: body.slice(end + 1) };
    }
  }
  return { params: [], rest: body };
}
