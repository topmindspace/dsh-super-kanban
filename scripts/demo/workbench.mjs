// Coordinates are measured in the capture viewport. The seam and the lens
// share one motion curve so a button stays attached to the moving window.
import { director } from "./motion.mjs";
import { viewport, hostNames } from "./art.mjs";
const {width:W, height:H}=viewport;
const margin=6, gap=6, base=(1920-margin*2-gap)/2;
const top=64, height=Math.round(base*H/W);
export function hostLabel(art,host,side,x,cy) {
  const icon=host[side?"minimax-code":"deepseek-harness"];
  art.c.drawImage(icon,x+10,cy-27,54,54);
  return art.text(hostNames[side],x+71,cy+1,32,side?"white":"#19243b",660,"left",-.7);
}

// Positive leans left. Each push begins and finishes on the complete board.
// The last two values steer the centre of the crop, in source coordinates.
const moves=[
  [0,0,1,436,428],[4,0,1,436,428],
  [12.72,0,1,436,428],[13.38,.64,1.05,315,554],[14.04,.64,1.05,315,554],[14.71,0,1,436,428],
  [15.93,0,1,436,428],[16.84,-.92,1.04,436,362],[18.25,-.92,1.04,436,362],
  [19.17,-.83,1.03,436,428],[20.7,-.83,1.03,436,428],[21.4,0,1,436,428],
  [26.08,0,1,436,428],[26.91,.55,1.015,432,406],[28.18,.55,1.015,432,417],
  [28.66,0,1,436,428],[30.72,0,1,436,428],
  [31.27,-.57,1.03,434,516],[31.94,0,1,436,428],
  [33.41,0,1,436,428],[34.23,.78,1.14,570,309],[35.47,.78,1.14,570,309],[36.24,0,1,436,428],
  [37.22,0,1,436,428],[38.14,-.76,1.065,436,427],[39.91,-.76,1.065,436,427],[40.74,0,1,436,428],
  [40.96,0,1,436,428],[41.6,.9,1.05,540,445],[42.16,.9,1.05,540,490],
  [42.69,.6,1.04,475,542],[43.16,0,1,436,428],[43.68,-.26,1.035,575,287],[44.03,0,1,436,428]
];
export const layout={margin,gap,base,top,height};
export function framing(t,keyframes){
  const [lean,zoom,cx,cy]=keyframes(t,moves);
  return [0,1].map(side=>{
    const weight=(side?-1:1)*lean;
    const width=base+weight*219, x=side?1920-margin-width:margin;
    const scale=width/W*(weight>0?zoom:1);
    const bound=(n,min,max)=>Math.max(min,Math.min(max,n));
    const left=bound(cx*scale-width/2,0,W*scale-width);
    const up=bound(cy*scale-height/2,0,H*scale-height);
    return {side,x,width,scale,dx:x-left,dy:top-up};
  });
}

// A cut records the first frame AFTER a click. Only one cursor is visible.
export const edit=[
  [[11.19,"start"],[12,"overview"],[14.04,"opening"],[21.99,"start"],
    [22.72,"session"],[23.35,"sources"],[24.07,"tools"],[25.78,"before-scan"],
    [26.48,"settings"],[27.12,"automatic"],[27.85,"analysis"],[28.68,"enabled"],
    [28.84,"updated"],[30.23,"scanned"],[30.73,"details"],[32.55,"resume"],
    [33.61,"drawer"],[34.62,"reminder"],[35.61,"scheduled"],[36.52,"today"],[37,"follow"],
    [39.04,"picked"],[41.28,"review"],[42.74,"accept"],[43.43,"updated"],[43.63,"projects"]],
  [[11.48,"start"],[12.1,"overview"],[14.21,"opening"],[16.62,"split"],[17.06,"goal"],[18.23,"permission"],
    [19.06,"suggestions"],[20.65,"saved"],[21.02,"expanded"],[22.23,"start"],
    [22.92,"session"],[23.48,"sources"],[26.17,"session"],[27.28,"extracted"],[28.53,"inbox"],
    [29.4,"ai-confirm"],[30.13,"ai-result"],[31.08,"preview-scroll"],[31.74,"preview"],[32.57,"created"],
    [32.95,"updated"],[36.57,"today"],[37.04,"follow"],
    [37.74,"rank"],[38.47,"advice"],[40.36,"picked"],[41.49,"review"],[43.64,"done"],[44.95,"projects"]]
];

