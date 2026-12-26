// One reviewed package inventory for CI, tag publication, and Git/registry parity.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { REQUIRED_SERVER_FILES } from "./validate.mjs";

// npm includes README variants automatically. On some supported npm versions
// the root icon.svg entry also picks up its same-named GitHub Pages mirror.
export const IMPLICIT_PACK_FILES = Object.freeze(["package.json", "README.md", "README.en.md", "LICENSE", "docs/icon.svg"]);
const REQUIRED = [
  ...IMPLICIT_PACK_FILES.filter(name => name !== "docs/icon.svg"),
  "index.mjs", "client.js", "cordis.patch.yml", "icon.svg", "CHANGELOG.md", ...REQUIRED_SERVER_FILES,
  "locale/en.json", "locale/zh.json", "locales/en.mjs", "docs/plugin/en.md", "docs/plugin/zh.md",
];
const ALLOWED = new Set([...REQUIRED, "docs/icon.svg"]);

export function checkPackReport(report) {
  if (!Array.isArray(report) || report.length !== 1 || !Array.isArray(report[0]?.files)) {
    throw new Error("expected one npm pack --dry-run --json report");
  }
  const names = report[0].files.map(file => file?.path);
  if (names.some(name => typeof name !== "string") || new Set(names).size !== names.length) {
    throw new Error("invalid or duplicate files in pack report");
  }
  const actual = new Set(names);
  const missing = REQUIRED.filter(name => !actual.has(name));
  const unexpected = names.filter(name => !ALLOWED.has(name));
  if (missing.length || unexpected.length) {
    throw new Error([missing.length && "missing: " + missing.join(", "),
      unexpected.length && "unexpected: " + unexpected.join(", ")].filter(Boolean).join("; "));
  }
  return actual.size;
}

// npm preserves owner-only modes in tar headers. A fresh Git checkout gives
// all files in this package 0644. Normalize disposable copies, never the source.
export function stagePackFiles(root, stage, report) {
  checkPackReport(report);
  for (const { path } of report[0].files) {
    const source = join(root, path), target = join(stage, path);
    if (!fs.lstatSync(source).isFile()) throw new Error("Expected a regular package file: " + path);
    fs.mkdirSync(dirname(target), { recursive: true });
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(target, 0o644);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const count = checkPackReport(JSON.parse(fs.readFileSync(0, "utf8")));
    console.log(`npm pack contains ${count} reviewed files.`);
  } catch (error) {
    console.error("Package contents check failed: " + error.message);
    process.exitCode = 1;
  }
}
