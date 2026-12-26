// Editorial motion on top of unmodified device captures. Both ends of a move
// come from measured DOM positions, including the cards that make room.
export function director(art,frames,tracks) {
  const {c,clip,rect,mix,ease,clamp} = art;
  const shots = tracks.map(track=>Object.fromEntries(track.map(step=>[step.key,step])));
  const same = (cards,title)=>cards.find(v=>v.title===title);
  function light(x,y,w,h,k,side) {
    if(k<=0 || k>=1)return;
    c.save();clip(x,y,w,h,0);
    const pos=x-w*.13+w*1.26*ease(k), span=w*.17;
    const g=c.createLinearGradient(pos-span,0,pos+span,0);
    const ca=side?"#43e9d0":"#4790ff";
    g.addColorStop(0,ca+"00");g.addColorStop(.44,ca+"2c");
    g.addColorStop(.50,"#63ebda50");g.addColorStop(.52,"#8efff269");
    g.addColorStop(.55,ca+"30");g.addColorStop(1,ca+"00");
    rect(x,y,w,h,g);
    c.restore();
  }
  function tile(img,card,x,y,k,opacity=1,accent=0) {
    c.save();c.globalAlpha*=clamp(opacity);
    c.translate(x+card.w/2,y+card.h/2);c.scale(k,k);
    const w=card.w,h=card.h;
    c.translate(-w/2,-h/2);
    if(accent>0) {
      c.shadowColor="rgba(6,29,65,"+(.33*accent)+")";
      c.shadowBlur=22;c.shadowOffsetY=12*accent;
      rect(0,0,w,h,"#ecfaff",13);c.shadowColor="transparent";
    }
    c.save();clip(0,0,w,h,13);
    c.drawImage(img,card.x*2,card.y*2,w*2,h*2,0,0,w,h);c.restore();
    if(accent>0) {
      c.globalAlpha*=accent;c.lineWidth=2.8;c.strokeStyle="#20c6a7";
      c.beginPath();c.roundRect(-1,-1,w+2,h+2,13);c.stroke();
    }
    c.restore();
  }
  // Rebuild just the lane surfaces from their empty lower margins.
  function clearCards(img,cards) {
    const cols = new Set(cards.map(v=>v.x));
    for(const x of cols) {
      const column=cards.filter(v=>v.x===x);
      const y=Math.min(...column.map(v=>v.y)), bottom=Math.max(...column.map(v=>v.y+v.h));
      const w=column[0].w;
      if(bottom>829)throw Error("No clear lane margin at "+bottom);
      c.drawImage(img,2*x,2*(bottom+15),w*2,2,x-5,y-5,w+10,bottom-y+15);
    }
  }
  function cards(t,side,key) {
    const to=shots[side][key]?.cards, image=frames[side][key];
    if(!to?.length)return;
    if(key==="opening") {
      if(t>=15.76)return;
      clearCards(image,to);
      for(const a of to){
        const shift=(a.x/872)*.47+(a.y-240)*.00113+side*.08;
        const k=clamp((t-14.11-shift)/.52);
        const enter=ease(k);
        tile(image,a,a.x,a.y+32*(1-enter),.935+.065*enter+.016*Math.sin(k*Math.PI),ease(k*1.9));
      }
      return;
    }
    const scan=!side && key==="updated" && t<32;
    const accepted=!side && key==="projects";
    const plan=side && key==="expanded";
    const video=side && key==="updated";
    if(!scan&&!accepted&&!plan&&!video)return;
    const begin=scan?28.84:accepted?43.63:plan?21.02:32.95;
    const length=scan?1.08:accepted?1.12:plan?.82:.73;
    const at=(t-begin)/length;
    if(at<0 || at>1.28)return;
    const prevKey=scan?"before-scan":accepted?"updated":plan?"opening":"expanded";
    const from=shots[side][prevKey].cards;
    const lead=scan?"核对公众号稿":accepted?"小红书图文":null;
    clearCards(image,to);
    const k=ease((at-.13)/.77);
    for(const a of to) {
      if(a.title===lead)continue;
      const old=same(from,a.title);
      if(old)tile(image,a,mix(old.x,a.x,k),mix(old.y,a.y,k),1);
      else {
        const delay=plan?Math.max(0,a.y-240)*.0015:0;
        const p=clamp((at-delay)/.7);
        tile(image,a,a.x-12*(1-ease(p)),a.y-36*(1-ease(p)),.90+.1*ease(p),ease(p*1.8),Math.sin(p*Math.PI)*.85);
      }
    }
    if(scan)light(15,182,842,638,at,0);
    if(!lead)return;
    const a=same(from,lead), b=same(to,lead);
    if(!a||!b||b.x<=a.x)throw Error("Unverified lane change: "+lead);
    const phase=clamp((at-.08)/.84), flight=Math.sin(phase*Math.PI);
    const x=mix(a.x,b.x,k), y=mix(a.y,b.y,k)-flight*(scan?62:113);
    const flash=Math.max(flight,.95*ease((at-.73)/.16)*(1-ease((at-.96)/.31)));
    const change=ease((phase-.56)/.34);
    if(change<1)tile(frames[side][prevKey],a,x,y,1+.17*flight,1,flash);
    if(change>0)tile(image,b,x,y,1+.17*flight,change,flash);
  }

  // Hold the host chrome still. Only the real dialog enters, slides or lifts.
  function reveal(key,prev,box,progress,img,previous) {
    const side=box.side, panel=shots[side][key]?.panel;
    if(!panel || shots[side][prev]?.panel || !previous)return false;
    const {x,y,w,h}=panel,k=ease(progress), drawer=w===540&&y===0;
    c.save();c.translate(box.dx,box.dy);c.scale(box.scale,box.scale);
    c.drawImage(previous,0,0,872,856);
    rect(0,0,872,856,"rgba(0,0,0,"+k*(side?.4:.145)+")");
    c.globalAlpha=k;
    if(drawer)c.translate(86*(1-k),0);
    else {c.translate(x+w/2,y+h/2+22*(1-k));c.scale(.955+.045*k,.955+.045*k);c.translate(-x-w/2,-y-h/2);}
    clip(x,y,w,h,drawer?0:16);
    c.drawImage(img,0,0,872,856);
    c.restore();
    return true;
  }

  function accents(t,side,key) {
    cards(t,side,key);
    if(side===1 && key==="suggestions")light(154,149,559,475,(t-19.1)/.79,1);
    if(side===1 && key==="advice")light(151,345,570,107,(t-38.5)/.75,1);
    if(side===0 && key==="accept")light(347,152,490,190,(t-42.76)/.61,0);
  }
  return {reveal,accents};
}
