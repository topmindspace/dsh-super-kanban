import { viewport } from "./art.mjs";

// Isolated contexts only. Each frame is a settled, 2× capture of the actual client.
// x/y describe the action on the preceding frame, measured in viewport CSS pixels.
export async function record(browser, urls, dir) {
  const errors = [];
  const takes = await Promise.all(urls.map(async ({ url, headers }, mini) => {
    const name = mini ? "minimax" : "dsh";
    const context = await browser.newContext({
      viewport, deviceScaleFactor: 2, locale: "zh-CN", extraHTTPHeaders: headers,
    });
    await context.route("**/*", route => route.request().url().startsWith(url + "/") ? route.continue() : route.abort());
    const page = await context.newPage();
    const steps = [];
    page.setDefaultTimeout(6200);
    page.on("pageerror", error => errors.push(error.message));
    const button = (label, root = page) => root.getByRole("button", { name: label, exact: true }).first();
    const nav = view => page.locator("[data-sk-view=" + view + "]");
    const row = title => page.locator(".sk-today-row").filter({ hasText: title }).first();
    const clearNotices = () => page.locator(".sk-toast").first().waitFor({ state: "hidden", timeout: 12000 });
    async function shot(key, point) {
      await page.mouse.move(1, 1);
      await page.waitForTimeout(350);
      await page.screenshot({ path: dir + "/" + name + "-" + key + ".png", animations: "disabled" });
      // Retain measured bounds so the compositor can move the real cards and dialogs.
      const geometry = await page.evaluate(() => {
        function rect(el) {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x, y, w: width, h: height };
        }
        const cards = Array.from(document.querySelectorAll(".sk-card[data-task-id]"), el => ({
          ...rect(el), title: el.querySelector(".sk-card-open")?.innerText.trim(),
        })).filter(r => r.title && r.w > 0 && r.y < innerHeight);
        const dialog = [...document.querySelectorAll('[role="dialog"],.sk-drawer')].findLast(el => el.clientWidth);
        return { cards, panel: dialog && rect(dialog) };
      });
      steps.push({ key, x: point?.x ?? null, y: point?.y ?? null, ...geometry });
    }
    async function action(key, locator, ready) {
      await locator.waitFor();
      const before = await locator.boundingBox();
      await locator.scrollIntoViewIfNeeded();
      const box = await locator.boundingBox();
      if (Math.abs(before.y - box.y) > 1 || Math.abs(before.x - box.x) > 1) await shot(key + "-scroll");
      // Use the click actually delivered, accounting for borders and Playwright scrolling.
      await locator.evaluate(el => {
        window.lastPoint = null;
        el.addEventListener("click", event => { window.lastPoint = { x: event.clientX, y: event.clientY }; }, { once: true });
      });
      await locator.click({ position: { x: box.width * (box.width > 260 ? .28 : .5), y: box.height / 2 } });
      const point = await page.evaluate(() => window.lastPoint);
      if (!point) throw new Error("Missing click for " + key);
      if (ready) await ready();
      await shot(key, point);
    }
    async function dismiss(key) {
      await page.keyboard.press("Escape");
      await shot(key);
    }
    try {
      if (mini) await page.addInitScript(() => {
        const session = { sessionId: "short", title: "剪辑河畔夜市短片", status: "idle", updatedAtMs: Date.now() - 90000,
          lastAssistantText: "目标：精剪 B 站短片\n进展：粗剪 72 秒，开场空镜有点长\n下一步：把开场压到 3 秒" };
        window.miniapp = {
          host: { ui: { subscribe(fn) { fn({ language: "zh-Hans", theme: "dark" }); return { dispose() {} }; } } },
          session: { async get() { return session; }, async list() { return { sessions: [session] }; } },
          agent: {
            async run({ text }) {
              if (text.includes("匿名任务")) {
                const key = text.match(/(T[0-9]+) · [^\n]*跟进提醒/u)?.[1];
                if (!key) throw Error("No follow-up in the anonymous ranking request");
                return { status: "finished", text: key + " 今天约好跟进，先确认进展，给后续调整留出时间。" };
              }
              if (text.includes("河畔夜市专题")) return { status: "finished", text: JSON.stringify([
                { title: "写公众号导读", steps: ["用摊主故事开篇", "核对开市时间"] },
                { title: "排小红书九图", steps: ["首图用夜市全景", "核对末页路线图"] },
                { title: "剪 B 站预告", steps: ["挑出三个夜景镜头", "确认预告控制在 15 秒"] },
              ]) };
              return { status: "finished", text: JSON.stringify({ title: "精剪 B 站短片", goal: "把夜市探访剪成 60 秒短片。",
                criteria: "第 3 秒前切到摊主出锅特写", summary: "粗剪 72 秒，开场空镜过长", nextSteps: ["把开场压到 3 秒"] }) };
            }, async cancel() {},
          },
        };
      });
      await page.goto(url + "/?lang=zh");
      await nav("projects").click();
      const openMarket = button("查看项目看板 河畔夜市");
      await openMarket.waitFor();
      await shot("overview");
      await action("opening", openMarket, () => page.locator(".sk-col").nth(3).waitFor());
      if (mini) {
        const planner = page.locator(".sk-planner");
        const goal = planner.locator(".sk-planner-goal");
        await action("split", button("拆分项目"), () => goal.waitFor());
        await goal.fill("制作河畔夜市专题，准备公众号导读、小红书九图和 B 站预告。");
        await shot("goal");
        await action("permission", button("预览 AI 拆分", planner), () => planner.locator(".sk-plan-confirmation").waitFor());
        await action("suggestions", button("发送这一次", planner), () => planner.locator(".sk-planner-row").nth(2).waitFor());
        await action("saved", button("确认添加 3 项任务", planner), () => planner.locator(".sk-brief-row").nth(2).waitFor());
        await button("关闭", planner).click();
        for (const task of ["写公众号导读", "排小红书九图", "剪 B 站预告"]) {
          await page.locator(".sk-card-open").getByText(task, { exact: true }).or(
            page.locator(".sk-card-open").filter({ hasText: task })).first().waitFor();
        }
        await shot("expanded");
      }
      await nav("today").click();
      await page.locator(".sk-today-view").waitFor();
      await shot("start");
      const title = mini ? "精剪 B 站短片" : "核对公众号稿";
      const inbox = page.locator(".sk-session-inbox");
      const project = inbox.getByLabel("项目", { exact: true });
      await action("session", button("会话收件箱", page.locator(".sk-today-view")));
      // Only open the picker. Never initiate a local folder or chat search.
      const picker = page.locator(mini ? ".sk-external-picker" : ".sk-source-modal");
      await action("sources", button("从其他工具建卡", inbox), () => picker.waitFor());
      if (!mini) await action("tools", button("自选工具或输入路径", picker), () => picker.locator(".sk-tool-picker").waitFor());
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      if (mini) {
        if (!await inbox.isVisible()) await button("会话收件箱", page.locator(".sk-today-view")).click();
        await action("extracted", button("提取当前会话", inbox), () => project.waitFor());
        await action("inbox", project, () => project.selectOption({ label: "河畔夜市" }));
        const step = page.getByRole("checkbox", { name: "把开场压到 3 秒" }).first();
        await action("ai-confirm", button("AI 提炼"));
        await action("ai-result", button("确认提炼"), () => step.waitFor());
        await action("preview", step);
        await action("created", button("创建任务", inbox), () => inbox.waitFor({ state: "hidden" }));
      } else {
        if (await inbox.isVisible()) await page.keyboard.press("Escape");
        await nav("board").click();
        await page.locator(".sk-col").nth(3).waitFor();
        await shot("before-scan");
        const settings = page.getByRole("dialog", { name: "看板设置" });
        const gear = button("设置");
        if (!await gear.isVisible()) await button("更多看板操作").click();
        await action("settings", await gear.isVisible() ? gear : page.getByRole("menuitem", { name:"设置", exact:true }), () => settings.waitFor());
        const toggle = name => settings.getByRole("switch", { name, exact:true });
        await action("automatic", toggle("自动扫描"));
        await action("analysis", toggle("使用 AI 分析会话"));
        await action("enabled", button("保存设置", settings), () => settings.waitFor({state:"hidden"}));
        // Wait for the normal automatic timer. Never substitute a manual scan.
        const receipt = page.locator(".sk-scan-result").getByRole("button", { name:"查看明细" });
        await receipt.waitFor({ timeout: 13000 });
        const result = await (await page.request.get(url + "/super-kanban/api/state")).json();
        if (!result.scan.aiCalls || !result.scan.updatedTasks || result.scan.manual)
          throw Error("Missing AI scan: " + result.scan.message);
        await shot("scanned");
        await action("details", receipt, () => page.locator(".sk-scan-detail-scope").waitFor());
        const scope = await page.locator(".sk-scan-detail-scope").innerText();
        if (!scope.includes("自动扫描")) throw Error("Unexpected receipt type: "+scope);
        await page.keyboard.press("Escape");
        const hide = button("收起提示");
        if (await hide.isVisible()) await hide.click();
        await nav("today").click();
      }
      await clearNotices();
      // Show the newly created card in context between extraction and follow-up.
      await action("updated", nav("board"), () => page.locator(".sk-card-open").filter({ hasText: title }).first().waitFor());
      await action("resume", nav("today"), () => row(title).waitFor());
      await action("drawer", row(title));
      const drawer = page.locator(".sk-drawer");
      await action("reminder", drawer.locator(".sk-followup-trigger"));
      await action("scheduled", button("明天提醒", drawer));
      await clearNotices();
      await dismiss("today");
      const tomorrow = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 1); return d.getTime(); });
      await page.clock.setFixedTime(tomorrow);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await row(title).waitFor();
      if (mini) await page.locator('[data-group="followup"]').filter({ hasText: title }).first().waitFor();
      await shot("follow");
      if (mini) {
        const dialog = page.getByRole("dialog", { name: "AI 帮我排序" });
        await action("rank", button("AI 帮我排序"), () => dialog.waitFor());
        await action("advice", button("确认发送并排序", dialog), () => dialog.locator(".sk-rank-choices").waitFor());
        await action("picked", button("设为今日重点", dialog), () => page.locator(".sk-today-chip").filter({ hasText: title }).waitFor());
      } else await action("picked", row(title).locator("..").locator(".sk-today-pick"));
      await action("plan", page.locator(".sk-today-plan"));
      await dismiss("priorities");
      if (mini) {
        await action("review", page.locator(".sk-today-chip").filter({ hasText: title }));
        await action("done", drawer.locator(".sk-mark-followed"));
      } else {
        await action("review", row("小红书图文"));
        await action("accept", button("确认验收", drawer), () => drawer.getByText("已人工验收", { exact: true }).first().waitFor());
      }
      await clearNotices();
      await dismiss("reviewed");
      await action("portfolio", nav("projects"));
      await action("projects", button("查看项目看板 河畔夜市"), () =>
        page.locator(".sk-card-open").filter({ hasText: mini ? "校对双语字幕" : "整理读者提问" }).first().waitFor());
    } catch (error) {
      await shot("error");
      errors.push([name, error.message.slice(0, 500), (await page.locator("body").innerText()).slice(-590)]);
    } finally { await context.close(); }
    return steps;
  }));
  if (errors.length) throw new Error(JSON.stringify(errors));
  return takes;
}
