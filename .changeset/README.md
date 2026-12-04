# Changesets

Every pull request that changes a package adds a changeset: `npm run changeset`, pick the
package (`yamori` for core, `yamori-vscode` for the extension), the bump, and one line for
the changelog. While core is on 0.x, a breaking change to a lean MCP tool's name, input or
output is a **minor** bump marked **BREAKING**; additions and fixes are patches.

Merging to `main` makes the release workflow open a "Version packages" pull request.
Merging that one publishes core to npm (with provenance) and, when the extension's version
changed, the extension to the VS Code Marketplace and Open VSX. See
[docs/development.md](../docs/development.md#releases).
