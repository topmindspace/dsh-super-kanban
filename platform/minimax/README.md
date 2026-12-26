# Super Kanban for MiniMax Code

[简体中文](README.zh-CN.md) | **English**

Keep unfinished work from a chat on a task card. Use the board for simple to-dos, or track replies, review progress, record file versions and draft the next message.

> **Experimental, unreleased build.** This guide describes the current source. The plugin manifest reads `0.2.0-beta.13`. Older test builds may share the same version, so also check the build source and ZIP checksum. Use a local chat on MiniMax Code desktop `>=3.1.20`. The built app needs no DSH installation, separate API key or persistent service.

## Install

This preview is installed locally. [Git import](https://code.minimax.cn/docs/miniapp/authors/share) requires a complete, runnable plugin and pins the imported commit. Neither the repository root nor the `platform/minimax/` template can be imported as this Mini App. A push to `main` or a DSH release won't update a local installation.

1. Start with a trusted `super-kanban.zip` and `super-kanban.zip.sha256` from the same build. For example, on macOS run `shasum -a 256 -c super-kanban.zip.sha256` in their folder and look for `OK`. If you have the source, [build the Mini App](#build-from-source) first.
2. Extract the entire `super-kanban/` folder under `plugins/` in the MiniMax Code data directory. The default manifest path is `~/.minimax/plugins/super-kanban/.minimax-plugin/plugin.json`. Use the client’s configured directory if different. Keep the hidden folder and avoid an extra level of nesting.
3. Restart MiniMax Code, sign in and check that the plugin is enabled. If it's missing, check the manifest path. Add a to-do in **Today**, then reopen the board to verify it was saved.

| Goal | Where to open it | What to expect |
| --- | --- | --- |
| Plan your day | Mini Apps → Installed → Super Kanban → Use | Add tasks, manage projects and export backups without chat access. Copy drafts if no chat is connected |
| Follow an existing conversation | Right panel of a local chat → Add tab → Mini Apps → My Mini Apps → Super Kanban → Use | Connect without sending a message. Extract the current reply, use the title or append a draft |
| Open from a new chat | In a local task choose Add attachments or skills → Plugins → Super Kanban. Send “Open only the Super Kanban Mini App. Take no other action.” | This uses the host agent and may cost credits. A plugin tag alone does not connect the chat |

## From one reply to acceptance

Suppose the latest AI reply says “Fixed the mobile sign-in button. The English layout still needs testing.” You want to pick this up tomorrow.

1. **Extract.** In **Today → Session inbox**, choose **Extract current chat**. Or choose **Find recent chats** to see up to 50 titles and statuses, then select one to extract the latest final answer. If the turn is running or lacks a confirmed final reply, refresh when it finishes.
2. **Review.** Open **Review source excerpt**. For a new task, use **Fill gaps from earlier replies → Use these fields** to fill a missing goal or acceptance criteria. A title is suggested only if blank or just a request to open the app. The latest progress and files stay intact.
3. **Save.** Choose a new or existing card under **Save to**. Similar titles are suggestions. Select “Retest the English layout” as a subtask and save. A card can link up to 12 MiniMax chats with independent update times. Completed or archived cards open a summary. Choose **Open task** to see the original.
4. **Pick it up tomorrow.** Choose **Remind me → Remind tomorrow**. Check **Today** and select **Followed up** when ready. Reminders stay inside the board and leave deadlines intact. Choose **Continue this task → Add to chat**. Check the destination and content in the host confirmation, then add it to the composer. You decide when to send. If the result is unclear, check the composer before retrying.
5. **Verify.** When the report arrives, compare the proposed update with the original card and select what to append. Paths mentioned in chat are text references. In **Tasks → Deliverables**, record a version and select an actual file to store a copy. Compare two versions as text, images or summaries. A revision request, acceptance of a file version and acceptance of the whole task are separate decisions.

## Tracking and AI permissions

| Action | What happens |
| --- | --- |
| Track this chat | Start from a selected chat’s preview to receive its events while the Mini App runs |
| Start auto-discovery | Off by default. The host sends events across chats, potentially including replies. Only individually tracked chats and those linked to active, unfinished tasks get local suggestions. Other events contribute metadata only |
| Pause tracking | Closing the inbox leaves tracking active. Pause it here or unload the page to stop. Unlinking a card leaves separately enabled tracking in place |
| Check linked chats for updates | After a break, compare timestamps for open tasks with the latest 50 chats. Missing matches and unknown dates are counted separately. Select a chat for its latest reply. Intermediate offline turns cannot be replayed |
| Refine with AI → Confirm refinement | Sends the extracted title and up to 4,000 characters of the latest final reply once. Manual edits and pasted earlier replies stay out of this request. Existing cards get wording suggestions for progress and next steps only |

**Tracking never calls AI, saves suggestions, changes status or accepts work automatically.** Compare a new reply with the previous one seen during this run or the saved task. Check any missing steps yourself.

## Data & access

The app stores the board and saved files in its host-managed data directory. It serves the page on the local loopback interface. Local imports can read selected logs, files and tool histories. Optional sync exchanges data with a paired board on this computer. AI requests go through the host agent and may use remote services.

The Mini App does not directly call installed tools, use the microphone or camera, send system notifications, register file extensions or monitor which host page you're viewing.

**Chat access and agent runs have separate permissions.** `session:read` covers all user chats even if you select just one. Check chat access under **Mini Apps → Installed → App actions → View details**. Some clients use [permission switches](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/docs/package-contract.md#permission-switches) without prompting. Where available, **Ask next time** resets a denial. “Allow this time” normally lasts until the Mini App stops or you switch accounts. Closing a panel or updating the app may leave access active.

Pausing tracking yourself keeps the preview. If the host ends tracking after revocation or chat deletion, or denies a read, the inbox clears its chat list and unsaved proposals. Manual edits remain available to copy. Saved cards stay intact. Without an active observer, the app may learn of a denial only on your next read. To clear the list immediately, return to it and select **Clear and stop**.

**Check the preview before sending.** Refinement, prioritization, planning and reviews each require confirmation for an `agent:run` request. The host agent may have access to project files, shell commands and tools. The app requests text only, denies tool permission requests and tries to cancel when a tool starts. Preauthorized actions may still run. Stopping a request or reaching a timeout may still cost credits and cannot undo completed actions. The board never retries an uncertain request on its own.

## Plan today and review a project

- **One card.** Type a title in **Today** and press Enter, or choose **Plan steps** to add up to five steps. Choose up to three targets. Bring forward unfinished selections within seven days. With search clear, no focus selected and at least two candidates, open **Start here** for an AI ranking preview. It uses labels, status, dates and other signals for up to 12 tasks. The title key stays local.
- **One project.** In **Projects**, create “Sunday reading club” and choose **Plan tasks**. Type one task per line or preview an AI request. Only the goal is included by default. Selected project context adds memory text or open task titles and statuses. Edit and save one to five cards. See them in **Tasks → List → By project**.
- **One week.** Open **Today → Daily brief** for seven local days of activity. Optional scheduled briefs cover the whole board and retain the latest 14 reports. Keep decisions, constraints and lessons in **Project memory**. A project review includes up to 12 numbered tasks and the text of memories you select. **Portfolio review** covers up to eight projects and 12 actions. You can turn actions into subtasks.

## Bring progress back from DSH or another tool

Choose **Create from another tool** in **Projects** or **Today → Session inbox**. Extraction runs locally without a model. External chats have no background tracking.

1. Choose **Find selected tools** (**Find all tools** in older builds). Common tools covers the last seven days of DSH, Codex, OpenCode, Claude Code, WorkBuddy and Antigravity. Opt in to pi and Grok Build separately. Discovery may read parts of Claude Code and pi logs to identify titles and folders.
2. Select a folder and chat. Create a task directly for a title-only card. For the conversation, choose **Extract from conversation**, then **Review all turns** before editing for up to 100 turns. For missing DSH command-line sessions, select DSH alone, choose **Find local folders**, then **Include ungrouped sessions**.
3. Check the project, goal, next steps and references before creating a task. Return to the same source for **Extract progress**, check the original card and select **Save progress**. Status and progress stay unchanged by default. A new card keeps the tool tag and a local identifier to prevent duplicates. It does not bind a host chat.

**Switch tools.** Choose **Continue this task → Continue in another tool**, remove private details and copy the handoff. Bring the result back through **Create from pasted reply → Extract locally** to create a card or append to one without binding a source. Paste a final answer or complete exchanges in this format, up to 65,536 characters and 100 turns in total.

```text
User: Check the mobile sign-in page.
Assistant: Goal: Keep the entire sign-in button visible on narrow screens.
Acceptance criteria: No horizontal scrolling at 320 pixels wide.
User: What still needs testing?
Assistant: Progress: 75%
Next steps: Retest the English interface.
Deliverables: reports/login.md
```

Use **Import log** for compatible pi v3, older Grok Build ACP, legacy Cursor CLI or Antigravity desktop logs. Grok Build 2.x discovery reads metadata only. Paste the reply instead. WorkBuddy 5.13.2 support requires verifiable text from a main conversation. Older logs can contain reasoning. Remove sensitive details first. [Formats and limits](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md)

## Backups and transfers

The host stores data under `context.dataDir/super-kanban/`, separate from DSH. The board keeps approved content and chat fingerprints without copying raw chat IDs or full conversations. Open **More board actions → Maintenance & backup**.

| Goal | Steps |
| --- | --- |
| Restore this app | Choose **Back up to a file → Back up records and saved files**. Full packages include Trash and saved copies. Restore replaces the board. JSON contains unencrypted records only. Restore points cannot undo file operations |
| Copy to DSH | Both apps need migration support. Under **Copy to another app**, export the package. In the other app, select and preview it under the same option. Confirm to add portable records and linked copies. Identical records are skipped. Conflicting IDs stop the import |
| Stay in sync | Review the scope under **Keep both apps in sync → Background sync**. On the same computer and OS account, generate a code in one app. Choose **Enter a pairing code** in the other, paste it within 10 minutes and confirm. Between devices, transfer manual sync files in order. Send a full sync after a missed file |

The first sync covers all portable board content. Later syncs send only changes. Review conflicts, pause or disconnect at any time. Chat links, deletions and settings stay local. Backups exclude schedules and brief history. Only import trusted files. Preview sends the file to the current board service. Manual `.skpack` exports support optional passphrase encryption. Lost passphrases cannot be recovered. Scheduled encrypted backups are off by default. When enabled, the service keeps seven snapshots locally and catches up with a current snapshot after restarting.

## Upgrade or remove

Pause sync, export a backup and keep a separate data copy. Fully quit the client, move the old `super-kanban/` folder outside `plugins/`, then install the complete new folder. Reopen an existing card and check deliverables and chat extraction before resuming sync. To remove, take out only the plugin folder. Host-managed data may remain.

Before downgrading, keep a fresh export as well as the previous build and pre-upgrade data. Beta.6 cannot read scheduled briefs with project groups. Manual sync and encryption require beta.8 or a compatible version. Background pairing and review follow-ups require beta.9 or a compatible version. Older builds can lose memories, additional chat links or file versions.

## Build from source

From the [source repository](https://github.com/topmindspace/dsh-super-kanban) root, use Node.js `>=22.19.0`.

```sh
npm ci --prefix platform --ignore-scripts
npm run build:minimax --prefix platform
node platform/scripts/check-minimax.mjs
```

Use `dist/minimax/super-kanban/` or the ZIP and checksum beside it. React and ReactDOM MIT notices are in `miniapp/client/`.

## Tested environment

- **MiniMax Code 3.1.30 on macOS arm64.** Tested startup, granting, denying and revoking chat access, two-way task sync with DSH, a 512 MiB transfer to DSH, rollback and upgrade. The test account's recent chat list was empty. Tests with nonempty replies used synthetic data. This run did not invoke a live model.
- **MiniMax Code 3.1.29 on macOS arm64.** Earlier checks covered the standalone window, chat panel, single-chat tracking, refinement and JSON restore. Full desktop testing on Windows is pending.

Start the app from MiniMax Code. It requires `node:sqlite` and the host's [loopback authentication](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/docs/runtime.md#loopback-authentication). Before opening the board, the app checks that the host rejects an unauthenticated local request. If that check fails, the service closes. Copy unsaved edits before refreshing an expired page.

[MiniMax installation guide](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps) · [Runtime contract](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/docs/runtime.md) · [Troubleshooting](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md)
