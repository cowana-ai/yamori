from pathlib import Path

PROMPTS = Path(__file__).parent / "agents"


def load_prompt(name: str) -> str:
    return (PROMPTS / f"{name}.md").read_text()
