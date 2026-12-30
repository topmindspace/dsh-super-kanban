# Contributing to Super Kanban

Super Kanban has two host integrations. The [DSH](https://github.com/deepseek-ai/deepseek-harness) plugin and the [MiniMax Code Mini App](platform/minimax/README.md) install separately and keep separate data. Changes to the shared UI, server or translations need tests in both hosts.

## Development environment

- Use Node.js `>=22.19.0` for development and tests. The root package uses the built-in `node:zlib` zstd APIs.
- For DSH desktop testing, use the app's bundled runtime and plugin UI. For standalone `dsh web`, check the [CLI's Node requirements](docs/INSTALL.md#桌面版与独立-cli-的-node-版本) for your DSH version.
- For MiniMax Code desktop testing, follow the [Mini App guide](platform/minimax/README.md). Use the built package in an isolated profile. The source template lacks the compiled UI and shared server.
- The DSH package and its Node unit tests need no third-party packages. The browser suite uses Playwright. The Mini App build has its own lockfile and bundles React and React DOM with their licenses.
- `bash` + `python3` for the source-install helpers (`install.sh` / `uninstall.sh`)
  — the plugin-page install path does not need them.
- Install Git for checkout and release checks. The `gh` CLI is optional for local development.

For a dual-host preview, install only the dependencies you need and select the checks relevant to the change. The following commands are options.

```sh
npm ci --prefix platform --ignore-scripts
npm ci --prefix tests/browser --ignore-scripts
npm run install:chromium --prefix tests/browser
npm run check:preview
node tests/browser/run.mjs --filter=FirstUse
node platform/tests/browser.mjs
node platform/tests/cross-host.mjs
node platform/tests/upgrade-sync.mjs --reopen
```

Use `node tests/browser/run.mjs --list` for case names. Each host needs its own temporary data directory. Keep the Mini App loopback guard in the fixture. Use synthetic transcripts, local model doubles and throwaway profiles.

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
| `platform/` | Mini App manifest, host entry, web adapter, deterministic ZIP build and host fixtures. |
| `docs/` | Public docs (including `LOCALIZATION.md` and `plugin/` detail pages), screenshots, the GitHub Pages landing page (`index.html`) and the plugin-market index (`index.json`). |
| `scripts/` | Catalog sync, validators, market-index generator, preview packaging, demo recording and release checks. |
| `tests/` | Node unit tests and a separately installed browser suite in `tests/browser/`. |
| `install.sh` / `uninstall.sh` | Link a local checkout into a DSH profile / remove this plugin's dependency and bundle entries from it (the uninstaller edits the profile in place instead of restoring the pre-install file). |
| `.github/` | CI, release workflow, Dependabot config and issue/PR templates. |
| `CHANGELOG.md` | Keep a Changelog release notes; must match `package.json` on every release. |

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
npm pack --dry-run --ignore-scripts --json | node scripts/check-package.mjs
```

DSH scans use local rules by default. For a deliberate live test, configure a
model in the isolated DSH under **Settings → Models**, check the recipient,
and enable **Use AI to analyze chats** in board settings. Only use synthetic
data. Automated tests use local fixtures and require no model credentials.

## Code conventions

- **Keep the DSH runtime free of third-party dependencies.** Keep browser and Mini App dependencies in their respective locked subprojects.
- ES modules (`.mjs`), async/await and native JavaScript.
- DSH loads the generated bundle through `__ModuleLoader__`. Use only the modules injected via `dsh.client.inject`. The Mini App uses the adapter in `platform/web/`.
- Keep host and client boundaries as documented in `docs/ARCHITECTURE.md`; new
  API routes and task fields belong in the contract docs first.
- Style: 2-space indentation, LF line endings, UTF-8 (see `.editorconfig`).
- Comments and identifiers in English; user-facing source strings are Chinese keys with English translations in `locales/en.mjs` (run `npm run build:client` after editing translations; see [docs/LOCALIZATION.md](docs/LOCALIZATION.md)).
- Never log credentials, pairing codes or session contents. Keep board state under
  `$DSH_HOME/storages/super-kanban/` in DSH and `context.dataDir/super-kanban/`
  in MiniMax Code. Respect the separate [backup and sync permissions](SECURITY.md).
- Keep public docs and tests free of real workspace names, session ids, user
  names, machine paths or credentials. Use synthetic fixtures.

## Tests

Start with the affected offline tests, for example `node --test tests/titles.test.mjs`.
Add regressions for behaviour changes. Check both hosts for shared features
and use `node platform/tests/cross-host.mjs` for transfer or sync. Record
negative cases for changes to permissions, storage, upgrades and recovery.
For broader verification choose one command. `npm run check` includes the
root tests, client, validation, privacy, docs and version checks.
`npm run check:preview` includes that suite plus the platform tests and builds.
Reuse valid results for the same commit and environment. Avoid running the
aggregate and its individual checks in sequence.

[CI scope](scripts/ci-scope.mjs) keeps the required Linux checks (`Node 22.19`
and `Node 24`) for trusted same-repository PRs and ordinary main pushes.
Product changes, including shared code, tests and accompanying changelog
entries, run the root Node suite and repository checks. Guide and market
updates keep privacy, Pages, version and market history checks. Linux also
checks affected packages, including guides shipped in the Mini App. Only
superseded PR runs are cancelled. New or changed candidate markers on main,
external PRs, workflow or classifier changes and uncertain comparisons run in full.
Manual and reusable runs always run in full. Full CI runs Node 22.19 and 24 on
Linux and Windows, plus Node 22.19 on macOS. Browser jobs cover Chromium
on Linux, WebKit on macOS and a Chromium first-use check on Windows.
The source-install protection test invokes Bash with relative paths
and an isolated fixture inside the checkout so native Windows paths do not
cross into Bash. On Windows it uses the Bash bundled with Git for Windows
(also present on GitHub-hosted Windows runners), rather than a WSL launcher
that may appear first on `PATH`. The fixture is removed after the test. These
offline checks do not establish DSH desktop UI compatibility.

The full and core Linux jobs check JavaScript syntax once per Node version
through `npm run validate`. Coverage is off by default. To generate a
**non-blocking** report, select a branch under **Actions → CI → Run workflow**
and enable `coverage`. The Linux Node 22.19 job in that manual run adds the
report to the run summary. To generate a report locally, run
`node --test --experimental-test-coverage "tests/**/*.test.mjs"` from the
repository root.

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
- For additional DSH pins before a version bump, declare the published version and the exact additions in `.github/unreleased-dsh.json`. Keep the indexed range and installation examples intact. Identify the extra versions as source-only in both READMEs and the install guide. Remove this marker when preparing a new release candidate.
- Keep local tools and private notes in the ignored `dev/` and `internal/`
  trees. Public instructions must work from a fresh clone without them.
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

1. Use one branch per batch, forking from `main` if needed. The project team normally implements changes in the cloud. Local work can start or take over directly when it suits the task or available permissions, including real desktop checks. No cloud handoff or renewed consent is needed to change environments within scope. Only one side writes at a time. Hand off the branch, base and head SHAs, unpublished work, evidence, gaps, authorization and next writer. Check for concurrent changes before resuming.
2. Push as needed during development. Open one PR when the batch is stable or needs review. A draft is optional. Keep trial fixes on the same branch and PR. Keep the summary to the latest scope, evidence, untested areas and open decisions. At handoff report the remote SHA and any PR, CI links, failures and pending checks once. Let CI continue in the background.
3. Record user-visible changes under `Unreleased`. Identify trial builds by source SHA and package SHA-256. Choose each channel's version once at release preparation, based on its last public release. Keep public links and market pins on verified packages.
4. For [ordinary merges](docs/RELEASE.md#按影响审核与合并), verify the current head, base, reviews, both required checks and evidence for affected risks. Reserve the full matrix and both real desktops for [formal release](docs/RELEASE.md#正式发布前). For this project only, the maintainer has given standing approval for normal merges of verified low-risk changes such as documentation, minor test fixes and reversible local fixes without sensitive side effects. No further approval request is needed once the checks above pass. A reduced CI run does not establish low risk.
5. By contributing you agree that your contribution is licensed under the
   repository's [MIT License](./LICENSE).

Permissions, privacy, data, sync, CI or release mechanisms, dependencies, publication, public entry points and uncertain risks require separate explicit authorization. One advance decision may specify the allowed actions, channels and fixes within that scope. Never bypass protection, force push, enable auto-merge or publish on your own.

### `main` branch protection

`main` blocks force pushes and branch deletion. Use a PR and verify both
required checks (`Node 22.19` and `Node 24`). Check the live review requirements
on the latest commit. As a project policy, external contributions also need
maintainer approval of that revision. Only the owner's push of a new version tag on a commit already
on `main` starts automatic publication after CI. The tag must match the
`package.json` version. See [docs/MARKET.md](./docs/MARKET.md).

Release pages are retained by default. Setting the repository variable
`PRUNE_OLD_RELEASE_PAGES` to `true` keeps the three newest stable DSH release pages and preserves other channels. Historical
tags and commits remain available for market pins and changelog links.

## Reporting bugs

Use the bug report template. Include the host and Super Kanban versions for
each affected installation. For a preview, copy the **Interface build** from
**Maintenance & backup** if available. Use synthetic steps and redacted logs.
Keep backups, sync packages and pairing codes private. For vulnerabilities,
use the private reporting process in [SECURITY.md](./SECURITY.md).
