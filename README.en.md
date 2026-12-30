# Super Kanban · Your personal AI project board

[简体中文](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.md) · **English** · [Install and upgrade](#install-and-upgrade) · [50-second demo](https://topmindspace.github.io/dsh-super-kanban/#demo) · [Daily workflows](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md)

Track coding, writing and research projects from the first idea to delivery. Find chats from different agents by project folder and keep their updates on the same card. **Tasks, checklists and reviews work without a model.**

[![Super Kanban · Your personal AI project board. Watch the 50-second demo of the DeepSeek Harness plugin and MiniMax Code Mini App side by side](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.en.png)](https://topmindspace.github.io/dsh-super-kanban/#demo)

Riverside Night Market is a fictional example. Installation leaves your board empty. [Try the sample checklist](https://topmindspace.github.io/dsh-super-kanban/#examples) · [Screenshots](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

## Install and upgrade

The instructions below install the public releases. DSH plugin `0.14.1` and MiniMax Code Mini App `0.3.1` are [unpublished candidates](https://github.com/topmindspace/dsh-super-kanban/blob/main/CHANGELOG.md) for testing with separate data directories. DSH profiles can share board storage.

### DeepSeek Harness (DSH)

📦 **Install**　Plugins → Add plugin → enter `dsh-super-kanban@0.13.1`. Install and enable it.<br>
🚀 **Open**　Refresh the window and select **Task board** in the sidebar.<br>
🔄 **Upgrade**　Back up your board. Choose **Update** if available. Otherwise, uninstall the old plugin and install it again as shown above. [Upgrade guide](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)

### MiniMax Code desktop

📦 **Install**　Mini Apps → arrow next to **Create** → **Import from a Git repository**. Paste this link.

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **Open**　Mini Apps → Installed → Super Kanban → Use.<br>
🔄 **Upgrade**　Choose **Check for updates** in the author's marketplace. For Git imports, ask your agent or [update manually](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.md#upgrade-or-remove).

[Download ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.2/super-kanban.zip) · [Add the author's marketplace](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.md#install) · Requires MiniMax Code 3.1.20 or later

### 🤖 Or ask your agent

```text
Help me install or update Super Kanban using https://github.com/topmindspace/dsh-super-kanban. Confirm whether I use DSH or MiniMax Code. Back up existing data first. Check the official release and permissions before installing.
```

Use either app independently. Their boards are separate by default. Pause sync and save a full backup before updating. To [roll back](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#export-restore-points-and-recovery), restore a healthy pre-upgrade backup in a separate data directory.

## First steps

- **Save a task.** Type “Confirm Friday’s venue” in **Today** and press Enter. When you hear back, open the card and choose **Add update**.
- **Try a sample project.** Create “Riverside Night Market” in **Projects**, choose **Plan tasks**, paste the [three sample tasks](https://topmindspace.github.io/dsh-super-kanban/#examples) and select **One task per line**. Confirming adds real cards to your board.
- **Preview without saving.** On an empty board, **Projects → Try a sample project review** uses three fictional tasks and leaves no cards behind. Requesting an AI review may use credits.

## What can the apps read?

New DSH boards scan sessions with local rules by default. Turn this off in board settings. AI analysis of scans is a separate option. MiniMax tracking is off by default. Its read permission covers **all chats**. You can manage tasks without granting access. Review the content and destination before sending data to a model.

[Other local tools](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [Migration and sync](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#continue-in-another-app) · [Troubleshooting](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md) · [Security and privacy](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

<details>
<summary>Versions, compatibility and contributing</summary>

Entering only `dsh-super-kanban` can install an older version. Copy the full package name above. The MiniMax Code Mini App `0.2.2` updates separately. Development requires Node.js `>=22.19.0`. [Standalone CLI requirements](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#桌面版与独立-cli-的-node-版本)

Plugin `0.13.1` supports DSH `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2 || 0.4.0-alpha.3 || 0.4.0-rc.1`.

**Candidate 0.14.1 adds** DSH `0.4.0-rc.2 || 0.4.1-alpha.1`. The published 0.13.1 package excludes these hosts. Both official CLIs require Node.js `^24.22.3 || >=26.13.1`.

DSH checks compatibility before loading a plugin and includes prereleases in range matching. We add individual prereleases after testing. From a checkout, run `node scripts/check-dsh-host.mjs <path-to-official-npm-cli>` to compare admission for the source and the indexed release.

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
