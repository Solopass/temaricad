# TemariCad

A local-first 2D precision drafting program for Windows 11 and macOS, modelled on the classic early-1990s Mac 2D CAD programs. Built with Bun, React 19, Zustand and Tauri v2.

## Run it

```sh
bun install
bun run dev          # web UI at http://127.0.0.1:5183
bun run tauri dev    # desktop window (first Rust build takes about a minute)
```

## Check it

```sh
bun test             # kernel, store and file-format tests in test/
bun run typecheck
```

Pull requests run both checks in CI (`.github/workflows/ci.yml`). Every push to `main` also builds and deploys the web version to GitHub Pages.

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): feature contract, data model and decisions
- [PLAN.md](PLAN.md): status and what is not done yet
