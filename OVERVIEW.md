# Antigravity Usage Auto-Refresh

Automatically triggers Paseo's built-in manual Antigravity (`agy`) usage refresh using configurable **active** (default: 5 minutes) and **idle** (default: 60 minutes) intervals.

- Updates Paseo's native Antigravity usage cache via `paseo usage inspect <id> --refresh` (no duplicate usage cards).
- Switches from **Idle** to **Active** on Antigravity turns (`agent.turn.before` / `agent.turn.after`), performs a trailing refresh after the last turn, and returns to **Idle**.
- Optionally performs a single initial refresh on startup if Antigravity usage is still `not_fetched`.
- Configurable in **Settings → Antigravity Usage Refresh** with live state, next scheduled refresh, and last event reason.
