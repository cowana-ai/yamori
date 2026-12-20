from .judging import ask_judge


def judge_headline(title: str, client) -> str:
    return ask_judge("tone", "headline", title, client)
