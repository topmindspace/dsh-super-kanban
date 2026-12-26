import assert from "node:assert/strict";
import english from "../../locales/en.mjs";

// A read-only board projection plus intercepted explicit review receipts. No real session/model is used.
export async function verifyAssessmentTrace(page, url, language) {
  const t = key => language === "en" ? english[key] : key;
  const button = (scope, key) => scope.getByRole("button", { name:t(key), exact:true });
  const base = await (await page.request.get(url + "/super-kanban/api/state")).json();
  const now = Date.now(), stamp = offset => new Date(now + offset).toISOString();
  const common = { ...base.tasks[0], origin:"manual", status:"backlog", attention:null, artifacts:[],
    updatedAt:stamp(0), createdAt:stamp(-4000), sessions:[], primarySessionId:null, history:[] };
  const card = { ...common, id:"card-native", title:"Launch check", creationSource:"manual",
    primarySessionId:"local-session", sessions:[{ id:"local-session", title:"Synthetic discussion" }],
    ai:{ engine:"llm", model:"Offline sample", analyzedAt:stamp(-1600), reason:"Saved assessment only", confidence:null },
    history:[
      { kind:"create", by:"user", at:stamp(-3000), note:"Created from the board" },
      { kind:"progress", by:"ai", at:stamp(-2600), to:25, note:"Older automated progress" },
      { kind:"ai", by:"ai", engine:"llm", at:stamp(-1600), note:"Model checked delivery" },
      { kind:"ai", by:"ai", engine:"rules", at:stamp(-1100), note:"Local check updated progress" },
    ] };
  const older = { ...common, id:"card-unknown", title:"Older linked import",
    externalRefs:[{tool:"opencode",nativeId:"sample-link",title:"Source discussion",directory:"/demo",at:now}] };
  const tool = { ...common, id:"card-source", title:"Authorized tool import", creationSource:"local-tool" };
  const legacy = { ...common, id:"card-legacy", title:"Older DSH card", origin:"auto+edited", ai:{engine:"llm"} };
  const tasks = [card, older, tool, legacy];
  await page.route(/\/super-kanban\/api\/state(?:\?.*)?$/, route => route.fulfill({json:{...base,tasks}}));
  const gate = Promise.withResolvers(), late = Promise.withResolvers(), sent = [];
  const note = language === "en" ? "Daily AI budget reached; local rules were used." : "今日 AI 预算已用完，已用本地规则重判。";
  const skipped = language === "en" ? "No unique result for this split card." : "没有与此拆分卡唯一对应的结果。";
  const ignore = language === "en" ? "No new card needed." : "没有需要新建的任务。";
  const failed = language === "en" ? "Source read paused" : "来源暂时不能读取";
  const oldReceipt = "Late receipt for the previous card";
  await page.route("**/super-kanban/api/command", async route => {
    const cmd = route.request().postDataJSON();
    if (cmd.op !== "task.analyze") return route.continue();
    sent.push(cmd.payload);
    const n = sent.length;
    if (n === 1) await gate.promise;
    if (n === 5) await late.promise;
    if (n === 4) return route.fulfill({ status:503, json:{ok:false,error:"session-read-busy",message:failed} });
    const data = n === 1 ? { engine:"rules", message:note, tokens:0 } :
      n === 2 ? { engine:"llm", unchanged:true, message:skipped, tokens:17 } :
      n === 3 ? { engine:"rules", ignored:true, message:ignore } : { engine:"llm", message:oldReceipt };
    return route.fulfill({ json:{ok:true,data:{...data,task:card}} });
  });
  const root = page.locator('[data-super-kanban="page"]'), drawer = page.locator(".sk-drawer");
  const trace = drawer.locator(".sk-task-trace"), receipt = trace.getByRole("status");
  const value = key => trace.locator("dt").filter({hasText:t(key)}).locator("xpath=following-sibling::dd[1]");
  const open = async id => { await root.locator('.sk-card[data-task-id="' + id + '"] .sk-card-open').press("Enter"); await drawer.waitFor(); };
  const close = async () => { await button(drawer,"关闭任务详情").press("Enter"); await drawer.waitFor({state:"hidden"}); };
  const expand = async () => { await trace.locator(":scope > summary").focus(); await page.keyboard.press("Enter"); await trace.locator("dl").waitFor(); };
  const done = page.waitForResponse.bind(page);
  const waitReview = () => done(r => r.url().endsWith("/api/command") && r.request().postDataJSON()?.op === "task.analyze");
  const run = button(trace,"重新分析");
  const assertText = async (loc, expected) => { await loc.getByText(expected,{exact:true}).waitFor(); };
  try {
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.setViewportSize({width:language === "en" ? 320 : 1320,height:800});
    await page.goto(url + "/?lang=" + language);
    await open(card.id); assert.equal(await trace.evaluate(el=>el.open),false);
    await expand();
    assert.equal(await value("建卡方式").innerText(), t("手动建卡"));
    assert.ok((await value("最近保存的分析").innerText()).includes("Offline sample"));
    assert.doesNotMatch(await value("最近保存的分析").innerText(),/0%/,"a missing confidence is not zero");
    assert.equal(await value("人工验收").innerText(), t("无人工验收记录"));
    assert.equal(await trace.locator(".sk-trace-log li").count(),3);
    await assertText(trace.locator("li").filter({hasText:"Local check updated progress"}), "Local check updated progress");
    assert.ok((await trace.locator("li").filter({hasText:"Local check updated progress"}).innerText()).includes(t("本地规则")));
    assert.ok((await trace.locator("li").filter({hasText:"Older automated progress"}).innerText()).includes(t("看板自动维护")));
    await button(trace,"显示更多记录").press("Enter");
    assert.ok((await trace.locator("li").filter({hasText:"Created from the board"}).innerText()).includes(t("手动")));
    assert.deepEqual(sent,[],"opening a history or seeing AI provenance never runs a model");
    const first = waitReview(); await run.press("Enter"); await assertText(receipt,t("重新分析中…"));
    assert.equal(await receipt.locator(".sk-scan-spinner").evaluate(node=>getComputedStyle(node).animationName),"none");
    await run.evaluate(node=>{node.click();node.click();});
    assert.equal(await run.getAttribute("aria-disabled"),"true");
    gate.resolve(); await first; await assertText(receipt,t("本次分析完成"));
    assert.ok((await receipt.innerText()).includes(note)); assert.doesNotMatch(await receipt.innerText(),/tokens|Offline sample/);
    assert.deepEqual(sent,[{id:card.id,expectedUpdatedAt:card.updatedAt,expectedRoute:null}],
      "a rules-only review cannot silently switch to a newly configured model");
    await run.press("Enter"); await assertText(receipt,t("本次分析：卡片未变"));
    assert.ok((await receipt.innerText()).includes(skipped)); assert.ok((await receipt.innerText()).includes("17 tokens"));
    await run.press("Enter"); await receipt.getByText(ignore,{exact:true}).waitFor();
    assert.ok(!(await receipt.innerText()).includes(t("本地规则")),"an AI ignore must not be labeled a rules decision");
    await run.press("Enter"); await assertText(receipt,t("本次结果未确认"));
    assert.ok((await receipt.innerText()).includes(failed));
    assert.ok(!(await receipt.innerText()).includes("Offline sample"));
    assert.ok(await trace.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const fifth = waitReview(); await run.press("Enter"); await assertText(receipt,t("重新分析中…"));
    await close(); await open(older.id); await expand(); late.resolve(); await fifth;
    assert.equal(await value("建卡方式").innerText(),t("未记录"));
    assert.equal(await value("最近保存的分析").count(),0,"an external-only card with no saved assessment must not invent one");
    assert.equal(await receipt.innerText(),"","a receipt must never follow the reader to another card");
    assert.equal(await run.count(),0,"external references alone do not allow DSH reanalysis");
    await button(trace,"关联 DSH 会话").press("Enter");
    await drawer.locator(".sk-relation-editor[open] summary:focus").waitFor();
    await close(); await open(tool.id); await expand();
    assert.equal(await value("建卡方式").innerText(),t("本地工具自动建卡")); await close();
    await open(legacy.id); await expand();
    assert.equal(await value("建卡方式").innerText(),t("DSH 会话自动建卡"));
    assert.equal(await value("最近保存的分析").innerText(),t("AI 模型")); await close();
    const direct = root.locator('[data-sk-view="timeline"]');
    if (await direct.isVisible()) await direct.press("Enter"); else await root.getByRole("combobox",{name:t("更多视图")}).selectOption("timeline");
    const row = root.locator(".sk-timeline li").filter({hasText:"Local check updated progress"});
    await row.getByText(t("研判更新"),{exact:true}).waitFor();
    await row.getByText(t("本地规则"),{exact:true}).waitFor();
    await row.getByRole("button",{name:card.title,exact:true}).press("Enter");
    await trace.locator(":scope > summary:focus").waitFor(); assert.ok(await trace.evaluate(el=>el.open));
    assert.equal(sent.length,5,"following the review history is read-only");
  } finally { gate.resolve();late.resolve(); }
}
