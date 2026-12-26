// Browser-only, deterministic artwork. All positions use 1920 × 1080 design pixels.
import { footage, hostIcons, total, title, titleEn } from "./art.mjs";
import { workbench, layout, hostLabel } from "./workbench.mjs";

const ink = "#10162f", blue = "#315ce8", mint = "#67e8ce";
const clamp = x => Math.max(0, Math.min(1, x));
const ease = x => clamp(x) ** 3 * (10 + clamp(x) * (-15 + 6 * clamp(x)));
function mix(a, b, amount) { return a + (b - a) * amount; }
export function keyframes(t, stops) {
  let i = stops.findIndex(row => row[0] > t);
  if (i < 0) return stops.at(-1).slice(1);
  if (i === 0) return stops[0].slice(1);
  const [a, ...from] = stops[i - 1], [b, ...to] = stops[i];
  return from.map((v, j) => mix(v, to[j], ease((t - a) / (b - a))));
}
function context(canvas) {
  const c = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  const rect = (x, y, w, h, fill, r = 0) => {
    c.fillStyle = fill;
    if (!r) return c.fillRect(x,y,w,h);
    c.beginPath(); c.roundRect(x,y,w,h,r); c.fill();
  };
  const text = (s, x, y, sz, color, weight = 500, align = "left", space = 0, family) => {
    c.fillStyle = color;
    c.font = weight + " " + sz + 'px ' + (family || '"Helvetica Neue", Arial, "PingFang SC", sans-serif');
    c.textAlign = align; c.textBaseline = "middle"; c.letterSpacing = space + "px";
    c.fillText(s, x, y);
    return c.measureText(s).width;
  };
  const fade = (x,y,w,h, colors) => {
    const g = c.createLinearGradient(x,y,x + w,y + h);
    colors.forEach((col, i) => g.addColorStop(i / (colors.length - 1), col));
    return g;
  };
  function clip(x,y,w,h,r) { c.beginPath(); c.roundRect(x,y,w,h,r); c.clip(); }
  function shadow(x,y,w,h,r,fill, color = "#05091d48") {
    c.save(); c.shadowColor = color; c.shadowOffsetY = 15; c.shadowBlur = 44;
    rect(x,y,w,h,fill,r); c.restore();
  }
  function dot(x,y,r,color) { c.fillStyle = color; c.beginPath(); c.arc(x,y,r,0,2*Math.PI); c.fill(); }
  function play(x,y,color) {
    c.fillStyle = color; c.beginPath(); c.moveTo(x-9,y-14); c.lineTo(x+14,y); c.lineTo(x-9,y+14); c.fill();
  }
  return { c, rect, clip, text, dot, shadow, fade, play, mix, keyframes, ease, clamp, ink, blue, mint };
}

