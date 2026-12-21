// A made-up project for speed and keep-up checks (scripts/bench.mts, keep-up.test.ts).
import fs from 'node:fs';
import path from 'node:path';

// A made-up project: apps of modules that call one another, a shared model helper, prompt files
// under a settings folder, model calls through the helper and straight through an SDK, objects
// whose fields a prompt reads, and choices on a value.
export function makeProject(root: string, files: number): number {
  fs.rmSync(root, { recursive: true, force: true });
  const write = (rel: string, text: string) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write(
    'shared/llm.py',
    'from openai import OpenAI\nclient = OpenAI()\n\ndef ask(system, user, model="gpt-5"):\n    reply = client.chat.completions.create(model=model, messages=[{"role": "system", "content": system}, {"role": "user", "content": user}])\n    return reply.choices[0].message.content\n',
  );
  write(
    'shared/settings.py',
    'from pathlib import Path\nROOT = Path(__file__).resolve().parents[1]\nPROMPTS = ROOT / "prompts"\n',
  );
  const apps = Math.max(2, Math.round(files / 150));
  const per = Math.ceil(files / apps);
  let made = 0;
  for (let a = 0; a < apps && made < files; a++) {
    const app = `app${a}`;
    write(
      `${app}/main.py`,
      `from ${app}.m0 import step0\n\ndef main():\n    return step0("start")\n\nif __name__ == "__main__":\n    main()\n`,
    );
    made++;
    for (let m = 0; m < per - 1 && made < files; m++, made++) {
      const next = m + 1 < per - 1 && (m + 1) % 3 !== 2 ? m + 1 : undefined;
      if (m % 3 === 2) {
        let body = 'import OpenAI from "openai";\nconst client = new OpenAI();\n\n';
        for (let f = 0; f < 6; f++)
          body += `export function tool${m}_${f}(rows: string[], limit = ${f + 2}): string[] {\n  const out: string[] = [];\n  for (const row of rows) {\n    if (row.length > limit) out.push(row.trim());\n    else if (row.startsWith("#")) continue;\n  }\n  return out;\n}\n\n`;
        body += `export async function run${m}(text: string, mode: string) {\n  const rows = tool${m}_0(text.split("\\n"));\n  if (mode === "short") return rows.slice(0, 3).join("\\n");\n`;
        body +=
          m % 5 === 2
            ? // biome-ignore lint/suspicious/noTemplateCurlyInString: the made-up project's own TypeScript, written out.
              '  const res = await client.responses.create({ model: "gpt-5-mini", input: `Sort these rows by how urgent they are:\\n${rows.join("\\n")}` });\n  return res.output_text;\n}\n'
            : '  return rows.join("\\n");\n}\n';
        write(`${app}/m${m}.ts`, body);
        continue;
      }
      let body = `from shared.llm import ask\nfrom shared.settings import PROMPTS\n${next !== undefined ? `from ${app}.m${next} import step${next}\n` : ''}\n`;
      body += `class Job${m}:\n    def __init__(self, notes):\n        self.notes = notes\n        self.limit = ${(m % 7) + 2}\n\n`;
      for (let f = 0; f < 6; f++)
        body += `def helper${m}_${f}(items, limit=${f + 2}):\n    out = []\n    for item in items:\n        if len(item) > limit:\n            out.append(item.strip())\n        elif item.startswith("#"):\n            continue\n    return out\n\n`;
      body += `def step${m}(text):\n    job = Job${m}(text)\n    parts = helper${m}_0(job.notes.split("\\n"))\n`;
      if (m % 4 === 0) {
        write(`prompts/${app}/m${m}.md`, `# Task ${m}\nSummarise the text in plain words.\n`);
        body += `    system = (PROMPTS / "${app}" / "m${m}.md").read_text()\n    answer = ask(system, "\\n".join(parts))\n`;
      } else body += '    answer = "\\n".join(parts)\n';
      body += next !== undefined ? `    return step${next}(answer)\n` : '    return answer\n';
      write(`${app}/m${m}.py`, body);
    }
  }
  return made;
}
