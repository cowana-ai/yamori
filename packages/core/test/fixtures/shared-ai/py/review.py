from concurrent.futures import ThreadPoolExecutor

from .checks import judge_facts, judge_tone


def review(article: str, client) -> list[str]:
    with ThreadPoolExecutor(max_workers=2) as pool:
        tone = pool.submit(judge_tone, article, client)
        facts = pool.submit(judge_facts, article, client)
        return [tone.result(), facts.result()]


def review_draft(client) -> list[str]:
    return review("A draft about tides.", client)
