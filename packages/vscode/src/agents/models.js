'use strict';
// Which model and effort Yamori's own AI requests use (Yamori: Choose Model / Choose Effort).
// The provider is chosen in Yamori: Set Up AI. Dependencies come from extension.js.
module.exports = function modelPickers({ vscode, engine, connectionOptions }) {
  const { PROVIDERS, listModels, listEfforts } = engine;
  const current = context => {
    const provider = context.globalState.get('provider');
    if (!PROVIDERS[provider]) throw new Error('Set up an AI first (Yamori: Set Up AI).');
    return connectionOptions(context.globalState, provider);
  };
  async function chooseModel(context) {
    const { provider, model, effort, cliPath } = current(context), task = new AbortController();
    let failure = '';
    const items = listModels(provider, cliPath, task.signal).catch(error => { failure = error.message; return []; }).then(found => {
      const rows = found.map(item => ({ label: item.label, description: item.id, detail: item.description, id: item.id, effort: item.effort ?? null, picked: item.id === model }));
      if (model && !rows.some(row => row.id === model)) rows.unshift({ label: model, description: 'Current selection', detail: undefined, id: model, effort, picked: true });
      return [{ label: 'Provider default', description: 'Use the CLI default', detail: failure ? 'Model list unavailable. You can still enter a model ID.' : undefined, id: '', effort: 'low', picked: !model }, ...rows, { label: 'Enter model ID…', description: 'A model your account can use', custom: true }];
    });
    let picked;
    try { picked = await vscode.window.showQuickPick(items, { title: 'Yamori · ' + PROVIDERS[provider] + ' model', placeHolder: 'Applies to new requests. Model access depends on your account.', matchOnDescription: true }); }
    finally { task.abort(); }
    if (!picked) return;
    if (picked.custom) {
      const id = await vscode.window.showInputBox({ title: 'Yamori · Model ID', prompt: 'Enter a model supported by your ' + PROVIDERS[provider] + ' account', value: model, validateInput: value => !value.trim() || value.trim().length > 200 || /^-|\s/.test(value.trim()) ? 'Enter a model ID without spaces.' : undefined });
      if (id === undefined) return;
      picked = { id: id.trim(), effort: null };
    }
    if (picked.id !== model) await context.globalState.update(provider + 'Model', { id: picked.id, effort: picked.effort });
  }
  async function chooseEffort(context) {
    const { provider, model, cliPath } = current(context), task = new AbortController();
    let failed = false;
    const rows = listEfforts(provider, model, cliPath, task.signal).catch(() => { failed = true; return []; }).then(levels => [
      { label: 'Provider default', id: 'auto', description: 'Let the CLI choose its effort', detail: failed || !levels.length ? 'No effort levels are listed for this model.' : undefined },
      ...levels.map(level => typeof level === 'string' ? { label: level, id: level } : { label: level.label || level.id, id: level.id, description: level.description })
    ]);
    let picked;
    try { picked = await vscode.window.showQuickPick(rows, { title: 'Yamori · Reasoning effort', placeHolder: 'For ' + (model || PROVIDERS[provider] + ' default') + '. Higher levels can take longer.' }); }
    finally { task.abort(); }
    if (picked) await context.globalState.update('effortChoices', { ...context.globalState.get('effortChoices', {}), [provider + ':' + model]: picked.id });
  }
  return { chooseModel, chooseEffort };
};
