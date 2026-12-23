// The one place that talks to the model API.
export async function complete(opts: { model: string; system?: string; messages?: string[]; prompt?: string; json?: boolean }): Promise<string> {
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', body: JSON.stringify(opts) });
  return res.text();
}
