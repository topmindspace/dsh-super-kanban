import assert from "node:assert/strict";
import en from "../../locales/en.mjs";
import { overlayHost } from "./r42-side-overlays.mjs";

// Entirely synthetic; six newer linked sessions must not hide an actionable seventh.
export function projectOverviewCase(language) {
  const t = (key, ...args) => (language === "en" ? en[key] : key).replace(/\{(\d+)\}/g, (_, i) => args[i]);
  const btn = (root, key, ...args) => root.getByRole("button", { name:t(key, ...args), exact:true });
  const at = Date.now();
  return { options:{ extraTasks:1, readSyntheticSource: async ({tool,directory,matchOnly,matchDirectories}) =>
    matchOnly ? { matched:false } : matchDirectories ? {directories:[]} : {more:false, rows:Array.from({length:8},(_,i) => ({
      tool,directory,nativeId:"note-"+i,title:"Session "+i,at:at-i,
    }))} }, verify:async (page, url, fixture) => {
    const cmd = async (op,payload) => {
      const r = await page.request.post(url+"/super-kanban/api/command",{headers:{Origin:url},data:{op,payload}});
      assert.ok(r.ok(),await r.text()); return (await r.json()).data;
    };
    const {projects:[project],localSources:[key]}=fixture.readState();
    for(let i=0;i<6;i++) {
      const view=await cmd("source.preview",key);
      await cmd("source.apply",{action:"link",id:"t_delivery",token:view.token,nativeId:"note-"+i});
    }
    const old=await cmd("source.activity",{scope:key.scope});
    assert.deepEqual(old.rows.map(r=>r.nativeId),Array.from({length:6},(_,i)=>"note-"+i));
    assert.equal(old.joinableOnly,undefined);
    const fresh=await cmd("source.activity",{scope:key.scope,joinableOnly:true});
    assert.equal(fresh.joinableOnly,true); assert.deepEqual(fresh.rows.map(r=>r.nativeId),["note-6","note-7"]);
    await page.route("**/host.js",r=>r.fulfill({contentType:"text/javascript",body:"("+overlayHost.toString()+")()"}));
    const commands=[]; page.on("request",r=>{ if(r.method()==="POST" && r.url().endsWith("/super-kanban/api/command")) commands.push(r.postDataJSON()); });
    await page.goto(url+"/?surface=page&lang="+language);
    const scope=page.getByRole("combobox",{name:t("按项目或工作区筛选"),exact:true});
    await scope.selectOption(project.id);
    const root=page.locator(".sk-page"), fold=root.locator(".sk-project-strip-meta"), overview=root.locator(".sk-project-overview"), feed=root.locator(".sk-project-activity");
    assert.equal(await fold.getAttribute("aria-expanded"),"false");
    assert.equal(commands.filter(c=>["source.activity","source.suggest"].includes(c.op)).length,0,"a folded project does not read discovery indexes");
    const search=root.getByRole("textbox",{name:t("搜索任务、会话或标签"),exact:true});
    await search.fill("示例待办");
    await fold.getByText(t("总计 {0} 项未完成 · {1} 项完成",2,0),{exact:true}).waitFor();
    await fold.getByText(t("筛选内 {0} 项未归档任务",1),{exact:true}).waitFor();
    await fold.press("Enter"); await feed.getByText("Session 6",{exact:true}).waitFor();
    assert.equal(await feed.locator("li").count(),2);
    // Keep the project total above, but only recommend an action in scope.
    assert.doesNotMatch(await overview.innerText(), /验证交付/);
    assert.equal(await overview.getByRole("button").count(),0);
    await search.fill("验证交付");
    await overview.locator(".sk-overview-next").waitFor();
    assert.equal(await overview.getByRole("button").count(),1);
    assert.match(await overview.innerText(),/验证交付/);
    assert.doesNotMatch(await overview.innerText(),/示例待办|Session [0-5]|暂无研判结果|No assessment yet/);
    assert.ok(!(await overview.getByRole("button").innerText()).includes("Session 0"));
    await overview.getByRole("button").press("Enter");
    await page.locator(".sk-drawer").getByRole("heading",{name:"验证交付",exact:true}).waitFor();
    await page.keyboard.press("Escape");
    await search.fill("示例待办");
    await overview.locator(".sk-overview-next").waitFor({state:"detached"});
    const item=feed.locator("li").filter({has:page.getByText("Session 6",{exact:true})});
    await btn(item,"建为待办").press("Enter"); await item.waitFor({state:"detached"});
    await btn(root.locator(".sk-create-receipt"),"打开任务").waitFor();
    assert.equal(await search.inputValue(),"示例待办","adding from a session preserves the current search and scope");
    assert.equal(await scope.inputValue(),project.id);
    assert.equal(fixture.readState().tasks.filter(task=>task.externalRefs?.some(r=>r.nativeId==="note-6")).length,1);
    await btn(root.locator(".sk-create-receipt"),"打开任务").press("Enter"); await page.locator(".sk-drawer").getByRole("heading",{name:"Session 6",exact:true}).waitFor();
    await page.keyboard.press("Escape");
    // A project overview belongs to the whole board, not the active native chat.
    await page.setViewportSize({width:1350,height:840}); await page.goto(url+"/?surface=side&lang="+language);
    await scope.selectOption(project.id); assert.equal(await fold.count(),0);
    await btn(root,"当前会话").press("Enter"); await fold.waitFor();
    assert.equal(await fold.getAttribute("aria-expanded"),"false"); await fold.press("Enter");
    await feed.getByText("Session 7",{exact:true}).waitFor(); assert.equal(await feed.getByText("Session 6",{exact:true}).count(),0);
    const bounds=await root.locator(".sk-project-fold").evaluate(el=>{
      const r=el.getBoundingClientRect(),p=el.closest("#pane").getBoundingClientRect();
      return el.scrollWidth<=el.clientWidth+1 && r.left>=p.left-1 && r.right<=p.right+1 && r.bottom<=p.bottom+1;
    }); assert.ok(bounds,"overview stays inside the offset right pane");
    await btn(root,"查看本地会话").press("Enter"); const modal=root.locator(".sk-source-modal"); await modal.waitFor();
    assert.ok(await modal.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest("#pane").getBoundingClientRect();
      return r.left>=p.left-1 && r.right<=p.right+1 && r.top>=p.top-1 && r.bottom<=p.bottom+1;}));
    assert.equal(commands.filter(c=>c.op==="source.apply").length,1,"reading either surface never creates another card");
  }};
}
