import httpx


def ask_model(messages, model):
    return httpx.post("https://api.openai.com/v1/chat/completions", json={"model": model, "messages": messages}).json()
