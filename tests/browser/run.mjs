import { createRequire } from "node:module";
import { startFixture } from "./fixture.mjs";
import { verifyHostFirstBoardUnmount } from "./board-refresh-unload.mjs";
import { verifyBoard, verifyFirstUse } from "./workflows.mjs";
import { longChatReply, verifyBoundedTaskViews, verifyLongChatSave } from "./round-two.mjs";
import { verifyBulkDeleteRecovery, verifyPartialExternalScan, verifyTaskDraftRetention } from "./round-three.mjs";
import { verifyBoundedAttention, verifyIdeaPromotionRebases, verifyQuickChatKeepsReference } from "./round-five.mjs";

import { verifyArchivedTaskStatus } from "./round-six-archive.mjs";
import { verifyBulkDeleteConfirmation } from "./round-six-bulk.mjs";
import { verifyArchiveEmptyRecovery } from "./round-six-empty.mjs";
import { verifyContinuationDraftExit } from "./round-six-continuation.mjs";
import { verifyHiddenSideSync } from "./round-six-side.mjs";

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
import { verifyFloatingLandingAndSearch } from "./round-twenty-seven-floating.mjs";
import { verifyCardDecisionFlow } from "./round-twenty-seven-cards.mjs";
import { verifyBoardChrome } from "./round-twenty-seven-navigation.mjs";
import { verifyReadingHierarchy } from "./round-twenty-eight-hierarchy.mjs";
import { verifyDeliveryReview } from "./round-twenty-nine-delivery.mjs";
import { verifyAttentionReading } from "./round-twenty-nine-attention.mjs";
import { verifyBulkAcceptanceEligibility, verifyDrawerReceiptOwnership } from "./round-thirty-task-decisions.mjs";
import { verifySettingsDecisions } from "./round-thirty-two-settings-ux.mjs";
import { verifyOverviewChoices } from "./round-thirty-two-overview.mjs";
import { verifyDetailWorkFirst } from "./round-thirty-two-detail.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const engine = process.env.KANBAN_BROWSER_ENGINE === "webkit" ? webkit : chromium;
const browser = await engine.launch(process.env.KANBAN_CHROMIUM_CHANNEL && engine === chromium
  ? { channel: process.env.KANBAN_CHROMIUM_CHANNEL } : {});
