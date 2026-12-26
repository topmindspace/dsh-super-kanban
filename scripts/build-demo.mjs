// Compile the chapter links for Pages and assemble a self-contained preview.
import fs from "node:fs";
import { score, subtitles, total } from "./demo/art.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const docs = path.join(root, "docs");
const output = path.join(root, "dist", "demo");
const read = name => fs.readFileSync(path.join(docs, name), "utf8");
const check = process.argv.includes("--check");

const html = read("index.html");
function seconds(stamp) {
  const [h, m, s] = stamp.split(":").map(Number);
  return h * 3600 + m * 60 + s;
}
function escapeText(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function readFilm(name) {
  const vtt = read(`media/${name}.zh.chapters.vtt`).trim().replaceAll("\r\n", "\n");
  const [header, ...blocks] = vtt.split(/\n\n+/);
  if (header !== "WEBVTT" || !blocks.length) throw new Error("Demo chapter track is empty or invalid");

  let end = 0;
  const dual = name === "super-kanban-dual";
  if (dual && blocks.length !== score.length) throw new Error("Re-record the updated demo chapters");
  const links = blocks.map((block, i) => {
    const cue = /^(\d\d:[0-5]\d:[0-5]\d\.\d{3}) --> (\d\d:[0-5]\d:[0-5]\d\.\d{3})\n([^\n]+)$/.exec(block);
    if (!cue || seconds(cue[1]) !== end || seconds(cue[2]) <= end) throw new Error("Invalid demo chapter: " + block);
    const start = end;
    end = seconds(cue[2]);
    if (dual && (end - start !== score[i][0] || cue[3] !== score[i][1] + " / " + score[i][2])) {
      throw new Error("Chapter does not match the dual recording: " + (i + 1));
    }
    const label = cue[1].slice(3, 8);
    const [zh, en] = cue[3].split(" / ");
    if (!zh || !en) throw new Error("Demo chapter needs Chinese and English titles");
    return `          <a href="./media/${name}.mp4#t=${start}" data-start="${start}"><time datetime="PT${start}S">${label}</time><span class="chapter-title">${escapeText(zh)}<small lang="en">${escapeText(en)}</small></span></a>`;
  });
  // Both optional subtitle tracks must fit within the runtime specified by the chapters.
  for (const lang of ["zh", "en"]) {
    const [magic, ...cues] = read(`media/${name}.${lang}.vtt`).trim().replaceAll("\r\n", "\n").split(/\n\n+/);
    if (magic !== "WEBVTT" || !cues.length) throw new Error("Empty subtitle track: " + lang);
    if (dual && [magic,...cues].join("\n\n") !== subtitles(lang).trim()) throw new Error("Stale dual recording subtitles: " + lang);
    let previousEnd = 0;
    for (const cue of cues) {
      const times = /^(\d\d:[0-5]\d:[0-5]\d\.\d{3}) --> (\d\d:[0-5]\d:[0-5]\d\.\d{3})\n([\s\S]+)$/.exec(cue);
      if (!times || !times[3].trim() || seconds(times[1]) < previousEnd || seconds(times[2]) <= seconds(times[1]) || seconds(times[2]) > end)
        throw new Error("Invalid subtitle timing: " + lang + " " + cue);
      previousEnd = seconds(times[2]);
    }
  }
  return links;
}
readFilm("super-kanban-demo");
readFilm("super-kanban-first-day");
const links = readFilm("super-kanban-dual");
if (!html.includes(`<h2>${total} 秒双端演示</h2>`)) throw new Error("Update demo runtime in docs/index.html");
const marker = /<!-- chapters:start -->[\s\S]*?<!-- chapters:end -->/;
if (!marker.test(html)) throw new Error("Missing demo chapter markers in docs/index.html");
const page = html.replace(marker, () => ["<!-- chapters:start -->", ...links, "          <!-- chapters:end -->"].join("\n"));
if (check && page !== html) throw new Error("Chapter links are stale. Run npm run build:demo.");

const index = JSON.parse(read("index.json"));
const assets = new Set(["index.json", ".nojekyll"]);
for (const plugin of index.plugins) if (plugin.icon?.startsWith("./")) assets.add(plugin.icon.slice(2));
for (const match of page.matchAll(/(?:src|href|poster)="\.\/([^"#?]+)/g)) assets.add(match[1]);
for (const asset of assets) {
  if (path.isAbsolute(asset) || asset.split(/[/\\]/).includes("..") || !fs.statSync(path.join(docs, asset)).isFile()) {
    throw new Error("Invalid demo asset: " + asset);
  }
}

if (!check) {
  if (html !== page) fs.writeFileSync(path.join(docs, "index.html"), page);
  fs.rmSync(output, { recursive: true, force: true });
  for (const asset of assets) {
    const target = path.join(output, asset);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(docs, asset), target);
  }
  fs.writeFileSync(path.join(output, "index.html"), page);
}
console.log(`${check ? "Verified docs/index.html" : "Built dist/demo/index.html"} with ${links.length} chapters and ${assets.size} local assets.`);
