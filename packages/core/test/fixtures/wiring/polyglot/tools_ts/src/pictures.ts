import { complete, generateImage } from './providers.ts';
import { PLAN_SYSTEM } from './plan_prompt.ts';

const cfg = JSON.parse('{}');

export async function planPictures(structure: string) {
  return complete(cfg.planner.model, PLAN_SYSTEM, structure);
}
function artModel() {
  return cfg.art.model;
}
async function drawOne(model: string, prompt: string) {
  return generateImage(model, prompt);
}
export async function drawAll(prompts: string[]) {
  const model = artModel();
  return Promise.all(prompts.map(prompt => drawOne(model, prompt)));
}
