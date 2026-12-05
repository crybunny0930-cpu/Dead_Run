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
  let flashRed = 0, flashWhite = 0, floorFade = 0;
  let curFl = 0;      // 지금 내가 있는 층 (0 = 1층)
  const objFlash = {}; // 맞은 가구 번쩍임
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
    const T = C.TOWN, tx1 = T.x0 + T.step * (T.n - 1), ty1 = T.y0 + T.step * (T.n - 1);
    for (let i = 0; i < 1500; i++) {
      const k = r();
      const d = {
        x: r() * C.WORLD_W, y: r() * C.WORLD_H, rot: r() * 6.28, s: 0.6 + r() * 0.8,
        k: k < 0.35 ? "crack" : k < 0.6 ? "pebble" : k < 0.78 ? "bone" : k < 0.92 ? "shrub" : "skull",
      };
      if (d.x > T.x0 - 80 && d.x < tx1 + 80 && d.y > T.y0 - 80 && d.y < ty1 + 80) continue; // 도시 안은 건너뜀
      decor.push(d);
    }
    decorSeed = seed;
  }

  // ── 이벤트 → 연출 ───────────────────────────────────────
  function onEvent(e, state) {
    const me = state.players[localPid];
    const near = me ? Math.max(0, 1 - Math.hypot(e.x - me.x, e.y - me.y) / 900) : 0;
    if (e.t === "floor") {
      if (e.pid === localPid) floorFade = 0.45;
      return;
    }
    // 다른 층에서 일어난 일은 안 보임 (폭발만 살짝 흔들림)
    if (e.fl !== undefined && me && e.fl !== (me.fl || 0)) {
      if (e.t === "explode") addShake(3 * near);
      return;
    }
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
        decals.push({ x: e.x, y: e.y, fl: e.fl || 0, r: e.r * (0.9 + Math.random() * 0.6), rot: Math.random() * 6.28, a: 0.55, c: e.type === "spitter" ? "70,120,60" : "90,20,18" });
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
          decals.push({ x: e.x, y: e.y, fl: e.fl || 0, r: e.r * 0.7, rot: 0, a: 0.4, c: "30,22,16" });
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
      case "objhit": {
        objFlash[e.id] = 0.08;
        const col = OBJ_COL[e.k] || "#8a7a6a";
        for (let i = 0; i < 3; i++) chunk(e.x, e.y, col, 60 + Math.random() * 120, 3);
        break;
      }
      case "smash": {
        const col = OBJ_COL[e.k] || "#8a7a6a";
        const n = Math.min(22, 8 + (e.w * e.h) / 260);
        for (let i = 0; i < n; i++) chunk(e.x + (Math.random() - 0.5) * e.w, e.y + (Math.random() - 0.5) * e.h, col, 60 + Math.random() * 220, 3 + Math.random() * 5);
        for (let i = 0; i < 5; i++) parts.push({ k: "smoke", x: e.x + (Math.random() - 0.5) * e.w, y: e.y + (Math.random() - 0.5) * e.h, life: 0.6, max: 0.6, s: 10 + Math.random() * 12 });
        decals.push({ x: e.x, y: e.y, fl: e.fl || 0, r: Math.max(e.w, e.h) * 0.45, rot: Math.random() * 6.28, a: 0.35, c: "55,42,30" });
        addShake(2.5 * near);
        break;
      }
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
  function chunk(x, y, c, sp, s) {
    const a = Math.random() * 6.28;
    parts.push({ k: "chunk", x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.5 + Math.random() * 0.4, max: 0.9, s, c, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 14 });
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
    const rIn = (x, y, w, h) => x < cam.x + vw && x + w > cam.x - vw && y < cam.y + vh && y + h > cam.y - vh;
    drawTown(state, rIn);

    curFl = me ? me.fl || 0 : 0;
    // 1층(바깥 포함)
    drawLayer(state, 0, rIn, inView, dt);
    if (curFl === 0) drawParticles(dt);
    drawRoofs(state, rIn, dt);

    // 2층 이상에 있으면: 바깥을 어둡게 하고 내 건물의 그 층만 그림
    if (curFl > 0 && me) {
      const b = state.buildings.find((q) => (q.floors || 1) > curFl && me.x > q.x && me.x < q.x + q.w && me.y > q.y && me.y < q.y + q.h);
      ctx.fillStyle = "rgba(10,6,3,0.62)";
      ctx.fillRect(cam.x - vw, cam.y - vh, vw * 2, vh * 2);
      if (b) {
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        ctx.fillRect(b.x + 14, b.y + 16, b.w, b.h);
        ctx.fillStyle = "#8b6c50";
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeStyle = "rgba(0,0,0,0.13)"; ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = b.x + 18; x < b.x + b.w; x += 18) { ctx.moveTo(x, b.y); ctx.lineTo(x, b.y + b.h); }
        ctx.stroke();
        ctx.save();
        ctx.beginPath(); ctx.rect(b.x - 1, b.y - 1, b.w + 2, b.h + 2); ctx.clip();
        drawLayer(state, curFl, rIn, inView, dt);
        drawParticles(dt);
        ctx.restore();
        // 층 표시
        ctx.font = "900 15px sans-serif"; ctx.textAlign = "center";
        ctx.fillStyle = "rgba(255,240,210,0.55)";
        ctx.fillText(`${curFl + 1}층`, b.x + b.w / 2, b.y - 10);
      } else drawParticles(dt);
    }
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
    if (floorFade > 0) { ctx.fillStyle = `rgba(0,0,0,${floorFade})`; ctx.fillRect(0, 0, W, H); floorFade -= dt * 1.5; }
    if (flashWhite > 0) { ctx.fillStyle = `rgba(255,240,200,${flashWhite * 0.5})`; ctx.fillRect(0, 0, W, H); flashWhite -= dt * 2; }

    // 화면 밖 표시 (탈출 지점, 보스)
    const z = state.escape;
    if (z) edgeArrow(z.x, z.y, "#7dffb0", "탈출");
    const boss = state.boss && state.enemies.find((e) => e.id === state.boss);
    if (boss) edgeArrow(boss.x, boss.y, "#ff4a3a", "알파");

    if (opts.touch) drawSticks();
    if (opts.map) drawMap(state);
  }

  // ── 도시 그리기 ─────────────────────────────────────────
  const GROUND = { yard: "#a59566", concrete: "#958c7f", asphalt: "#55504a", dirt: "#a98b5e" };
  const FLOOR = { house: "#80634a", mart: "#d2ccbd", shop: "#b8ab95", gas: "#bdb5a6" };
  const ROOF = { house: ["#7a3b2e", "#a2513d"], mart: ["#5f6b70", "#7d8a90"], shop: ["#4f5d4a", "#6d7d65"], gas: ["#8a2f2a", "#b0443a"] };
  const SHOP_ROOF = [["#4f5d4a", "#6d7d65"], ["#5a4a6b", "#76628c"], ["#6b5a3a", "#8c7650"], ["#3e5a6b", "#577a8c"], ["#6b3e4a", "#8c5664"]];
  const roofA = {};
  let canopyA = 1;

  function drawTown(state, rIn) {
    const T = C.TOWN;
    // 구역 바닥 + 인도
    for (const b of state.blocks) {
      if (!rIn(b.x - T.side, b.y - T.side, b.w + T.side * 2, b.h + T.side * 2)) continue;
      ctx.fillStyle = "#a39a8b";
      ctx.fillRect(b.x - T.side, b.y - T.side, b.w + T.side * 2, b.h + T.side * 2);
      ctx.fillStyle = GROUND[b.ground] || GROUND.dirt;
      ctx.fillRect(b.x, b.y, b.w, b.h);
      if (b.ground === "yard") {
        ctx.fillStyle = "rgba(90,110,50,0.18)";
        for (let i = 0; i < 14; i++) ctx.fillRect(b.x + ((i * 97) % b.w), b.y + ((i * 173) % b.h), 40, 26);
      }
    }
    // 도로
    for (const r of state.roads) {
      if (!rIn(r.x, r.y, r.w, r.h)) continue;
      ctx.fillStyle = "#4b4742";
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    ctx.strokeStyle = "rgba(230,200,90,0.55)";
    ctx.lineWidth = 4;
    ctx.setLineDash([34, 30]);
    const cross = [];
    for (let i = 0; i < T.n; i++) cross.push(T.x0 + i * T.step);
    for (const r of state.roads) {
      if (!rIn(r.x, r.y, r.w, r.h)) continue;
      ctx.beginPath();
      if (r.v) {
        const x = r.x + r.w / 2;
        let y = r.y;
        for (const c of cross.concat([r.y + r.h])) {
          const e = Math.min(c - T.roadW / 2, r.y + r.h);
          if (e > y) { ctx.moveTo(x, y); ctx.lineTo(x, e); }
          y = Math.max(y, c + T.roadW / 2);
        }
      } else {
        const y = r.y + r.h / 2;
        let x = r.x;
        for (const c of cross.concat([r.x + r.w])) {
          const e = Math.min(c - T.roadW / 2, r.x + r.w);
          if (e > x) { ctx.moveTo(x, y); ctx.lineTo(e, y); }
          x = Math.max(x, c + T.roadW / 2);
        }
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // 주차장 칸
    ctx.strokeStyle = "rgba(240,235,220,0.45)";
    ctx.lineWidth = 2;
    for (const l of state.lots) {
      if (!rIn(l.x, l.y, l.w, l.h)) continue;
      ctx.fillStyle = "rgba(60,55,50,0.55)";
      ctx.fillRect(l.x, l.y, l.w, l.h);
      ctx.beginPath();
      const deep = Math.min(80, l.h / 2 - 6);
      for (let x = l.x + 10; x < l.x + l.w - 10; x += 56) {
        ctx.moveTo(x, l.y + 4); ctx.lineTo(x, l.y + 4 + deep);
        ctx.moveTo(x, l.y + l.h - 4); ctx.lineTo(x, l.y + l.h - 4 - deep);
      }
      ctx.stroke();
    }
    // 건물 그림자 + 바닥
    for (const b of state.buildings) {
      if (!rIn(b.x, b.y, b.w + 14, b.h + 14)) continue;
      ctx.fillStyle = "rgba(20,12,5,0.3)";
      ctx.fillRect(b.x + 10, b.y + 12, b.w, b.h);
      ctx.fillStyle = FLOOR[b.kind] || "#999";
      ctx.fillRect(b.x, b.y, b.w, b.h);
      if (b.kind === "mart" || b.kind === "gas") {
        ctx.strokeStyle = "rgba(0,0,0,0.07)"; ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = b.x + 40; x < b.x + b.w; x += 40) { ctx.moveTo(x, b.y); ctx.lineTo(x, b.y + b.h); }
        for (let y = b.y + 40; y < b.y + b.h; y += 40) { ctx.moveTo(b.x, y); ctx.lineTo(b.x + b.w, y); }
        ctx.stroke();
      } else if (b.kind === "house") {
        ctx.strokeStyle = "rgba(0,0,0,0.12)"; ctx.lineWidth = 1;
        ctx.beginPath();
        for (let y = b.y + 18; y < b.y + b.h; y += 18) { ctx.moveTo(b.x, y); ctx.lineTo(b.x + b.w, y); }
        ctx.stroke();
      }
    }
  }

  // ── 한 층의 물건과 캐릭터 ──────────────────────────────
  function drawLayer(state, fl, rIn, inView, dt) {
    for (const d of state.decos || []) if ((d.fl || 0) === fl && rIn(d.x, d.y, d.w, d.h)) drawRug(d);
    for (const d of decals) {
      if ((d.fl || 0) !== fl || !inView(d.x, d.y, d.r)) continue;
      ctx.fillStyle = `rgba(${d.c},${d.a})`;
      ctx.beginPath();
      ctx.ellipse(d.x, d.y, d.r, d.r * 0.7, d.rot, 0, 6.28);
      ctx.fill();
    }
    if (fl === 0 && state.escape) drawEscape(state.escape);
    drawStairs(state, fl, rIn);

    // 경험치
    for (const g of state.gems) {
      if ((g.fl || 0) !== fl || !inView(g.x, g.y, 10)) continue;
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
    for (const e of state.enemies) if ((e.fl || 0) === fl && inView(e.x, e.y, e.r)) { ctx.beginPath(); ctx.ellipse(e.x + 4, e.y + e.r * 0.6, e.r, e.r * 0.45, 0, 0, 6.28); ctx.fill(); }

    if (fl === 0) for (const o of state.obstacles) if (inView(o.x, o.y, o.r * 1.4)) drawObstacle(o);
    drawRects(state, rIn, fl, dt);

    for (const e of state.enemies) if ((e.fl || 0) === fl && inView(e.x, e.y, e.r + 20)) drawEnemy(e, state);
    for (const id in state.players) { const p = state.players[id]; if ((p.fl || 0) === fl) drawPlayer(p, id === localPid, dt); }

    // 총알
    ctx.lineCap = "round";
    for (const b of state.bullets) {
      if ((b.fl || 0) !== fl || !inView(b.x, b.y, 30)) continue;
      ctx.strokeStyle = b.crit ? "#ff7a5a" : "#ffe9a0";
      ctx.lineWidth = b.crit ? 4 : 3;
      ctx.beginPath(); ctx.moveTo(b.x - b.vx * 0.022, b.y - b.vy * 0.022); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (const b of state.ebullets) {
      if ((b.fl || 0) !== fl) continue;
      ctx.fillStyle = "rgba(140,230,90,0.35)";
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 5, 0, 6.28); ctx.fill();
      ctx.fillStyle = "#9cf06a";
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, 6.28); ctx.fill();
    }
  }

  const RUG_COL = [["#7a3e3a", "#c9a46a"], ["#3e5a7a", "#d8c9a0"], ["#5a6b3e", "#e0d2a8"], ["#6b4a6b", "#d9b8a0"]];
  function drawRug(d) {
    const c = RUG_COL[d.c % RUG_COL.length];
    ctx.fillStyle = c[0]; ctx.fillRect(d.x, d.y, d.w, d.h);
    ctx.strokeStyle = c[1]; ctx.lineWidth = 3;
    ctx.strokeRect(d.x + 6, d.y + 6, d.w - 12, d.h - 12);
    ctx.globalAlpha = 0.25; ctx.strokeRect(d.x + 14, d.y + 14, d.w - 28, d.h - 28); ctx.globalAlpha = 1;
  }

  // 계단: 아래층에서는 올라가는 계단(▲), 위층에서는 내려가는 구멍(▼)
  function drawStairs(state, fl, rIn) {
    for (const st of state.stairs || []) {
      const up = st.fl === fl, down = st.fl + 1 === fl;
      if ((!up && !down) || !rIn(st.x, st.y, st.w, st.h)) continue;
      const n = 8, sh = st.h / n;
      for (let i = 0; i < n; i++) {
        // up: 북쪽(위)일수록 밝음 = 높음 / down: 남쪽(아래)일수록 어두움 = 깊음
        const k = up ? 1 - i / n : i / n;
        const v = up ? Math.round(120 + 90 * k) : Math.round(110 - 85 * k);
        ctx.fillStyle = `rgb(${v},${Math.round(v * 0.86)},${Math.round(v * 0.7)})`;
        ctx.fillRect(st.x, st.y + i * sh, st.w, sh);
        ctx.fillStyle = "rgba(0,0,0,0.3)";
        ctx.fillRect(st.x, st.y + i * sh + sh - 2, st.w, 2);
      }
      ctx.font = "900 18px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const a = 0.65 + Math.sin(t * 4) * 0.25;
      ctx.fillStyle = `rgba(255,235,170,${a})`;
      ctx.fillText(up ? "▲" : "▼", st.x + st.w / 2, st.y + st.h / 2 - 8);
      ctx.font = "800 11px sans-serif";
      ctx.fillText(up ? `${st.fl + 2}층` : `${st.fl + 1}층`, st.x + st.w / 2, st.y + st.h / 2 + 12);
      ctx.textBaseline = "alphabetic";
    }
  }

  // 가구 색 (부서질 때 파편 색으로도 씀)
  const OBJ_COL = {
    sofa: "#6b4a7a", armchair: "#6b4a7a", tv: "#1d1d22", coffee: "#7a5233", bookshelf: "#5a3d26", plant: "#4f8a3a",
    fridge: "#a8c8d4", sink: "#9aa3a8", stove: "#3a3a3a", cupboard: "#8a6440", gas: "#c0392b", table: "#5e4128", chair: "#7a5233",
    bed: "#9b4d40", wardrobe: "#6a4a30", desk: "#8a6a48", nightstand: "#7a5233", bathtub: "#e8eef0", toilet: "#eef2f2", basin: "#e8eef0",
    shelf: "#6e5c48", counter: "#6b4f38", crate: "#9a7040", barrel: "#b5402f", cart: "#9aa0a6", rack: "#777", washer: "#e6e8ea",
    pc: "#4a4a52", workbench: "#6e5a40", gunrack: "#3a2e24", oven: "#555", machine: "#2a2a2a", mirror: "#8fb8c8", gym: "#333",
    trash: "#3d6b45", pump: "#b8342a", wall: "#3a2f28", rail: "#4a3a2e", ruin: "#6a584a",
  };
  const SOFA_COL = ["#6b4a7a", "#4a6b7a", "#7a5a3a", "#3e6b55"];
  const BOOKS = ["#c0392b", "#e2b13c", "#3d8fb5", "#7db55a", "#e8e0d0", "#8e5ab5"];

  function drawRects(state, rIn, fl, dt) {
    for (const r of state.rects) {
      if (r.dead || (r.fl || 0) !== fl || !rIn(r.x, r.y, r.w, r.h)) continue;
      drawObj(r);
      if (r.mhp && r.hp < r.mhp) drawCracks(r);
      const f = objFlash[r.id];
      if (f > 0) {
        ctx.fillStyle = `rgba(255,250,235,${Math.min(0.7, f * 9)})`;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        objFlash[r.id] = f - dt;
      }
    }
  }

  function drawCracks(r) {
    const k = 1 - r.hp / r.mhp;
    ctx.strokeStyle = `rgba(20,12,6,${0.25 + k * 0.6})`; ctx.lineWidth = 1.5;
    ctx.beginPath();
    let sd = r.id * 7919 + 1;
    const rn = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
    const lines = 1 + Math.floor(k * 4);
    for (let i = 0; i < lines; i++) {
      let x = r.x + rn() * r.w, y = r.y + rn() * r.h;
      ctx.moveTo(x, y);
      for (let j = 0; j < 3; j++) {
        x = Math.max(r.x, Math.min(r.x + r.w, x + (rn() - 0.5) * r.w * 0.6));
        y = Math.max(r.y, Math.min(r.y + r.h, y + (rn() - 0.5) * r.h * 0.6));
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  function box(x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(x, y, w, h); }
  function circ(x, y, r, c) { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.28); ctx.fill(); }

  function drawObj(r) {
    const { x, y, w, h } = r, hor = w >= h, L = hor ? w : h, cx = x + w / 2, cy = y + h / 2, m = Math.min(w, h);
    const col = OBJ_COL[r.k] || "#555";
    // 긴 쪽을 따라 i번째 칸 (0..n-1)
    const seg = (i, n, pad, fn) => {
      const s = (L - pad * 2) / n;
      if (hor) fn(x + pad + i * s, y + pad, s, h - pad * 2); else fn(x + pad, y + pad + i * s, w - pad * 2, s);
    };
    switch (r.k) {
      case "wall":
        box(x, y, w, h, col);
        box(x, y, w, Math.min(4, h), "rgba(255,240,220,0.12)");
        break;
      case "rail":
        box(x, y, w, h, col);
        box(x + 1, y + 1, w - 2, h - 2, "#8a6a4a");
        break;
      case "ruin":
        box(x, y, w, h, col);
        box(x + 3, y + h, w, 4, "rgba(0,0,0,0.25)");
        break;
      case "shelf": case "bookshelf": {
        box(x, y, w, h, col);
        const n = Math.max(1, Math.floor(L / (r.k === "shelf" ? 14 : 8)));
        for (let i = 0; i < n; i++) seg(i, n, 3, (a, b, c, d) => box(a + 1, b, Math.max(2, c - 2), d, BOOKS[(i * 7 + (r.id | 0)) % BOOKS.length]));
        break;
      }
      case "fridge":
        box(x, y, w, h, col);
        ctx.strokeStyle = "#5f7f8a"; ctx.lineWidth = 2; ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
        box(hor ? cx - 1 : x + 3, hor ? y + 3 : cy - 1, hor ? 2 : w - 6, hor ? h - 6 : 2, "#5f7f8a");
        break;
      case "counter":
        box(x, y, w, h, col);
        box(x + 3, y + 3, w - 6, h - 6, "#8a6a4a");
        box(hor ? x + w - 20 : x + 4, hor ? y + 4 : y + h - 20, 14, 10, "#2a2a2a");
        break;
      case "bed": {
        box(x, y, w, h, "#e8dcc8");
        const blank = ["#9b4d40", "#3e6b8a", "#6b8a3e", "#8a6b3e"][r.id % 4];
        if (hor) { box(x + 18, y, w - 18, h, blank); box(x + 3, y + 3, 13, h - 6, "#fff8ea"); }
        else { box(x, y + 18, w, h - 18, blank); box(x + 3, y + 3, w - 6, 13, "#fff8ea"); }
        ctx.strokeStyle = "rgba(0,0,0,0.2)"; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        break;
      }
      case "table": case "coffee":
        box(x, y, w, h, col);
        box(x + 4, y + 4, w - 8, h - 8, "rgba(255,230,190,0.15)");
        if (r.k === "table") circ(cx, cy, Math.min(6, m / 5), "rgba(240,240,230,0.7)");
        break;
      case "chair":
        box(x + 1, y + 1, w - 2, h - 2, col);
        box(x + 4, y + 4, w - 8, h - 8, "#9a7048");
        break;
      case "sofa": case "armchair": {
        const c = SOFA_COL[r.id % SOFA_COL.length];
        box(x, y, w, h, shade(c, -25));
        const n = r.k === "sofa" ? 3 : 1;
        for (let i = 0; i < n; i++) seg(i, n, 5, (a, b, cc, d) => box(a + 1, b + 1, cc - 2, d - 2, c));
        break;
      }
      case "tv":
        box(x, y, w, h, col);
        box(x + 3, y + 3, w - 6, h - 6, "#2c4656");
        box(x + 5, y + 4, (w - 10) * 0.3, 2, "rgba(255,255,255,0.25)");
        break;
      case "plant":
        circ(cx, cy, m / 2 - 1, "#9a5a3a");
        circ(cx - 3, cy - 2, m / 3, "#4f8a3a"); circ(cx + 3, cy + 1, m / 3.2, "#5fa046"); circ(cx, cy + 3, m / 3.5, "#3f7a30");
        break;
      case "sink":
        box(x, y, w, h, col);
        seg(0, 2, 4, (a, b, c, d) => { ctx.fillStyle = "#cdd8de"; roundRect(a + 2, b + 1, c - 4, d - 2, 4); ctx.fill(); });
        seg(1, 2, 4, (a, b, c, d) => box(a + 2, b + 1, c - 4, d - 2, "#b8c0c4"));
        break;
      case "stove": {
        box(x, y, w, h, col);
        const rr = m / 5;
        for (const [ox, oy] of [[0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7]]) {
          ctx.strokeStyle = "#777"; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(x + w * ox, y + h * oy, rr, 0, 6.28); ctx.stroke();
        }
        break;
      }
      case "cupboard": case "wardrobe": {
        box(x, y, w, h, col);
        const n = r.k === "wardrobe" ? 2 : 3;
        for (let i = 0; i < n; i++) seg(i, n, 2, (a, b, c, d) => {
          box(a + 1, b + 1, c - 2, d - 2, shade(col, 12));
          circ(a + c / 2, b + d / 2, 1.8, "#d8b070");
        });
        break;
      }
      case "gas": case "barrel":
        circ(cx, cy, m / 2, col);
        ctx.strokeStyle = r.k === "gas" ? "#f3e6d0" : "#6a2018"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(cx, cy, m / 2 - 4, 0, 6.28); ctx.stroke();
        // 폭발물 표시
        ctx.fillStyle = "#ffd23a"; ctx.font = `900 ${Math.round(m * 0.5)}px sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("!", cx, cy + 1); ctx.textBaseline = "alphabetic";
        break;
      case "desk":
        box(x, y, w, h, col);
        box(x + w * 0.15, y + h * 0.2, Math.min(16, w * 0.3), Math.min(12, h * 0.4), "#f0ead8");
        circ(x + w * 0.78, y + h * 0.35, 4, "#ffe08a");
        break;
      case "nightstand":
        box(x, y, w, h, col);
        circ(cx, cy, m / 4, "#ffe08a");
        break;
      case "bathtub":
        ctx.fillStyle = col; roundRect(x, y, w, h, 8); ctx.fill();
        ctx.fillStyle = "#bcd8e4"; roundRect(x + 4, y + 4, w - 8, h - 8, 7); ctx.fill();
        break;
      case "toilet":
        box(hor ? x : x, hor ? y : y, hor ? w * 0.3 : w, hor ? h : h * 0.3, "#d8dede");
        ctx.fillStyle = col; ctx.beginPath();
        if (hor) ctx.ellipse(x + w * 0.62, cy, w * 0.36, h * 0.42, 0, 0, 6.28); else ctx.ellipse(cx, y + h * 0.62, w * 0.42, h * 0.36, 0, 0, 6.28);
        ctx.fill();
        break;
      case "basin":
        box(x, y, w, h, col);
        ctx.fillStyle = "#bcd8e4"; ctx.beginPath(); ctx.ellipse(cx, cy, w * 0.32, h * 0.3, 0, 0, 6.28); ctx.fill();
        break;
      case "crate":
        box(x, y, w, h, col);
        ctx.strokeStyle = "#6a4a28"; ctx.lineWidth = 3;
        ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
        ctx.beginPath(); ctx.moveTo(x + 2, y + 2); ctx.lineTo(x + w - 2, y + h - 2); ctx.moveTo(x + w - 2, y + 2); ctx.lineTo(x + 2, y + h - 2); ctx.stroke();
        break;
      case "cart":
        ctx.strokeStyle = col; ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
        ctx.beginPath();
        for (let i = 1; i < 4; i++) { ctx.moveTo(x + (w * i) / 4, y + 1); ctx.lineTo(x + (w * i) / 4, y + h - 1); }
        for (let i = 1; i < 5; i++) { ctx.moveTo(x + 1, y + (h * i) / 5); ctx.lineTo(x + w - 1, y + (h * i) / 5); }
        ctx.stroke();
        break;
      case "rack": {
        const n = Math.max(2, Math.floor(L / 8));
        for (let i = 0; i < n; i++) seg(i, n, 1, (a, b, c, d) => box(a, b, Math.max(2, c - 1), d, BOOKS[(i * 5 + r.id) % BOOKS.length]));
        box(hor ? x : cx - 1, hor ? cy - 1 : y, hor ? w : 2, hor ? 2 : h, "#888");
        break;
      }
      case "washer":
        box(x, y, w, h, col);
        circ(cx, cy, m * 0.32, "#7a8a96"); circ(cx, cy, m * 0.24, "#a8c4d4");
        break;
      case "pc":
        box(x, y, w, h, col);
        seg(0, 2, 3, (a, b, c, d) => { box(a + 3, b + 2, c - 6, d - 4, "#15181c"); box(a + 5, b + 4, c - 10, d - 8, "#3a7ab5"); });
        seg(1, 2, 3, (a, b, c, d) => { box(a + 3, b + 2, c - 6, d - 4, "#15181c"); box(a + 5, b + 4, c - 10, d - 8, "#3a7ab5"); });
        break;
      case "workbench":
        box(x, y, w, h, col);
        box(x + w * 0.2, y + h * 0.3, Math.max(4, w * 0.25), Math.max(3, h * 0.15), "#9aa0a6");
        circ(x + w * 0.72, y + h * 0.6, m / 6, "#c0392b");
        break;
      case "gunrack": {
        box(x, y, w, h, col);
        const n = Math.max(2, Math.floor(L / 12));
        for (let i = 0; i < n; i++) seg(i, n, 3, (a, b, c, d) => box(hor ? a + c / 2 - 1.5 : a, hor ? b : b + d / 2 - 1.5, hor ? 3 : c, hor ? d : 3, "#1a1a1a"));
        break;
      }
      case "oven":
        box(x, y, w, h, col);
        box(x + 5, y + 5, w - 10, h - 10, "#2a1a12");
        box(x + 8, y + 8, w - 16, h - 16, "rgba(255,130,40,0.55)");
        break;
      case "machine":
        box(x, y, w, h, col);
        box(x + 4, y + 4, w - 8, (h - 8) / 2, "#b8bec4");
        circ(cx, y + h * 0.72, 3, "#5a3a20");
        break;
      case "mirror":
        box(x, y, w, h, "#6a5a4a");
        box(x + 3, y + 3, w - 6, h - 6, col);
        box(x + 5, y + 4, (w - 10) * 0.35, 2, "rgba(255,255,255,0.5)");
        break;
      case "gym":
        box(hor ? x + 8 : cx - m * 0.2, hor ? cy - m * 0.2 : y + 8, hor ? w - 16 : m * 0.4, hor ? m * 0.4 : h - 16, col);
        box(hor ? x : x, hor ? y : y, hor ? 8 : w, hor ? h : 8, "#777");
        box(hor ? x + w - 8 : x, hor ? y : y + h - 8, hor ? 8 : w, hor ? h : 8, "#777");
        break;
      case "trash":
        box(x, y, w, h, col);
        box(x, y, w, 4, "#2a4a30");
        break;
      case "pump":
        box(x, y, w, h, col);
        box(x + 4, y + 5, w - 8, 8, "#f0e6d0");
        break;
      default:
        box(x, y, w, h, col);
    }
  }

  // 지붕: 내가 들어간 건물만 투명해져서 안이 보임
  function drawRoofs(state, rIn, dt) {
    const me = state.players[localPid];
    const k = 1 - Math.exp(-10 * dt);
    for (const b of state.buildings) {
      const inside = me && me.x > b.x && me.x < b.x + b.w && me.y > b.y && me.y < b.y + b.h;
      const cur = roofA[b.id] === undefined ? 1 : roofA[b.id];
      const a = (roofA[b.id] = cur + ((inside ? 0 : 1) - cur) * (dt ? k : 1));
      if (a < 0.02 || !rIn(b.x - 6, b.y - 6, b.w + 12, b.h + 12)) continue;
      const col = b.kind === "shop" ? SHOP_ROOF[b.id % SHOP_ROOF.length] : ROOF[b.kind] || ROOF.house;
      ctx.globalAlpha = a;
      ctx.fillStyle = col[0];
      ctx.fillRect(b.x - 6, b.y - 6, b.w + 12, b.h + 12);
      ctx.fillStyle = col[1];
      if (b.kind === "house") {
        // 박공지붕: 가운데 용마루
        if (b.w >= b.h) { ctx.fillRect(b.x - 6, b.y - 6, b.w + 12, (b.h + 12) / 2); }
        else { ctx.fillRect(b.x - 6, b.y - 6, (b.w + 12) / 2, b.h + 12); }
        ctx.strokeStyle = "rgba(0,0,0,0.18)"; ctx.lineWidth = 1;
        ctx.beginPath();
        for (let y = b.y; y < b.y + b.h; y += 12) { ctx.moveTo(b.x - 6, y); ctx.lineTo(b.x + b.w + 6, y); }
        ctx.stroke();
      } else {
        ctx.fillRect(b.x + 4, b.y + 4, b.w - 8, b.h - 8);
        ctx.fillStyle = "rgba(0,0,0,0.15)";
        for (let x = b.x + 30; x < b.x + b.w - 30; x += 90) ctx.fillRect(x, b.y + 20, 34, 24); // 환풍기
      }
      if (b.kind !== "house") {
        const fs = b.kind === "mart" ? 34 : b.kind === "gas" ? 18 : Math.max(13, Math.min(20, b.w / 6));
        ctx.font = `900 ${fs}px sans-serif`;
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        ctx.fillText(b.name, b.x + b.w / 2 + 2, b.y + b.h / 2 + 2);
        ctx.fillStyle = b.kind === "mart" ? "#ffd35a" : "#f1e4cc";
        ctx.fillText(b.name, b.x + b.w / 2, b.y + b.h / 2);
        ctx.textBaseline = "alphabetic";
      }
      ctx.globalAlpha = 1;
    }
    // 주유소 지붕
    for (const c of state.canopies) {
      if (!rIn(c.x, c.y, c.w, c.h)) continue;
      const under = me && me.x > c.x && me.x < c.x + c.w && me.y > c.y && me.y < c.y + c.h;
      canopyA += ((under ? 0.25 : 0.9) - canopyA) * (dt ? 1 - Math.exp(-10 * dt) : 1);
      ctx.globalAlpha = canopyA;
      ctx.fillStyle = "#d8d2c4"; ctx.fillRect(c.x, c.y, c.w, c.h);
      ctx.fillStyle = "#b0443a"; ctx.fillRect(c.x, c.y, c.w, 18); ctx.fillRect(c.x, c.y + c.h - 18, c.w, 18);
      ctx.fillStyle = "#fff"; ctx.font = "900 15px sans-serif"; ctx.textAlign = "center";
      ctx.fillText("GAS · 주유소", c.x + c.w / 2, c.y + 14);
      ctx.globalAlpha = 1;
    }
  }

  // ── 지도 (M키) ─────────────────────────────────────────
  let mapCache = null, mapKey = "";
  const MAP_COL = { house: "#b4664f", mart: "#e0b84a", shop: "#7fae6a", gas: "#d9574a" };
  function buildMap(state, size) {
    const c = document.createElement("canvas");
    c.width = c.height = Math.round(size * dpr);
    const g = c.getContext("2d");
    g.scale((size * dpr) / C.WORLD_W, (size * dpr) / C.WORLD_H);
    g.fillStyle = "#b8925f"; g.fillRect(0, 0, C.WORLD_W, C.WORLD_H);
    for (const b of state.blocks) { g.fillStyle = GROUND[b.ground]; g.fillRect(b.x - 10, b.y - 10, b.w + 20, b.h + 20); }
    g.fillStyle = "#3d3a36";
    for (const r of state.roads) g.fillRect(r.x, r.y, r.w, r.h);
    g.fillStyle = "#4e4a45";
    for (const l of state.lots) g.fillRect(l.x, l.y, l.w, l.h);
    for (const b of state.buildings) { g.fillStyle = MAP_COL[b.kind] || "#999"; g.fillRect(b.x, b.y, b.w, b.h); }
    g.fillStyle = "#d9574a";
    for (const cp of state.canopies) g.fillRect(cp.x, cp.y, cp.w, cp.h);
    g.fillStyle = "#6d5a47";
    for (const o of state.obstacles) if (o.k === "rock") { g.beginPath(); g.arc(o.x, o.y, o.r, 0, 6.28); g.fill(); }
    g.fillStyle = "#6b3a22";
    for (const o of state.obstacles) if (o.k === "wreck") g.fillRect(o.x - 20, o.y - 20, 40, 40);
    // 이름표
    const k = C.WORLD_W / size;
    g.textAlign = "center"; g.textBaseline = "middle";
    for (const b of state.buildings) {
      if (size < 520 || b.kind !== "mart") continue;
      g.font = `900 ${11 * k}px sans-serif`;
      g.fillStyle = "#000"; g.fillText(b.name, b.x + b.w / 2 + 1.5 * k, b.y + b.h / 2 + 1.5 * k);
      g.fillStyle = "#fff"; g.fillText(b.name, b.x + b.w / 2, b.y + b.h / 2);
    }
    return c;
  }

  function drawMap(state) {
    const size = Math.floor(Math.min(W - 24, H - 40));
    const key = state.seed + "|" + size + "|" + dpr + "|" + state.rects.length;
    if (key !== mapKey) { mapCache = buildMap(state, size); mapKey = key; }
    const ox = Math.round((W - size) / 2), oy = Math.round((H - size) / 2);
    const sc = size / C.WORLD_W;
    ctx.fillStyle = "rgba(8,5,3,0.78)";
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(mapCache, ox, oy, size, size);
    ctx.strokeStyle = "#d99a3a"; ctx.lineWidth = 2; ctx.strokeRect(ox - 1, oy - 1, size + 2, size + 2);
    ctx.save();
    ctx.translate(ox, oy); ctx.scale(sc, sc);
    // 좀비
    ctx.fillStyle = "rgba(255,60,40,0.85)";
    const zr = Math.max(14, 2.2 / sc);
    for (const e of state.enemies) ctx.fillRect(e.x - zr / 2, e.y - zr / 2, zr, zr);
    // 탈출 지점
    const z = state.escape;
    if (z) {
      ctx.strokeStyle = "#7dffb0"; ctx.lineWidth = 5 / sc;
      ctx.beginPath(); ctx.arc(z.x, z.y, z.r + (6 + Math.sin(t * 5) * 3) / sc, 0, 6.28); ctx.stroke();
      ctx.fillStyle = "#7dffb0"; ctx.font = `900 ${14 / sc}px sans-serif`; ctx.textAlign = "center";
      ctx.fillText("탈출", z.x, z.y - z.r - 16 / sc);
    }
    const boss = state.boss && state.enemies.find((e) => e.id === state.boss);
    if (boss) { ctx.fillStyle = "#ff2a1a"; ctx.beginPath(); ctx.arc(boss.x, boss.y, 9 / sc, 0, 6.28); ctx.fill(); }
    // 플레이어
    for (const id in state.players) {
      const p = state.players[id];
      if (!p.alive) continue;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.scale(1 / sc, 1 / sc);
      ctx.fillStyle = id === localPid ? "#fff36a" : "#7fc4ff"; ctx.strokeStyle = "#000"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(11, 0); ctx.lineTo(-7, -7); ctx.lineTo(-3, 0); ctx.lineTo(-7, 7); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.restore();
    }
    // 지금 보이는 범위
    ctx.strokeStyle = "rgba(255,255,255,0.5)"; ctx.lineWidth = 1.5 / sc;
    ctx.strokeRect(cam.x - W / zoom / 2, cam.y - H / zoom / 2, W / zoom, H / zoom);
    ctx.restore();
    // 제목·범례: 지도 양옆 빈 공간에 세로로
    const side = ox - 16;
    ctx.textBaseline = "middle";
    if (side >= 70) {
      ctx.textAlign = "right";
      ctx.font = "900 18px sans-serif"; ctx.fillStyle = "#d99a3a";
      ctx.fillText("지도", ox - 14, oy + 14);
      ctx.font = "700 12px sans-serif"; ctx.fillStyle = "#a8957a";
      const hint = EFD.Input.isTouch ? ["지도 버튼으로 닫기"] : ["M 키로 닫기", "게임은 계속 진행 중"];
      hint.forEach((h, i) => ctx.fillText(h, ox - 14, oy + 38 + i * 16));
      const legend = [["#fff36a", "나"], ["#e0b84a", "마트"], ["#7fae6a", "상가"], ["#b4664f", "주택"], ["#d9574a", "주유소"], ["#ff3c28", "좀비"], ["#7dffb0", "탈출"]];
      ctx.textAlign = "left"; ctx.font = "700 13px sans-serif";
      legend.forEach(([c, label], i) => {
        const ly = oy + (EFD.Input.isTouch ? 70 : 14) + i * 22;
        ctx.fillStyle = c; ctx.fillRect(ox + size + 14, ly - 5, 11, 11);
        ctx.fillStyle = "#f1e4cc"; ctx.fillText(label, ox + size + 31, ly);
      });
    }
    ctx.textBaseline = "alphabetic";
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
          if (p.life < dt * 1.5 && decals.length < 400 && Math.random() < 0.3) decals.push({ x: p.x, y: p.y, fl: curFl, r: p.s * 1.5, rot: 0, a: 0.35, c: "100,20,15" });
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
        case "chunk":
          p.rot += p.vr * dt;
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          ctx.globalAlpha = Math.min(1, k * 2); ctx.fillStyle = p.c;
          ctx.fillRect(-p.s / 2, -p.s / 2, p.s, p.s * 0.7);
          ctx.restore(); ctx.globalAlpha = 1;
          break;
        case "smoke":
          ctx.fillStyle = `rgba(180,165,140,${k * 0.35})`;
          ctx.beginPath(); ctx.arc(p.x, p.y - (1 - k) * 14, p.s * (1.4 - k * 0.6), 0, 6.28); ctx.fill();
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
    for (const k in objFlash) delete objFlash[k];
    floorFade = 0;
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
