'use strict';
// A copy of the agent-repo fixture with a stage map (no model call), founder notes and
// one pending change, in its own temp folder with its own YAMORI_HOME.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const project = require('../../src/project/graph.cjs');
const { openStageDb, closeStageDb, dbPath } = require('../../src/stages/db.ts');
const { createRun } = require('../../src/stages/budget.ts');
const stages = require('../../src/stages/generate.ts');
const { Vault } = require('../../src/stages/vault.ts');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'agent-repo');
const STAGES = { stages: [
  { id: 'plan', name: 'Plan', gist: 'Turn the goal into steps.', input: 'user goal', output: 'steps', steps: [{ file: 'agent/planner.py', symbol: 'plan' }] },
  { id: 'act', name: 'Act', gist: 'Run each step.', input: 'steps', output: 'results', steps: [{ file: 'agent/actor.py', symbol: 'act' }, { file: 'agent/actor.py', symbol: 'run_step' }] },
  { id: 'evaluate', name: 'Evaluate result', gist: 'Score.', input: 'results', output: 'verdict', steps: [{ file: 'agent/evaluator.py', symbol: 'evaluate' }] }] };

// Windows: something still closing (for example a git process a stopped watcher started)
// can hold the folder longer than the blocking retries wait, and they keep the event loop
// from finishing the close. The folder is then removed in the background; a leftover
// temp folder fails no test.
function removeTemp(temp) {
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  catch (error) {
    if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error?.code)) throw error;
    fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {});
  }
}
async function mapped({ map = true } = {}) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-api-'))), root = path.join(temp, 'repo'), home = path.join(temp, 'home');
  fs.cpSync(FIXTURE, root, { recursive: true }); fs.mkdirSync(path.join(root, '.git'));
  const ctx = { temp, root, home, cleanup() { closeStageDb(dbPath(root)); removeTemp(temp); } };
  if (!map) return ctx;
  const graph = await project.scanFolder(root, undefined, new project.Indexer());
  const db = openStageDb(dbPath(root));
  const request = async () => ({ raw: JSON.stringify(STAGES), usage: { input: 10, output: 10 } });
  await stages.generateWorkflow({ db, graph, notes: { files: {} }, explanations: {}, entryFile: 'main.py', entrySymbol: 'run_agent', request, run: createRun(db), provider: 'claude', model: 'm' });
  new Vault({ root }).syncWorkflow(db, graph, {}, 'run-agent');
  new Vault({ root }).addNote(db, 'run-agent', 'act', 'Never call paid tools without a budget check.', { author: 'You' });
  db.addChange({ workflow_id: 'run-agent', stage_id: 'evaluate', summary: 'Evaluate now retries twice before failing.', detail: { files: ['agent/evaluator.py'], steps: [] }, by: 'agent' });
  return { ...ctx, db, graph };
}

// The multi-repo fixture with two parts (email, sales), each mapped with no model call.
const MULTI = {
  'triage-loop': { entryFile: 'agents/email/run.py', entrySymbol: 'triage_loop', stages: { stages: [
    { id: 'fetch', name: 'Fetch mail', gist: 'Read unread mail.', input: 'inbox', output: 'messages', steps: [{ file: 'agents/email/inbox.py', symbol: 'fetch_unread' }] },
    { id: 'answer', name: 'Answer', gist: 'Write and send a reply.', input: 'messages', output: 'replies', steps: [{ file: 'agents/email/inbox.py', symbol: 'reply' }, { file: 'shared/llm.py', symbol: 'complete' }] }] } },
  'score-leads': { entryFile: 'agents/sales/pipeline.py', entrySymbol: 'score_leads', stages: { stages: [
    { id: 'load', name: 'Load leads', gist: 'Read leads from the CRM.', input: 'crm', output: 'leads', steps: [{ file: 'agents/sales/crm.py', symbol: 'load_leads' }] },
    { id: 'score', name: 'Score', gist: 'Score each lead and save it.', input: 'leads', output: 'scores', steps: [{ file: 'agents/sales/crm.py', symbol: 'save_score' }] }] } },
};
async function mappedMulti() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-multi-'))), root = path.join(temp, 'repo'), home = path.join(temp, 'home');
  fs.cpSync(path.join(__dirname, '..', 'fixtures', 'multi-repo'), root, { recursive: true }); fs.mkdirSync(path.join(root, '.git'));
  const graph = await project.scanFolder(root, undefined, new project.Indexer());
  const db = openStageDb(dbPath(root));
  for (const [id, part] of Object.entries(MULTI)) {
    const request = async () => ({ raw: JSON.stringify(part.stages), usage: { input: 10, output: 10 } });
    await stages.generateWorkflow({ db, graph, notes: { files: {} }, explanations: {}, entryFile: part.entryFile, entrySymbol: part.entrySymbol, id, request, run: createRun(db), provider: 'claude', model: 'm' });
    new Vault({ root }).syncWorkflow(db, graph, {}, id);
  }
  db.setLinks([{ from: 'triage-loop', to: 'score-leads', label: 'hands leads to' }]);
  return { temp, root, home, db, graph, cleanup() { closeStageDb(dbPath(root)); removeTemp(temp); } };
}

module.exports = { removeTemp, mapped, mappedMulti, STAGES };
