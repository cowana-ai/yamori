# Spec: Yamori everywhere (replaces C10)

Replaces milestone C10 in `core-mcp-spec.md`. C11 and C12 are unchanged. Grounded in `cowana-ai/yamori` branch `core/c1-c9` (PR #14, `8ac9b3f`) as of 30 Nov 2026 (Europe/London). Work on a branch from `core/agent-opt` if it is available, otherwise from `core/c1-c9`. One commit per milestone, full test suite after each, no publish, no `main`, no version bump.

The C8 benchmark showed Yamori MCP does not save agents tokens. The product is now visual: agents should *show* users the shared map, inside whatever app they are already in.

**Goal.** One Your System map, in three places, from one web bundle: inline in agent apps that support MCP Apps; in the VS Code / Cursor panel, as today; and in a browser via `yamori serve`, for hosts that cannot render a UI.

**Non-goals.** No new lean tool (`show_map` is not needed). No hosted service. No rewrite of the map in React. Steer, which writes code, stays in the extension behind workspace trust. The Step layer's KaTeX math can wait; System and Stage layers ship first.

**What it should feel like.** The user asks Claude or Cursor how training works. The agent calls `list_stages` or `get_stage` as it already does. In a host that supports MCP Apps, the Your System map appears in the chat, focused on that part, and the user can zoom, drag and open a stage. In VS Code the same bundle is the Your System panel. In Claude Code the same tool returns the usual lean JSON plus a `view` link that opens `yamori serve` in a browser. One shared SQLite db (`.yamori/yamori.db`) backs all three.

---

## 1. Host support (late November 2026)

MCP Apps is the official extension [SEP-1865](https://modelcontextprotocol.io/seps/1865-mcp-apps-interactive-user-interfaces-for-mcp), now the stable [2026-01-26 spec](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx). Identifier: `io.modelcontextprotocol/ui`. SDK: [`@modelcontextprotocol/ext-apps`](https://www.npmjs.com/package/@modelcontextprotocol/ext-apps) 2.0.4, which already peers with Yamori's `@modelcontextprotocol/server` 2.4.0.

A host that supports the extension advertises it in `capabilities.extensions["io.modelcontextprotocol/ui"]` with `mimeTypes: ["text/html;profile=mcp-app"]`. Hosts that do not simply ignore `_meta.ui` and use the text answer.

The official [extension support matrix](https://modelcontextprotocol.io/extensions/client-matrix) is community-maintained and self-reported (see also [mcpscore, 8 Nov 2026](https://mcpscore.dev/blog/mcp-apps-live-servers)). As of this writing:

| Host | Renders MCP Apps? | Notes and source |
|---|---|---|
| [Claude](https://claude.ai) (web) and [Claude Desktop](https://claude.ai/download) | Yes | Launch day, 26 Jan 2026 ([MCP blog](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)). Mobile uses a native WebView with extra limits. |
| [ChatGPT](https://chatgpt.com/) | Yes | "Fully compatible" since 22 Feb 2026. |
| [VS Code GitHub Copilot](https://code.visualstudio.com/) | Yes | Insiders on launch day, then Stable. |
| [Cursor](https://cursor.com/) | Yes | Cursor 2.6, 3 Mar 2026. |
| [Goose](https://block.github.io/goose/) (desktop) | Yes | Launch day. |
| [Microsoft 365 Copilot](https://www.microsoft.com/microsoft-365-copilot), [Postman](https://postman.com), [MCPJam](https://www.mcpjam.com/), [Archestra.AI](https://www.archestra.ai/), [Kiro Crew](https://kiro.dev/crew/), [Glean](https://www.glean.com/), [mcp-use](https://github.com/mcp-use/mcp-use) | Yes (claimed) | Official matrix only; do not treat as tested. |
| [Claude Code](https://claude.com/claude-code) | **No** | Text only. Codex and [OpenCode](https://opencode.ai/) are the same. These need `yamori serve`. |
| [MCP Inspector](https://github.com/modelcontextprotocol/inspector) | Partial | Useful for a first render, not a product claim. |

Re-check the matrix on the day E0 starts. The E0 spike should run in one *real* chat host Chingis already uses: Cursor or Claude Desktop, not Claude Code.

---

## 2. One map bundle, three transports

Today there is no `packages/web`. The Your System client lives in the extension:

- `packages/vscode/src/views/stages.js` (1,692 lines) — `mountStages`, `stagesHTML`, `stagesClient` (it still inlines helpers with `Function.prototype.toString`)
- `packages/vscode/src/views/map-view.js` (1,528) — `createLayeredView`
- `packages/vscode/src/views/map-scene.js`, `canvas.js`, `inside-view.js`
- The panel in `packages/vscode/src/panels/project-map.js` forwards `{ type: 'stages', message }`
- MCP is already in `packages/core/src/mcp/server.ts`, with lean tools under `packages/core/src/mcp/tools/`

Move the layered map client into a Vite app at `packages/web`, vanilla TypeScript, built once. Use `vite-plugin-singlefile` so the MCP Apps resource is one HTML document (`text/html;profile=mcp-app`). A small transport adapter speaks the same message names as `map-ui-spec.md` §10 (`map/open`, `map/stage`, `map/invalidate`, `decide`, and so on):

1. **MCP Apps.** JSON-RPC 2.0 over `postMessage` with the host, via `App` from `@modelcontextprotocol/ext-apps` (`app.connect()`, `app.ontoolresult`, `app.callServerTool()`). The iframe is sandboxed (`allow-scripts`, `allow-same-origin`). Default CSP sets `connect-src 'none'`. **The view must not fetch `yamori serve` or any other URL.** Data arrives as `ui/notifications/tool-result` and through host-proxied `tools/call`. Do not declare `connectDomains` for localhost.
2. **VS Code webview.** Today's `postMessage` bridge to the extension host / controller. File jumps and Steer stay here.
3. **HTTP + SSE** for `yamori serve`. `fetch` the map payload, subscribe to the `events` table from core spec §9. Approve and reject send the token in a header.

Theming: map host CSS variables (MCP Apps) or the existing `--vscode-*` / `--st-*` palette onto the same roles. Prefer a tall inline view, or `ui/request-display-mode` for fullscreen, because a zoomable map sits poorly in a short chat card.

---

## 3. MCP Apps on existing tools

Register one resource, `ui://yamori/map`, with `registerAppResource` and mime `text/html;profile=mcp-app` (`RESOURCE_MIME_TYPE`). Attach it to the four map tools through `_meta.ui.resourceUri` (not the deprecated `_meta["ui/resourceUri"]`):

- `list_stages` — parts layer, or one part's stages
- `get_stage` — that stage focused
- `propose_change` — the plan map
- `what_changed` — changed stages highlighted

`find`, `explain_file` and `add_note` stay text-only for now. The editor-profile tool `show_in_yamori` already opens the VS Code panel; leave it there.

Keep the lean text answer exactly as it is (minified JSON, no `structuredContent`, budgets unchanged). Add a compact `focus` object on that JSON so the view can read it from `ui/notifications/tool-result`:

```json
{"system":"A GPT trainer and a sampling script","parts":[...],"links":[...],"focus":{"kind":"system","part":"training-runner","highlight":["train-loop"]}}
```

`kind` is `system` | `stage` | `plan` | `changes`. `part`, `stages` and `highlight` are optional ids. When the host has no UI capability, this JSON is still the whole answer (E5 may add a short `view` URL).

Wire it with the SDK, not a hand-rolled bridge: `registerAppTool` / `registerAppResource` from `@modelcontextprotocol/ext-apps/server`, and in the view `new App({ name: "Yamori map", version })`, `app.connect()`, `app.ontoolresult`, `app.callServerTool()`. Use `getUiCapability()` only to decide whether to append the `view` URL, not whether to register the resource. Advertise `io.modelcontextprotocol/ui`. Wrap these helpers around the existing `createServer` in `packages/core/src/mcp/server.ts`; do not rewrite the server.

Tool descriptions stay ≤ 30 words. Do not spend that budget on "the host will show a map" unless a contract test still has room. The whole lean `tools/list` response, `_meta` included, stays ≤ 900 tokens. Prefer adding only `_meta.ui`. No new lean tool. App-only tools (`visibility: ["app"]`) for approve and reject do not appear in the model's tool list.

In the app the user can zoom, drag, open a stage (which calls `get_stage` through the host), and approve or reject a plan (app-only `tools/call` into today's `decide` path). Live updates are a refresh via `list_stages` / `what_changed`, or an app-only events read — never a direct network call. A later click may send `ui/update-model-context` with the focused stage so the agent sees where the user is looking (open question 5). File jumps and Steer are not available in this sandbox.

---

## 4. `yamori serve` (fallback)

For Claude Code, Codex, and any other text-only host, and for opening the map from a terminal. Same security as core spec §10 rule 8:

- Bind `127.0.0.1` only, random port (`--port` default 0), random token in the URL
- Check the `Host` header (DNS rebinding), send no CORS headers
- Read-only except approve and reject, which need the token in a header
- Serve the same `packages/web` bundle; live updates over SSE

`yamori serve [--open]` remains the human command. The MCP process may also bind this server when the client has no UI capability, so the `view` link works without a second process. Adding `@modelcontextprotocol/ext-apps` is allowed as a fifth core runtime dependency (core spec §2); Vite and the singlefile plugin stay devDependencies of `packages/web`.

---

## 5. Constraints

- Lean text answers and the 900-token `tools/list` budget stay in force (core spec §5.3). Contract tests must still pass.
- Security: core spec §10. The map bundle is self-contained (no CDN). Default MCP Apps CSP is enough; do not loosen it. The view is untrusted HTML from our own package, but notes and source shown inside it are still project data (rule 5).
- Bundle budget: the MCP Apps HTML is ≤ 400 KB uncompressed without KaTeX. Do not ship `vendor/katex.min.js` (~274 KB) in the app resource. Official hosts allow several MB; we stay well under.
- VS Code Your System behaviour stays as in 0.28 / the current extension. The VSIX still ships zero runtime npm dependencies; it embeds the built web bundle.
- Message names stay those in `map-ui-spec.md` §10, so the controller and the three transports do not drift.

---

## 6. Milestones

Sized for a solo founder. Stop if a milestone's acceptance check fails. E0 is a day or two; E1 and E5 are the longest; E6 is a wrap-up, not a new feature.

**E0. Host check and a static spike** (1–2 days). Re-check the matrix. Ship a throwaway single-file HTML of a static nanoGPT parts/stages map as `ui://yamori/map` on `list_stages` (a spike branch or the ext-apps example host is fine). Render it in Cursor or Claude Desktop. **Accept:** the static map appears inline in that host after `list_stages`; a text-only client still gets only the lean JSON. Do not merge the spike as-is. If the chosen host cannot render it, try the other one before changing the plan.

**E1. Shared bundle; the VS Code panel still works** (several days). Create `packages/web`, move the files in §2, replace `Function.prototype.toString` inlining with a real Vite build, and implement the VS Code transport (HTTP/SSE can be a stub until E5). **Accept:** existing map / stages tests pass; Your System in the extension looks and behaves as before; the built bundle is what the webview loads; `npm test` is green.

**E2. Attach the map to the four tools** (2–3 days). Register the resource, `_meta.ui`, `focus` on the JSON, and capability advertising, wrapped around `createServer`. **Accept:** MCP contract tests still pass, including the 900-token `tools/list` budget; in the E0 host, `list_stages` on nanoGPT shows the *live* map, focused correctly; `get_stage` and `what_changed` focus as in §3; a text-only client gets the same JSON as C9 (no broken clients).

**E3. In-app navigation** (2–3 days). Zoom, drag, open a stage via `app.callServerTool`, refresh after notes or changes, host theming. System and Stage layers are required; the Step layer is optional if it threatens the bundle budget. **Accept:** the user can move around the map in the host without a new agent turn for every click; opening a stage shows its steps; a note added from another process appears after a refresh.

**E4. Plan review in the app** (1–2 days). `propose_change` focuses the plan map. App-only approve / reject tools write the shared DB through today's decide path. Steer stays in the extension. **Accept:** an approve or reject in the host is visible in the VS Code panel without a reload (events poll, core spec §9).

**E5. `yamori serve` fallback** (several days). `packages/core/src/cli/serve.ts` as in §4, plus the HTTP/SSE transport. Text answers for the four tools gain a short `view` URL when the host has no UI capability, still within budget. **Accept:** the §10 host-check and token tests pass; tokenless approve / reject fail; a Claude Code (or other text-only) session gets a link that opens the same map in a local browser.

**E6. Docs and gate** (a day). A short demo in `docs/agents.md`: an agent explains nanoGPT, the map appears in Cursor or Claude, and a terminal agent gets a serve link. CI checks bundle size and `tools/list` budget. **Accept:** the same bundle renders in one real MCP Apps host, in the VS Code panel, and via `yamori serve`. Then stop and ask before publishing.

---

## 7. Risks

| Risk | What to do |
|---|---|
| Claude Code, Codex and other terminal agents never render a UI. | E5 is part of "everywhere", not optional. |
| The official matrix is self-reported; a "supported" host may mis-render the map. | E0 is a go/no-go on a real host before E1 gets large. |
| Default CSP blocks all network from the iframe. | All data goes through the host. Never point the app at localhost. |
| Chat cards are short; Claude's design guidelines dislike nested scrolling. | Request a tall size or fullscreen; offer a compact "card" summary if the host clips the map. |
| `_meta` on four tools blows the 900-token `tools/list` budget. | Keep descriptions as they are; add only `_meta.ui`; cut elsewhere if a contract test fails. |
| Inlining helpers with `toString` breaks once the client is a Vite module. | E1 replaces that path; keep a test that the webview still has `lineDiff` / `stepSearch` behaviour. |
| `registerAppTool` may not drop straight onto Yamori's current `createServer` helper. | Wrap the existing registration; do not rewrite the MCP server. |
| File jumps and Steer cannot run inside a sandboxed chat iframe. | Leave them on the VS Code transport. |

---

## 8. Open questions

1. E0 host: Cursor or Claude Desktop? Pick the one Chingis can log into on day one.
2. Should the MCP process auto-bind `yamori serve` for text-only clients (preferred in E5), or only start it when the user runs the command?
3. Attach `find` / `explain_file` to the map later, focused on the hit's stage, or leave them text-only?
4. Is a compact inline "card" (part name, stage list, one "open map" control) needed for hosts that clip a full canvas?
5. When the user focuses a stage in the app, should we always call `ui/update-model-context`, or only when they ask the agent something?

---

## 9. References

- Spec: [SEP-1865](https://modelcontextprotocol.io/seps/1865-mcp-apps-interactive-user-interfaces-for-mcp), stable [2026-01-26 apps.mdx](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx), [docs / quickstart](https://apps.extensions.modelcontextprotocol.io/api/documents/Quickstart.html)
- SDK: [`@modelcontextprotocol/ext-apps`](https://www.npmjs.com/package/@modelcontextprotocol/ext-apps) 2.0.4 (peers `@modelcontextprotocol/server` ^2.0.0)
- Hosts: [official extension matrix](https://modelcontextprotocol.io/extensions/client-matrix), [MCP Apps launch post](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/), [mcpscore audit, 8 Nov 2026](https://mcpscore.dev/blog/mcp-apps-live-servers)
- Yamori: this folder's `core-mcp-spec.md` §§3, 5, 9, 10, 15; `map-ui-spec.md` §10; repo `core/c1-c9`
