# CLAUDE.md

Guidance for Claude Code in this repository. What the package is and how to use it is in [README.md](README.md).

## What this is

`plainkit` is a small library shared by several developer tools (Assay and dx among them). It holds the pieces each of them had written for itself: the DevTools pipe client, finding and driving a browser, atomic writes, the home folder, stopping a process tree, a small YAML reader, and a runner that gives a test suite its own temp folder.

## Commands

```bash
npm install
npm run build     # tsc -b
npm test          # builds, then node --test over dist/__tests__
```

## Conventions

- **Node 22+, ESM, `module: NodeNext`.** Relative imports end in `.js` even in `.ts` files.
- **No runtime dependencies.** Only `node:` modules. This is the reason the package exists; a dependency added here lands in every tool that uses it.
- **Generic, not tool-shaped.** No tool's name, home folder or environment variable is written in here: callers pass them (`toolHome('X_HOME', '.x')`, `findBrowser({ env: [...] })`, `Browser.launch(exe, { profileDir })`).
- **Callers are other repositories.** A change to an exported name, a default or a message is a breaking change for them: keep the old behaviour, add an option, or bump the major version and say so in CHANGELOG.md.
- **Cross-platform.** Windows, macOS and Linux. Anything that differs by system is a `process.platform` branch in one place. Start processes with argument lists, never a shell.
- **Tests** use `node:test` and `node:assert/strict` in `src/__tests__/*.test.ts`, work in `os.tmpdir()` (which `npm test` points at a folder of the run's own, removed after, through `dist/bin/temp-run.js`), and skip the real-browser test when no browser is installed.

## Public repository: nothing personal

This repository is public. Never commit real names, emails, usernames, machine paths, tokens, or the names of anyone's own projects, in code, comments, tests, docs or examples. Use neutral examples (`mytool`, `/path/to/profile`, `octocat`).

**Commits are the maintainer's alone.** Don't commit unless asked; no `Co-Authored-By` trailers or "Generated with" lines.

## Before you finish

- `npm test` passes.
- CHANGELOG.md's *Unreleased* section says what changed for callers.
