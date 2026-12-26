import assert from "node:assert/strict";
import { fetchFixtureState } from "./fixture.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const root = (page) => page.locator(".sk-page").first();

// Model real DSH main/right-pane slots without opening DSH or answering any actual request.
function reviewedHost() {
  const search = new URLSearchParams(location.search);
  const side = search.get("surface") === "side", initialWidth = Number(search.get("pane") || 1320);
  const test = window.__boardChrome = { decisions: [], width: n => {
    document.querySelector("#test-pane").style.width = n + "px";
  } };
  let status = new Map([
    ["fixture-session", { pendingInteraction: { key:"synthetic-approval", kind:"approval",
      toolName:"fixture-tool", reason:"Verify only: " + "longreason".repeat(18), answerable:true, answer:value => test.decisions.push(value) } }],
    ["fixture-running", { running: true }],
  ]);
  if (search.has("replay")) {
    status.clear();
    for (const id of ["A","B"]) {
      status.set(id, {pendingInteraction:{kind:"approval",key:"imported:1",callId:"shared:1",
        toolName:"fixture-tool",reason:"Review for " + id,answerable:true,
        async answer(value) {
          test.decisions.push([id,value]);
          if (id === "A") await new Promise(resolve => { test.release = resolve; });
        } }});
    }
  }
  if (search.has("reuse")) {
    status.set("fixture-session", {pendingInteraction: {
      key: "approval:reused", kind: "approval", callId: "same", toolName: "fixture-tool", reason: "First preview",
      answerable: true, answer: value => test.decisions.push(["first", value]),
    }});
  }
  if (search.has("questions")) {
    status.clear();
    const listeners = new Set();
    let channel = "none";
    test.channel = value => { channel = value; for (const notify of listeners) notify(); };
    const app = search.get("questions") === "app";
    const question = app ? {
      id: "cua-app-access", question: "Fixture app?", detail: "Fixture scope",
      intent: { kind: "approval", subject: { name: "Fixture app" }, approve: "Allow for this session",
        reject: "Deny", remember: { approve: "Always allow", reject: "Always deny" } },
      options: ["Deny", "Always deny", "Allow for this session", "Always allow"].map(label => ({ label })),
    } : {
      id: "plan-review", question: "Fixture plan?", detail: "# Review\n\n" + "- Step\n".repeat(50) + "\nLast paragraph",
      intent: { kind: "plan-review", approve: "Approve", callId: "fixture-review" },
      options: [{label:"Keep planning"}, {label:"Approve"}],
    };
    status.set("fixture-session", { pendingInteraction: {
      sessionId: "fixture-session", key: "fixture-question", kind: app ? "question" : "plan-review", questions: [question],
      snapshot: () => ({ channel, closed: false }),
      subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify); },
      answer(value) { test.decisions.push(value); test.channel("none"); },
    } });
    if (search.has("deadlines")) {
      const base = status.get("fixture-session").pendingInteraction;
      status.clear();
      channel = "waterfall";
      const times = new Map([["B", 30000], ["C", 30000]]);
      test.holds = [];
      test.tick = (id, ms) => {
        times.set(id, ms);
        for (const notify of listeners) notify();
      };
      for (const id of ["A", "B", "C"]) {
        status.set(id, { pendingInteraction: {
          ...base, sessionId: id, questions: [{ ...question, question: "Review " + id }],
          snapshot: () => ({ channel, closed: false, autoReject: times.has(id) ? {
            remainingMs: times.get(id),
            hold() { test.holds.push(id); },
          } : undefined }),
        } });
      }
    }
  }
  window.__ModuleLoader__ = { load({ factory }) {
    const slots = new Map(), React = window.React;
    factory(() => React).apply({
      get:name => name === "locale" ? { getSnapshot:() => ({ active:document.documentElement.lang }) } : undefined,
      effect:setup => setup(), slots: {
        inject(_name, register) { const it = register(); if (it?.next) Array.from(it); },
        register({ name }, fn) { slots.set(name, fn); },
      },
    });
    const props = { useSessionStatus:select => select(status), ...(side ? { sessionId:"fixture-session",
      useTabInfo:() => ({ tab:{ visible:true } }) } : {}) };
    const mount = window.ReactDOM.createRoot(document.getElementById("root"));
    const render = () => mount.render(React.createElement("div",
      { id:"test-pane", style:{ width:initialWidth+"px", height:"100vh" } },
      slots.get(side ? "sidebar.right.pane.tab" : "main")(props)));
    test.replaceRequest = () => {
      const pending = status.get("fixture-session").pendingInteraction;
      const replacement = pending.kind === "approval"
        ? { ...pending, reason: "Second preview", answer: value => test.decisions.push(["second", value]) }
        : { ...pending, questions: [{ ...pending.questions[0], detail: "Updated scope" }] };
      status = new Map([["fixture-session", {pendingInteraction: replacement}]]);
      render();
    };
    render();
  }};
}

