from pathlib import Path

ROOT = Path(__file__).parent.parent.parent
STYLE = ROOT / "assets"


@mcp.tool()
def summarize(text: str) -> str:
    guide = (STYLE / "style/guide.md").read_text()
    return guide[:10] + text


@mcp.tool()
def apply_feedback(notes: str) -> str:
    return notes


@app.get("/api/items/{item_id}", response_model=dict)
def item(item_id: str) -> dict:
    return {"id": item_id}


def write_outline(topic_dir: Path, text: str) -> None:
    with open(topic_dir / "outline.md", "w") as out:
        out.write(text)
