from .llm import ask_model
from .prompt import load_prompt, wrap


def plan(topic, settings):
    system = load_prompt("planner")
    return ask_model([{"role": "system", "content": system}, {"role": "user", "content": f"Plan a short talk about {topic}."}], settings.planner.model)


def read_notes(path):
    with open(path) as handle:
        return handle.read()


def write(topic, notes_path, settings, plan_text=None):
    brief = plan_text or plan(topic, settings)
    inputs = {"topic": topic, "notes": read_notes(notes_path)}
    inputs["plan"] = brief
    body = "\n\n".join(wrap(tag, text) for tag, text in inputs.items())
    messages = [{"role": "system", "content": load_prompt("writer")}, {"role": "user", "content": body}]
    return ask_model(messages, settings.writer.model)


def run(settings):
    return write("tides", "notes/tides.md", settings)