// A single line of editorial copy only when it adds something to the UI.
// The detailed tutorial is a separate selectable track.
export const captions=[
  [4.06,6.79,"选常用的一端安装，数据各自保存"],
  [9.22,11.71,"从侧栏打开看板，或在对话旁打开轻应用"],
  [12.36,15.36,"打开「河畔夜市」，先看项目全局"],
  [16.36,19.64,"一个目标，让 AI 拆成三项任务"],
  [23.49,26.12,"Codex   ·   Claude Code   ·   OpenCode   ·   WorkBuddy   ·   Antigravity"],
  [26.28,30.19,"我开启 AI 分析，让扫描结果更新到原卡"],
  [37.64,40.89,"第二天，AI 建议我先跟进短片"],
  [43.72,46.63,"图文验收了，短片还要接着剪"]
];

export function workbench(art,frames,tracks,host){
  const {c,rect,text,dot,clip,ease,clamp,keyframes,mix,fade}=art;
  const motion=director(art,frames,tracks);
  const marked=[];
  function mark(side,key,w,h) {
    const target=tracks[side].find(step=>step.key===key);
    const at=edit[side].find(([,name])=>name===key)?.[0];
    if(target?.x==null || !at)throw Error("Unrecorded pointer: "+key);
    marked.push({at,side,x:target.x,y:target.y,w,h});
  }
  mark(0,"opening",104,31);
  mark(1,"split",84,31);mark(1,"permission",98,34);mark(1,"suggestions",96,35);mark(1,"saved",126,36);
  mark(0,"session",93,32);
  mark(0,"sources",102,29);mark(0,"tools",124,31);
  mark(0,"settings",28,28);mark(0,"automatic",46,28);mark(0,"analysis",46,28);mark(0,"enabled",75,34);
  mark(1,"ai-confirm",87,36);mark(1,"ai-result",80,37);
  mark(1,"preview",24,24);mark(1,"created",79,34);
  mark(0,"drawer",0,0);mark(0,"reminder",91,33);mark(0,"scheduled",83,35);
  mark(1,"rank",111,34);mark(1,"advice",103,33);mark(1,"picked",88,33);
  mark(0,"review",0,0);mark(0,"accept",81,35);mark(1,"done",74,32);

  if(marked.some(({at},i)=>i && at<=marked[i-1].at))throw Error("Out-of-order demo pointer");

  function chrome(t,box,hint,active) {
    const {side,x,width}=box, dark=!!side, color=dark?"#63e9c8":"#345cde";
    rect(x,6,width,top-6,dark?"#252b34":"#eef4fc");
    const used=hostLabel(art,host,side,x,35);
    if(active)rect(x+20,top-4,used+48,3,color,2);
    if(hint) {
      const font=Math.min(28,(width-used-125)/[...hint].length);
      const len=text(hint,x+width-27,36,font,dark?"#bcefe6":"#3358ab",550,"right");
      if(!side && t>=28.84 && t<30.03){
        const p=(t-28.84)/1.19;
        c.save();c.strokeStyle=color;c.lineWidth=3;c.lineCap="round";
        c.beginPath();c.arc(x+width-52-len,35,10,p*10,p*10+4.6);c.stroke();c.restore();
        rect(x+width-27-len,59,len*p,3,color,2);
      }
    }
    rect(x,top-1,width,1,dark?"#ffffff18":"#22397414");
  }
  function pointer(x,y,u,side,opacity=1) {
    const color=side?"#4bdac2":"#245bff";
    c.save();c.translate(x,y);c.globalAlpha=opacity;
    const press=Math.exp(-((u*17)**2));
    if(u>-.095 && u<.1){
      const k=(u+.095)/.195;
      c.save();c.globalAlpha*=1-k;
      c.strokeStyle=color;c.lineWidth=4;c.beginPath();c.arc(0,0,13+34*k,0,2*Math.PI);c.stroke();c.restore();
    }
    // Offset the tip slightly so it never covers the label of a small target.
    c.translate(9,7);
    const s=.83-press*.14;c.scale(s,s);
    c.shadowBlur=7;c.shadowOffsetY=3;c.shadowColor="#0c19366a";
    const path=new Path2D("M0 0 L9 46 L19 32 L29 50 L38 45 L28 28 L45 25 Z");
    c.lineJoin="round"; c.lineWidth=4;
    c.fillStyle=side?"#eafffb":"#15213a";c.strokeStyle=side?"#182239":"#fff";
    c.stroke(path);c.fill(path);c.restore();
  }

  // Use the native host captures for setup. These contain no model responses.
  function setup(t,box) {
    const {side,x,width:w}=box;
    let img,field,cx,cy,at,px,py,hint;
    if(!side) {
      if(t<5.01) {
        img=host.start;field=613;cx=305;cy=293;
        at=4.98;px=53;py=138;hint="插件";
      } else if(t<6.03) {
        img=host.menu;field=645;cx=963;cy=297;
        at=5.99;px=996;py=96;hint="添加插件 → 安装第三方插件";
      } else if(t<7.86) {
        img=host.absolute;field=704-25*ease((t-6)/1.65);cx=640;cy=401;
        at=7.81;px=640;py=549;hint="预览版 · 填入本地插件目录";
      } else if(t<9.14) {
        img=host.success;field=708;cx=640;cy=401;
        at=9.08;px=640;py=558;hint="安装后立即启用";
      } else {
        img=host.sidebar;field=611;cx=305;cy=300;
        at=9.82;px=70;py=171;hint="左侧栏 → 任务看板";
      }
    } else {
      if(t<6.03) {
        img=host["mini-zip"];at=5.6;px=206;py=222;hint="校验并解压 ZIP";
      } else if(t<7.12) {
        img=host["mini-unzip"];hint="保留完整文件夹";
      } else if(t<9.12) {
        img=host["mini-plugins"];hint="放入 ~/.minimax/plugins/";
      } else if(t<10.49) {
        img=host["mm-tab"];at=10.46;px=218;py=126;hint="本地对话旁 → ＋ → 轻应用";
      } else {
        img=host["mm-picker"];at=11.44;px=386;py=85;hint="我的轻应用 → 使用";
      }
      field=img.width/2;cx=field/2;cy=img.height/4;
    }
    const scale=w/field;
    const dx=x+Math.min(0,Math.max(w-img.width*scale/2,w/2-cx*scale));
    const dy=top+Math.max(0,(height-img.height*scale/2)/2)+Math.min(0,Math.max(height-img.height*scale/2,height/2-cy*scale));
    rect(x,top,w,height,side&&t<9.12?"#1f1f1f":"#fff");
    c.save();clip(x,top,w,height,0);
    c.drawImage(img,dx,dy,img.width*scale/2,img.height*scale/2);
    if(at && t>=at-.49 && t<at+.14){
      const u=t-at,k=1-ease((u+.49)/.4);
      pointer(dx+px*scale+62*k,dy+py*scale+53*k,u,side,ease((u+.49)/.14)*(1-ease(u/.14)));
    }
    c.restore();
    return hint;
  }
  function board(t,box) {
    const {side,x,width,dx,dy,scale}=box;
    const list=edit[side];
    const i=list.findLastIndex(([at])=>at<=t);
    const [at,name]=list[i];
    const imgFor=key=>{
      if(key==="preview-scroll" && !frames[side][key])return frames[side][side?"ai-result":"inbox"];
      return frames[side][key];
    };
    c.save();clip(x,top,width,height,0);
    function paint(key) {
      const img=imgFor(key);
      const srcH=img.height*W/img.width;
      const ty=dy;
      const bottom=ty+srcH*scale;
      if(ty>top) c.drawImage(img,0,0,img.width,1,dx,top,W*scale,ty-top+.3);
      if(bottom<top+height)c.drawImage(img,0,img.height-1,img.width,1,dx,bottom-.3,W*scale,top+height-bottom+.3);
      c.drawImage(img,dx,ty,W*scale,srcH*scale);
    }
    const prev=list[i-1]?.[1], elapsed=t-at;
    const p=clamp(elapsed/(["overview","opening","sources","projects","start","follow","updated","resume"].includes(name)?.23:.14));
    const moving=(name==="projects"&&!side)||(name==="updated"&&!side&&t<32);
    const lifted=prev && elapsed<.27 && motion.reveal(name,prev,box,elapsed/.27,imgFor(name),imgFor(prev));
    if(!lifted){
      if(prev && p<1 && !moving){ paint(prev);c.globalAlpha=ease(p); }
      paint(name);
      c.translate(dx,dy);c.scale(scale,scale);
      motion.accents(t,side,name);
    }
    c.restore();
    if(!side && t>=26.48&&t<28.84)return "设置  /  自动扫描与 AI 分析";
    if(!side && t>=28.84&&t<32.55)return t<30.03?"自动扫描会话":"公众号稿 · 原卡已更新";
    if(side && t>=27.28&&t<32.95)return t<30.13?"提取当前会话":"开场压到 3 秒";
    if(side && t>=37.74&&t<41.48)return t<40.36?"AI 帮我排序":"短片 · 今日重点";
    if(t>=37 && t<39.04 && !side)return "次日 · 收到提醒";
    if(side && t>=19.06&&t<21.99)return "确认添加 3 项任务";
    if(name==="sources" || name==="tools") return side?"按需选择 pi、Grok Build":"从其他工具建卡";
    if(name==="overview")return "项目总览";
    if(t<12)return side?"打开轻应用":"打开看板";
    if(!side && name==="accept")return "人工确认验收";
    if(side && name==="done")return "已跟进 · 仍在剪辑";
    if(name==="projects" && t>=44.68)return side?"短片仍在进行中":"图文已验收";
    if(name==="updated" && side)return "短片已建卡";
    if((name==="drawer"||name==="scheduled"||name==="reminder")&&!side)return "核对营业时间 · 明天提醒";
    return "";
  }
  function follow(t,boxes) {
    const i=marked.findIndex(m=>m.at>=t-.09);
    if(i<0)return;
    const m=marked[i],prev=marked[i-1],u=t-m.at;
    const travel=prev?m.at-prev.at:2;
    const linked=prev && travel<=1.28 && m.side===prev.side;
    const lead=Math.min(.61,travel-.10);
    if(u< -lead)return;
    const box=boxes[m.side],s=box.scale;
    const k=ease((u+lead)/(lead*.67));
    const startX=linked?prev.x:m.x+(m.x>650?-57:67);
    const startY=linked?prev.y:m.y+(m.y>650?-48:58);
    const x=box.dx+mix(startX,m.x,k)*s;
    const y=box.dy+mix(startY,m.y,k)*s-23*Math.sin(k*Math.PI);
    const opacity=ease((u+lead)/.13)*(1-ease((u-.013)/.077));
    c.save();clip(box.x,top,box.width,height,0);
    // The target follows the camera. The pointer has its own approach curve.
    if(m.w && u<.04) {
      const a=ease((u+lead*.61)/.16)*(1-ease((u+.04)/.08));
      const pad=4+4*(1-a), w=m.w*s+2*pad, h=m.h*s+2*pad;
      c.save();c.globalAlpha=a;c.strokeStyle=m.side?"#4bdac2":"#245bff";c.lineWidth=3;
      c.beginPath();c.roundRect(box.dx+m.x*s-w/2,box.dy+m.y*s-h/2,w,h,10);c.stroke();c.restore();
    }
    pointer(x,y,u,m.side,opacity);
    c.restore();
  }
  // A constant baseline replaces intertitles. The current step rolls forward
  // in the same space as the previous step, including the jump to tomorrow.
  const stages=[[4,"安装打开"],[12,"项目总览"],[16,"智能拆分"],[22,"会话来源"],[26,"会话跟进"],[33,"设置提醒"],[37,"今日重点"],[41,"交付验收"]];
  function stage(t) {
    const current=stages.findLastIndex(([start])=>start<=t);
    const k=ease((t-stages[current][0])/.38);
    c.save();clip(0,1000,276,73,0);
    for(const i of [current-1,current]) {
      if(i<0)continue;
      const y=1037+44*(i===current?1-k:-k);
      c.globalAlpha=(i===current?k:1-k)*(1-ease((t-46.24)/.38));
      text(String(i+1).padStart(2,"0"),33,y,32,"#7ce1d0",650);
      text(stages[i][1],93,y,32,"#c6d6f2",580);
    }
    c.restore();
  }
  return function draw(t){
    const boxes=framing(t,keyframes);
    rect(0,0,1920,1080,fade(0,0,1920,500,["#101a32","#0f1729","#0b1e25"]));
    c.imageSmoothingQuality="high";
    for(const box of boxes) {
      c.save();clip(box.x,6,box.width,top+height-6,15);
      const inSetup=t<edit[box.side][0][0];
      const hint=inSetup?setup(t,box):board(t,box);
      chrome(t,box,hint,box.width>base+50);
      c.restore();
    }
    follow(t,boxes);
    stage(t);
    const cue=captions.find(([a,b])=>a<=t&&t<b);
    if(cue) {
      const [a,b,s]=cue;
      const k=ease((t-a)/.21)*(1-ease((t-b+.17)/.17));
      c.save();c.globalAlpha=k;
      text(s,960,1036+8*(1-k),a===23.49?40:43,"#f9fbff",570,"center",.2);
      c.restore();
    }
    rect(0,1075,1920*clamp((t-4)/43.25),5,fade(0,0,1920,0,["#437cf5","#4cc5ff","#68e8cb"]));
  };
}
