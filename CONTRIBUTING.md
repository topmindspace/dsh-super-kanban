# Contributing to Super Kanban

Thanks for your interest in Super Kanban, an AI task kanban plugin for
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). This guide
covers the development environment, repository layout, local debugging, tests
and the pull-request flow.

## Development environment

- **Plugin development and tests:** Node.js `>= 22.19.0` for the built-in `node:zlib` zstd APIs. DSH Desktop bundles its runtime. The standalone DSH CLI has its own Node requirement: [0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/package.json) declares `>=24.9.0`; [0.2.3-alpha.4](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/apps/cli/package.json) declares `^24.22.3 || >=26.13.1`.
- **DeepSeek Harness** desktop app, or the `dsh` CLI running `dsh web`.
  The CLI is not always on `PATH` in a desktop install; on macOS the app bundle
  ships it under `Contents/Resources/app.asar/dsh/`, and the maintainer scripts
  in `dev/` show how to launch that bundled CLI. Use the app/plugin UI when the
  CLI is unavailable.
- Plugin runtime, build tools and Node unit tests need **no third-party packages**. Only the separate browser suite needs Playwright: use its lockfile and install instructions in [the development guide](docs/DEVELOPMENT.md).
- `bash` + `python3` for the source-install helpers (`install.sh` / `uninstall.sh`)
  — the plugin-page install path does not need them.
- `git` and the `gh` CLI are convenient but optional for development.

## Repository layout

| Path | Purpose |
| --- | --- |
| `index.mjs` | Host entry: mounts the API on the DSH web server and starts the service. |
| `client/` → `client.js` | Modular browser sources and stylesheet, assembled into the DSH loader bundle via `scripts/build-client.mjs`. |
| `cordis.patch.yml` | Cordis bundle patch that inserts the plugin into a DSH profile. |
| `server/` | Modular host implementation: service orchestrator, SSE, AI routing, session scanning, rules/LLM analysis, continuation templates, task merge, local-tool commands/adapters, localization, store, and HTTP utilities. |
| `locale/` / `locales/` | Plugin listing metadata (`locale/zh.json`, `locale/en.json`) and the shared English UI/server message catalog (`locales/en.mjs`). |
| `package.json` | npm package metadata, DSH plugin manifest (`dsh` field) and scripts. |
| `icon.svg` | DSH plugin icon (36×36 SVG, transparent canvas). |
| `docs/` | Public docs (including `LOCALIZATION.md` and `plugin/` detail pages), screenshots, the GitHub Pages landing page (`index.html`) and the plugin-market index (`index.json`). |
| `scripts/` | Zero-dependency i18n catalog sync, validators, docs/version checkers, market-index generator and release helper. |
| `tests/` | `node --test` suites; no third-party runner. |
| `install.sh` / `uninstall.sh` | Link a local checkout into a DSH profile / remove this plugin's dependency and bundle entries from it (the uninstaller edits the profile in place instead of restoring the pre-install file). |
| `.github/` | CI, release workflow, Dependabot config and issue/PR templates. |
| `CHANGELOG.md` | Keep a Changelog release notes; must match `package.json` on every release. |
| `dev/` | Maintainer-local dev/screenshot/QA tooling — **git-ignored, not distributed**; see `dev/README.md`. |
| `internal/docs-internal/` | Historical v1–v3 design/QA notes — **git-ignored**; see that directory's `README.md`. |

> The two last directories are ignored by `.gitignore` so the published repository
> and npm package stay free of local paths and machine-specific tooling. A fresh
> clone will not contain them; public docs must not link into them. Their role,
> prerequisites and history are documented in each directory's `README.md`.

## Local development

Run DSH against an isolated home so your personal profile and data stay
untouched:

```bash
export DSH_HOME="$HOME/.dsh-dev"
dsh web --host 127.0.0.1 --port 56790 --no-open
# First run creates profiles/web. Once the local sign-in URL appears, stop this instance with Ctrl+C.
DSH_PROFILE=web ./install.sh -y
dsh web --host 127.0.0.1 --port 56790 --no-open
```

Run these commands from this checkout in the same shell. Open the local sign-in URL printed by the second start and pick **Task board** in the sidebar. Without `DSH_PROFILE=web`, the source installer targets `desktop`, not the Web profile you just created. Because `install.sh` links the working tree, host-side edits
(`index.mjs`, `server/**`) take effect after a reload of the DSH profile; the
browser bundle (`client.js`) is also loaded from the working tree.

Stop the test instance before unlinking it. With the same `DSH_HOME`, `DSH_PROFILE=web ./uninstall.sh -y` removes this plugin’s dependency and bundle entries from that profile. If a profile write lock is busy, wait for the active DSH operation to finish and retry; do not delete the lock. It does **not** restore the whole pre-install profile from
`super-kanban-profile-backup.json` (that file is a first-install snapshot only),
so plugins you installed after Super Kanban keep their own configuration.

Useful commands:

