from .llm import ask_model
from .prompt import load_agent

AGENT = "pitch"


def write_pitch(topic, settings):
    agent = load_agent(AGENT)
    return ask_model([{"role": "system", "content": agent}, {"role": "user", "content": topic}], settings.agents.pitch.model)


def summarize(text, mode, settings):
    """Summarize a text for the archive. This docstring is long on purpose: it explains what the
    function does for a person reading the code, and is never sent to a model, so it must never
    be shown as part of what the model is told, however long it grows over time."""
    if mode == "pitch":
        text = text[:200]
    return ask_model([{"role": "user", "content": text}], settings.agents.pitch.model)
