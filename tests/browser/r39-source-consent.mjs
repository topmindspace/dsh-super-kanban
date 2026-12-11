import assert from "node:assert/strict";
import en from "../../locales/en.mjs";
import { awaitDone } from "./round-fourteen-scan-failure.mjs";

export function sourceConsentCase(language, area) {
  const t = (key,...v) => (language === "en" ? en[key] : key).replace(/\{(\d+)\}/g,(_,i)=>v[i]);
  const by = (root,role,key,...v) => root.getByRole(role,{ name:t(key,...v), exact:true });
  const open = async (node) => {
    await node.waitFor({state:"attached"});
    if (!await node.evaluate(el => el.open)) await node.locator(":scope > summary").press("Enter");
  };
  let locked = false;
  // Never inspect actual tool homes. A successful recent-page read must not
  // mask a failed automatic intake; only the latter throws when "locked".
  const options = { extraTasks:0, readSyntheticSource: async ({ tool, matchOnly, matchDirectories, importSince }) => {
    if (matchOnly) return { matched: tool === "claude" || tool === "workbuddy" };
    if (matchDirectories) return { directories:[] };
    if (locked && importSince && tool === "opencode") throw new Error("locked");
    return { rows:[], more:false };
  } };
  return { options, verify:async (page,url,fixture) => {
    const api = url+"/super-kanban/api", calls=[];
    const cmd = async(op,payload) => {
      const r=await page.request.post(api+"/command",{ headers:{Origin:url}, data:{op,payload} });
      assert.ok(r.ok(),await r.text()); return (await r.json()).data;
    };
    const src = fixture.readState().localSources[0], project = fixture.readState().projects[0];
    page.on("request",r => {if(r.method()==="POST" && r.url()===api+"/command") calls.push(r.postDataJSON());});
    await page.addInitScript(()=>localStorage.setItem("sk:project-discovery","off"));
    await page.setViewportSize({width:language === "zh" ? 320 : 1120, height:800});
    const dialog=page.locator(".sk-source-modal"), discovery=page.locator(".sk-project-discovery");
    if (area === "health") {
      const key={...src,directory:src.directory+"/late/folder"};
      // Beyond the first three stored connections, native-id/metadata refresh disabled.
      for (const dir of ["one","two"]) await cmd("source.preview",{...src,directory:src.directory+"/"+dir});
      await cmd("source.preview",key); await cmd("source.autoImport",{...key,enabled:true});
      const scan = async () => await awaitDone(fixture,(await cmd("scan.start",{mode:"incremental"})).startedAt);
      assert.equal((await scan()).scan.resultKind,"complete");
      locked=true; assert.equal((await scan()).scan.resultKind,"partial");
      const snapshot = async () => (await (await page.request.get(api+"/state")).json()).localSources.find(c=>c.directory===key.directory);
      const failed=await snapshot(); assert.ok(failed.sync.at && failed.sync.error && failed.autoImport && !failed.autoRefresh);
      const warning=t("上次刷新失败：{0}",failed.sync.error);
      await page.goto(url+"/?lang="+language);
      const settingsButton=by(page,"button","设置");
      await settingsButton.or(by(page,"button","更多看板操作")).first().waitFor();
      if (await settingsButton.isVisible()) await settingsButton.click();
      else { const more=by(page,"button","更多看板操作"); await more.press("Enter"); await by(page,"menuitem","设置").press("Enter"); }
      const fold=page.locator(".sk-source-scopes"); await open(fold);
      const summary=fold.locator(".sk-scope-summary"); await summary.getByText(warning,{exact:true}).waitFor();
      const direct=summary.getByRole("button").filter({hasText:key.directory});
      await direct.press("Enter");
      const conn=dialog.getByRole("group",{name:[project.name,"OpenCode",key.directory].join(" · "),exact:true});
      assert.ok(await by(conn,"checkbox","启用连接").evaluate(el=>el===document.activeElement));
      assert.ok(await by(conn,"checkbox","自动建为待办").isChecked()); assert.ok(!await by(conn,"checkbox","自动刷新已关联会话").isChecked());
      await conn.getByText(warning,{exact:true}).waitFor();
      await by(dialog,"button","返回看板设置").press("Enter");
      assert.ok(await direct.evaluate(el=>el===document.activeElement),"Back returns to the same row");
      assert.ok(await direct.evaluate(el=>el.scrollWidth<=el.clientWidth+1),"long paths and failures wrap on a narrow screen");
      await direct.press("Enter"); await conn.waitFor();
      assert.equal(calls.filter(r=>r.op.startsWith("source.")).length,0,"looking up a failure never reads a tool or changes its saved permission");
      await by(conn,"button","近期会话").press("Enter");
      await dialog.locator('.sk-source-results[aria-busy="false"]').waitFor();
      await dialog.getByText(warning,{exact:true}).waitFor();
      assert.equal(await dialog.getByText(new RegExp("^"+t("上次更新 {0}",""))).count(),0,"an older success is not the last attempt");
      assert.equal(calls.filter(r=>r.op==="source.preview").length,1);
      assert.equal(calls.find(r=>r.op==="source.preview").payload.existingOnly,true);
      locked=false; assert.equal((await scan()).scan.resultKind,"complete");
      await dialog.getByText(warning,{exact:true}).waitFor({state:"hidden"});
      const recovered=await snapshot(); assert.equal(recovered.sync.error,undefined); assert.equal(recovered.autoImportSince,failed.autoImportSince);
      await by(dialog,"button","返回看板设置").press("Enter");
      await direct.waitFor({state:"detached"});
      assert.ok(await by(fold,"button","管理连接").evaluate(el=>el===document.activeElement),"the recovered fourth source is no longer in the summary; keep focus in that scope");
      assert.equal(fixture.readState().tasks.length,1); return;
    }
    const second={...src,directory:src.directory+"/beta/work"};
    if(area==="directory") await cmd("source.preview",second);
    await page.goto(url+"/?lang="+language);
    await by(page,"combobox","按工作区或自建项目筛选").selectOption(project.id);
    const strip=page.locator(".sk-project-strip-meta"); if(await strip.getAttribute("aria-expanded")==="false") await strip.press("Enter");
    await open(discovery);
    if (area === "directory") {
      await by(discovery,"combobox","项目目录").selectOption(second.directory);
      await by(discovery,"button","管理连接").press("Enter");
      const conn=dialog.getByRole("group",{name:[project.name,"OpenCode",second.directory].join(" · "),exact:true});
      await conn.waitFor();
      const sameFocus = await by(conn,"checkbox","启用连接").evaluate(el=>el===document.activeElement);
      await by(dialog,"button","添加其他工具").press("Enter");
      assert.deepEqual({ sameFocus, directory:await dialog.getByLabel(t("项目目录"),{exact:true}).inputValue() },
        { sameFocus:true, directory:second.directory }, "management and adding a tool stay in the selected directory");
      await dialog.locator('.sk-tool-picker input[value="claude"]').check();
      const opt=by(dialog,"checkbox","自动建为待办").last(); assert.equal(await opt.isChecked(),false);
      await opt.check();
      await by(dialog,"button","连接并预览").press("Enter"); await dialog.locator('.sk-source-results[aria-busy="false"]').waitFor();
      const added=fixture.readState().localSources.filter(c=>c.tool==="claude");
      assert.deepEqual(added.map(c=>[c.directory,c.autoImport]),[[second.directory,true]]);
      assert.equal(calls.filter(r=>r.op==="source.preview").length,1);
      assert.equal(calls.some(r=>r.op==="source.autoImport"),false,"no separate reauthorization");
      return;
    }
    await by(discovery,"button","查找同目录工具").press("Enter");
    const offers=discovery.locator(".sk-discovery-body");
    const claude=offers.getByRole("checkbox",{name:"Claude Code",exact:true}), work=offers.getByRole("checkbox",{name:"WorkBuddy",exact:true});
    const grant=by(offers,"checkbox","自动建为待办"); await grant.check();
    assert.ok(await claude.isChecked() && await work.isChecked());
    await cmd("source.preview",{...src,tool:"claude"}); await claude.waitFor({state:"detached"});
    assert.equal(await grant.isChecked(),false,"a changed set of new bindings invalidates the temporary opt-in");
    await cmd("source.disconnect",{...src,tool:"claude",expectedIgnored:[]}); await claude.waitFor();
    assert.equal(await grant.isChecked(),false,"returning tools must not revive an obsolete grant");
    await by(discovery,"button","重新查找").press("Enter"); await grant.waitFor();
    await claude.uncheck(); await grant.check(); await by(offers,"button","接入所选工具（{0}）",1).press("Enter");
    await page.waitForFunction(()=>!document.querySelector(".sk-project-discovery").open);
    assert.equal(fixture.readState().localSources.find(c=>c.tool==="workbuddy")?.autoImport,true);
    assert.equal(fixture.readState().localSources.some(c=>c.tool==="claude"),false);
    const writes=calls.filter(r=>r.op==="source.connectSuggested");
    assert.deepEqual(writes.map(r=>[r.payload.tools,r.payload.autoImport]),[[["workbuddy"],true]]);
  } };
}
