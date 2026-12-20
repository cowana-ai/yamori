from concurrent.futures import ThreadPoolExecutor

from llm import complete_with_repair

PROMPTS = {"INTRO": "intro-notes", "OUTRO": "outro-notes"}
MAX_WORDS = 250


def draft_part(section, notes):
    """Plan one section with the planner model."""
    name = PROMPTS.get(section, "main-notes")

    def validate(reply):
        return reply, [] if reply.strip() else ["Return a nonblank plan"]

    result = complete_with_repair(name, notes, validate, rounds=3)
    if result is None:
        raise RuntimeError("Planning failed; nothing was written")
    return result


def draft_all(sections, notes):
    """Plans every section side by side."""

    def one(section):
        return draft_part(section, notes)

    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(one, sections))


def pick_checker(section):
    if section == "INTRO":
        return check_intro
    if section == "OUTRO":
        return check_outro
    return check_block


def check_intro(text):
    return text


def check_outro(text):
    return text


def check_block(text):
    return text


def trim(text, words):
    if words > MAX_WORDS:
        return text[:MAX_WORDS]
    return text


def guarded(path, data):
    if path is None:
        return None
    if not data:
        return []
    if isinstance(data, str):
        data = [data]
    if path.is_file():
        return data
    return data


def parse_retry_header(value):
    return int(value or 0)
