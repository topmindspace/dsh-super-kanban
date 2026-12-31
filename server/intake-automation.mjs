// A separate, bounded worker. Nothing in a model response can supply text for
// a task, name a task ID, expand access, call a tool or approve a later event.
import { isDeepStrictEqual } from "node:util";
import { createRecentIntake } from "./recent-intake.mjs";
import { prepareIntakeDecision, resolveIntakeDecision } from "./intake-policy.mjs";
import { currentLanguage } from "./i18n.mjs";

export function createIntakeAutomation({ watch, readerOptions, read, valid, available, resolveRoute, analyze, apply }) {
  let active;
  const cancel = () => {
    const old = active;
    active = null;
    old?.controller.abort();
  };
  const same = (route, grant) => route && route.provider === grant.provider && route.model === grant.model;
  async function run(job) {
    const { revision, controller } = job, { signal } = controller;
    function view() {
      signal.throwIfAborted();
      const data = watch.view();
      if (data.revision !== revision || !data.automation || !valid(data.automation)) throw new Error("stale");
      return data;
    }
    const initial = view(), grant = initial.automation;
    if (initial.paused || !initial.stats.queued || !available() || !same(await resolveRoute(signal), grant)) return;
    // Isolate cursors from the user's open list and never evict a page under
    // review. The foreground and background share source and owner checks.
    const source = createRecentIntake({ ...readerOptions, getWatch() {
      const data = view();
      for (const [key, item] of data.pending) {
        if (!item.queued && item.decision?.kind !== "processing") data.pending.delete(key);
      }
      return data;
    } });
    try {
      const page = await source.commands["intake.discover"]({ watch: true }, signal);
      // Yield to foreground work and stop starting new items after one
      // minute. The next scan picks up any receipts we haven't claimed.
      const deadline = performance.now() + 60_000;
      // Older approvals also specified a maximum batch of three.
      const batch = grant.dailyLimit === undefined ? page.rows.slice(0, 3) : page.rows;
      for (const row of batch) {
        if (performance.now() >= deadline || view().paused || !available()) break;
        const receipt = source.lookupActivity(row.token);
        if (!watch.claim(revision, receipt)) continue;
        let saved = false, result = { kind: "review" };
        try {
          const scoped = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
          const selected = source.transcriptSelection(row);
          function checkGrant() {
            scoped.throwIfAborted();
            const pending = view().pending.get(receipt.digest);
            if (pending?.at !== receipt.at || pending.decision?.kind !== "processing") throw new Error("stale");
          }
          function current() {
            checkGrant();
            selected.owner();
          }
          function prepare(insight) {
            current();
            const state = readerOptions.getState();
            return prepareIntakeDecision({
              row: { ...row, directory: selected.row.directory, nativeId: selected.row.nativeId },
              legacy: !readerOptions.standalone && grant.evidenceMode !== "excerpts",
              insight, projects: state.projects,
              tasks: state.tasks.concat(state.recovery.filter(item => item.task).map(item => ({ ...item.task, archived: true }))),
            });
          }
          if (row.pasteOnly || row.hint === "ambiguous") continue;
          const inspect = () => read({ turnRequest: { row: selected.row, input: selected.input,
            history: true, metadataOnly: false, language: currentLanguage(),
            ...(row.tool === "dsh" && { dshHome: readerOptions.resolveDshHome() }) } }, { signal: scoped });
          current();
          const first = await inspect();
          if (!/^[a-f0-9]{64}$/.test(first?.revision) || !first.insight?.timeline?.length) continue;
          const prepared = prepare(first.insight);
          if (!prepared) continue;
          const verify = () => {
            if (!isDeepStrictEqual(prepare(first.insight), prepared)) throw new Error("stale");
          };
          const raw = await analyze(prepared, grant, scoped, verify);
          if (!raw) break;
          const decision = resolveIntakeDecision(prepared, raw);
          if (!decision || decision.kind === "review" ||
              (decision.kind === "action" && grant.mode === "apply" && !decision.high)) continue;
          verify();
          const writing = grant.mode === "apply" && decision.high && ["action", "update"].includes(decision.kind);
          if (writing && !same(await resolveRoute(scoped), grant)) break;
          current();
          const fresh = await inspect();
          if (first.revision !== fresh.revision || !isDeepStrictEqual(prepare(fresh.insight), prepared)) continue;
          if (writing) {
            // The revision and ownership checks also run in the transaction
            // against the draft that will actually be committed.
            const task = apply(selected, row, decision, verify, checkGrant);
            saved = true;
            const savedTask = { id: task.id, createdAt: task.createdAt };
            watch.ack([{ ...receipt, applied: decision.kind === "action" ? "created" : "updated",
              savedTask, ...(decision.kind === "update" && { target: savedTask }) }], revision);
          } else {
            result = { kind: decision.kind, version: first.revision };
            if (decision.kind === "update" && decision.target) {
              const { id, createdAt, updatedAt } = decision.target;
              result.target = { id, createdAt, updatedAt };
            }
          }
        } catch {
          // No retry of an uncertain provider outcome or task write.
        } finally {
          if (!saved) watch.finish(revision, receipt, result);
        }
      }
    } finally { source.clear(); }
  }
  function schedule(revision) {
    if (active?.revision === revision) return active.done;
    cancel();
    const job = active = { revision, controller: new AbortController() };
    job.done = run(job).catch(() => {}).finally(() => { if (active === job) active = null; });
    return job.done;
  }
  return { schedule, cancel };
}
