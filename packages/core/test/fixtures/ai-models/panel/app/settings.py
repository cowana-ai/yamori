import os

GATEWAY_KEY = os.getenv("GATEWAY_KEY")

# Everyone who answers.
PANEL = [
    "openai/gpt-5.2",
    "x-ai/grok-4",
]

EDITOR = "anthropic/claude-sonnet-4.5"

GATEWAY_URL = "https://openrouter.ai/api/v1/chat/completions"
