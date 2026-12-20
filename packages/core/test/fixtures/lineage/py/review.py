from dataclasses import dataclass

from .llm import ask_model
from .write import plan


def read(path, what):
    if not path.is_file():
        raise ValueError(f"{what} not found")
    return path.read_text()


@dataclass
class Job:
    outline: str
    guidance: str = ""

    def inputs(self):
        return {"outline": self.outline, "guidance": self.guidance, "draft": "unused"}


def start(folder, settings):
    outline_file = folder / "outline.md"
    job = Job(outline=read(outline_file, "outline").split("\n## END")[0].strip())
    job.guidance = plan(job.outline, settings)
    return review(job, settings)


def review(job: Job, settings):
    parts = {k: v for k, v in job.inputs().items() if k not in {"draft"}}
    text = "\n\n".join(f"<{k}>\n{v}\n</{k}>" for k, v in parts.items())
    return ask_model([{"role": "user", "content": text}], settings.review.model)
