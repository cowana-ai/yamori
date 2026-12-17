// What counts as a program OFFERING a name another program can use: a route, a tool, a
// command, a topic. Plain data, one row per framework family, matched by the last part
// of a call's or decorator's name in any language Yamori parses (wiring.ts). A new
// framework is a new row here, not new code. Nothing here names a project.

export type OfferKind = 'route' | 'tool' | 'command' | 'topic';
// Where the offered name is:
// path: the first string argument that looks like a URL path (/x), or a path keyword;
// name: the first string argument, or a name keyword, or else the decorated function's name;
// word: like name, but only its first word ("build <dir>" offers "build").
export type NameFrom = 'path' | 'name' | 'word';
export type OfferRule = {
  id: string;
  kind: OfferKind;
  // The last segment of the callee, decorator, annotation or attribute, case-insensitive.
  callee?: RegExp;
  // A struct or object field whose string value is the name (Go: cobra.Command{Use: "x"}).
  field?: RegExp;
  from: NameFrom;
  // Keyword arguments that may hold the name instead of a positional string.
  keywords?: string[];
  // The name must also look like this (a guard against everyday calls).
  shape?: RegExp;
  // Only in these grammars (graph.cjs GRAMMARS); all when absent.
  grammars?: string[];
};

const IDENT = /^[A-Za-z_][\w.:-]{1,80}$/;

export const OFFER_RULES: OfferRule[] = [
  // HTTP routes: FastAPI/Flask/Starlette decorators, Express/Koa/Hono/Fastify routers, Go
  // net/http, chi, gin, echo and fiber, Spring's @XMapping, actix/rocket attributes and
  // axum's .route. The path shape keeps dict.get("key") out.
  {
    id: 'http-route',
    kind: 'route',
    callee: /^(get|post|put|patch|delete|del|head|options|all|any|route|api_route|add_api_route|add_url_rule|handle|handlefunc|match|websocket|ws|[a-z]*mapping)$/i,
    from: 'path',
    keywords: ['path', 'rule', 'value', 'url'],
  },
  // Tools, prompts and resources an MCP or agent server registers (Python decorators,
  // TypeScript SDK calls), and similar RPC-style registrations.
  {
    id: 'tool',
    kind: 'tool',
    callee: /^(tool|register_?tool|add_?tool|server_?tool|prompt|register_?prompt|add_?prompt|resource|register_?resource|rpc|method|register_?method|expose)$/i,
    from: 'name',
    keywords: ['name'],
    shape: IDENT,
  },
  // Command-line subcommands: click/typer (@app.command), argparse (add_parser),
  // commander (.command('x <arg>')), yargs (.command('x')), clap's subcommand names.
  {
    id: 'subcommand',
    kind: 'command',
    callee: /^(command|add_parser|add_?command|subcommand|group)$/i,
    from: 'word',
    keywords: ['name'],
    shape: IDENT,
  },
  // Go's cobra: &cobra.Command{Use: "serve [flags]"}.
  { id: 'cobra-use', kind: 'command', field: /^Use$/, from: 'word', shape: IDENT, grammars: ['go'] },
  // Message topics and queues a consumer listens on. Names need a separator, so DOM-style
  // events ("click") never count.
  {
    id: 'topic',
    kind: 'topic',
    callee: /^(subscribe|consume|consumer|on_message|handle_message|task_queue|topic)$/i,
    from: 'name',
    keywords: ['topic', 'queue', 'subject', 'channel', 'name'],
    shape: /^(?![\d.:]+$)[A-Za-z][\w-]*[.:/_-][\w.:/-]+$/,
  },
];

// A switch/match label that is a route: case 'POST /api/build', case "/health".
export const CASE_ROUTE = /^(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(\/[\w\-./{}:*<>]*[A-Za-z][\w\-./{}:*<>]*)$/;

// HTTP methods a route rule's callee can name.
export const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

// Names too common to link two programs without more evidence (a folder, a server name).
export const COMMON_WORDS = new Set(
  'get set put post add list run start stop serve server dev build test tests check status main app api cli web ui init update delete remove create new open close read write save load next prev help version info debug data config default index home health ping all one none true false yes no ok on off up down in out'.split(
    ' ',
  ),
);

// Non-code files that are assets: read as text, shown in the reader.
export const ASSET_EXTENSIONS = new Set([
  '.md',
  '.mdx',
  '.txt',
  '.rst',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.prompt',
  '.jinja',
  '.j2',
  '.tmpl',
  '.hbs',
  '.mustache',
  '.csv',
  '.tsv',
  '.xml',
  '.html',
  '.svg',
  '.sql',
  '.graphql',
]);
// Files whose values may name another program's tools, commands or folders.
export const CONFIG_EXTENSIONS = new Set(['.json', '.yaml', '.yml', '.toml']);
// Tooling files: never assets, never a source of uses.
export const TOOLING_FILES =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum|composer\.lock|tsconfig[^/]*\.json|jsconfig[^/]*\.json|\.eslintrc[^/]*|eslint\.config\.[^/]*|biome\.jsonc?|\.prettierrc[^/]*|renovate\.json|\.?babelrc[^/]*|deno\.lock|turbo\.json|nx\.json|lerna\.json|\.markdownlint[^/]*|CHANGELOG\.md|LICENSE[^/]*|\.github\/.*)$/i;

