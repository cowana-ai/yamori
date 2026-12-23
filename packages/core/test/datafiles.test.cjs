'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { fileAccess, moduleConstants, partData, patternRegExp } = require('../src/stages/datafiles.ts');

const found = (text, options) => fileAccess(text, options).map(item => [item.mode, item.pattern, item.format]);

test('reads and writes of documents and data become path patterns, with no AI', () => {
  const code = `
def propose(month, base):
    folder = base / "billing" / month
    terms = (folder / "terms.md").read_text()
    with open(f"assets/billing/{month}/invoices.md", "w", encoding="utf-8") as f:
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
    ['read', '{base}/billing/{month}/terms.md', 'md'],
    ['write', 'assets/billing/{month}/invoices.md', 'md'],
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
  const constants = moduleConstants(['LEDGER_JSON_FILE = "ledger.json"\nTERMS_FILE: str = "terms.md"\n']);
  const code = `
def save(billing_root, ledger, invoice):
    billing_root = billing_path.parent  # the month folder sits in: assets/billing/<YYYY-MM>/
    json_path = ledger_path(billing_root, ledger) / LEDGER_JSON_FILE
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(saved, encoding="utf-8")
    for path in sorted(ledger_root(billing_root).glob(f"*/{LEDGER_JSON_FILE}")):
        pass
    filename = build_filename(title, res.get("url", ""), existing)
    (output_dir / filename).write_text(markdown)
    target = "a.md" if draft else "b.md"
    open(target, "w")
    (invoice_path / TERMS_FILE).write_text(terms)
`;
  const patterns = found(code, { constants });
  assert.deepEqual(patterns.find(item => item[1].endsWith('ledger.json') && item[0] === 'write'), ['write', '{billing_path}/../{ledger}/ledger.json', 'json'], 'constants fill in, x.parent is the folder above, a comment ending in / does not join lines');
  assert.ok(patterns.some(item => item[1] === '{billing_path}/../*/ledger.json'), 'a constant inside an f-string: ' + JSON.stringify(patterns));
  assert.ok(patterns.some(item => item[1] === '{output_dir}/{filename}'), 'a helper that is not a path builder stays one value');
  assert.ok(patterns.some(item => item[1] === '{invoice_path}/terms.md'));
  assert.ok(!patterns.some(item => /else|draft|url/.test(item[1])), 'conditionals and helper arguments do not leak into the path: ' + JSON.stringify(patterns));
});

test('a part\'s data: each step\'s own code and its helpers, grouped by path, with real files as examples', () => {
  const texts = new Map([['app/invoices.py', [
    'def init_month(root, month):',            // 1
    '    write_terms(root, month)',            // 2
    '',                                        // 3
    'def write_terms(root, month):',           // 4
    '    (root / month / "terms.md").write_text("x")', // 5
    '',                                        // 6
    'def propose(root, month):',               // 7
    '    terms = (root / month / "terms.md").read_text()', // 8
    '    open(root / "invoices.json", "w")'      // 9
  ].join('\n')]]);
  const steps = [{ file: 'app/invoices.py', symbol: 'init_month', line_start: 1, line_end: 2 }, { file: 'app/invoices.py', symbol: 'propose', line_start: 7, line_end: 9 }];
  const tree = { nodes: [
    { id: 'a', file: 'app/invoices.py', symbol: 'init_month', line: 1, end: 2, calls: ['b'] },
    { id: 'b', file: 'app/invoices.py', symbol: 'write_terms', line: 4, end: 5, calls: [] },
    { id: 'c', file: 'app/invoices.py', symbol: 'propose', line: 7, end: 9, calls: [] }
  ] };
  const data = partData({ steps, tree, texts, listFiles: () => ['assets/2026-11/terms.md', 'assets/2026-12/terms.md', 'README.md'] });
  const terms = data.find(item => item.pattern === '{root}/{month}/terms.md');
  assert.deepEqual(terms.writes, ['app/invoices.py#init_month'], 'a helper\'s write belongs to the step that calls it');
  assert.deepEqual(terms.reads, ['app/invoices.py#propose']);
  // The write is counted where the step hands the real path to its helper.
  assert.deepEqual(terms.at, [{ file: 'app/invoices.py', line: 2 }, { file: 'app/invoices.py', line: 8 }]);
  assert.equal(terms.matches, 2); assert.deepEqual(terms.examples, ['assets/2026-11/terms.md', 'assets/2026-12/terms.md']);
  assert.deepEqual(data.find(item => item.pattern === '{root}/invoices.json').writes, ['app/invoices.py#propose']);
  assert.ok(patternRegExp('{root}/*/ledger.json').test('assets/ledger/a/ledger.json'));
  assert.ok(!patternRegExp('{root}/terms.md').test('assets/x/invoices.md'));
});

test('data reads in plain words, and a {name} is placed where real files show it is', () => {
  const { describe, bindings } = require('../src/stages/datafiles.ts');
  assert.equal(describe('{work_path}/{folder}/*', 'file'), 'Every file in a folder in the work folder');
  assert.equal(describe('{billing_root}/{month}/terms.md', 'md'), 'terms.md in a month folder in the billing folder');
  assert.equal(describe('docs/*.md', 'md'), 'Every .md file in docs');
  assert.equal(describe('{output_dir}/{filename}', 'file'), 'A file in the output folder');
  assert.equal(describe('{ckpt_path}', 'pt'), 'A model weights file the code gets as ckpt path');
  assert.equal(describe('{dir}/{stem}.prompt.md', 'md'), 'Markdown files named <stem>.prompt.md in a folder');
  assert.equal(describe('assets/…/.billing/{folder}/*', 'file'), 'Every file in a folder in assets/…/.billing');
  // {work_path}: two real files agree it is a .billing folder under assets.
  const known = bindings([
    { pattern: '{work_path}/invoices.json', examples: ['assets/billing/2026-11/.billing/invoices.json'] },
    { pattern: '{work_path}/terms_urls.json', examples: ['assets/ledger/acme/q4/.billing/terms_urls.json'] },
    // One lookalike file is not enough, and a rest with {parts} proves nothing.
    { pattern: '{report_dir}/payment-plan.md', examples: ['src/prompts/agents/payment-plan.md'] },
    { pattern: '{billing_root}/*/ledger.json', examples: ['assets/ledger/a/ledger.json', 'assets/ledger/b/ledger.json'] }
  ]);
  assert.deepEqual([...known], [['work_path', 'assets/…/.billing']]);
});

test('paths behind settings, a root from __file__, properties and the project\'s own read helpers are followed', () => {
  const settings = [
    'REPO_ROOT = Path(__file__).resolve().parents[5]',
    'DEFAULT_CUSTOMERS_FILE = REPO_ROOT / "assets" / "customers" / "pricing.md"',
    'class Settings(BaseSettings):',
    '    customers_file: Path = Field(default=DEFAULT_CUSTOMERS_FILE, alias="CUSTOMERS_FILE")',
    '    @property',
    '    def customers_account_path(self) -> Path:',
    '        return REPO_ROOT / "assets" / "customers" / "account.md"'
  ].join('\n');
  const constants = moduleConstants([settings]);
  const helper = 'def read_file_safe(path: Path) -> str:\n    try:\n        return path.read_text(encoding="utf-8")\n    except FileNotFoundError:\n        return ""';
  const caller = 'def read_customers() -> str:\n    path = settings.customers_file.expanduser()\n    return read_file_safe(path if path.is_absolute() else REPO_ROOT / path)\n\ndef judge():\n    customers_path = settings.customers_account_path\n    return customers_path.read_text(encoding="utf-8")';
  const texts = new Map([['utils.py', helper], ['invoices.py', caller], ['settings.py', settings]]);
  const steps = [{ file: 'invoices.py', symbol: 'read_customers', line_start: 1, line_end: 3 }, { file: 'invoices.py', symbol: 'judge', line_start: 5, line_end: 7 }];
  const tree = { nodes: [
    { id: 'a', file: 'invoices.py', symbol: 'read_customers', line: 1, end: 3, calls: ['h'] },
    { id: 'h', file: 'utils.py', symbol: 'read_file_safe', line: 1, end: 5, calls: [] },
    { id: 'j', file: 'invoices.py', symbol: 'judge', line: 5, end: 7, calls: [] }
  ] };
  assert.equal(constants.get('customers_file')[0].v, 'DEFAULT_CUSTOMERS_FILE');
  const data = partData({ steps, tree, texts, listFiles: () => ['assets/customers/pricing.md', 'assets/customers/account.md', 'docs/account.md'] });
  assert.deepEqual(data.map(item => [item.pattern, item.reads, item.examples]), [
    ['assets/customers/account.md', ['invoices.py#judge'], ['assets/customers/account.md']],
    ['assets/customers/pricing.md', ['invoices.py#read_customers'], ['assets/customers/pricing.md']]
  ], 'the helper\'s own {path} is not a separate box');
});

test('Java, Go and Rust reads and writes become path patterns too (comments, lifetimes and := included)', () => {
  const java = `class Terms {
  private static final String TERMS = "terms.md";
  // Files.readString(Path.of("ignored.md")) in a comment is not a read.
  String load(Path dir) throws IOException {
    String text = Files.readString(Paths.get(dir.toString(), TERMS));
    List<String> rows = Files.readAllLines(dir.resolve("customers/account.csv"));
    try (BufferedReader in = new BufferedReader(new FileReader(new File(dir.toFile(), "ledger.json")))) { in.readLine(); }
    Files.writeString(Path.of("out", "invoices.md"), text);
    new FileWriter(outDir + "/report.txt").close();
    return text;
  }
}`;
  assert.deepEqual(found(java, { lang: 'java' }), [
    ['read', '{dir}/terms.md', 'md'], ['read', '{dir}/customers/account.csv', 'csv'], ['read', '{dir}/ledger.json', 'json'],
    ['write', 'out/invoices.md', 'md'], ['write', '{outDir}/report.txt', 'txt']]);
  const go = `package terms
// os.ReadFile("ignored.md")
func Load(dir string) error {
	path := filepath.Join(dir, "terms.md")
	data, err := os.ReadFile(path)
	f, _ := os.Open(filepath.Join(dir, "customers", "account.csv"))
	out, _ := os.OpenFile(filepath.Join(dir, "log.txt"), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0644)
	_ = os.WriteFile(fmt.Sprintf("%s/invoices.json", dir), data, 0644)
	return err
}`;
  assert.deepEqual(found(go, { lang: 'go' }), [
    ['read', '{dir}/terms.md', 'md'], ['read', '{dir}/customers/account.csv', 'csv'], ['write', '{dir}/log.txt', 'txt'], ['write', '{dir}/invoices.json', 'json']]);
  const rust = `use std::fs;
/// fs::read_to_string("ignored.md")
pub fn load<'a>(dir: &'a Path) -> Result<String> {
    let terms = fs::read_to_string(dir.join("terms.md"))?;
    let rows = csv::Reader::from_path(dir.join("customers").join("account.csv"))?;
    let file = File::open(Path::new("data").join("ledger.json"))?;
    fs::write(format!("{}/invoices.md", dir.display()), &terms)?;
    let mut out = File::create(dir.join("report.txt"))?;
    Ok(terms)
}`;
  assert.deepEqual(found(rust, { lang: 'rust' }), [
    ['read', '{dir}/terms.md', 'md'], ['read', '{dir}/customers/account.csv', 'csv'], ['read', 'data/ledger.json', 'json'], ['write', '{dir}/invoices.md', 'md'], ['write', '{dir}/report.txt', 'txt']]);
  // Python's // is division, not a comment.
  assert.deepEqual(found('half = n // 2\nopen(root / "terms.md")', { lang: 'python' }), [['read', '{root}/terms.md', 'md']]);
});

test('a part\'s data in Java, Go and Rust: helpers that take a path, constants, parameters typed either side', () => {
  const { paramsOf } = require('../src/stages/datafiles.ts');
  assert.deepEqual(paramsOf('String readText(final Path file, int max) {'), ['file', 'max']);
  assert.deepEqual(paramsOf('func readText(file string, max int) string {'), ['file', 'max']);
  assert.deepEqual(paramsOf('fn read_text(file: &Path, max: usize) -> String {'), ['file', 'max']);
  assert.deepEqual(paramsOf('def read_text(self, file: Path, max=3):'), ['file', 'max']);
  const { moduleConstants } = require('../src/stages/datafiles.ts');
  const constants = moduleConstants([
    'public class C {\n  private static final String TERMS_FILE = "terms.md";\n}',
    'package x\nconst ledgerFile = "ledger/ledger.json"\n',
    'pub const INVOICES: &str = "invoices.md"; // the invoice list'
  ]);
  assert.deepEqual([...constants.keys()].sort(), ['INVOICES', 'TERMS_FILE', 'ledgerFile']);
});

test('an unclosed quote before many backslashes scans in linear time', () => {
  // The string pattern once matched a backslash two ways and backtracked exponentially.
  const text = "const pattern = /['\"]/;\nconst x = '" + '\\\\'.repeat(400) + '\nfs.readFileSync("data/out.json");\n';
  const started = Date.now();
  const found = fileAccess(text, { lang: 'js' });
  assert.ok(Date.now() - started < 1000, 'finishes at once');
  assert.ok(Array.isArray(found));
});

test('a path name set in two functions of a file: each read uses the value set before it, one entry per line', () => {
  const code = `
def load_rules(root, name):
    path = root / "rules" / f"{name}.md"
    return path.read_text(encoding="utf-8")


def load_notes(root, name):
    path = root / "notes" / f"{name}.txt"
    return path.read_text(encoding="utf-8")
`;
  const reads = fileAccess(code, { lang: 'python', every: true }).filter(item => item.mode === 'read').map(item => [item.pattern, item.line]);
  assert.deepEqual(reads, [['{root}/rules/{name}.md', 4], ['{root}/notes/{name}.txt', 9]]);
});
