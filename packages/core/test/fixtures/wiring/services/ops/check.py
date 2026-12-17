import requests


def check(uid: str) -> None:
    requests.get(f"http://localhost:8080/v1/users/{uid}")
    requests.get("http://localhost:9090/billing/invoices/42")
