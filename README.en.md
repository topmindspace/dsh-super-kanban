# Super Kanban · Your personal AI project board

[简体中文](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.md) · **English** · [Install and upgrade](#install-and-upgrade) · [50-second demo](https://topmindspace.github.io/dsh-super-kanban/#demo) · [Daily workflows](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md)

Keep updates from several chats on one card. Pick your priorities in **Today**, spot blocked tasks in **Projects** and review deliveries in **Needs attention**. **Tasks, checklists and reviews work without a model.**

[![Super Kanban · Your personal AI project board. Watch the 50-second demo of the DeepSeek Harness plugin and MiniMax Code Mini App side by side](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.en.png)](https://topmindspace.github.io/dsh-super-kanban/#demo)

Riverside Night Market is a fictional example. A new installation starts without that project. The demo uses preview builds with simulated chats and AI responses. [Copy the sample list](https://topmindspace.github.io/dsh-super-kanban/#examples) · [Screenshots](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

## Install and upgrade

Pick one app. Each has its own board by default. **Before upgrading, pause pairing and export a full backup.** If an older build only exports JSON, save the files separately too. Check the version and an existing task before resuming sync.

### DeepSeek Harness (DSH)

Use the plugin for automatic workspace scans, approvals and file reviews.

1. **Install a release.** In **Plugins → Add plugin**, enter `dsh-super-kanban`. Alternatively, add the index below in **Plugins → Discover** and choose a compatible release.
2. **Open.** Enable the plugin, reload the window and select **Task board** in the sidebar.
3. **Upgrade.** Check the target version and choose **Upgrade** or **Update** in plugin details. If neither appears, back up and reinstall a compatible build from the same source. For a local link, update the original directory and restart. [Upgrade and rollback](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#3-更新插件升级)

```text
https://topmindspace.github.io/dsh-super-kanban/index.json
```

> **On DSH 0.3.0-rc.5 or 0.4.0-alpha.1 / alpha.2?** Published plugin `0.12.11` does not declare support for those builds. For the preview, paste `https://github.com/topmindspace/dsh-super-kanban` in **Add plugin** and check the commit, or select a local checkout with the compatibility changes. [Install and verify a preview](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)

### MiniMax Code desktop

Capture progress beside a local chat and review changes before saving. Requires desktop `>=3.1.20`. **Mini App `0.2.0-beta.14` is in testing and has no marketplace listing yet.**

1. **Install.** With a built folder link, use **Plugin market → Create → Mini App → Import from a Git repository** and check the permissions. For a test package, verify the checksum of a trusted `super-kanban.zip` and give the ZIP to the MiniMax Code agent for installation. Starting from source? [Build the app first](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.md). Neither the repository root nor the source template is importable.
2. **Open.** Select **Mini Apps → Installed → Super Kanban → Use**. To bind a chat, choose **Add tab → Mini Apps → My Mini Apps** beside an existing local chat.
3. **Upgrade.** Git imports pin a commit. Importing again can cause a name conflict. For a manual upgrade, quit the client and replace the complete plugin folder. Keep your backup. The author marketplace is experimental. Once available, check **Manage → Marketplaces** for updates. [Installation, upgrades and removal](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.md#upgrade-or-remove)

## First steps

- **Save a task.** Type “Confirm Friday’s venue” in **Today** and press Enter. When you hear back, open the card and choose **Add update**.
- **Try a sample project.** Create “Riverside Night Market” in **Projects**, choose **Plan tasks**, paste the [three sample tasks](https://topmindspace.github.io/dsh-super-kanban/#examples) and select **One task per line**. Confirming adds real cards to your board.
- **Preview without saving.** On an empty board, **Projects → Try a sample project review** uses three fictional tasks and leaves no cards behind. Requesting an AI review may use credits.

## What can the apps read?

New DSH boards scan sessions with local rules by default. Turn this off in board settings. AI analysis of scans is a separate option. MiniMax tracking is off by default. Its read permission covers **all chats**. You can manage tasks without granting access. Review the content and destination before sending data to a model.

[Other local tools](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [Migration and sync](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#continue-in-another-app) · [Troubleshooting](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md) · [Security and privacy](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

<details>
<summary>Preview compatibility and contributor resources</summary>

The DSH plugin `0.12.12` is unreleased. Use `dsh-super-kanban@0.12.12` only after publication. The source requires Node.js `>=22.19.0`. Desktop bundles its runtime. Check the [standalone CLI requirements](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#桌面版与独立-cli-的-node-版本) separately.

DSH range for this checkout is `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2`.

[Releases](https://github.com/topmindspace/dsh-super-kanban/releases) · [Changelog](https://github.com/topmindspace/dsh-super-kanban/blob/main/CHANGELOG.md) · [Contributing](https://github.com/topmindspace/dsh-super-kanban/blob/main/CONTRIBUTING.md) · [Development and tests](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/DEVELOPMENT.md) · [Submission and releases](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/RELEASE.md)

</details>

[![DSH CI](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/ci.yml/badge.svg)](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/ci.yml)
[![MiniMax Code CI](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/minimax.yml/badge.svg)](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/minimax.yml)
[![DSH npm](https://img.shields.io/npm/v/dsh-super-kanban.svg)](https://www.npmjs.com/package/dsh-super-kanban)
[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/topmindspace/dsh-super-kanban/blob/main/LICENSE)

## Contributors

- [@mufanmu](https://github.com/mufanmu) · [#3](https://github.com/topmindspace/dsh-super-kanban/pull/3)
- [@tangyixiao](https://github.com/tangyixiao) · [#7](https://github.com/topmindspace/dsh-super-kanban/pull/7)
- [@evgyur](https://github.com/evgyur) · [#8](https://github.com/topmindspace/dsh-super-kanban/pull/8)
- [@Doraemon-AGI](https://github.com/Doraemon-AGI) · [#16](https://github.com/topmindspace/dsh-super-kanban/pull/16)
- [@cinvymoe](https://github.com/cinvymoe) · [#21](https://github.com/topmindspace/dsh-super-kanban/pull/21)
- [@maxid](https://github.com/maxid) · [#31](https://github.com/topmindspace/dsh-super-kanban/pull/31)

[MIT License](https://github.com/topmindspace/dsh-super-kanban/blob/main/LICENSE) © topmindspace
