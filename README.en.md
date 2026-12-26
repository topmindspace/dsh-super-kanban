# Super Kanban · Your personal AI project board

**Manage projects · Plan with AI · Track across tools · Review work**

[简体中文](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.md) | **English** · [Install for DSH](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md) · [Install for MiniMax Code](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.md) · [Daily workflows](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md)

[![Super Kanban · Your personal AI project board. Watch the 50-second demo of the DeepSeek Harness plugin and MiniMax Code Mini App side by side](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.en.png)](https://topmindspace.github.io/dsh-super-kanban/#demo)

Bring updates from chats in different tools onto one task card. Find blocked tasks in **Projects**, review deliverables under **Needs attention** and open **Today** to pick up where you left off.

Ask AI to break a goal into tasks, extract next steps or suggest what to tackle first. **You can manage projects and tasks manually without a model.**

> **Development preview.** The DSH plugin `0.12.12` and MiniMax Code Mini App `0.2.0-beta.13` are unreleased. Either app works on its own. Boards stay separate by default. [Published DSH versions](https://github.com/topmindspace/dsh-super-kanban/releases) may differ in features and compatibility.

**[Watch the 50-second demo](https://topmindspace.github.io/dsh-super-kanban/#demo)** with the DeepSeek Harness (DSH) plugin on the left and the MiniMax Code Mini App on the right. Follow three pieces for Riverside Night Market from planning and chat updates to final review. The demo uses real interfaces with a fictional project and simulated chats and AI replies.

[Try the interactive examples](https://topmindspace.github.io/dsh-super-kanban/#examples) · [Two-app demo (MP4)](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/media/super-kanban-dual.mp4) · [48-second DSH Web walkthrough](https://topmindspace.github.io/dsh-super-kanban/#first-day) · [Screenshots](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

## Choose your app

| What you want to do | DeepSeek Harness (DSH) plugin | MiniMax Code Mini App |
| --- | --- | --- |
| Open the board | Task board in the left sidebar, a side panel or a floating board | Standalone window or a tab beside an existing local chat |
| Follow conversations | Review chats individually in the inbox or scan workspaces to create and update cards automatically | Choose a current or recent chat, optionally track replies, then review and save suggestions |
| Use AI | Use a DSH model for optional scan analysis, Quick chat and polishing drafts | Confirm one host agent run to refine a reply, plan a project or review progress |
| Continue work | Place drafts in a linked chat or a new one in the same workspace. Handle supported approvals in the board | Check the host confirmation to append a draft to the connected chat. Copy it from a standalone window |

Both apps support projects, checklists, follow-up reminders, timelines, daily briefs and project memory. Track file versions and review them separately from the whole task. **You decide when to send a draft and accept the work.**

**Which other chats can I use?** Each app can find local sessions from the other app and from **Codex, Claude Code, OpenCode, WorkBuddy and Antigravity**. Select **pi** and **Grok Build** explicitly. In DSH, also opt in to search MiniMax Code. For Grok Build 2.x, paste the reply to extract its contents. You can import older Cursor CLI logs manually. [Supported versions and access limits](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md)

## Install

### DeepSeek Harness (DSH)

- **Published version.** Add `https://topmindspace.github.io/dsh-super-kanban/index.json` under **Plugins → Discover** and select a compatible version. If **Discover** is unavailable, check host compatibility and enter `dsh-super-kanban` under **Plugins → Add plugin** to get the latest npm release.
- **Try the features in the demo.** Under **Plugins → Add plugin**, select the root of the preview checkout containing `package.json`, `index.mjs` and `client.js`. The exact package spec `dsh-super-kanban@0.12.12` will work once published.

After installation, enable the plugin, reload the window and open **Task board** in the left sidebar. If upgrading, back up first and use the original installation method. [Verify, upgrade or roll back](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)

### MiniMax Code

The Mini App installs separately and runs without DSH. Verify a trusted `super-kanban.zip` test build against `super-kanban.zip.sha256` from the same build. If you only have the source, run the following commands from the repository root and use `dist/minimax/super-kanban.zip`. The `platform/minimax/` template lacks runtime files.

```sh
npm ci --prefix platform --ignore-scripts
npm run build:minimax --prefix platform
```

Extract the entire `super-kanban/` folder under `plugins/` in the client’s data directory. The default manifest path is `~/.minimax/plugins/super-kanban/.minimax-plugin/plugin.json`. Sign in, enable the plugin and choose where to open it.

- **Connect a chat.** In the right panel of an existing local chat, choose **Add tab → Mini Apps → My Mini Apps → Super Kanban → Use**. Chat read permission covers all conversations.
- **Open a standalone window.** Choose **Mini Apps → Installed → Super Kanban → Use**. Manual to-dos need no chat access.

[Mini App installation, permissions, upgrades and removal](https://github.com/topmindspace/dsh-super-kanban/blob/main/platform/minimax/README.md)

## Quick start

The shoot at Riverside Night Market is over. A nine-photo Xiaohongshu guide awaits review, the WeChat article needs a fact check, and the 72-second Bilibili video has to fit into a minute. What should you tackle tomorrow?

1. **Start with the project.** Create “Riverside Night Market” in **Projects** and choose **Plan tasks**. Enter “Prepare a WeChat introduction, a nine-photo Xiaohongshu guide and a Bilibili teaser for Riverside Night Market.” Select **Preview AI request**, check it before sending, then choose which tasks to save. To create cards manually, use **One task per line**.
2. **Follow the work across chats.** In the demo, a DSH scan picks up new interview notes and moves the article card to **In progress**. In MiniMax Code, connect a chat and choose **Today → Session inbox → Extract current chat** to review the local result. For optional AI help, choose **Refine with AI**, check the request and select **Confirm refinement**. Under **Save to**, select the existing card, check “Trim the opening to three seconds” and save.
3. **Decide what comes first tomorrow.** Choose **Remind me → Remind tomorrow**. The deadline stays put. The next day, pick up to three tasks in **Today** using the target icon. With a model and at least two candidates, you can first choose **Prioritize with AI**, confirm the request, review the reasoning and select **Use as today’s focus**.
4. **Review each piece.** Check that the first photo shows the market lit up and the last marks the subway exit. Choose **Accept** on the Xiaohongshu card. After sending notes to the video editor, choose **Followed up**. The video stays in progress. Return to **Projects** to see what remains.

| DSH · Photo guide accepted | MiniMax Code · Video edit in progress |
| --- | --- |
| ![Riverside Night Market board with the accepted Xiaohongshu photo guide in Done](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/dsh-projects.png) | ![Riverside Night Market board with the Bilibili video edit in progress](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/minimax-projects.png) |

**Unsure where to start?** Clear search before picking a focus. In **Today → Start here**, check the reason and next action. Choose **Revisit tomorrow** on a routine suggestion to leave the task in the list with its date intact. Use **Restore suggestions** to bring it back.

**Only have a reply?** Go to **Today → Session inbox → Create from another tool → Create from pasted reply**. Extract locally, select the original project and task, then review and save. For a manual-only DSH board, turn off automatic scans in Board settings.

[Follow a task across a week](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#follow-a-task-across-a-week) · [Import from other tools](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [Correct a DSH assessment](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#correct-an-assessment)

## AI and models

**DSH** enables automatic scans on new boards and uses local rules by default. For AI analysis after a turn ends, check the recipient under **More board actions → Select model**, then enable **Use AI to analyze chats** in **Board settings**. Scans and manual reassessment can send a compact chat summary plus the corresponding card’s short title and status. You can still request prioritization, reviews, polishing and Quick chat with this setting off. [Models and usage](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md#ai-预算与剩余会话)

**MiniMax Code** starts with tracking off. **Track this chat** and **Start auto-discovery** receive events while the Mini App runs, even after closing the inbox. Choose **Pause tracking** to stop. Chat access covers all conversations. Tracking never calls AI or edits cards on its own. Confirming **Refine with AI** sends the extracted title and up to 4,000 characters of the latest final answer. The host agent may use credits and have access to tools and the workspace.

## Data and transfers

DSH defaults to `~/.dsh/storages/super-kanban/`. The Mini App uses the host’s `context.dataDir/super-kanban/`. Extraction from other tools runs on the computer hosting the board. Check the destination if you use remote DSH. Check for private text and file paths before sending content to a model, copying a draft or sharing a backup.

Choose an action under **More board actions → Maintenance & backup**.

| Goal | Choose | What happens |
| --- | --- | --- |
| Restore in the same app | Back up to a file | A full package includes saved copies. Restoring replaces the board. Records-only JSON is unencrypted and excludes files |
| Transfer once | Copy to another app | A migration package adds projects, tasks, memories, notes and linked copies to the destination |
| Keep both current | Keep both apps in sync | Pair on the same computer and OS account, or move files in order between devices. The first transfer covers the whole portable board. Review any conflicts |

Chat links, settings and deletions stay local. You can encrypt manual `.skpack` exports with a passphrase. [Migration and sync instructions](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#continue-in-another-app) · [Security and privacy](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

## Compatibility

- **DSH** target range for this checkout is `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1`. The plugin requires Node.js `>=22.19.0`. The desktop app includes a runtime. See the [separate CLI requirements](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#桌面版与独立-cli-的-node-版本).
- **MiniMax Code** requires desktop client `>=3.1.20`. Building from source requires Node.js `>=22.19.0`. Desktop testing has focused on macOS. Full Windows desktop verification is pending. [Test coverage](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/QUALITY-REVIEW.md)

## Documentation and contributing

[Troubleshooting](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md) · [Changelog](https://github.com/topmindspace/dsh-super-kanban/blob/main/CHANGELOG.md) · [Roadmap](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/ROADMAP.md) · [Contributing](https://github.com/topmindspace/dsh-super-kanban/blob/main/CONTRIBUTING.md) · [Developer guide](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/DEVELOPMENT.md) · [Architecture](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/ARCHITECTURE.md) · [API contract](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/CONTRACT.md) · [Localization](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCALIZATION.md)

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
