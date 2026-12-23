# Daily workflows

**English** · [简体中文](WORKFLOWS.md)

The [64-second demo](https://topmindspace.github.io/dsh-super-kanban/#demo) runs from the first scan through delivery review.

## Open the board for the first time

The board shows progress when the first scan starts. If automatic scanning is off, choose **Scan recent sessions**. When the scan finishes, you can review the results and organize new tasks. If the scan finds no sessions to turn into tasks, choose **New task** or connect local tools from **Projects**.

If the board fails to load, choose **Retry**. If a scan stops early, retry from its result banner to use the same scan scope.

## Choose a board surface

The board has three surfaces. Only one is shown at a time and you can switch freely:

- **Full-page board** fills the main workspace for cross-project planning, bulk cleanup, and review. Open **Task board** from the left sidebar.
- **Side board** docks beside the active conversation and defaults to the current session's tasks. Click the board icon in the session header.
- **Floating board** floats over the conversation for quick status checks, approvals, and acceptance. Click the persistent floating launcher.

Switch surfaces from **More board actions** in the board toolbar, the small chevron beside the session header board icon, or the floating launcher's context menu. Drag the floating launcher along the edge to reposition it, or hide it from its context menu and re-enable it from **Board settings → Display & launcher**.

## Follow parallel sessions and in-board approvals

**Read the session icon.** Hover over the icon by the title to inspect all linked sessions. Pending requests take priority over running sessions. The number counts sessions in the displayed state. A completed turn can still leave work to verify or accept. Session icons never move a task to another column.

- Idle means DSH has confirmed inactivity and there is no turn outcome to display. A recent scan can suggest possible activity when live updates are unavailable.
- Unknown means there is too little evidence to determine the state. The session may still exist. Tasks with no DSH session have no icon.
- Each state has a distinct shape. Reduced motion disables the running animation.

[Six session states in List](screenshots/session-states.png) · [Sidebar list](screenshots/side-list.png) · [Floating board](screenshots/floating-attention.png)

**Review timed approvals.** On DSH 0.3.0-rc.3 and rc.4 the Reject button can show a countdown for computer use. Moving the pointer inside an approval card, focusing it or paging to a request asks DSH to cancel that request’s automatic rejection. Once confirmed, the countdown disappears across windows and stays off after you close the dialog. You still need to allow or deny access. Other unattended requests keep counting down. Open the original session for first-use notices and ordinary questions.

[Before review, Reject shows the time left](screenshots/approval-timer.png) · [After review, both decisions are still available](screenshots/approval-held.png)

1. Watch the whole workload in the full-page board, or keep the side board open alongside your active session.
2. Open **Needs attention**, or act directly from the top live approval banner, a task card's **Approve** button, the task drawer, or the floating launcher strip. Tool approvals show the tool name, justification, working directory, and full command (with copy and retry) before you select **Allow once** or **Reject**. Plan reviews let you expand the full Markdown plan before selecting **Approve plan**. Approving or rejecting applies only to that session; a similar request in another session stays pending. Click **Open session** for the full context.
3. Expand the floating board to review four fixed groups (**Awaiting acceptance**, **Needs attention**, **Running**, and **Recent**) with an inline search filter.
4. When a turn ends, its card pins above the floating launcher. Click the card to jump back to that conversation, or click the green check on hover to mark that turn as reviewed without changing the task's overall acceptance state.
5. Use **Add to-do** at the bottom of the floating board to create a quick standalone task in the active session's workspace.

On a multi-column board, click the plus button in a column header, enter a title, and press Enter. You can immediately type the next title. Choose **Full form** to add a goal, acceptance criteria, or a due date. The form opens with your title filled in. Reaching either end of a column with the keyboard moves focus to the remaining paging button. If the new-task form has unsaved edits, closing it lets you keep editing or discard the draft. If current filters hide the new card, open it directly without clearing those filters. If the connection drops before creation is confirmed, retry the same draft. If the task was already saved, this returns the existing card rather than creating a duplicate.

## Hide tasks by tag

1. When creating a task, converting an idea or editing a card, enter one tag per line. You can enter up to four tags of up to 12 characters each. The form removes duplicates. The board protects manually entered tags during reassessment and when you merge another card into this one.
2. Open **Filter tasks**. Under **Hide tasks with any of these tags**, choose tags such as “On hold” and “Long term”. A single match hides the card. Project summaries, schedules and due reminders follow this filter. The task keeps its status, due date and acceptance history.
3. Choose **Show hidden only** to check hidden tasks within your current project, date range and search. Choose **Back to visible tasks** or reload to return. To restore one tag, remove it in the filter panel. To restore all of them, remove the **Hidden** filter above the board.

The full board and side pane remember separate settings. The floating board follows the full board. It still shows approvals and questions while muting ordinary updates and turn results for hidden tasks. A temporary look at hidden tasks leaves these reminders muted.

## Correct an assessment

- **Previous subtasks** preserves the earlier checkboxes. A new request needs its own evidence before the board can show progress. A checklist you explicitly import into a manual card can still track that card.
- Select **Lock status** next to the current status to keep it during scans and manual reassessments. Changing the status or moving a card to a different column locks it automatically. Progress has a separate control in **Field protection**.
- Use **Restore automatic status** on automatically tracked tasks. For a manually created task with a linked session, use **Unlock for reassessment** and reassess when ready. Unlocking leaves the card in place and makes no model call.
- Checked items remain visible when validation is outstanding. Continue the task to gather missing results, or accept it after reviewing the evidence yourself. A locked Done task retains its checklist until you deliberately change it. Importing outstanding items reopens the task.
- An explicit discussion without a requested output does not advance an existing card. A requested report or assessment can be work in its own right. If a conversation is misclassified, create a task and link the session.

## From deliverables to human acceptance

1. Open a task awaiting acceptance and review its acceptance criteria, subtasks, and main deliverable. **View deliverable** opens the file in its source session; **Open source** jumps back to the conversation.
2. Once acceptance criteria and subtasks are satisfied, select **Accept**. The board records when you accepted it and locks the status. Moving a card to Done yourself does not accept it; **Accept** remains available. Changing acceptance criteria requires a new review without erasing the prior acceptance history. The task editor pauses editing while a save is in flight. If the save fails, your draft stays in place. Completing or reopening an imported subtask preserves your choice on later reads; untouched subtasks still follow the source. A complete replacement checklist from that session removes retired, untouched entries so they no longer block acceptance. Manual entries and your checkbox choices remain. Explicitly importing unfinished subtasks reopens an accepted task without erasing its acceptance history. Scans leave archived verdicts unchanged. Restore the task before reanalyzing it or making a checklist change that would reopen it. A response to an earlier entry does not clear the next subtask you have typed.
3. If more work or verification is needed, select **Continue this task** (or **Draft verification**). Review the draft and expand **Purpose and destination** to change its purpose or target. The options open by default when a destination still needs to be selected. The draft carries acceptance criteria, key facts, unfinished subtasks, and deliverables. The board verifies the destination again when the composer is ready. If the card was archived, the session was unlinked, or the workspace is no longer available, it keeps your draft instead of placing it in another conversation.
4. Use **Polish with AI** to preview a refined draft. If you discard the draft and close the dialog, the host cancels any polish still in progress so scanning can resume. Keep the original or apply the polished version (with one-click undo). Use **Restore template** to regenerate for the current selection. Review the draft and choose **Place in session** or **Start new session**, then confirm and send from the composer. If the composer already holds text or no workspace is available, use **Copy draft**. Archiving or removing the source task in another window does not discard your current draft. You can still copy it, but cannot use it to link a session while the source is unavailable.

### Example: delivering a homepage motion update

In the demo project **Aurora**, the homepage motion task has 5/8 subtasks done and still needs a real-device LCP check:

| Action | Expected result |
| --- | --- |
| Open the homepage motion task and record acceptance criteria (`Mobile LCP <= 2.5s; disable entrance animations when prefers-reduced-motion is enabled`) | Both criteria stay pinned at the top of the card drawer |
| Select **Continue this task**, review unfinished items and destination, and place the draft in the composer | The draft includes the real-device check; edit and send when ready |
| Finish verification in the session and scan the workspace | The card updates with the new report, source evidence, and remaining checklist items |
| Select **Accept** once every requirement is met and open the project timeline | Human acceptance and timestamp appear in the timeline |

## Archive tasks and linked sessions

- **Archive both.** Open the task menu and choose **Archive task and primary session…**. Review both items before confirming. The session must have ended and have no other linked tasks. If it starts running or its links change after the card is saved, the card stays archived and the dialog reports what happened. See [Issue #26](https://github.com/topmindspace/dsh-super-kanban/issues/26).
- **Manage a card on its own.** The regular archive, restore, and bulk actions affect cards only. Use **Include archived** in Filters to find archived cards. From an archived card, you can also review its primary session archive separately in the **Session** section.
- **Reopen a conversation.** Choose **Restore and open DSH session** from the task menu or details, then confirm the session. If it was restored but failed to open, choose **Retry opening only**. To bring the card back to the board too, choose **Restore task** separately.

## Capture ideas and turn them into tasks

1. On the full-page or side board, click **Capture idea** (or the lightbulb) or press `I`. Press `Enter` to save and `Shift + Enter` for a new line.
2. Click an idea to edit it, pin it, mark it done, or click `+` to promote it into a task with the original text stored in task notes. If another window changes the source text during promotion, review the new version before creating the task; manually entered fields stay intact. If the idea was removed or completed, you can copy the draft without creating a duplicate.
3. If another window modifies the same idea while you edit, review the latest version and choose **Keep my draft** or **Use latest text**, then save explicitly. If the original was deleted elsewhere, you can save your draft as a new idea. Pressing `Esc`, cancelling the edit, or closing the pad with unsaved changes lets you keep editing or discard the draft.
4. Deleting a single idea uses an in-place **Confirm delete / Cancel** step (press `Esc` to cancel; no browser `confirm` popup). If another window changes the idea, review the new version and confirm again. When clearing completed ideas, confirm the displayed list count so ideas completed in another window afterward remain intact.

When creating a task in the session sidebar, the form shows the conversation in which you started the draft. Switching conversations won’t change its source. Uncheck the session to create a standalone card without re-entering your draft.

## Scan, organize, and merge tasks

Select the overdue or due-today count in the main board header to group open tasks by due date. The board keeps your project, query and date range. The shortcut selects **Overdue and due today only**. Move an overdue task to today or tomorrow directly from its row. A task moved to tomorrow leaves the filtered list. Clear the checkbox or choose **Show full schedule** in the empty list to see upcoming and undated tasks. Completed and archived cards are excluded. On smaller screens, open **List** and choose **By due date**.

[Full schedule](screenshots/project-schedule.png) · [Date shortcuts in a narrow window](screenshots/schedule-narrow.png)

DSH forks contribute their own work. Rewinds retain history, and subagent activity supports the parent session. For paused or blocked goals, open the source from the card to continue. Check the deliverable if the model hit its output limit or a turn lacks a normal finish.

1. **Choose scan scope.** Use **Scan this workspace** from a project overview to scan a single DSH folder, the toolbar button to scan all included workspaces, or **Maintenance & backup → Scan all history** to backfill older sessions. If the board cannot verify the required workspace ownership, it stops the affected scan without asking the model. Retry when the DSH workspace list is available. A refused scoped retry keeps its original details and does not widen the scope. DSH sessions you ignore or suppress by deleting an automatic card stay excluded as the list grows. Search or page through ignored native DSH sessions in Maintenance, and restore individual entries without affecting the others.
2. **Review results and retry.** Manual scans report scope, new/updated counts, and failures; select **View details** to inspect affected cards or retry failed sessions individually or in bulk. A session still in scope remains listed until it can be read, even when an incremental scan does not reopen the unchanged log. Local rules do not use an earlier turn's completed checklist or waiting-for-user state as current progress after a new user message has arrived. In Maintenance, the expanded recent scan history refreshes when a new scan finishes. When a background scan changes tasks, select **Auto-updated** under the board title to see what changed. If a connected tool is locked, fails, or is busy, the scan is marked partially complete. Review the affected tools and rescan the same scope; successful updates are kept.
3. **Search and bulk actions.** Search matches task IDs, subtask text, linked sessions, and evidence. When matches sit in another time window, click **View past tasks** or **View recent tasks** to switch without losing your query or project scope. In **List**, switch between flat, by-workspace, and by-due-date grouping, and bulk-update up to 200 tasks at a time. List, Schedule, Hierarchy, and Attention show up to 50 tasks per page. Unlinked sessions in Attention have their own pager. Selection persists across pages. Tasks excluded by a changed filter are deselected and do not rejoin the batch when you clear the filter. The task drawer follows the filtered list in group order; from Timeline, it follows the order in which tasks appear in the displayed events. Returning to the list from **Maintenance & backup** restores the grouping and filters such as **Only awaiting review**. If only archived tasks match, the empty view lets you show them without clearing the search or switching projects. Restore an archived task before moving it to another status. Bulk actions use the revisions you selected. If another window changes one of them, none are updated; review the refreshed selection before trying again. Bulk delete still requires its own confirmation. If another window changes a card while you drag it, dropping it leaves the newer state intact. Review the updated card before dragging again.
4. **Merge and relate tasks.** Expand **Sessions & task relations** inside task details to search by task ID, title, project, workspace, or session (up to 50 matches per search). Merge preserves notes and earliest due date. If either card changes before confirmation, review the latest versions before proceeding. Undo is available in **Maintenance & backup** if the target card has not changed since merging.
5. **Artifacts.** Filter deliverables by file extension (case-insensitive) or inspect extensionless files in **Artifacts**, keeping links to both the file and source task. The view shows up to 50 artifacts per page and keeps the full match count.

## Manage workspace projects and external local tools

1. Open **Projects** to see DSH working folders, progress, AI/rule analysis coverage, and pending issues. Create custom projects to group tasks across multiple workspaces with notes and due dates. When several folders have tools to connect, choose the folder on the project card first. If a new project’s save response is interrupted, review or retry that same request rather than creating it again. When closing a new or edited project with unsaved changes, choose whether to keep editing or discard them.
2. Expand **Available tools** on a project (or choose **Import project from tools**) to connect Codex, OpenCode, or experimental adapters (Claude Code, WorkBuddy, Antigravity) for a folder. Changing the tools does not replace a destination you chose. If changing the folder makes that destination unavailable, choose a new one before continuing.
3. Browse recent activity inline, or select **Show all sessions** to search recent or full history by title or ID and restore ignored entries. Select **Create to-do** for a standalone item or **Link to task** (with task search when over 50 eligible cards exist). If the underlying index changes mid-read, select **Retry** to repeat the same query and page.
4. Open **Board settings → External tool connections** or the project’s local-tool entry to manage the same saved connections. Updating already-linked sessions and automatically turning new sessions into to-dos are separate options. Auto-creation is off by default; turn it on once per tool, folder and destination. A new connection does not inherit it. A new card is a to-do, not an analysis or acceptance result. The verified local indexes supply a title and activity, not the task body or progress. Cards created manually from a tool retain that origin and appear under manual creation. Open the card to add what needs doing or attach a file you already have.
5. Attach local file records (and optional 1,200-character text excerpts) under linked external sessions, pause any source in source settings, or review and confirm a disconnect. Disconnecting clears the connection’s ignored-session list without deleting linked tasks or saved snapshots; pause it if you only want to hide it temporarily. See [Local tools and compatibility](LOCAL-TOOLS.md).

## Models and quick chat

- Check the recipient in task details before reassessing, or below the draft before polishing. If another window has changed the model and the displayed choice is stale, the board stops before sending. Your draft and quota are preserved. Review the updated model before retrying.
- New boards scan with local rules by default. Daily AI quota is charged on the local date the request starts, not when its response arrives. Configure providers and credentials in **DSH Settings → Models**, select a model (or follow the DSH default) under **More board actions → Select model**, and enable **AI analysis** in board settings when you want the model to analyze compact session digests. An untouched model picker follows changes from other windows; if you have edited the selection, review the conflict before applying it. If you leave board settings for Maintenance with unsaved changes, choose whether to save them, discard them, or stay in settings.
- **What updates automatically?** When automatic scanning is on, a completed DSH turn or the periodic scan can update the board. The model participates only when AI analysis is enabled and both the selected model and budget are available. Otherwise the board uses local rules. While DSH confirms an active turn is still open, background scans use rules first and wait for the turn to finish before calling the model. Re-analyzing one card reads its primary DSH session without rescanning the whole project. For cards split from the same session, verdicts must match their cards before writeback; response order does not decide the destination. An ambiguous match leaves the cards intact; retry it from that scan's details. Background scans do not keep spending budget on the same input and model. A compact retry after a truncated reply does not erase fields it omitted.
- **What stays yours?** Acceptance, session merges, and permissions require your confirmation. The board can organize work and estimate progress; Done does not by itself mean you accepted it. Manually protected fields keep their current values. In task details, review the protected fields and choose which ones may update automatically again. Removing protection does not run an analysis.
- **Where to look?** Use task details for creation, recent analysis, evidence, and acceptance. Use recent scan history in Maintenance & backup to see how each scan started, what ran, and what changed, was deferred, or failed. Older entries with no recorded trigger are not classified. History retains the latest 20 events per card and the 10 most recent board scans. The current acceptance date survives when older events leave this list. It is not an archive of raw prompts or full conversations.
- Open **Quick chat** from the toolbar, floating board, or task drawer (**Quick chat about this task** attaches the task summary as a removable reference block). Choose **Ask** (multi-turn follow-ups on the same model) or one-shot modes (**Prompt**, **Explain**, **Summarize**, **Polish**, **Translate to Chinese / English**). Replies render Markdown and stay in window memory until reload or **New chat**. Closing a streaming reply stops the request and keeps text already shown. Reopen chat to see it marked **Stopped**. Incomplete replies are not sent as follow-up context. You can place a reply in the session composer or save it as a task. Long replies show the exact excerpt that will fit in task notes; you can copy the full reply, cancel, or explicitly save the excerpt. Retry and Regenerate do not send the question if its original attachment or model no longer matches. Restore those settings or send a new question.

Single-card deletion confirms the revision you reviewed. If another window updates the card, review it again before confirming.

Resetting automatic tasks also keeps cards with an unread turn, even when you have never edited them. After you mark the turn as reviewed, its card may be eligible for reset. Preview the reset to see which cards would be rebuilt.

For a single deleted card, use **Restore** in the recovery list under **Maintenance & backup**. There is no need to replace the whole board. A child moved to a different parent keeps that choice, and a dependency that no longer exists is not reattached. If both cards came from the same deletion batch, restore them in either order; the board checks and reconnects any still-valid relationship when the second card returns. Cards split by AI can be restored when the recovery record confirms they already shared the same source. A later claim by a different task still raises a conflict. Bulk deletion accepts up to 200 tasks and places the entire batch in recovery. Recovery keeps up to 250 items; the oldest records are dropped in whole batches when space runs out.

Merges prioritize manual issues and stop without changes if the distinct manual issues exceed the limit. In task details, Escape leaves an edited draft intact. If another window removes the original task, you can copy the preserved draft or explicitly discard it.

## Export, restore points, and recovery

1. Open **Maintenance & backup** and select **Export backup** to save the board as JSON. Keep the file private: it can include notes, project paths and source information.
2. Pick an exported JSON file (including older exports, up to 64 MiB) or expand **Local restore points** and click **Preview restore** to compare current vs. incoming task, project, and idea counts.
3. Click **Confirm restore**. If the board changed after previewing, compare the refreshed counts and confirm again. The board always saves a local restore point before replacing data. On the same machine, restoring the same source card does not surface a previously acknowledged, unchanged turn again; a turn explicitly pending in the backup is retained.

For a board above the web limit, fully quit DSH and copy the entire `$DSH_HOME/storages/super-kanban/` directory to private storage. The default home is `~/.dsh/`. To restore that directory, quit DSH again, keep a copy of the current directory, replace it with the complete saved copy, then restart DSH. Do not replace individual files while DSH is running.

## Keyboard shortcuts

| Shortcut | Scope | Action |
| --- | --- | --- |
| `/` | Task views | Focus search. In a narrow pane, this opens **Search & filter**. Press Enter to return to results |
| `N` | Task views / Projects | Create a task / create a project |
| `I` | Full-page / side board | Open the idea pad |
| `Esc` | Drawers, modals, idea pad | Close the topmost overlay without discarding an edited task draft (safe during IME composition; never rejects an approval) |
| `Alt + ↑` / `Alt + ↓` | Task detail drawer | Move to the previous or next task while browsing; inputs, dropdowns, and menus keep their own keys |
| `⌘/Ctrl + Enter` | Continue draft / task forms | Submit form or place handoff draft in session |
| `Enter` / `Shift + Enter` | Idea pad / quick chat input | Save or send / insert newline (IME-safe) |

[Install and update](INSTALL.md) · [Troubleshooting](TROUBLESHOOTING.md) · [Local tools](LOCAL-TOOLS.md) · [Data handling](../SECURITY.md)

### DSH scheduled tasks (read-only)

In **List → By due date**, expand **DSH scheduled tasks** for the host-wide schedule list, separate from card due dates and project filters. Data is read on expansion or refresh. One host schedule ID is one row, even if two titles match. Both one-off and recurring schedules are listed.

Only active entries show the host's next scheduled delivery, including its admission floor, in the device's time zone. Open a row for up to ten retained delivery receipts and follow a session to check its outcome. A reused delivery session shows **Delivery session is still busy** only if the host confirms it. Neither the absence of this indicator nor an inbox receipt **proves success or acceptance**. We don't recreate missing history. DSH still owns editing, pausing and dispatch.

No new board column, implicit completion reset, inference by title, or automatic merge of historical cards. A session may receive several deliveries or a batch for multiple schedules; neither a session ID nor its title uniquely identifies a run. Schedule-only sessions do not automatically create cards, even on a rerun. A genuine task request later in the session remains eligible under the normal scan rules.
