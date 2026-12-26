// Local packaging rehearsal. Do not invoke release scripts, update the market or publish.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPackReport, stagePackFiles } from "./check-package.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Use npm run pack:preview");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const destination = join(root, "dist", "dsh");
mkdirSync(destination, { recursive: true });
const stage = mkdtempSync(join(destination, ".pack-"));
try {
  const pack = (cwd, ...args) => JSON.parse(execFileSync(process.execPath,
    [npm, "pack", "--cache", join(stage, "cache"), "--offline", "--ignore-scripts", "--json", ...args],
    { cwd, encoding: "utf8" }));
  const source = join(stage, "source");
  stagePackFiles(root, source, pack(root, "--dry-run"));
  const report = pack(source, "--pack-destination", stage);
  const count = checkPackReport(report);
  const file = pkg.name + "-" + pkg.version + ".tgz";
  if (report[0].filename !== file || !/^[\w.-]+\.tgz$/.test(file)) throw new Error("Unexpected DSH package name");
  const bytes = readFileSync(join(stage, file));
  if ("sha512-" + createHash("sha512").update(bytes).digest("base64") !== report[0].integrity) throw new Error("DSH archive differs from npm pack report");
  const sha = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(destination, file), bytes);
  writeFileSync(join(destination, file + ".sha256"), sha + "  " + file + "\n");
  console.log("DSH " + pkg.version + " · " + count + " reviewed files · SHA-256 " + sha);
} finally { rmSync(stage, { recursive: true, force: true }); }
