from .llm import Client


def judge_image(client: Client, picture: str) -> dict:
    return client.chat([{"role": "user", "content": picture}])
