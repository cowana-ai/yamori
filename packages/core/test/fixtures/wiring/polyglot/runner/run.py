import subprocess
from pathlib import Path

ROOT = Path(__file__).parent.parent
PY_DIR = ROOT / "tools_py"
TS_DIR = ROOT / "tools_ts"
# Labels for a status screen: names, not calls.
LABELS = {"summarize": "Summary", "render_image": "Images"}


def run(tools, topic: str) -> None:
    tools.call("pyserver", "summarize", {"text": topic})
    subprocess.run(["uv", "--directory", str(PY_DIR), "run", "pywork", "approve", topic])
    subprocess.run(["npm", "--prefix", str(TS_DIR), "run", "cli", "--", topic])
