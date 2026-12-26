import { createHash } from "node:crypto";
import fs, { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";
import { zipSync } from "fflate";
import { REQUIRED_SERVER_FILES } from "../../scripts/validate.mjs";
import { buildWeb } from "../web/build.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ID = "super-kanban";
const OUTPUT = join(ROOT, "dist/minimax");
const PACKAGE_FILES = [
  ".minimax-plugin/plugin.json", "package.json", "catalog.json", "icon.png",
  "miniapp/miniapp.json", "miniapp/node/server.mjs", "README.md", "README.zh-CN.md",
];
const WEB_FILES = ["board.js", "index.html", "react-dom.js", "react.js", "react-dom.LICENSE.txt", "react.LICENSE.txt"];

// Assemble in a new directory and archive only reviewed files.
async function assemble(folder) {
  const client = join(folder, "miniapp/client");
  await mkdir(client, { recursive: true });
  await buildWeb({ outDir: client });
  const web = await readdir(client, { withFileTypes: true });
  if (web.length !== WEB_FILES.length || web.some(file => !file.isFile() || !WEB_FILES.includes(file.name))) {
    throw new Error("Check the Mini App web payload and its license files");
  }
  const entries = {};
  let size = 0;
  async function add(name, source) {
    if (name.split("/").some(segment => !/^[a-zA-Z0-9._-]+$/.test(segment) || /^\.{1,2}$/.test(segment)) ||
        !(await lstat(source)).isFile()) {
      throw new Error("Expected a regular Mini App file: " + name);
    }
    const bytes = await readFile(source);
    size += bytes.length;
    if (bytes.length === 0 || bytes.length > 16 * 1024 ** 2 || size > 64 * 1024 ** 2) {
      throw new Error("Mini App file empty or over package limits: " + name);
    }
    entries[ID + "/" + name] = bytes;
    const target = join(folder, name);
    if (target !== source) {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: "wx" });
    }
  }
  for (const name of PACKAGE_FILES) await add(name, join(ROOT, "platform/minimax", name));
  await add("LICENSE", join(ROOT, "LICENSE"));
  // The repository's reviewed inventory is the shared service module boundary.
  // Authentication is provided by MiniMax Code. No DSH plugin entry or profile.
  for (const name of [...REQUIRED_SERVER_FILES, "locales/en.mjs"]) {
    if (name !== "server/auth.mjs") await add("miniapp/node/" + name, join(ROOT, name));
  }
  for (const name of WEB_FILES) await add("miniapp/client/" + name, join(client, name));
  if (Object.keys(entries).length > 1024) throw new Error("Mini App has too many files");
  const manifest = JSON.parse(entries[ID + "/.minimax-plugin/plugin.json"]);
  if (manifest.name !== ID) throw new Error("Mini App directory and plugin name must match");
  // fflate encodes local calendar fields in both DOS headers. A fixed UTC
  // instant would shift those fields across machines in different zones.
  return zipSync(entries, { level: 9, mtime: new Date(2000, 0, 1) });
}

export async function buildMiniMax({ outDir = OUTPUT } = {}) {
  await mkdir(outDir, { recursive: true });
  const stage = await mkdtemp(join(outDir, ".build-"));
  const folder = join(outDir, ID);
  const archive = join(outDir, ID + ".zip");
  const outputs = [[ID, folder], ["package.zip", archive], ["package.sha256", archive + ".sha256"]];
  let preserveStage = false;
  try {
    const bytes = await assemble(join(stage, ID));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await writeFile(join(stage, "package.zip"), bytes);
    await writeFile(join(stage, "package.sha256"), sha256 + "  " + ID + ".zip\n");
    // Validate all three destinations before touching any previous output.
    const backups = [];
    for (const [name, target] of outputs) {
      const previous = await lstat(target).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!previous) continue;
      if (target === folder) {
        const priorPlugin = previous.isDirectory() && await readFile(join(folder, ".minimax-plugin/plugin.json"), "utf8")
          .then(data => JSON.parse(data)?.name).catch(() => null);
        if (priorPlugin !== ID) throw new Error("Refusing to replace an unrelated directory");
      } else if (!previous.isFile()) {
        throw new Error("Refusing to replace a non-file Mini App archive or checksum");
      }
      backups.push([target, join(stage, "previous-" + name)]);
    }
    // Keep every backup on this filesystem until the whole release is in
    // place. Undo completed renames even if staging the old release failed.
    const undo = [];
    try {
      const publish = outputs.map(([name, target]) => [join(stage, name), target]);
      for (const [from, to] of [...backups, ...publish]) {
        await fs.rename(from, to);
        undo.push([to, from]);
      }
    } catch (error) {
      const failures = [];
      for (const [from, to] of undo.reverse()) {
        try { await fs.rename(from, to); }
        catch (restoreError) { failures.push(restoreError); }
      }
      if (failures.length) {
        preserveStage = true;
        throw new AggregateError([error, ...failures], "Mini App rollback incomplete. Recovery files retained in " + stage);
      }
      throw error;
    }
    return { folder, archive, sha256 };
  } finally {
    if (!preserveStage) await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main ?? (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)) {
  const { sha256 } = await buildMiniMax();
  console.log("Built dist/minimax/super-kanban.zip  " + sha256);
}
