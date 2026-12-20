from .llm import chat

SYSTEM = "You summarize an article in three short lines for a newsletter reader."


def summarize(prompt: str, client) -> str:
    messages = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}]
    return chat(client, messages)


def digest(article: str, client) -> str:
    return summarize(article, client)


def teaser(title: str, client) -> str:
    return summarize(f"Only the title: {title}", client)
