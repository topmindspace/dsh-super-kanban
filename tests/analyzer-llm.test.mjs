/**
 * Unit tests for the LLM analyzer over the DSH native llm service.
 *
 * A synthetic `ctx.llm` async generator stands in for the provider adapter, so
 * these tests never touch the network or the real `$DSH_HOME`.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  createLlmAnalyzer,
  extractJsonObject,
  buildUserText,
} from "../server/analyzer-llm.mjs";
import { runWithLanguage } from "../server/i18n.mjs";

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

function chunkScript(...chunks) {
  return chunks;
}

const OK_TASK = {
  sessionSummary: "修复登录并补测试",
  ignore: false,
  tasks: [
    {
      title: "修复登录流程",
      goal: "登录可用并通过测试",
      status: "in_progress",
      progress: 50,
      priority: "P1",
      tags: [],
      keyFacts: [],
      issues: [],
      nextSteps: [],
      subtasks: [],
      evidence: [],
      confidence: 0.8,
      reason: "已修复一半",
      mergeWith: null,
    },
  ],
};

function okChunks(payload = OK_TASK, usage = { inputTokens: 1200, outputTokens: 300, totalTokens: 1500 }) {
  return chunkScript(
    { type: "text-delta", index: 0, text: JSON.stringify(payload) },
    { type: "usage", usage },
    { type: "finish", reason: { kind: "stop" } },
  );
}

function errorChunks(code, extra = {}) {
  return chunkScript(
    { type: "usage", usage: { inputTokens: 10, outputTokens: 0, totalTokens: 10 } },
    { type: "finish", reason: { kind: "error", failure: { code, message: `${code} failed`, ...extra } } },
  );
}

function fakeHost({ scripts = [], prepare = null } = {}) {
  const calls = [];
  const llm = {
    stream(options) {
      calls.push(options);
      if (!scripts.length) throw new Error("fake llm script exhausted");
      const script = scripts.shift();
      return (async function* replay() {
        for (const chunk of script) yield chunk;
      })();
    },
    listProviders() {
      return [];
    },
  };
  if (prepare) llm.prepareCall = prepare;
  const ctx = {
    get(name) {
      return name === "llm" ? llm : undefined;
    },
    logger: { info() {}, warn() {} },
  };
  return { ctx, llm, calls };
}

function analyzerFor(host) {
  return createLlmAnalyzer({ ctx: host.ctx });
}

const ROUTE = { provider: "deepseek-account", model: "deepseek-flash" };

/* ------------------------------------------------------------------ */
/* Pure helpers                                                        */
/* ------------------------------------------------------------------ */