// ---- AI calls: where code asks a model, without naming any project ----------------------
// Hosts of model APIs: a file that names one talks to a model.
export const AI_HOSTS =
  /(openrouter\.ai|api\.openai\.com|api\.anthropic\.com|api\.x\.ai|generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|api\.mistral\.ai|api\.groq\.com|api\.together\.(xyz|ai)|api\.deepseek\.com|api\.perplexity\.ai|api\.cohere\.(ai|com)|api\.fireworks\.ai|api\.replicate\.com|bedrock-runtime|openai\.azure\.com|(localhost|127\.0\.0\.1):11434)/i;
// Model SDKs a file imports or builds a client with.
export const AI_SDKS =
  /\b(OpenAI|AsyncOpenAI|AzureOpenAI|Anthropic|AsyncAnthropic|AnthropicVertex|GoogleGenerativeAI|GoogleGenAI|genai\.Client|Groq|AsyncGroq|Mistral|MistralClient|CohereClient|ChatOpenAI|ChatAnthropic|ChatGoogleGenerativeAI|ChatOllama|litellm|ollama\.chat|ollama\.generate|Replicate|InferenceClient)\b|from ["']openai["']|from ["']@anthropic-ai\/sdk["']|^\s*(import|from)\s+(openai|anthropic|google\.genai|google\.generativeai|litellm|ollama|groq|mistralai|cohere)\b/im;
// Calls that ask a model directly through an SDK.
export const AI_METHODS =
  /\.(chat\.completions|completions|responses|messages|images|embeddings|audio\.(speech|transcriptions))\.(create|generate|edit|stream|parse|variations)\s*\(|\.generate_?content(_async)?\s*\(|\.generateContent(Stream)?\s*\(|\bgenerate_?images?\s*\(|\blitellm\.a?completion\s*\(|\.(ainvoke|invoke)\s*\(\s*(\[|messages|prompt)/;
// Model names: a family, optionally behind a provider ("x-ai/grok-4", "openai/gpt-image-1").
export const MODEL_NAME =
  /^(?:[\w.-]+\/)?(gpt-[\w.:-]+|o[1-9](?:-[\w.-]+)?|chatgpt-[\w.-]+|dall-e-[\w.-]+|gpt-image-[\w.-]+|claude-[\w.:-]+|grok-[\w.:-]+|gemini-[\w.:-]+|gemma[\w.:-]*|imagen-[\w.-]+|llama[\w.:-]*|codellama[\w.:-]*|mistral[\w.:-]*|mixtral[\w.:-]*|ministral[\w.:-]*|codestral[\w.:-]*|qwen[\w.:-]*|deepseek[\w.:-]*|command-[\w.:-]+|sonar[\w.:-]*|flux[\w.:-]*|stable-diffusion[\w.:-]*|sdxl[\w.:-]*|whisper[\w.:-]*|text-embedding-[\w.:-]+|embed-[\w.:-]+|phi-?[\d][\w.:-]*|kimi[\w.:-]*|glm-[\w.:-]+)$/i;
// A program or package named after a model family (llama-server, claude-code, gemini-cli) is
// not a model.
const PROGRAM_END = /[-_.](?:server|code|cli|sdk|api|client|proxy|cpp|py|js|ts|agent|agents|desktop|app|web|ui|bot|hub|router|gateway|runner|tool|tools|plugin|extension|config|settings)$/i;
export const isModelName = (value: string) => MODEL_NAME.test(value) && !PROGRAM_END.test(value);
// Model output that is a picture, not text.
export const IMAGE_MODEL = /image|dall-e|imagen|flux|diffusion|sdxl/i;
