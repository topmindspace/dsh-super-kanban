import fs from "node:fs";
import { randomUUID } from "node:crypto";
import messages from "../locales/en.mjs";
import { boundedTodoProgress } from "../server/todo-progress.mjs";
import { currentAcceptanceReceipt } from "../server/acceptance.mjs";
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
    if (name === "todo-progress") return "    " + boundedTodoProgress.toString();
    if (name === "acceptance") return "    " + currentAcceptanceReceipt.toString();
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
let previous;
try { previous = fs.readFileSync(file, "utf8"); } catch (error) {
  if (error?.code !== "ENOENT") throw error;
}
if (checkOnly) {
  if (previous === undefined || normalizeEol(previous) !== output) {
    throw new Error("Run npm run build:client to update client.js");
  }
} else if (previous !== output) {
  // Source-linked DSH watches this file. Do not reload it for equal bytes, and
  // never expose a truncated bundle while replacing one the host can serve.
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error("Refusing to replace a non-regular client.js");
  const temp = new URL(`../.client-${randomUUID()}.tmp`, import.meta.url);
  let fd, created = false;
  try {
    fd = fs.openSync(temp, "wx", existing ? existing.mode & 0o777 : 0o666);
    created = true;
    if (existing) fs.fchmodSync(fd, existing.mode & 0o777);
    fs.writeFileSync(fd, output);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, file);
    created = false;
  } finally {
    try { if (fd !== undefined) fs.closeSync(fd); }
    finally { if (created) fs.rmSync(temp, { force: true }); }
  }
}
