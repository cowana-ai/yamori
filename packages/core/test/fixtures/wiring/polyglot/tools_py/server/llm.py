"""The one model client: OpenAI-style chat over plain httpx."""
import httpx

HOST = "https://openrouter.ai/api/v1"


class Client:
    def __init__(self, model: str):
        self.model = model

    def chat(self, messages: list) -> dict:
        return self._post({"model": self.model, "messages": messages})

    def _post(self, payload: dict) -> dict:
        with httpx.Client() as http:
            return http.post(HOST + "/chat/completions", json=payload).json()
