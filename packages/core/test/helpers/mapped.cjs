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

async function mapped({ map = true } = {}) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-api-'))), root = path.join(temp, 'repo'), home = path.join(temp, 'home');
  fs.cpSync(FIXTURE, root, { recursive: true }); fs.mkdirSync(path.join(root, '.git'));
  const ctx = { temp, root, home, cleanup() { closeStageDb(dbPath(root)); fs.rmSync(temp, { recursive: true, force: true }); } };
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

module.exports = { mapped, STAGES };
