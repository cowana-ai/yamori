import typer

cli = typer.Typer()


@cli.command()
def approve(topic: str) -> None:
    print("approved", topic)


def main() -> None:
    cli()
