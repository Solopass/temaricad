# TemariCad: notes for Claude

Design and data model: `ARCHITECTURE.md`. Status: `PLAN.md`.

## Chats and project threads
- One chat or thread per phase or feature. When a phase finishes, summarize what's done and what's next, then start a new one.
- Opus only plans. Once the plan is approved, stop and build in a new Sonnet chat or thread, unless the owner says to continue.
- Run `bun test` and `bun run typecheck` before saying it's done.
- This repo is public: never put private notes in tracked files, commits or pull requests.
