import anthropic

client = anthropic.Anthropic()


def ask_model(prompt):
    return client.messages.create(model="claude-haiku-5-5", max_tokens=500, messages=[{"role": "user", "content": prompt}])


def complete_with_repair(name, notes, validate, rounds=2):
    for attempt in range(rounds + 1):
        reply = ask_model(name + notes)
        value, errors = validate(reply)
        if not errors:
            return value
    return None