try {
  const run = async (options, verify) => {
    const fixture = await startFixture(options);
    try {
      const context = await browser.newContext({ viewport: { width: 1320, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        await verify(page, fixture.url, fixture);
      } finally { await context.close(); }
    } finally { await fixture.close(); }
  };
  if (engine === chromium) await run({ linkedContinuation: true }, async (page, url) => {
    await page.goto(url);
    await verifyBoard(page);
    console.log("Passed navigation, idea promotion, continuation review, delivery acceptance, session linking and backup recovery.");
  });
  if (engine === chromium) {
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyHostFirstBoardUnmount(page, fixture));
    console.log("Passed host-dispose-before-React-unmount and a fresh board after reapply.");
    await run({ chatAnswer: longChatReply }, (page, _url, fixture) => verifyLongChatSave(page, fixture));
    await run({ extraTasks: 1000 }, (page, _url, fixture) => verifyBoundedTaskViews(page, fixture));
    console.log("Passed explicit long-answer save, full copy, and bounded large task views.");
    await run({ extraTasks: 79 }, (page, _url, fixture) => verifyBulkDeleteRecovery(page, fixture));
    await run({}, (page, _url, fixture) => verifyTaskDraftRetention(page, fixture));
    await run({ externalScan: true }, (page, _url, fixture) => verifyPartialExternalScan(page, fixture));
    console.log("Passed bulk delete recovery, edited draft preservation, and external scan partial status/retry.");
    await run({ chatAnswer: "合成回答，仅用于离线回归" }, (page, _url, fixture) => verifyQuickChatKeepsReference(page, fixture));
    await run({}, (page, _url, fixture) => verifyIdeaPromotionRebases(page, fixture));
    await run({ extraTasks: 300, overdueTasks: true }, (page, _url, fixture) => verifyBoundedAttention(page, fixture));
    console.log("Passed reference-safe chat replay, conflict-safe idea promotion and paginated attention.");
    await run({}, (page, _url, fixture) => verifyArchivedTaskStatus(page, fixture));
    await run({ extraTasks: 2 }, (page, _url, fixture) => verifyBulkDeleteConfirmation(page, fixture));
    console.log("Passed archived-card status guards and cross-window bulk delete confirmation.");
    await run({ empty: true }, (page, _url, fixture) => verifyArchiveEmptyRecovery(page, fixture));
    await run({}, (page, _url, fixture) => verifyContinuationDraftExit(page, fixture));
    await run({ extraTasks: 0 }, (page, url) => verifyHiddenSideSync(page, url));
    console.log("Passed narrow bilingual archive recovery, continuation draft protection and hidden side-panel lifecycle.");
    await run({}, (page, _url, fixture) => verifyCreatedTaskReceipt(page, fixture));
    await run({}, (page, _url, fixture) => verifyTaskSavePending(page, fixture));
    await run({}, (page, _url, fixture) => verifyModelRouteConflict(page, fixture));
    console.log("Passed filtered task creation, pending task saves and cross-window model selection.");
    await run({}, (page, _url, fixture) => verifySingleDeleteRevision(page, fixture));
    await run({}, (page, _url, fixture) => verifyNewTaskDraftExit(page, fixture));
    await run({}, (page, _url, fixture) => verifyDisconnectReviewed(page, fixture));
    console.log("Passed revision-bound single delete, unsaved task draft exit and reviewed source disconnect.");
    await run({}, (page, _url, fixture) => verifyDrawerKeyboardScope(page, fixture));
    await run({}, (page, _url, fixture) => verifySettingsExitReview(page, fixture));
    console.log("Passed scoped drawer keyboard navigation and unsaved settings exit.");
    await run({}, (page, _url, fixture) => verifyColumnPagerFocus(page, fixture));
    await run({}, (page, _url, fixture) => verifyProjectCreateRetry(page, fixture));
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyMergeReviewVersions(page, fixture));
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyIgnoredSessionPages(page, fixture));
    console.log("Passed column pager focus, project retry, merge review and paginated ignored sessions.");
    await run({}, (page, _url, fixture) => verifyChangedAcceptance(page, fixture));
    await run({ directoryDiscovery: true }, (page, _url, fixture) => verifyProjectDirectoryChanges(page, fixture));
    await run({ empty: true }, (page, _url, fixture) => verifyTimelineDrawerOrder(page, fixture));
    console.log("Passed current acceptance criteria, project directory ownership and timeline drawer order.");
    await run({ extraTasks: 1 }, (page, _url, fixture) => verifyBatchEditRevision(page, fixture));
    await run({ directoryDiscovery: true }, (page, _url, fixture) => verifySourceDirectoryChoice(page, fixture));
    await run({ artifactTasks: 80 }, (page, _url, fixture) => verifyArtifactPages(page, fixture));
    console.log("Passed guarded bulk updates, source folder choice and paginated artifacts.");
    await run({ empty: true }, (page, _url, fixture) => verifyRecoveryRelationshipOrder(page, fixture));
    await run({ gatedPolish: true, extraTasks: 0 }, (page, _url, fixture) => verifyDiscardCancelsPolish(page, fixture));
    await run({ empty: true }, (page, _url, fixture) => verifyIdeaDeleteReview(page, fixture));
    await run({}, (page, _url, fixture) => verifyImportTargetOwnership(page, fixture));
    await run({}, async (page, _url, fixture) => {
      await page.setViewportSize({ width: 360, height: 800 });
      await verifyImportTargetOwnership(page, fixture, "en");
    });
    console.log("Passed relationship recovery, cancelled polish, protected idea deletion and explicit import destinations.");
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyPendingTurnProgress(page, fixture));
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyCachedFailureRetry(page, fixture));
    await run({ extraTasks: 0, chatAnswer: "offline" }, (page, _url, fixture) => verifyInterruptedQuickChat(page, fixture));
    await run({ extraTasks: 2 }, (page, _url, fixture) => verifyDragRevision(page, fixture));
    console.log("Passed fresh-turn progress, actionable cached failures, interrupted chat and revision-bound drag.");
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyMaintenanceHistoryRefresh(page, fixture));
    await run({ extraTasks: 0, linkedContinuation: true, gatedPolish: true }, (page, _url, fixture) => verifyContinuationSourceLoss(page, fixture));
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyManualTaskCreateRetry(page, fixture));
    console.log("Passed live maintenance scan history, recoverable continuation drafts and duplicate-safe task creation.");
    await run({ extraTasks: 0, linkedContinuation: true, alternateContinuation: true }, (page, _url, fixture) => verifyContinuationDestination(page, fixture));
    await run({ extraTasks: 0, linkedContinuation: true }, (page, _url, fixture) => verifySubtaskWriteOwnership(page, fixture));
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyProjectDraftExit(page, fixture));
    console.log("Passed continuation destination re-selection, subtask write ownership and project draft exit.");
    await run({ artifactTasks: 56 }, (page, _url, fixture) => verifyEvidenceAndArtifactTrail(page, fixture));
    console.log("Passed filtered artifact drawer navigation, full evidence and archived reanalysis guards.");
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifySidebarHandoff(page, fixture));
    console.log("Passed DSH conversation sidebar handoff, failure preservation and fallback.");
    await run({}, (page, _url, fixture) => verifyReviewedSettingsAndIdeaClear(page, fixture));
    console.log("Passed reviewed cross-window settings and deliberate idea clearing.");
    await run({ extraTasks: 2 }, (page, _url, fixture) => verifyInlineSubtaskDraft(page, fixture));
    await run({ extraTasks: 2 }, (page, _url, fixture) => verifyDeliberateBatchDelete(page, fixture));
    console.log("Passed recoverable inline checklist drafts and separately confirmed task batch deletion.");
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyIssueDraftIncarnation(page, fixture));
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyModalGenerationOverlap(page, fixture));
    console.log("Passed task issue draft recovery and generation-owned modal focus and scroll.");
    await run({ extraTasks: 0, linkedContinuation: true, alternateContinuation: true }, (page, _url, fixture) => verifyNativeSessionReview(page, fixture));
    console.log("Passed reviewed native DSH archive, explicit restore and independent card archive.");
    await run({ extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyFloatingArchivedSource(page, fixture));
    await run({ extraTasks: 0, linkedContinuation: true }, (page, _url, fixture) => verifyFloatingChecklistHandoff(page, fixture));
    await run({ extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyNativeWaitingExit(page, fixture));
    console.log("Passed floating archive entry, unchecked checklist handoff and cancellable waiting without late navigation.");
    await run({ extraTasks: 0, nativeDraftSessions: true }, (page, _url, fixture) => verifyTaskDraftSource(page, fixture));
    await run({ extraTasks: 55 }, (page, _url, fixture) => verifyBatchFilterSelection(page, fixture));
    console.log("Passed explicit draft session ownership and batch selection bounded by current filters.");
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyOverlayAiRecovery(page, fixture));
    console.log("Passed unavailable overlay recovery, explicit model recipient and concurrent picker refresh.");
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyManualAiScanAndQuota(page, fixture));
    console.log("Passed actionable AI scan fallback and saved vs draft quota.");
    for (const language of ["zh", "en"]) {
      await run({ extraTasks: 1 }, (page, _url, fixture) => verifyColumnDraftLifetime(page, fixture, language));
      await run({ extraTasks: 1 }, (page, _url, fixture) => verifyExportResponse(page, fixture, language));
    }
    console.log("Passed bilingual scoped column drafts, safe retry and verified backup downloads.");
    await run({ empty: true }, (page, _url, fixture) => verifyFloatingLandingAndSearch(page, fixture));
    console.log("Passed actionable floating landing and search fallback with preserved focus.");
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyCardDecisionFlow(page, fixture));
    console.log("Passed card issue priority and the keyboard route to the first unchecked item.");
    for (const language of ["zh", "en"]) {
      await run({ extraTasks: 2, linkedContinuation: true }, (page, _url, fixture) => verifyBoardChrome(page, fixture, language));
    }
    console.log("Passed bilingual approval hierarchy and narrow board/sidebar navigation.");
  }
  for (const language of ["zh", "en"]) {
    await run({ extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyReadingHierarchy(page, fixture, language));
  }
  console.log("Passed bilingual reading hierarchy, a single review action and empty search recovery.");
  for (const language of ["zh", "en"]) {
    await run({ extraTasks: 0 }, (page, _url, fixture) => verifyDeliveryReview(page, fixture, language));
    await run({ extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyAttentionReading(page, fixture, language));
  }
  console.log("Passed bilingual deliverable review and actionable attention rows.");
  await run({ extraTasks: 1 }, (page, _url, fixture) => verifyBulkAcceptanceEligibility(page, fixture));
  await run({ extraTasks: 2 }, (page, _url, fixture) => verifyDrawerReceiptOwnership(page, fixture));
  console.log("Passed consistent batch acceptance and instance-owned task receipts.");
  await run({ extraTasks: 1 }, (page, _url, fixture) => verifySettingsDecisions(page, fixture));
  for (const language of ["zh", "en"]) {
    await run({ extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyOverviewChoices(page, fixture, language));
    await run({ extraTasks: 1, linkedContinuation: true }, (page, _url, fixture) => verifyDetailWorkFirst(page, fixture, language));
  }
  console.log("Passed bilingual settings clarity, board decisions and actionable details.");
  await run({ empty: true }, verifyFirstUse);
  console.log("Passed bilingual onboarding, failed-load recovery and first task creation.");
} finally { await browser.close(); }
