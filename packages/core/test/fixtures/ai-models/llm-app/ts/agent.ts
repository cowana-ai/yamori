import fs from 'node:fs';
import path from 'node:path';
import { complete } from './providers';
import { PLAN_SYSTEM, paintPrompt, planInput } from './prompts/plan_prompt';

const cfg = JSON.parse(fs.readFileSync('config.json', 'utf8'));
const STYLE = 'style';

function readRules(): string {
  return fs.readFileSync(path.join(STYLE, 'rules.md'), 'utf8');
}

export async function plan(brief: string, dir: string): Promise<unknown> {
  const rules = readRules();
  const messages = [planInput(brief, rules)];
  const reply = await complete({ model: cfg.planner.model, system: PLAN_SYSTEM, messages, json: true });
  fs.writeFileSync(path.join(dir, `01-plan.prompt.md`), messages.join('\n'));
  return JSON.parse(reply);
}

async function paint(prompt: string): Promise<string> {
  return complete({ model: cfg.image.model, prompt });
}

export async function makePicture(request: string): Promise<string> {
  const full = paintPrompt(request);
  return paint(full);
}

export async function classify(text: string): Promise<string> {
  const system = `You sort one support message into exactly one of four queues: billing, bugs, accounts or other. Reply with the queue name only, lower case, and nothing else at all. When the message fits two queues, pick the one a person would handle first.`;
  return complete({ model: cfg.planner.model, system, messages: [text] });
}

export async function makeAndKeep(request: string, dir: string): Promise<string> {
  const full = paintPrompt(request);
  const picture = await paint(full);
  fs.writeFileSync(path.join(dir, 'visual.json'), JSON.stringify({ prompt: full, picture }));
  return picture;
}
