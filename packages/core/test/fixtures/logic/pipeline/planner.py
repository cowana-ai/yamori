from concurrent.futures import ThreadPoolExecutor

from llm import generate_with_repair

PROMPTS = {"HOOK": "hook-ideas", "ENDING": "ending-ideas"}
MAX_WORDS = 250


def plan_section(section, notes):
    """Plan one section with the planner model."""
    name = PROMPTS.get(section, "body-ideas")

    def validate(reply):
        return reply, [] if reply.strip() else ["Return a nonblank plan"]

    result = generate_with_repair(name, notes, validate, rounds=3)
    if result is None:
        raise RuntimeError("Planning failed; nothing was written")
    return result


def plan_all(sections, notes):
    """Plans every section side by side."""

    def one(section):
        return plan_section(section, notes)

    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(one, sections))


def pick_checker(section):
    if section == "HOOK":
        return check_hook
    if section == "ENDING":
        return check_ending
    return check_block


def check_hook(text):
    return text


def check_ending(text):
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


def parse_retry_after(value):
    return int(value or 0)