export async function studio(tracks) {
  const canvas = document.createElement("canvas");
  canvas.width = 1920; canvas.height = 1080;
  const art = context(canvas);
  const {c,rect,clip,text,dot,shadow,fade,play} = art;
  const load = async src => {
    const img = new Image(); img.src = src; await img.decode(); return img;
  };
  const logo = await load("/icon.svg");
  // Decode UI frames once. The encoder requests frames in presentation order.
  const frames = await Promise.all(tracks.map(async (track, j) => {
    const shots = {};
    for (const {key} of track) shots[key] = await load("/" + (j ? "minimax-" : "dsh-") + key + ".png");
    return shots;
  }));
  const host = {};
  for (const path of [...footage,...hostIcons]) host[path.split(".")[0]] = await load("/"+path);

  // The five pieces are cropped from the repository's own SVG, keeping its
  // gradient, highlight marks and exact final proportions.
  function mark(t,animated) {
    const parts=[[7,7,7,13,-65,-34],[7,20,7,9,-51,43],[15,7,6,17,-8,-58],[22,7,7,10,45,-43],[22,18,7,11,63,30]];
    if(!animated || t>1.03){c.drawImage(logo,51,60,136,136);return;}
    for(const [i,[x,y,w,h,ox,oy]] of parts.entries()) {
      const k=ease((t-.065*i)/.67), p=136/36, u=logo.width/36;
      c.save();c.globalAlpha*=k;
      c.drawImage(logo,x*u,y*u,w*u,h*u,51+x*p+ox*(1-k),60+y*p+oy*(1-k),w*p,h*p);
      c.restore();
    }
  }

  // The ribbon is a stack of individual strokes, rendered at output resolution.
  // It only lives on the covers and bookends. The demo uses the full frame.
  function backdrop(t) {
    rect(0,0,1920,1080,fade(155,256,1550,200,["#fbfcff","#edf4ff","#c7e3ff"]));
    for (const [x,y,r,col] of [[1660,810,676,"#85f4df"],[1218,32,889,"#a7bcff"]]) {
      const g=c.createRadialGradient(x,y,0,x,y,r);
      g.addColorStop(0,col);g.addColorStop(1,col+"00");rect(0,0,1920,1080,g);
    }
    const shift=30*Math.sin(t*1.53);
    for(let i=0;i<77;i++) {
      c.strokeStyle="hsl("+(232-i*.89)+" 89% "+(65+i*.15)+"% / .67)";
      c.lineWidth=1.68;
      c.beginPath();c.moveTo(25+i*6,1110);
      c.bezierCurveTo(1130+i*3,1120-3.9*i,938+shift,570+i*4.7,1242,443+i*2);
      c.bezierCurveTo(1500,280+i*2.7,1046+i*3.7,124+shift,1950,-170+i*4);
      c.stroke();
    }
  }

  function windowCard(side,x,y,angle,en,closing,open) {
    const top=layout.top-layout.margin;
    const w=mix(854,layout.base,open), h=mix(404,layout.height+top,open), r=mix(23,15,open);
    const dest=layout.margin+side*(layout.base+layout.gap);
    const paper=side?"#252b34":"#eef4fc";
    c.save(); c.translate(mix(x,dest,open),mix(y,layout.margin-79,open)); c.rotate(angle*(1-open));
    shadow(0,0,w,h,r,paper,"#132a5860");
    clip(0,0,w,h,r);
    rect(0,0,w,top,paper);
    hostLabel(art,host,side,0,top/2);
    const tag=closing?(side?"短片仍在进行中":"图文已验收"):(side?(en?"Mini app":"轻应用"):(en?"Plugin":"插件"));
    text(tag,w-27,top/2+1,28,side?"#bcefe6":"#3358ab",550,"right");
    // Keep the entire width of the client, with all four lane headings.
    const img=frames[side][closing ? "projects" : "opening"];
    c.drawImage(img,0,0,img.width,Math.min(img.height,img.width*(h-top)/w),0,top,w,h-top);
    c.restore();
  }
  function hero(t,mode,open=0) {
    const en=mode==="en", banner=en||mode==="zh", closing=mode==="end";
    const movie=mode==="start"||closing;
    const move=mode==="start"?1-ease(t/.78):0;
    backdrop(t);
    if(open>0){
      c.save();c.globalAlpha=open;
      rect(0,0,1920,1080,fade(0,0,1920,500,["#101a32","#0f1729","#0b1e25"]));
      c.restore();
    }
    c.save();c.translate(0,banner?0:79);
    c.save();c.globalAlpha=1-open;c.translate(-110*open,0);
    mark(t,movie);
    text(en?"From AI chats to finished work":"从 AI 会话到项目交付",182,129,37,"#304b8f",600,"left",-.48);
    const sw=text("Super",84,287+move*18,128,ink,750,"left",-6.4);
    text("Kanban",sw+117,284+move*18,135,blue,"italic 400","left",-6.2,"Georgia, serif");
    const primary=closing?"和 AI 一起，把项目做好。":en?titleEn:title;
    const line2=closing?"Plan, track and deliver with AI.":en?title:titleEn;
    text(primary,90,429+move*20,en?59:closing?70:82,ink,700,"left",en?-2:-1.8);
    text(line2,94,518+move*24,en?41:45,"#43577b",500,"left",-1);
    const labels=en?["Manage projects","Plan with AI","Track across tools","Review work"]:["项目管理","智能规划","跨工具跟进","交付验收"];
    let x=94;
    for(const [i,label] of labels.entries()) {
      if (i) { dot(x+(en?16:25),630,4,"#80a4e6"); x+=en?32:50; }
      x+=text(label,x,630+move*25,en?27.5:39,blue,650,"left",en?-.78:-.3);
    }
    if(banner) {
      const w=en?423:420;
      rect(90,716,w,91,ink,48);play(139,762,"white");
      text(en?"Watch demo":"观看双端演示",177,762,en?33:31,"white",600);
      text("00:"+total,90+w-31,762,30,"#c9daff",530,"right",-.5);
      text(en?"Local sessions":"本机会话来源",548,741,29,"#40587d",550);
      text(en?"Codex, Claude Code…":"Codex、Claude Code 等",548,787,30,ink,600,"left",-.5);
    } else if(closing) {
      text("github.com/topmindspace/dsh-super-kanban",94,768,36,"#273c69",530,"left",-.43);
    } else if(movie) {
      const k=ease((t-.28)/.48);
      c.save();c.globalAlpha*=k;
      text("长文、图文、短片，今天先跟进哪项？",94,765+14*(1-k),39,"#304b8f",570,"left",-.45);
      c.restore();
    } else {
      text("双端演示    /    00:"+total,96,764,37,"#344b79",610);
    }
    c.restore();
    const sway=movie?Math.sin(t*1.46)*6:0;
    windowCard(0,940+move*110,66+sway,-.034,en,closing,open);
    windowCard(1,996+move*145,436-sway,.022,en,closing,open);
    c.restore();
  }
  const draw=workbench(art,frames,tracks,host);
  function film(t) {
    if(t<4)hero(t,"start",ease((t-2.48)/.87));
    else if(t<46.63)draw(t);
    else hero(Math.max(0,t-47.25),"end",1-ease((t-46.63)/.8));
  }
  return function render(which,type="png") {
    c.save();
    if(typeof which==="number") film(which);
    else hero(2,which);
    c.restore();
    const result=which==="zh"||which==="en"?document.createElement("canvas"):canvas;
    if(result!==canvas) {
      result.width=1920;result.height=900;
      result.getContext("2d").drawImage(canvas,0,0);
    }
    return result.toDataURL("image/"+type,.96).split(",")[1];
  };
}
