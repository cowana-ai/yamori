'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { fileAccess, moduleConstants, partData, patternRegExp } = require('../src/stages/datafiles.ts');

const found = (text, options) => fileAccess(text, options).map(item => [item.mode, item.pattern, item.format]);

test('reads and writes of documents and data become path patterns, with no AI', () => {
  const code = `
def propose(month, base):
    folder = base / "research" / month
    brief = (folder / "brief.md").read_text()
    with open(f"assets/research/{month}/topics.md", "w", encoding="utf-8") as f:
        f.write(text)
    df = pd.read_csv("data/leads.csv")
    df.to_parquet(out_dir / "leads.parquet")
    reader = PdfReader(path)
    for doc in Path("docs").glob("*.md"):
        pass
    torch.save(model.state_dict(), ckpt_path)
    webbrowser.open("http://example.com")
    requests.get(url)
`;
  assert.deepEqual(found(code), [
    ['read', '{base}/research/{month}/brief.md', 'md'],
    ['write', 'assets/research/{month}/topics.md', 'md'],
    ['read', 'data/leads.csv', 'csv'],
    ['write', '{out_dir}/leads.parquet', 'parquet'],
    ['read', '{path}', 'pdf'],
    ['read', 'docs/*.md', 'md'],
    ['write', '{ckpt_path}', 'pt']
  ]);
  assert.deepEqual(found("const raw = fs.readFileSync(path.join(root, 'config', name + '.yaml'), 'utf8');\nawait fs.writeFile(`out/${id}.json`, data);"),
    [['read', '{root}/config/{name}.yaml', 'yaml'], ['write', 'out/{id}.json', 'json']]);
});

test('paths are read the way people write them: constants, helpers, comments and conditionals', () => {
  const constants = moduleConstants(['SERIES_JSON_FILE = "series.json"\nBRIEF_FILE: str = "brief.md"\n']);
  const code = `
def save(research_root, series, topic):
    research_root = research_path.parent  # the month folder sits in: assets/research/<YYYY-MM>/
    json_path = series_path(research_root, series) / SERIES_JSON_FILE
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(saved, encoding="utf-8")
    for path in sorted(series_root(research_root).glob(f"*/{SERIES_JSON_FILE}")):
        pass
    filename = build_filename(title, res.get("url", ""), existing)
    (output_dir / filename).write_text(markdown)
    target = "a.md" if draft else "b.md"
    open(target, "w")
    (topic_path / BRIEF_FILE).write_text(brief)
`;
  const patterns = found(code, { constants });
  assert.deepEqual(patterns.find(item => item[1].endsWith('series.json') && item[0] === 'write'), ['write', '{research_path}/../{series}/series.json', 'json'], 'constants fill in, x.parent is the folder above, a comment ending in / does not join lines');
  assert.ok(patterns.some(item => item[1] === '{research_path}/../*/series.json'), 'a constant inside an f-string: ' + JSON.stringify(patterns));
  assert.ok(patterns.some(item => item[1] === '{output_dir}/{filename}'), 'a helper that is not a path builder stays one value');
  assert.ok(patterns.some(item => item[1] === '{topic_path}/brief.md'));
  assert.ok(!patterns.some(item => /else|draft|url/.test(item[1])), 'conditionals and helper arguments do not leak into the path: ' + JSON.stringify(patterns));
});

test('a part\'s data: each step\'s own code and its helpers, grouped by path, with real files as examples', () => {
  const texts = new Map([['app/topics.py', [
    'def init_month(root, month):',            // 1
    '    write_brief(root, month)',            // 2
    '',                                        // 3
    'def write_brief(root, month):',           // 4
    '    (root / month / "brief.md").write_text("x")', // 5
    '',                                        // 6
    'def propose(root, month):',               // 7
    '    brief = (root / month / "brief.md").read_text()', // 8
    '    open(root / "topics.json", "w")'      // 9
  ].join('\n')]]);
  const steps = [{ file: 'app/topics.py', symbol: 'init_month', line_start: 1, line_end: 2 }, { file: 'app/topics.py', symbol: 'propose', line_start: 7, line_end: 9 }];
  const tree = { nodes: [
    { id: 'a', file: 'app/topics.py', symbol: 'init_month', line: 1, end: 2, calls: ['b'] },
    { id: 'b', file: 'app/topics.py', symbol: 'write_brief', line: 4, end: 5, calls: [] },
    { id: 'c', file: 'app/topics.py', symbol: 'propose', line: 7, end: 9, calls: [] }
  ] };
  const data = partData({ steps, tree, texts, listFiles: () => ['assets/2026-11/brief.md', 'assets/2026-12/brief.md', 'README.md'] });
  const brief = data.find(item => item.pattern === '{root}/{month}/brief.md');
  assert.deepEqual(brief.writes, ['app/topics.py#init_month'], 'a helper\'s write belongs to the step that calls it');
  assert.deepEqual(brief.reads, ['app/topics.py#propose']);
  // The write is counted where the step hands the real path to its helper.
  assert.deepEqual(brief.at, [{ file: 'app/topics.py', line: 2 }, { file: 'app/topics.py', line: 8 }]);
  assert.equal(brief.matches, 2); assert.deepEqual(brief.examples, ['assets/2026-11/brief.md', 'assets/2026-12/brief.md']);
  assert.deepEqual(data.find(item => item.pattern === '{root}/topics.json').writes, ['app/topics.py#propose']);
  assert.ok(patternRegExp('{root}/*/series.json').test('assets/series/a/series.json'));
  assert.ok(!patternRegExp('{root}/brief.md').test('assets/x/topics.md'));
});

