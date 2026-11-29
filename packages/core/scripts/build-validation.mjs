// Compiles the engine's model-output schemas into standalone Ajv validators
// (src/engine/validation.min.cjs). Only trusted, repository-owned schemas are
// compiled; the engine never loads Ajv or compiles a schema at runtime.
// Run `npm run build:validation` after changing src/engine/schemas.ts.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import standaloneModule from 'ajv/dist/standalone/index.js';
import * as esbuild from 'esbuild';
import * as schemas from '../src/engine/schemas.ts';

const require = createRequire(import.meta.url);
const standalone = standaloneModule.default;
const ENGINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'engine');
const ajv = new Ajv({
  strict: true,
  allErrors: false,
  ownProperties: true,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  code: { source: true },
});
const named = {
  explanation: schemas.EXPLANATION_DATA,
  review: schemas.REVIEW_SCHEMA,
  selection: schemas.SELECTION_SCHEMA,
  notes: schemas.NOTES_SCHEMA,
  mapSummary: schemas.MAP_SUMMARY_SCHEMA,
  simulation: schemas.SIMULATION_SCHEMA,
  flow: schemas.FLOW_SCHEMA,
  plan: schemas.PLAN_SCHEMA,
  planPatch: schemas.PLAN_PATCH_SCHEMA,
  planSession: schemas.PLAN_SESSION_SCHEMA,
  stepDetail: schemas.STEP_DETAIL_SCHEMA,
  rank: schemas.RANK_SCHEMA,
};
for (const [name, schema] of Object.entries(named)) ajv.addSchema(schema, name);
const code = standalone(ajv, Object.fromEntries(Object.keys(named).map((name) => [name, name])));
const license = fs.readFileSync(path.join(path.dirname(require.resolve('ajv/package.json')), 'LICENSE'), 'utf8');
esbuild.buildSync({
  stdin: { contents: code, resolveDir: ENGINE, sourcefile: 'ajv-validators.js' },
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: path.join(ENGINE, 'validation.min.cjs'),
  banner: {
    js: `/*! Generated with Ajv ${require('ajv/package.json').version}. Rebuild: npm run build:validation.\n${license}*/`,
  },
  legalComments: 'none',
});