```bash
npm run build:client          # assemble sources, styles and translations into client.js
npm run check:client          # verify the shipped client matches its sources
npm test                      # node --test "tests/**/*.test.mjs"
npm run validate              # metadata, syntax, files, cordis patch, market index
npm run check:privacy         # scan repository text for personal data / credentials
npm run check:docs            # doc links/anchors, bilingual links, screenshots, README parity, Pages checks
npm run build:demo            # build standalone dist/demo/ and sync docs/index.html chapters (--check to verify)
npm run check:version         # package.json / CHANGELOG / market index / compatibility ranges
npm run check                 # client, Node tests, validate, privacy, docs and version (not Chromium/pack)
node scripts/build-market-index.mjs --check # verify the current index metadata and icon; published pins stay immutable
npm pack --dry-run            # inspect the published tarball contents
```

To exercise the AI engine, configure a model in the isolated DSH under
**Settings → Models** (the DSH default, or a third-party provider with its API
key), then pick it in the board's model picker or keep "follow DSH default";
otherwise the plugin simply falls back to the rules engine. No network access
is required for the test suite.

## Code conventions

- **Zero third-party runtime dependencies.** Browser regression tooling lives in `tests/browser/`.
- ES modules (`.mjs`), async/await and native JavaScript.
- The browser bundle is generated from `client/` and loaded through DSH's
  `__ModuleLoader__`; it may only depend on the modules DSH injects via
  `dsh.client.inject`.
- Keep host and client boundaries as documented in `docs/ARCHITECTURE.md`; new
  API routes and task fields belong in the contract docs first.
- Style: 2-space indentation, LF line endings, UTF-8 (see `.editorconfig`).
- Comments and identifiers in English; user-facing source strings are Chinese keys with English translations in `locales/en.mjs` (run `npm run build:client` after editing translations; see [docs/LOCALIZATION.md](docs/LOCALIZATION.md)).
- Never log tokens or credentials, and never write outside
  `$DSH_HOME/storages/super-kanban/`.
- Keep public docs and tests free of real workspace names, session ids, user
  names, machine paths or credentials. Use synthetic fixtures.

## Tests

The suite is `node --test`-based, zero-dependency and offline:

```bash
npm test
```

Please add or update tests for any behaviour change. Tests must pass on the
Node versions exercised by CI (22.19 and 24, on Linux and Windows) without DSH
running. The source-install protection test invokes Bash with relative paths
and an isolated fixture inside the checkout so native Windows paths do not
cross into Bash. On Windows it uses the Bash bundled with Git for Windows
(also present on GitHub-hosted Windows runners), rather than a WSL launcher
that may appear first on `PATH`. The fixture is removed after the test. These offline
checks do not establish DSH desktop UI compatibility. CI also prints a
**non-blocking** coverage report on the Linux Node 22.19 job via
`node --test --experimental-test-coverage`; it is informational, not a
threshold, so a coverage dip does not fail the pull request.

## Documentation

Public documentation is part of the product surface and is checked in CI:

- **Chinese and English READMEs must stay in sync.** `README.md` and
  `README.en.md` are reviewed as a pair: same section structure, tables, code
  blocks and screenshot set. `npm run check:docs` fails when they drift.
- **Links must resolve.** Use relative links between repository docs
  (`docs/INSTALL.md`) and absolute `https://github.com/topmindspace/dsh-super-kanban/...`
  links only where a file already does so for rendering on npm/GitHub. Heading
  anchors are validated too.
- **Screenshots** live in `docs/screenshots/` and must be generated from the
  fully synthetic demo dataset; never commit a screenshot containing a real
  workspace, session, account or local path.
- **Compatibility claims and example versions** are checked by
  `npm run check:version` against `package.json` (`engines`, `version`), the
  `CHANGELOG.md` entry and the committed market index.
- **Historical notes** in `internal/docs-internal/` are archival only; do not
  treat them as current documentation or link to them from public docs.
- The GitHub Pages landing page (`docs/index.html`) must not hard-code the
  package version; it reads `docs/index.json` at runtime.

Run `npm run check:docs` after touching any Markdown, screenshot, workflow badge
or the Pages landing page.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
feat(board): add subtask filter
fix(store): keep history when migrating
docs: clarify market index generation
test(analyzer): cover title similarity thresholds
chore(ci): bump setup-node
```

Keep commits focused and describe the user-visible effect in the body when the
change is not obvious.

## Pull requests

1. Fork the repository and create a topic branch from `main`.
2. Make the change, add tests, and run `npm run check` locally (tests,
   manifest validation, privacy scan, documentation links and version
   consistency).
3. Regenerate `docs/index.json` only when you intentionally change package
   metadata (`npm run market:index`); otherwise leave it alone.
4. Open a pull request using the template. CI must be green; a maintainer will
   review.
5. By contributing you agree that your contribution is licensed under the
   repository's [MIT License](./LICENSE).

### `main` branch protection

`main` blocks force pushes and branch deletion. External pull requests require
**one approving review** and the CI status checks (`Node 22.19` and `Node 24`).
New pushes dismiss stale approvals. The maintainer can merge their own verified
pull requests and push release commits and tags directly. Follow the release
process in [docs/MARKET.md](./docs/MARKET.md) and tag the commit whose
`package.json` version matches the tag.

The release workflow keeps only the **three newest GitHub Releases**; older
release pages are pruned (tags and commits are retained, so historical version
pins in the market index and older changelog tag links still resolve).

## Reporting bugs

Use the issue templates. For security vulnerabilities, **do not open a public
issue**; follow [SECURITY.md](./SECURITY.md).
