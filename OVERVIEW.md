# Antigravity Usage Auto-Refresh

Automatically triggers Paseo's built-in manual Antigravity (`agy`) usage refresh after Antigravity agent turns, protected by a configurable cooldown (default: 15 minutes).

- Updates Paseo's native Antigravity usage cache via `paseo usage inspect <id> --refresh` (no duplicate usage cards).
- Event-driven (`agent.turn.after` for `antigravity` only) rather than blind periodic polling.
- Optionally performs a single initial refresh on startup if Antigravity usage is still `not_fetched`.
- Configurable in **Settings → Antigravity Usage Refresh**.
