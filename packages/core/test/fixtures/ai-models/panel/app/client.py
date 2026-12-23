import asyncio
import httpx
from .settings import GATEWAY_KEY, GATEWAY_URL


async def ask_one(model, messages):
    async with httpx.AsyncClient() as client:
        reply = await client.post(
            GATEWAY_URL,
            headers={"Authorization": f"Bearer {GATEWAY_KEY}"},
            json={"model": model, "messages": messages},
        )
        return reply.json()["choices"][0]["message"]


async def ask_everyone(models, messages):
    replies = await asyncio.gather(*[ask_one(model, messages) for model in models])
    return dict(zip(models, replies))
