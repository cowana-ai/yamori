from openai import OpenAI


def chat(client: OpenAI, messages: list[dict]) -> str:
    reply = client.chat.completions.create(model="gpt-test", messages=messages)
    return reply.choices[0].message.content
