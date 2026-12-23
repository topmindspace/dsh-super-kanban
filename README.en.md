# Super Kanban · Task board for DSH

Super Kanban turns DeepSeek Harness (DSH) conversations into task cards. Use the board to track progress, handle approvals, and review project deliverables.

[![CI](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/ci.yml/badge.svg)](https://github.com/topmindspace/dsh-super-kanban/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-super-kanban.svg)](https://www.npmjs.com/package/dsh-super-kanban)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/topmindspace/dsh-super-kanban/blob/main/LICENSE)

**English** | [简体中文](https://github.com/topmindspace/dsh-super-kanban/blob/main/README.md)

![Super Kanban cover](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/cover.png)

> The cover illustrates the workflow. [See the actual interface](#interface-demo).

## Quick start

### Install

> Source version `0.12.11` supports the DSH 0.2 line starting at `0.2.1-rc.5` and the builds `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3` and `0.3.0-rc.4`. Scans read compressed and plain v4 logs and inline sessions in SQLite schema 3. Open cold archives in DSH first.

- **Plugin market** · In DSH, open **Plugins → Discover** and add `https://topmindspace.github.io/dsh-super-kanban/index.json`. Open **Super Kanban**, choose a version, and install it. If Discover is missing, enable the experimental plugin market using the [installation guide](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#方式-a插件市场索引推荐).
- **npm** · Open **Plugins → Add plugin** and enter `dsh-super-kanban@0.12.11`. After upgrading, check the installed version on the Plugins page.
- **Git or local folder** · Add the repository URL or select a local folder in the plugin page. To pin a version, check out its tag and follow the [source installation steps](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md#方式-d本地目录源码脚本).

Enable the plugin and reload DSH. [Verify your version, upgrade, roll back, or uninstall](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md)

### First run

1. Open **Task board** from the sidebar. On an empty board, scan recent sessions or create a task. New installations scan with local rules by default.
2. In **Projects**, choose a DSH working folder. Open the project to see its tasks or select **Scan this workspace** to update that folder. **View details** in the scan results shows what changed and which sessions could not be read.
3. Open **Needs attention** to find sessions that need you, or open a task to see its acceptance criteria and main deliverable.
4. Review the deliverables and select **Accept**. To do more work, choose **Continue this task**, review the draft, place it in a linked or new session, and send it yourself.

## Features

### Core concepts

- **Workspace** · A DSH working directory. It appears on the board automatically.
- **Project** · A group you create. It can collect tasks from several workspaces and carries notes, a due date, and an archive state.
- **Task** · A piece of work with its own acceptance criteria. A task can belong to a workspace or an independent project and can link multiple source sessions.
- **Session** · The DSH conversation where the work runs. The board extracts progress, blockers, and deliverables from sessions. Tool approvals and plan reviews can be reviewed and decided right from the board with full command or plan details (or opened in the session at any time), while sending messages stays in the session.

### Follow multiple sessions

- **Automatic task organization** · Incremental scans extract goals, progress, blockers, and deliverables to create or update task cards. Link multiple sessions to one task. When auto-scan is enabled, a completed turn can bring the next scan forward.
- **Custom tags** · Enter one tag per line when creating or editing a task. Hide tags such as “On hold” or “Long term” across projects. Choose **Show hidden only** to check those tasks, then **Back to visible tasks** to return. The floating board follows the full board’s hidden tags and still shows approvals and questions. [Manage tags](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#hide-tasks-by-tag)
- **Lock status** · Lock the current status with one click or change columns to lock it automatically. Progress has its own lock. Pending verification remains visible even with every item checked. [Correct an assessment](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#correct-an-assessment)
- **Session status** · Hover over the icon beside a task title to check each linked session. Icons distinguish pending requests, activity, the last turn's outcome, idle, archived and unknown states. They leave your board columns unchanged and appear in lists, the sidebar, the floating board and task details. [Reading session status](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md#follow-parallel-sessions-and-in-board-approvals)
- **In-board approvals** · Review requests, questions and plans in **Needs attention**, on cards, in task details or from the floating launcher. Check the full command, working directory, execution host or plan before deciding. Remembering app permissions starts unchecked. Reviewing a timed computer-use request asks DSH to cancel its automatic rejection. You still decide whether to grant access.
- **Full board, sidebar, and floating board** · The same board can fill the main area, dock beside the conversation, or float above it. Only one form shows at a time. The floating entry is on by default in conversations. Drag it where you like, or hide it from its context menu or in settings. Expand it to handle tasks awaiting acceptance, inbox items, running tasks, and recent tasks, jot down a quick to-do, or open quick chat.
- **Turn review** · When a turn ends, its card appears above the floating entry. Click the card to open the source conversation or use the green check to mark the turn as reviewed. To accept the whole task, open task details, check the deliverables, and complete the remaining subtasks.
- **Long columns and quick actions** · Each column scrolls independently and shows up to 30 cards per page. The Done column can collapse and still accepts drops. Right-click a card or use its menu to move, pin, or archive it.

### Plan and deliver

- **Idea pad** · Select the lightbulb or press `I` on the full board or session sidebar. Press Enter to save or `Shift + Enter` for a new line. Edit, pin, complete, or turn an idea into a task with the original text in its notes.
- **Workspace projects, timelines, and schedules** · Included workspaces appear automatically in Projects. Custom projects can organize tasks across workspaces. Review task changes, session progress, and deliveries on the timeline, then select the deadline count in the board header to see overdue tasks and those due today. Reschedule overdue tasks directly from the list. Switch between recent and historical activity at any time.
- **Other tool activity (source preview)** · Projects shows which tools have recent sessions in the same folder. Choose which tools to enable and see their activity directly in the project. Create a to-do in one click, link several sources to a card, or pause a tool whenever you want. Claude Code, WorkBuddy and Antigravity support is experimental. [Setup and compatibility](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md)
- **Manual organization and recovery** · Follow scan progress, then update statuses, archive, or restore tasks in bulk from the list. Lock fields to keep manual edits and find merge sources by task or session. Manage dependencies, recover deleted tasks, and restore backups.
- **Evidence and human review** · See acceptance criteria, the main deliverable, and source sessions in task details. Filter deliverables by file type, preview them, copy paths, or reveal files in the file manager. The task keeps a record of acceptance.
- **Continue with context** · Draft a handoff from the acceptance criteria, key decisions, unfinished work, and artifacts. Place it in a linked session or start a new session in the same workspace. Closing an edited draft lets you keep editing or explicitly discard it.

### Models and quick chat

- **Shared model selection** · Scans, reanalysis, polishing, and quick chat share the board's selected model. Use **More board actions → Select model** to follow the DSH default or choose another model configured in DSH. Scans use local rules when AI analysis is disabled or the model is unavailable.
- **Streaming quick chat** · Ask follow-up questions, or use one-shot modes to write a task prompt, explain, summarize, polish, or translate between Chinese and English. Replies render Markdown. Copy a reply, place it in the current session's input, save it as a task, or regenerate it. From task details, start a quick chat about that task with its summary attached as reference. The conversation lives only in the window's memory and clears when you reload the window or start a new chat.

## Interface demo

**[Watch From First Open to Delivery · 64 seconds · Chinese and English](https://topmindspace.github.io/dsh-super-kanban/#demo)**

The demo uses **AI analysis**. See task creation at 00:06, tool approval at 00:13, a continuation draft at 00:21, acceptance at 00:39, and local tools and ideas at 00:47.

[Download MP4](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/media/super-kanban-demo.mp4) · [Watch the animated demo](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/demo.gif) · [Browse all screenshots](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/SCREENSHOTS.md)

![Light board with linked session icons beside the task titles](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/board-light.png)

**Why does a card in progress have a check mark?** On the Orbit query refactor card, the check marks the end of the last session turn. Only 6 of 8 subtasks are complete. Switch to **List** to see a text label next to each icon.

![List showing pending approval, a failed turn, a completed turn, a running session, an idle session and an interrupted turn](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/session-states.png)

**Timed approvals** · “拒绝 (24s)” means DSH will reject the request in 24 seconds. Reviewing it asks DSH to cancel that timer. [You still decide whether to allow access](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/approval-held.png).

![Simulated computer use request with seconds remaining on Reject and the remember option unchecked](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/approval-timer.png)

[Reschedule in a narrow window](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/schedule-narrow.png) · [Session status on the floating board](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/floating-attention.png)

| Project overview | Tasks grouped by due date |
| --- | --- |
| ![Project overview](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/projects.png) | ![Project schedule](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/project-schedule.png) |

| Dark board | Task details |
| --- | --- |
| ![Dark board](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/board-dark.png) | ![Task details](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/drawer-light.png) |

| Floating board | Quick chat |
| --- | --- |
| ![Floating board with pending acceptance, criteria and actions](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/floating-summary.png) | ![Quick chat modes and a Markdown reply](https://raw.githubusercontent.com/topmindspace/dsh-super-kanban/main/docs/screenshots/quick-chat.png) |

> All examples use fictional data. The session list and timed approval use simulated host events. No access was granted.

## AI and models

New boards use local rules for scans. To enable model analysis, review the data scope and provider under Board Settings.

Configure models and credentials in **DSH Settings → Models**. Back on the board, follow the DSH default or select a specific model. [Configure a third-party model](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md#接入第三方模型或自定义模型-api)

Scans have a default daily budget of 150 analysis units. You can adjust the per-scan budget. Later scans pick up remaining sessions. [Budgets and scan progress](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md#ai-预算与剩余会话)

Task and project notes stay in `~/.dsh/storages/super-kanban/` on your machine. The plugin has no telemetry. When AI analysis is enabled, the selected model service receives a compact session digest and, when the session already has a corresponding card, its short title and status. Other cards and board task IDs are not sent. Polishing and quick chat send their respective inputs when you use them. [Security and privacy policy](https://github.com/topmindspace/dsh-super-kanban/blob/main/SECURITY.md)

## Compatibility

The current source (0.12.11) declares DSH `>=0.2.1-rc.5 <0.3.0-0 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4` and requires Node.js `>= 22.19.0`. DSH Desktop includes its own runtime. If you run the standalone `dsh web` CLI, its release may need a newer Node version; see the [installation guide](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md). Tested on macOS; other desktop platforms have not been individually verified. The plugin has no third-party runtime dependencies.

## Documentation and contributing

- **Usage** · [Install, upgrade, and uninstall](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/INSTALL.md) · [Daily workflows](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md) · [Troubleshooting](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md)
- **Versions** · [Changelog](https://github.com/topmindspace/dsh-super-kanban/blob/main/CHANGELOG.md) · [Roadmap](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/ROADMAP.md)
- **Development** · [Contributing](https://github.com/topmindspace/dsh-super-kanban/blob/main/CONTRIBUTING.md) · [Developer guide](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/DEVELOPMENT.md) · [Architecture](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/ARCHITECTURE.md) · [API contract](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/CONTRACT.md) · [Localization](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCALIZATION.md)

Run `npm run check` for tests and validation. Please report security issues privately as described in the security policy.

## Contributors

- [@mufanmu](https://github.com/mufanmu) · [#3](https://github.com/topmindspace/dsh-super-kanban/pull/3)
- [@tangyixiao](https://github.com/tangyixiao) · [#7](https://github.com/topmindspace/dsh-super-kanban/pull/7)
- [@evgyur](https://github.com/evgyur) · [#8](https://github.com/topmindspace/dsh-super-kanban/pull/8)
- [@Doraemon-AGI](https://github.com/Doraemon-AGI) · [#16](https://github.com/topmindspace/dsh-super-kanban/pull/16)
- [@cinvymoe](https://github.com/cinvymoe) · [#21](https://github.com/topmindspace/dsh-super-kanban/pull/21)
- [@maxid](https://github.com/maxid) · [#31](https://github.com/topmindspace/dsh-super-kanban/pull/31)

[MIT License](https://github.com/topmindspace/dsh-super-kanban/blob/main/LICENSE) © topmindspace
