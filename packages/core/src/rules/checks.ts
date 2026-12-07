// The rules for agents that code can check (DESIGN v8 U2). Only these shapes have a real
// check; any other rule is advice: sent to agents, never reported as broken.
//   ask before adding a package   → a new dependency in a manifest the request did not name
//   pytest, not unittest          → added test lines import unittest
//   run (the …) tests after every edit → a test run after the last edit in the rule's scope
//   never touch <path>            → the diff touches that path
import type { Rule } from './block.ts';

export type Shape =
  | { kind: 'ask-before-package' }
  | { kind: 'pytest-not-unittest' }
  | { kind: 'tests-after-edit' }
  | { kind: 'never-touch'; path: string };

const ASK_PACKAGE =
  /\bask\b[^.]{0,20}\bbefore\b[^.]{0,20}\b(?:add|adding|install|installing|introduc\w*)\b[^.]{0,20}\b(?:packages?|dependenc\w*|librar\w*|deps?)\b/i;
const PYTEST =
  /\bpytest\b[^.]{0,30}\b(?:not|never|instead of|over|rather than)\b[^.]{0,10}\bunittest\b|\b(?:no|never use|don'?t use|do not use)\s+unittest\b/i;
const TESTS_AFTER =
  /\brun\b[^.]{0,40}\btests?\b[^.]{0,12}\bafter\b[^.]{0,12}\b(?:every|each|any)\b[^.]{0,12}\b(?:edit|change)s?\b/i;
const NEVER_TOUCH = /\b(?:never|do not|don'?t)\s+(?:touch|edit|change|modify|write to)\s+([^\s,;]+)/i;

/** The check a rule's words have, or undefined (advice). */
export function shapeOf(text: string): Shape | undefined {
  if (ASK_PACKAGE.test(text)) return { kind: 'ask-before-package' };
  if (PYTEST.test(text)) return { kind: 'pytest-not-unittest' };
  if (TESTS_AFTER.test(text)) return { kind: 'tests-after-edit' };
  const never = NEVER_TOUCH.exec(text)?.[1]?.replace(/^[`'"]|[`'".]+$/g, '');
  // Only a path: a folder, a file with an extension, or a glob ("the rounding" is advice).
  if (never && /[/*]|\.[A-Za-z0-9]{1,5}$/.test(never))
    return { kind: 'never-touch', path: never.replace(/^\.?\//, '') };
  return undefined;
}

/** Whether a rule applies to a file: a whole-repo rule everywhere, a folder's rule inside it. */
export const inScope = (rule: Rule, file: string) => rule.scope === 'repo' || file.startsWith(rule.scope.folder);

/** Whether a path is under a never-touch target (a folder, a file, or a simple glob). */
export function touches(target: string, file: string): boolean {
  if (target.includes('*')) {
    const pattern = new RegExp(
      `^${target
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '§§')
        .replace(/\*/g, '[^/]*')
        .replace(/§§/g, '.*')}$`,
    );
    return pattern.test(file);
  }
  return target.endsWith('/') ? file.startsWith(target) : file === target || file.startsWith(`${target}/`);
}

// Dependencies a manifest diff adds: package.json, requirements*.txt, pyproject.toml,
// Pipfile, go.mod, Cargo.toml, Gemfile. Lockfiles alone are not counted (they move with
// transitive updates); a manifest names what the agent chose.
const PKG_FIELDS = new Set([
  'name',
  'version',
  'description',
  'main',
  'module',
  'types',
  'type',
  'license',
  'author',
  'private',
  'homepage',
  'packageManager',
  'engines',
  'node',
]);
export function addedDependencies(file: string, added: string[]): string[] {
  const base = file.split('/').pop() ?? file;
  const out: string[] = [];
  for (const line of added) {
    let name: string | undefined;
    if (base === 'package.json') {
      const found =
        /^\s*"(@?[\w./-]+)"\s*:\s*"((?:[\^~<>=*]|\d|latest|next|workspace:|npm:|file:|git|https?:|link:)[^"]*)"/.exec(
          line,
        );
      if (found && !PKG_FIELDS.has(found[1] as string)) name = found[1];
    } else if (/^requirements.*\.txt$/.test(base) || base === 'constraints.txt')
      name = /^\s*([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*(?:[=<>!~]=?|$)/.exec(line)?.[1];
    else if (base === 'pyproject.toml' || base === 'Pipfile')
      name =
        /^\s*"([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*[=<>!~]/.exec(line)?.[1] ??
        /^\s*([A-Za-z0-9][\w.-]*)\s*=\s*["{]/.exec(line)?.[1];
    else if (base === 'go.mod') name = /^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/[\w./-]+)\s+v\d/.exec(line)?.[1];
    else if (base === 'Cargo.toml') name = /^\s*([A-Za-z0-9][\w-]*)\s*=\s*(?:"[\d^~*]|\{)/.exec(line)?.[1];
    else if (base === 'Gemfile') name = /^\s*gem\s+["']([\w.-]+)["']/.exec(line)?.[1];
    if (name && !['python', 'requires-python', 'version', 'name', 'edition', 'go', 'description'].includes(name))
      out.push(name);
  }
  return [...new Set(out)];
}
