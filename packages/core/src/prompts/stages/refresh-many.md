{{REFRESH_RULES}}
Several stages of one part changed. Update each stage on its own, exactly as you would if it were the only stage given, and return one result per stage, with its id, in the order given.
Return JSON matching {{schema_json}}.
STAGES (each with its steps in order, where depth 1 and 2 are what a step calls, and its changed files sorted by path): {{stages_json}}
Return the stages JSON only.