export async function verifyBoardChrome(page, fixture, language = "zh") {
  const en = language === "en";
  const scopeName = en ? "Filter by project or workspace" : "按项目或工作区筛选";
  const longName = (en ? "Very long project name " : "跨工作区的项目名").repeat(14);
  await page.route("**/host.js", r => r.fulfill({contentType:"text/javascript",body:"("+reviewedHost.toString()+")()"}));
  await page.route("**/super-kanban/api/state*", async r => {
    const response = await fetchFixtureState(r);
    if (response.status() !== 200) return r.fulfill({response});
    const data = await response.json();
    data.projects = data.projects.map((p,i) => i ? p : { ...p,name:longName });
    data.tasks = data.tasks.map(task => task.id === "t_extra_0" ?
      { ...task, primarySessionId: "fixture-running", externalRefs: [{ tool: "opencode", nativeId: "fixture-open", title: "Source" }] } : task);
    data.scan = { ...data.scan, state:"running", startedAt:"2030-01-01T00:00:00.000Z", mode:"incremental", total:8, processed:2 };
    return r.fulfill({response,json:data});
  });
  const ids = fixture.readState().projects.map(p => p.id);
  const navigate = async (surface, width) => {
    await page.setViewportSize({width:1440,height:870}); // the DSH side panel can be narrow inside a wide window
    await page.goto(fixture.url + "/?lang=" + language + "&surface=" + surface + "&pane=" + width);
    await root(page).locator(".sk-header-actions").waitFor();
    await page.waitForFunction(w => Number(document.querySelector(".sk-page")?.dataset.rootWidth) === w, width);
  };
  const containedControls = () => page.evaluate(() => {
    const frame = document.querySelector(".sk-page").getBoundingClientRect();
    return Array.from(document.querySelectorAll(".sk-header-actions button, .sk-slimbar button, .sk-slimbar select, .sk-approval-banner button"))
      .filter(el => { const r = el.getBoundingClientRect(); return r.width && (r.left < frame.left-1 || r.right > frame.right+1); })
      .map(el => el.textContent.trim().slice(0,32));
  });
  await navigate("main",1320);
  const banner = root(page).getByRole("region",{name:en?"Pending approval requests":"待审批权限请求"});
  await banner.waitFor(); assert.equal(await banner.count(),1);
  const scope = root(page).getByRole("combobox",{name:scopeName});
  await scope.selectOption(ids[0]); assert.equal(await scope.getAttribute("title"),longName);
  await button(root(page),en?"Expand project overview":"展开项目概览").click();
  const order = await page.evaluate(() => {
    const y = s => document.querySelector(s).getBoundingClientRect().top;
    return [".sk-header-v3",".sk-approval-banner",".sk-scan-banner",".sk-slimbar",".sk-project-fold"].map(y);
  });
  assert.deepEqual(order,[...order].sort((a,b)=>a-b),"waiting for a person outranks background work and expandable navigation");
  await banner.getByText(en?"All sessions":"全部会话",{exact:true}).waitFor();
  assert.deepEqual(await containedControls(),[], "long project names must not push primary actions off the board");
  const review = button(banner,en?"Review request":"查看请求");
  await review.focus(); await page.keyboard.press("Enter"); await page.getByRole("dialog").waitFor();
  const symmetric = async el => el.evaluate(node => {
    const css = getComputedStyle(node);
    return css.borderInlineStartWidth === css.borderInlineEndWidth &&
      css.borderInlineStartColor === css.borderInlineEndColor;
  });
  assert.ok(await symmetric(banner), "approval stays prominent by order and its visible action");
  const approval = page.getByRole("dialog").locator(".sk-approval-card").first();
  await approval.waitFor();
  assert.ok(await symmetric(approval));
  assert.ok(await approval.locator(".sk-approval-badge").innerText());

  assert.deepEqual(await page.evaluate(()=>window.__boardChrome.decisions),[],"opening details isn't approval");
  await page.keyboard.press("Escape"); await page.getByRole("dialog").waitFor({state:"hidden"});
  assert.ok(await review.evaluate(el => el === document.activeElement));
  assert.deepEqual(await page.evaluate(()=>window.__boardChrome.decisions),[]);
  const time = root(page).getByRole("combobox", { name: en ? "Task time range" : "任务时间范围" });
  await time.selectOption("all");
  const filter = button(root(page), en ? "Filter tasks" : "筛选任务");
  const tools = root(page).getByRole("group", { name: en ? "Filter by tool" : "按工具筛选" });
  assert.equal(await tools.count(), 0);
  await filter.click();
  await button(tools, "OpenCode").click();
  await button(root(page), en ? "Show running tasks only (1 items)" : "仅看运行中的任务（1 项）").click();
  await page.keyboard.press("Escape");
  assert.ok(await filter.evaluate(el => el === document.activeElement));
  assert.equal(await scope.inputValue(), ids[0]);
  assert.equal(await time.inputValue(), "all");
  assert.equal(await root(page).locator(".sk-card").count(), 1);
  const remove = button(root(page), en ? "Remove filter: Tool: OpenCode" : "移除筛选：工具：OpenCode");
  await remove.press("Enter");
  assert.equal(await remove.count(), 0);
  assert.ok(await filter.evaluate(el => el === document.activeElement));
  await button(root(page), en ? "Remove filter: Running only" : "移除筛选：仅运行中").click();

  // Imported sessions can retain the same native request and call ids. Paging
  // while A's receipt is pending must show and settle B, without touching A again.
  await page.goto(fixture.url + "/?lang=" + language + "&replay=1");
  await button(root(page),en?"Review request":"查看请求").click();
  const queue = page.getByRole("dialog"), deny = button(queue,en?"Reject":"拒绝");
  await queue.getByText("Review for A",{exact:true}).waitFor();
  await deny.click(); await page.waitForFunction(() => !!window.__boardChrome.release);
  await button(queue,en?"Next":"下一项").click();
  await queue.getByText("Review for B",{exact:true}).waitFor();
  await deny.click();
  await page.waitForFunction(() => window.__boardChrome.decisions.length === 2);
  assert.deepEqual(await page.evaluate(() => window.__boardChrome.decisions), [["A","rejected"],["B","rejected"]]);
  await page.evaluate(() => window.__boardChrome.release());
  await page.keyboard.press("Escape");

  // Same session, tool, request key and call id. Delay the second response to
  // check that the new card cannot offer a grant against the previous command.
  let previews = 0;
  const gate = Promise.withResolvers();
  await page.route("**/session/fixture-session/tool-call*", async route => {
    const number = ++previews;
    if (number > 1) await gate.promise;
    await route.fulfill({ json: { ok:true, found:true, toolCall: {
      name:"fixture-tool", callId:"same", command:"echo preview-" + number, cwd:"/demo", approvalContextComplete:true,
    } } });
  });
  await page.goto(fixture.url + "/?lang=" + language + "&reuse=1");
  await review.click();
  const allow = button(queue, en ? "Allow once" : "允许一次");
  try {
    await queue.getByText("echo preview-1", {exact:true}).waitFor();
    assert.equal(await allow.isEnabled(), true);
    await page.evaluate(() => window.__boardChrome.replaceRequest());
    await queue.getByText("Second preview", {exact:true}).waitFor();
    assert.equal(await queue.getByText("echo preview-1", {exact:true}).count(), 0);
    assert.equal(await allow.isDisabled(), true);
  } finally { gate.resolve(); }
  await queue.getByText("echo preview-2", {exact:true}).waitFor();
  await allow.click();
  assert.deepEqual(await page.evaluate(() => window.__boardChrome.decisions), [["second", "allowed-once"]]);
  await page.keyboard.press("Escape");

  // The channel can appear after the session table is published and disappear
  // without another useSessionStatus snapshot. The fixture never contacts DSH.
  for (const kind of ["plan", "app"]) {
    await page.goto(fixture.url + "/?lang=" + language + "&questions=" + kind);
    await root(page).locator(".sk-header-actions").waitFor();
    assert.equal(await banner.count(), 0);
    await page.evaluate(() => window.__boardChrome.channel("waterfall"));
    await review.click();
    if (kind === "plan") {
      const approve = button(queue, en ? "Approve plan" : "批准方案");
      assert.ok(await approve.isDisabled());
      await button(queue, en ? "Show full plan" : "展开完整方案").click();
      await queue.getByText("Last paragraph", {exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(() => window.__boardChrome.decisions), []);
      await approve.click();
    } else {
      const remember = queue.getByRole("checkbox");
      assert.equal(await remember.isChecked(), false);
      assert.ok(await button(queue, en ? "Allow for this session" : "仅本次会话允许").isVisible());
      await remember.check();
      assert.ok(await button(queue, en ? "Always allow" : "始终允许").isVisible());
      assert.deepEqual(await page.evaluate(() => window.__boardChrome.decisions), []);
      await page.evaluate(() => window.__boardChrome.replaceRequest());
      await queue.getByText("Updated scope", { exact: true }).waitFor();
      assert.equal(await remember.isChecked(), false, "a replacement request reusing the app, session and key must ask afresh");
      await remember.check();
      await page.evaluate(() => window.__boardChrome.channel("none"));
      await queue.waitFor({ state:"hidden" });
      await page.evaluate(() => window.__boardChrome.channel("waterfall"));
      await review.click();
      assert.equal(await remember.isChecked(), false, "a withdrawn request cannot leave a persistent grant selected");
      await remember.check();
      await button(queue, en ? "Always deny" : "始终拒绝").click();
    }
    await queue.waitFor({ state:"hidden" });
    assert.deepEqual(await page.evaluate(() => window.__boardChrome.decisions), [{ answers: [{
      id: kind === "plan" ? "plan-review" : "cua-app-access", selected: [kind === "plan" ? "Approve" : "Always deny"],
    }] }]);
  }

  // Reviewing a timed request is independent of the host acknowledging it.
  // Only explicit selection should affect a new request, even with pager focus.
  await page.goto(fixture.url + "/?lang=" + language + "&questions=app&deadlines=1");
  const held = () => page.evaluate(() => [...new Set(window.__boardChrome.holds)]);
  await review.waitFor();
  assert.deepEqual(await held(), []);
  await review.press("Enter");
  await queue.getByText("Review A", { exact: true }).waitFor();
  await page.evaluate(() => window.__boardChrome.tick("A", 21500));
  const countdown = seconds => button(queue, (en ? "Reject" : "拒绝") + " (" + seconds + "s)");
  await countdown(22).waitFor();
  await page.waitForFunction(() => window.__boardChrome.holds.includes("A"));
  assert.deepEqual(await held(), ["A"]);
  await page.evaluate(() => window.__boardChrome.tick("A", 20100));
  await countdown(21).waitFor();
  const previous = button(queue, en ? "Previous" : "上一项");
  const next = button(queue, en ? "Next" : "下一项");
  await next.press("Enter");
  await queue.getByText("Review B", { exact: true }).waitFor();
  assert.deepEqual(await held(), ["A", "B"]);
  await previous.press("Enter");
  await previous.press("Enter");
  await queue.getByText("Review C", { exact: true }).waitFor();
  assert.deepEqual(await held(), ["A", "B", "C"]);
  await page.keyboard.press("Escape");
  await queue.waitFor({ state:"hidden" });
  assert.deepEqual(await page.evaluate(() => window.__boardChrome.decisions), []);

  for (const [surface,pane] of [["main",320],["side",320],["side",405]]) {
    await navigate(surface,pane);
    assert.equal(await root(page).getAttribute("data-surface"),surface==="main"?"page":"side");
    await scope.selectOption(ids[0]); assert.equal(await scope.getAttribute("title"),longName);
    const more = root(page).getByRole("combobox",{name:en?"More views":"更多视图"});
    assert.deepEqual(await containedControls(),[],surface+" "+pane+" must expose all existing controls, not clip the last view");
    for (const value of ["artifacts","timeline","list"]) {
      await more.selectOption(value); assert.equal(await more.inputValue(),value);
      assert.deepEqual(await containedControls(),[],surface+" "+pane+" must fit a longer selected view label");
    }
    await more.focus(); assert.ok(await more.evaluate(el => el === document.activeElement));
    await button(root(page),en?"Tasks":"任务").click();
    assert.deepEqual(await page.evaluate(()=>window.__boardChrome.decisions),[]);
  }
}
