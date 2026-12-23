from .judging import ask_judge


def judge_tone(text: str, client) -> str:
    return ask_judge("tone", "article", text, client)


def judge_facts(text: str, client) -> str:
    return ask_judge("facts", "article", text, client)
