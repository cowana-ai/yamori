@app.get("/")
def main(data: dict) -> str:
    return data.get("test", "run")