test('data reads in plain words, and a {name} is placed where real files show it is', () => {
  const { describe, bindings } = require('../src/stages/datafiles.ts');
  assert.equal(describe('{work_path}/{folder}/*', 'file'), 'Every file in a folder in the work folder');
  assert.equal(describe('{research_root}/{month}/brief.md', 'md'), 'brief.md in a month folder in the research folder');
  assert.equal(describe('docs/*.md', 'md'), 'Every .md file in docs');
  assert.equal(describe('{output_dir}/{filename}', 'file'), 'A file in the output folder');
  assert.equal(describe('{ckpt_path}', 'pt'), 'A model weights file the code gets as ckpt path');
  assert.equal(describe('{dir}/{stem}.prompt.md', 'md'), 'Markdown files named <stem>.prompt.md in a folder');
  assert.equal(describe('assets/…/.research/{folder}/*', 'file'), 'Every file in a folder in assets/…/.research');
  // {work_path}: two real files agree it is a .research folder under assets.
  const known = bindings([
    { pattern: '{work_path}/topics.json', examples: ['assets/research/2026-11/.research/topics.json'] },
    { pattern: '{work_path}/brief_urls.json', examples: ['assets/series/llm/decoding/.research/brief_urls.json'] },
    // One lookalike file is not enough, and a rest with {parts} proves nothing.
    { pattern: '{video_dir}/learning-path.md', examples: ['src/prompts/agents/learning-path.md'] },
    { pattern: '{research_root}/*/series.json', examples: ['assets/series/a/series.json', 'assets/series/b/series.json'] }
  ]);
  assert.deepEqual([...known], [['work_path', 'assets/…/.research']]);
});

test('paths behind settings, a root from __file__, properties and the project\'s own read helpers are followed', () => {
  const settings = [
    'REPO_ROOT = Path(__file__).resolve().parents[5]',
    'DEFAULT_AUDIENCE_FILE = REPO_ROOT / "assets" / "audience" / "research.md"',
    'class Settings(BaseSettings):',
    '    audience_file: Path = Field(default=DEFAULT_AUDIENCE_FILE, alias="AUDIENCE_FILE")',
    '    @property',
    '    def audience_profile_path(self) -> Path:',
    '        return REPO_ROOT / "assets" / "audience" / "profile.md"'
  ].join('\n');
  const constants = moduleConstants([settings]);
  const helper = 'def read_file_safe(path: Path) -> str:\n    try:\n        return path.read_text(encoding="utf-8")\n    except FileNotFoundError:\n        return ""';
  const caller = 'def read_audience() -> str:\n    path = settings.audience_file.expanduser()\n    return read_file_safe(path if path.is_absolute() else REPO_ROOT / path)\n\ndef judge():\n    audience_path = settings.audience_profile_path\n    return audience_path.read_text(encoding="utf-8")';
  const texts = new Map([['utils.py', helper], ['topics.py', caller], ['settings.py', settings]]);
  const steps = [{ file: 'topics.py', symbol: 'read_audience', line_start: 1, line_end: 3 }, { file: 'topics.py', symbol: 'judge', line_start: 5, line_end: 7 }];
  const tree = { nodes: [
    { id: 'a', file: 'topics.py', symbol: 'read_audience', line: 1, end: 3, calls: ['h'] },
    { id: 'h', file: 'utils.py', symbol: 'read_file_safe', line: 1, end: 5, calls: [] },
    { id: 'j', file: 'topics.py', symbol: 'judge', line: 5, end: 7, calls: [] }
  ] };
  assert.equal(constants.get('audience_file')[0].v, 'DEFAULT_AUDIENCE_FILE');
  const data = partData({ steps, tree, texts, listFiles: () => ['assets/audience/research.md', 'assets/audience/profile.md', 'docs/profile.md'] });
  assert.deepEqual(data.map(item => [item.pattern, item.reads, item.examples]), [
    ['assets/audience/profile.md', ['topics.py#judge'], ['assets/audience/profile.md']],
    ['assets/audience/research.md', ['topics.py#read_audience'], ['assets/audience/research.md']]
  ], 'the helper\'s own {path} is not a separate box');
});

