/* =====================================================================
 * render.js — 화면 그리기 (게임 규칙은 건드리지 않고 state를 "보기만" 함)
 * ===================================================================== */
var EFD = (globalThis.EFD = globalThis.EFD || {});

EFD.Render = (function () {
  const C = EFD.CONFIG;
  let cv, ctx, W = 0, H = 0, dpr = 1, zoom = 1;
  const cam = { x: C.WORLD_W / 2, y: C.WORLD_H / 2, shake: 0, sx: 0, sy: 0 };
  let sandPattern = null, decor = [], decorSeed = -1;
  const parts = [];   // 파티클
  const decals = [];  // 바닥 핏자국
  const texts = [];   // 피해 숫자
  const muzzle = {};  // 총구 화염
  let flashRed = 0, flashWhite = 0;
  let localPid = "p1";
  let t = 0;

  function init(canvas) {
    cv = canvas;
    ctx = cv.getContext("2d");
    resize();
    window.addEventListener("resize", resize);
    sandPattern = makeSand();
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = W + "px"; cv.style.height = H + "px";
    // 짧은 쪽에 약 600 유닛, 긴 쪽은 최대 1300 유닛이 보이도록 (폰에서도 캐릭터가 너무 작지 않게)
    zoom = Math.max(Math.min(W, H) / 600, Math.max(W, H) / 1300);
  }

  // 사막 모래 바닥 무늬 (한 번만 만들어서 반복)
  function makeSand() {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#b8925f";
    g.fillRect(0, 0, 256, 256);
    let seed = 99;
    const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 900; i++) {
      const v = r();
      g.fillStyle = v < 0.5 ? `rgba(120,86,50,${0.06 + r() * 0.1})` : `rgba(235,205,150,${0.05 + r() * 0.1})`;
      const s = 1 + r() * 3;
      g.fillRect(r() * 256, r() * 256, s, s);
    }
    g.strokeStyle = "rgba(110,80,45,0.12)";
    g.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      g.beginPath();
      const y = r() * 256;
      g.moveTo(0, y);
      for (let x = 0; x <= 256; x += 32) g.lineTo(x, y + Math.sin(x / 40 + i) * 6);
      g.stroke();
    }
    return ctx.createPattern(c, "repeat");
  }

  function makeDecor(seed) {
    decor = [];
    let s = seed || 1;
    const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 420; i++) {
      const k = r();
      decor.push({
        x: r() * C.WORLD_W, y: r() * C.WORLD_H, rot: r() * 6.28, s: 0.6 + r() * 0.8,
        k: k < 0.35 ? "crack" : k < 0.6 ? "pebble" : k < 0.78 ? "bone" : k < 0.92 ? "shrub" : "skull",
      });
    }
    decorSeed = seed;
  }

  // ── 이벤트 → 연출 ───────────────────────────────────────
  function onEvent(e, state) {
    const me = state.players[localPid];
    const near = me ? Math.max(0, 1 - Math.hypot(e.x - me.x, e.y - me.y) / 900) : 0;
    switch (e.t) {
      case "shot":
        muzzle[e.pid] = 0.05;
        for (let i = 0; i < 2; i++) spark(e.x, e.y, e.a + (Math.random() - 0.5) * 0.6, 180 + Math.random() * 200, "#ffe08a", 0.1);
        if (e.pid === localPid) addShake(1.2);
        break;
      case "hit":
        for (let i = 0; i < (e.crit ? 7 : 4); i++) blood(e.x, e.y, 0.5);
        texts.push({ x: e.x + (Math.random() - 0.5) * 16, y: e.y - 10, v: e.dmg, crit: e.crit, life: 0.6 });
        if (texts.length > 80) texts.shift();
        break;
      case "kill":
        for (let i = 0; i < 10 + e.r / 2; i++) blood(e.x, e.y, 1);
        decals.push({ x: e.x, y: e.y, r: e.r * (0.9 + Math.random() * 0.6), rot: Math.random() * 6.28, a: 0.55, c: e.type === "spitter" ? "70,120,60" : "90,20,18" });
        if (decals.length > 260) decals.shift();
        break;
      case "explode":
        parts.push({ k: "ring", x: e.x, y: e.y, r: e.r, life: 0.35, max: 0.35 });
        parts.push({ k: "flash", x: e.x, y: e.y, r: e.r * 1.2, life: 0.12, max: 0.12 });
        for (let i = 0; i < (e.big ? 26 : 8); i++) {
          const a = Math.random() * 6.28;
          parts.push({ k: "fire", x: e.x, y: e.y, vx: Math.cos(a) * (60 + Math.random() * 260), vy: Math.sin(a) * (60 + Math.random() * 260), life: 0.4 + Math.random() * 0.3, max: 0.7, s: 4 + Math.random() * 8 });
        }
        if (e.big) {
          decals.push({ x: e.x, y: e.y, r: e.r * 0.7, rot: 0, a: 0.4, c: "30,22,16" });
          addShake(10 * near);
        } else addShake(1.5 * near);
        break;
      case "phurt":
        if (e.pid === localPid) { flashRed = 0.5; addShake(12); }
        for (let i = 0; i < 12; i++) blood(e.x, e.y, 1.2);
        break;
      case "pdie":
        for (let i = 0; i < 40; i++) blood(e.x, e.y, 2);
        if (e.pid === localPid) { addShake(20); flashRed = 1; }
        break;
      case "spark":
        for (let i = 0; i < 3; i++) spark(e.x, e.y, Math.random() * 6.28, 80 + Math.random() * 120, "#ffd27a", 0.15);
        break;
      case "splat":
        for (let i = 0; i < 6; i++) spark(e.x, e.y, Math.random() * 6.28, 40 + Math.random() * 100, "#8fdc5a", 0.3);
        break;
      case "levelup":
        parts.push({ k: "ring", x: e.x, y: e.y, r: 120, life: 0.5, max: 0.5, c: "255,220,120" });
        if (e.pid === localPid) flashWhite = 0.25;
        break;
      case "heal":
        parts.push({ k: "ring", x: e.x, y: e.y, r: 60, life: 0.5, max: 0.5, c: "120,255,140" });
        break;
      case "dash":
        parts.push({ k: "ring", x: e.x, y: e.y, r: 30, life: 0.25, max: 0.25, c: "220,220,255" });
        break;
      case "roar":
        addShake(8 * near + 2);
        parts.push({ k: "ring", x: e.x, y: e.y, r: 200, life: 0.6, max: 0.6, c: "255,60,60" });
        break;
      case "bossdie":
        addShake(16);
        flashWhite = 0.6;
        break;
    }
  }

  function addShake(v) { cam.shake = Math.min(24, cam.shake + v); }
  function blood(x, y, power) {
    const a = Math.random() * 6.28, sp = (40 + Math.random() * 160) * power;
    parts.push({ k: "dot", x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.4 + Math.random() * 0.3, max: 0.7, s: 2 + Math.random() * 3, c: "#7a1712" });
  }
  function spark(x, y, a, sp, c, life) {
    parts.push({ k: "line", x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life, max: life, c });
  }

  // ── 그리기 ─────────────────────────────────────────────
  function draw(state, dt, opts) {
    t += dt;
    opts = opts || {};
    if (state.seed !== decorSeed) makeDecor(state.seed);
    const me = state.players[localPid];
    if (parts.length > 900) parts.splice(0, parts.length - 900);

    // 카메라: 내 캐릭터 + 조준 방향으로 살짝 앞을 봄
    if (me) {
      const look = 90;
      const tx = me.x + Math.cos(me.a) * look, ty = me.y + Math.sin(me.a) * look;
      const k = 1 - Math.exp(-8 * dt);
      cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k;
    }
    cam.shake *= Math.exp(-10 * dt);
    cam.sx = (Math.random() - 0.5) * cam.shake;
    cam.sy = (Math.random() - 0.5) * cam.shake;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#1a120c";
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(W / 2 + cam.sx, H / 2 + cam.sy);
    ctx.scale(zoom, zoom);
    ctx.translate(-cam.x, -cam.y);
    const vw = W / zoom / 2 + 100, vh = H / zoom / 2 + 100;
    const inView = (x, y, r) => Math.abs(x - cam.x) < vw + r && Math.abs(y - cam.y) < vh + r;

    // 바닥
    ctx.fillStyle = sandPattern;
    ctx.fillRect(0, 0, C.WORLD_W, C.WORLD_H);
    // 맵 경계
    ctx.strokeStyle = "rgba(60,30,15,0.8)";
    ctx.lineWidth = 14;
    ctx.strokeRect(-7, -7, C.WORLD_W + 14, C.WORLD_H + 14);

    for (const d of decor) if (inView(d.x, d.y, 30)) drawDecor(d);

    for (const d of decals) {
      if (!inView(d.x, d.y, d.r)) continue;
      ctx.fillStyle = `rgba(${d.c},${d.a})`;
      ctx.beginPath();
      ctx.ellipse(d.x, d.y, d.r, d.r * 0.7, d.rot, 0, 6.28);
      ctx.fill();
    }

    // 탈출 지점
    const z = state.escape;
    if (z) drawEscape(z);

    // 경험치
    for (const g of state.gems) {
      if (!inView(g.x, g.y, 10)) continue;
      const s = 4 + Math.min(4, g.v);
      const bob = Math.sin(t * 5 + g.id) * 1.5;
      ctx.fillStyle = "rgba(140,255,160,0.25)";
      ctx.beginPath(); ctx.arc(g.x, g.y + bob, s + 4, 0, 6.28); ctx.fill();
      ctx.fillStyle = g.v >= 5 ? "#ffd35a" : "#8dff9e";
      ctx.beginPath();
      ctx.moveTo(g.x, g.y - s + bob); ctx.lineTo(g.x + s * 0.7, g.y + bob); ctx.lineTo(g.x, g.y + s + bob); ctx.lineTo(g.x - s * 0.7, g.y + bob);
      ctx.closePath(); ctx.fill();
    }

    // 그림자
    ctx.fillStyle = "rgba(40,25,10,0.28)";
    for (const e of state.enemies) if (inView(e.x, e.y, e.r)) { ctx.beginPath(); ctx.ellipse(e.x + 4, e.y + e.r * 0.6, e.r, e.r * 0.45, 0, 0, 6.28); ctx.fill(); }

    // 장애물
    for (const o of state.obstacles) if (inView(o.x, o.y, o.r * 1.4)) drawObstacle(o);

    // 좀비
    for (const e of state.enemies) if (inView(e.x, e.y, e.r + 20)) drawEnemy(e, state);

    // 플레이어
    for (const id in state.players) drawPlayer(state.players[id], id === localPid, dt);

    // 총알
    ctx.lineCap = "round";
    for (const b of state.bullets) {
      if (!inView(b.x, b.y, 30)) continue;
      ctx.strokeStyle = b.crit ? "#ff7a5a" : "#ffe9a0";
      ctx.lineWidth = b.crit ? 4 : 3;
      ctx.beginPath(); ctx.moveTo(b.x - b.vx * 0.022, b.y - b.vy * 0.022); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (const b of state.ebullets) {
      ctx.fillStyle = "rgba(140,230,90,0.35)";
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 5, 0, 6.28); ctx.fill();
      ctx.fillStyle = "#9cf06a";
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, 6.28); ctx.fill();
    }

    drawParticles(dt);
    drawTexts(dt);
    ctx.restore();

    // 화면 효과: 어두운 가장자리 + 체력 낮을 때 붉은 테두리
    const low = me && me.alive && me.hp <= 1;
    const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, low ? `rgba(120,0,0,${0.55 + Math.sin(t * 6) * 0.15})` : "rgba(10,5,0,0.55)");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
    if (flashRed > 0) { ctx.fillStyle = `rgba(180,20,10,${flashRed * 0.5})`; ctx.fillRect(0, 0, W, H); flashRed -= dt * 2; }
    if (flashWhite > 0) { ctx.fillStyle = `rgba(255,240,200,${flashWhite * 0.5})`; ctx.fillRect(0, 0, W, H); flashWhite -= dt * 2; }

    // 화면 밖 표시 (탈출 지점, 보스)
    if (z) edgeArrow(z.x, z.y, "#7dffb0", "탈출");
    const boss = state.boss && state.enemies.find((e) => e.id === state.boss);
    if (boss) edgeArrow(boss.x, boss.y, "#ff4a3a", "알파");

    if (opts.touch) drawSticks();
  }

  function drawDecor(d) {
    ctx.save();
    ctx.translate(d.x, d.y);
    ctx.rotate(d.rot);
    ctx.scale(d.s, d.s);
    switch (d.k) {
      case "crack":
        ctx.strokeStyle = "rgba(90,60,30,0.35)"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(-20, 0); ctx.lineTo(-6, 4); ctx.lineTo(4, -3); ctx.lineTo(20, 2); ctx.moveTo(4, -3); ctx.lineTo(9, -12); ctx.stroke();
        break;
      case "pebble":
        ctx.fillStyle = "rgba(110,85,60,0.6)";
        ctx.beginPath(); ctx.ellipse(0, 0, 5, 3.5, 0, 0, 6.28); ctx.fill();
        break;
      case "bone":
        ctx.strokeStyle = "rgba(235,225,200,0.75)"; ctx.lineWidth = 3; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(-9, 0); ctx.lineTo(9, 0); ctx.stroke();
        ctx.fillStyle = "rgba(235,225,200,0.75)";
        for (const sx of [-10, 10]) for (const sy of [-2, 2]) { ctx.beginPath(); ctx.arc(sx, sy, 2.4, 0, 6.28); ctx.fill(); }
        break;
      case "shrub":
        ctx.strokeStyle = "rgba(95,80,40,0.8)"; ctx.lineWidth = 1.5;
        for (let i = 0; i < 7; i++) { const a = (i / 7) * 6.28; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * 11, Math.sin(a) * 11); ctx.stroke(); }
        break;
      case "skull":
        ctx.fillStyle = "rgba(230,220,195,0.85)";
        ctx.beginPath(); ctx.arc(0, -2, 7, 0, 6.28); ctx.fill(); ctx.fillRect(-4, 2, 8, 5);
        ctx.fillStyle = "rgba(40,25,15,0.9)";
        ctx.beginPath(); ctx.arc(-2.5, -2, 1.8, 0, 6.28); ctx.arc(2.5, -2, 1.8, 0, 6.28); ctx.fill();
        break;
    }
    ctx.restore();
  }

  function drawObstacle(o) {
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.fillStyle = "rgba(40,25,10,0.3)";
    ctx.beginPath(); ctx.ellipse(8, 10, o.r * 1.05, o.r * 0.8, 0, 0, 6.28); ctx.fill();
    if (o.k === "wreck") {
      ctx.rotate(o.rot);
      const w = o.r * 1.9, h = o.r * 1.15;
      ctx.fillStyle = "#6b3a22";
      roundRect(-w / 2, -h / 2, w, h, 8); ctx.fill();
      ctx.fillStyle = "#8a4c2c";
      roundRect(-w / 2 + 4, -h / 2 + 4, w - 8, h - 8, 6); ctx.fill();
      ctx.fillStyle = "#2b2420";
      roundRect(-w * 0.18, -h / 2 + 6, w * 0.36, h - 12, 4); ctx.fill();
      ctx.fillStyle = "rgba(50,30,20,0.6)";
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(-w * 0.3 + i * w * 0.2, h * 0.1 * (i % 2 ? 1 : -1), 4 + i, 0, 6.28); ctx.fill(); }
      ctx.fillStyle = "#1c1714";
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) roundRect(sx * w * 0.32 - 7, sy * h / 2 - 4, 14, 8, 2), ctx.fill();
    } else {
      ctx.fillStyle = "#6d5a47";
      ctx.beginPath();
      const n = 9;
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * 6.28 + o.rot;
        const rr = o.r * (0.88 + 0.12 * Math.sin(i * 2.3 + o.rot * 3));
        i ? ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.fill();
      ctx.fillStyle = "#8a7560";
      ctx.beginPath(); ctx.ellipse(-o.r * 0.2, -o.r * 0.25, o.r * 0.55, o.r * 0.42, -0.4, 0, 6.28); ctx.fill();
      ctx.fillStyle = "rgba(255,240,210,0.12)";
      ctx.beginPath(); ctx.ellipse(-o.r * 0.3, -o.r * 0.35, o.r * 0.25, o.r * 0.16, -0.4, 0, 6.28); ctx.fill();
    }
    ctx.restore();
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawEnemy(e, state) {
    const cfg = C.ENEMIES[e.type];
    // 가장 가까운 플레이어 쪽을 바라봄
    let face = 0, best = 1e12;
    for (const id in state.players) {
      const p = state.players[id];
      if (!p.alive) continue;
      const d = (p.x - e.x) ** 2 + (p.y - e.y) ** 2;
      if (d < best) { best = d; face = Math.atan2(p.y - e.y, p.x - e.x); }
    }
    if (e.st === "charge") face = Math.atan2(e.dy, e.dx);
    const wob = Math.sin(t * 8 + e.id) * 0.12;
    ctx.save();
    ctx.translate(e.x, e.y);

    if (e.type === "bomber" && e.fuse > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 40);
      ctx.fillStyle = `rgba(255,120,40,${0.25 + pulse * 0.35})`;
      ctx.beginPath(); ctx.arc(0, 0, cfg.blastR * (1 - e.fuse / cfg.fuse) + e.r, 0, 6.28); ctx.fill();
    }
    if (e.type === "alpha" && e.st === "windup") {
      ctx.strokeStyle = "rgba(255,40,30,0.7)"; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(face) * 380, Math.sin(face) * 380); ctx.stroke();
    }

    ctx.rotate(face + wob);
    // 팔 (앞으로 뻗은 좀비 팔)
    ctx.strokeStyle = shade(cfg.color, -30);
    ctx.lineWidth = Math.max(4, e.r * 0.35);
    ctx.lineCap = "round";
    const reach = e.r * 1.25 + Math.sin(t * 10 + e.id) * 2;
    ctx.beginPath();
    ctx.moveTo(e.r * 0.2, -e.r * 0.55); ctx.lineTo(reach, -e.r * 0.45);
    ctx.moveTo(e.r * 0.2, e.r * 0.55); ctx.lineTo(reach - 3, e.r * 0.5);
    ctx.stroke();

    // 몸통
    ctx.fillStyle = e.flash > 0 ? "#fff" : cfg.color;
    ctx.strokeStyle = "rgba(20,10,5,0.75)";
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(0, 0, e.r, 0, 6.28); ctx.fill(); ctx.stroke();

    if (e.type === "brute" || e.type === "alpha") {
      ctx.fillStyle = shade(cfg.color, -25);
      ctx.beginPath(); ctx.arc(-e.r * 0.15, -e.r * 0.62, e.r * 0.45, 0, 6.28); ctx.arc(-e.r * 0.15, e.r * 0.62, e.r * 0.45, 0, 6.28); ctx.fill();
    }
    if (e.type === "alpha") {
      ctx.fillStyle = "#e8d9b0";
      for (let i = -2; i <= 2; i++) {
        const a = Math.PI + i * 0.35;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a - 0.1) * e.r * 0.9, Math.sin(a - 0.1) * e.r * 0.9);
        ctx.lineTo(Math.cos(a) * e.r * 1.35, Math.sin(a) * e.r * 1.35);
        ctx.lineTo(Math.cos(a + 0.1) * e.r * 0.9, Math.sin(a + 0.1) * e.r * 0.9);
        ctx.fill();
      }
    }
    if (e.type === "bomber") {
      ctx.fillStyle = "#3a2a20";
      ctx.fillRect(-e.r * 0.7, -e.r * 0.5, e.r * 0.6, e.r);
      ctx.fillStyle = e.fuse > 0 && Math.sin(t * 40) > 0 ? "#fff36a" : "#ff3a20";
      ctx.beginPath(); ctx.arc(-e.r * 0.4, 0, 3, 0, 6.28); ctx.fill();
    }
    if (e.type === "spitter") {
      ctx.fillStyle = "rgba(170,255,110,0.7)";
      ctx.beginPath(); ctx.arc(-e.r * 0.3, -e.r * 0.3, e.r * 0.3, 0, 6.28); ctx.arc(-e.r * 0.1, e.r * 0.4, e.r * 0.22, 0, 6.28); ctx.fill();
    }
    // 눈
    ctx.fillStyle = e.type === "spitter" ? "#d6ff5a" : "#ff3322";
    const er = Math.max(1.8, e.r * 0.13);
    ctx.beginPath(); ctx.arc(e.r * 0.5, -e.r * 0.28, er, 0, 6.28); ctx.arc(e.r * 0.5, e.r * 0.28, er, 0, 6.28); ctx.fill();
    ctx.restore();

    // 체력바 (다친 큰 좀비만)
    if ((e.type === "brute" || e.type === "spitter") && e.hp < e.maxHp) {
      const w = e.r * 2;
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(e.x - w / 2, e.y - e.r - 10, w, 4);
      ctx.fillStyle = "#d33"; ctx.fillRect(e.x - w / 2, e.y - e.r - 10, w * Math.max(0, e.hp / e.maxHp), 4);
    }
  }

  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.max(0, Math.min(255, (n >> 16) + amt)), g = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt)), b = Math.max(0, Math.min(255, (n & 255) + amt));
    return `rgb(${r},${g},${b})`;
  }

  function drawPlayer(p, isMe, dt) {
    if (!p.alive) {
      ctx.fillStyle = "rgba(90,20,18,0.8)";
      ctx.beginPath(); ctx.ellipse(p.x, p.y, 22, 15, 0.3, 0, 6.28); ctx.fill();
      ctx.fillStyle = "#4a3a2c";
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.9, 0, 6.28); ctx.fill();
      return;
    }
    if (p.iframe > 0 && p.dashT <= 0 && Math.floor(t * 20) % 2 === 0) return; // 무적 깜빡임
    ctx.fillStyle = "rgba(40,25,10,0.3)";
    ctx.beginPath(); ctx.ellipse(p.x + 4, p.y + p.r * 0.6, p.r, p.r * 0.45, 0, 0, 6.28); ctx.fill();

    if (p.dashT > 0) {
      ctx.fillStyle = "rgba(220,230,255,0.35)";
      for (let i = 1; i <= 3; i++) { ctx.beginPath(); ctx.arc(p.x - p.ddx * i * 14, p.y - p.ddy * i * 14, p.r * (1 - i * 0.18), 0, 6.28); ctx.fill(); }
    }

    // 자석 범위 (아주 옅게)
    if (isMe) {
      ctx.strokeStyle = "rgba(140,255,160,0.07)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.st.magnet, 0, 6.28); ctx.stroke();
    }

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.a);
    // 총
    ctx.fillStyle = "#222";
    ctx.fillRect(p.r * 0.3, -3.5, p.r + 12, 7);
    ctx.fillStyle = "#3a3a3a";
    ctx.fillRect(p.r * 0.3, -2, p.r + 4, 4);
    if (muzzle[p.id] > 0) {
      muzzle[p.id] -= dt;
      ctx.fillStyle = "rgba(255,220,120,0.95)";
      ctx.beginPath(); ctx.moveTo(p.r * 1.3 + 12, -6); ctx.lineTo(p.r * 1.3 + 30, 0); ctx.lineTo(p.r * 1.3 + 12, 6); ctx.fill();
    }
    // 몸
    ctx.fillStyle = p.hurt > 0 ? "#ff8a7a" : isMe ? "#d9b27a" : "#9fc0e0";
    ctx.strokeStyle = "#2a1a0e"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, 0, p.r, 0, 6.28); ctx.fill(); ctx.stroke();
    // 모자/두건
    ctx.fillStyle = isMe ? "#8a5a2e" : "#3e5f80";
    ctx.beginPath(); ctx.arc(-2, 0, p.r * 0.72, 0, 6.28); ctx.fill();
    ctx.fillStyle = "#b3261e";
    ctx.fillRect(-p.r * 0.75, -2, p.r * 0.5, 4);
    ctx.restore();

    // 재장전 원
    if (p.reloadT > 0) {
      const k = 1 - p.reloadT / p.st.reloadTime;
      ctx.strokeStyle = "rgba(255,230,150,0.9)"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 9, -Math.PI / 2, -Math.PI / 2 + k * 6.28); ctx.stroke();
    }
    if (!isMe) {
      ctx.fillStyle = "#fff"; ctx.font = "bold 12px sans-serif"; ctx.textAlign = "center";
      ctx.fillText(p.name, p.x, p.y - p.r - 10);
    }
  }

  function drawEscape(z) {
    const pulse = 0.5 + 0.5 * Math.sin(t * 3);
    ctx.fillStyle = `rgba(80,255,150,${0.08 + pulse * 0.07})`;
    ctx.beginPath(); ctx.arc(z.x, z.y, z.r, 0, 6.28); ctx.fill();
    ctx.setLineDash([16, 10]);
    ctx.lineDashOffset = -t * 30;
    ctx.strokeStyle = "rgba(120,255,170,0.8)"; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(z.x, z.y, z.r, 0, 6.28); ctx.stroke();
    ctx.setLineDash([]);
    // 진행도
    ctx.strokeStyle = "#7dffb0"; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.arc(z.x, z.y, z.r + 14, -Math.PI / 2, -Math.PI / 2 + (z.hold / z.need) * 6.28); ctx.stroke();
    // 구조 트럭
    ctx.save();
    ctx.translate(z.x, z.y);
    ctx.fillStyle = "#3d4a33"; roundRect(-44, -24, 88, 48, 8); ctx.fill();
    ctx.fillStyle = "#52623f"; roundRect(-40, -20, 52, 40, 6); ctx.fill();
    ctx.fillStyle = "#26302a"; roundRect(16, -18, 24, 36, 5); ctx.fill();
    ctx.fillStyle = "#e8f0c0"; ctx.font = "bold 13px sans-serif"; ctx.textAlign = "center";
    ctx.fillText("탈출", -14, 5);
    ctx.restore();
  }

  function edgeArrow(x, y, color, label) {
    const sx = (x - cam.x) * zoom + W / 2, sy = (y - cam.y) * zoom + H / 2;
    const m = 46;
    if (sx > m && sx < W - m && sy > m + 40 && sy < H - m) return;
    const cx = W / 2, cy = H / 2;
    const a = Math.atan2(sy - cy, sx - cx);
    const dx = Math.cos(a), dy = Math.sin(a);
    const kx = (W / 2 - m) / Math.abs(dx || 1e-6), ky = (H / 2 - m - 20) / Math.abs(dy || 1e-6);
    const k = Math.min(kx, ky);
    const ax = cx + dx * k, ay = cy + dy * k + 10;
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(a);
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-8, -11); ctx.lineTo(-3, 0); ctx.lineTo(-8, 11); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.fillStyle = color; ctx.font = "bold 12px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(label, ax - dx * 26, ay - dy * 26 + 4);
  }

  function drawParticles(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      const k = p.life / p.max;
      if (p.vx !== undefined) {
        p.x += p.vx * dt; p.y += p.vy * dt;
        const f = Math.exp(-5 * dt); p.vx *= f; p.vy *= f;
      }
      switch (p.k) {
        case "dot":
          ctx.fillStyle = p.c; ctx.globalAlpha = Math.min(1, k * 1.5);
          ctx.beginPath(); ctx.arc(p.x, p.y, p.s, 0, 6.28); ctx.fill();
          ctx.globalAlpha = 1;
          if (p.life < dt * 1.5 && decals.length < 400 && Math.random() < 0.3) decals.push({ x: p.x, y: p.y, r: p.s * 1.5, rot: 0, a: 0.35, c: "100,20,15" });
          break;
        case "line":
          ctx.strokeStyle = p.c; ctx.globalAlpha = k; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03); ctx.stroke();
          ctx.globalAlpha = 1;
          break;
        case "fire":
          ctx.fillStyle = k > 0.5 ? "#ffd25a" : k > 0.25 ? "#ff7a2a" : "#5a4030";
          ctx.globalAlpha = Math.min(1, k * 2);
          ctx.beginPath(); ctx.arc(p.x, p.y, p.s * (0.5 + k), 0, 6.28); ctx.fill();
          ctx.globalAlpha = 1;
          break;
        case "ring":
          ctx.strokeStyle = `rgba(${p.c || "255,190,90"},${k})`; ctx.lineWidth = 4 * k + 1;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (1 - k * 0.7), 0, 6.28); ctx.stroke();
          break;
        case "flash":
          ctx.fillStyle = `rgba(255,230,160,${k * 0.6})`;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.28); ctx.fill();
          break;
      }
    }
  }

  function drawTexts(dt) {
    ctx.textAlign = "center";
    for (let i = texts.length - 1; i >= 0; i--) {
      const tx = texts[i];
      tx.life -= dt;
      if (tx.life <= 0) { texts.splice(i, 1); continue; }
      tx.y -= 40 * dt;
      ctx.globalAlpha = Math.min(1, tx.life * 3);
      ctx.font = tx.crit ? "bold 17px sans-serif" : "bold 12px sans-serif";
      ctx.fillStyle = "#000";
      const v = tx.v >= 10 ? Math.round(tx.v) : tx.v;
      ctx.fillText(v, tx.x + 1, tx.y + 1);
      ctx.fillStyle = tx.crit ? "#ff6a3a" : "#fff3d0";
      ctx.fillText(v, tx.x, tx.y);
    }
    ctx.globalAlpha = 1;
  }

  function drawSticks() {
    const I = EFD.Input;
    for (const k of ["move", "aim"]) {
      const s = I.sticks[k];
      if (s.id === null) continue;
      ctx.strokeStyle = "rgba(255,240,210,0.35)"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(s.ox, s.oy, I.STICK_R, 0, 6.28); ctx.stroke();
      ctx.fillStyle = k === "aim" ? "rgba(255,120,80,0.5)" : "rgba(255,240,210,0.4)";
      ctx.beginPath(); ctx.arc(s.ox + s.vx * I.STICK_R, s.oy + s.vy * I.STICK_R, 26, 0, 6.28); ctx.fill();
    }
  }

  /** 내 캐릭터의 화면 좌표 (마우스 조준 계산용) */
  function screenOf(x, y) {
    return { px: (x - cam.x) * zoom + W / 2, py: (y - cam.y) * zoom + H / 2 };
  }

  function reset(state) {
    parts.length = 0; decals.length = 0; texts.length = 0;
    flashRed = flashWhite = 0; cam.shake = 0;
    const me = state && state.players[localPid];
    if (me) { cam.x = me.x; cam.y = me.y; }
  }

  return {
    init, draw, onEvent, screenOf, reset, resize,
    setLocal(id) { localPid = id; },
    get zoom() { return zoom; },
  };
})();
