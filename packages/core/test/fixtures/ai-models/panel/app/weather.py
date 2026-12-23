import httpx
from .settings import GATEWAY_KEY


async def forecast(city):
    async with httpx.AsyncClient() as client:
        return await client.get(f"https://weather.example/{city}")
