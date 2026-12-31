# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.14.x | ✅ (release candidate) |
| 0.13.x | ✅ (current release line) |
| 0.12.x | 🟡 (previous line, best-effort fixes) |
| < 0.12 | ❌ (end of support) |

The candidate and current public release line receive security fixes. See [INSTALL.md](./docs/INSTALL.md).

## Reporting a vulnerability

Please report suspected vulnerabilities **privately** through GitHub's
[private vulnerability reporting](https://github.com/topmindspace/dsh-super-kanban/security/advisories/new).
Do **not** open a public issue for a security problem.

Please include:

- the affected version (`package.json` version, or commit for a git install),
- a description of the issue and its impact,
- reproduction steps or a proof of concept,
- any relevant logs **with tokens and personal data removed**.

You can expect an acknowledgement on a best-effort basis, usually within a few
days. We will keep you informed about the fix and, unless you ask otherwise,
credit you in the release notes. Please give us a reasonable window to ship a
fix before any public disclosure.

## Scope and threat model

Super Kanban runs inside DSH or as a separately installed MiniMax Code Mini App. Both use local storage. Neither sends telemetry. A user with access to the board data directory can read its unencrypted state.

In DSH, the host admits the owner. In MiniMax, the [host's loopback guard](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/docs/runtime.md#loopback-authentication) authenticates requests before the app handler. The app binds only to the assigned 127.0.0.1 port. At startup it keeps its routes closed until an unauthenticated local probe receives HTTP 401. A failed check closes the listener. The app also checks Host and Origin and limits headers and request duration. These checks depend on a trusted host and OS account. Do not expose the listener through a proxy or run the entry as a public server.

### Host chat controls and recent task suggestions

From DSH plugin `0.13.3` and MiniMax Mini App `0.2.4`, **AI chat controls** are off by default. DSH registers native tools. MiniMax uses host-managed MCP behind its loopback guard. Neither integration requires a public MCP server. Host authentication alone does not grant the tools access to the board.

- The board grants access to one project or **Unassigned** for **all host chats able to invoke these tools**. Results can enter chat history and reach the model. `kanban_search` returns the scope, counts and unarchived task IDs, titles and statuses. Hidden tags and view filters do not narrow this grant. The tools cannot read notes or attachments, edit existing cards or delete them.
- With creation enabled, `kanban_create` can add a task directly without a second board confirmation. Use search-only access if a chat processes untrusted text. Revoke access from the board header. Restarting the service clears the grant. It is excluded from backups and sync. In MiniMax, both tools pause across chats during in-app AI analysis. If the host cannot confirm completion, restart the Mini App before enabling access again.
- **Find recent tasks** runs locally when opened. The board uses recent titles and metadata from selected tools to suggest tasks without a model. Some adapters read bounded log sections to verify identity or find titles. Check the tool list and project before confirming. This action creates independent cards without enabling background imports. Undo moves only unchanged, unreferenced new cards to the trash. It does not erase data already exported or synced.

- **Cross-tool tracking.** Opting in covers accessible folders of the selected tools, including new folders. The service checks the last seven days every five minutes while running and catches up on restart. MiniMax Code can suspend its service when the board closes. Some adapters inspect bounded log fragments to identify titles. Track-only mode never extracts exchanges for analysis, invokes a model or changes tasks. The private `intake-watch.json` stores the grant, recipient, counters, hashed chat identities, timestamps, unseen flags, decisions, evidence digests and task references as applicable. It stays outside backups and sync. Turning off AI keeps local tracking. Disabling tracking clears local records. Restoring or clearing the board invalidates tracking grants in the same state write. Unreadable tracking records pause processing. Resetting the records does not delete tasks.
- **One-time cross-tool AI analysis.** For up to 12 visible selections, the board reads history locally, selecting exchanges according to the current goal, corrections, new evidence and space available. When history is unavailable, only a self-contained verified last exchange can be used. Review the exact prompt. Manual MiniMax requests use the host’s model selection at send time, which can include third-party providers. DSH shows the provider and model. It can include titles, filtered exchanges, a link flag and up to two matching active tasks per chat with title, status, progress, goal excerpt and a flag for a matching summary. The board compares notes locally and adds no notes, folder metadata, receipt keys or native IDs to the prompt. Each proposed change requires confirmation and fresh revision checks.
- **Automatic cross-tool AI analysis.** A separate grant binds the tools, provider, model, evidence and action mode. Only activity after authorization triggers analysis, which can include earlier exchanges. Choose a daily item limit (12 by default) or remove that limit. Attempts count when claimed, including failures. Changing the limit retains usage and pending work. New scopes apply only to subsequent activity. Host limits still apply. DSH requires **Use AI to analyze chats** and available shared budget.
- **Key exchanges and matching tasks.** With explicit authorization, either host can receive titles, filtered excerpts and matching fields as above without another preview. The board selects relevant exchanges within an input budget. It cannot guarantee that all sensitive content has been removed. Earlier DSH approvals retain the four-exchange limit. Earlier MiniMax approvals send only match scores, counts and flags. Changing the daily limit does not widen these approvals.
- **MiniMax agent access.** The Node service starts a separate [Agent turn](https://code.minimax.io/docs/miniapp/reference/agent-api) with the approved model. MiniMax may retain the chat. The main agent may have file and tool access. The board blocks its MCP tools during analysis, denies permission requests and attempts cancellation on tool events. Preauthorized actions may already have run. For untrusted sources, use tracking only or choose **Match scores and flags only** to withhold conversation and card text.
- **Automatic changes.** Suggestion mode leaves tasks untouched. With explicit permission to apply high-confidence actions, a matching local decision and fresh grant, project assignment, history and task checks are required. The board may create a to-do or append notes to a single matching task. Card text comes from local evidence. Existing status, progress and acceptance stay unchanged. Local checks look for user restrictions before filtering excerpts. They cannot recognize every phrasing. Uncertain items remain for review. Revocation cannot retract requests already sent, cancel incurred costs or undo saved changes. Saved content can enter normal backups and sync.

### Where data lives

- **MiniMax only.** The optional in-chat reminder uses transient turn state and does not send chat content to the Mini App. Automatic checks require a separate opt-in per linked chat. The Mini App stores the original chat ID and binding in plaintext in `context.dataDir/super-kanban/session-follow.json`. Protect that directory. Entries are valid for 30 days and pruned on access or board writes. The file is excluded from exports, sync, MCP and model requests. The host's chat permission applies to all user chats. Only selected IDs are automatically queried, on reopen or returning to the page. A denial is detected on read. Use **Clear and stop** before changing accounts or sharing a device.
- In MiniMax Code Mini App 0.2.2 and later, manual package transfers and incoming paired packages use private temporary directories under `context.dataDir/super-kanban/`. Allow space there for the upload and its decrypted copy. DSH continues to use the system temporary directory. Pairing has a separate opt-in for the exchange folder.
- The Mini App stores its board in `context.dataDir/super-kanban/`. Both editions may retain restore points, delivery copies, local pairing credentials, sync history and encrypted scheduled backups. Protect each directory separately. See the [file inventory](docs/INSTALL.md).

- The board state and session analysis cache are written to
  `$DSH_HOME/storages/super-kanban/` using atomic file writes.
- DSH session logs are read **read-only** from `$DSH_HOME/sessions/` and the
  project cache under `$DSH_HOME/storages/`. The optional SQLite session reader uses read-only connections to schema 3. It does not migrate sessions, restore cold payloads or change session records. SQLite may create shared-memory or WAL sidecar files. The same workspace exclusions and network analysis settings apply to readable sessions in both backends.
- Opening Projects or a project board checks known project directories for visible sessions in the last seven days. Users can disable automatic detection in either view. Existing off preferences are honored. The check returns tool names and per-tool errors. Saving a connection requires an explicit choice. By default, an owner also chooses which sessions to add. Enabling automatic to-dos for one tool, folder and destination allows new matching sessions to create cards there without another prompt; it does not authorize other connections or destinations. The project activity panel reads titles from enabled saved connections only. Pausing a source stops automatic reads and invalidates activity actions for that source. Activity does not send source data to the model.
- DSH excludes MiniMax Code from automatic project discovery. Cross-tool monitoring can include it only after an explicit selection. Select it only if all accounts sharing the local MiniMax data directory may be accessed. The supported schema has no per-account marker. The adapter checks project ownership and visibility, including committed WAL changes. SQLite may maintain shared-memory or WAL files while reading.
- The Mini App owner can choose local indexes from DSH, Codex, OpenCode, Claude Code, WorkBuddy and Antigravity. pi and Grok Build are additional opt-in sources in both hosts. Host chat permissions are separate. Only the service resolves paths. The browser selects a folder and session using temporary tokens. Saving revalidates the selection and keeps a local deduplication digest, the edited title, project and tool tag. One-time title import alone adds no chat binding, background scan or original path. Titles themselves can contain private information.
- Discovery and refresh for pi can read up to 64 KiB from each end of a session log to validate identity, title and activity. This may cover the entire file for a short conversation. Grok Build discovery uses local descriptors. An explicitly linked DSH connection can refresh in the background or create new cards if enabled. The default search excludes both tools.
- **On-demand extraction** is separate from list, refresh and automatic import. Selecting one conversation on the owner page allows a bounded local read from the other host, Codex, OpenCode, Claude Code or compatible single-account WorkBuddy text logs. Only closed, paired Read, Glob and Grep steps may intervene in supported WorkBuddy records. Tool data is excluded from the proposal. The default is the latest exchange. An explicit history request checks up to 100 user requests and final replies. The worker checks identity, visibility, ordering and completion, then returns filtered excerpts and suggested fields. Saving rechecks the selected scope, including changes to earlier exchanges. The timeline is transient. The adapters can also read pi v3, older Grok ACP logs and completed Antigravity desktop exchanges in a single verified workspace. Grok 2.x is metadata-only. Manual input remains available. The file picker processes the chosen log on the page, never submits the file or its path, and does not verify ownership of a manually selected excerpt. A step status cannot confirm whole-session completion.
- Pasted text is parsed in the page. Pasting without a source can create a standalone task or append reviewed fields to a selected one. It does not grant session access. For a connected source in DSH, explicitly linking and saving progress updates the source and card together. No model call, clipboard read, attachment download, foreign-session write or automatic acceptance occurs. Rules reduce common leaks but cannot reliably identify all secrets. Review each field, including the request-derived goal, and deselect unwanted references. Approved text may enter exports, synchronization, future prompts or other enabled board features. A reference is a text claim and conveys no permission to open the file.
- Recent-directory discovery runs on request for the selected tools and returns directory names, matching tools and activity times. A project preview then reads sessions for the selected absolute directory. SQLite indexes are opened read-only. Claude Code reads bounded head and tail slices of candidate transcripts to verify the first identifiable main-session working directory. Project discovery returns tool matches only. A session preview can additionally extract explicit title metadata. Linking stores the tool, native ID, directory, title, and activity time. Optional background refresh looks up previously linked sessions. These operations make no model requests.
- When the owner selects a file as task evidence, the browser submits its name, size and modification time. The owner can preview and opt in to saving up to 1,200 characters of UTF-8 text. Board exports include these records and excerpts. Unlinking a session retains saved file records, which the owner can remove individually.
- Plugin diagnostics use operation names, failure categories and recovery filenames.
  Corrupt JSON, admission failures and provider errors can include private data.
  Their raw messages are excluded from these logs.
- Board files and raw session logs are stored locally. The DSH plugin routes model requests through DSH. The MiniMax Code Mini App uses the host agent.

### Network and credentials

- For session analysis, the DSH plugin uses the host’s native LLM service.
  Provider routing, model
  selection and credentials (DSH account, API key, third-party providers) are
  all resolved by DSH. The plugin does not read `~/.dsh/.credentials.yaml`
  or request the provider token. Secrets included in user content may still
  appear in local records, backups and exports. Review them before sharing.
- The board browser calls its own DSH origin (`/super-kanban/api/*`); the plugin does not open a listening port. Whether the DSH web server is reachable off the machine depends on the host configuration. This API still requires an admitted owner. There is no analytics endpoint, no
  update check, no remote configuration fetch and no telemetry.
- The browser half may only fetch from the same origin; it does not load
  external fonts, images or scripts.
- **Development build only.** An incomplete recovery pauses background reads, scheduled backup rotation and sync across restarts. Automatic project discovery and polling stop. Copies whose owners cannot be confirmed remain available for download and cannot be permanently removed. Keep the saved original private. Restore a trusted healthy backup or review the recovered board explicitly before resuming. Pair again after checking both boards.
- **Development build only.** Manual scans and retries bind the displayed destination and scope. A local-only run cannot start sending chats when a model becomes available. The scanner checks the log’s working directory, source version and workspace ownership again before dispatch, retry and writeback. Changes to effective tool permissions or import destinations require a new restore preview.
- New boards use local rules for scans. Turn on network analysis in Board Settings after reviewing the provider and data scope. Restoring a backup preserves an existing opt-out and leaves analysis off if the restored route differs.
  Quick chat sends a model request only when the user submits text.

### Where model requests go (data recipients)

In development builds, project planning sends the displayed instructions and the entered goal after confirmation. Existing titles are checked locally for duplicates. A cross-tool handoff is a separate editable draft built locally from a single card. It may include excerpts from private notes. Check the text before copying it.

- The DSH session inbox uses local rules. The board’s **Use AI to analyze chats** setting controls scans, manual reassessment, automatic cross-tool analysis and continuation draft polishing. One-time cross-tool analysis, user-initiated prioritization, project reviews and memory refinement use the selected model independently of this switch.
- For native MiniMax chats, **Refine with AI** sends the extracted title and up to 4,000 characters from the latest final reply after confirmation. It excludes manual edits and pasted earlier replies. The Mini App uses a fresh `agent:run` request for each confirmed refinement, prioritization or review. These requests may use credits. The host agent may have workspace or tool permissions. The app declines tool requests and attempts to cancel on tool events, but preauthorized operations may already have run.
- Project review sends totals and numbered facts for up to 12 tasks. Portfolio review covers up to eight projects and 12 actions. Title and project name keys stay local. If you select project memories for a review, their text is included in the request. Check the preview for sensitive content.
- Current DSH clients include the displayed provider and model with manual reassessment, draft polishing and Quick chat requests. When the recipient has changed, the server stops before dispatch and leaves the quota untouched. Older clients may omit this check.
- DSH session analysis sends a system prompt, a **compacted session digest** (≤1.5KB per session) and, only when there is a corresponding card, that card’s short title and status. It does not include neighboring cards or board task IDs. The digest can contain recent messages, todo and error summaries, and file paths.
- The analysis path masks common credential patterns in excerpts, the bound title and malformed output reused for a correction. Examples include authorization and cookie headers, key assignments, common command-line token and password flags, signed URL parameters, connection strings and PEM private keys. This is a best-effort filter. Unrecognized secrets and private project information may remain. Keep network analysis off for sensitive work. Draft polishing and the attached Quick chat reference also mask common credentials. Explicit chat input, prior exchanges and the Mini App agent are outside this filter. Local source evidence stays intact.
- Handoff generation is local. A linked session keeps its existing composer contents. If placement is unconfirmed, the plugin holds its own continuation text in window memory for recovery from the same board and card. It clears that copy on successful placement, confirmed discard or plugin teardown. Choosing **Polish with AI** sends the current draft of up to 3,000 characters to the configured model, including any criteria, paths and source references present in the draft.
- Project and task notes stay in board state and are included in local exports.
- Quick chat sends its mode instruction and the submitted text (up to 4,000
  characters). Q&A can include up to four recent completed exchanges from the
  same provider and model. The one-shot modes (prompt writing, explain,
  summarize, polish, translation) send only the current passage. Switching
  routes starts fresh context. When you choose **Quick chat about this task**, the task's
  summary (goal, acceptance criteria, key facts, open issues, next steps,
  artifact paths and notes, up to 6,000 characters) is sent as reference with
  each Q&A request until you remove it. The transcript lives only in the
  memory of the current window. It survives closing the dialog, is never
  written to disk or to board state, and is cleared when you reload the
  window or start a new chat. **Save as task** saves the selected question and
  answer into a new task in local board state. **Place in session** fills the DSH
  input draft without sending it. The selected provider may account for quick
  chat separately from the board's analysis budget.
- The plugin does **not** pass a `sessionId` (which would let DSH's official
  routes attach their session-log payload), so no session log is uploaded to a
  model provider by the board.
- If you follow the DSH default model, requests go to whatever provider DSH is
  configured to use (for example the DeepSeek account or an API-key provider).
  If you explicitly select a third-party model in the board's model picker, the
  relevant request data goes to that provider under its terms and data policy.
  The model picker names the provider.
- Model requests may also be observed by LLM middleware installed in your DSH
  deployment (e.g. for attribution); that is part of the DSH/plugin trust
  boundary, not of this plugin.

### Optional local records

- [Background job receipts](docs/JOB-RECEIPTS.md) are opt-in on DSH only. An external tool writes a local snapshot. Share the copied task and session identifiers only with a trusted tool. Use opaque node and run IDs. The board displays a matching status without executing jobs, changing approvals or accepting tasks. Receipts stay outside model input, board backups and sync. A tool with write access to this file can misreport a result. Check the original job before accepting work.
- Enabling scheduled briefs retains up to 14 snapshots of board metrics. Task titles are opt-in. Disabling the schedule does not erase prior reports. Clear history in Daily brief to remove them.
- Full .skpack backups include archived bytes, even unlinked copies. Cross-host packages include only copies attached to transferred tasks and omit host links. Manual packages default to plaintext. JSON is always plaintext. File hashes detect corruption and do not establish trust. Selecting an import sends the package to the current board service for validation, then confirmation uploads it again. Use a trusted host and protect temporary storage. Scheduled reports and their preferences stay on the device.
- Attaching a file transfers the selected bytes to the board service. On a remote DSH connection this is the DSH host. No path from chat is used for this operation. Keep the board storage private. Copies and scheduled briefs are outside JSON exports and survive board restores or task deletion. Remove copies explicitly in Maintenance & backup. Review file types and origins before opening downloaded copies.
- Today’s local suggestions require no model. Optional AI prioritization sends the preview only after confirmation. The board sends up to 12 temporary codes with dates and fixed task signals, excluding the local key, titles, IDs, chat text, file paths and notes. Timing and status may still be sensitive. The MiniMax host can have its own workspace and tool permissions. The adapter requests cancellation on tool events and cannot guarantee that a tool has not already run. The board treats replies as plain text, validates codes and requires a separate action to set focus. A plan or continuation is a separate draft with different data.
- AI memory refinement and optional review context include explicitly selected text. Review the displayed payload for sensitive content before confirming.

- Scheduled backups require encryption. Manual packages can use it too. SKLOCK1 wraps the full file with AES-256-GCM, random 96-bit nonces and 128-bit tags. A fresh 16-byte salt and scrypt (N=131072, r=8, p=1) derive a key from a passphrase. The unattended writer uses RSA-3072 OAEP-SHA256 to wrap a fresh random content key per snapshot. Its public key and passphrase-encrypted PKCS8 private key are included for portability. Previously written packages still require the original passphrase.
- The current board host sees the passphrase in request bodies. Use only a trusted service over a protected connection. Keep request bodies out of diagnostic logs. Package encryption covers the exported file. Protect the local board, archives, temporary space, restore points and scheduled settings separately. Package authentication does not identify a sender. Treat imports as private and review the source before merging.
- The local sync ledger retains random peer and packet identifiers, record IDs, version markers and field digests, including references to previously seen records. This data may reveal patterns of activity. Neither the ledger nor the backup schedule travels with a board. No network sync service or OS job is installed automatically.
- MiniMax Code 0.2.1 and later require an independent opt-in under **Maintenance & backup → Keep both apps in sync → Background sync → Allow pairing on this computer**. It defaults to off even for existing pairings. Only an explicit local setting in `context.dataDir/super-kanban/paired-exchange.json` enables access to the exchange folder. Disabling it preserves the pairing.
- Background sync requires explicit consent on both hosts under the same local account. It operates on the whole portable board, including linked file copies. The code is a random 256-bit shared secret. Joining is single-use and expires after ten minutes. Protect the code even after joining. Each board retains the secret in `paired-sync.json` and a separate `paired-ledger.json` until disconnected. Both are excluded from exports. The exchange in `~/.super-kanban-exchange` contains encrypted control and data files, using separate HKDF-SHA256 keys and AES-256-GCM. The local account and board services must be trusted. Do not sync the directory to a cloud drive or expose the code in logs, screenshots or shared clipboard history. Disconnect both sides if exposed.
- A conflict holds the whole packet for explicit review. Disconnecting discards that packet and keeps all imported data. If the shared directory is damaged, forgetting a local pairing cannot revoke a copy held elsewhere. Check the other host and protect any remaining files. Automatic transfers share the import checks and recovery points with manual transfers.
- The optional macOS user LaunchAgent runs the installed backup script with the user's permissions. Only a direct, local CLI invocation can register or remove it. Only the DSH owner UI can request command previews containing local paths. The Mini App rejects that operation. Review paths, trust the board installation and Node runtime, and remove the job before moving or uninstalling the plugin. No passphrase goes into the job file.
- AI memory updates send the original memory plus one chosen evidence excerpt on confirmation. Review suggestions become ordinary local child tasks only after confirmation. Their text and review tags may then be included in exports and paired transfers.

### API surface

- Both hosts serve a private `/super-kanban/api` namespace. The Mini App limits routes and commands in `server/board-runtime.mjs`. It cannot invoke native DSH scanning, model configuration, `/chat`, or native DSH scheduling. DSH chat can stream sensitive text.
- Treat `/state`, `/export`, `/backup`, `/backup/preview`, `/backup/restore`, `/package/export`, `/package/preview`, `/package/restore`, `/delivery-files`, `/paired-sync`, `/brief-schedule` and `/backup-schedule` as private. Even a preview may receive private files or passphrases. Keep request bodies, pairing codes, filenames and response data out of logs. Confirm the target board and revision before replacing or merging data.

- The plugin's HTTP API (`/super-kanban/api/*`) is mounted on the local DSH web
  server and is restricted to the authenticated owner principal; non-owner
  peers are rejected with `403`. The model-catalogue endpoint (`GET
  /super-kanban/api/ai/models`) is read-only and exposes model ids/names only —
  never credentials.
- The tool-call preview endpoint (`GET /super-kanban/api/session/:id/tool-call`)
  is also read-only and owner-only. It serves bounded, clipped command and
  working-directory details from an in-memory LRU cache (with read-only session
  log fallback) strictly to power informed in-board approvals; it never persists
  these previews to board storage. Commands and arguments can contain private information. Check the execution host, working directory and full request before approving. Computer Use app decisions are remembered only on explicit selection.
- The browser half renders task content as text (no HTML injection from session
  data).

### Out of scope

- Vulnerabilities in DeepSeek Harness itself, in the model provider you
  configured (including third-party providers and their data handling), or in
  a model's behaviour. Report those upstream to the respective project.
- Incorrect or misleading task analysis output. The board is a decision aid;
  conclusions should be reviewed by a human.
- Issues that require an attacker to already control the user's DSH home
  directory, credentials file or local account.

### Hardening recommendations

- Keep DSH and the plugin up to date.
- Only configure model providers you trust: with a third-party provider the
  compacted session digest is sent to that provider. Review the provider list
  in **DSH Settings → Models** and choose the board's model in its model picker
  deliberately.
- Run untrusted repositories/workspaces with an isolated `DSH_HOME` and AI
  disabled.
- Review the data directory if you share a machine profile; board data can
  contain excerpts of your sessions.
