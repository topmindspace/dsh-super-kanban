import { verifyBriefDisable, verifyBriefClear } from "./brief-controls.mjs";
import { verifyDraftTransfer, verifyProjectPlanning, verifyCrossToolUpdates, verifyMultiDay, verifyReschedule } from "./workbench-roundtrip.mjs";
import { verifyCaptureReview, verifyPersonalTasks } from "./personal-tasks.mjs";
import { verifyManualLog } from "./manual-log.mjs";
import { verifyCardReply, verifyProgressUpdate } from "./progress-update.mjs";
import { translatedCard, verifyReviewedInputs } from "./reviewed-inputs.mjs";
import { verifyDeliveryDecisions } from "./delivery-decisions.mjs";
import { verifyFilteredSources } from "./filtered-sources.mjs";
import { createRequire } from "node:module";
import { verifyPortfolioMock } from "./portfolio-review.mjs";
import { verifyToday, verifyTodayAdvisorRouteDrain, verifyTodayAdvisor, verifyUrgentToday, verifyScheduleConflict } from "./today.mjs";
import { seedLongBoard, verifyLongBoard } from "./long-board.mjs";
import { verifyDailyWork, verifyProjectTaskDestination } from "./daily-work.mjs";
import { crossToolIntake, recentIntakeFixture, verifyRecentIntake, verifyIntakeRecovery, reviewedBatchIntake, watchIntake, automaticIntake } from "./recent-intake.mjs";
import { splitSessionCards, verifySessionInbox, verifySplitSession } from "./session-inbox.mjs";
import { verifyBoardWriteAccess } from "./board-write-access.mjs";
import { verifyTaskTags } from "./task-tags.mjs";
import { verifyProjectFocus } from "./project-focus.mjs";
import { verifyProjectNext } from "./project-next.mjs";
import { handoffWait } from "./handoff-wait.mjs";
import { handoffMemory } from "./handoff-memory.mjs";
import { replyEvidence } from "./reply-evidence.mjs";
import { replyPlacement } from "./reply-placement.mjs";
import { projectAction } from "./project-action.mjs";
import { projectRisk } from "./project-risk.mjs";
import { progressReconcile } from "./progress-reconcile.mjs";
import { lessonSuggestion } from "./lesson-suggestion.mjs";
import { phaseResults } from "./phase-results.mjs";
import { commitments } from "./commitments.mjs";
import { acceptanceProof } from "./acceptance-proof.mjs";
import { waitReconcile } from "./wait-reconcile.mjs";
import { projectDigest } from "./project-digest.mjs";
import { proofFollowup } from "./proof-followup.mjs";
import { acceptanceLesson } from "./acceptance-lesson.mjs";
import { caseDependencyImpact } from "./dependency-impact.mjs";
import { verifyProjectIntake } from "./project-intake.mjs";
import { verifyProjectWorkspace } from "./project-workspace.mjs";
import { verifyProjectCheck, pendingVerificationCase, verifyMovedReview } from "./project-review.mjs";
import { verifyDeadlineShortcut } from "./deadlines.mjs";
import { drainFixtureRoutes, startFixture, multiToolCase, multiDayCase } from "./fixture.mjs";
import { verifyHostFirstBoardUnmount } from "./board-refresh-unload.mjs";
import { verifyFirstSearch } from "./first-search.mjs";
import { verifyBoard, verifyFirstUse } from "./workflows.mjs";
import { longChatReply, verifyBoundedTaskViews, verifyLongChatSave } from "./round-two.mjs";
import { verifyBulkDeleteRecovery, verifyPartialExternalScan, verifyTaskDraftRetention } from "./round-three.mjs";
import { verifyBoundedAttention, verifyIdeaPromotionRebases, verifyQuickChatKeepsReference, verifyScopedChat } from "./round-five.mjs";

import { verifyArchivedTaskStatus } from "./round-six-archive.mjs";
import { verifyBulkDeleteConfirmation } from "./round-six-bulk.mjs";
import { verifyArchiveEmptyRecovery } from "./round-six-empty.mjs";
import { verifyContinuationDraftExit, verifyDetachedDraft } from "./round-six-continuation.mjs";
import { verifyHiddenSideSync, verifyHiddenSideSyncCache, verifyHiddenSideSyncFailures,
  verifyHiddenMaintenance, verifySideInboxDraft } from "./round-six-side.mjs";

import { verifyCreatedTaskReceipt } from "./round-seven-created.mjs";
import { verifyTaskSavePending } from "./round-seven-save.mjs";
import { verifyModelRouteConflict } from "./round-seven-model.mjs";

import { verifySingleDeleteRevision } from "./round-eight-delete.mjs";
import { verifyNewTaskDraftExit } from "./round-eight-draft.mjs";
import { verifyDisconnectReviewed } from "./round-eight-source.mjs";

import { verifyDrawerKeyboardScope } from "./round-nine-keyboard.mjs";
import { verifySettingsExitReview } from "./round-nine-settings.mjs";

import { verifyColumnPagerFocus } from "./round-ten-pager.mjs";
import { verifyProjectCreateRetry } from "./round-ten-project.mjs";
import { verifyMergeReviewVersions } from "./round-ten-merge.mjs";
import { verifyIgnoredSessionPages } from "./round-ten-maintenance.mjs";

import { verifyChangedAcceptance } from "./round-eleven-acceptance.mjs";
import { verifyProjectDirectoryChanges } from "./round-eleven-directory.mjs";
import { verifyTimelineDrawerOrder } from "./round-eleven-timeline.mjs";

import { verifySubtaskWriteOwnership, verifyProjectDraftExit } from "./round-sixteen-editing.mjs";
import { verifyContinuationDestination } from "./round-sixteen-destination.mjs";
import { verifyManualTaskCreateRetry } from "./round-fifteen-create.mjs";
import { verifyContinuationSourceLoss } from "./round-fifteen-continuation.mjs";
import { verifyMaintenanceHistoryRefresh } from "./round-fifteen-history.mjs";

