window.__ModuleLoader__ = {
  load({ factory }) {
    let render;
    factory(() => window.React).apply({
      get: (name) => name === "locale" ? { getSnapshot: () => ({ active: document.documentElement.lang }) } : undefined,
      effect: (setup) => setup(),
      sidebarRightTabs: { register() {} },
      slots: {
        inject(_name, register) {
          const entries = register();
          if (entries?.next) Array.from(entries);
        },
        register({ name }, component) { if (name === "main") render = component; },
      },
    });
    window.ReactDOM.createRoot(document.getElementById("root")).render(render({}));
  },
};
