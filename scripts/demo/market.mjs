// Original 960 × 540 artwork. The moon, bridge and skiff fit a central portrait crop.
export function market(ctx, t) {
  ctx.save();
  const phase = (t % 4) * Math.PI / 2, tau = 2 * Math.PI, { sin, cos } = Math;
  const ink = "#101338", night = "#242159", plum = "#4e2c5e", gold = "#ffd47c", coral = "#ff6554";
  const box = (c, x, y, w, h) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h); };
  const shape = (c, path) => { ctx.fillStyle = c; ctx.fill(new Path2D(path)); };
  const oval = (c, x, y, w, h = w) => {
    ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(x, y, w, h, 0, 0, tau); ctx.fill();
  };
  function wash(y, end, ...colors) {
    const g = ctx.createLinearGradient(0, y, 0, end);
    colors.forEach((c, i) => g.addColorStop(i / (colors.length - 1), c));
    return g;
  }
  function glow(x, y, size, color) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, size);
    g.addColorStop(0, color); g.addColorStop(1, color.slice(0, 7) + "00");
    box(g, x - size, y - size, size * 2, size * 2);
  }
  function lantern(x, y, k, cord = 15) {
    ctx.save(); ctx.translate(x, y); ctx.scale(k, k);
    ctx.rotate(.058 * sin(phase + x * .02)); box(ink, -1, 0, 2, cord); ctx.translate(0, cord + 28);
    glow(0, 0, 74, "#ff75478b"); box("#b12846", -1.6, 23, 3.2, 21);
    box(ink, -8, -30, 16, 60); oval("#cd2947", 0, 0, 21, 27);
    oval(wash(-26, 25, "#f93e39", "#ffb44d", "#ff5036"), 0, 0, 17, 26);
    oval("#ffe79399", -2, 0, 9, 25);
    for (let i = -2; i <= 2; i++) oval("#b026422e", 0, i * 8, 20 - i * i, 1);
    ctx.restore();
  }

  box(wash(0, 308, "#151f71", "#645cc1", "#ef759d", "#ffb873"), 0, 0, 960, 318);
  for (let i = 1; i < 58; i++) {
    oval("#fff4d5bb", (i * 131) % 941, (i * i * 3) % 139, .85 + .42 * sin(phase + i));
  }
  glow(453, 169, 227, "#ffab7da0");
  oval(wash(60, 280, "#fffadc", "#ffd789"), 453, 169, 107);
  shape("#ffb79a88", "M190 157q97 -7 107 -10l44 -1 46 4 -71 5zM470 187l73 -8 67 1 42 4zM387 106l19 -3h42z");
  shape("#ffcfaa", "M177 199l179 -9h37l53 3 -97 7zM507 150l96 -10 93 7z");
  shape("#a663a2", "M0 224L98 174 161 195 219 180 301 224 355 213 450 257 546 218 588 219 673 165 754 190 960 211V304H0Z");
  shape("#76509b", "M0 194L133 210 214 259 283 221 339 249 386 245 482 266 564 239 619 216 683 233 757 180 960 190V312H0Z");
  // Stepped tiled roofs on the far bank.
  function tower(x, y, scale, color) {
    ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale);
    box(color, -2, -34, 4, 40);
    for (let i = 0; i < 5; i++) {
      box(color, -16, 3, 32, 26);
      for (let j = -1; j < 2; j++) box("#ffc076", j * 9 - 2, 12, 4, 5);
      shape(color, "M-31 2Q-20 6 0 -10Q20 6 31 2Q25 11 0 10Q-25 11 -31 2");
      ctx.translate(0, 21); ctx.scale(1.07, 1.04);
    }
    ctx.restore();
  }
  tower(304, 184, .94, "#423681"); tower(575, 229, .53, "#664280");
  for (let i = 0; i < 32; i++) {
    const x = i * 31, y = 263 + 11 * sin(i * 7) - 18 * cos(i * .61);
    box(plum, x, y, 32, 315 - y);
    shape(night, `M${x - 4} ${y + 2}l18 -11 21 11z`);
    for (let j = 0; j < 3; j++) box((i + j) % 3 ? gold : coral, x + j * 9 + 2, y + 6, 5, 8);
  }
  box(wash(306, 540, "#ffa06f", "#b75191", "#5a47a3", "#20337e", "#101a51"), 0, 306, 960, 234);
  // Broken reflections. Phase shifts are periodic, ripple positions stay deterministic.
  for (let i = 0; i < 104; i++) {
    const u = (i * 19 % 107) / 107, y = 307 + u * 232 + 1.3 * sin(i + phase);
    const x = 453 + (44 + 77 * u) * sin(29 * i) + 9 * sin(phase + i);
    oval(i % 4 ? "#ffac68a0" : "#ffed94", x, y, 5 + 20 * (.6 + .4 * sin(i + phase * 2)), 1 + .8 * u);
    oval(i % 3 ? "#f5899770" : "#939bf186", (i * 79) % 888 + 8 * cos(i + phase), y, 9 + i % 27, 1.2);
  }
  shape(night, "M186 290Q451 204 732 307L723 332H580Q578 295 548 296Q523 296 521 320H509C511 239 393 239 393 320H381Q379 296 353 296Q325 291 322 331H180Z");
  shape("#ffac7b", "M389 320C389 233 513 233 513 320H509C511 239 393 239 393 320Z");
  shape(night, "M274 257Q451 204 635 265V268Q451 209 274 260Z");
  for (let x = 238; x <= 678; x += 18) {
    const y = 244 + .00085 * (x - 441) ** 2;
    box(night, x, y - 10, 2, 19);
    if (x % 54 === 22) oval(gold, x + 1, y - 10, 3);
  }
  for (let i = 0; i < 15; i++) oval("#ffe799", 407 + 7 * (i % 12), 303 + 3 * (i % 6), 5 + i % 9, .75);
  // A single lantern skiff gliding across the reflection.
  ctx.save(); ctx.translate(448 + 5 * sin(phase), 391 + 1.5 * cos(phase * 2));
  oval("#18194284", -1, 21, 82, 4);
  shape(ink, "M-89 -5Q-45 11 87 -3L65 13Q8 19 -63 13ZM-32 -24Q-24 -54 35 -41L49 -21Z");
  for (const x of [-27, -12, 27, 42]) box(ink, x, -25, 3, 31);
  box(ink, -59, -44, 2, 46); box(ink, -73, -44, 15, 2);
  lantern(-70, -44, .34); lantern(12, -22, .29, 0); ctx.restore();

  // Receding waterfront stalls and silhouettes in the foreground.
  shape(night, "M0 300H296L364 329 0 502ZM960 260H705L565 326 960 468Z");
  for (const direction of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const x = (direction === -1 ? 343 : 584) + direction * (i * i * 6);
      const y = 317 + i * 6;
      box(ink, x - 2, y - 5, 4, 18);
      oval(gold, x, y - 6, 2 + .6 * i); glow(x, y - 6, 12 + i * 3, "#ff8b4dbc");
      for (let j = 0; j < 9; j++) oval("#f98b7880", x + 5 * sin(phase + j), y + 23 + j * 6, 5 + i + 4 * cos(j), 1);
    }
  }
  function stall(x, y, s, flip) {
    ctx.save(); ctx.translate(x, y); ctx.scale(flip ? -s : s, s);
    box(wash(2, 145, "#a94754", "#ffad5f", "#ffdd8d"), 4, 0, 225, 157);
    box(ink, -1, -25, 9, 210); box(ink, 113, 0, 7, 162);
    shape(ink, "M-29 8L36 -51 247 -76V8Z");
    shape(wash(-61, 0, flip ? "#813057" : "#e04444", flip ? "#483067" : "#ac254a"), "M-29 3L39 -45 239 -65V3Z");
    for (let n = 0; n < 6; n++) shape("#ffc57836", `M${-24 + n * 50} 0l${67 - n * 10} -47h6L${-21 + n * 50} 0Z`);
    for (let i = 0; i < 6; i++) {
      const px = -19 + i * 43;
      shape(flip ? "#302053" : "#881c3d", `M${px} 2h41v29q-21 6 -41 0Z`);
      oval("#ffc99d", px + 21, 16, 7); oval(flip ? "#302053" : "#881c3d", px + 21, 16, 5.7);
    }
    for (const [px, py] of [[65, 95], [161, 103]]) {
      oval(plum, px, py, 11, 15); oval(plum, px, 139, 22, 38);
      if (flip) oval(plum, px + 9, py - 15, 7);
      else box(plum, px - 14, py - 15, 27, 8);
    }
    if (flip) {
      for (let i = 0; i < 5; i++) {
        ctx.save(); ctx.translate(105, 133); ctx.rotate((i - 2) * .21);
        box(ink, -1, -38, 2, 42);
        for (let j = 0; j < 3; j++) oval("#b53550", 0, -27 - j * 7, 3.5);
        ctx.restore();
      }
      box(ink, 99, 119, 13, 20);
    }
    for (let i = 0; i < 3; i++) {
      oval("#ffe791", 15 + i * 9, 108, 5, 6);
      box("#9f4846", 10, 108 + i * 9, 29, 9); box("#ff995a", 10, 108 + i * 9, 29, 1.5);
      oval("#fff7d652", 24 + 4 * sin(phase + i), 99 - i * 7, 1 + i * 2, 5);
    }
    box(ink, -8, 135, 251, 64); box("#a45059", 0, 145, 240, 4);
    lantern(20, 0, .9, 29); lantern(112, 3, .77, 19); lantern(203, -6, .88, 41);
    ctx.restore();
  }
  for (let i = 0; i < 4; i++) {
    const s = .23 + i * .17;
    stall(330 - i * i * 19, 288 - s * 138, s, true);
    stall(603 + i * i * 15, 286 - s * 138, s, false);
  }
  stall(195, 166, 1.37, true); stall(700, 147, 1.64, false);
  shape(ink, "M0 385L210 360 332 540H0ZM960 390L710 366 561 540H960Z");
  for (const [x, y, size] of [[170, 337, 1], [246, 372, .8], [726, 355, 1], [884, 308, 1.5], [806, 400, .8]]) {
    ctx.save(); ctx.translate(x, y); ctx.scale(size, size);
    if (x === 246 || x === 884) oval(ink, 9, -27, 12);
    oval(ink, 0, 0, 23, 29); shape(ink, "M-9 17H9V30Q38 36 41 68L52 226H-54L-43 62Q-42 38 -9 30Z");
    shape("#303064", "M-20 34Q9 24 33 47Q10 34 -20 34M-17 -15Q-6 -38 15 -22Q-6 -34 -17 -15");
    if (x === 170 || x === 884) shape(night, "M24 40Q15 79 -44 111L-43 119Q7 95 30 42Z");
    ctx.restore();
  }
  shape(ink, "M-5 0Q422 112 980 -46L980 -42Q422 116 -5 4Z");
  for (const [x, k] of [[58, 1.55], [181, 1.12], [282, .85], [365, .56], [442, .45], [515, .51], [602, .73], [699, 1], [823, 1.55], [937, 2.2]]) {
    const u = (x + 5) / 985;
    lantern(x, 224 * u - 270 * u * u + 1, k);
  }
  ctx.restore();
}