test("extractJsonObject parses plain, fenced and embedded JSON objects", () => {
  assert.deepEqual(extractJsonObject('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJsonObject('here you go:\n{"a":{"b":[1,2]}}\nthanks'), { a: { b: [1, 2] } });
  assert.deepEqual(extractJsonObject('```json\n{"tasks":[]}\n```'), { tasks: [] });
  assert.deepEqual(extractJsonObject('{"a":"contains } brace"}'), { a: "contains } brace" });
});

test("extractJsonObject repairs the common model JSON mistakes", () => {
  assert.deepEqual(extractJsonObject('{"seq=917"}'), { seq: 917 });
  assert.deepEqual(extractJsonObject('{"tasks":[{"seq":917"}]}'), { tasks: [{ seq: 917 }] });
  assert.deepEqual(extractJsonObject('{"a":1,}'), { a: 1 });
  assert.deepEqual(
    extractJsonObject('先看说明 {格式示例}，再给结果：{"tasks":[{"title":"真实任务"}],"ignore":false}'),
    { tasks: [{ title: "真实任务" }], ignore: false },
  );
  assert.deepEqual(
    extractJsonObject('```text\n{bad}\n```\n```json\n{"tasks":[],"ignore":true}\n```'),
    { tasks: [], ignore: true },
  );
});

test("JSON repair preserves literal evidence and the field before a malformed seq", () => {
  const text = '{"quote":"seq=44,}","label":"seq=73","seq":917",}';
  assert.deepEqual(extractJsonObject(text), { quote: "seq=44,}", label: "seq=73", seq: 917 });
  assert.deepEqual(extractJsonObject('{"labels":["x","seq=73","z"],}'), { labels: ["x", "seq=73", "z"] });
  assert.equal(extractJsonObject('{"tasks":[{"title":"partial task"}'), null);
  assert.equal(extractJsonObject('[{"title":"array instead of a verdict"}]'), null);
});

test("extractJsonObject returns null when no object can be recovered", () => {
  assert.equal(extractJsonObject(null), null);
  assert.equal(extractJsonObject(42), null);
  assert.equal(extractJsonObject(""), null);
  assert.equal(extractJsonObject("no json here"), null);
  assert.equal(extractJsonObject("{unclosed"), null);
});

test("the model sees only a bounded current card, never its ID, notes or an unrelated card collection", () => {
  const card = {id:"board-id",title:"Current task",status:"in_progress",notes:"private-owner-notes"};
  const text = buildUserText("digest-body",card);
  assert.match(text,/digest-body/); assert.match(text,/Current task/); assert.match(text,/in_progress/);
  assert.doesNotMatch(text,/board-id|private-owner-notes/);
  for (const absent of [null,[card],{...card,archived:true}]) assert.doesNotMatch(buildUserText("d",absent),/Current task/);
});

/* ------------------------------------------------------------------ */
/* Native transport                                                    */
/* ------------------------------------------------------------------ */

test("analyze streams through ctx.llm, maps usage and never sends sessionId", async () => {
  const host = fakeHost({ scripts: [okChunks()] });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(5);
  const result = await analyzer.analyze({ ...ROUTE, digest: "会话内容", existingTasks: [] });
  assert.equal(result.ok, true);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.model, ROUTE.model);
  assert.equal(result.provider, ROUTE.provider);
  assert.deepEqual(result.usage, { promptTokens: 1200, completionTokens: 300, totalTokens: 1500 });
  assert.equal(host.calls.length, 1);
  const options = host.calls[0];
  assert.equal(options.provider, ROUTE.provider);
  assert.equal(options.model, ROUTE.model);
  assert.equal("sessionId" in options, false);
  assert.equal("response_format" in options, false);
  assert.equal("purpose" in options, false);
  assert.ok(options.system.length > 0);
  assert.deepEqual(options.messages[0].role, "user");
  assert.match(options.messages[0].content[0].text, /会话内容/);
});

test("analyze derives totalTokens from cache-aware usage when total is absent", async () => {
  const host = fakeHost({
    scripts: [
      okChunks(OK_TASK, { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 500, cacheWriteTokens: 50, totalTokens: null }),
      // An explicit total always wins over the derivation.
      okChunks(OK_TASK, { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 500, totalTokens: 999 }),
    ],
  });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(5);
  const derived = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(derived.ok, true);
  assert.deepEqual(derived.usage, { promptTokens: 1000, completionTokens: 100, totalTokens: 1650 });
  const explicit = await analyzer.analyze({ ...ROUTE, digest: "y", existingTasks: [] });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.usage.totalTokens, 999);
});

test("analyze refuses to run without the native llm service", async () => {
  const analyzer = createLlmAnalyzer({ ctx: { logger: { info() {}, warn() {} } } });
  assert.equal(analyzer.hasService(), false);
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(result.ok, false);
  assert.equal(result.code, "llm-unavailable");
});

test("analyze enforces the per-scan call budget", async () => {
  const host = fakeHost({ scripts: [okChunks(), okChunks()] });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(1);
  assert.equal((await analyzer.analyze({ ...ROUTE, digest: "a", existingTasks: [] })).ok, true);
  const second = await analyzer.analyze({ ...ROUTE, digest: "b", existingTasks: [] });
  assert.equal(second.ok, false);
  assert.equal(second.code, "budget");
  assert.equal(host.calls.length, 1);
  assert.equal(analyzer.getBudget().calls, 1);
});

