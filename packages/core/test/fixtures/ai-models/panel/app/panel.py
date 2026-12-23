from .client import ask_everyone, ask_one
from .settings import EDITOR, PANEL


async def first_answers(question):
    replies = await ask_everyone(PANEL, [{"role": "user", "content": question}])
    return [{"model": model, "reply": reply["content"]} for model, reply in replies.items()]


async def final_answer(question, answers):
    prompt = f"""You are the editor of a panel of models. Several of them have answered a question.

Question: {question}

Their answers:
{answers}

Write one clear, complete answer that keeps what is right in each and drops what is wrong."""
    reply = await ask_one(EDITOR, [{"role": "user", "content": prompt}])
    return {"model": EDITOR, "reply": reply["content"]}


async def name_the_chat(question):
    prompt = f"""Write a title of three to five words for a conversation that starts with this question.
No quotes and no full stop at the end.

Question: {question}"""
    reply = await ask_one("google/gemini-2.5-flash", [{"role": "user", "content": prompt}])
    return reply["content"].strip()


async def rate_answers(question, answers):
    prompt = f"""Rate each answer from 1 to 10 and say why, best answer first.

Question: {question}

Answers:
{answers}"""
    replies = await ask_everyone(PANEL, [{"role": "user", "content": prompt}])
    ratings = []
    for model, reply in replies.items():
        if reply is not None:
            words = reply.get("content", "")
            ratings.append({"model": model, "rating": words})
    seats = {f"Seat {seat}": answer["model"] for seat, answer in enumerate(answers)}
    return ratings, seats


async def sum_up(ratings, seats):
    prompt = f"""Say in two sentences which answer the panel liked best.

Ratings:
{ratings}

Who sat where:
{seats}"""
    reply = await ask_one(EDITOR, [{"role": "user", "content": prompt}])
    return reply["content"]


async def run_panel(question):
    answers = await first_answers(question)
    ratings, seats = await rate_answers(question, answers)
    return await sum_up(ratings, seats)
