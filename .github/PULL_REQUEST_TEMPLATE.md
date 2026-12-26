<!--
Thanks for contributing to Super Kanban! Please keep this pull request focused
and use synthetic examples. Remove real chats, tokens, pairing codes and personal
paths from screenshots, logs and fixtures. Never attach backups or sync packages.
-->

## Summary

<!-- What changes for DSH, MiniMax Code or both? Why? -->

## Related issue

<!-- e.g. Closes #123 -->

## Changes

<!-- Bullet list of the main changes. -->

-

## Test plan

<!-- Record the commands, results and hosts or builds tested. Explain any skipped checks. -->

- [ ] `npm run check` (client, tests, manifest, privacy, docs and versions)
- [ ] `npm run check:preview` for MiniMax Code, shared code or packaging changes (includes `npm run check`)
- [ ] Tested the affected browser flows in each relevant host
- [ ] `node platform/tests/cross-host.mjs` for transfer or sync changes
- [ ] `node --check` passes for the JavaScript files I touched
- [ ] `npm pack --dry-run --ignore-scripts --json | node scripts/check-package.mjs` for DSH packaging changes
- [ ] Added or updated tests for the behaviour change
- [ ] Kept DSH free of third-party runtime dependencies and explained any changes to isolated dependencies
- [ ] Updated `CHANGELOG.md` / docs when user-visible behaviour changed

## Screenshots / recordings

<!-- Before/after for UI changes; use synthetic data only. -->

## Notes for reviewers

<!-- Anything reviewers should know: trade-offs, follow-ups, known limitations. -->
