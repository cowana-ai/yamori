import { complete } from './providers';

function parsePlan(reply: string) {
  return { plan: new Map(Object.entries(JSON.parse(reply))), errors: [] as string[] };
}

async function drawOne({ prompt, size }: { prompt: string; size: string }) {
  return complete({ model: 'gpt-image-2', messages: [{ role: 'user', content: `Draw this, ${size}:\n${prompt}` }] });
}

export async function drawAll(topic: string) {
  const reply = await complete({ model: 'gpt-5.2', system: 'You plan pictures.', messages: [{ role: 'user', content: `Plan pictures for ${topic}.` }] });
  const r = parsePlan(reply);
  const plan = r.plan ?? new Map();
  return drawOne({ prompt: plan.get('first'), size: 'wide' });
}
