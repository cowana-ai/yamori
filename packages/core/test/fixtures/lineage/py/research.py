import openai

OUTLINE = "Plan a talk.\n\nBrief:\n{brief}\n\nResearch:\n{research}\n\nAvoid:\n{avoid}"
DEPTH = 3


def gather(path):
    with open(path) as handle:
        return handle.read()


def outline(brief, notes_path, avoid=()):
    prompt = OUTLINE.format(brief=brief, research=gather(notes_path), depth=DEPTH, avoid=", ".join(avoid) or "<none>")
    client = openai.OpenAI()
    return client.chat.completions.create(model="gpt-5.2", messages=[{"role": "user", "content": prompt}])


def start():
    return outline("A short talk on tides.", "notes/tides.md")
