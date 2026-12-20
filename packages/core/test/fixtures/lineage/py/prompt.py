from pathlib import Path

PROMPTS = Path(__file__).parent / "prompts"


def load_prompt(name):
    return (PROMPTS / f"{name}.md").read_text()


def wrap(tag, text):
    return f"<{tag}>\n{text.strip()}\n</{tag}>"
