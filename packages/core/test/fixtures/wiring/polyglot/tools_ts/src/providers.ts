// The one place this program talks to a model API.
const BASE = 'https://openrouter.ai/api/v1';

async function send(path: string, body: unknown) {
  const res = await fetch(BASE + path, { method: 'POST', body: JSON.stringify(body) });
  return res.json();
}
export async function complete(model: string, system: string, text: string) {
  return send('/chat/completions', { model, messages: [{ role: 'system', content: system }, { role: 'user', content: text }] });
}
export async function generateImage(model: string, prompt: string) {
  return send('/images', { model, prompt });
}
export async function listModels() {
  return fetch(BASE + '/models').then(r => r.json());
}
