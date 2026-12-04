---
"yamori": minor
---

**Hooks send less when the agent doesn't use them.** Search answers stay in full until the agent reads code an answer already sent; from then on that session gets names and lines only. Read answers name callers and callees without their code, and a session gets at most 6,000 characters. Calls an agent runs side by side now share one budget. Side by side on 36 questions: Claude Code's extra cost with the hooks went from +4% to even (25% fewer tool calls, 5% faster), Codex keeps 3% fewer priced tokens, answers unchanged.
