import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { cues, score, subtitles, timeline, total, viewport, hostIcons, hostNames, footage } from "../scripts/demo/art.mjs";
import { keyframes } from "../scripts/demo/studio.mjs";
import { captions, edit, framing, layout, hostLabel } from "../scripts/demo/workbench.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");

test("the demo ships exactly the stills used by the recorder", () => {
  const files = readdirSync(new URL("../scripts/demo/footage/", import.meta.url));
  assert.deepEqual(files.filter(name => /\.(?:png|jpe?g|webp)$/i.test(name)).sort(), [...footage].sort());
});

test("the dual demo covers every chapter with bilingual cues and advertises its actual length", () => {
  let start = 0;
  for (const [seconds] of score) {
    assert.ok(cues.some(([t]) => t === start), "no cue at " + start);
    start += seconds;
  }
  assert.equal(start, total);
  for (const [i,[t,zh,en]] of cues.entries()) {
    assert.ok(t < (cues[i+1]?.[0] ?? total) && zh.trim() && en.trim());
  }
  for (const lang of ["zh","en"]) {
    assert.equal(read("docs/media/super-kanban-dual." + lang + ".vtt").replaceAll("\r\n","\n"),subtitles(lang));
  }
  for (const file of ["README.md","docs/plugin/zh.md"]) assert.ok(read(file).includes(total + " 秒"), file);
  for (const file of ["README.en.md","docs/plugin/en.md"]) assert.ok(read(file).includes(total + "-second"), file);
  assert.ok(read("README.md").includes("/docs/cover.png"));
  assert.ok(read("README.en.md").includes("/docs/cover.en.png"));
});

test("a broken capture cannot silently drop a shot or point beyond the viewport", () => {
  const start = { key:"start", x:null, y:null };
  assert.throws(() => timeline([[start]]), /Missing demo action: overview/);
  for (const x of [null, -1, viewport.width, NaN]) {
    assert.throws(() => timeline([[start, {key:"session", x, y:120}]]), /coordinates for session/);
  }
  assert.throws(() => timeline([[start, {key:"sources",x:1,y:1}, {key:"session",x:1,y:1}]]), /timing/);
});

test("each window carries the correct full host name and locally bundled app icon", () => {
  assert.deepEqual(hostNames, ["DeepSeek Harness", "MiniMax Code"]);
  const host = Object.fromEntries(hostIcons.map(path => [path.split(".")[0],path]));
  const html = read("docs/index.html");
  for (const side of [0,1]) {
    const labels = [];
    const art = {c:{drawImage:img=>labels.push(img)},text:name=>labels.push(name)};
    hostLabel(art,host,side,0,35);
    assert.deepEqual(labels, [hostIcons[side],hostNames[side]]);
    assert.ok(html.includes('./media/'+hostIcons[side]));
    assert.ok(subtitles('zh').includes(hostNames[side]) && subtitles('en').includes(hostNames[side]));
  }
});

test("the edit shows consent, scan results, ranking and separate review outcomes in order", () => {
  const sequences=[
    ["overview","opening","settings","automatic","analysis","enabled","updated","details","reminder","follow","review","accept","projects"],
    ["overview","opening","split","permission","suggestions","expanded","extracted","ai-confirm","ai-result","updated","follow","rank","advice","picked","review","done","projects"],
  ];
  for(const [side,track] of edit.entries()){
    assert.ok(track.every(([t],i)=>t<total && (!i || t>track[i-1][0])));
    let cursor=-1;
    for(const key of sequences[side]){
      cursor=track.findIndex(([,name],i)=>i>cursor && name===key);
      assert.ok(cursor>=0,"missing or misplaced step "+key);
    }
  }
  assert.doesNotMatch(edit[1].map(([,name])=>name).join(" "),/automatic|accept/);
  assert.match(subtitles("zh"),/默认用本机规则扫描.*使用 AI 分析会话/);
});

test("both README banners link to the demo player, with chapter links for the current edit", () => {
  const html = read("docs/index.html");
  const target = "https://topmindspace.github.io/dsh-super-kanban/#demo";
  for (const [doc, image] of [["README.md", "cover.png"], ["README.en.md", "cover.en.png"]]) {
    const banner = read(doc).split("\n").find(l => l.includes("/docs/" + image));
    assert.ok(banner?.startsWith("[![") && banner.endsWith(")](" + target + ")"), doc);
  }
  assert.match(html, /<section[^>]*id="demo"[^>]*>\s*<figure>\s*<video id="demo-player"/);
  const starts = Array.from(html.matchAll(/data-start="(\d+)"/g), m => Number(m[1]));
  let time = 0;
  for (const [i, [duration]] of score.entries()) {
    assert.equal(starts[i], time);
    time += duration;
  }
  assert.equal(starts.length, score.length);
});

test("the demo describes the product before the example and names the limits on local sessions", () => {
  const zh = subtitles("zh"), en = subtitles("en");
  assert.match(cues[0][1], /你的个人 AI 项目看板/);
  assert.match(cues[0][2], /Your personal AI project board/);
  assert.match(cues.at(-1)[1], /和 AI 一起，把项目做好/);
  for (const name of ["DSH", "MiniMax Code", "Codex", "OpenCode", "Claude Code", "WorkBuddy", "Antigravity", "Grok Build", "pi "]) {
    assert.ok(zh.includes(name) && en.includes(name), name);
  }
  assert.match(zh, /Grok Build 2\.x.*粘贴/);
  assert.match(en, /covers all chats/);
});

test("both full boards fit the stage and remain visible through every focus move", () => {
  const { base, height, gap, top, margin } = layout;
  assert.ok(2 * base * height >= 1920 * 1080 * .85);
  for (let frame = 12 * 30; frame < 46.6 * 30; frame++) {
    const [l,r] = framing(frame / 30, keyframes);
    assert.ok(Math.abs(r.x - l.x - l.width - gap) < 1e-6);
    assert.equal(l.x, margin);
    assert.equal(r.x + r.width, 1920 - margin);
    for (const box of [l,r]) {
      assert.ok(box.width >= 1920 * .38 && box.width <= 1920 * .62);
    }
  }
  for (const t of [12, 15, 21.7, 25, 29.5, 32.6, 37, 40.8, 44.5, 45.8]) {
    for (const box of framing(t, keyframes)) {
      assert.equal(box.width, base);
      assert.ok(Math.abs(box.dx - box.x) < 1 && Math.abs(box.dy - top) < 1);
      assert.ok(Math.abs(box.scale * viewport.height - height) < 1);
      assert.ok(Math.abs(box.scale * viewport.width - base) < 1);
    }
  }
  assert.ok(captions.length <= 8);
  assert.ok(captions.reduce((sum,[from,to]) => sum + to - from, 0) < total / 2);
});
