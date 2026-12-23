from pathlib import Path

from .llm import chat

JUDGES_DIR = Path(__file__).parent / "judges"
PAGES_DIR = Path(__file__).parent / "pages"


def ask_judge(kind: str, page: str, text: str, client) -> str:
    """Asks one judge about a text: its rules and the page's rules are picked by the names it is given."""
    system = "\n\n".join(
        [
            (JUDGES_DIR / kind / "judge.md").read_text(encoding="utf-8"),
            (PAGES_DIR / f"{page}.md").read_text(encoding="utf-8"),
        ]
    )
    messages = [{"role": "system", "content": system}, {"role": "user", "content": f"<text>\n{text}\n</text>"}]
    return chat(client, messages)