test("analyze repairs malformed JSON by re-asking with a correction message", async () => {
  const host = fakeHost({
    scripts: [chunkScript({ type: "text-delta", index: 0, text: "not json" }, { type: "finish", reason: { kind: "stop" } }), okChunks()],
  });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(5);
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(result.ok, true);
  assert.equal(host.calls.length, 2);
  assert.deepEqual(host.calls[1].messages.map((m) => m.role), ["user", "assistant", "user"]);
  const correction = host.calls[1].messages[1];
  assert.equal(typeof correction.id, "string");
  assert.ok(correction.id);
  assert.deepEqual(correction.source, { kind: "model", ...ROUTE });
  assert.equal("sessionId" in host.calls[1], false);
  assert.equal(host.calls[1].messages[1].content[0].text, "not json");
  assert.match(host.calls[1].messages[2].content[0].text, /研判格式/);
  assert.equal(analyzer.getBudget().calls, 1);
  assert.equal(analyzer.getBudget().attempts, 2);
});

test("an empty task list requires an explicit ignore verdict", async () => {
  const host = fakeHost({ scripts: [okChunks({ tasks: [], ignore: false }), okChunks({ tasks: [], ignore: true })] });
  const result = await analyzerFor(host).analyze({ ...ROUTE, digest: "x" });
  assert.equal(result.ok, true);
  assert.equal(result.ignore, true);
  assert.equal(host.calls.length, 2);
});

test("split subjects must stay distinct when rendered, without fuzzy merging nearby goals", async () => {
  for (const pair of [
    ["Review login", "Review login"],
    ["Review login", "review   login."],
    ["检查导出", "检查\u200b导出。"],
    ["Review café", "Review cafe\u0301"],
    ["A".repeat(40) + " first", "A".repeat(40) + " second"],
  ]) {
    const host = fakeHost({ scripts: [okChunks({ tasks: pair.map(title => ({ title })) })] });
    const result = await analyzerFor(host).analyze({ ...ROUTE, digest: "Review changes" });
    assert.equal(result.error, "duplicate-analysis-subject");
    assert.equal(host.calls.length, 1);
  }
  const titles = ["Verify login on desktop", "Verify login on mobile"];
  const host = fakeHost({ scripts: [okChunks({ tasks: titles.map(title => ({ title })) })] });
  const result = await analyzerFor(host).analyze({ ...ROUTE, digest: "Verify both" });
  assert.deepEqual(result.tasks.map(task => task.title), titles);
});

test("analyze retries transient provider failures and then succeeds", async () => {
  const host = fakeHost({ scripts: [errorChunks("RATE_LIMIT", { providerRetryAfterMs: 1 }), okChunks()] });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(5);
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(result.ok, true);
  assert.equal(host.calls.length, 2);
  assert.equal(analyzer.getBudget().attempts, 2);
  assert.equal(analyzer.getBudget().tokens, 1510);
});

test("analyze does not retry non-retryable auth failures", async () => {
  const host = fakeHost({ scripts: [errorChunks("AUTH")] });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(5);
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(result.ok, false);
  assert.equal(result.code, "AUTH");
  assert.equal(host.calls.length, 1);
});

test("analyze treats a stream without terminal finish as a failure and retries", async () => {
  const host = fakeHost({
    scripts: [
      chunkScript({ type: "text-delta", index: 0, text: '{"tasks":[]}' }),
      chunkScript({ type: "text-delta", index: 0, text: '{"tasks":[]}' }),
      chunkScript({ type: "text-delta", index: 0, text: '{"tasks":[]}' }),
    ],
  });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(5);
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(result.ok, false);
  assert.equal(result.code, "stream-closed");
  assert.equal(host.calls.length, 3);
});

const truncatedChunks = () => chunkScript(
  { type: "text-delta", index: 0, text: '{"tasks":[{"title":"Incomplete"}' },
  { type: "usage", usage: { totalTokens: 300 } },
  { type: "finish", reason: { kind: "max-tokens" } },
);

