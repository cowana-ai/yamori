import fs from 'node:fs';
import path from 'node:path';
import { DRAW_PROMPT } from './prompts.ts';

export function register(server: any, root: string) {
  server.registerTool('render_image', { description: 'Draw one image' }, async () => {
    const guide = fs.readFileSync(path.join(root, 'style/guide.md'), 'utf8');
    return DRAW_PROMPT + guide;
  });
  server.registerTool('apply_feedback', { description: 'Redraw from notes' }, async () => 'ok');
}

export function route(key: string, dir: string) {
  switch (key) {
    case 'POST /api/build':
      return fs.readFileSync(path.join(dir, 'outline.md'), 'utf8');
    default:
      return '';
  }
}

import { STYLE_FILES } from './constants.ts';

export function rules(root: string) {
  return STYLE_FILES.map(rel => fs.readFileSync(path.join(root, rel), 'utf8')).join('\n');
}
