# Daily workflows

**English** · [简体中文](WORKFLOWS.md)

The [64-second demo](https://topmindspace.github.io/dsh-super-kanban/#demo) walks through live auto-scan on first open, in-board informed approvals, context-aware handoffs, automatic progress refresh, human acceptance, and multi-tool projects.

Super Kanban organizes DeepSeek Harness (DSH) sessions into tasks. Sessions execute the work; the board tracks status, handles in-board informed approvals, schedules deliverables, and preserves evidence.

## Open the board for the first time

The board shows progress when the first scan starts. If automatic scanning is off, choose **Scan recent sessions**. When the scan finishes, you can review the results and organize new tasks. If the scan finds no sessions to turn into tasks, choose **New task** or connect local tools from **Projects**.

If the board fails to load, choose **Retry**. If a scan stops early, retry from its result banner to use the same scan scope.

## Choose a board surface

The board has three surfaces. Only one is shown at a time and you can switch freely:

- **Full-page board** fills the main workspace for cross-project planning, bulk cleanup, and review. Open **Task board** from the left sidebar.
- **Side board** docks beside the active conversation and defaults to the current session's tasks. Click the board icon in the session header.
- **Floating board** floats over the conversation for quick status checks, approvals, and acceptance. Click the persistent floating launcher.

Switch surfaces from the board toolbar (**More board actions** in narrow panes), the small chevron beside the session header board icon, or the floating launcher's context menu. Drag the floating launcher along the edge to reposition it, or hide it from its context menu and re-enable it from **Board settings → Display & launcher**.

## Follow parallel sessions and in-board approvals

1. Watch the whole workload in the full-page board, or keep the side board open alongside your active session.
2. Open **Needs attention**, or act directly from the top live approval banner, a task card's **Approve** button, the task drawer, or the floating launcher strip. Tool approvals show the tool name, justification, working directory, and full command (with copy and retry) before you select **Allow once** or **Reject**. Plan reviews let you expand the full Markdown plan before selecting **Approve plan**. Click **Open session** whenever you want full conversation context.
3. Expand the floating board to review four fixed groups (**Awaiting acceptance**, **Needs attention**, **Running**, and **Recent**) with an inline search filter.
4. When a turn ends, its card pins above the floating launcher. Click the card to jump back to that conversation, or click the green check on hover to mark that turn as reviewed without changing the task's overall acceptance state.
5. Use **Add to-do** at the bottom of the floating board to create a quick standalone task in the active session's workspace.

On a multi-column board, click the plus button in a column header, enter a title, and press Enter. You can immediately type the next title. Choose **Full form** to add a goal, acceptance criteria, or a due date. The form opens with your title filled in.

## From deliverables to human acceptance

1. Open a task awaiting acceptance and review its acceptance criteria, subtasks, and main deliverable. **View deliverable** opens the file in its source session; **Open source** jumps back to the conversation.
2. Once acceptance criteria and subtasks are satisfied, select **Accept**. The board records human acceptance and locks the task status.
3. If more work or verification is needed, select **Continue this task** (or **Draft verification**). Choose the purpose, destination, and target session or workspace. The draft carries acceptance criteria, key facts, unfinished subtasks, and deliverables.
4. Use **Polish with AI** to preview a refined draft. Keep the original or apply the polished version (with one-click undo). Use **Restore template** to regenerate for the current selection. Review the draft and choose **Place in session** or **Start new session**, then confirm and send from the composer. If the composer already holds text or no workspace is available, use **Copy draft**.

### Example: delivering a homepage motion update

In the demo project **Aurora**, the homepage motion task has 5/8 subtasks done and still needs a real-device LCP check:

| Action | Expected result |
| --- | --- |
| Open the homepage motion task and record acceptance criteria (`Mobile LCP <= 2.5s; disable entrance animations when prefers-reduced-motion is enabled`) | Both criteria stay pinned at the top of the card drawer |
| Select **Continue this task**, review unfinished items and destination, and place the draft in the composer | The draft includes the real-device check; edit and send when ready |
| Finish verification in the session and scan the workspace | The card updates with the new report, source evidence, and remaining checklist items |
| Select **Accept** once every requirement is met and open the project timeline | Human acceptance and timestamp appear in the timeline |

## Capture ideas and turn them into tasks

1. On the full-page or side board, click **Capture idea** (or the lightbulb) or press `I`. Press `Enter` to save and `Shift + Enter` for a new line.
2. Click an idea to edit it, pin it, mark it done, or click `+` to promote it into a task with the original text stored in task notes.
3. If another window modifies the same idea while you edit, review the latest version and choose **Keep my draft** or **Use latest text**, then save explicitly. If the original was deleted elsewhere, you can save your draft as a new idea.
4. Deleting a single idea uses an in-place **Confirm delete / Cancel** step (press `Esc` to cancel; no browser `confirm` popup). When clearing completed ideas, confirm the displayed list count so ideas completed in another window afterward remain intact.

## Scan, organize, and merge tasks

1. **Choose scan scope.** Use **Scan this workspace** from a project overview to scan a single DSH folder, the toolbar button to scan all included workspaces, or **Maintenance & backup → Scan all history** to backfill older sessions.
2. **Review results and retry.** Manual scans report scope, new/updated counts, and failures; select **View details** to inspect affected cards or retry failed sessions individually or in bulk.
3. **Search and bulk actions.** Search matches task IDs, subtask text, linked sessions, and evidence. When matches sit in another time window, click **View past tasks** or **View recent tasks** to switch without losing your query or project scope. In **List**, switch between flat, by-workspace, and by-due-date grouping, and bulk-update up to 200 tasks at a time. The task drawer follows the filtered list in group order. Returning to the list from **Maintenance & backup** restores the grouping and filters such as **Only awaiting review**.
4. **Merge and relate tasks.** Expand **Sessions & task relations** inside task details to search by task ID, title, project, workspace, or session (up to 50 matches per search). Merge preserves notes and earliest due date; undo is available in **Maintenance & backup** if the target card has not changed since merging.
5. **Artifacts.** Filter deliverables by file extension (case-insensitive) or inspect extensionless files in **Artifacts**, keeping links to both the file and source task.

## Manage workspace projects and external local tools

1. Open **Projects** to see DSH working folders, progress, AI/rule analysis coverage, and pending issues. Create custom projects to group tasks across multiple workspaces with notes and due dates.
2. Expand **Available tools** on a project (or choose **Import project from tools**) to connect Codex, OpenCode, or experimental adapters (Claude Code, WorkBuddy, Antigravity) for a folder.
3. Browse recent activity inline, or select **Show all sessions** to search recent or full history by title or ID and restore ignored entries. Select **Create to-do** for a standalone item or **Link to task** (with task search when over 50 eligible cards exist). If the underlying index changes mid-read, select **Retry** to repeat the same query and page.
4. Attach local file records (and optional 1,200-character text excerpts) under linked external sessions, pause any source in source settings, or disconnect it without deleting saved snapshots. See [Local tools and compatibility](LOCAL-TOOLS.md).

## Models and quick chat

- New boards scan with local rules by default. Configure providers and credentials in **DSH Settings → Models**, select a model (or follow the DSH default) in the board toolbar, and enable **AI analysis** in board settings when you want the model to analyze compact session digests.
- Open **Quick chat** from the toolbar, floating board, or task drawer (**Quick chat about this task** attaches the task summary as a removable reference block). Choose **Ask** (multi-turn follow-ups on the same model) or one-shot modes (**Prompt**, **Explain**, **Summarize**, **Polish**, **Translate to Chinese / English**). Replies render Markdown, can be placed in the session composer or saved as a task, and stay strictly in window memory until reload or **New chat**.

## Export, restore points, and recovery

1. Open **Maintenance & backup** and select **Export backup** to save the board as JSON.
2. Pick an exported file (up to 15 MiB) or expand **Local restore points** and click **Preview restore** to compare current vs. incoming task, project, and idea counts.
3. Click **Confirm restore**. If the board changed after previewing, compare the refreshed counts and confirm again. The board always saves a local restore point before replacing data.

## Keyboard shortcuts

| Shortcut | Scope | Action |
| --- | --- | --- |
| `/` | Task views | Focus search. In a narrow pane, this opens **Search & filter**. Press Enter to return to results |
| `N` | Task views / Projects | Create a task / create a project |
| `I` | Full-page / side board | Toggle the idea pad |
| `Esc` | Drawers, modals, idea pad | Close the topmost overlay (safe during IME composition; never rejects an approval) |
| `Alt + ↑` / `Alt + ↓` | Task detail drawer | Move to previous / next task |
| `⌘/Ctrl + Enter` | Continue draft / task forms | Submit form or place handoff draft in session |
| `Enter` / `Shift + Enter` | Idea pad / quick chat input | Save or send / insert newline (IME-safe) |

[Install and update](INSTALL.md) · [Troubleshooting](TROUBLESHOOTING.md) · [Local tools](LOCAL-TOOLS.md) · [Data handling](../SECURITY.md)