import { verifyPendingTurnProgress } from "./round-fourteen-session-progress.mjs";
import { verifyCachedFailureRetry } from "./round-fourteen-scan-failure.mjs";
import { verifyInterruptedQuickChat } from "./round-fourteen-quickchat.mjs";
import { verifyDragRevision } from "./round-fourteen-drag.mjs";

import { verifyImportTargetOwnership } from "./round-thirteen-import-target.mjs";
import { verifyIdeaDeleteReview } from "./round-thirteen-idea-delete.mjs";
import { verifyDiscardCancelsPolish } from "./round-thirteen-polish.mjs";
import { verifyRecoveryRelationshipOrder } from "./round-thirteen-recovery.mjs";

import { verifyBatchEditRevision } from "./round-twelve-batch.mjs";
import { verifySourceDirectoryChoice } from "./round-twelve-source-choice.mjs";
import { verifyArtifactPages } from "./round-twelve-artifacts.mjs";
import { verifyEvidenceAndArtifactTrail } from "./round-seventeen-evidence.mjs";
import { verifySidebarHandoff } from "./round-eighteen-sidebar.mjs";
import { verifyReviewedSettingsAndIdeaClear } from "./round-nineteen-reviewed-settings.mjs";
import { verifyInlineSubtaskDraft, verifyDeliberateBatchDelete } from "./round-twenty-draft-and-batch.mjs";
import { verifyIssueDraftIncarnation, verifyModalGenerationOverlap } from "./round-twenty-one-ux.mjs";
import { verifyNativeSessionReview } from "./round-twenty-two-native-review.mjs";
import { verifyFloatingArchivedSource, verifyFloatingChecklistHandoff, verifyNativeWaitingExit } from "./round-twenty-three-native-ux.mjs";
import { verifyTaskDraftSource, verifyBatchFilterSelection } from "./round-twenty-four-task-flow.mjs";
import { verifyOverlayAiRecovery, verifyManualAiScanAndQuota } from "./round-twenty-five-ai-decisions.mjs";
import { verifyColumnDraftLifetime, verifyExportResponse } from "./round-twenty-six-ux.mjs";
import { scopeFixture, queueFixture, verifyScopeProposal, verifyScopeQueue } from "./scope-proposal.mjs";
import { verifyRecoveryIsolation, verifySourceIsolation } from "./recovery-isolation.mjs";
import { verifyBackupGoals } from "./board-package.mjs";
import { verifyFloatingLandingAndSearch, verifyFloatingForegroundEvents } from "./round-twenty-seven-floating.mjs";
import { verifyCardDecisionFlow } from "./round-twenty-seven-cards.mjs";
import { verifyBoardChrome } from "./round-twenty-seven-navigation.mjs";
import { seedLargeWorkbench, verifyLargeWorkbench } from "./workbench-scale.mjs";
import { seedWorkbenchNavigation, verifyWorkbenchNavigation } from "./workbench-navigation.mjs";
import { verifyReadingHierarchy } from "./round-twenty-eight-hierarchy.mjs";
import { verifyDeliveryReview } from "./round-twenty-nine-delivery.mjs";
import { verifyAttentionReading } from "./round-twenty-nine-attention.mjs";
import { verifyBulkAcceptanceEligibility, verifyDrawerReceiptOwnership } from "./round-thirty-task-decisions.mjs";
import { verifySettingsDecisions } from "./round-thirty-two-settings-ux.mjs";
import { verifyOverviewChoices } from "./round-thirty-two-overview.mjs";
import { verifyDetailWorkFirst } from "./round-thirty-two-detail.mjs";

import { verifyScheduledWork, verifyScheduleReadFocus } from "./native-schedules.mjs";
import { verifyJobReceipts } from "./job-receipts.mjs";
import { verifyInstallGuide } from "./install-guide.mjs";
import { verifyWindowCaption } from "./windows-titlebar.mjs";
import { verifyResponsiveTaskChoices } from "./responsive-task-choices.mjs";
import { verifyFieldProtection, verifyQuietAiOutcome } from "./r41-assessment-control.mjs";
import { verifyTaskBrief } from "./r43-task-brief.mjs";
import { verifyIssueDraft } from "./r44-issue-draft.mjs";
import { verifyAssessmentTrace } from "./r40-assessment-trace.mjs";
import { verifyScopedScanReceipt, verifyQuietStartupScan, verifyExternalCreationFilter } from "./r43-scan-receipt.mjs";
import { sourceConsentCase } from "./r39-source-consent.mjs";
import { verifyOrientation } from "./r38-orientation.mjs";
import { partialClaudeCase } from "./r39-partial-scan.mjs";
import { sourceHandoffCase } from "./r37-source-handoff.mjs";
import { browseSourceCase } from "./r36-source-browse.mjs";
import { miniMaxSourceCase } from "./minimax-source.mjs";
import { verifySourceControls, verifyEmptySourceEntry } from "./r35-source-controls.mjs";
import { projectOverviewCase } from "./r43-project-overview.mjs";
import { verifyPaneOverlays } from "./r42-side-overlays.mjs";
import { verifyTaskSelectionIdentity } from "./r47-task-identity.mjs";
import { verifyAnchoredMenu, verifyToolFilterIntent } from "./r46-board-intent.mjs";
import { verifyDraftDestinations } from "./r45-draft-destinations.mjs";
import { verifyToolbarReach, verifyToolbarSizing, verifySessionHeaderHint } from "./r33-toolbar.mjs";
import { verifySessionStateBadges } from "./session-state-badge.mjs";
import { verifyThemeContrast } from "./theme-contrast.mjs";
import { verifyAccessibility } from "./accessibility.mjs";
import { verifyDrawerLifetime } from "./drawer-lifetime.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const engine = process.env.KANBAN_BROWSER_ENGINE === "webkit" ? webkit : chromium;
const args = process.argv.slice(2);
if (args.some(arg => !/^(?:--list|--collect|--filter=.+|--shard=[1-9]\d*\/[1-9]\d*)$/.test(arg))) {
  throw new Error("Usage: node run.mjs [--list] [--collect] [--filter=case-name] [--shard=1/3]");
}
const collect = args.includes("--collect"), failures = [];
const list = args.includes("--list");
const filter = args.find(arg => arg.startsWith("--filter="))?.slice(9).toLowerCase();
const [shard, total] = (args.find(arg => arg.startsWith("--shard="))?.slice(8) || "1/1").split("/").map(Number);
if (shard > total || !Number.isSafeInteger(total)) throw new Error("Invalid shard");
const report = args.length ? () => {} : console.log;
let matches = 0, selected = 0;
const browser = list ? null : await engine.launch(process.env.KANBAN_CHROMIUM_CHANNEL && engine === chromium
  ? { channel: process.env.KANBAN_CHROMIUM_CHANNEL } : {});