test('Java, Go and Rust reads and writes become path patterns too (comments, lifetimes and := included)', () => {
  const java = `class Briefs {
  private static final String BRIEF = "brief.md";
  // Files.readString(Path.of("ignored.md")) in a comment is not a read.
  String load(Path dir) throws IOException {
    String text = Files.readString(Paths.get(dir.toString(), BRIEF));
    List<String> rows = Files.readAllLines(dir.resolve("audience/profile.csv"));
    try (BufferedReader in = new BufferedReader(new FileReader(new File(dir.toFile(), "series.json")))) { in.readLine(); }
    Files.writeString(Path.of("out", "topics.md"), text);
    new FileWriter(outDir + "/report.txt").close();
    return text;
  }
}`;
  assert.deepEqual(found(java, { lang: 'java' }), [
    ['read', '{dir}/brief.md', 'md'], ['read', '{dir}/audience/profile.csv', 'csv'], ['read', '{dir}/series.json', 'json'],
    ['write', 'out/topics.md', 'md'], ['write', '{outDir}/report.txt', 'txt']]);
  const go = `package briefs
// os.ReadFile("ignored.md")
func Load(dir string) error {
	path := filepath.Join(dir, "brief.md")
	data, err := os.ReadFile(path)
	f, _ := os.Open(filepath.Join(dir, "audience", "profile.csv"))
	out, _ := os.OpenFile(filepath.Join(dir, "log.txt"), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0644)
	_ = os.WriteFile(fmt.Sprintf("%s/topics.json", dir), data, 0644)
	return err
}`;
  assert.deepEqual(found(go, { lang: 'go' }), [
    ['read', '{dir}/brief.md', 'md'], ['read', '{dir}/audience/profile.csv', 'csv'], ['write', '{dir}/log.txt', 'txt'], ['write', '{dir}/topics.json', 'json']]);
  const rust = `use std::fs;
/// fs::read_to_string("ignored.md")
pub fn load<'a>(dir: &'a Path) -> Result<String> {
    let brief = fs::read_to_string(dir.join("brief.md"))?;
    let rows = csv::Reader::from_path(dir.join("audience").join("profile.csv"))?;
    let file = File::open(Path::new("data").join("series.json"))?;
    fs::write(format!("{}/topics.md", dir.display()), &brief)?;
    let mut out = File::create(dir.join("report.txt"))?;
    Ok(brief)
}`;
  assert.deepEqual(found(rust, { lang: 'rust' }), [
    ['read', '{dir}/brief.md', 'md'], ['read', '{dir}/audience/profile.csv', 'csv'], ['read', 'data/series.json', 'json'], ['write', '{dir}/topics.md', 'md'], ['write', '{dir}/report.txt', 'txt']]);
  // Python's // is division, not a comment.
  assert.deepEqual(found('half = n // 2\nopen(root / "brief.md")', { lang: 'python' }), [['read', '{root}/brief.md', 'md']]);
});

test('a part\'s data in Java, Go and Rust: helpers that take a path, constants, parameters typed either side', () => {
  const { paramsOf } = require('../src/stages/datafiles.ts');
  assert.deepEqual(paramsOf('String readText(final Path file, int max) {'), ['file', 'max']);
  assert.deepEqual(paramsOf('func readText(file string, max int) string {'), ['file', 'max']);
  assert.deepEqual(paramsOf('fn read_text(file: &Path, max: usize) -> String {'), ['file', 'max']);
  assert.deepEqual(paramsOf('def read_text(self, file: Path, max=3):'), ['file', 'max']);
  const { moduleConstants } = require('../src/stages/datafiles.ts');
  const constants = moduleConstants([
    'public class C {\n  private static final String BRIEF_FILE = "brief.md";\n}',
    'package x\nconst seriesFile = "series/series.json"\n',
    'pub const TOPICS: &str = "topics.md"; // the topic list'
  ]);
  assert.deepEqual([...constants.keys()].sort(), ['BRIEF_FILE', 'TOPICS', 'seriesFile']);
});
