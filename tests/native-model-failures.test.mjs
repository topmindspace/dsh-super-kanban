import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as native from "../server/native-llm.mjs";
import { createQuickChat } from "../server/quick-chat.mjs";
import { classifyError } from "../server/http.mjs";
import { runWithLanguage } from "../server/i18n.mjs";
import { createKanbanService } from "../server/service.mjs";
import { createEmptyState, createStore } from "../server/store.mjs";
import { cardFixture } from "./helpers/card-write-fixture.mjs";

const route = { provider: "fixture", model: "fixture-model" };
const options = { ...route, system: "offline", messages: [] };
const privateDetail = "private fixture credential or prompt";
async function* success() {
  yield { type: "text-delta", text: "fixture answer" }; yield { type: "finish", reason: { kind: "stop" } };
}

test("a host prepare refusal or invalid/wrong-route handle never dispatches through a replacement adapter", async () => {
  let plain = 0, bound = 0;
  const stream = () => { bound++; return success(); };
  for (const [make, code] of [
    [() => { throw Object.assign(new Error(privateDetail), { code: "MISSING_CREDENTIAL" }); }, "MISSING_CREDENTIAL"],
    [() => { throw new Error(privateDetail); }, "prepare-failed"],
    [() => null, "INVALID_PREPARED_CALL"],
    [() => ({ config: route }), "INVALID_PREPARED_CALL"],
    [() => ({ config: { ...route, model: "unexpected" }, stream }), "INVALID_PREPARED_CALL"],
    [() => ({ config: { ...route, provider: "unexpected" }, stream }), "INVALID_PREPARED_CALL"],
    [() => ({ stream }), "INVALID_PREPARED_CALL"],
  ]) {
    let prepared = 0;
    const llm = { prepareCall: async () => { prepared++; return make(); }, stream: () => { plain++; return success(); } };
    const outcome = await native.streamOnce({ llm, ...options });
    assert.equal(outcome.ok, false); assert.equal(outcome.code, code); assert.equal(prepared, 1);
    assert.doesNotMatch(JSON.stringify(outcome), /private fixture/);
  }
  const malformed = { prepareCall: {}, stream: () => { plain++; return success(); } };
  assert.equal((await native.streamOnce({ llm: malformed, ...options })).code, "INVALID_PREPARED_CALL");
  assert.equal(plain, 0); assert.equal(bound, 0);
});

test("only a host without prepareCall uses its plain stream; a registered call dispatches only its bound stream", async () => {
  let plain = 0, bound = 0;
  const legacy = { stream: () => { plain++; return success(); } };
  const current = { ...legacy, async prepareCall(config, _signal, configure) {
    const controls = configure({}, { defaultMaxTokens: 64, reasoning: { efforts: [{ id: "low" }, { id: "high" }] } });
    return { config: { ...config, ...controls }, stream(options) {
      assert.equal(options.maxTokens, 64); assert.equal(options.reasoningEffort, "low"); bound++; return success();
    } };
  } };
  for (const llm of [legacy, current]) assert.equal((await native.streamOnce({ llm, ...options })).text, "fixture answer");
  assert.equal(plain, 1); assert.equal(bound, 1);
});

test("thrown and terminal DSH failures retain safe typed codes, never raw vendor content or unknown identifiers", async () => {
  for (const [delivery, raw, code] of [
    ["throw", "ACCOUNT_TOKEN_INVALID", "ACCOUNT_TOKEN_INVALID"], ["finish", "ACCOUNT_TOKEN_INVALID", "ACCOUNT_TOKEN_INVALID"],
    ["throw", "CONTEXT_WINDOW_EXCEEDED", "CONTEXT_WINDOW_EXCEEDED"], ["finish", "CONTEXT_WINDOW_EXCEEDED", "CONTEXT_WINDOW_EXCEEDED"],
    ["throw", privateDetail, "llm-failed"], ["finish", privateDetail, "provider-failed"],
  ]) {
    const failure = { code: raw, message: privateDetail, providerRetryAfterMs: 51 };
    const llm = { async *stream() {
      if (delivery === "throw") throw Object.assign(new Error(privateDetail), { failure });
      yield { type: "finish", reason: { kind: "error", failure } };
    } };
    const result = await native.streamOnce({ llm, ...options });
    assert.equal(result.code, code); assert.doesNotMatch(JSON.stringify(result), /private fixture/);
    if (raw !== privateDetail) { assert.equal(result.providerCode, raw); assert.equal(result.retryAfterMs, 51); }
  }
});

