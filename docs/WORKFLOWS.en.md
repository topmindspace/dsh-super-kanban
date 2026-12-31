# Daily workflows

**English** · [简体中文](WORKFLOWS.md)

[Your personal AI project board · 50-second demo](media/super-kanban-dual.mp4)

**Riverside Night Market is a fictional demo project.** A fresh install does not contain it. To follow along, create it in **Projects**, choose **Plan tasks**, paste the [three sample tasks](https://topmindspace.github.io/dsh-super-kanban/#examples) and choose **One task per line**. Confirming saves them to your board. You can also just watch.

In the video, DSH on the left updates the article card during a scan. MiniMax Code on the right extracts feedback on a video edit. Both interfaces are real. The chats, AI replies and day change are simulated.

[Install or upgrade DSH](../README.en.md#install-and-upgrade) · [Upgrade the Mini App](../platform/minimax/README.md#upgrade-or-remove) · [Find across tools](#create-tasks-across-tools) · [Follow conversations](#let-the-board-follow-conversations) · [Transfer work](#continue-in-another-app) · [DSH features](#dsh-sessions-and-workspaces) · [Back up and restore](#export-restore-points-and-recovery)

## Open the board for the first time

**Want to explore without saving?** On an empty board, **Projects → Try a sample project review** uses three fictional tasks. It leaves no projects or tasks behind. Confirming an AI review sends a real request and may use credits. The reading club below is a separate exercise. Saving it creates a task.

Type a task in **Today** and press Enter. Use the check mark to complete a simple personal task, and **Undo** in the notice to reopen it. Manual completion does not record an acceptance.

**Try a reading club.** Type “Organize a reading club for 20 people”, then choose **Plan steps**. Enter up to five lines of 60 characters each. You can paste a title and a checklist together. To ask for suggestions, inspect the goal, instructions and destination, then select **Send once**. Review the draft before saving. The result is one task with ordered subtasks. A model is optional.

**When the venue changes**, open the original task and choose **Add update**. If the original note says “North Hall”, paste “From North Hall to South Hall. Next step: notify readers.” Up to three unfinished tasks in the same project and current list that still mention North Hall in their title, goal or notes will appear for review. No files are read. Preview the destination, note and any suggested follow-up. **Add to notes** appends the update without changing dates, sending a message or accepting work. Select **Undo this update** in the result dialog to reverse it. If someone edited the task meanwhile, check the latest version first.

For the full form, choose **Add your first task** on the empty board or press N. Type a title and press Enter. The project picker appears when a project is available. Choose **Today** or **Tomorrow** to add an optional due date. Adding from a column keeps that status. Normal is the default priority. Use **Open task** after saving. If filters hide the new card, a notice stays on the page. Choose **Open task** there to view it without clearing the filters.

Today, Tasks and Projects remain available at every width. The selector beside Tasks opens the list, timeline or deliverables. When decisions are pending, choose the numbered **Needs attention** shortcut.

## Create tasks across tools

Batch creation and host chat controls are available from DSH plugin `0.13.3` and MiniMax Mini App `0.2.4`.

1. In **Today** or **Projects**, choose **Find recent tasks**. The board suggests tasks locally from seven days of chat titles across tools. It uses no model and starts with nothing selected. For missing sources, expand **Local tools**, adjust the list and choose **Find selected tools**. You can also **Browse by folder**.
2. Choose **Select suggestions**, check each title and project, or use **Assign selected to…**. Review possible duplicates yourself. Filters limit the batch to visible selections.
3. Check the count and confirm. The board skips previously imported chats and identical titles in the same project, including matches in the trash. It never merges tasks automatically.
4. Choose **Undo batch** if needed. You can reopen the picker on the same page for five minutes to undo the latest batch. Do this before reloading. Only untouched new cards without references move to the trash.

From **DSH plugin `0.14.2` and Mini App `0.3.2`**, select **Find across tools** in Tasks or the session inbox. Search by title, tool, project or folder and expand the range to 30 days. Loading more preserves edits and selections. Each search covers up to 8 pages and 200 candidates from accessible local indexes. Create up to 50 tasks per batch. Use the host shortcut above the list for the host’s own chats.

- To check progress, choose **Extract from conversation** on a result. Review a reply to create or update a task without connecting a folder or enabling tracking. Paste the reply for title-only sources. Selections expire five minutes after discovery, even when you load more pages.

**For a one-time review**, select 1–12 visible chats and choose **AI analysis → Read conversations and match tasks**. The board checks the history available from each tool, combines repeated content and selects exchanges relevant to the current goal. How many fit depends on their length. For “continue”, it looks back at the original request, corrections and recent progress. With incomplete history, a one-time review can use the latest exchange only if it makes sense on its own. Chats with too little context stay local for review.

Review the preview before choosing **Send once**. MiniMax Code selects the model at send time and may use a third-party provider. In DSH, check the provider and model. The request can include the title, filtered exchanges, a link flag and up to two matching open tasks in the same project with titles, goal excerpts, statuses, progress and a flag for a matching summary. Notes are compared locally. Choose **Review changes** to check proposed updates separately from batch creation. A one-time review does not enable automation.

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
- **DSH.** Enable **Use AI to analyze chats** in Settings. Automatic analysis shares the daily AI budget. Existing grants still allow up to four exchanges. To let the board select exchanges based on the conversation, authorize **Key exchanges and matching tasks**.
- **Review or stop.** The badge counts unseen chats. Open **Recent automatic changes** to visit cards from the last 12 automatic changes. **Mark as seen** clears only the current activity. The grant covers the selected tools, provider and model. Authorize a different recipient before switching. Check permissions and budget if analysis pauses. Select **Track only** and choose **Turn off AI and keep tracking** to stop automatic analysis. **Turn off and clear tracking** also removes the local tracking records. Saved tasks and notes remain. Grants are excluded from backups and sync.

**Can you see a title but no reply?** Check read access, the chat format and whether the exchange is complete. For a simple reminder, choose **Create from title and link** for a connected DSH source or **Use title only** to review a MiniMax draft. The board never infers progress from a title. To record progress, paste a reply and check the details before saving.

## Search and create tasks in chat

1. Open **More board actions → AI chat controls**. Choose **Search tasks** or **Search and create tasks**, pick one project or **Unassigned**, then **Save**.
2. In DSH or MiniMax Code, ask “What’s still open in Super Kanban?” Search covers unarchived cards in the selected scope. To add a task, ask “Create a Super Kanban task called Review trial feedback.” A matching title reuses the existing card. Check the board if a match is archived or in the trash.
3. Revoke access in the board header when done. Access starts off and expires when the service restarts. **All host chats with these tools** can receive task IDs, titles and statuses in scope. Creation access adds tasks without another prompt on the board. The tools cannot read notes, edit or delete existing tasks.

MiniMax pauses both tools across chats during in-app AI analysis. If they remain paused after analysis ends, restart the Mini App and enable access again. DSH automatic scans skip turns that only use the board tools.

## Let the board follow conversations

Choose a finished conversation in **Today → Session inbox** and select **Review source excerpt**. Decide whether to create a card or update one. Inbox suggestions require confirmation. A DSH workspace scan can write tasks directly.

A DSH conversation can appear on several cards. The inbox checks each open card’s review time and counts the chat once. If several cards are open, choose one by project and goal. Saving leaves the others unchanged. On either host, a conflicting goal rules out a shortcut to a same-title card. You can still choose the destination yourself.

| Goal | DSH | MiniMax Code |
| --- | --- | --- |
| Inspect a reply | Choose **Find recent chats** to compare the last two turns when identifiable within the latest 180 events | Select **Extract current chat** for a connected local chat or choose among up to 50 entries in **Find recent chats** to extract the latest final reply |
| Follow new activity | Automatic scans start enabled on new boards. Turn completion and scheduled scans can create or update cards. Adjust scope under **Board settings** | Off by default. Choose **Track this chat** or **Start auto-discovery**. While the Mini App runs, it prepares local suggestions for you to review and save |
| Ask AI | Check the recipient and enable **Use AI to analyze chats** for scans and manual reassessment | **Refine with AI** previews the title and latest reply excerpt. **Confirm refinement** sends one request. Tracking alone never calls AI |
| Catch up after a break | Review recent scans in Maintenance. Retry a stopped scan from its result banner to keep the same scope | **Check linked chats for updates** compares timestamps in the latest 50 entries. Missing chats and unknown dates appear separately. [Check this chat automatically after saving](../platform/minimax/README.md#tracking-and-ai-permissions) can retrieve the latest reply by ID even outside that list. Intermediate offline turns cannot be replayed |
| Stop following | Disable **Automatic scans**. Turn off any separate external-tool updates under each connection | Choose **Pause tracking**. Closing the inbox leaves tracking active until the page unloads. Unlinking a card leaves separate tracking in place |

**Want a reminder with the board closed?** The Mini App includes an optional extension. In a local chat, use `/kanban-remind en` for English reminders or `/kanban-remind off` to disable them. A reminder can appear after a successful turn. It does not call a model, forward chat content or enable automatic checks.

**MiniMax Code example.** From an existing local chat’s right panel, choose **Add tab → Mini Apps**. If the latest reply just says “South Hall confirmed” and your new card lacks acceptance criteria, open **Fill gaps from earlier replies** and paste this line from an earlier reply.

```text
Acceptance criteria: Seating for 20, up to CNY 500.
```

Keep the “Acceptance criteria” label so local rules can identify the field. Review and choose **Use these fields**, then save. When a new reply arrives, compare the proposed update with your notes. A completed or archived card opens a summary. Choose **Open task** to see the original.

**Permissions and cost.** MiniMax chat access covers all user conversations. Auto-discovery can receive events that include replies but only uses metadata for unrelated chats. Refinement sends the extracted title and up to 4,000 characters of the latest final reply, excluding your edits and pasted earlier context. The agent may have tool permissions and use credits. See [Mini App access and cancellation](../platform/minimax/README.md#tracking-and-ai-permissions). On both boards, AI ranking, project planning and reviews each require separate confirmation. Read the preview before sending.

## From goal to handoff

On an empty **Today** page, try **Plan a Sunday book club**. The example stays in the draft until saved. Pick **Today** or **Tomorrow** to set the due date and select it again to clear. The full form inherits the title, steps and date. Closing it leaves the original draft intact.

**One task or a whole project?** Booking a hotel needs one card. For a reading club, create a project and choose **Plan tasks**. Enter one task per line, or describe your goal. By default only the goal is included. Use **Add project context** to select a saved constraint or an open task. Choose **Preview AI request** and check what will be sent. Edit the suggestions and dates, then save only the tasks you checked. Find them together in **Tasks → List → By project**.

For example, select a saved budget and an open venue booking. The preview adds the memory category and text, plus the task title and status. Notes and chat transcripts stay local. Duplicate titles are checked locally. Review changed context again before saving. You can edit any retained draft by hand. Save 1–5 tasks with up to five steps each. Without a model, choose **One task per line**.

Expand **Goal and acceptance criteria** on a proposed card. For a venue booking, set the goal to “Book a room for Sunday” and require written confirmation, seating for 20 and a price under CNY 500. These optional fields stay out of the planning request. Shorten goals over 280 characters or criteria over 600 before saving the batch.

**Where did my task go?** In task details, choose **Today** or **Tomorrow** to reschedule immediately. For another date, open the calendar and save a date or choose **Clear due date**. On **Today**, expand **Next due** to find the next three deferred tasks. Priority work and requests for your attention can still appear in their own groups.

**Forgot which tool you used?** In a DSH project with at least two active connections, open **View local sessions → New across tools**. This shows up to six recent conversations from the past seven days that you can add. Pick a title to check it against the source list before creating or linking a task or extracting progress. Switch back to **Recent sessions** to search a specific tool.

**Switch tools mid-task.** Open a task, choose **Continue this task → Continue in another tool**, edit the handoff and remove private details before copying it to the other tool. When you get a reply, return to the open task and choose **Add update → Paste AI reply → Extract locally**. Both apps process the paste locally without reading or linking a chat or calling a model.

**Several chats about one task?** In the session inbox, choose **Check linked chats for updates**. When multiple chats need checking on the same task, verify the task, chat titles and times. Choose **Extract and compare these 2 chats** to read only the listed chats. Review ambiguous links individually. You can also extract replies one at a time and choose **Compare chat updates**.

If the printer and designer both checked poster dimensions, select that result once. Nothing is selected by default. Select or deselect multiple new updates together. Earlier replies, next steps, files, percentages and conflicting claims stay out of that selection. Check the preview and choose **Append selected updates** for up to 10 chats per save. Original notes and read times stay intact. **Compare progress** also works when updating a task from an external transcript or a pasted conversation. Comparing never reads new chats automatically, calls a model, links a chat or accepts work.

**What did the reply cover?** Expand **Check each item** to compare the last reply with the original goal, criteria and open steps. A marked lift, an unmeasured ramp and an unmentioned exit sign get separate entries. Matches depend on wording. Verify quoted claims yourself and check any change in scope before appending. **Return to the card to fill gaps** takes you back to your handwritten update.

Expand **Draft a follow-up on gaps**, edit the question and check for private details before copying it. In DSH, open the board in the target session’s right sidebar, choose that linked session and select **Place in session**. Existing input stays intact. From the main board or a different session, copy the draft before switching. The board stays open so you can keep editing your update and question. In MiniMax, use **Add to chat** when available and check the target in the host confirmation. Use copy when there is no target. Neither app sends the question. The update does not store it, and later edits stay in the preview.

**Which task comes first?** Open the suggestion on a project card, in the overview or in a review to jump to the relevant part of the task. Return to the same view. Suggestions weigh requests for your input, deadlines, priority and Today focus. Only visible direct dependencies count. If printing needs layout and layout needs final copy, start with the copy. Only layout directly benefits. Future check-ins can wait unless something urgent changes.

**Will a follow-up be in time?** Filter projects by **At risk**. If the project is due tomorrow and the printer check-in is two days away, open that check-in directly. The earlier task or project deadline applies. A check-in on or before it prevents a duplicate reminder. Within seven days of delivery, watch for blockers, inactivity and unscheduled prerequisites. The list updates as you make changes and never reschedules anything for you.

**Keep a useful check.** In a custom project, choose **Draft a lesson from acceptance** on a task or in a review. Check the source and acceptance time, edit the suggested check and confirm before saving it to project memory. This requires a current human acceptance of the whole task and usable criteria or checked manual steps. Moving to Done or approving one file version alone does not qualify. Review the source again if it changes.

Next time you switch tools in this project, look for one relevant lesson with its matching terms and accepted source task. Select **Include this lesson in this handoff** to preview it. It counts toward the limit of three project memories. Leave it unchecked to keep it out of the handoff.

**Which decisions should travel with this draft?** When your custom project has eligible entries, expand **Include project memories**. Nothing is selected by default. Choose up to three entries in the order you want them, then **Preview handoff → Copy handoff**. The host draft and your hand edits stay separate. If the task, project or source changes, a memory expires or is disabled, or a check fails, choose **Remove references** to keep editing or copy your own text. The selection applies only to this handoff and never goes to AI automatically.

**Waiting for a reply?** Copying sends nothing and sets no reminder. Choose **Track a handoff** in the handoff or the card’s reminder menu. Fill in a recipient, what you need, or a follow-up date, then choose **Save handoff**. Set a date to find the card in **Today** when it’s time to **Review reply**. Saving progress keeps the wait open. Choose **Edit or reschedule** to move the date or **Stop waiting**. Regular reminders stay separate. These private details stay on this device, outside copied drafts, model requests, backups and sync.

**What can move ahead?** Open the task that needs to wait. Under **Session and task relations** (**Task relationships** in MiniMax), choose **Dependency**, select the prerequisite and choose **Add relation**. Enable cross-project search if needed. Expand **Prerequisite impact** in **Today**, or review affected tasks in Projects and task details. Approving an exhibit route might clear the way for printing and signage while the audio tour still needs a narrator. Open a card to check and close it to return. Only visible direct dependencies count. Unverified prerequisites stay flagged. Your priorities and Today focus stay in place.

Check the proposed notes, next steps and file references. Your status and progress stay selected. Choose any new references individually. **Save progress** updates only this task and preserves your unfinished note. If the task or project changes, copy your edits before reviewing the card again. A DSH workspace card without a custom project still supports plain notes.

Pasted replies add reviewed fields only. In DSH, **Link and save progress** also links the selected local conversation. Check the original project, title, time and next steps. A change of status, progress or removal of existing steps requires your input.

**What gets read.** Opt in to pi and Grok Build separately. To discover and refresh pi sessions the app reads bounded sections at the start and end of local logs for folders, titles and times. Only a selected conversation is analyzed for exchanges. Supported formats include pi v3, older Grok Build ACP logs and compatible Antigravity desktop transcripts. For Grok Build 2.x, discovery covers metadata only. Paste the reply to review progress. You can also pick a compatible legacy Cursor log manually.

**Waiting on a promise?** If a selected reply says “Ava will send the proof tomorrow”, look for **Possible open commitment** while comparing replies or adding an update to the original task. Choose **Review follow-up**, edit the person, action and day, then save. **Dismiss for now** skips the suggestion. Relative dates need the original message time. Choose the day yourself if the year is missing or the proposed day has passed. Reminders work by day.

The wait stays on the task on this device and appears in **Today** when due. When you select a later reply, compare updates or paste a reply, **Commitment review** compares the words with that wait. For “Ava sent the proof”, verify the person, work and time before confirming **Stop waiting**. Choose **Review new date** to change just the follow-up day, or **Keep waiting** to leave it open.

Partial or conflicting reports leave the wait open. If the message time is unknown, check that the reply is current and pick a day yourself for a relative date. Recheck the task if the wait has changed. The comparison uses only the selected material and preserves other reminders and drafts.

**Before accepting a task**, expand the evidence on the task. Match each requirement to reported results, versions and outstanding issues. A reported pass still needs a human check. Investigate partial passes, conflicting results or outdated evidence. Add a result, register a version or note an issue in place.

For remaining gaps, choose **Draft a verification request**. The draft uses item numbers and recognized platform names by default. To explain “Requirement 3”, expand **Local reference** and choose **Add this requirement** beside “Print the guide”. Only short, complete requirements that pass the privacy checks are eligible. Check the wording and privacy before copying the request. In DSH, you can place it directly in the current linked session from that session’s right sidebar. The main board keeps the editor open so you can copy your draft. In MiniMax, check the task first and confirm before appending to an authorized chat draft. You decide when to send it. If the task or evidence changes, copy your edits and check the task again. Choose **Record a reply on this card** to preview and confirm an update. Acceptance remains a separate decision.

In DSH, choose **Check original** to check file status in an authorized workspace. Opening it is a separate action. A file can exist and still have the wrong content. Both apps can **Verify and view copy** for a saved version. A matching checksum applies only to that copy. Check the source for references, missing files or denied access. **Copy checklist** includes only item numbers and statuses. You still decide whether to accept the task.

## Follow a task across a week

1. **Monday.** Add “Confirm venue” to the reading club project and set Friday as the deadline. Another project can have a task with the same title. Check the project label. Matching project names get numbers for display.
2. **Tuesday.** The venue expects to reply tomorrow. Open the club task and choose **Remind me → Remind tomorrow**. For another date, pick a day and select **Save reminder**. If the venue replies early, open the follow-up date and choose **Clear reminder**.
3. **Wednesday.** Check **Today**. A task that also needs a reply, is blocked or falls due appears once with both signals. Record the update and choose **Followed up**, or pick another day. This leaves the Friday deadline and task status intact.
4. **Thursday.** Copy the handoff to another tool. When bringing its reply back, compare the goal and the existing notes. Pick the card yourself when several could match. Previously saved paragraphs are skipped. Check the warning if a dated reply predates a newer update.
5. **Next Monday.** You can bring the last unfinished picks forward for seven days. Use the daily brief or portfolio review to check activity, approvals and revisions by day. Catch-up reports can only reconstruct activity with retained records.

Reminders appear inside the board and remain visible when you return. They do not send messages or system notifications. Completing or archiving a card pauses reminders. Reopening it restores the saved date. If a task seems missing, check the project, date range and hidden tags.

## From a conversation to a finished task

1. **Choose a project.** Find it in **Projects**, open it and switch to **Today**. For a quick to-do, use **New task** on a custom project card. Your search stays in place. Switching projects updates the suggested workspace and keeps any workspace you chose yourself.
2. **Capture the work.** Choose **Create from chat** on the project board or in a custom project’s menu. Opening the inbox does not extract a new chat. Choose **Find recent chats** and select one, or extract the current chat in MiniMax Code. Check or change the suggested project before saving. To add it to an existing task, select that task first. When more chats need attention, choose **Create and continue**, **Update and continue** or **Link and continue**. Pick the next chat yourself. A single save closes the inbox.
3. **Plan the day.** Select up to three targets in order and check the count on the draft button. Valid picks survive trips to Tasks and Projects. They survive a refresh on the same site and board in this browser. Within seven days, review the project and current status of your last unfinished picks before bringing them forward. Due dates stay the same. **Skip** only removes the picks in the current filter. Clear filters first to bring picks from several projects into today.
4. **Resume work.** Open the task and choose **Continue this task**. Choose **Continue** beside an open checklist item to draft a message with just the task title and that step. The board checks the item again before placement. If another window completed or edited the task, copy the draft and check the task again. In DSH, check **Destination** before choosing **Place in session**. In MiniMax Code, select **Add to chat** and verify the destination in the host confirmation. Copy the draft when no chat is connected. Review the composer and send the message yourself.
5. **Review the work.** Request changes if needed, then record the revised file. **Accept this version → Confirm acceptance** applies only to that file version. Choose **Accept** in task details when the whole task meets its criteria.

## Continue in another app

The apps keep separate boards. Back up both first. Open **More board actions → Maintenance & backup**. To share just one card’s context, choose **Continue in another tool** on the task and copy its draft. Migration and the initial sync cover the **whole board**, including other projects.

**Same-computer sync** is off by default in the Mini App. Under **Keep both apps in sync → Background sync**, turn on **Allow pairing on this computer**. This resumes existing pairings and allows the app to read, write and remove local exchange files. Manual transfers work with the switch off.

| Goal | Sending app | Receiving app |
| --- | --- | --- |
| Copy once | **Copy to another app → Export for another app** | In the same section, **Choose a file to preview**. Confirm to add projects, tasks, memories, notes and linked copies. Matching records are skipped. A conflicting ID stops the whole import |
| Pair under the same computer and OS account | Open **Keep both apps in sync → Background sync**. Confirm the scope, generate a code and copy it | Choose **Enter a pairing code**, paste it within 10 minutes and confirm the scope. Check **Transfer history**, pause or disconnect at any time |
| Stay current across devices | **Keep both apps in sync → Move sync files between devices**. Each export advances the sequence | Select files in order and preview before merging. After a missed file or cancelled download, send a full sync from the source |

Initial sync includes portable records and linked copies. Later syncs send only changes. Existing tasks keep local acceptance and archive decisions. Review conflicts on the receiving side. Deletions, settings, chat links and Trash stay local. To track a chat again, select it on the destination board. Manual packages are unencrypted unless you choose a passphrase. Preview sends the file to the current board service. Only select trusted files. [Transfer scope and limits](WORKSPACE.md)

**Reviewing sync.** After a manual export, check that the file was saved and confirm receipt using the available package number and type. If you missed a file, select a full sync for the next export. You still need to export and send it. For both file imports and paired sync, **Next undecided** focuses a conflict without making a choice. Keep local values for the remaining items and change any choice before confirming. The checklist can recalculate progress, so check the confirmed results for final counts.

**Merges and delivery versions.** Check both tasks and the name of any archived project the retained task would inherit. If more than five suggestions remain after removing duplicates, deselect the ones you can drop. The merge applies to the current board. When the other app receives the same delivery version, it keeps the local owner. Check the items retained in the sync preview. If a new assignment points to an archived local project, choose whether to keep the incoming assignment.

**Duplicate ownership.** Download the affected copies in **Maintenance & backup** and back up both boards. If the tasks belong together, open **Session and task relations** on the task to keep, choose the other task and confirm deduplication. Only identical versions can be combined. Undo cannot restore duplicate ownership. If acceptance decisions differ or you still need both tasks, keep the records and copies while you review the differences. After repair, export a full backup and preview it in the same app.

## Working with a large board

- Projects appear in groups of 12 per page. Search covers all pages, including archived projects. Clear the search to return to the previous page. For duplicate names, search for the displayed label including its number. A project with only older tasks opens in history.
- **At risk** puts the earliest overdue work first, then blockers. **High priority** shows open pinned, P0 or P1 tasks, with items needing attention first. Filter buttons count projects. Cards count tasks. Follow the action to a single task or its matching list.
- Use **Pending review** to find results, scope proposals and delivery versions to check. Under **At risk** or **Pending review**, step through tasks within a project. Open a task and close its details to return to the same filter and position.
- In the DSH inbox, discover recent conversations first. Enter a query and choose **Search local titles, workspaces or IDs** for older sessions. Narrow the query if you reach 50 index results. Select a session to preview recent replies. The Mini App only lists recent conversations.
- Numbers of up to five digits match content, dates and business references. Paste a full generated task or session ID to search by that identifier.
- If a search is empty, follow the prompt to older archives. Include archived tasks and choose **Archived only**. Restored tasks can move to the recent list. Use **Show active matches** to keep your query. **Undo archive** immediately restores just the tasks newly archived in that batch. Review the archive if any of them have changed.
- Search the timeline by text or date. Close task details to return to your results. DSH Quick chat shows the last six turns first. Expand earlier turns as needed.
- In Trash, type the project name and task title separated by spaces. Check the time before restoring. Export a current backup before replacing a whole board. Choose another restore point if verification fails. Older snapshots with no checksum show a warning.

## Find a task after creating it

1. Choose **Open task** in the notice. If you create several cards in succession, this opens the latest one.
2. If the notice is gone, search for the title in **Tasks**. On a small screen, choose **Search and filter tasks** and press Enter after typing. The match count reflects the current results.
3. Choose **Keep search and relax filters** if other criteria hide matches. Choose **View hidden matches** to check tasks with a hidden tag. **Back to visible tasks** keeps your original hidden tags.
4. Check the current project and time range. Switch to **All scopes** to search across projects. If the task was archived, include archived tasks in the filters.

## Choose today’s work from recent chats

1. Save a [reviewed chat](#let-the-board-follow-conversations) to a new or existing card. Clear search in **Today** before picking a focus. When several items qualify, expand **Start here** for up to three suggestions, each with a reason and next action. Open a suggestion to check the task, unfinished steps or a file needing revision.
2. Choose **Revisit tomorrow** on a routine suggestion or **Restore suggestions** to bring it back. This only defers suggestions in this browser for the current board. Tasks stay in the list, dates remain intact and you can still pick a task manually. Suggestions are reassessed on a new day, new activity or a change in priority. Urgent items such as pending replies, overdue work, tasks due today and revision requests cannot be deferred.
3. With a model available and at least two candidates, choose **Prioritize with AI**. Check the recipient and expand **See the full request**. The board sends temporary codes, dates, priorities and status signals for up to 12 candidates. The title key stays local. **Send and prioritize** starts the request and may use credits. If the codes or reasons cannot be verified, the local suggestions remain available.
4. Select **Use as today’s focus** to adopt up to three suggestions. This changes only your focus in the current view. Priorities and pins stay as they were. Drafting a plan or continuing one task is a separate choice.

## Check project progress

Expand **Project brief** in the project overview or review. Start with the recommended task and its reason, then check pending decisions, risks, dependencies and recent progress. If printing depends on a layout due after the print deadline, open the layout task to check its date. Each task in the brief appears once. Numbers distinguish identical titles. Current filters apply. Open a row to check its source.

Recent progress runs from local midnight six days ago through now. It distinguishes accepted work, approved versions, deliveries, resolved issues and completions awaiting acceptance. A previously accepted scope can have a new proposal or a version awaiting revision.

Follow-ups due today or earlier appear even when another task is more urgent. Handoffs and regular reminders share one row per task. Open **Handoff follow-up** to check the wait on the task or **Follow-up** to check a regular reminder. The brief omits the recipient, message and private handoff date.

In the review, choose **Preview and copy progress report**. Check the titles before copying to a report or handoff. The report shows up to 12 tasks and counts any additional ones. It stays local. The default AI outline still uses task numbers. Review again if the date, filters or tasks change.

Open **Project review** on a project board. Check current blockers, overdue work and pending reviews in the selected scope, along with activity and still-valid acceptances from the past seven days. **Preview AI review** shows totals and numbered facts for up to 12 tasks. Selecting project memories includes their text. Check the preview before choosing **Send and review**. You can copy the outline even without a model.

Expand **Review deliveries** to page through every task in scope. Filter for work done without acceptance or versions awaiting review. Open a task to check the evidence, then close its details to continue on the same page. A version approval, an AI verdict or a move to Done does not accept the whole task. Check pending verification on each card. Unresolved issues you recorded remain visible after acceptance. Resolving them preserves the receipt.

For decisions across projects, use **Portfolio review**. The outline covers up to eight projects and 12 actions. Project names and task titles stay in a local key. Choose **Create task** to review the criteria, priority and date before saving an action as a subtask of its source. Acceptance remains a manual decision.

- **Project memory.** Record decisions, constraints and lessons, or select **Find memory candidates** to review evidence from tasks. Confirm each AI refinement, then save the version you choose. Recheck changed sources before keeping or updating a memory. Copy a handoff summary in the order you selected the entries.
- **Daily brief.** In **Today**, look back over seven days with the current filters. Scheduled briefs are off by default. When enabled, they cover the whole board in the service’s local time and keep up to 14 reports. Opt in to task titles and project names separately. Catch-up uses retained records. Briefs never send messages or call a model automatically.
- **Deliverables.** Open **Record version** or a version number. Select and confirm a file to save a copy. Each file can be up to 16 MiB with a 512 MiB total. Compare two versions as text, images or summaries. Copies can remain under **Maintenance & backup** after task deletion. Back up before removing them.

## When something changes

- **Deleted the wrong task?** Choose **Undo** to restore a single card or the entire reviewed batch. If the notice expires or a record has changed, open **Maintenance & backup** and review the remaining records individually. You can also undo a single or bulk archive from its notice.
- **Missing a focus task?** Clear the search. Groups containing selected matches expand. Check the draft count after collapsing a group or changing filters. If all picks were removed, choose new ones or select **Use current list**.
- **Another window edited the task?** Choose **Review changes** and compare each field. For example, choose **Keep my changes** for the title and **Use latest** for notes. Then choose **Save**. To review later, copy the draft or choose **Save as text**. Keep the text file private if the task contains sensitive details.
- **Another window changed the brief schedule?** The latest settings load automatically. Compare the times and the options for task titles and project names. **Use saved settings** discards the draft. To keep your edits, choose **Keep my changes** and then **Save schedule**. If the read fails, **Retry loading** keeps your draft.
- **The original DSH Quick chat project was deleted?** Choose another project or **Unassigned** below the reply before saving it as a task. You can reuse the answer.

## DSH sessions and workspaces

**Scan protections.** If a scan or retry starts with local rules only, enabling AI later cannot send that scan’s chats. Switching models leaves remaining work to local rules. Refresh and check the scope before scanning again if a chat changes workspaces or its source file changes. Scans and individual reassessments also check the working directory in the log. If you exclude a workspace and add it back, start another scan to include its tools. For chats identified only by the log directory, review the scope and run a board-wide scan before filtering by workspace.

**Is the job still running after the chat ended?** If a trusted local tool can write [job receipts](JOB-RECEIPTS.md), enable **Background jobs** in board settings. Open a task linked to a DSH session and select **Copy job link details** in its menu. Give those identifiers only to that tool. Reopen the task after it writes a matching record. A missing receipt for the current run shows as unknown. Even a passed check leaves acceptance to you.

The following sections cover DSH panels, approvals, workspace scans and model settings. MiniMax Code users can refer to the [Mini App guide](../platform/minimax/README.md) or go straight to [backups and recovery](#export-restore-points-and-recovery) for both apps.

### Choose a board surface

The board has three surfaces. Only one is shown at a time and you can switch freely:

- **Full-page board** fills the main workspace for cross-project planning, bulk cleanup, and review. Open **Task board** from the left sidebar.
- **Side board** docks beside the active conversation and defaults to the current session's tasks. Click the board icon in the session header.
- **Floating board** floats over the conversation for quick status checks, approvals, and acceptance. Click the persistent floating launcher.

Switch surfaces from **More board actions** in the board toolbar, the small chevron beside the session header board icon, or the floating launcher's context menu. Drag the floating launcher along the edge to reposition it, or hide it from its context menu and re-enable it from **Board settings → Notifications and appearance**.

### Follow parallel sessions and in-board approvals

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

### Hide tasks by tag

1. When creating a task, converting an idea or editing a card, enter one tag per line. You can enter up to four tags of up to 12 characters each. The form removes duplicates. The board protects manually entered tags during reassessment and when you merge another card into this one.
2. Open **Filter tasks**. Under **Hide tasks with any of these tags**, choose tags such as “On hold” and “Long term”. A single match hides the card. Project summaries, schedules and due reminders follow this filter. The task keeps its status, due date and acceptance history.
3. Choose **Show hidden only** to check hidden tasks within your current project, date range and search. Choose **Back to visible tasks** or reload to return. To restore one tag, remove it in the filter panel. To restore all of them, remove the **Hidden** filter above the board.

The full board and side pane remember separate settings. The floating board follows the full board. It still shows approvals and questions while muting ordinary updates and turn results for hidden tasks. A temporary look at hidden tasks leaves these reminders muted.

### Correct an assessment

- **Previous subtasks** preserves the earlier checkboxes. A new request needs its own evidence before the board can show progress. A checklist you explicitly import into a manual card can still track that card.
- For tasks with a DSH session, select **Keep my status** next to the current status to preserve it during scans and manual reassessments. Independent tasks have this option in **Task properties**. Changing the status or moving a card to a different column locks it automatically. Progress has a separate control in **Field protection**.
- Use **Restore automatic status** on automatically tracked tasks. For a manually created task with a linked session, use **Allow status changes on reanalysis** and reassess when ready. Unlocking leaves the card in place and makes no model call.
- Checked items remain visible when validation is outstanding. Continue the task to gather missing results, or accept it after reviewing the evidence yourself. A locked Done task retains its checklist until you deliberately change it. Importing outstanding items reopens the task.
- An explicit discussion without a requested output does not advance an existing card. A requested report or assessment can be work in its own right. If a conversation is misclassified, create a task and link the session.

### From deliverables to human acceptance

1. Open a task awaiting acceptance and review its acceptance criteria, subtasks, and main deliverable. **View deliverable** opens the file in its source session; **Open source** jumps back to the conversation.
2. Once acceptance criteria and subtasks are satisfied, select **Accept**. The board records when you accepted it and locks the status. Moving a card to Done yourself does not accept it; **Accept** remains available. Changing acceptance criteria requires a new review without erasing the prior acceptance history. The task editor pauses editing while a save is in flight. If the save fails, your draft stays in place. Completing or reopening an imported subtask preserves your choice on later reads; untouched subtasks still follow the source. A complete replacement checklist from that session removes retired, untouched entries so they no longer block acceptance. Manual entries and your checkbox choices remain. Explicitly importing unfinished subtasks reopens an accepted task without erasing its acceptance history. Scans leave archived verdicts unchanged. Restore the task before reanalyzing it or making a checklist change that would reopen it. A response to an earlier entry does not clear the next subtask you have typed.
3. If more work or verification is needed, select **Continue this task** (or **Draft a checklist**). Review the draft and expand **Purpose and destination** to change its purpose or target. The options open by default when a destination still needs to be selected. The draft carries acceptance criteria, key facts, unfinished subtasks, and deliverables. The board verifies the destination again when the composer is ready. If the card was archived, the session was unlinked, or the workspace is no longer available, it keeps your draft instead of placing it in another conversation.
4. With **Use AI to analyze chats** enabled, select **Polish with AI** to preview a refined draft. Discarding the draft requests cancellation of that specific call. Dispatched calls still count toward your quota, and the provider may take time to stop. Keep the original or apply the polished version (with one-click undo). Use **Restore template** to regenerate for the current selection. Review the draft and choose **Place in session** or **Start new session**, then confirm and send from the composer. If the linked composer is occupied or placement is unconfirmed, check the input first. Choose **Continue this task** again on the original card in the same window to recover your text. Use **Copy draft** to merge it manually. Successful placement or confirmed discard clears the copy. Copy it before reloading or closing the window. Archiving or removing the source task in another window does not discard your current draft. You can still copy it, but cannot use it to link a session while the source is unavailable.

5. When you choose **New session**, the board tries to link the new conversation after placing the draft. Without a suitable workspace, you can still copy the draft.

#### Example: delivering a homepage motion update

In the demo project **Aurora**, the homepage motion task has 5/8 subtasks done and still needs a real-device LCP check:

| Action | Expected result |
| --- | --- |
| Open the homepage motion task and record acceptance criteria (`Mobile LCP <= 2.5s; disable entrance animations when prefers-reduced-motion is enabled`) | Both criteria stay pinned at the top of the card drawer |
| Select **Continue this task**, review unfinished items and destination, and place the draft in the composer | The draft includes the real-device check; edit and send when ready |
| Finish verification in the session and scan the workspace | The card updates with the new report, source evidence, and remaining checklist items |
| Select **Accept** once every requirement is met and open the project timeline | Human acceptance and timestamp appear in the timeline |

### Archive tasks and linked sessions

- **Archive both.** Open the task menu and choose **Archive task and primary session…**. Review both items before confirming. The session must have ended and have no other linked tasks. If it starts running or its links change after the card is saved, the card stays archived and the dialog reports what happened. See [Issue #26](https://github.com/topmindspace/dsh-super-kanban/issues/26).
- **Manage a card on its own.** The regular archive, restore, and bulk actions affect cards only. Use **Include archived** in Filters to find archived cards. From an archived card, you can also review its primary session archive separately in the **Session** section.
- **Reopen a conversation.** Choose **Restore and open DSH session** from the task menu or details, then confirm the session. If it was restored but failed to open, choose **Retry opening only**. To bring the card back to the board too, choose **Restore task** separately.

### Capture ideas and turn them into tasks

1. On the full-page or side board, click **Capture idea** (or the lightbulb) or press `I`. Press `Enter` to save and `Shift + Enter` for a new line.
2. Click an idea to edit it, pin it, mark it done, or click `+` to promote it into a task with the original text stored in task notes. If another window changes the source text during promotion, review the new version before creating the task; manually entered fields stay intact. If the idea was removed or completed, you can copy the draft without creating a duplicate.
3. If another window modifies the same idea while you edit, review the latest version and choose **Keep my draft** or **Use latest text**, then save explicitly. If the original was deleted elsewhere, you can save your draft as a new idea. Pressing `Esc`, cancelling the edit, or closing the pad with unsaved changes lets you keep editing or discard the draft.
4. Deleting a single idea uses an in-place **Confirm delete / Cancel** step (press `Esc` to cancel; no browser `confirm` popup). If another window changes the idea, review the new version and confirm again. When clearing completed ideas, confirm the displayed list count so ideas completed in another window afterward remain intact.

When creating a task in the session sidebar, the form shows the conversation in which you started the draft. Switching conversations won’t change its source. Uncheck the session to create a standalone card without re-entering your draft.

### Scan, organize, and merge tasks

An explicit change such as “Continue, replace Export PDF with Export CSV” updates the goal. Editing button copy or quoting an old error does not replace it. Greetings and short acknowledgements do not count as extra requests for automatic AI analysis. Within the existing limits, a long exchange can keep a full closing sentence such as “Do not publish yet.”

Select the overdue or due-today count in the main board header to group open tasks by due date. The board keeps your project, query and date range. The shortcut selects **Overdue and due today only**. Move an overdue task to today or tomorrow directly from its row. A task moved to tomorrow leaves the filtered list. Clear the checkbox or choose **Show full schedule** in the empty list to see upcoming and undated tasks. Completed and archived cards are excluded. On smaller screens, open **List** and choose **By due date**.

[Full schedule](screenshots/project-schedule.png) · [Date shortcuts in a narrow window](screenshots/schedule-narrow.png)

DSH forks contribute their own work. Rewinds retain history, and subagent activity supports the parent session. For paused or blocked goals, open the source from the card to continue. Check the deliverable if the model hit its output limit or a turn lacks a normal finish.

A greeting alone does not create an automatic task. A later substantive reply, image or work record can still qualify. After scanning, filter existing small-talk cards and archive only the ones you select.

1. **Choose scan scope.** Use **Scan this workspace** from a project overview to scan a single DSH folder, the toolbar button to scan all included workspaces, or **Maintenance & backup → Scan all history** to backfill older sessions. If the board cannot verify the required workspace ownership, it stops the affected scan without asking the model. Retry when the DSH workspace list is available. A refused scoped retry keeps its original details and does not widen the scope. DSH sessions you ignore or suppress by deleting an automatic card stay excluded as the list grows. Search or page through ignored native DSH sessions in Maintenance, and restore individual entries without affecting the others.
2. **Review results and retry.** Manual scans report scope, new/updated counts, and failures; select **View details** to inspect affected cards or retry failed sessions individually or in bulk. A session still in scope remains listed until it can be read, even when an incremental scan does not reopen the unchanged log. Local rules do not use an earlier turn's completed checklist or waiting-for-user state as current progress after a new user message has arrived. In Maintenance, the expanded recent scan history refreshes when a new scan finishes. When a background scan changes tasks, select **Auto-updated** under the board title to see what changed. If a connected tool is locked, fails, or is busy, the scan is marked partially complete. Review the affected tools and rescan the same scope; successful updates are kept.
3. **Search and bulk actions.** Search matches task IDs, subtask text, linked sessions, and evidence. When matches sit in another time window, click **View past tasks** or **View recent tasks** to switch without losing your query or project scope. In **List**, switch between flat, by-workspace, and by-due-date grouping, and bulk-update up to 200 tasks at a time. List, Schedule, Hierarchy, and Attention show up to 50 tasks per page. Unlinked sessions in Attention have their own pager. Selection persists across pages. Tasks excluded by a changed filter are deselected and do not rejoin the batch when you clear the filter. The task drawer follows the filtered list in group order; from Timeline, it follows the order in which tasks appear in the displayed events. Returning to the list from **Maintenance & backup** restores the grouping and filters such as **Only awaiting review**. If only archived tasks match, the empty view lets you show them without clearing the search or switching projects. Restore an archived task before moving it to another status. Bulk actions use the revisions you selected. If another window changes one of them, none are updated; review the refreshed selection before trying again. Bulk delete still requires its own confirmation. If another window changes a card while you drag it, dropping it leaves the newer state intact. Review the updated card before dragging again.
4. **Merge and relate tasks.** Expand **Sessions & task relations** inside task details to search by task ID, title, project, workspace, or session (up to 50 matches per search). Merge preserves notes and earliest due date. If either card changes before confirmation, review the latest versions before proceeding. Undo is available in **Maintenance & backup** if the target card has not changed since merging.
5. **Deliverables.** Filter deliverables by file extension (case-insensitive) or inspect extensionless files in **Deliverables**, keeping links to both the file and source task. The view shows up to 50 artifacts per page and keeps the full match count.

### Manage workspace projects

1. Open **Projects** to see DSH working folders, progress, AI/rule analysis coverage, and pending issues. Create custom projects to group tasks across multiple workspaces with notes and due dates. When several folders have tools to connect, choose the folder on the project card first. If a new project’s save response is interrupted, review or retry that same request rather than creating it again. When closing a new or edited project with unsaved changes, choose whether to keep editing or discard them.


### Connect local tools

1. Expand **Available tools** on a project (or choose **Import project from tools**) to connect Codex, OpenCode, or experimental adapters (Claude Code, WorkBuddy, Antigravity, pi, Grok Build) for a folder. Changing the tools does not replace a destination you chose. If changing the folder makes that destination unavailable, choose a new one before continuing.
2. Browse recent activity inline, or select **Show all sessions** to search recent or full history by title or ID and restore ignored entries. Select **Create to-do** for a standalone item or **Link to task** (with task search when over 50 eligible cards exist). If the underlying index changes mid-read, select **Retry** to repeat the same query and page.
3. Open **Board settings → External tool connections** or the project’s local-tool entry to manage the same saved connections. Updating already-linked sessions and automatically turning new sessions into to-dos are separate options. Auto-creation is off by default; turn it on once per tool, folder and destination. A new connection does not inherit it. A new card is a to-do, not an analysis or acceptance result. The verified local indexes supply a title and activity, not the task body or progress. Cards created manually from a tool retain that origin and appear under manual creation. Open the card to add what needs doing or attach a file you already have.
4. Attach local file records (and optional 1,200-character text excerpts) under linked external sessions, pause any source in source settings, or review and confirm a disconnect. Disconnecting clears the connection’s ignored-session list without deleting linked tasks or saved snapshots; pause it if you only want to hide it temporarily. See [Local tools and compatibility](LOCAL-TOOLS.md).

### Models and assessment

- Check the recipient in task details before reassessing, or below the draft before polishing. If another window has changed the model and the displayed choice is stale, the board stops before sending. Your draft and quota are preserved. Review the updated model before retrying.
- New boards scan with local rules by default. Daily AI quota is charged on the local date the request starts, not when its response arrives. Configure providers and credentials in **DSH Settings → Models**, select a model (or follow the DSH default) under **More board actions → Select model**, and enable **Use AI to analyze chats** in **Board settings** for scans, manual reassessment and continuation draft polishing. Prioritization, reviews, memory refinement and Quick chat (including its Polish mode) work independently of this switch. An untouched model picker follows changes from other windows; if you have edited the selection, review the conflict before applying it. If you leave board settings for Maintenance with unsaved changes, choose whether to save them, discard them, or stay in settings.
- **What updates automatically?** When automatic scanning is on, a completed DSH turn or the periodic scan can update the board. The model participates only when AI analysis is enabled and both the selected model and budget are available. Otherwise the board uses local rules. While DSH confirms an active turn is still open, background scans use rules first and wait for the turn to finish before calling the model. Re-analyzing one card reads its primary DSH session without rescanning the whole project. For cards split from the same session, verdicts must match their cards before writeback; response order does not decide the destination. An ambiguous match leaves the cards intact; retry it from that scan's details. Background scans do not keep spending budget on the same input and model. A compact retry after a truncated reply does not erase fields it omitted.
- **What stays yours?** Acceptance, session merges, and permissions require your confirmation. The board can organize work and estimate progress; Done does not by itself mean you accepted it. Manually protected fields keep their current values. In task details, review the protected fields and choose which ones may update automatically again. Removing protection does not run an analysis.
- **More work after acceptance?** DSH preserves the original goal, checklist and evidence. Look for **New scope to review** on the card, in Today or in the project review. Open the proposal from Today, a project, pending items or the list to compare it with accepted work. **New scope only** counts matches within the current filters. Local search includes proposed titles, goals and steps until you resolve the proposal. **Create separate task** makes an unaccepted manual card without linking the session. Choose **Open new task** or, in the filtered list, **Review next proposal** when ready. **Reopen original task** adopts the proposed goal and steps and requires fresh acceptance. **Ignore proposal** skips this suggestion. Confirm your choice. If you explicitly unlock the status, new unfinished session checklist items for the same goal can reopen the task and invalidate its acceptance. Proposals stay on the DSH board and in its backups. Sync asks you to review incoming changes to accepted work. Adopting those changes invalidates the old acceptance. Resolving a proposal covers that turn of the source conversation. Changes to acceptance criteria or synced content still leave pending proposals for you to decide.
- **Where to look?** Use task details for creation, recent analysis, evidence, and acceptance. Use recent scan history in Maintenance & backup to see how each scan started, what ran, and what changed, was deferred, or failed. Older entries with no recorded trigger are not classified. History retains the latest 20 events per card and the 10 most recent board scans. The current acceptance date survives when older events leave this list. It is not an archive of raw prompts or full conversations.

### Quick chat and recovery

- Open **Quick chat** from the toolbar, floating board, or task drawer (**Quick chat about this task** attaches the task summary as a removable reference block). Choose **Ask** (multi-turn follow-ups on the same model) or one-shot modes (**Prompt**, **Explain**, **Summarize**, **Polish**, **Translate to Chinese / English**). Replies render Markdown and stay in window memory until reload or **New chat**. Closing a streaming reply stops the request and keeps text already shown. Reopen chat to see it marked **Stopped**. Incomplete replies are not sent as follow-up context. You can place a reply in the session composer or save it as a task. Long replies show the exact excerpt that will fit in task notes; you can copy the full reply, cancel, or explicitly save the excerpt. Retry and Regenerate do not send the question if its original attachment or model no longer matches. Restore those settings or send a new question.

Single-card deletion confirms the revision you reviewed. Choose **Undo** in the receipt to restore the same card. If another window updates the card, review it again before confirming.

Resetting automatic tasks also keeps cards with an unread turn, even when you have never edited them. After you mark the turn as reviewed, its card may be eligible for reset. Preview the reset to see which cards would be rebuilt.

For a single deleted card, use **Restore** in the recovery list under **Maintenance & backup**. There is no need to replace the whole board. A child moved to a different parent keeps that choice, and a dependency that no longer exists is not reattached. If both cards came from the same deletion batch, restore them in either order; the board checks and reconnects any still-valid relationship when the second card returns. Cards split by AI can be restored when the recovery record confirms they already shared the same source. A later claim by a different task still raises a conflict. Bulk deletion accepts up to 200 tasks and places the entire batch in recovery. Recovery keeps up to 250 items; the oldest records are dropped in whole batches when space runs out.

Merges prioritize manual issues and stop without changes if the distinct manual issues exceed the limit. In task details, Escape leaves an edited draft intact. If another window removes the original task, you can copy the preserved draft or explicitly discard it.

### DSH scheduled tasks (read-only)

In **List → By due date**, expand **DSH scheduled tasks** for the host-wide schedule list, separate from card due dates and project filters. Data is read on expansion or refresh. One host schedule ID is one row, even if two titles match. Both one-off and recurring schedules are listed.

Only active entries show the host's next scheduled delivery, including its admission floor, in the device's time zone. Open a row for up to ten retained delivery receipts and follow a session to check its outcome. A reused delivery session shows **Delivery session is still busy** only if the host confirms it. Neither the absence of this indicator nor an inbox receipt **proves success or acceptance**. We don't recreate missing history. DSH still owns editing, pausing and dispatch.

No new board column, implicit completion reset, inference by title, or automatic merge of historical cards. A session may receive several deliveries or a batch for multiple schedules; neither a session ID nor its title uniquely identifies a run. Schedule-only sessions do not automatically create cards, even on a rerun. A genuine task request later in the session remains eligible under the normal scan rules.

## Export, restore points, and recovery

**Before rolling back to an older version**, pause pairing on both hosts, keep separate full backups from before and after the upgrade, and quit both apps. Give the older build its own `DSH_HOME` or MiniMax user data directory and restore the healthy pre-upgrade backup there. Changing the DSH profile alone still shares board storage. Use the newer build for the post-upgrade backup. Never downgrade a recovered board in place or reanalyze new data in older DSH. Older JSON exports can lose the recovery marker, and older DSH can add evidence from a pending proposal to an approved task. Review both boards in the current build before disconnecting the old pairing and pairing again.

**Review recovered board** means background reads, sync and scheduled backups are paused. DSH records a local marker when saving a board or first opening an older board. DSH pauses if the board file later goes missing. If a legacy board was never opened in this version and all its data and history disappeared, a write lock alone cannot distinguish it from a new installation. Keep any originals in the data directory’s `backups/` folder and choose **Go to rescue export** to save a separate copy. Choose **Preview a good backup** or **View local restore points**. Only confirmation replaces the board. You can still check sync history or disconnect. A recovery copy still needs review after import. Check tasks, checklists and exclusions before choosing **Keep current board → Confirm recovered board**, especially if the board is empty. Check both boards, disconnect the old pairing and pair again if needed. In DSH, manually re-enable any automatic scans, AI analysis, job receipts, source refreshes and imports you need. Project pages stop automatic tool discovery and polling. You can still download archived copies with unknown owners. Removal stays blocked until review.

**Restore previews.** DSH shows the resulting scan window, interval, AI and connection permissions in the preview. Restore keeps the shorter window, longer interval and ignored chats across projects for the same tool and directory. If workspace identity changes, cannot be verified or import destinations conflict, review the affected connections before enabling them again. If access or import destinations change before confirmation, preview again. A retained folder label cannot grant access. If any import grant survives but the global list of unlinked and deleted sessions is missing, DSH disables automatic imports for all tools. A missing connection ignore list pauses that tool and folder across projects. Restore a trusted backup or check the exclusions before re-enabling the connections you need.

Both apps support these steps. Full backups work in the original app only. Use [migration or sync](#continue-in-another-app) to move between apps. Backups exclude originals you never saved as copies, schedule settings and brief history. Restore points revert board records only.

1. In **Maintenance & backup → Back up to a file**, choose **Back up records and saved files**. Check **Encrypt this file with a passphrase** first if needed. Records-only JSON is always unencrypted and excludes files. Verify the download in the intended folder.
2. Under **Restore from a backup**, select **Choose a file to preview** or expand **Local restore points**. Preview uploads the file to the current board service. Older JSON exports up to 64 MiB are supported. Check the app, time and counts, especially if the task count will fall. Choose **Cancel** if the file is wrong. Restore replaces the board. Added copies remain after a rollback.
3. Click **Confirm restore**. If the board changed after previewing, compare the refreshed counts and confirm again. To roll back, choose **View restore points** in the confirmation notice. Choose **Preview restore** for the entry from before the change and check it before confirming. When restoring on the same DSH machine, a previously acknowledged turn that has not changed stays quiet. A turn marked pending in the backup stays pending.

Under **Back up to a file → Scheduled encrypted backups**, set a time and passphrase to enable this optional feature. The service keeps seven full snapshots locally and creates a current snapshot after restarting if it missed a run. On macOS, follow the optional system scheduling instructions for backups after quitting the host. Lost passphrases cannot be recovered. Keep a separate copy on another device.

MiniMax Code stores its board in the host’s `context.dataDir/super-kanban/`. Keep DSH state files out of that directory.

For a DSH board above the web limit, fully quit DSH and copy the entire `$DSH_HOME/storages/super-kanban/` directory to private storage. The default home is `~/.dsh/`. To restore that directory, quit DSH again, keep a copy of the current directory, replace it with the complete saved copy, then restart DSH. Do not replace individual files while DSH is running.

## Keyboard shortcuts

These shortcuts describe DSH. The Mini App has no floating panel or Quick chat.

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
