# Contributing

1. `pnpm install`, then `pnpm lint && pnpm typecheck && pnpm test` must pass.
2. Every new permission check needs a fixture token that triggers it **and** a clean fixture that doesn't.
3. Report wording: describe what the code allows, with evidence. Never write "safe".
4. No secrets in commits. RPC keys go in `.env` (gitignored).
