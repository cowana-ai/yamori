// The parsed code of the last few files a step was opened in, so the other steps of a file are read
// from the same parse. Parsing a file of some thousand lines takes most of the time a click does.
type Tree<Node> = { rootNode: Node; delete(): void };

// A big file's tree takes tens of megabytes: a few, and not for long after the last look.
const KEPT = 4;
const IDLE_MS = 90_000;

export class StepTrees<Node> {
  private readonly kept = new Map<string, { text: string; tree: Tree<Node>; root: Node }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  parses = 0;

  /** The file's code as parsed from exactly this text. Use it before the next await: a later file can take its place. */
  root(file: string, text: string, parse: () => Tree<Node> | null): Node | undefined {
    this.idle();
    const known = this.kept.get(file);
    this.kept.delete(file);
    if (known?.text === text) {
      this.kept.set(file, known);
      return known.root;
    }
    known?.tree.delete();
    const tree = parse();
    this.parses++;
    if (!tree) return undefined;
    const root = tree.rootNode;
    this.kept.set(file, { text, tree, root });
    for (const [other, one] of this.kept) {
      if (this.kept.size <= KEPT) break;
      one.tree.delete();
      this.kept.delete(other);
    }
    return root;
  }

  clear(): void {
    clearTimeout(this.timer);
    for (const one of this.kept.values()) one.tree.delete();
    this.kept.clear();
  }

  private idle(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.clear(), IDLE_MS);
    this.timer.unref?.();
  }
}