try {
  const run = async (name, options, verify, contextOptions = {}) => {
    if (filter && !name.toLowerCase().includes(filter)) return;
    if ((matches++ % total) + 1 !== shard) return;
    selected++;
    if (list) return console.log(name);
    if (args.length) console.log("Running", name);
    const fixture = await startFixture(options);
    try {
      const context = await browser.newContext({ viewport: { width: 1320, height: 900 }, ...contextOptions });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        try {
          try { await verify(page, fixture.url, fixture); }
          finally {
            // Even a failed assertion can leave a polling response in flight.
            // Drain handlers before closing the context disposes their bodies.
            if (!page.isClosed()) await drainFixtureRoutes(page);
          }
        } catch (error) {
          if (!collect) throw new Error("Browser case failed: " + name, { cause: error });
          console.error("Browser case failed:", name, error);
          failures.push(name);
        }
      } finally { await context.close(); }
    } finally { await fixture.close(); }
  };
  for (const action of ["create", "reopen", "ignore"]) {
    await run("ScopeProposal-" + action, scopeFixture, (...args) => verifyScopeProposal(...args, action));
  }
  await run("ScopeProposal-queue", queueFixture, verifyScopeQueue);
  await run("MovedReview", pendingVerificationCase, verifyMovedReview);
  await run("RecoveryIsolation", { extraTasks: 0, prepareState(state) { state.recoveryRequired = "partial"; } }, verifyRecoveryIsolation);
  await run("SourceRecoveryIsolation", { extraTasks: 0, prepareState(state) { state.recoveryRequired = "sources"; } }, verifySourceIsolation);
  await run("InstallGuide", { empty: true }, verifyInstallGuide);
  await run("Board", { linkedContinuation: true, prepareState(state) { state.settings.aiEnabled = true; } }, async (page, url) => {
    await page.goto(url);
    await verifyBoard(page);
    report("Passed navigation, idea promotion, continuation review, delivery acceptance, session linking and backup recovery.");
  });
  {
    await run("Today", { extraTasks: 2, overdueTasks: true }, verifyToday);
    report("Passed daily planning, draft protection and scoped navigation.");
    await run("TodayAdvisorRouteDrain", { empty: true }, verifyTodayAdvisorRouteDrain);
    await run("TodayAdvisor", { extraTasks: 2, overdueTasks: true, chatAnswer: "T2 先核实进度\nT1 随后确认时间" }, verifyTodayAdvisor);
    report("Passed anonymous AI prioritization, ordered focus and draft, and stale ranking protection.");
    for (const language of ["zh", "en"]) {
      await run("JobReceipts-" + language, { extraTasks: 1, linkedContinuation: true,
        prepareState(state) { state.tasks[0].createdAt = state.tasks[0].updatedAt; },
      }, (page, _url, fixture) => verifyJobReceipts(page, fixture, language));
      await run("DeliveryDecisions", { empty: true }, (page, _url, fixture) => verifyDeliveryDecisions(page, fixture, language));
      await run("FilteredSources", { empty: true }, (page, _url, fixture) => verifyFilteredSources(page, fixture, language));
      await run("RecentIntake-" + language, recentIntakeFixture(), (page, url, fixture) => verifyRecentIntake(page, url, fixture, language));
      await run("IntakeRecovery-" + language, { extraTasks: 0 }, (page, url, fixture) => verifyIntakeRecovery(page, url, fixture, language));
      const batch = reviewedBatchIntake(language);
      await run("ReviewedBatchIntake-" + language, batch.options, batch.verify);
      const crossTool = crossToolIntake(language);
      await run("CrossToolIntake-" + language, crossTool.options, crossTool.verify);
      const watch = watchIntake(language);
      await run("WatchIntake-" + language, watch.options, watch.verify);
      const automatic = automaticIntake(language);
      await run("AutomaticIntake-" + language, automatic.options, automatic.verify);
      await run("SessionInbox", { extraTasks: 0, linkedContinuation: true }, (page, url, fixture) => verifySessionInbox(page, url, fixture, language));
      await run("TaskTags", { extraTasks: 2 }, (page, url, fixture) => verifyTaskTags(page, url, fixture, language));
      await run("DeadlineShortcut", { extraTasks: 2, overdueTasks: true }, (page, _url, fixture) => verifyDeadlineShortcut(page, fixture, language));
      await run("ProjectFocus", { prepareState: seedWorkbenchNavigation }, (page, url, fixture) => verifyProjectFocus(page, url, fixture, language));
      await run("ProjectNext-" + language, { empty: true }, (page, url) => verifyProjectNext(page, url, language));
      await run("HandoffWait-" + language, { extraTasks: 0 }, (page, url) => handoffWait(page, url, language));
      await run("HandoffMemory-" + language, { empty: true }, (page, url) => handoffMemory(page, url, language));
      await run("CardFlow-ReplyEvidence-" + language, { empty: true }, (page, url) => replyEvidence(page, url, language));
      await run("CardFlow-ReplyPlacement-" + language, { extraTasks: 0, linkedContinuation: true, alternateContinuation: true,
        prepareState(state) { state.tasks[0].createdAt = state.projects[0].updatedAt = state.tasks[0].updatedAt; } },
        (page, url) => replyPlacement(page, url, language));
      await run("CardFlow-ProjectAction-" + language, { empty: true }, (page, url) => projectAction(page, url, language));
      await run("ProgressReconcile-" + language, { empty: true }, (page, url, fixture) => progressReconcile(page, url, language, false, fixture));
      await run("PhaseResults-" + language, { empty: true }, (page, url, fixture) => phaseResults(page, url, language, false, fixture));
      await run("Commitments-" + language, { empty: true }, (page, url, fixture) => commitments(page, url, language, false, fixture));
      await run("AcceptanceProof-" + language, { empty: true }, (page, url, fixture) => acceptanceProof(page, url, language, false, fixture));
      await run("WaitReconcile-" + language, { empty: true }, (page, url, fixture) => waitReconcile(page, url, language, false, fixture));
      await run("ProjectDigest-" + language, { empty: true }, (page, url, fixture) => projectDigest(page, url, language, false, fixture));
      await run("ProofFollowup-" + language, { extraTasks: 0, linkedContinuation: true,
        prepareState(state) { state.tasks[0].createdAt = state.projects[0].updatedAt = state.tasks[0].updatedAt; } },
        (page, url, fixture) => proofFollowup(page, url, language, false, fixture));
      await run("ProjectRisk-" + language, { empty: true }, (page, url) => projectRisk(page, url, language));
      await run("LessonSuggestion-" + language, { empty: true }, (page, url) => lessonSuggestion(page, url, language));
      await run("CardFlow-AcceptanceLesson-" + language, { empty: true }, (page, url) => acceptanceLesson(page, url, language));
      await run("DependencyImpact-" + language, { empty: true }, (page, url) => caseDependencyImpact(page, url, language));
      await run("ProjectIntake", { extraTasks: 0 }, (page, url, fixture) => verifyProjectIntake(page, url, fixture, language));
      await run("ProjectWorkspace", { extraTasks: 3, chatAnswer: "Offline project findings" }, (page, url, fixture) => verifyProjectWorkspace(page, url, fixture, language));
      await run("ProjectCheck-" + language, { empty: true }, (page, url) => verifyProjectCheck(page, url, language));
      await run("PortfolioMock", { extraTasks: 2, chatAnswer: "T1: Confirm release timing\nT1: Duplicate\nT99: Unknown\n[Click](https://invalid.example)" },
        async (page, url, fixture) => {
          const command = async (op, payload) => {
            const response = await page.request.post(url + "/super-kanban/api/command", {
              headers: { Origin: url }, data: { op, payload },
            });
            if (!response.ok()) throw new Error("portfolio-fixture-unavailable");
            return (await response.json()).data;
          };
          const project = await command("project.create", { name: "private-only-long-project-name-ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
          await command("task.create", { title: "private-only-long-title-ABCDEFGHIJKLMNOPQRSTUVWXYZ", status: "blocked", projectId: project.id });
          await page.setViewportSize({ width: language === "zh" ? 320 : 390, height: 805 });
          await page.goto(url + "/?lang=" + language);
          await verifyPortfolioMock(page, fixture, language);
        });
      const overview = projectOverviewCase(language); await run("projectOverview", overview.options, overview.verify);
      await run("PaneOverlays", {extraTasks:1}, (page,url) => verifyPaneOverlays(page,url,language));
    }
    report("Passed bilingual portfolio previews, anonymous model requests, action navigation and invalidation.");
    report("Passed bilingual project decisions, untracked intake and side-pane scoping.");
    for (const language of ["zh", "en"]) await run("DraftDestinations", {extraTasks:0}, (page, _url, fixture) => verifyDraftDestinations(page, fixture, language));
    report("Passed bilingual missing task destinations, project draft recovery and quoted evidence search.");
    for (const language of ["zh", "en"]) {
      await run("AnchoredMenu", {extraTasks:36}, (page, _url, fixture) => verifyAnchoredMenu(page, fixture, language));
      await run("ToolFilterIntent", {extraTasks:1}, (page, _url, fixture) => verifyToolFilterIntent(page, fixture, language));
    }
    report("Passed bilingual keyboard menu anchoring and explicit tool-filter retention.");
    for (const language of ["zh", "en"]) await run("TaskSelectionIdentity", {extraTasks:1}, (page, _url, fixture) => verifyTaskSelectionIdentity(page, fixture, language));
    report("Passed bilingual restored-card identity for selections, menus, open details and guarded writes.");
    await run("ScheduledWork", {}, (page, _url, fixture) => verifyScheduledWork(page, fixture));
    await run("ScheduleReadFocus", {extraTasks:1}, (page, _url, fixture) => verifyScheduleReadFocus(page, fixture));
    for (const language of ["zh", "en"]) await run("SourceControls", { extraTasks: 0 }, (page, _url, fixture) => verifySourceControls(page, fixture, language));
    await run("SourceControls", { extraTasks: 0 }, (page, _url, fixture) => verifySourceControls(page, fixture, "en", true));
    await run("EmptySourceEntry", { empty: true }, (page, _url, fixture) => verifyEmptySourceEntry(page, fixture));
    for (const language of ["zh", "en"]) {
      const scenario = miniMaxSourceCase(language);
      await run("miniMaxSource", scenario.options, scenario.verify);
    }
    report("Passed bilingual MiniMax Code SQLite discovery, visibility checks and DSH task creation.");
    for (const language of ["zh", "en"]) {
      const scenario = browseSourceCase(language);
      await run("browseSource", scenario.options, scenario.verify);
    }
    for (const language of ["zh", "en"]) {
      const scenario = sourceHandoffCase(language);
      await run("sourceHandoff", scenario.options, scenario.verify);
    }
    for (const language of ["zh", "en"]) {
      await run("Orientation", { extraTasks: 7 }, (page,url,fixture) => verifyOrientation(page,url,fixture,language));
    }
    for (const language of ["zh", "en"]) await run("AssessmentTrace", { extraTasks:1 }, (page,url) => verifyAssessmentTrace(page,url,language));
    for (const language of ["zh", "en"]) for (const verify of [verifyFieldProtection,verifyQuietAiOutcome]) {
      await run("FieldProtection", {extraTasks:1,linkedContinuation:verify === verifyFieldProtection},(page,url)=>verify(page,url,language));
    }
    report("Passed bilingual field protection, conflict-safe selective unlock and quiet automatic assessment recovery.");
    for (const language of ["zh", "en"]) await run("TaskBrief", {extraTasks:0}, (page,url) => verifyTaskBrief(page,url,language));
    await run("ReviewedInputs", { extraTasks: 0, prepareState: translatedCard }, verifyReviewedInputs);
    for (const language of ["zh", "en"]) await run("ProgressUpdate", {extraTasks:0}, (page,url) => verifyProgressUpdate(page,url,language));
    await run("SplitSession", { extraTasks: 2, prepareState: splitSessionCards }, verifySplitSession);
    for (const language of ["zh", "en"]) await run("CardReply", {extraTasks:0}, (page,url) => verifyCardReply(page,url,language));
    for (const language of ["zh", "en"]) await run("ManualLog", {extraTasks:0}, (page,url) => verifyManualLog(page,url,language));
    for (const language of ["zh", "en"]) {
      await run("DraftTransfer", { empty: true }, (page, url) => verifyDraftTransfer(page, url, language));
      await run("Reschedule", { empty: true }, (page, url) => verifyReschedule(page, url, language));
      await run("CrossToolUpdates", multiToolCase(), (page, url) => verifyCrossToolUpdates(page, url, language));
      await run("MultiDay", multiDayCase(), (page, url) => verifyMultiDay(page, url, language));
      await run("ProjectPlanning", { extraTasks: 0, chatAnswer: JSON.stringify([{ title: "Reserve seats", steps: ["Confirm headcount", "Check booking"] },
        { title: "Notify attendees", steps: ["Check names"] }]) }, (page, url) => verifyProjectPlanning(page, url, language));
    }
    for (const language of ["zh", "en"]) await run("CaptureReview", { empty: true },
      (page, url) => verifyCaptureReview(page, url, language));
    for (const language of ["zh", "en"]) await run("PersonalTasks", { empty: true, chatAnswer: "1. Reserve a room\n2. Notify readers" },
      (page, url) => verifyPersonalTasks(page, url, language));
    report("Passed bilingual task briefs, source-only imports, personal goals and keyboard source navigation.");
    report("Passed bilingual card provenance, manual acceptance boundaries and owned review receipts.");
    for (const language of ["zh", "en"]) for (const area of ["directory","grant","health"]) {
      const scenario = sourceConsentCase(language, area);
      await run("sourceConsent", scenario.options, scenario.verify);
    }
    report("Passed exact-folder setup, cross-window intake consent and source sync failure recovery.");
    report("Passed scoped card hierarchy, project wayfinding, short-pane filter feedback and late-preview navigation.");
    for (const language of ["zh", "en"]) {
      const scenario = partialClaudeCase(language);
      await run("partialClaude", scenario.options, scenario.verify);
    }
    report("Passed bilingual partial-source scan feedback without widening intake consent.");
    report("Passed disambiguated source folders and owners, confirmed task handoff and keyboard paging.");
    report("Passed visible-only activity, deliberate paused-source browsing and recoverable index failures.");
    report("Passed global/project source settings, explicit and remembered scope permissions, conflicts, pause and legacy fallback.");
    report("Passed lazy native schedules, delivery receipts, paging/retry focus and unavailable host.");
    await run("WindowCaption", { extraTasks: 1 }, (page, _url, fixture) => verifyWindowCaption(page, fixture));
    report("Passed Windows caption geometry, drawer actions and floating controls.");
    for (const lang of ["zh", "en"]) await run("ResponsiveTaskChoices", { extraTasks: 1 }, (page, _url, fixture) => verifyResponsiveTaskChoices(page, fixture, lang));
    report("Passed keyboard-safe responsive task choices and contextual quick chat.");
    for (const lang of ["zh", "en"]) {
      await run("ToolbarReach", {}, (page, _url, fixture) => verifyToolbarReach(page, fixture, lang));
      await run("ToolbarSizing", { extraTasks: 2, linkedContinuation: true }, (page, url) => verifyToolbarSizing(page, url, lang));
    }
    await run("SessionHeaderHint", {}, (page, _url, fixture) => verifySessionHeaderHint(page, fixture));
    report("Passed responsive toolbar utilities and unclipped desktop action hints.");
    await run("HostFirstBoardUnmount", { extraTasks: 0 }, (page, _url, fixture) => verifyHostFirstBoardUnmount(page, fixture));
    report("Passed host-dispose-before-React-unmount and a fresh board after reapply.");
    await run("LongChatSave", { chatAnswer: longChatReply }, (page, _url, fixture) => verifyLongChatSave(page, fixture));
    await run("BoundedTaskViews", { extraTasks: 1000 }, (page, _url, fixture) => verifyBoundedTaskViews(page, fixture));
    report("Passed explicit long-answer save, full copy, and bounded large task views.");
    await run("BulkDeleteRecovery", { extraTasks: 79 }, (page, _url, fixture) => verifyBulkDeleteRecovery(page, fixture));
    await run("TaskDraftRetention", {}, (page, _url, fixture) => verifyTaskDraftRetention(page, fixture));
    await run("PartialExternalScan", { externalScan: true }, (page, _url, fixture) => verifyPartialExternalScan(page, fixture));
    report("Passed bulk delete recovery, edited draft preservation, and external scan partial status/retry.");
    await run("QuickChatKeepsReference", { chatAnswer: "合成回答，仅用于离线回归" }, (page, _url, fixture) => verifyQuickChatKeepsReference(page, fixture));
    await run("ScopedChat", { extraTasks: 0, chatAnswer: "离线回答" }, (page, _url, fixture) => verifyScopedChat(page, fixture));
    await run("IdeaPromotionRebases", {}, (page, _url, fixture) => verifyIdeaPromotionRebases(page, fixture));
    await run("BoundedAttention", { extraTasks: 300, overdueTasks: true }, (page, _url, fixture) => verifyBoundedAttention(page, fixture));
    report("Passed reference-safe chat replay, conflict-safe idea promotion and paginated attention.");
    await run("ArchivedTaskStatus", {}, (page, _url, fixture) => verifyArchivedTaskStatus(page, fixture));
    await run("BulkDeleteConfirmation", { extraTasks: 2 }, (page, _url, fixture) => verifyBulkDeleteConfirmation(page, fixture));
    report("Passed archived-card status guards and cross-window bulk delete confirmation.");
    await run("ArchiveEmptyRecovery", { empty: true }, (page, _url, fixture) => verifyArchiveEmptyRecovery(page, fixture));
    await run("ContinuationDraftExit", { gatedPolish: true }, (page, _url, fixture) => verifyContinuationDraftExit(page, fixture));
    for (const lang of ["zh", "en"]) await run("DetachedDraft-" + lang, {
      linkedContinuation: true, extraTasks: 0, chatAnswer: "Unused", prepareState(state) {
        state.tasks[0].createdAt = state.tasks[0].updatedAt;
      },
    }, (page, url, fixture) => verifyDetachedDraft(page, url, fixture, lang));
    await run("HiddenSideSync", { extraTasks: 0 }, verifyHiddenSideSync);
    await run("HiddenSideSyncCache", { extraTasks: 0 }, verifyHiddenSideSyncCache);
    await run("HiddenSideSyncFailures", {}, verifyHiddenSideSyncFailures);
    await run("HiddenMaintenance", { extraTasks: 1 }, verifyHiddenMaintenance);
    await run("SideInboxDraft", { extraTasks: 1, linkedContinuation: true }, verifySideInboxDraft);
    await run("BoardWriteAccess", { extraTasks: 1, chatAnswer: "模拟只读" }, verifyBoardWriteAccess);
    report("Passed narrow bilingual archive recovery, continuation draft protection and hidden side-panel lifecycle.");
    await run("CreatedTaskReceipt", {}, (page, _url, fixture) => verifyCreatedTaskReceipt(page, fixture));
    await run("TaskSavePending", {}, (page, _url, fixture) => verifyTaskSavePending(page, fixture));
    await run("ModelRouteConflict", {}, (page, _url, fixture) => verifyModelRouteConflict(page, fixture));
    report("Passed filtered task creation, pending task saves and cross-window model selection.");
    await run("SingleDeleteRevision", {}, (page, _url, fixture) => verifySingleDeleteRevision(page, fixture));
    await run("NewTaskDraftExit", {}, (page, _url, fixture) => verifyNewTaskDraftExit(page, fixture));
    await run("DisconnectReviewed", {}, (page, _url, fixture) => verifyDisconnectReviewed(page, fixture));
    report("Passed revision-bound single delete, unsaved task draft exit and reviewed source disconnect.");
    await run("DrawerKeyboardScope", {}, (page, _url, fixture) => verifyDrawerKeyboardScope(page, fixture));
    await run("SettingsExitReview", {}, (page, _url, fixture) => verifySettingsExitReview(page, fixture));
    report("Passed scoped drawer keyboard navigation and unsaved settings exit.");
    await run("ColumnPagerFocus", {}, (page, _url, fixture) => verifyColumnPagerFocus(page, fixture));
    await run("ProjectCreateRetry", {}, (page, _url, fixture) => verifyProjectCreateRetry(page, fixture));
    await run("MergeReviewVersions", scopeFixture, (page, _url, fixture) => verifyMergeReviewVersions(page, fixture));
    await run("IgnoredSessionPages", { extraTasks: 0 }, (page, _url, fixture) => verifyIgnoredSessionPages(page, fixture));
    report("Passed column pager focus, project retry, merge review and paginated ignored sessions.");
    await run("ChangedAcceptance", {}, (page, _url, fixture) => verifyChangedAcceptance(page, fixture));
    await run("ProjectDirectoryChanges", { directoryDiscovery: true }, (page, _url, fixture) => verifyProjectDirectoryChanges(page, fixture));
    await run("TimelineDrawerOrder", { empty: true }, (page, _url, fixture) => verifyTimelineDrawerOrder(page, fixture));
    report("Passed current acceptance criteria, project directory ownership and timeline drawer order.");
    await run("BatchEditRevision", { extraTasks: 1 }, (page, _url, fixture) => verifyBatchEditRevision(page, fixture));
    await run("SourceDirectoryChoice", { directoryDiscovery: true }, (page, _url, fixture) => verifySourceDirectoryChoice(page, fixture));
    await run("ArtifactPages", { artifactTasks: 80 }, (page, _url, fixture) => verifyArtifactPages(page, fixture));
    report("Passed guarded bulk updates, source folder choice and paginated artifacts.");
    await run("RecoveryRelationshipOrder", { empty: true }, (page, _url, fixture) => verifyRecoveryRelationshipOrder(page, fixture));
    await run("DiscardCancelsPolish", { gatedPolish: true, extraTasks: 0 }, (page, _url, fixture) => verifyDiscardCancelsPolish(page, fixture));
    await run("DetachedPolish", { gatedPolish: true, extraTasks: 0 }, (page, _url, fixture) => verifyDiscardCancelsPolish(page, fixture, true));
    await run("IdeaDeleteReview", { empty: true }, (page, _url, fixture) => verifyIdeaDeleteReview(page, fixture));
    await run("ImportTargetOwnership", {}, (page, _url, fixture) => verifyImportTargetOwnership(page, fixture));
    await run("ImportTargetOwnership", {}, async (page, _url, fixture) => {
      await page.setViewportSize({ width: 360, height: 800 });
      await verifyImportTargetOwnership(page, fixture, "en");
    });
    report("Passed relationship recovery, cancelled polish, protected idea deletion and explicit import destinations.");
    await run("PendingTurnProgress", { extraTasks: 0 }, (page, _url, fixture) => verifyPendingTurnProgress(page, fixture));
    await run("CachedFailureRetry", { extraTasks: 0 }, (page, _url, fixture) => verifyCachedFailureRetry(page, fixture));
    await run("InterruptedQuickChat", { extraTasks: 0, chatAnswer: "offline" }, (page, _url, fixture) => verifyInterruptedQuickChat(page, fixture));
    await run("DragRevision", { extraTasks: 2 }, (page, _url, fixture) => verifyDragRevision(page, fixture));
    report("Passed fresh-turn progress, actionable cached failures, interrupted chat and revision-bound drag.");
    await run("MaintenanceHistoryRefresh", { extraTasks: 0 }, (page, _url, fixture) => verifyMaintenanceHistoryRefresh(page, fixture));
    await run("ContinuationSourceLoss", { extraTasks: 0, linkedContinuation: true, gatedPolish: true }, (page, _url, fixture) => verifyContinuationSourceLoss(page, fixture));
    await run("ManualTaskCreateRetry", { extraTasks: 0 }, (page, _url, fixture) => verifyManualTaskCreateRetry(page, fixture));
    report("Passed live maintenance scan history, recoverable continuation drafts and duplicate-safe task creation.");
    await run("ContinuationDestination", { extraTasks: 0, linkedContinuation: true, alternateContinuation: true }, (page, _url, fixture) => verifyContinuationDestination(page, fixture));
    await run("SubtaskWriteOwnership", { extraTasks: 0, linkedContinuation: true }, (page, _url, fixture) => verifySubtaskWriteOwnership(page, fixture));
    await run("ProjectDraftExit", { extraTasks: 0 }, (page, _url, fixture) => verifyProjectDraftExit(page, fixture));
    report("Passed continuation destination re-selection, subtask write ownership and project draft exit.");
    await run("EvidenceAndArtifactTrail", { artifactTasks: 56 }, (page, _url, fixture) => verifyEvidenceAndArtifactTrail(page, fixture));
    report("Passed filtered artifact drawer navigation, full evidence and archived reanalysis guards.");
    await run("SidebarHandoff", { extraTasks: 0 }, (page, _url, fixture) => verifySidebarHandoff(page, fixture));
    report("Passed DSH conversation sidebar handoff, failure preservation and fallback.");
    await run("ReviewedSettingsAndIdeaClear", {}, (page, _url, fixture) => verifyReviewedSettingsAndIdeaClear(page, fixture));
    report("Passed reviewed cross-window settings and deliberate idea clearing.");
    await run("InlineSubtaskDraft", { extraTasks: 2 }, (page, _url, fixture) => verifyInlineSubtaskDraft(page, fixture));
    await run("DeliberateBatchDelete", { extraTasks: 2 }, (page, _url, fixture) => verifyDeliberateBatchDelete(page, fixture));
    report("Passed recoverable inline checklist drafts and separately confirmed task batch deletion.");
    await run("IssueDraftIncarnation", { extraTasks: 0 }, (page, _url, fixture) => verifyIssueDraftIncarnation(page, fixture));
    await run("ModalGenerationOverlap", { extraTasks: 0 }, (page, _url, fixture) => verifyModalGenerationOverlap(page, fixture));
    report("Passed task issue draft recovery and generation-owned modal focus and scroll.");
    await run("NativeSessionReview", { extraTasks: 0, linkedContinuation: true, alternateContinuation: true }, (page, _url, fixture) => verifyNativeSessionReview(page, fixture));
    report("Passed reviewed native DSH archive, explicit restore and independent card archive.");
    await run("FloatingArchivedSource", { extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyFloatingArchivedSource(page, fixture));
    await run("FloatingChecklistHandoff", { extraTasks: 0, linkedContinuation: true }, (page, _url, fixture) => verifyFloatingChecklistHandoff(page, fixture));
    await run("NativeWaitingExit", { extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyNativeWaitingExit(page, fixture));
    report("Passed floating archive entry, unchecked checklist handoff and cancellable waiting without late navigation.");
    await run("TaskDraftSource", { extraTasks: 0, nativeDraftSessions: true }, (page, _url, fixture) => verifyTaskDraftSource(page, fixture));
    await run("BatchFilterSelection", { extraTasks: 55 }, (page, _url, fixture) => verifyBatchFilterSelection(page, fixture));
    report("Passed explicit draft session ownership and batch selection bounded by current filters.");
    await run("OverlayAiRecovery", { extraTasks: 0 }, (page, _url, fixture) => verifyOverlayAiRecovery(page, fixture));
    report("Passed unavailable overlay recovery, explicit model recipient and concurrent picker refresh.");
    await run("ManualAiScanAndQuota", { extraTasks: 0 }, (page, _url, fixture) => verifyManualAiScanAndQuota(page, fixture));
    report("Passed actionable AI scan fallback and saved vs draft quota.");
    await run("QuietStartupScan", { extraTasks: 0 }, verifyQuietStartupScan);
    report("Passed quiet unchanged startup scan, accessible details and visible changes.");
    await run("ScopedScanReceipt", { extraTasks:0 }, (page, _url, fixture) => verifyScopedScanReceipt(page, fixture));
    await run("ExternalCreationFilter", { extraTasks:0 }, (page, _url, fixture) => verifyExternalCreationFilter(page, fixture));
    report("Passed scoped scan retries with an owned receipt and one pending request, and manual vs automatic source filtering.");
    for (const language of ["zh", "en"]) {
      await run("ColumnDraftLifetime", { extraTasks: 1 }, (page, _url, fixture) => verifyColumnDraftLifetime(page, fixture, language));
      await run("ExportResponse", { extraTasks: 1 }, (page, _url, fixture) => verifyExportResponse(page, fixture, language));
      await run("BackupGoals", { empty: true }, (page, url) => verifyBackupGoals(page, url, language), language === "en"
        ? { locale: "zh-CN", timezoneId: "America/Los_Angeles" }
        : { locale: "en-US", timezoneId: "Asia/Tokyo" });
    }
    report("Passed bilingual scoped column drafts, safe retry and verified backup downloads.");
    for (const language of ["zh", "en"]) await run("IssueDraft", { extraTasks: 0, nativeDraftSessions: true },
      (page, _url, fixture) => verifyIssueDraft(page, fixture, language));
    report("Passed bilingual single-issue review, exact draft placement, legacy and stale-issue copy-only recovery.");
    await run("FloatingLandingAndSearch", { empty: true }, (page, _url, fixture) => verifyFloatingLandingAndSearch(page, fixture));
    report("Passed actionable floating landing and search fallback with preserved focus.");
    await run("FloatingForegroundEvents", { empty: true }, (page, _url, fixture) => verifyFloatingForegroundEvents(page, fixture));
    report("Passed event-driven floating review and no foreground polling on modern hosts.");
    await run("CardDecisionFlow", { extraTasks: 0 }, (page, _url, fixture) => verifyCardDecisionFlow(page, fixture));
    report("Passed card issue priority and the keyboard route to the first unchecked item.");
    for (const language of ["zh", "en"]) {
      await run("BoardChrome", { extraTasks: 2, linkedContinuation: true }, (page, _url, fixture) => verifyBoardChrome(page, fixture, language));
    }
    report("Passed bilingual approval hierarchy and narrow board/sidebar navigation.");
  }
  for (const language of ["zh", "en"]) {
    await run("ReadingHierarchy", { extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyReadingHierarchy(page, fixture, language));
  }
  report("Passed bilingual reading hierarchy, a single review action and empty search recovery.");
  for (const language of ["zh", "en"]) {
    await run("WorkbenchNavigation", { prepareState: seedWorkbenchNavigation }, (page, _url, fixture) => verifyWorkbenchNavigation(page, fixture, language));
  }
  await run("LargeWorkbench", { extraTasks: 0, prepareState: seedLargeWorkbench }, (page, _url, fixture) => verifyLargeWorkbench(page, fixture));
  report("Passed bilingual scope changes, project drill-downs, full search recovery and timeline totals.");
  for (const language of ["zh", "en"]) {
    await run("DeliveryReview", { extraTasks: 0 }, (page, _url, fixture) => verifyDeliveryReview(page, fixture, language));
    await run("AttentionReading", { extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyAttentionReading(page, fixture, language));
  }
  report("Passed bilingual deliverable review and actionable attention rows.");
  await run("BulkAcceptanceEligibility", { extraTasks: 1 }, (page, _url, fixture) => verifyBulkAcceptanceEligibility(page, fixture));
  await run("DrawerReceiptOwnership", { extraTasks: 2 }, (page, _url, fixture) => verifyDrawerReceiptOwnership(page, fixture));
  report("Passed consistent batch acceptance and instance-owned task receipts.");
  await run("SettingsDecisions", { extraTasks: 1 }, (page, _url, fixture) => verifySettingsDecisions(page, fixture));
  for (const language of ["zh", "en"]) {
    await run("OverviewChoices", { extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyOverviewChoices(page, fixture, language));
    await run("DetailWorkFirst", { extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyDetailWorkFirst(page, fixture, language));
  }
  report("Passed bilingual settings clarity, board decisions and actionable details.");
  await run("FirstUse", { empty: true }, verifyFirstUse);
  for (const lang of ["zh", "en"]) await run("FirstSearch", { empty: true }, (page, url, fixture) => verifyFirstSearch(page, url, fixture, lang));
  report("Passed bilingual consecutive capture, narrow search submission and scoped hidden-task recovery.");
  for (const lang of ["zh", "en"])
    await run("DailyWork", { extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyDailyWork(page, fixture, lang));
  await run("ProjectTaskDestination", { empty: true }, (page, _url, fixture) => verifyProjectTaskDestination(page, fixture));
  report("Passed project capture, scoped daily picks, continuation and manual acceptance in both languages.");
  for (const lang of ["zh", "en"])
    await run("LongBoard", { empty: true, prepareState: seedLongBoard }, (page, _url, fixture) => verifyLongBoard(page, fixture, lang));
  report("Passed paged projects, scoped historical archive search and task recovery in both languages.");
  await run("UrgentToday", { extraTasks: 0 }, verifyUrgentToday);
  for (const lang of ["zh", "en"]) {
    await run("BriefDisable", { extraTasks: 0 }, (page, url) => verifyBriefDisable(page, url, lang));
    await run("BriefClear", { extraTasks: 0 }, (page, url) => verifyBriefClear(page, url, lang));
  }
  await run("ScheduleConflict", { extraTasks: 0 }, verifyScheduleConflict);
  report("Passed scheduled brief edit recovery across a conflict and a failed read.");
  report("Passed bilingual onboarding, failed-load recovery and first task creation.");
  await run("SessionStateBadges", { extraTasks: 0 }, (page, _url, fixture) => verifySessionStateBadges(page, fixture));
  report("Passed card/list/drawer session state badges, live archive updates, reduced motion and narrow layout.");
  await run("ThemeContrast", { extraTasks: 2 }, verifyThemeContrast);
  await run("Accessibility", { extraTasks: 2 }, verifyAccessibility, { reducedMotion: "reduce" });
  await run("DrawerLifetime", { extraTasks: 2 }, verifyDrawerLifetime, { reducedMotion: "reduce" });
  if (!selected) throw new Error("No browser cases matched");
  if (failures.length) throw new Error(failures.length + "/" + selected + " cases failed: " + failures.join(", "));
  if (!list) console.log("Browser cases passed:", selected);
} finally { await browser?.close(); }
