# Changelog

## Unreleased

First version, taken out of two tools that each had their own copy:

- `CdpPipe`: the DevTools protocol over a pipe, with per-method and catch-all listeners, a close listener, and configurable messages for a closed browser and a call that timed out.
- `findBrowser`, `browserCandidates`, `browserInstallFix`: Chrome, Edge, Brave and Chromium on Windows, macOS and Linux (the PATH, snaps and vendor folders).
- `Browser` and `Page`: a headless or visible browser with a profile of its own, tabs with their errors, `goto`, `evaluate`, `screenshot`, viewport and colour scheme. `page.events` holds the uncaught errors, `console.error` and `console.warn` calls, failed requests (with their address), and every request with its method, kind and answer (`requests`, redirects followed, at most 1000).
- `writeFileAtomic` (mode, folder creation, write in place as a last resort when asked) and `toolHome`.
- `killTree`, with `sync` and a gentler `signal`.
- `runInTempDir`, `sweepTempRuns` (`@haithamexe/plainkit/tempdir`) and the `plainkit-temp-run` command: run a command, a test suite above all, with a temp folder of its own (TMPDIR, TEMP and TMP), removed when it ends; leftovers of a killed run of the same name are removed by the next one after 12 hours.
- `parseYaml` and `YamlError` (`@haithamexe/plainkit/yaml`): block and flow collections, plain and quoted scalars, block text and comments; anchors, aliases and tags are refused.
