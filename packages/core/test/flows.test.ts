// How each function builds its values (stages/flows.ts): parameters, assignments (and what is
// added later), returns and calls, as small summaries of the code. Python and JS/TS.
import assert from 'node:assert/strict';
import test from 'node:test';
import project from '../src/project/graph.cjs';
import { type Expr, type FnFlow, flowsIn } from '../src/stages/flows.ts';

const indexer = new project.Indexer();
async function flows(grammar: string, code: string): Promise<FnFlow[]> {
  const { parser } = await indexer.language(grammar);
  const tree = parser.parse(code);
  try {
    return flowsIn(tree.rootNode, grammar === 'python' ? 'py' : 'js');
  } finally {
    tree.delete?.();
  }
}
// An expression in a few words, to compare: text"…"(parts), call f(args), {k: v}, [items], a|b, name, obj.k, each(x).
function say(expr: Expr | undefined): string {
  if (!expr) return '-';
  switch (expr.k) {
    case 'text':
      return `"${expr.text}"${expr.parts.length ? `(${expr.parts.map(say).join(', ')})` : ''}`;
    case 'call':
      return `${expr.callee}(${[...expr.args.map(say), ...Object.entries(expr.kw).map(([key, value]) => `${key}=${say(value)}`)].join(', ')})`;
    case 'dict':
      return `{${[...expr.entries.map((entry) => `${entry.key}: ${say(entry.value)}`), ...expr.spread.map((one) => `**${say(one)}`)].join(', ')}}`;
    case 'list':
      return `[${expr.items.map(say).join(', ')}]`;
    case 'merge':
      return expr.parts.map(say).join(' | ');
    case 'pick':
      return expr.parts.map(say).join(' or ');
    case 'ref':
      return expr.name;
    case 'attr':
      return `${say(expr.object)}.${expr.field}`;
    case 'each':
      return `each(${say(expr.of)})`;
    case 'omit':
      return `${say(expr.of)} without ${expr.keys.join(', ')}`;
    default:
      return `\`${expr.code}\``;
  }
}
const assigns = (flow: FnFlow | undefined) =>
  (flow?.assigns || []).map((one) => `${one.name}${one.add ? ' +=' : ' ='} ${say(one.expr)}`);

test('Python: parameters, values assigned and added to, loops, with-as, the text it returns, and its calls with their arguments', async () => {
  const code = [
    'def build(agent: Agent, topic, notes="", *extra, **opts):',
    '    system = f"You write about {topic}. {agent.rules}"',
    '    inputs = {"topic": topic, "notes": notes, **opts}',
    '    inputs["style"] = read_style(agent.style)',
    '    inputs.update(extra_inputs(topic))',
    '    inputs |= defaults',
    '    parts = []',
    '    for name in agent.skills:',
    '        parts.append(skill_block(name))',
    '    with open(path) as handle:',
    '        text = handle.read()',
    '    task = "Write {n} words on {t}".format(n=words, t=topic)',
    '    body = "\\n\\n".join(parts)',
    '    model = settings.model if fast else settings.main',
    '    reply = client.chat(model=model, messages=[{"role": "system", "content": system}, {"role": "user", "content": body}])',
    '    return f"<{tag}>\\n{reply.strip()}\\n</{tag}>"',
    '',
    'def outer(x):',
    '    def inner(y):',
    '        z = y + 1',
    '        return z',
    '    w = inner(x)',
    '    return w',
  ].join('\n');
  const [build, outer, inner] = await flows('python', code);
  assert.deepEqual(build?.params, ['agent', 'topic', 'notes', 'extra', 'opts']);
  assert.deepEqual(assigns(build), [
    'system = "You write about ⟨topic⟩. ⟨rules⟩"(topic, agent.rules)',
    'inputs = {topic: topic, notes: notes, **opts}',
    'inputs += {style: read_style(agent.style)}',
    'inputs += extra_inputs(topic)',
    'inputs += defaults',
    'parts = []',
    'name = each(agent.skills)',
    'parts += [skill_block(name)]',
    'handle = open(path)',
    'text = handle.read()',
    'task = "Write ⟨n⟩ words on ⟨t⟩"(words, topic)',
    'body = ""(parts)',
    'model = settings.model or settings.main',
    'reply = client.chat(model=model, messages=[{role: "system", content: system}, {role: "user", content: body}])',
  ]);
  assert.deepEqual(build?.returns.map(say), ['"<⟨tag⟩>\n⟨reply⟩\n</⟨tag⟩>"(tag, reply.strip(), tag)']);
  assert.ok(
    build?.calls.some((call) => say(call).startsWith('client.chat(model=model')),
    'the AI call and its arguments',
  );
  // A function written inside another has its own flow; the outer one calls it.
  assert.deepEqual(assigns(outer), ['w = inner(x)']);
  assert.deepEqual(outer?.params, ['x']);
  assert.deepEqual(inner?.returns.map(say), ['z']);
  assert.deepEqual(assigns(inner), ['z = y | `1`']);
});

test('JS/TS: patterns in parameters, templates, objects with shorthand and spread, push and Object.assign, this.x, an arrow that is one expression', async () => {
  const code = [
    'export async function makePoster({ structure, style }: Input, count = 3) {',
    '  const system = `You plan ${count} pictures in the ${style.name} look.`;',
    '  const input = { structure, rules: GUIDE, ...extra };',
    '  input.audience = await readFile(audiencePath, "utf8");',
    '  Object.assign(input, defaults);',
    '  const messages = [];',
    '  messages.push({ role: "user", content: planInput(input) });',
    '  const reply = await client.complete({ model: cfg.model, system, messages });',
    '  return reply;',
    '}',
    'class Writer {',
    '  constructor(dir) { this.dir = dir; }',
    '  prompt(name) { return load(this.dir + "/" + name + ".md"); }',
    '}',
    'const block = (tag, text) => `<${tag}>\\n${text.trim()}\\n</${tag}>`;',
  ].join('\n');
  const [makePoster, ctor, prompt, block] = await flows('tsx', code);
  assert.deepEqual(makePoster?.params, ['structure', 'style', 'count']);
  assert.deepEqual(assigns(makePoster), [
    'system = "You plan ⟨count⟩ pictures in the ⟨name⟩ look."(count, style.name)',
    'input = {structure: structure, rules: GUIDE, **extra}',
    'input += {audience: readFile(audiencePath, "utf8")}',
    'input += defaults',
    'messages = []',
    'messages += [{role: "user", content: planInput(input)}]',
    'reply = client.complete({model: cfg.model, system: system, messages: messages})',
  ]);
  assert.deepEqual(makePoster?.returns.map(say), ['reply']);
  assert.deepEqual(assigns(ctor), ['this.dir = dir']);
  assert.deepEqual(prompt?.returns.map(say), ['load("⟨dir⟩/⟨name⟩.md"(this.dir, name))']);
  assert.deepEqual(block?.params, ['tag', 'text']);
  assert.deepEqual(block?.returns.map(say), ['"<⟨tag⟩>\n⟨text⟩\n</⟨tag⟩>"(tag, text.trim(), tag)']);
});

test('Python: a starred name in an unpacking is set too (head, *rest = …)', async () => {
  const [fn] = await flows(
    'python',
    'def tests_for(tests):\n    head, *sections = tests.split("###")\n    return head\n',
  );
  assert.deepEqual(
    fn?.assigns.map((one) => one.name),
    ['head', 'sections'],
  );
});
