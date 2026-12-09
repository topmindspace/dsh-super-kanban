import { createRequire } from "node:module";
import { startFixture } from "./fixture.mjs";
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

import { verifyImportTargetOwnership } from "./round-thirteen-import-target.mjs";
import { verifyIdeaDeleteReview } from "./round-thirteen-idea-delete.mjs";
import { verifyDiscardCancelsPolish } from "./round-thirteen-polish.mjs";
import { verifyRecoveryRelationshipOrder } from "./round-thirteen-recovery.mjs";

import { verifyBatchEditRevision } from "./round-twelve-batch.mjs";
import { verifySourceDirectoryChoice } from "./round-twelve-source-choice.mjs";
import { verifyArtifactPages } from "./round-twelve-artifacts.mjs";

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
  if (engine === chromium) await run({}, async (page, url) => {
    await page.goto(url);
    await verifyBoard(page);
    console.log("Passed navigation, idea promotion, continuation review, delivery acceptance, session linking and backup recovery.");
  });
  if (engine === chromium) {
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
  }
  await run({ empty: true }, verifyFirstUse);
  console.log("Passed bilingual onboarding, failed-load recovery and first task creation.");
} finally { await browser.close(); }
