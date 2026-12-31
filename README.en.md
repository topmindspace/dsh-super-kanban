# Super Kanban · Your personal AI project board

[简体中文](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.md) · **English** · [Install and upgrade](#install-and-upgrade) · [50-second demo](https://topmindspace.github.io/dsh-super-kanban/#demo) · [Daily workflows](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md)

Track coding, writing and research projects from the first idea to delivery. Find chats from different agents by project folder and keep their updates on the same card. **Tasks, checklists and reviews work without a model.**

[![Super Kanban · Your personal AI project board. Watch the 50-second demo of the DeepSeek Harness plugin and MiniMax Code Mini App side by side](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.en.png)](https://topmindspace.github.io/dsh-super-kanban/#demo)

Riverside Night Market is a fictional example. Installation leaves your board empty. [Try the sample checklist](https://topmindspace.github.io/dsh-super-kanban/#examples) · [Screenshots](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

## Install and upgrade

The two apps release independently and keep separate boards by default. **Before upgrading, compare the installed version with the target stable release.** If either version is unknown or the target is the same or older, don't uninstall or overwrite anything. Once you confirm a newer release, pause sync and save a full backup.

### DeepSeek Harness (DSH)

📦 **Install**　Copy the full package name with its version from the [installation page](https://topmindspace.github.io/dsh-super-kanban/#install). Stop if the version differs from `latest` on [npm](https://www.npmjs.com/package/dsh-super-kanban). Entering only `dsh-super-kanban` can install an older version. Paste the full name under **Plugins → Add plugin**, then install and enable it.<br>
🚀 **Open**　Refresh the window and select **Task board** in the sidebar.<br>
🔄 **Upgrade**　Check the version under **Plugins → Installed** and choose **Update**. If the button is missing, follow the [upgrade guide](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md) to uninstall and reinstall only after confirming a newer, compatible version.

### MiniMax Code desktop

📦 **Install**　Mini Apps → arrow next to **Create** → **Import from a Git repository**. Paste this link.

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **Open**　Mini Apps → Installed → Super Kanban → Use.<br>
🔄 **Upgrade**　Choose **Check for updates** in the author's marketplace. For Git imports, ask your agent or [update manually](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.md#upgrade-or-remove).

**Manual install**　Choose the latest stable `minimax-v` release on [Releases](https://github.com/topmindspace/dsh-super-kanban/releases). Download `super-kanban.zip` and `super-kanban.zip.sha256` from the same tag. Verify the checksum, then check that the version in `.minimax-plugin/plugin.json` matches the tag. To reproduce the build, use the source from that tag.

[Add the author's marketplace](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.md#install) · Requires MiniMax Code 3.1.20 or later

### 🤖 Or ask your agent

```text
Help me install or update Super Kanban using https://github.com/topmindspace/dsh-super-kanban. Confirm whether I use DSH or MiniMax Code. Check the official release and permissions. If already installed, upgrade only after verifying a newer version and backing up my data.
```

If an internal test build has a higher version, save drafts, pause sync, export a full backup and quit both apps. Test in a separate user environment with a fresh data directory. Keep the existing installation intact. DSH profiles can share board storage. To [roll back](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#export-restore-points-and-recovery), restore a healthy pre-upgrade backup in a separate data directory.

## First steps

- **Save a task.** Type “Confirm Friday’s venue” in **Today** and press Enter. When you hear back, open the card and choose **Add update**.
- **Try a sample project.** Create “Riverside Night Market” in **Projects**, choose **Plan tasks**, paste the [three sample tasks](https://topmindspace.github.io/dsh-super-kanban/#examples) and select **One task per line**. Confirming adds real cards to your board.
- **Preview without saving.** On an empty board, **Projects → Try a sample project review** uses three fictional tasks and leaves no cards behind. Requesting an AI review may use credits.

**From DSH plugin `0.13.3` and MiniMax Mini App `0.2.4`**, open **Today → Find recent tasks** to review seven days of chat titles across tools. Select suggestions, check the project and confirm. You have five minutes to undo the latest batch for untouched cards without references. To search or create tasks from a host chat, enable one project in **More board actions → AI chat controls**. [See the steps](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#create-tasks-across-tools)

## What can the apps read?

**Candidate builds.** DSH plugin `0.14.2` and MiniMax Code Mini App `0.3.2` add **Find across tools**. Filter chats and extract progress directly in Tasks or the inbox. Opt in to tracking by tool. A separate AI grant can allow suggestions or create to-dos and append notes when model and local evidence agree. The service checks the last seven days on restart.

Recent suggestions use local titles and require no model. AI chat controls start off. Once enabled, all host chats with access to the board tools can receive task titles, IDs and statuses in the selected scope. Creation access lets them add tasks directly. Revoke access from the board header at any time. Restarting the service clears it.

New DSH boards scan sessions with local rules by default. Turn this off in board settings. AI analysis of scans is a separate option. MiniMax tracking is off by default. Its read permission covers **all chats**. You can manage tasks without granting access. Review the content and destination before sending data to a model.

[Other local tools](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [Migration and sync](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#continue-in-another-app) · [Troubleshooting](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md) · [Security and privacy](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

<details>
<summary>Release examples and compatibility · changelog dated 2026-12-30</summary>

DSH plugin `dsh-super-kanban@0.13.3` and MiniMax Code Mini App `0.2.4` ([ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip) · [SHA-256](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip.sha256)).

Plugin `0.13.3` supports DSH `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-alpha.2 || 0.4.0-alpha.3 || 0.4.0-rc.1 || 0.4.0-rc.2 || 0.4.1-alpha.1`.

The official DSH CLI packages for `0.4.0-rc.2` and `0.4.1-alpha.1` require Node.js `^24.22.3 || >=26.13.1`.

**Candidate 0.14.2 only** DSH `>=0.2.1-rc.5`. Later releases and prereleases can try to load the plugin. Features depend on host APIs and permissions. Reviewed versions are tracked separately. Published packages retain the range above.

</details>

<details>
<summary>Development and contributing</summary>

Development requires Node.js `>=22.19.0`. [Standalone CLI requirements](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#桌面版与独立-cli-的-node-版本)

From a checkout, run `node scripts/check-dsh-host.mjs <path-to-official-npm-cli>` to compare admission for the source and the indexed release.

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
