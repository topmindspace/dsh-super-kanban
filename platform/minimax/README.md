# Super Kanban for MiniMax Code

[简体中文](README.zh-CN.md) · **English** · [Install](#install) · [Upgrade](#upgrade-or-remove) · [Permissions](#data--access)

Turn unfinished work from a chat into a task you can pick up tomorrow. You can manage tasks without chat access or a model.

Requires MiniMax Code desktop `>=3.1.20`. DSH is optional. Already installed? Follow the [upgrade steps](#upgrade-or-remove).

If an internal test build has a higher version, save drafts, pause sync, export a full backup and quit both apps. Keep the installation and its data intact. Test in a separate user environment.

You can compare replies with outstanding promises, review a project brief and draft a request for missing evidence on the original task. To try a [local build](#build-from-source), use sample data in a separate test data directory.

## Install

📦 **Install**　Open **Mini Apps**, click the arrow next to **Create** and select **Import from a Git repository**. Paste this link, preview the permissions and choose **Import**.

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **Open**　Mini Apps → Installed → Super Kanban → Use.

🤖 **Prefer to ask your agent?** Send this in a local MiniMax Code chat.

```text
Find the latest stable minimax-v release at https://github.com/topmindspace/dsh-super-kanban/releases and download super-kanban.zip and super-kanban.zip.sha256 from the same tag. Verify the checksum and the version in plugin.json, show me the version and permissions, then wait for my approval before installing. Stop if already installed.
```

<details>
<summary>Want in-app updates? Install from the author’s marketplace</summary>

If **Add plugin marketplace** is missing, use the Git import above.

Under **Add plugin marketplace**, enter `topmindspace/dsh-super-kanban` and set the Git ref to `minimax-dist`. Leave the checkout paths blank. Verify the marketplace name `topmindspace-super-kanban` and install Super Kanban.

The author maintains this third-party marketplace. Auto-sync may update unmodified plugins automatically. Use one installation method to avoid duplicates.

</details>

## Upgrade or remove

**Compare the installed version with the target stable release.** If either version is unknown or the target is the same or older, don't uninstall or overwrite anything. Once you confirm a newer release, pause sync and choose **Maintenance & backup → Back up to a file → Back up records and saved files**.

🔄 **Author’s marketplace**　Choose **Manage → Marketplaces → Check for updates** and follow the update prompt.

**Git or manual install**　[Direct Git import](https://code.minimax.cn/docs/miniapp/authors/share) pins one commit. Re-importing may cause a name conflict. Follow the steps below to verify and install the new ZIP.

Reopen the board and verify an existing card and its files before resuming sync.

<details>
<summary>ZIP download, manual installation, rollback or removal</summary>

Choose the latest stable `minimax-v` release on [Releases](https://github.com/topmindspace/dsh-super-kanban/releases). Download `super-kanban.zip` and `super-kanban.zip.sha256` from the same tag. [Install with an agent](https://code.minimax.cn/docs/miniapp/authors/quickstart#finished)

1. Keep both files together. On macOS, run `shasum -a 256 -c super-kanban.zip.sha256` in their folder and look for `OK`. On Windows, compare the result of `Get-FileHash -Algorithm SHA256 .\super-kanban.zip` in PowerShell with the checksum. Stop if they differ.
2. Extract the ZIP to a temporary folder. Check that `version` in `super-kanban/.minimax-plugin/plugin.json` matches the version in the tag. For upgrades, also confirm it is newer than the installed version. Stop if you cannot verify this.
3. Quit the client. If upgrading, move the old `super-kanban/` folder outside `plugins/` and keep it. Stop if you cannot find the old build.
4. Place the entire extracted `super-kanban/` folder in `plugins/` under your client data directory, including hidden files. The default manifest is `~/.minimax/plugins/super-kanban/.minimax-plugin/plugin.json`. Restart, sign in and enable it.

To remove a manual install, quit the client and move the plugin folder out. To roll back, pause sync on both sides, keep separate full backups from before and after the upgrade, and quit both apps. Install the older build in a separate user environment and restore a healthy pre-upgrade backup there. Never downgrade a recovered board in place. Older JSON exports can lose the recovery marker. Use the newer build for the post-upgrade backup and check both boards before pairing again.

</details>

## From one reply to acceptance

Consider this fictional reply. “Fixed the sign-in button. The English interface still needs testing.”

1. In an existing local chat, select **Add tab → Mini Apps → My Mini Apps → Super Kanban → Use**.
2. Open **Today → Session inbox → Extract current chat**, select “Retest the English interface” and save it to a new or existing card.
3. Choose **Continue this task → Add to chat** and review the draft before sending it. When done, check the file version in **Deliverables** and confirm the task separately.

[Import from other tools](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [Planning, focus and reviews](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md)

## Tracking and AI permissions

| Action | What it reads or sends |
| --- | --- |
| Check this chat automatically after saving (candidate) | Off by default. Reopening or returning to the board checks the latest reply by ID, including chats outside the most recent 50 |
| Track this chat | Off by default. Listens for that chat’s updates while the Mini App runs, even when the inbox closes |
| Start auto-discovery | Off by default. Events across chats may include replies. Only tracked chats and those linked to open tasks get local suggestions. Others contribute metadata only |
| Pause tracking | Stops events but keeps suggestions. Unloading the page also stops tracking. Unlinking a task leaves separate tracking active |
| Check linked chats for updates | Compares timestamps with up to 50 recent chats. Select a chat to read its latest reply. Intermediate offline turns cannot be replayed |
| Refine with AI → Confirm refinement | Sends the extracted title and up to 4,000 characters of the latest final reply once. Manual edits and pasted earlier replies stay out of this request |

**The candidate includes the reminder extension in the same installation.** In a local chat, use `/kanban-remind en` for English, `/kanban-remind on` for Chinese or `/kanban-remind off` to disable it. A reminder can appear after a successful turn even with the board closed. It operates independently of automatic checks and never forwards chat content or calls a model.

**Catch up after a break.** Select **Check this chat automatically after saving** when creating or linking a task. For an existing link, extract the original chat again and select **Enable automatic checks**. A fingerprint alone cannot recover an ID. Open the board from the original chat to extract it. Use **Automatic checks** in the inbox to check now or stop individual checks. You can select up to 20 chats. A stopped board records no intermediate turns. When reopened it checks the latest permitted replies. Ask next time can prompt again.

Tracking native MiniMax chats never calls AI, changes cards or accepts work automatically. Select **Clear and stop** in the list to clear unsaved suggestions and local automatic checks.

## Batch creation and chat controls

In **Today** or **Projects**, choose **Find recent tasks**. The board suggests tasks locally from seven days of chat titles across tools, without a model. Choose **Select suggestions**, review titles and projects, then confirm. Only visible selections count. The board skips previously imported chats and matching titles in the same project. Review similar titles yourself. Reopen the picker on the same page within five minutes to **Undo batch**. Only untouched new cards without references from the latest batch move to the trash.

**Mini App candidate `0.3.2`.** Select **Find across tools** in Tasks or the session inbox. Search by title, tool, project or folder and expand the range to 30 days. Loading more preserves edits and selections. Each search covers up to 8 pages and 200 candidates from accessible local indexes. Create up to 50 tasks per batch. Use the host shortcut above the list for the host’s own chats.

- To check progress, choose **Extract from conversation** on a result. Review a reply to create or update a task without connecting a folder or enabling tracking. Paste the reply for title-only sources. Selections expire five minutes after discovery, even when you load more pages.

**For a one-time review**, select 1–12 visible chats and choose **AI analysis → Read conversations and match tasks**. The board checks the history available from each tool, combines repeated content and selects exchanges relevant to the current goal. How many fit depends on their length. For “continue”, it looks back at the original request, corrections and recent progress. With incomplete history, a one-time review can use the latest exchange only if it makes sense on its own. Chats with too little context stay local for review.

Review the preview before choosing **Send once**. MiniMax Code selects the model at send time and may use a third-party provider. The request can include the title, filtered exchanges, a link flag and up to two matching open tasks in the same project with titles, goal excerpts, statuses, progress and a flag for a matching summary. Notes are compared locally. Choose **Review changes** to check proposed updates separately from batch creation. A one-time review does not enable automation.

**When to check a chat yourself.** Restrictions such as “wait for my confirmation”, changed project assignments or insufficient evidence prevent automatic writes. Skip and duplicate decisions are excluded from recommendations and unchecked after manual analysis. You can select them again individually.

**To handle future activity automatically**, expand **Local tools**, select the tools to monitor and choose a mode under **On new activity**. For either AI mode, choose what to share and set a daily limit. Check the scope and recipient, then authorize once for future activity.

| Mode | What the board does |
| --- | --- |
| Track only | Checks titles and activity times. No exchange extraction, model requests or card changes. |
| Automatically suggest actions | Compares exchanges with existing tasks and shows suggestions in **Recent activity**. You decide whether to save. |
| Automatically apply high-confidence actions | When a high-confidence model decision agrees with local evidence, the board creates a to-do for distinct new work or appends notes to a unique match. Existing status, progress and acceptance stay unchanged. Changed goals, possible duplicates and unclear matches stay for review. |

- **Scope.** Tracking covers accessible current and future local folders of the selected tools. Only new activity after authorization triggers automatic analysis, which may use earlier context. The service checks the last seven days every five minutes, even with the board closed while the service runs. MiniMax Code may suspend the Mini App service. Restarting the service checks the last seven days again.
- **What AI can see.** Authorize **Key exchanges and matching tasks** to send the chat title, filtered excerpts, a link flag and details of up to two matching tasks in the same project. Task details include titles, goal excerpts, status, progress and a flag for a matching summary. Notes are compared locally.
- **MiniMax Code.** You can also choose **Match scores and flags only**. The board reads the conversation locally and the main agent receives numbers and flags without the actual text. Existing grants keep this scope. The host still checks its own permissions and may ask again after **Allow this time**. The host may retain analysis sessions. Its main agent may already have file and tool access. The board denies tool permission requests and tries to stop analysis on tool events. Previously authorized actions can still run.
- **If tracking pauses.** After restoring or clearing the board, choose tools and authorize again. For damaged records, check that the local data folder is accessible and follow the prompt to reset tracking. Saved tasks stay intact. If MiniMax Code has not confirmed that the model stopped, wait for it to finish. Restart the Mini App if it remains unresponsive.
- **Daily processing limit.** Enter a positive whole number (default 12) or choose **No item limit**. Each item counts when processing starts, even if it fails. Changing the limit preserves today’s usage. Each check processes what time and budget allow and leaves the rest queued. Model charges, host rate limits and quotas still apply.
- **Review or stop.** The badge counts unseen chats. Open **Recent automatic changes** to visit cards from the last 12 automatic changes. **Mark as seen** clears only the current activity. The grant covers the selected tools, provider and model. Authorize a different recipient before switching. Check permissions and budget if analysis pauses. Select **Track only** and choose **Turn off AI and keep tracking** to stop automatic analysis. **Turn off and clear tracking** also removes the local tracking records. Saved tasks and notes remain. Grants are excluded from backups and sync.

If a chat from another tool has a title but no readable reply, choose **Use title only** to continue editing the draft. To record progress, paste a reply and check it before saving.

Open **More board actions → AI chat controls**. Choose **Search tasks** or **Search and create tasks**, select one project or **Unassigned** and save. In your host chat, ask “What’s still open in Super Kanban?” With creation enabled, try “Create a Super Kanban task called Review trial feedback.”

Access starts off. Once enabled, all host chats with these tools can get task IDs, titles and statuses in scope. Creation access lets them add tasks directly. The tools cannot read notes, edit or delete existing cards. Revoke access in the board header at any time. Restarting the service clears it.

While the board runs an AI analysis, its chat tools pause for all chats to prevent imported text from triggering actions. The tools resume when the run ends. If the host loses contact and cannot confirm completion, restart the Mini App and enable access again.

## Data & access

- **Automatic checks in the development build.** Opting in stores chat IDs, fingerprints, link identifiers and expiry times separately in `context.dataDir/super-kanban/session-follow.json`. This local plaintext file contains no chat text and stays out of backups, sync and MCP. Entries expire after 30 days and are removed on the next check or board save. Unlinking, archiving, completing or deleting the task also ends the check. A host permission denial clears the list.
- **Chat controls.** The host-managed MCP tools use a separate grant on the board. Task results may enter chat history or reach the model.
- **Chats.** `session:read` covers every user chat, even when you pick one. Check access under **Mini Apps → Installed → App actions → View details**. Some versions use permission switches. After revocation the app may learn of a denial on its next read. Saved cards remain.
- **Agent.** Confirm each request for refinement, ranking, planning or review. Automatic analysis across tools requires a separate grant. The host agent runs through `agent:run` and may use remote models, credits, files, shell commands and tools. The board requests text only, denies tool requests and tries to cancel when a tool starts. Preauthorized actions may still run. Stopped or timed-out requests may still incur charges.
- **Local access.** The host starts a Node service on `127.0.0.1`. The board and saved files live under `context.dataDir/super-kanban/`. Imports can read selected files, logs or local tool histories. The app does not directly launch external programs, invoke installed tools or Connectors, use the microphone or camera, send system notifications, handle file extensions or monitor your active host page.

**Pairing on this computer is off by default.** To sync with DSH, choose **Maintenance & backup → Keep both apps in sync → Background sync → Allow pairing on this computer**. Confirm the scope in both apps for a new pairing. Turning it on after an upgrade resumes any existing pairing.

The switch is stored in `context.dataDir/super-kanban/paired-exchange.json`. When enabled, the Mini App can create, read, update and remove encrypted exchange files outside its data directory in `~/.super-kanban-exchange/`. Switching it off stops access and keeps the pairing. To disconnect permanently, unlink in both apps before switching it off.

**Temporary files.** Manual package exports, uploads and decrypted working copies use temporary space under `context.dataDir/super-kanban/`. Leave enough room for both the original and decrypted copies. Manual transfer does not require pairing.

## Backups and transfers

DSH and MiniMax Code keep separate boards by default. Choose **More board actions → Maintenance & backup**.

| Goal | Steps |
| --- | --- |
| Restore this app | Use a full backup with saved files. Restoring replaces this board. JSON only contains unencrypted records |
| Copy to DSH | Both apps must support migration. Export under **Copy to another app** and preview before appending in DSH |
| Stay in sync | Under **Keep both apps in sync**, pair the boards with a code to enable automatic sync on one computer and OS account. Between devices, transfer files in order. The first transfer covers the whole portable board |

Chat links, settings and deletions stay local. Backups exclude schedules and brief history. Only import trusted files. Manual `.skpack` exports support optional passphrase encryption. Lost passphrases cannot be recovered. [Transfer guide](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md)

## Build from source

To reproduce a public release, check out the source from the same `minimax-v` tag as the ZIP. To build a candidate, check out the commit under review. Run these commands from the repository root with Node.js `>=22.19.0`.

```sh
npm ci --prefix platform --ignore-scripts
npm run build:minimax --prefix platform
node platform/scripts/check-minimax.mjs
```

Use `dist/minimax/super-kanban/` or the ZIP with its checksum from the same build. Check **Maintenance & backup → Interface build** against `CLIENT_BUILD` in `miniapp/client/board.js`. React and ReactDOM MIT notices are in `miniapp/client/`.

<details>
<summary>Release files for the changes listed on 2026-12-30</summary>

Mini App public release `0.2.4` · [source](https://github.com/topmindspace/dsh-super-kanban/tree/minimax-v0.2.4) · [ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip) · [SHA-256](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.4/super-kanban.zip.sha256)

The version in `.minimax-plugin/plugin.json` must match the release tag. The minimum desktop version is listed in `miniapp/miniapp.json` as `>=3.1.20`.

</details>

## Tested environment

**Development build on MiniMax Code 3.1.31, macOS arm64.** An isolated desktop profile loaded the local combined package and tested main chat events with the board stopped, a standalone window and denied access. A local model stub supplied the reply. Packaged browser tests used a simulated chat bridge for automatic checks and revocation.

**0.2.4 trial on MiniMax Code 3.1.30, macOS arm64.** A live model searched and created tasks in an isolated Mini App. Cross-tool suggestions, batch creation, duplicate handling and undo used synthetic chats. Windows desktop testing is pending.

**0.2.0 on MiniMax Code 3.1.30, macOS arm64.** Upgraded the manual installation from beta.13. Verified the version and permission prompts, existing task count, a draft in Today, refresh, stop and restart. Both permissions stayed on Ask next time. This account had no third-party marketplace menu.

Earlier builds

- **MiniMax Code 3.1.30 on macOS arm64.** Tested startup, granting and revoking chat access, two-way task sync with DSH, a 512 MiB transfer to DSH, rollback and upgrade. The test account’s recent chat list was empty. Tests with replies used synthetic data. No live model ran.
- **MiniMax Code 3.1.29 on macOS arm64.** Tested the standalone window, chat panel, single-chat tracking, refinement and JSON restore.

The host must support `node:sqlite` and [loopback authentication](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/docs/runtime.md#loopback-authentication). The service closes if the host accepts unauthenticated local requests at startup. [Troubleshooting](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md)