test("analyze reissues a truncated result as one compact task within the same budget unit", async () => {
  const expanded = { ...OK_TASK, tasks: [...OK_TASK.tasks, { title: "Extra card" }] };
  const host = fakeHost({ scripts: [truncatedChunks(), okChunks(expanded, { totalTokens: 45 })] });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(1);
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(result.ok, true);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].title, OK_TASK.tasks[0].title);
  assert.equal(host.calls.length, 2);
  for (const request of host.calls) {
    assert.match(request.system, /本轮完整待办全部完成/);
    assert.match(request.system, /不代表人工验收/);
    assert.doesNotMatch(request.system, /若最后一条助手消息表明已交付\/完成/);
  }
  assert.match(host.calls[0].system, /参考资料/);
  assert.match(host.calls[1].system, /最多一项任务/);
  assert.ok(host.calls.every(call => call.system.includes("只有确认该列表应清空时才返回空数组")));
  assert.deepEqual(host.calls[1].messages, host.calls[0].messages);
  assert.equal(host.calls[1].maxTokens, host.calls[0].maxTokens);
  assert.deepEqual(analyzer.getBudget(), { limit: 1, calls: 1, attempts: 2, tokens: 345 });
});

test("the analysis prompt distinguishes the requested work, its evidence and its measured scope", async () => {
  const host = fakeHost({ scripts: [okChunks()] });
  await analyzerFor(host).analyze({ ...ROUTE, digest: "U[8] 只讨论这两种修复思路\nORIGIN U[1] 修复登录" });
  const { system } = host.calls[0];
  assert.match(system, /U 的序号.*ORIGIN.*讨论.*不要扩写成实施/);
  assert.match(system, /只要求验证.*实际检查范围和结果/);
  assert.match(system, /写入路径不能证明已交付/);
  assert.match(system, /quote.*seq 必须是该句对应的 \[数字\].*没有编号时省略该证据/);
  assert.match(system, /已交付、已验证和仍待确认/);
  assert.match(system, /current.*覆盖整项委托.*完整计数.*progress/);
  assert.match(system, /older.*partial.*省略进度.*不得写 100/);
  assert.match(system, /不要把待办摘录当作全部子任务/);
  assert.doesNotMatch(system, /"progress"\s*:\s*0|正常结束且完成→done/);
});

test("compact retry and JSON correction keep the original evidence boundaries in both languages", async () => {
  const digest = [
    "end:completed[14]",
    "U[10] Compare the proposed fixes only.",
    "ORIGIN U[2] Fix login.",
    "NODE_TEST[12] reported-pass; # pass 1; # fail 0",
    "A[13] All done.",
    "Todo: [8] older 1/1 [x] Reproduce",
  ].join("\n");
  const invalid = { ignore: false, tasks: [{ status: "done", progress: 100 }] };
  const corrected = { ignore: false, tasks: [{ title: "Compare fixes", goal: "Discuss tradeoffs", status: "in_progress" }] };
  for (const language of ["zh", "en"]) {
    const host = fakeHost({ scripts: [truncatedChunks(), okChunks(invalid), okChunks(corrected)] });
    const result = await runWithLanguage(language, () => analyzerFor(host).analyze({ ...ROUTE, digest }));
    assert.deepEqual(result.tasks, corrected.tasks);
    const [full, compact, retry] = host.calls;
    assert.equal(compact.system, retry.system);
    assert.deepEqual(retry.messages[0], full.messages[0]);
    assert.ok(retry.messages[0].content[0].text.includes(digest));
    const correction = retry.messages.at(-1).content[0].text;
    for (const { system } of [full, compact]) {
      assert.match(system, /end:completed.*goal:done/);
      assert.match(system, /ORIGIN/);
      assert.match(system, /NODE_TEST/);
      assert.match(system, language === "zh" ? /未验证.*讨论、一次成功或阶段完成都不能推算整体进度/ : /unverified.*discussion.*single success.*completed phase/i);
      if (language === "en") assert.doesNotMatch(system, /\p{Script=Han}/u);
    }
    assert.match(correction, language === "zh" ? /原始会话摘要.*不能把上次输出当作证据/ : /original session digest.*never treat the previous response as evidence/i);
    assert.match(correction, /tasks.*ignore.*title.*evidence.*seq/);
  }
});

test("analyze rejects a second truncated result", async () => {
  const host = fakeHost({ scripts: [truncatedChunks(), truncatedChunks()] });
  const analyzer = analyzerFor(host);
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(result.ok, false);
  assert.equal(result.code, "truncated");
  assert.equal(host.calls.length, 2);
});

