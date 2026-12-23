from .llm import ask_model
from .prompt import load_prompt

AGENT = "blurb"


def write_blurb(topic, settings):
    agent = load_prompt(AGENT)
    return ask_model([{"role": "system", "content": agent}, {"role": "user", "content": topic}], settings.agents.blurb.model)


def summarize(text, mode, settings):
    """Summarize a text for the archive. This docstring is long on purpose: it explains what the
    function does for a person reading the code, and is never sent to a model, so it must never
    be shown as part of what the model is told, however long it grows over time."""
    if mode == "blurb":
        text = text[:200]
    return ask_model([{"role": "user", "content": text}], settings.agents.blurb.model)


def _writer_for(kind):
    return {"INTRO": "intro-writer"}.get(kind, "body-writer")


def write_part(kind, notes, settings):
    agent = load_prompt(_writer_for(kind))
    return ask_model([{"role": "system", "content": agent}, {"role": "user", "content": notes}], settings.agents.blurb.model)
