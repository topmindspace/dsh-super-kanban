import fs from "node:fs";
import messages from "../locales/en.mjs";
import { createTranslator } from "../server/i18n.mjs";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node scripts/build-client.mjs [--check]");
  process.exit(0);
}
const unknown = args.filter((arg) => arg !== "--check");
if (unknown.length) {
  console.error(`Unknown argument(s): ${unknown.join(", ")}`);
  process.exit(1);
}
const checkOnly = args.includes("--check");

const root = new URL("../client/", import.meta.url);
const normalizeEol = (text) => text.replace(/\r\n?/g, "\n");
const read = (name) => normalizeEol(fs.readFileSync(new URL(name, root), "utf8"));
const included = new Set();

const locale = [
  "    // English strings come from locales/en.mjs.",
  `    const EN_MESSAGES = Object.freeze(${JSON.stringify(messages, null, 2)});`,
  `    const createTranslator = ${createTranslator.toString()};`,
  "    let localeService = null;",
  "    const activeLanguage = () => localeService?.getSnapshot?.()?.active || (typeof document !== 'undefined' ? document.documentElement?.lang : '') || 'en';",
  "    const t = createTranslator(EN_MESSAGES, activeLanguage);",
  "    const displayLocale = () => /^zh(?:-|$)/i.test(activeLanguage()) ? 'zh-CN' : 'en';",
  "    function useActiveLanguage() {",
  "      return React.useSyncExternalStore(",
  "        (notify) => localeService?.subscribe?.(notify) || (() => {}),",
  "        activeLanguage,",
  "        () => 'en',",
  "      );",
  "    }",
  "    function LocaleBoundary({ render }) {",
  "      useActiveLanguage();",
  "      return render();",
  "    }",
].join("\n");

const output =
  "// Generated from client/ and locales/en.mjs. Run npm run build:client after editing.\n" +
  read("main.js").replace(/^    \/\* include:([\w.-]+) \*\/$/gm, (_, name) => {
    if (name === "locale") return locale;
    included.add(name);
    if (name === "board.css") {
      const css = read(name).replace(/\\|`|\$\{/g, (match) => "\\" + match);
      return "    const CSS = `" + css + "`;";
    }
    return read(name).trimEnd().split("\n").map((line) => (line ? "    " + line : "")).join("\n");
  });

const unexpanded = output.match(/\/\*\s*include:[\w.-]+\s*\*\//g);
if (unexpanded) {
  throw new Error(`Unexpanded include directive(s) in client.js: ${unexpanded.join(", ")}`);
}

const diskFiles = fs.readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(?:js|css)$/.test(entry.name) && entry.name !== "main.js")
  .map((entry) => entry.name)
  .sort();
const orphans = diskFiles.filter((name) => !included.has(name));
if (orphans.length) {
  throw new Error(`Unreferenced file(s) in client/: ${orphans.join(", ")}`);
}

const file = new URL("../client.js", import.meta.url);
if (checkOnly) {
  if (normalizeEol(fs.readFileSync(file, "utf8")) !== output) {
    throw new Error("Run npm run build:client to update client.js");
  }
} else {
  fs.writeFileSync(file, output);
}
