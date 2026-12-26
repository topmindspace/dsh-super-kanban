import test from "node:test";
import assert from "node:assert/strict";
import { buildDigest } from "../server/sessions.mjs";
import { buildUserText, createLlmAnalyzer } from "../server/analyzer-llm.mjs";
import { trustedAnalysis } from "../server/analyzer-rules.mjs";
import { analysisText } from "../server/analysis-text.mjs";

test("an unhandled native error cannot be downgraded by a model verdict or an omitted status", () => {
  const rule = { status: "blocked", reason: "last turn failed", progress: 25 };
  const options = { engine: "llm", rules: { tasks: [rule] }, context: { sessionContext: { lastTurnEnd: "error" } } };
  for (const status of ["in_progress", "backlog", "done", undefined]) {
    const verdict = trustedAnalysis({ status, progress: 100, supplied: { status: !!status, priority: false } }, options);
    assert.equal(verdict.status, "blocked");
    assert.equal(verdict.progress, 25);
    assert.equal(verdict.supplied.status, true);
    assert.equal(verdict.supplied.priority, false);
    assert.equal(verdict.completionBasis, null);
  }
  rule.status = "in_progress";
  rule.pendingUserSeq = 12;
  assert.equal(trustedAnalysis({ status: "done" }, options).status, "in_progress");
});

test("automatic context masks common credentials before excerpting, including the bound card and correction turn", async () => {
  const marker = "synthetic-value-only";
  const user = 'Check login API_KEY="' + marker + '" then test the redirect';
  const parsed = { title: "Verify password=" + marker, users: [{ seq: 2, text: user }],
    assistants: [{ seq: 3, text: "Authorization: Bearer " + marker }],
    todoSnapshots: [{ seq: 4, todos: [{ content: "rotate token=" + marker, status: "pending" }] }],
    toolCalls: [], toolResults: [], deliverables: [], session: {} };
  const digest = buildDigest(parsed);
  assert.match(digest, /test the redirect/);
  assert.doesNotMatch(digest, /synthetic/);
  assert.ok(Buffer.byteLength(digest) <= 1500);
  assert.equal(parsed.users[0].text, user);
  const boundTask = { title: "Fix https://user:" + marker + "@host.invalid", status: "blocked" };
  assert.doesNotMatch(buildUserText(digest, boundTask), /synthetic/);
  assert.doesNotMatch(analysisText('{"access_token":"' + marker + '"}'), /synthetic/);
  for (const text of [
    JSON.stringify({ db_password: 'pre"' + marker }),
    ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ") + "\n" + marker,
    "Authorization: Basic " + marker,
    "run --token " + marker + " --verbose",
    'run --client-secret="value ' + marker + '"',
    JSON.stringify({ accessToken: marker, refreshToken: marker, clientSecret: marker }),
    "OPENAI_API_KEY='" + marker,
    "https://user:prefix:" + marker + "@host.invalid",
  ]) {
    const masked = analysisText(text);
    assert.doesNotMatch(masked, /synthetic/);
    assert.equal(analysisText(masked), masked);
  }
  assert.match(analysisText("Review token usage and authentication"), /token usage and authentication/);
  const requests = [];
  const llm = { async *stream({ messages }) {
    requests.push(messages);
    yield { type: "text-delta", text: requests.length === 1 ? "password=" + marker : '{"tasks":[{"title":"Check login"}]}' };
    yield { type: "finish", reason: { kind: "stop" } };
  } };
  const analyzer = createLlmAnalyzer({ ctx: { get: () => llm } });
  const result = await analyzer.analyze({ provider: "sample", model: "local", digest, boundTask });
  assert.equal(requests.length, 2);
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(requests), /synthetic/);
});

test("automatic summaries protect compound credential names without dropping the task", () => {
  for (const key of ["appSecret", "privateKey", "private_key", "dbPassword", "userPassword", "WebhookSecret",
    "botToken", "secretKey", "私钥", "凭证", "client-private-key", "workspace.secret_key"]) {
    const source = JSON.stringify({ [key]: "synthetic-credential" });
    for (const item of [source, JSON.stringify({ payload: source }), key + ": synthetic-credential"]) {
      const text = "Verify the size. " + item;
      const digest = buildDigest({ users: [{ seq: 1, text }], session: {} });
      const request = buildUserText(digest, { title: item, status: "blocked" });
      assert.doesNotMatch(request, /synthetic-credential/, key);
      assert.match(request, /Verify the size/);
    }
  }
  assert.equal(analysisText('run --app-secret "hidden value" --private-key demo'), "run --app-secret […] --private-key […]");
  const context = "tokenCount=3 privateKeyFile=docs/demo.md secretRotation: pending";
  assert.equal(analysisText(context), context);
});

test("automatic excerpts mask multi-part headers, embedded credentials and signed URLs before clipping", () => {
  const marker = "synthetic-value-only";
  for (const input of [
    "Authorization: token " + marker,
    "Proxy-Authorization: ApiKey " + marker,
    "curl -H 'Cookie: sid=" + marker + "; csrf=" + marker + "'",
    'curl --cookie "sid=' + marker + '; csrf=' + marker + '"',
    "run --auth-token " + marker,
    'curl --user "sample:prefix ' + marker + '" https://example.org',
    "curl -u sample:" + marker + " https://example.org",
    'Authorization: Digest username="sample", response="' + marker + '"',
    "密码：" + marker,
    "登录令牌 = " + marker,
    "API Key: " + marker,
    JSON.stringify({ apiToken: marker, accessKeyId: marker, secretAccessKey: marker }),
    "db_password:\n  " + marker,
    'Set-Cookie: auth="' + marker + '"; HttpOnly',
    JSON.stringify({ Cookie: "sid=" + marker + "; csrf=" + marker }),
    JSON.stringify({ payload: JSON.stringify({ apiKey: 'pre"' + marker, password: marker }) }),
    "https://" + marker + "@example.org/repo",
    "postgresql://reader:" + marker + "@example.org/db",
    "https://reader:s@#" + marker + "@example.org/repo",
    "https://example.org/object?X-Amz-Credential=" + marker + "&X-Amz-Signature=" + marker,
    "https://example.org/object?sig=" + marker + "&next=ok",
  ]) {
    const text = input + "\nVerify the redirect";
    const masked = analysisText(text);
    assert.doesNotMatch(masked, /synthetic/);
    assert.match(masked, /Verify the redirect/);
    assert.equal(analysisText(masked), masked);
    const digest = buildDigest({ users: [{ seq: 1, text }], session: {} });
    assert.doesNotMatch(buildUserText(digest), /synthetic/);
  }
  const ordinary = "Review cookie handling and token usage at https://example.org/search?q=a@b";
  assert.equal(analysisText(ordinary), ordinary);
});

test("a silent model cannot keep superseded automatic completion or replace human acceptance", () => {
  const rule = { status: "in_progress", progress: 50, reason: "one remaining", completionBasis: null };
  const options = { engine: "llm", rules: { tasks: [rule] } };
  const suggestion = { status: "in_progress", progress: 100, supplied: { status: false, progress: true } };
  for (const completionBasis of ["session_todos", "session_goal", "user"]) {
    const previous = { status: "done", completionBasis };
    const current = trustedAnalysis(suggestion, options, previous);
    if (completionBasis === "user") {
      assert.equal(current.status, "done");
      assert.equal(current.completionBasis, "user");
    } else {
      assert.equal(current.status, "in_progress");
      assert.equal(current.completionBasis, null);
      assert.equal(current.progress, 50);
    }
  }
});
