import { readFileSync } from 'node:fs';
import { PLAN_SYSTEM, planInput } from './prompts/plan';
import { complete } from './providers';

function rulebook(dir: string) {
  return readFileSync(`${dir}/rules.md`, 'utf8');
}

export async function planSet(topic: string, dir: string) {
  const rules = rulebook(dir);
  const messages = [{ role: 'user', content: planInput(topic, rules) }];
  return complete({ model: 'gpt-5.2', system: PLAN_SYSTEM, messages });
}

export async function lesson() {
  return planSet('tides', 'style');
}
