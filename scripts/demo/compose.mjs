import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { score, stamp, subtitles, timeline, total, footage, hostIcons, title } from "./art.mjs";

const source = fileURLToPath(new URL("./", import.meta.url));
const fps = 30;
async function stage(browser, dir, tracks) {
  const page = await browser.newPage();
  const files = new Map([["icon.svg",join(source,"../../icon.svg")]]);
  for (const module of ["studio.mjs","workbench.mjs","art.mjs","motion.mjs"]) files.set(module,join(source,module));
  for (const file of hostIcons) files.set(file,join(source,"../../docs/media",file));
  for (const file of footage) files.set(file,join(source,"footage",file));
  for (const [side, track] of tracks.entries()) for (const {key} of track) {
    const name = (side ? "minimax-" : "dsh-") + key + ".png";
    files.set(name,join(dir,name));
  }
  // All requests are served in memory or from the explicit local allowlist.
  await page.route("**/*", route => {
    const name = route.request().url().slice("https://studio.invalid/".length);
    if (!name) return route.fulfill({ contentType:"text/html", body:'<!doctype html><html lang="zh-CN"></html>' });
    if (!files.has(name)) return route.abort();
    if (name === "icon.svg") {
      const svg = readFileSync(files.get(name),"utf8").replace('width="36" height="36"','width="512" height="512"');
      return route.fulfill({contentType:"image/svg+xml",body:svg});
    }
    return route.fulfill({path: files.get(name), ...(name.endsWith(".mjs") ? {contentType:"text/javascript"} : {})});
  });
  await page.goto("https://studio.invalid/");
  await page.evaluate(async tracks => {
    const {studio} = await import("/studio.mjs");
    window.render = await studio(tracks);
  }, tracks);
  return page;
}

function metadata(dir) {
  const chapters = [";FFMETADATA1","title=Super Kanban · " + title];
  let time = 0, vtt = "WEBVTT\n";
  for (const [d,zh,en] of score) {
    const label = zh + " / " + en;
    chapters.push("[CHAPTER]","TIMEBASE=1/1000","START="+time*1000,"END="+(time+d)*1000,"title="+label);
    vtt += "\n"+stamp(time)+" --> "+stamp(time+d)+"\n"+label+"\n";
    time += d;
  }
  writeFileSync(join(dir,"chapters.txt"), chapters.join("\n")+"\n");
  writeFileSync(join(dir,"dual.zh.chapters.vtt"), vtt);
  for (const lang of ["zh","en"]) writeFileSync(join(dir,"dual."+lang+".vtt"), subtitles(lang));
}

async function encode(dir, render) {
  metadata(dir);
  const encoder = spawn("ffmpeg", ["-v","error","-y","-f","image2pipe","-framerate",String(fps),"-c:v","mjpeg","-i","pipe:0",
    "-i",join(source,"river.m4a"),"-i","chapters.txt","-i","dual.zh.vtt","-i","dual.en.vtt",
    // Repeat four bars of the original 120 BPM cue, keeping the ending intact.
    "-filter_complex","[1:a]asplit=2[intro][rest];[intro]atrim=end=12,afade=t=out:st=11.994:d=0.006[a];" +
      "[rest]atrim=start=4:end=42,asetpts=PTS-STARTPTS,afade=t=in:d=0.006[b];[a][b]concat=n=2:v=0:a=1,volume=-1.5dB[music]",
    "-map","0:v","-map","[music]","-map","3:s","-map","4:s","-map_metadata","2","-map_chapters","2",
    "-c:v","libx264","-vf","scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p",
    "-colorspace","bt709","-color_primaries","bt709","-color_trc","bt709","-crf","17","-preset","medium",
    "-c:a","aac","-b:a","192k","-c:s","mov_text","-metadata:s:s:0","language=zho","-metadata:s:s:1","language=eng",
    "-disposition:s:0","0","-disposition:s:1","0","-movflags","+faststart","dual.mp4"],
    {cwd:dir,stdio:["pipe","ignore","inherit"]});
  const done = once(encoder,"close");
  let failure;
  encoder.stdin.on("error", err => { failure = err; });
  try {
    for (let i=0;i<total*fps;i++) {
      if (failure) throw failure;
      if (!encoder.stdin.write(await render(i/fps,"jpeg"))) await once(encoder.stdin,"drain");
      if ((i+1)%(fps*6)===0) console.log("Rendered", (i+1)/fps, "/", total, "s");
    }
  } finally { encoder.stdin.end(); }
  if ((await done)[0] !== 0) throw new Error("Video encoding failed");
  const info = JSON.parse(execFileSync("ffprobe",["-v","error","-show_streams","-show_chapters","-of","json","dual.mp4"],{cwd:dir}));
  const [video, audio, zh, en] = info.streams;
  if (video.codec_name !== "h264" || video.width !== 1920 || video.height !== 1080 ||
      +video.nb_frames !== total*fps || audio.codec_name !== "aac" ||
      ![video,audio,zh,en].every(s=>Math.abs(Number(s.duration)-total)<.05) ||
      zh.tags.language !== "zho" || en.tags.language !== "eng" || info.chapters.length !== score.length)
    throw new Error("Unexpected streams, duration or chapter count");
}

export async function compose(browser, dir, takes, samples = null) {
  const page = await stage(browser,dir,timeline(takes));
  const render = async (key,type) => Buffer.from(await page.evaluate(([k,t])=>window.render(k,t),[key,type]),"base64");
  try {
    for (const lang of ["zh","en"]) writeFileSync(join(dir,"cover."+lang+".png"),await render(lang,"png"));
    writeFileSync(join(dir,"dual.jpg"),await render("poster","jpeg"));
    if (samples) {
      for (const t of samples) writeFileSync(join(dir,"sample-"+t+".jpg"),await render(t,"jpeg"));
      return;
    }
    await encode(dir,render);
    const docs = join(source,"../../docs");
    mkdirSync(join(docs,"media"), {recursive:true});
    for (const suffix of ["mp4","jpg","zh.chapters.vtt","zh.vtt","en.vtt"])
      copyFileSync(join(dir,"dual."+suffix),join(docs,"media/super-kanban-dual."+suffix));
    for (const image of ["dsh-follow.png","minimax-preview.png","dsh-projects.png","minimax-projects.png","dsh-details.png","minimax-advice.png"])
      copyFileSync(join(dir,image),join(docs,"screenshots",image));
    copyFileSync(join(dir,"cover.zh.png"),join(docs,"cover.png"));
    copyFileSync(join(dir,"cover.en.png"),join(docs,"cover.en.png"));
    console.log("Verified", total, "seconds in", score.length, "chapters.");
  } finally { await page.close(); }
}
