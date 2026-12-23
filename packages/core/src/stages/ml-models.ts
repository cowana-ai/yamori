// The machine-learning models a project defines, builds or loads, read from the code with no
// AI: classes made from a model base (torch's nn.Module, keras.Model, flax's linen.Module) and
// models a library builds (a scikit-learn estimator, XGBoost, a Hugging Face model, an ONNX
// session). For each one: where it is made and with which settings, the weight files it loads
// and saves, where it is trained and on what data, and where it is asked for an answer.
// Nothing here names a project: the libraries are tables in wiring-rules.ts.
import crypto from 'node:crypto';
import { posix } from 'node:path';
import type { Site } from './wiring.ts';
import {
  ML_BASES,
  ML_HINT,
  ML_LIBS,
  PREDICT_CALL,
  TRAIN_BACKWARD,
  TRAIN_CALL,
  TRAIN_STEP,
  WEIGHT_FILE,
  WEIGHT_READ,
  WEIGHT_WRITE,
} from './wiring-rules.ts';

export type MlModel = {
  id: string;
  name: string;
  // class: a model class of the project; library: a library builds it here; loaded: read from
  // a file and then asked.
  kind: 'class' | 'library' | 'loaded';
  framework: string;
  site: Site;
  base?: string;
  lib?: string;
  // The arguments it is built with, as written (hidden sizes, depth, a learning rate…).
  args?: string;
  // Model classes it is made of (Block in GPT), and the one it sits in.
  parts?: string[];
  inside?: string;
  built: { site: Site; args?: string }[];
  weights: { site: Site; mode: 'read' | 'write'; file?: string }[];
  trained: { site: Site; data: string[] }[];
  // Where it is asked, and the line after that uses the answer (a threshold, a pick).
  used: { site: Site; next?: number }[];
};

type Def = { name: string; kind: string; line: number; start?: number; end?: number };
type Input = {
  texts: Map<string, string>;
  defsOf: (file: string) => Def[];
  site: (file: string, line: number) => Site;
  accesses: Map<string, { mode: 'read' | 'write'; pattern: string; line: number }[]>;
};

const idOf = (key: string) => crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);

// Names a file imports, by the full name each stands for: `import torch.nn as nn` → nn =
// torch.nn; `from sklearn.linear_model import LogisticRegression as LR` → LR =
// sklearn.linear_model.LogisticRegression; `import * as ort from 'onnxruntime-node'` → ort.
export function importsOf(text: string): Map<string, string> {
  const names = new Map<string, string>();
  const python = text.replace(/\(\s*([^)]*?)\s*\)/gs, (_, inner: string) => inner.replace(/\s*\n\s*/g, ' '));
  for (const line of python.split('\n')) {
    const from = /^\s*from\s+([\w.]+)\s+import\s+(.+)$/.exec(line);
    if (from?.[1] && from[2]) {
      for (const item of from[2].split(',')) {
        const [name, alias] = item.trim().split(/\s+as\s+/);
        if (name && /^\w+$/.test(name)) names.set((alias || name).trim(), `${from[1]}.${name}`);
      }
      continue;
    }
    const plain = /^\s*import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)\s*$/.exec(line);
    if (plain?.[1]) for (const item of plain[1].split(',')) {
      const [name, alias] = item.trim().split(/\s+as\s+/);
      if (name) names.set((alias || (name.split('.')[0] as string)).trim(), alias ? name : (name.split('.')[0] as string));
    }
  }
  for (const match of text.matchAll(/import\s+\*\s+as\s+(\w+)\s+from\s+['"]([^'"]+)['"]/g)) names.set(match[1] as string, match[2] as string);
  for (const match of text.matchAll(/import\s+(\w+)\s*(?:,\s*\{[^}]*\})?\s+from\s+['"]([^'"]+)['"]/g)) names.set(match[1] as string, match[2] as string);
  for (const match of text.matchAll(/import\s+(?:\w+\s*,\s*)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g))
    for (const item of (match[1] as string).split(',')) {
      const [name, alias] = item.trim().split(/\s+as\s+/);
      if (name) names.set((alias || name).trim(), `${match[2]}.${name.trim()}`);
    }
  for (const match of text.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) names.set(match[1] as string, match[2] as string);
  return names;
}

// A dotted name as the full name its first part stands for.
const resolve = (name: string, imports: Map<string, string>) => {
  const [head, ...rest] = name.split('.');
  const full = head ? imports.get(head) : undefined;
  return full ? [full, ...rest].join('.') : name;
};

