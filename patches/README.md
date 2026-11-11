# Dependency patches

Bun applies these patches on install through `patchedDependencies` in `package.json`. Each patch is tied to an exact version. When you upgrade a patched package, check whether upstream fixed the problem. Then either drop the patch or recreate it with `mise run patch <pkg>` and `mise run patch:commit <pkg>`, and update this file.

Every patch needs an entry here. Inside the patched code, mark the change with a `PATCH:` comment.

There are no patches at the moment.

The Foldkit DevTools MCP patches (`@foldkit/vite-plugin@0.27.1`, `@foldkit/devtools-mcp@0.24.1`) were dropped on the upgrade to Alchemy `2.0.0-beta.85`, Effect `4.1.3` and Foldkit `0.170.0`. Upstream fixed all three behaviors they worked around:

- `@foldkit/vite-plugin@0.29.0` always binds the relay on its own token-protected loopback listener, never on Vite's `httpServer`, so Alchemy's upgrade listener can't destroy its sockets.
- It generates the relay id with `SecureRandom.uuidV4()` (Effect 4.1), so the UUID hunk no longer applies.
- `@foldkit/devtools-mcp@0.26.0` replaced the persistent auto-reconnecting client with one that connects to registered relays on demand, so a dropped socket can't start a reconnect loop.

If the reconnect loop comes back under `alchemy dev`, check both entry points against a relay that accepts and immediately closes sockets before patching again.
