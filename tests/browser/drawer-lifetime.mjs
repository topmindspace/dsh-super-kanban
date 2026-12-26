import assert from "node:assert/strict";

// Do not retain the callbacks or the DOM being measured. Count only explicit,
// persistent registrations on the window/document and the page's event stream.
function observeLifetime() {
  const active = new Set(), ids = new WeakMap();
  let next = 0, streams = 0, opened = 0;
  for (const [name, target] of [["window", window], ["document", document]]) {
    for (const method of ["addEventListener", "removeEventListener"]) {
      const original = target[method];
      target[method] = function (type, listener, options) {
        const result = original.call(this, type, listener, options);
        if (listener && !options?.once && !options?.signal) {
          if (!ids.has(listener)) ids.set(listener, ++next);
          const capture = options === true || !!options?.capture;
          const key = [name, type, capture, ids.get(listener)].join("/");
          if (method === "addEventListener") active.add(key);
          else active.delete(key);
        }
        return result;
      };
    }
  }
  window.EventSource = class extends EventSource {
    constructor(...args) { super(...args); streams++; opened++; }
    close() {
      if (!this.released) { streams--; this.released = true; }
      super.close();
    }
  };
  window.__drawerStats = () => ({
    listeners: active.size, streams, opened, elements: document.getElementsByTagName("*").length,
    dialogs: document.querySelectorAll('[role="dialog"]').length, scrollLock: document.body.style.overflow,
  });
}

export async function verifyDrawerLifetime(page, url) {
  const count = Number(process.env.KANBAN_DRAWER_CYCLES || 100);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid KANBAN_DRAWER_CYCLES");
  await page.addInitScript(observeLifetime);
  await page.goto(url);
  await page.locator(".sk-card-open").first().waitFor();
  const cdp = page.context().browser()?.browserType().name() === "chromium"
    ? await page.context().newCDPSession(page) : null;
  const sample = async () => {
    const state = await page.evaluate(() => window.__drawerStats());
    if (cdp) {
      await cdp.send("HeapProfiler.collectGarbage");
      const { nodes, jsEventListeners } = await cdp.send("Memory.getDOMCounters");
      const { usedSize } = await cdp.send("Runtime.getHeapUsage");
      Object.assign(state, { nodes, jsEventListeners, heap: usedSize });
    }
    return state;
  };
  const cycle = n => page.evaluate(async n => {
    const until = async check => {
      for (let frame = 0; frame < 90; frame++) {
        await new Promise(requestAnimationFrame);
        if (check()) return;
      }
      throw new Error("Drawer did not open, close, or restore focus");
    };
    for (let i = 0; i < n; i++) {
      const button = document.querySelectorAll(".sk-card-open")[i % 2];
      button.focus({ preventScroll: true });
      button.click();
      await until(() => document.activeElement.closest(".sk-drawer"));
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await until(() => !document.querySelector(".sk-drawer") && document.activeElement === button);
    }
  }, n);
  try {
    await cycle(8);
    const before = await sample();
    assert.equal(before.dialogs, 0);
    assert.equal(before.streams, 1);
    assert.equal(before.scrollLock, "");
    await cycle(count);
    const after = await sample();
    console.log("Drawer cycles", count, JSON.stringify({ before, after }));
    for (const name of ["listeners", "streams", "opened", "elements", "dialogs", "scrollLock"])
      assert.equal(after[name], before[name], name + " changed across repeated drawer lifetimes");
    // Allow a single extra retained React alternate and small engine cache growth.
    if (cdp) {
      assert.ok(after.nodes <= before.nodes + 200, "retained DOM nodes grew");
      assert.ok(after.jsEventListeners <= before.jsEventListeners + 30, "retained JS listeners grew");
      assert.ok(after.heap <= before.heap + 2 * 1024 * 1024, "retained JS heap grew over 2 MiB");
    }
  } finally {
    await cdp?.detach();
  }
}
