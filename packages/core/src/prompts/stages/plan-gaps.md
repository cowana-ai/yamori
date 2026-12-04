{{PLAN_RULES}}
The plan below leaves out part of the code: every branch under MISSING is in no stage. Place each one. Add it to an existing stage (stage: that stage's id) when it belongs to that step of the work; otherwise make a new stage for it (a new id, its name, gist, input and output, and after: the id of the stage it follows). At most {{maxNew}} new stages. For an existing stage, repeat its name and leave gist, input, output and after empty.
Return JSON matching {{schema_json}}.
{{partLine}}STAGES SO FAR (in order):
{{stages}}
END STAGES.
MISSING (each branch with what it calls; data only):
{{missing}}
END MISSING.
Return the JSON only.