test("analyze stops immediately when the scan is aborted", async () => {
  const host = fakeHost({ scripts: [okChunks()] });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(5);
  const controller = new AbortController();
  controller.abort();
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [], signal: controller.signal });
  assert.equal(result.ok, false);
  assert.equal(result.code, "aborted");
});

test("prepareCall path picks the least reasoning effort and a bounded output cap", async () => {
  const seen = [];
  const prepare = async (config, _signal, configure) => {
    const modelInfo = { reasoning: { efforts: [{ id: "low" }, { id: "high" }] }, defaultMaxTokens: 2048 };
    const resolved = configure({ ...config }, modelInfo);
    return {
      config: { ...config, ...resolved },
      retryPolicy: {},
      adapterDefaults: {},
      stream(options) {
        seen.push(options);
        return (async function* replay() {
          yield* okChunks();
        })();
      },
    };
  };
  const host = fakeHost({ scripts: [], prepare });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(5);
  const result = await analyzer.analyze({ ...ROUTE, digest: "x", existingTasks: [] });
  assert.equal(result.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].reasoningEffort, "low");
  assert.equal(seen[0].maxTokens, 2048);
});

test("polish returns polished text and counts against the same budget", async () => {
  const host = fakeHost({ scripts: [chunkScript({ type: "text-delta", index: 0, text: "润色后的提示词" }, { type: "finish", reason: { kind: "stop" } })] });
  const analyzer = analyzerFor(host);
  analyzer.resetBudget(1);
  const result = await analyzer.polish({ ...ROUTE, prompt: "继续修复登录" });
  assert.equal(result.ok, true);
  assert.equal(result.prompt, "润色后的提示词");
  const second = await analyzer.polish({ ...ROUTE, prompt: "再润色一次" });
  assert.equal(second.ok, false);
  assert.equal(second.code, "budget");
});

test("extractJsonObject skips leading unrelated JSON and stray brackets", () => {
  const raw = 'note: [see {"hint": 1}] final answer:\n{"ignore": false, "tasks": [{"title": "Real"}]}';
  const picked = extractJsonObject(raw, (obj) => Array.isArray(obj.tasks));
  assert.deepEqual(picked, { ignore: false, tasks: [{ title: "Real" }] });
});

test("stream accounting combines partial finish usage with the last counters without billing twice", async () => {
  const { streamOnce } = await import("../server/native-llm.mjs");
  const stream = async function* () {
    yield { type:"text-delta", text:"ready" };
    yield { type:"usage", usage:{ inputTokens:15, cacheReadTokens:2 } };
    yield { type:"finish", reason:{kind:"stop"}, usage:{ inputTokens:15, outputTokens:7 } };
  };
  const result = await streamOnce({llm:{stream}});
  assert.deepEqual(result.usage, {promptTokens:15,completionTokens:7,totalTokens:24});
});
test("do not merge a model's echoed schema, fabricated completion or spend another attempt on it", async () => {
  for (const partial of [
    { goal: "≤100字", tags: ["≤4个"], subtasks: [{ text: "确认图片尺寸", done: true }] },
    { goal: "<=100 characters, goal/definition of done" },
    { title: "brief title", goal: "short goal" },
    { evidence: [{ kind: "user|assistant|todo|tool|artifact|error|deliverable", seq: 0 }] },
  ]) {
    const host = fakeHost({ scripts: [okChunks({ tasks: [{ title: "海报", ...partial }] }), okChunks()] });
    const result = await analyzerFor(host).analyze({ ...ROUTE, digest: "尚未核对尺寸" });
    assert.equal(result.ok, false);
    assert.equal(result.error, "analysis-template-echo");
    assert.equal(host.calls.length, 1);
  }
  const host = fakeHost({ scripts: [okChunks({ tasks: [{ title: "校对海报", goal: "介绍控制在≤100字" }] })] });
  assert.equal((await analyzerFor(host).analyze({ ...ROUTE, digest: "校对海报" })).ok, true);
});