function chatExchange(handle, body, language) {
  const req = Object.assign(new EventEmitter(), { headers: { "content-type": "application/json", "x-super-kanban-locale": language } });
  let status, text = "";
  const res = Object.assign(new EventEmitter(), {
    writeHead(code) { status = code; this.headersSent = true; },
    write(frame) { text += frame; return true; },
    end(last) { if (last) text += last; this.writableEnded = true; },
  });
  const running = handle(req, res);
  req.emit("data", Buffer.from(JSON.stringify({ mode: "ask", input: "offline fixture question", ...body }))); req.emit("end");
  return running.then(() => ({ status, text, frames: text.trim().split("\n").map(JSON.parse) }));
}

test("quick chat gives localized recovery for real DSH account/credential/quota/model/context codes, never raw diagnostics", async () => {
  let code = "";
  const llm = { async *stream() { yield { type: "finish", reason: { kind: "error", failure: { code, message: privateDetail } } }; } };
  const chat = createQuickChat({ llmService: () => llm, resolveAiRoute: () => ({ ok: true, ...route }) });
  for (const [reason, kind, zh, en] of [
    ["MISSING_CREDENTIAL", "credential", /凭证/, /credentials/i],
    ["INVALID_CREDENTIAL", "credential", /凭证/, /credentials/i],
    ["ACCOUNT_SIGN_IN_REQUIRED", "sign-in", /登录/, /sign in/i],
    ["ACCOUNT_TOKEN_INVALID", "sign-in", /登录/, /sign in/i],
    ["ACCOUNT_QUOTA", "quota", /提供方.*额度/, /provider.*quota/i],
    ["QUOTA", "quota", /提供方.*额度/, /provider.*quota/i],
    ["HTTP_401", "credential", /凭证/, /credentials/i],
    ["HTTP_403", "credential", /凭证/, /credentials/i],
    ["HTTP_402", "quota", /提供方.*额度/, /provider.*quota/i],
    ["HTTP_429", "rate-limit", /限流/, /rate.limit/i],
    ["RATE_LIMIT", "rate-limit", /限流/, /rate.limit/i],
    ["CONTEXT_WINDOW_EXCEEDED", "context", /上下文过长/, /context is too long/i],
    ["UNKNOWN_MODEL", "model", /重新选择模型/, /another model/i],
    ["CLIENT_UPGRADE_REQUIRED", "upgrade", /升级/, /update DSH/i],
  ]) {
    code = reason;
    assert.equal(native.modelFailureKind(code), kind);
    for (const [language, pattern] of [["zh", zh], ["en", en]]) {
      const out = await runWithLanguage(language, () => chatExchange((req, res) => chat.handle(req, res), {}, language));
      assert.equal(out.status, 200); assert.match(out.frames.at(-1).message, pattern);
      assert.doesNotMatch(out.text, /private fixture|api[_-]?key:|Bearer /i);
    }
  }
  assert.equal(native.modelFailureKind("HTTP_401 somestring"), "other");
  chat.stop();
});

test("actual board chat endpoint blocks a changed recipient with a distinct 409 before any provider gets the question or attachment", async t => {
  let calls = 0, service;
  const llm = { listProviders: () => [{ id: route.provider }], stream() { calls++; return success(); } };
  const ctx = { logger: { warn() {}, info() {} }, get: name => name === "llm" ? llm
    : name === "agentDefaultModel" ? { currentSelection: () => route } : undefined };
  const fixture = cardFixture({ createEmptyState, createStore, createKanbanService: () => (service = createKanbanService({ ctx })) }, 0);
  t.after(() => fixture.dispose());
  const post = (body, language) => chatExchange((req, res) => service.handle(req, res,
    { route: "/chat", url: new URL("http://fixture.invalid/chat"), method: "POST" }), body, language);
  for (const [language, msg] of [["en", /nothing was sent/i], ["zh", /未发送/]]) {
    const { status, frames } = await post({ expectedRoute: { ...route, provider: "shown-provider" }, reference: { title: "card", text: privateDetail } }, language);
    assert.equal(status, 409); assert.equal(frames[0].error, "route-changed"); assert.match(frames[0].message, msg);
    assert.equal(calls, 0); assert.doesNotMatch(JSON.stringify(frames), /private fixture/);
  }
  assert.equal(classifyError({ code: "busy" }), 409);
  assert.equal((await post({ expectedRoute: route }, "en")).frames.at(-1).type, "done");
  assert.equal(calls, 1);
});
