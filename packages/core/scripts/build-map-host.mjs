// Bundles the browser map (`yamori serve`, `yamori open`, an agent session's map) into core's
// npm build, so an installed `yamori` serves it without the source checkout:
//   dist/map-host.mjs   the VS Code extension's scripts/map-host.mjs with its page and code
//   dist/vendor/        the page's KaTeX (the extension's vendor/)
// From the checkout, map-host.mjs loads core's and the extension's source by path
// (coreReq / vsReq, read again on each page load). Here those loads become plain requires
// of the same files, so esbuild bundles them; core's own dependencies stay external and
// resolve from the package's node_modules. paths.ts finds dist/map-host.mjs next to itself.
// Runs after tsdown (`npm run build`).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const CORE = path.join(import.meta.dirname, '..');
const VSCODE = path.join(CORE, '..', 'vscode');
const ENTRY = path.join(VSCODE, 'scripts', 'map-host.mjs');
const OUT = path.join(CORE, 'dist');
// The page's libraries: stages.js inlines KaTeX; the rest stay with the extension.
const VENDOR = ['katex.min.js'];

const pkg = JSON.parse(await fs.readFile(path.join(CORE, 'package.json'), 'utf8'));
const EXTERNAL = [...Object.keys(pkg.dependencies ?? {}), 'vscode', 'ajv', 'ajv/*', 'esbuild'];

// Rewrites map-host.mjs's loads by path into requires esbuild can follow. Every load must
// match, so a new kind of load fails the build instead of failing at a user's first visit.
export function staticLoads(text) {
  let count = 0;
  const to = (dir) => (_match, rel) => {
    count++;
    return `require(${JSON.stringify(path.join(dir, rel))})`;
  };
  const out = text
    .replace(/\bcoreReq\('\.\/(src\/[^']+)'\)/g, to(CORE))
    .replace(/\bvsReq\('\.\/(src\/[^']+)'\)/g, to(VSCODE))
    .replace(/import\(pathToFileURL\(path\.join\(checkout, 'packages\/core\/(src\/[^']+)'\)\)\.href\)/g, (_m, rel) => {
      count++;
      return `import(${JSON.stringify(path.join(CORE, rel))})`;
    });
  // (Creating coreReq and vsReq themselves is harmless: vsReq.cache stays empty.)
  const left = out.match(/\b(coreReq|vsReq)\(|(?<!createRequire\()path\.join\(checkout,/g);
  if (left) throw new Error(`map-host.mjs has loads the npm build cannot bundle: ${left.join(', ')}`);
  if (!count) throw new Error('map-host.mjs: no module loads found');
  return out;
}

export async function buildMapHost({ outdir = OUT } = {}) {
  const result = await esbuild.build({
    absWorkingDir: CORE,
    entryPoints: { 'map-host': ENTRY },
    outdir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: EXTERNAL,
    // Core from its TypeScript source, as the extension bundles it.
    conditions: ['source'],
    // The extension's paths.js then finds vendor/ next to this file; core's paths.ts keeps
    // finding assets/ from import.meta.url (dist/../assets), as the rest of dist does.
    define: { YAMORI_BUNDLE: 'true' },
    // The page's scripts are built with Function.prototype.toString: no renaming.
    minify: false,
    keepNames: false,
    legalComments: 'none',
    logLevel: 'warning',
    banner: {
      js: [
        "import { createRequire as __yamoriRequire } from 'node:module';",
        "import { fileURLToPath as __yamoriPath } from 'node:url';",
        "import { dirname as __yamoriDirname } from 'node:path';",
        'const require = __yamoriRequire(import.meta.url);',
        'const __filename = __yamoriPath(import.meta.url);',
        'const __dirname = __yamoriDirname(__filename);',
      ].join(' '),
    },
    plugins: [
      {
        name: 'map-host-loads',
        setup(build) {
          build.onLoad({ filter: /scripts[\\/]map-host\.mjs$/ }, async (args) => ({
            contents: staticLoads(await fs.readFile(args.path, 'utf8')).replace(/^#!.*\n/, ''),
            loader: 'js',
            resolveDir: path.dirname(args.path),
          }));
        },
      },
    ],
  });
  await fs.mkdir(path.join(outdir, 'vendor'), { recursive: true });
  for (const file of VENDOR) await fs.copyFile(path.join(VSCODE, 'vendor', file), path.join(outdir, 'vendor', file));
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildMapHost();