// The module and the last name of a full name: torch.nn.Module → torch.nn, Module. A package
// name with a slash keeps it (@xenova/transformers.pipeline → @xenova/transformers, pipeline).
const splitName = (full: string) => {
  const at = full.lastIndexOf('.');
  return at < 0 ? { module: '', name: full } : { module: full.slice(0, at), name: full.slice(at + 1) };
};

// The text of a call's arguments from its opening parenthesis, over a few lines at most.
function argsAt(lines: string[], index: number, column: number): string {
  let depth = 0, out = '';
  for (let i = index; i < Math.min(lines.length, index + 8); i++) {
    const line = i === index ? (lines[i] || '').slice(column) : lines[i] || '';
    for (const char of line) {
      if (char === '(') depth++;
      else if (char === ')' && --depth === 0) return out.replace(/^\(/, '').replace(/\s+/g, ' ').trim().slice(0, 200);
      out += char;
    }
    out += ' ';
  }
  return out.replace(/^\(/, '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

const COMMENT = /^\s*(#|\/\/|\*)/;
// Files that hold data to learn from: by format, or a .bin/.txt/.json named for a split.
const DATA_FILE = /\.(npy|npz|csv|tsv|parquet|feather|arrow|jsonl|tfrecord)$|(^|[^a-z])(train|val|valid|test|dev|data|dataset|corpus|input)[^/]*\.(bin|txt|json)$/i;
// What a library makes besides models: text and data tools, configs, splits and metrics.
const NOT_MODEL = /(Tokenizer\w*|Processor|Config|FeatureExtractor|Scaler|Encoder|Vectorizer|Imputer|Split|KFold|Metric|Collator|Arguments|Dataset|DataLoader)$/;

export function findModels({ texts, defsOf, site, accesses }: Input): MlModel[] {
  const files = [...texts].filter(([, text]) => ML_HINT.test(text));
  const importsBy = new Map(files.map(([file, text]) => [file, importsOf(text)]));
  const models: MlModel[] = [];
  // Training lines that are loops (a backward pass), as file:line.
  const loops = new Set<string>();

  // 1. Model classes: a base a table names, or another model class of the project.
  const classes: { file: string; def: Def; bases: string[] }[] = [];
  for (const [file, text] of files) {
    const lines = text.split('\n');
    for (const def of defsOf(file).filter(item => item.kind === 'class')) {
      const head = lines.slice((def.start ?? def.line) - 1, (def.start ?? def.line) + 2).join(' ');
      const py = /class\s+\w+\s*\(([^)]*)\)/.exec(head);
      const js = /class\s+\w+\s+extends\s+([\w.$]+)/.exec(head);
      const bases = (py?.[1] ?? js?.[1] ?? '').split(',').map(item => item.trim().split('[')[0]?.split('=')[0]?.trim() || '').filter(item => /^[\w.$]+$/.test(item));
      if (bases.length) classes.push({ file, def, bases });
    }
  }
  const framework = new Map<string, { framework: string; base: string }>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const item of classes) {
      if (framework.has(`${item.file}#${item.def.name}`)) continue;
      const imports = importsBy.get(item.file) as Map<string, string>;
      for (const base of item.bases) {
        const full = resolve(base, imports);
        const table = ML_BASES.find(entry => entry.base.test(full));
        // A base that is a model class of the project, by its name.
        const own = [...framework].find(([key]) => key.endsWith(`#${splitName(full).name}`));
        if (table || own) {
          framework.set(`${item.file}#${item.def.name}`, { framework: table?.framework ?? (own?.[1].framework as string), base: base });
          grew = true;
          break;
        }
      }
    }
  }
  const classModels = classes.filter(item => framework.has(`${item.file}#${item.def.name}`));
  const classNames = new Set(classModels.map(item => item.def.name));
  for (const item of classModels) {
    const text = texts.get(item.file) || '';
    const body = text.split('\n').slice((item.def.start ?? item.def.line) - 1, item.def.end ?? item.def.line).join('\n');
    const parts = [...classNames].filter(name => name !== item.def.name && new RegExp(`(^|[^\\w.])${name}\\s*\\(`).test(body));
    const found = framework.get(`${item.file}#${item.def.name}`) as { framework: string; base: string };
    models.push({ id: idOf(`${item.file}#${item.def.name}`), name: item.def.name, kind: 'class', framework: found.framework, base: found.base, site: site(item.file, item.def.start ?? item.def.line), ...(parts.length ? { parts } : {}), built: [], weights: [], trained: [], used: [] });
  }
  for (const model of models) for (const part of model.parts || []) {
    const inner = models.find(other => other.name === part && other.kind === 'class');
    if (inner && !inner.inside) inner.inside = model.name;
  }

  // Functions that build a model class and hand it back (def load_model(): … CaseClassifier(…)):
  // calling one builds that model too.
  const factories = new Map<string, MlModel>();
  for (const [file, text] of files) {
    const lines = text.split('\n');
    for (const def of defsOf(file).filter(item => /function|method/.test(item.kind) && item.start && item.end)) {
      if (classModels.some(item => item.file === file && (item.def.start ?? 0) <= (def.start as number) && (item.def.end ?? 0) >= (def.end as number))) continue;
      const body = lines.slice((def.start as number) - 1, def.end).join('\n');
      if (!/\breturn\b/.test(body)) continue;
      const built = models.filter(model => model.kind === 'class' && !model.inside && new RegExp(`(^|[^\\w.])${model.name}\\s*\\(`).test(body.split('\n').slice(1).join('\n')));
      if (built.length === 1 && def.name.length >= 4) factories.set(def.name, built[0] as MlModel);
    }
  }

  // 2. Each file: models built (a model class, a library model), the names they are kept in,
  // then weights, training and answers, each given to the model its line names.
  for (const [file, text] of files) {
    const imports = importsBy.get(file) as Map<string, string>;
    const lines = text.split('\n');
    const defs = defsOf(file).filter(def => /function|method/.test(def.kind) && def.start && def.end);
    const scopeOf = (line: number) => defs.filter(def => (def.start as number) <= line && (def.end as number) >= line).sort((a, b) => ((a.end as number) - (a.start as number)) - ((b.end as number) - (b.start as number)))[0];
    // The variables a model is kept in: model = GPT(cfg); self.clf = LogisticRegression().
    const kept = new Map<string, MlModel>();
    lines.forEach((line, index) => {
      if (COMMENT.test(line)) return;
      for (const match of line.matchAll(/([A-Za-z_$][\w.$]*)\s*\(/g)) {
        const callee = match[1] as string;
        // The line that defines it (def load_model(…), function make(…)) builds nothing.
        if (new RegExp(`\\b(def|function|fn|func)\\s+${callee.replace(/[.$]/g, '\\$&')}\\s*\\(`).test(line)) continue;
        const column = (match.index ?? 0) + callee.length;
        const viaPretrained = /\.from_pretrained$/.test(callee), viaCreate = /\.create$/.test(callee);
        const bare = callee.replace(/\.(from_pretrained|create)$/, '');
        const full = resolve(bare, imports);
        const { module, name } = splitName(full);
        let model: MlModel | undefined;
        const own = classNames.has(name) ? models.find(item => item.kind === 'class' && item.name === name) : factories.get(name);
        if (own && !(own.site.file === file && own.site.line === index + 1)) {
          // A model class of the project, built (or loaded with from_pretrained) here; inside a
          // model class it is one of that model's parts, not a model of its own.
          const inClass = classModels.some(item => item.file === file && (item.def.start ?? 0) <= index + 1 && (item.def.end ?? 0) >= index + 1);
          if (!inClass) {
            const at = site(file, index + 1);
            own.built.push({ site: at, args: argsAt(lines, index, column) });
            if (viaPretrained) own.weights.push({ site: at, mode: 'read' });
            model = own;
          }
        } else if (!NOT_MODEL.test(name)) {
          const table = ML_LIBS.find(entry => entry.module.test(module) && entry.name.test(name) && (entry.via !== 'from_pretrained' || viaPretrained || !/^Auto/.test(name)));
          // A library model loaded inside a model class (its pretrained weights copied in) is
          // where that class's weights come from, not a model of its own.
          const holder = table && classModels.find(item => item.file === file && (item.def.start ?? 0) <= index + 1 && (item.def.end ?? 0) >= index + 1);
          if (holder) {
            const own = models.find(item => item.kind === 'class' && item.name === holder.def.name && item.site.file === file);
            own?.weights.push({ site: site(file, index + 1), mode: 'read', file: `${name} (${table?.framework})` });
            continue;
          }
          if (table && module) {
            const args = argsAt(lines, index, column);
            // What it loads: the file or the model id it is given first ('models/x.onnx', 'bert-base').
            const source = /^\s*['"`]([^'"`]{2,120})['"`]/.exec(args)?.[1];
            model = { id: idOf(`${file}#${name}#${index + 1}`), name, kind: 'library', framework: table.framework, lib: full, args, site: site(file, index + 1), built: [], weights: viaPretrained || viaCreate || /InferenceSession|load/i.test(name) ? [{ site: site(file, index + 1), mode: 'read' as const, ...(source ? { file: posix.basename(source) === source ? source : posix.basename(source) } : {}) }] : [], trained: [], used: [] };
            models.push(model);
          }
        }
        if (!model) continue;
        const assigned = /^\s*(?:export\s+)?(?:const|let|var|final|val)?\s*([A-Za-z_$][\w.$]*)\s*(?::[^=]+)?=\s*(?:await\s+)?$/.exec(line.slice(0, match.index).replace(/[\w.$]*$/, ''));
        if (assigned?.[1]) kept.set(assigned[1].replace(/^this\.|^self\./, ''), model);
      }
    });
    // A model read from a file and then asked (joblib.load, pickle.load, torch.load into a name).
    lines.forEach((line, index) => {
      if (COMMENT.test(line) || !WEIGHT_READ.test(line)) return;
      const assigned = /^\s*([A-Za-z_$][\w.$]*)\s*=\s*(?:await\s+)?([\w.]*load(?:_model)?)\s*\(/.exec(line);
      if (!assigned?.[1] || kept.has(assigned[1].replace(/^this\.|^self\./, ''))) return;
      // A real loader only (joblib, pickle, torch, keras), never a function of the project.
      if (!/^(joblib|pickle|dill|cloudpickle|torch|keras(\.models)?|tensorflow\.keras\.models|tf\.keras\.models)\.(load|load_model)$/.test(resolve(assigned[2] as string, imports))) return;
      const name = assigned[1].replace(/^this\.|^self\./, '');
      const asked = lines.slice(index + 1).some(other => new RegExp(`\\b${name.replace(/\$/g, '\\$')}(\\.(predict|predict_proba|generate|forward|transform|run)\\s*\\(|\\s*\\()`).test(other));
      if (!asked) return;
      const loader = resolve(assigned[2] as string, imports);
      const model: MlModel = { id: idOf(`${file}#${name}#${index + 1}`), name, kind: 'loaded', framework: /torch/.test(loader) ? 'PyTorch' : /keras/.test(loader) ? 'Keras' : /joblib/.test(loader) ? 'joblib' : 'pickle', lib: loader, site: site(file, index + 1), built: [], weights: [], trained: [], used: [] };
      models.push(model);
      kept.set(name, model);
    });
    if (!kept.size && !models.some(model => model.site.file === file)) {
      // Nothing built here: a file that only uses a model another file builds is still read
      // below, by the class names it calls.
    }
    // A library model handed to a model class when it is built (CaseClassifier(encoder, …)) is
    // one of that class's parts: the encoder inside the classifier.
    for (const own of models.filter(item => item.kind === 'class'))
      for (const built of own.built.filter(item => item.site.file === file && item.args))
        for (const [name, lib] of kept)
          if (lib.kind === 'library' && !lib.inside && new RegExp(`(^|[^\\w.])${name.replace(/\$/g, '\\$')}\\b`).test(built.args as string)) {
            lib.inside = own.name;
            own.parts = [...new Set([...(own.parts || []), lib.name])];
          }
    // Which model a line means: a kept name on it, else the only model of its function or file.
    const inFile = [...new Set(kept.values())];
    const modelFor = (index: number): MlModel | undefined => {
      const line = lines[index] || '';
      for (const [name, model] of kept) if (new RegExp(`(^|[^\\w.$])(self\\.|this\\.)?${name.replace(/\$/g, '\\$')}\\b`).test(line)) return model;
      const scope = scopeOf(index + 1);
      const near = inFile.filter(model => model.site.file === file && (!scope || (scope.start as number) <= model.site.line && (scope.end as number) >= model.site.line));
      if (near.length === 1) return near[0];
      return inFile.length === 1 ? inFile[0] : undefined;
    };
    const patternAt = (line: number) => accesses.get(file)?.find(access => access.line === line)?.pattern;
    const quoted = (line: string) => /['"`]([^'"`]*\.\w{1,12})['"`]/.exec(line)?.[1];
    lines.forEach((line, index) => {
      if (COMMENT.test(line)) return;
      const at = index + 1;
      // Weights read and written.
      for (const [regex, mode] of [[WEIGHT_READ, 'read'], [WEIGHT_WRITE, 'write']] as const) {
        if (!regex.test(line) || /from_pretrained/.test(line)) continue;
        const named = patternAt(at) || quoted(line);
        if (/pickle\.(load|dump)/.test(line) && !(named && WEIGHT_FILE.test(named)) && !WEIGHT_FILE.test(line)) continue;
        const model = modelFor(index);
        if (model && !model.weights.some(item => item.site.line === at && item.site.file === file)) model.weights.push({ site: site(file, at), mode, ...(named ? { file: posix.basename(named) } : {}) });
      }
      // Training: fit/train calls, or a backward pass with an optimizer step near it.
      const backward = TRAIN_BACKWARD.test(line) && lines.slice(Math.max(0, index - 12), index + 13).some(other => TRAIN_STEP.test(other));
      if (TRAIN_CALL.test(line) || backward) {
        const model = modelFor(index) ?? (backward ? inFile[0] ?? models.find(item => item.kind === 'class' && !item.inside && lines.some(other => new RegExp(`\\b${item.name}\\b`).test(other))) : undefined);
        const scope = scopeOf(at);
        const inScope = (line: number) => !scope || (line >= (scope.start as number) && line <= (scope.end as number));
        // The data it learns from: files read there, and data files named there (a module-level
        // loop: anywhere in the file), never code or weights.
        const named = lines.flatMap((other, i) => (inScope(i + 1) ? [...other.matchAll(/['"`]([^'"`\s]*\.(bin|npy|npz|csv|tsv|parquet|feather|arrow|jsonl|tfrecord|txt|json))['"`]/g)].map(match => match[1] as string) : []));
        const data = [...new Set([...(accesses.get(file) || []).filter(access => access.mode === 'read' && inScope(access.line)).map(access => posix.basename(access.pattern)), ...named.map(name => posix.basename(name))])]
          .filter(name => DATA_FILE.test(name) && !/^(ckpt|checkpoint|model|weights)/i.test(name))
          .slice(0, 6);
        const where = site(file, at);
        if (backward) loops.add(`${file}:${at}`);
        if (model && !model.trained.some(item => item.site.file === file && (item.site.symbol ? item.site.symbol === where.symbol : Math.abs(item.site.line - at) < 30))) model.trained.push({ site: where, data });
      }
      // Asking: model.predict(x), model.generate(…), model(x) for a kept model.
      for (const [name, model] of kept) {
        const pattern = new RegExp(`(^|[^\\w.$])(self\\.|this\\.)?${name.replace(/\$/g, '\\$')}(\\.(predict|predict_proba|predict_log_proba|decision_function|generate|forward|encode|run|transform)\\s*\\(|\\s*\\()`);
        if (!pattern.test(line) || line.includes(`${name} =`) || /\bdef\s|\bfunction\s/.test(line)) continue;
        if (!PREDICT_CALL.test(line) && !new RegExp(`${name.replace(/\$/g, '\\$')}\\s*\\(`).test(line)) continue;
        if (model.used.some(item => item.site.file === file && item.site.line === at) || model.used.length >= 12) continue;
        const result = /^\s*([A-Za-z_]\w*)/.exec(line.split('=')[0] || '')?.[1];
        let next: number | undefined;
        if (result && line.includes('=')) for (let after = index + 1; after < Math.min(lines.length, index + 6); after++) if (new RegExp(`\\b${result}\\b`).test(lines[after] || '') && /[<>]=?|==|argmax|argsort|topk|\bmax\(/.test(lines[after] || '')) { next = after + 1; break; }
        model.used.push({ site: site(file, at), ...(next ? { next } : {}) });
      }
    });
  }
  // A model loaded from a file another model was saved to is that model: forest.joblib written
  // by the training script and read by the one that predicts.
  for (const loaded of models.filter(model => model.kind === 'loaded')) {
    const file = loaded.weights.find(item => item.mode === 'read' && item.file)?.file;
    const saver = file && models.find(model => model !== loaded && model.kind !== 'loaded' && model.weights.some(item => item.mode === 'write' && item.file === file));
    if (!saver) continue;
    saver.weights.push(...loaded.weights);
    saver.used.push(...loaded.used);
    models.splice(models.indexOf(loaded), 1);
  }
  // Calling a model inside its own training loop is training, not asking it (a fit followed
  // by predict_proba is asking).
  for (const model of models) model.used = model.used.filter(use => !model.trained.some(item => loops.has(`${item.site.file}:${item.site.line}`) && item.site.file === use.site.file && Math.abs(item.site.line - use.site.line) <= 15));
  // Library models built twice for the same name in one function count once.
  return models.filter((model, index) => model.kind !== 'library' || models.findIndex(other => other.kind === 'library' && other.name === model.name && other.site.file === model.site.file && other.site.symbol === model.site.symbol) === index);
}
