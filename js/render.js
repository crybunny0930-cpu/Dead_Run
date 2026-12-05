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
  const swings = [];  // 근접 무기 휘두른 자국
  let flashRed = 0, flashWhite = 0, floorFade = 0;
  let curFl = 0;      // 지금 내가 있는 층 (0 = 1층)
  let curState = null;
  let upK = 0;        // 위층(지하) 화면으로 넘어간 정도 0~1 (부드럽게 바뀜)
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

  // 도시(구역·도로) 위인지
  function inTown(state, x, y) {
    for (const b of state.blocks) if (b.poly && EFD.World.inPoly(b.poly, x, y)) return true;
    for (const r of state.roads) {
      const dx = x - r.cx, dy = y - r.cy, c = Math.cos(r.a), sn = Math.sin(r.a);
      if (Math.abs(dx * c + dy * sn) < r.len / 2 + 30 && Math.abs(-dx * sn + dy * c) < r.w / 2 + 30) return true;
    }
    return false;
  }
  // 맵 경계: 다각형 밖은 어두운 절벽 (안쪽 가장자리에 그림자와 벼랑 끝 테두리)
  function boundPath(g, B, k) {
    const P = B.pts;
    P.forEach((p, i) => { const x = B.cx + (p.x - B.cx) * k, y = B.cy + (p.y - B.cy) * k; i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.closePath();
  }
  function drawBound(state) {
    const B = state.bound;
    if (!B) return;
    ctx.save();
    ctx.beginPath(); ctx.rect(-4000, -4000, C.WORLD_W + 8000, C.WORLD_H + 8000); boundPath(ctx, B, 1);
    ctx.fillStyle = "#24170f"; ctx.fill("evenodd");
    ctx.lineJoin = "round";
    // 절벽 아래 층층이 보이는 지층
    for (const [k, w, c] of [[1.012, 10, "rgba(80,52,30,0.55)"], [1.026, 8, "rgba(60,38,22,0.5)"], [1.045, 7, "rgba(46,30,18,0.45)"], [1.07, 6, "rgba(36,24,14,0.4)"]]) {
      ctx.beginPath(); boundPath(ctx, B, k); ctx.strokeStyle = c; ctx.lineWidth = w; ctx.stroke();
    }
    // 벼랑 끝: 안쪽 그림자 + 밝은 테두리
    ctx.beginPath(); boundPath(ctx, B, 1);
    ctx.strokeStyle = "rgba(20,12,6,0.35)"; ctx.lineWidth = 60; ctx.stroke();
    ctx.strokeStyle = "#6b4a2e"; ctx.lineWidth = 12; ctx.stroke();
    ctx.strokeStyle = "#b08a5c"; ctx.lineWidth = 3; ctx.stroke();
    ctx.restore();
  }

  function makeDecor(state) {
    const seed = state.seed;
    decor = [];
    let s = seed || 1;
    const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const T = state.town || { x0: 0, y0: 0, x1: 0, y1: 0 };
    for (let i = 0; i < 2600; i++) {
      const k = r();
      const d = {
        x: r() * C.WORLD_W, y: r() * C.WORLD_H, rot: r() * 6.28, s: 0.6 + r() * 0.8,
        k: k < 0.35 ? "crack" : k < 0.6 ? "pebble" : k < 0.78 ? "bone" : k < 0.92 ? "shrub" : "skull",
      };
      if (d.x > T.x0 - 40 && d.x < T.x1 + 40 && d.y > T.y0 - 40 && d.y < T.y1 + 40 && inTown(state, d.x, d.y)) continue; // 도시 안은 건너뜀
      if (EFD.World.outside(state, d.x, d.y, 10)) continue; // 절벽 밖도
      decor.push(d);
    }
    decorSeed = seed;
  }

  // ── 이벤트 → 연출 ───────────────────────────────────────
  function onEvent(e, state) {
    const me = state.players[localPid];
    const near = me ? Math.max(0, 1 - Math.hypot(e.x - me.x, e.y - me.y) / 900) : 0;
    if (e.t === "floor") {
      // 층 이동은 화면을 검게 번쩍이지 않고, 위층 화면이 천천히 바뀌는 것으로 보여줌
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
      case "swing":
        swings.push({ x: e.x, y: e.y, a: e.a, arc: e.arc, reach: e.reach, fl: e.fl || 0, life: 0.18 });
        if (e.hit && e.pid === localPid) addShake(2);
        break;
      case "build":
        for (let i = 0; i < 8; i++) parts.push({ k: "smoke", x: e.x + (Math.random() - 0.5) * 40, y: e.y + (Math.random() - 0.5) * 40, life: 0.5, max: 0.5, s: 8 + Math.random() * 8 });
        break;
      case "block":
        parts.push({ k: "ring", x: e.x, y: e.y, r: 34, life: 0.3, max: 0.3, c: "150,200,255" });
        texts.push({ x: e.x, y: e.y - 18, v: "막음!", crit: false, life: 0.7 });
        break;
      case "wallbreak":
        for (let i = 0; i < 24; i++) chunk(e.x + (Math.random() - 0.5) * e.r, e.y + (Math.random() - 0.5) * e.r, "#6a584a", 80 + Math.random() * 260, 3 + Math.random() * 6);
        for (let i = 0; i < 10; i++) parts.push({ k: "smoke", x: e.x + (Math.random() - 0.5) * e.r, y: e.y + (Math.random() - 0.5) * e.r, life: 1, max: 1, s: 16 + Math.random() * 18 });
        addShake(8 * near);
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
    if (state.seed !== decorSeed) makeDecor(state);
    curState = state;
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
    view.cx = cam.x; view.cy = cam.y; view.hw = vw; view.hh = vh;

    // 바닥
    ctx.fillStyle = sandPattern;
    ctx.fillRect(0, 0, C.WORLD_W, C.WORLD_H);

    for (const d of decor) if (inView(d.x, d.y, 30)) drawDecor(d);
    const rIn = (x, y, w, h) => x < cam.x + vw && x + w > cam.x - vw && y < cam.y + vh && y + h > cam.y - vh;
    drawTown(state, rIn);
    drawBound(state);

    curFl = me ? me.fl || 0 : 0;
    // 1층(바깥 포함)
    drawLayer(state, 0, rIn, inView, dt);
    if (curFl === 0) drawParticles(dt);
    drawRoofs(state, rIn, dt);

    // 2층 이상(또는 지하)에 있으면: 바깥을 어둡게 하고 내 건물의 그 층만 그림. 층이 바뀔 땐 천천히 어두워지고 밝아짐
    upK += ((curFl > 0 ? 1 : 0) - upK) * (dt ? 1 - Math.exp(-7 * dt) : 1);
    if (curFl === 0 && upK > 0.01) {
      ctx.fillStyle = `rgba(10,6,3,${0.62 * upK})`;
      ctx.fillRect(cam.x - vw, cam.y - vh, vw * 2, vh * 2);
    }
    if (curFl > 0 && me) {
      const b = EFD.World.buildingOn(state, me.x, me.y, curFl);
      ctx.fillStyle = `rgba(10,6,3,${0.62 * upK})`;
      ctx.fillRect(cam.x - vw, cam.y - vh, vw * 2, vh * 2);
      if (b) {
        const F = EFD.World.frameOf(state, b);
        pushF(F);
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        ctx.fillRect(b.x + 14, b.y + 16, b.w, b.h);
        drawFloor(b, curFl);
        ctx.restore();
        // 건물 모양(돌아간 사각형)으로 잘라서 그 안만 그림
        const cs = [[b.x - 1, b.y - 1], [b.x + b.w + 1, b.y - 1], [b.x + b.w + 1, b.y + b.h + 1], [b.x - 1, b.y + b.h + 1]].map((p) => EFD.World.toW(F, p[0], p[1]));
        ctx.save();
        poly(cs); ctx.clip();
        drawLayer(state, curFl, rIn, inView, dt);
        drawParticles(dt);
        // 지하는 어두움: 내 주변만 손전등처럼 밝음
        if (curFl === EFD.World.BASE) {
          const lr = me.st && me.st.light ? 640 : 340; // 손전등이 있으면 더 멀리 보임
          const g = ctx.createRadialGradient(me.x, me.y, 50, me.x, me.y, lr);
          g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,0.82)");
          ctx.fillStyle = g; ctx.fillRect(cam.x - vw, cam.y - vh, vw * 2, vh * 2);
        }
        // 막 올라온 직후엔 위층이 살짝 어두웠다가 밝아짐 (내 캐릭터는 가리지 않음)
        if (upK < 0.98) {
          ctx.fillStyle = `rgba(10,6,3,${0.55 * (1 - upK)})`; ctx.fillRect(cam.x - vw, cam.y - vh, vw * 2, vh * 2);
          drawPlayer(me, true, 0);
        }
        ctx.restore();
        // 층 표시
        pushF(F);
        ctx.font = "900 15px sans-serif"; ctx.textAlign = "center";
        ctx.fillStyle = "rgba(255,240,210,0.55)";
        ctx.fillText(EFD.World.floorName(b, curFl), b.x + b.w / 2, b.y - 10);
        ctx.restore();
      } else drawParticles(dt);
    }
    drawDoorHint(state, me);
    drawGhost(state, me);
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
  // 구역 바닥: 종류마다 색 4가지 (구역마다 tone으로 고름)
  const GROUND = {
    yard: ["#8e9a5c", "#a59566", "#7f8c52", "#9c9a6a"],
    concrete: ["#958c7f", "#8a8a86", "#a09484", "#8c857a"],
    asphalt: ["#55504a", "#4d4a47", "#5a554d", "#514b44"],
    dirt: ["#a98b5e", "#9e8458", "#b0905f", "#a08060"],
  };
  const WALK = ["#a39a8b", "#9a948a", "#b0a493"];
  const ROAD = { asphalt: ["#4b4742", "#3f3c39", "#55504a"], worn: ["#5d5852", "#655f57", "#57534e"], dirt: ["#8f7350", "#9a7c55", "#85694a"] };
  // 집: 지붕 색 8가지, 벽 색 6가지, 바닥 6가지
  const HOUSE_ROOF = [["#7a3b2e", "#a2513d"], ["#3e4f66", "#566c8a"], ["#3f5a3a", "#577a50"], ["#a0522d", "#c46a3e"],
    ["#3a3634", "#56504c"], ["#2f6363", "#438484"], ["#8c6d2a", "#b08c3c"], ["#5d4a63", "#7a6382"]];
  const WALL_COL = ["#3a2f28", "#4a3f36", "#5e4c3c", "#3d4248", "#5b3d33", "#46503f"];
  const HOUSE_FLOOR = [
    { c: "#9a7552", k: "plank" }, { c: "#6e4f38", k: "plank" }, { c: "#cfc8ba", k: "tile" },
    { c: "#b8a27e", k: "tile" }, { c: "#7d6c5c", k: "none" }, { c: "#8a6a48", k: "parquet" },
  ];
  const SHOP_FLOOR = ["#b8ab95", "#c9c4b8", "#a9a196", "#c2b49a", "#b4b8b0", "#bfae90"];
  const FLOOR = { mart: "#d2ccbd", gas: "#bdb5a6" };
  const ROOF = { mart: ["#5f6b70", "#7d8a90"], gas: ["#8a2f2a", "#b0443a"] };
  const SHOP_ROOF = [["#4f5d4a", "#6d7d65"], ["#5a4a6b", "#76628c"], ["#6b5a3a", "#8c7650"], ["#3e5a6b", "#577a8c"], ["#6b3e4a", "#8c5664"], ["#6b6b3e", "#8c8c56"]];
  const roofA = {};
  let canopyA = 1;

  // 이 시드로 0~1 난수 (그림 꾸밈용, 매 프레임 같은 값)
  const hashR = (seed) => { let x = seed | 0 || 1; return () => ((x = (x * 16807) % 2147483647) / 2147483647); };

  function floorStyle(b, fl) {
    if (fl === EFD.World.BASE) return { c: "#5a544b", k: "tile" }; // 지하: 시멘트 바닥
    if (b.kind === "house") return HOUSE_FLOOR[((b.pal ? b.pal.floor : 0) + (fl || 0) * 2) % HOUSE_FLOOR.length];
    if (b.kind === "shop") return { c: SHOP_FLOOR[(b.pal ? b.pal.floor : b.id) % SHOP_FLOOR.length], k: "tile" };
    return { c: FLOOR[b.kind] || "#999", k: "tile" };
  }
  function drawFloor(b, fl) {
    const f = floorStyle(b, fl);
    ctx.fillStyle = f.c;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = f.k === "tile" ? "rgba(0,0,0,0.08)" : "rgba(0,0,0,0.13)"; ctx.lineWidth = 1;
    ctx.beginPath();
    const vert = b.pal && b.pal.dir;
    if (f.k === "plank") {
      if (vert) for (let x = b.x + 16; x < b.x + b.w; x += 16) { ctx.moveTo(x, b.y); ctx.lineTo(x, b.y + b.h); }
      else for (let y = b.y + 16; y < b.y + b.h; y += 16) { ctx.moveTo(b.x, y); ctx.lineTo(b.x + b.w, y); }
    } else if (f.k === "tile") {
      const g = b.kind === "mart" ? 40 : 30;
      for (let x = b.x + g; x < b.x + b.w; x += g) { ctx.moveTo(x, b.y); ctx.lineTo(x, b.y + b.h); }
      for (let y = b.y + g; y < b.y + b.h; y += g) { ctx.moveTo(b.x, y); ctx.lineTo(b.x + b.w, y); }
    } else if (f.k === "parquet") {
      for (let y = b.y; y < b.y + b.h; y += 24) for (let x = b.x + ((y / 24) % 2) * 12; x < b.x + b.w; x += 24) { ctx.rect(x, y, 12, 24); }
    }
    ctx.stroke();
  }

  // ── 돌아간 구역 그리기 ──
  // 구역마다 좌표계(frame)가 살짝 돌아가 있음. 그 구역 물건은 캔버스를 그만큼 돌려 놓고 원래 좌표 그대로 그림.
  let grp = null;
  const KINDS = ["blocks", "buildings", "rects", "stairs", "decos", "lots", "canopies"];
  function groups(state) {
    if (grp && grp.rv === (state.rv || 0) && KINDS.every((k) => grp.src[k] === state[k])) return grp.list;
    const map = new Map();
    const get = (fr) => {
      if (!map.has(fr)) map.set(fr, { fr, x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9, blocks: [], buildings: [], rects: [], stairs: [], decos: [], lots: [], canopies: [] });
      return map.get(fr);
    };
    get(0);
    for (const k of KINDS) for (const q of state[k] || []) {
      const G = get(q.fr || 0), B = q.wb || q;
      G[k].push(q);
      G.x0 = Math.min(G.x0, B.x - 40); G.y0 = Math.min(G.y0, B.y - 40); G.x1 = Math.max(G.x1, B.x + B.w + 40); G.y1 = Math.max(G.y1, B.y + B.h + 40);
    }
    const src = {}, byId = new Map();
    for (const k of KINDS) src[k] = state[k];
    for (const q of state.rects) byId.set(q.id, q);
    grp = { src, list: [...map.values()], byId, rv: state.rv || 0 };
    return grp.list;
  }
  function pushF(F) {
    ctx.save();
    if (F) { ctx.translate(F.wx, F.wy); ctx.rotate(F.a); ctx.translate(-F.lx, -F.ly); }
  }
  /** 보이는 구역마다: 캔버스를 그 구역 좌표계로 돌려 놓고 fn(G, 구역 좌표용 rIn, F) */
  function eachFrame(state, rIn, fn) {
    for (const G of groups(state)) {
      const F = G.fr && state.frames ? state.frames[G.fr] : null;
      if (!F) { fn(G, rIn, null); continue; }
      if (!rIn(G.x0, G.y0, G.x1 - G.x0, G.y1 - G.y0)) continue;
      const L = EFD.World.toL(F, view.cx, view.cy), ac = Math.abs(F.c), as = Math.abs(F.s);
      const hx = view.hw * ac + view.hh * as, hy = view.hw * as + view.hh * ac;
      const rI = (x, y, w, h) => x < L.x + hx && x + w > L.x - hx && y < L.y + hy && y + h > L.y - hy;
      pushF(F); fn(G, rI, F); ctx.restore();
    }
  }
  const view = { cx: 0, cy: 0, hw: 0, hh: 0 };
  function poly(pts) { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); }

  /** 비스듬한 도로 한 토막: 도로 방향으로 캔버스를 돌려서 가로 도로처럼 그림 */
  function roadLocal(r) { return { x: -r.len / 2, y: -r.w / 2, w: r.len, h: r.w, v: 0, st: r.st, tone: r.tone, seed: r.seed, main: r.main }; }
  function drawRoad(r) {
    ctx.save(); ctx.translate(r.cx, r.cy); ctx.rotate(r.a);
    const q = roadLocal(r), P = ROAD[r.st] || ROAD.asphalt;
    ctx.fillStyle = P[(r.tone || 0) % P.length];
    ctx.fillRect(q.x, q.y, q.w, q.h);
    if (r.st === "worn" || r.st === "dirt") drawRoadWear(q, () => true);
    ctx.restore();
  }

  function drawTown(state, rIn) {
    // 인도: 구역 둘레(도로 가운데선까지) 전체를 보도 색으로 칠하고, 도로를 그 위에 덮음
    for (const b of state.blocks) {
      const B = b.wb || b;
      if (!b.poly || !rIn(B.x - 120, B.y - 120, B.w + 240, B.h + 240)) continue;
      ctx.fillStyle = WALK[(b.walk || 0) % WALK.length];
      poly(b.poly); ctx.fill();
    }
    // 도로
    for (const r of state.roads) if (rIn(r.x, r.y, r.bw, r.bh)) drawRoad(r);
    drawRoadMarks(state, rIn);
    eachFrame(state, rIn, (G, rIn) => drawTownFrame(G, rIn));
  }
  function drawTownFrame(G, rIn) {
    // 구역 바닥 + 보도블록 줄눈
    for (const b of G.blocks) {
      if (!rIn(b.x - 30, b.y - 30, b.w + 60, b.h + 60)) continue;
      const sd = 16;
      ctx.strokeStyle = "rgba(0,0,0,0.08)"; ctx.lineWidth = 1; ctx.beginPath();
      for (let x = b.x - sd; x < b.x + b.w + sd; x += 22) { ctx.moveTo(x, b.y - sd); ctx.lineTo(x, b.y); ctx.moveTo(x, b.y + b.h); ctx.lineTo(x, b.y + b.h + sd); }
      for (let y = b.y; y < b.y + b.h; y += 22) { ctx.moveTo(b.x - sd, y); ctx.lineTo(b.x, y); ctx.moveTo(b.x + b.w, y); ctx.lineTo(b.x + b.w + sd, y); }
      ctx.stroke();
      ctx.fillStyle = "rgba(0,0,0,0.12)"; ctx.fillRect(b.x - 3, b.y - 3, b.w + 6, b.h + 6); // 연석
      const GR = GROUND[b.ground] || GROUND.dirt;
      ctx.fillStyle = GR[(b.tone || 0) % GR.length];
      ctx.fillRect(b.x, b.y, b.w, b.h);
      if (b.ground === "yard") {
        const rr = hashR(Math.round(b.x * 7 + b.y));
        ctx.fillStyle = b.tone % 2 ? "rgba(90,110,50,0.22)" : "rgba(140,120,70,0.2)";
        for (let i = 0; i < 18; i++) { ctx.beginPath(); ctx.ellipse(b.x + rr() * b.w, b.y + rr() * b.h, 14 + rr() * 26, 9 + rr() * 14, rr() * 3, 0, 6.28); ctx.fill(); }
      }
    }
    // 주차장 칸
    ctx.strokeStyle = "rgba(240,235,220,0.45)";
    ctx.lineWidth = 2;
    for (const l of G.lots) {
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
    // 현관 돌길
    for (const d of G.decos) if (d.k === "path" && rIn(d.x, d.y, d.w, d.h)) drawPath(d);
    // 건물 그림자 + 바닥
    for (const b of G.buildings) {
      if (!rIn(b.x, b.y, b.w + 14, b.h + 14)) continue;
      ctx.fillStyle = "rgba(20,12,5,0.3)";
      ctx.fillRect(b.x + 10, b.y + 12, b.w, b.h);
      drawFloor(b, 0);
    }
  }

  // 낡은 길: 땜질 자국과 금 / 흙길: 바퀴 자국
  function drawRoadWear(r, rIn) {
    const rr = hashR(r.seed || 7), L = r.v ? r.h : r.w, n = Math.floor(L / 140);
    if (r.st === "dirt") {
      ctx.strokeStyle = "rgba(70,50,30,0.22)"; ctx.lineWidth = 5; ctx.beginPath();
      for (const k of [-0.22, 0.22]) {
        if (r.v) { ctx.moveTo(r.x + r.w * (0.5 + k), r.y); ctx.lineTo(r.x + r.w * (0.5 + k), r.y + r.h); }
        else { ctx.moveTo(r.x, r.y + r.h * (0.5 + k)); ctx.lineTo(r.x + r.w, r.y + r.h * (0.5 + k)); }
      }
      ctx.stroke();
      ctx.fillStyle = "rgba(60,45,30,0.15)";
      for (let i = 0; i < n; i++) {
        const a = rr() * L, b = rr();
        const x = r.v ? r.x + b * r.w : r.x + a, y = r.v ? r.y + a : r.y + b * r.h;
        if (!rIn(x - 30, y - 30, 60, 60)) continue;
        ctx.beginPath(); ctx.ellipse(x, y, 10 + rr() * 22, 6 + rr() * 10, rr() * 3, 0, 6.28); ctx.fill();
      }
      return;
    }
    for (let i = 0; i < n; i++) {
      const a = rr() * L, b = rr(), pw = 30 + rr() * 60, ph = 20 + rr() * 30;
      const x = r.v ? r.x + b * (r.w - ph) : r.x + a, y = r.v ? r.y + a : r.y + b * (r.h - ph);
      const w = r.v ? ph : pw, h = r.v ? pw : ph;
      if (!rIn(x, y, w, h)) { rr(); continue; }
      ctx.fillStyle = rr() < 0.5 ? "rgba(30,28,26,0.35)" : "rgba(150,140,125,0.18)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "rgba(25,22,20,0.45)"; ctx.lineWidth = 1.5; ctx.beginPath();
      let cx = x + w / 2, cy = y + h / 2; ctx.moveTo(cx, cy);
      for (let j = 0; j < 4; j++) { cx += (rr() - 0.5) * 50; cy += (rr() - 0.5) * 50; ctx.lineTo(cx, cy); }
      ctx.stroke();
    }
  }

  // 차선: 큰길은 노란 겹선 + 흰 점선, 보통 길은 노란 점선, 낡은 길은 흐린 선, 흙길은 없음. 큰길 교차로에 횡단보도
  // (도로 한 토막의 양 끝은 교차로라서 비움)
  function drawRoadMarks(state, rIn) {
    for (const r of state.roads) {
      if (r.st === "dirt" || !rIn(r.x, r.y, r.bw, r.bh)) continue;
      ctx.save(); ctx.translate(r.cx, r.cy); ctx.rotate(r.a);
      // 토막 끝은 교차로 가운데보다 e만큼 더 나가 있고, 교차로 가장자리는 가운데에서 e만큼 안쪽
      const a0 = -r.len / 2 + 2 * r.e1, a1 = r.len / 2 - 2 * r.e2, half = r.w / 2;
      const line = (off, col, wd, dash) => {
        ctx.strokeStyle = col; ctx.lineWidth = wd; ctx.setLineDash(dash || []);
        ctx.beginPath(); ctx.moveTo(a0 + 6, off); ctx.lineTo(a1 - 6, off); ctx.stroke();
      };
      if (r.main) {
        line(-4, "rgba(235,200,80,0.8)", 3); line(4, "rgba(235,200,80,0.8)", 3);
        line(-half / 2, "rgba(240,240,230,0.55)", 3, [30, 26]); line(half / 2, "rgba(240,240,230,0.55)", 3, [30, 26]);
        line(-half + 8, "rgba(240,240,230,0.45)", 2); line(half - 8, "rgba(240,240,230,0.45)", 2); // 갓길선
      } else if (r.st === "worn") line(0, "rgba(220,215,200,0.25)", 3, [20, 40]);
      else line(0, "rgba(230,200,90,0.55)", 4, [34, 30]);
      ctx.setLineDash([]);
      // 횡단보도: 큰길이 교차로에 닿는 양쪽 끝
      if (r.main) {
        ctx.fillStyle = "rgba(240,240,230,0.5)";
        for (const edge of [r.e1 > 0 ? a0 + 6 : null, r.e2 > 0 ? a1 - 30 : null]) {
          if (edge === null) continue;
          for (let k = -half + 8; k < half - 12; k += 16) ctx.fillRect(edge, k, 24, 9);
        }
      }
      ctx.restore();
    }
  }

  function drawPath(d) {
    const c = ["#bfb39c", "#a9a39a", "#c4ab8a", "#b5ab9e"][(d.c || 0) % 4];
    ctx.fillStyle = "rgba(0,0,0,0.12)"; ctx.fillRect(d.x + 2, d.y + 2, d.w, d.h);
    ctx.fillStyle = c; ctx.fillRect(d.x, d.y, d.w, d.h);
    ctx.strokeStyle = "rgba(60,45,30,0.25)"; ctx.lineWidth = 1.5; ctx.beginPath();
    if (d.w < d.h) for (let y = d.y + 18; y < d.y + d.h; y += 18) { ctx.moveTo(d.x, y); ctx.lineTo(d.x + d.w, y); }
    else for (let x = d.x + 18; x < d.x + d.w; x += 18) { ctx.moveTo(x, d.y); ctx.lineTo(x, d.y + d.h); }
    ctx.stroke();
  }

  // 문: 바닥 쪽 문턱 + 문짝 + 바깥 발판. 문짝은 경첩을 축으로 안쪽으로 열림 (doorAnim: 0 = 닫힘, 1 = 활짝)
  const doorAnim = {};
  function drawDoors(list, rIn, dt, still) {
    const t = C.TOWN.wall, byId = grp && grp.byId;
    for (const b of list) {
      if (!b.doors || !rIn(b.x - 40, b.y - 40, b.w + 80, b.h + 80)) continue;
      for (const d of b.doors) {
        const q = byId && byId.get(d.rid);
        const broken = !q || q.dead;
        const goal = broken || q.open ? 1 : 0;
        const cur = doorAnim[d.rid] === undefined ? goal : doorAnim[d.rid];
        // 열릴 땐 휙, 닫힐 땐 조금 천천히 (끝에서 살짝 느려짐)
        const k = still ? cur : (doorAnim[d.rid] = cur + (goal - cur) * (dt ? 1 - Math.exp(-(goal > cur ? 11 : 9) * dt) : 1));
        const hor = d.side === "n" || d.side === "s";
        const inward = d.side === "n" || d.side === "w" ? 1 : -1; // 안쪽 방향 (+y 또는 +x)
        const out = -inward;
        const hw = d.w / 2;
        // 발판 (바깥)
        ctx.fillStyle = d.main ? "#8a3a2e" : "#5a5248";
        if (hor) ctx.fillRect(d.x - hw * 0.7, d.y + out * (t / 2) + (out > 0 ? 2 : -14), hw * 1.4, 12);
        else ctx.fillRect(d.x + out * (t / 2) + (out > 0 ? 2 : -14), d.y - hw * 0.7, 12, hw * 1.4);
        // 문턱
        ctx.fillStyle = "#c9b79a";
        if (hor) ctx.fillRect(d.x - hw, d.y - t / 2, d.w, t); else ctx.fillRect(d.x - t / 2, d.y - hw, t, d.w);
        // 문틀 기둥
        ctx.fillStyle = "#2a2018";
        if (hor) { ctx.fillRect(d.x - hw - 3, d.y - t / 2 - 1, 5, t + 2); ctx.fillRect(d.x + hw - 2, d.y - t / 2 - 1, 5, t + 2); }
        else { ctx.fillRect(d.x - t / 2 - 1, d.y - hw - 3, t + 2, 5); ctx.fillRect(d.x - t / 2 - 1, d.y + hw - 2, t + 2, 5); }
        const leaves = d.w > 100 ? 2 : 1, lw = d.w / leaves;
        const ang = k * Math.PI / 2 * 0.95;
        for (let i = 0; i < leaves; i++) {
          const sgn = i === 0 ? 1 : -1;
          // 경첩 (문틀 한쪽 끝, 벽 가운데)
          const hx = hor ? d.x - sgn * hw : d.x, hy = hor ? d.y : d.y - sgn * hw;
          // 닫힌 방향(벽을 따라) → 열린 방향(안쪽)으로 돌림
          const cx = hor ? sgn : 0, cy = hor ? 0 : sgn, ox = hor ? 0 : inward, oy = hor ? inward : 0;
          const vx = cx * Math.cos(ang) + ox * Math.sin(ang), vy = cy * Math.cos(ang) + oy * Math.sin(ang);
          const L = lw - (leaves > 1 ? 1 : 2);
          if (broken) {
            // 부서진 문: 경첩에 매달린 짧은 조각만
            ctx.strokeStyle = "#5a3a22"; ctx.lineWidth = 5; ctx.lineCap = "round";
            ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx + vx * L * 0.3, hy + vy * L * 0.3); ctx.stroke();
            ctx.lineCap = "butt";
            continue;
          }
          // 여닫는 호 (살짝)
          if (k > 0.05) {
            ctx.strokeStyle = `rgba(255,245,220,${0.25 * k})`; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
            const a0 = Math.atan2(cy, cx), a1 = Math.atan2(vy, vx);
            ctx.beginPath(); ctx.arc(hx, hy, L, Math.min(a0, a1), Math.max(a0, a1));
            if (Math.abs(a0 - a1) > Math.PI) { ctx.beginPath(); ctx.arc(hx, hy, L, Math.max(a0, a1), Math.min(a0, a1) + 6.283); }
            ctx.stroke(); ctx.setLineDash([]);
          }
          // 문짝: 그림자 + 판자 + 손잡이
          const ex = hx + vx * L, ey = hy + vy * L;
          const dmg = q.mhp ? 1 - q.hp / q.mhp : 0;
          ctx.lineCap = "round";
          ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.lineWidth = 9;
          ctx.beginPath(); ctx.moveTo(hx + 2, hy + 3); ctx.lineTo(ex + 2, ey + 3); ctx.stroke();
          ctx.strokeStyle = d.main ? "#7a4a26" : "#6a6058"; ctx.lineWidth = 7;
          ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(ex, ey); ctx.stroke();
          ctx.strokeStyle = d.main ? "#a8693a" : "#8f857c"; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(hx + vx * 3, hy + vy * 3); ctx.lineTo(ex - vx * 3, ey - vy * 3); ctx.stroke();
          ctx.lineCap = "butt";
          if (dmg > 0.15) { // 금 간 자국
            ctx.strokeStyle = `rgba(20,10,4,${0.3 + dmg * 0.6})`; ctx.lineWidth = 1.5; ctx.beginPath();
            for (let c = 0; c < 1 + Math.floor(dmg * 4); c++) { const f = 0.2 + c * 0.2; ctx.moveTo(hx + vx * L * f - vy * 3, hy + vy * L * f + vx * 3); ctx.lineTo(hx + vx * L * (f + 0.06) + vy * 3, hy + vy * L * (f + 0.06) - vx * 3); }
            ctx.stroke();
          }
          circ(ex - vx * 7, ey - vy * 7, 2.2, "#e8c86a"); // 손잡이
          circ(hx, hy, 3, "#2a2018"); // 경첩
        }
      }
    }
  }

  // 가까운 문 위에 [E] 안내
  function drawDoorHint(state, me) {
    if (!me || !me.alive) return;
    // 가까이 아이템이 있으면 E는 줍기가 먼저라 문 안내는 숨김
    for (const g of state.items) if (!g.dead && (g.fl || 0) === (me.fl || 0) && (g.x - me.x) ** 2 + (g.y - me.y) ** 2 < (me.r + 38) ** 2) return;
    const touch = EFD.Input && EFD.Input.isTouch;
    const bx = EFD.World.boxNear(state, me);
    const q = bx || EFD.World.doorNear(state, me);
    if (!q) return;
    const c = EFD.World.center(state, q);
    const label = bx ? (touch ? "📦 " : "[E] ") + (C.OBJECTS[bx.k] ? C.OBJECTS[bx.k].name : "보관함") + " 열기" + (bx.inv.length ? "" : " (비었음)")
      : (touch ? "🚪 " : "[E] ") + (q.open ? "문 닫기" : "문 열기");
    ctx.font = "900 13px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const w = ctx.measureText(label).width + 14;
    ctx.fillStyle = "rgba(15,10,6,0.75)"; roundRect(c.x - w / 2, c.y - 44, w, 22, 6); ctx.fill();
    ctx.fillStyle = q.open ? "#f1e4cc" : "#ffe08a"; ctx.fillText(label, c.x, c.y - 33);
    ctx.textBaseline = "alphabetic";
  }

  // 설치물을 들고 있으면 놓일 자리를 미리 보여줌
  function drawGhost(state, me) {
    if (!me || !me.alive) return;
    const it = me.inv[me.sel], d = it && C.ITEMS[it.k];
    if (!d || d.t !== "build") return;
    const sp = it.k === "spikes", dist = sp ? 40 : 48;
    const x = me.x + Math.cos(me.a) * (me.r + dist), y = me.y + Math.sin(me.a) * (me.r + dist);
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = 0.45 + Math.sin(t * 6) * 0.1;
    ctx.strokeStyle = "#7dffb0"; ctx.lineWidth = 2; ctx.setLineDash([5, 4]);
    if (sp) { ctx.beginPath(); ctx.arc(0, 0, C.TRAP.r, 0, 6.28); ctx.stroke(); }
    else {
      ctx.rotate(me.a + Math.PI / 2);
      const w = it.k === "barricade" ? 72 : 60, h = it.k === "barricade" ? 14 : 30;
      ctx.fillStyle = "rgba(125,255,176,0.15)"; ctx.fillRect(-w / 2, -h / 2, w, h); ctx.strokeRect(-w / 2, -h / 2, w, h);
    }
    ctx.restore();
  }
  function drawTraps(state, fl, inView) {
    for (const g of state.traps) {
      if (g.dead || (g.fl || 0) !== fl || !inView(g.x, g.y, 30)) continue;
      ctx.fillStyle = "rgba(60,45,30,0.55)";
      ctx.beginPath(); ctx.arc(g.x, g.y, g.r, 0, 6.28); ctx.fill();
      ctx.fillStyle = "#b8bcc2";
      for (let i = 0; i < 9; i++) {
        const a = i * 2.4 + g.id, rr = (i % 3) * 6 + 4, x = g.x + Math.cos(a) * rr, y = g.y + Math.sin(a) * rr;
        ctx.beginPath(); ctx.moveTo(x, y - 5); ctx.lineTo(x + 3, y + 2); ctx.lineTo(x - 3, y + 2); ctx.fill();
      }
    }
  }

  // ── 한 층의 물건과 캐릭터 ──────────────────────────────
  function drawLayer(state, fl, rIn, inView, dt) {
    // 바닥에 붙은 것 (깔개·계단): 구역 좌표계로
    eachFrame(state, rIn, (G, rI) => {
      for (const d of G.decos) if ((d.k === "rug" || d.k === "rubble") && (d.fl || 0) === fl && rI(d.x, d.y, d.w, d.h)) d.k === "rug" ? drawRug(d) : drawRubble(d);
      drawStairs(state, G.stairs, fl, rI);
    });
    for (const d of decals) {
      if ((d.fl || 0) !== fl || !inView(d.x, d.y, d.r)) continue;
      ctx.fillStyle = `rgba(${d.c},${d.a})`;
      ctx.beginPath();
      ctx.ellipse(d.x, d.y, d.r, d.r * 0.7, d.rot, 0, 6.28);
      ctx.fill();
    }
    if (fl === 0 && state.escape) drawEscape(state.escape);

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

    drawTraps(state, fl, inView);
    // 바닥에 떨어진 아이템 (빛나는 원 + 아이콘)
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (const g of state.items) {
      if ((g.fl || 0) !== fl || !inView(g.x, g.y, 20)) continue;
      const d = C.ITEMS[g.it.k], bob = Math.sin(t * 3 + g.id) * 1.5;
      const col = d.t === "gun" || d.t === "melee" || d.t === "throw" ? "255,200,110" : d.t === "ammo" ? "255,240,150" : d.t === "med" ? "255,140,140" : "150,220,255";
      ctx.fillStyle = `rgba(${col},${0.22 + Math.sin(t * 4 + g.id) * 0.08})`;
      ctx.beginPath(); ctx.arc(g.x, g.y + bob, 15, 0, 6.28); ctx.fill();
      ctx.strokeStyle = `rgba(${col},0.7)`; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.font = "16px sans-serif";
      ctx.fillText(d.icon, g.x, g.y + bob + 1);
    }
    ctx.textBaseline = "alphabetic";
    // 날아가는 수류탄·화염병, 불길
    for (const f of state.fires) {
      if ((f.fl || 0) !== fl || !inView(f.x, f.y, f.r)) continue;
      const a = Math.min(1, f.t);
      const g = ctx.createRadialGradient(f.x, f.y, 4, f.x, f.y, f.r);
      g.addColorStop(0, `rgba(255,200,80,${0.55 * a})`); g.addColorStop(0.6, `rgba(255,90,20,${0.35 * a})`); g.addColorStop(1, "rgba(120,20,0,0)");
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.28); ctx.fill();
      if (Math.random() < 0.5 * a) parts.push({ k: "fire", x: f.x + (Math.random() - 0.5) * f.r * 1.4, y: f.y + (Math.random() - 0.5) * f.r * 1.4, vx: 0, vy: -30, life: 0.4, max: 0.4, s: 4 + Math.random() * 6, fl });
    }
    for (const n of state.nades) {
      if ((n.fl || 0) !== fl) continue;
      const h = n.fly > 0 ? Math.sin(Math.max(0, n.fly) / 0.55 * Math.PI) * 18 : 0;
      ctx.fillStyle = "rgba(0,0,0,0.3)"; ctx.beginPath(); ctx.ellipse(n.x + 3, n.y + 4, 6, 3, 0, 0, 6.28); ctx.fill();
      ctx.fillStyle = n.k === "molotov" ? "#6aa04a" : "#3e4a2e";
      ctx.beginPath(); ctx.arc(n.x, n.y - h, 6, 0, 6.28); ctx.fill();
      if (n.k === "grenade" && n.fly <= 0 && Math.floor(t * 10) % 2) { ctx.fillStyle = "#ff4a3a"; ctx.beginPath(); ctx.arc(n.x, n.y, 2.5, 0, 6.28); ctx.fill(); }
      if (n.k === "molotov") { ctx.fillStyle = "#ffb03a"; ctx.beginPath(); ctx.arc(n.x + 4, n.y - h - 5, 3, 0, 6.28); ctx.fill(); }
    }
    // 근접 무기 휘두른 자국
    for (let i = swings.length - 1; i >= 0; i--) {
      const s = swings[i];
      if (s.fl !== fl) { if (s.fl !== curFl) swings.splice(i, 1); continue; }
      s.life -= dt;
      if (s.life <= 0) { swings.splice(i, 1); continue; }
      const k = s.life / 0.18;
      ctx.strokeStyle = `rgba(255,245,220,${0.55 * k})`; ctx.lineWidth = 6 * k + 2;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.reach * 0.85, s.a - s.arc / 2, s.a + s.arc / 2); ctx.stroke();
    }

    // 그림자
    ctx.fillStyle = "rgba(40,25,10,0.28)";
    for (const e of state.enemies) if ((e.fl || 0) === fl && inView(e.x, e.y, e.r)) { ctx.beginPath(); ctx.ellipse(e.x + 4, e.y + e.r * 0.6, e.r, e.r * 0.45, 0, 0, 6.28); ctx.fill(); }

    if (fl === 0) for (const o of state.obstacles) if (inView(o.x, o.y, o.r * 1.4)) drawObstacle(o);
    eachFrame(state, rIn, (G, rI) => {
      drawRects(G.rects, rI, fl, dt);
      if (fl === 0) drawDoors(G.buildings, rI, dt);
    });

    for (const e of state.enemies) if ((e.fl || 0) === fl && inView(e.x, e.y, e.r + 20)) drawEnemy(e, state);
    for (const id in state.players) { const p = state.players[id]; if ((p.fl || 0) === fl) drawPlayer(p, id === localPid, dt); }

    // 총알
    ctx.lineCap = "round";
    for (const b of state.bullets) {
      if ((b.fl || 0) !== fl || !inView(b.x, b.y, 30)) continue;
      if (b.k === "arrow") {
        ctx.strokeStyle = "#c8a070"; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(b.x - b.vx * 0.04, b.y - b.vy * 0.04); ctx.lineTo(b.x, b.y); ctx.stroke();
        continue;
      }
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

  // 무너진 벽 잔해: 돌·벽돌 조각 (seed로 매번 같은 모양)
  function drawRubble(d) {
    const rr = hashR(d.seed * 7 + 3), n = Math.min(26, 6 + Math.round((d.w * d.h) / 120));
    ctx.fillStyle = "rgba(40,30,22,0.35)";
    ctx.fillRect(d.x, d.y, d.w, d.h);
    for (let i = 0; i < n; i++) {
      const x = d.x + rr() * d.w, y = d.y + rr() * d.h, s = 3 + rr() * 7;
      ctx.fillStyle = ["#6a584a", "#5a4a3c", "#8a7a68", "#4a3f36"][Math.floor(rr() * 4)];
      ctx.save(); ctx.translate(x, y); ctx.rotate(rr() * 3); ctx.fillRect(-s / 2, -s / 2, s, s * 0.7); ctx.restore();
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

  // 계단: 층을 바꾸는 쪽 끝으로 갈수록 밝아지면(올라감) ▲, 어두워지면(내려감) ▼
  function drawStairs(state, list, fl, rIn) {
    const Wd = EFD.World;
    for (const st of list) {
      const isA = st.fl === fl, isB = st.to === fl;
      if ((!isA && !isB) || !rIn(st.x, st.y, st.w, st.h)) continue;
      const other = isA ? st.to : st.fl, upward = Wd.floorHeight(other) > Wd.floorHeight(fl);
      const g = Wd.geo(st), n = 8, sl = g.L / n;
      for (let i = 0; i < n; i++) {
        // k: 층이 바뀌는 끝에 가까울수록 1
        const k = isA ? (i + 0.5) / n : 1 - (i + 0.5) / n;
        const v = upward ? Math.round(110 + 100 * k) : Math.round(120 - 95 * k);
        const r = g.box(i * sl, (i + 1) * sl, g.c0, g.c1);
        ctx.fillStyle = `rgb(${v},${Math.round(v * 0.86)},${Math.round(v * 0.7)})`;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        const e = g.box((i + 1) * sl - 2, (i + 1) * sl, g.c0, g.c1);
        ctx.fillStyle = "rgba(0,0,0,0.3)"; ctx.fillRect(e.x, e.y, e.w, e.h);
      }
      const b = state.buildings.find((q) => q.id === st.b);
      const c = g.pt(g.L / 2, g.cm);
      ctx.font = "900 18px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const a = 0.65 + Math.sin(t * 4) * 0.25;
      ctx.fillStyle = upward ? `rgba(255,235,170,${a})` : `rgba(170,215,255,${a})`;
      ctx.fillText(upward ? "▲" : "▼", c.x, c.y - 8);
      ctx.font = "800 11px sans-serif";
      ctx.fillText(Wd.floorName(b, other), c.x, c.y + 12);
      ctx.textBaseline = "alphabetic";
    }
  }

  // 가구 색 (부서질 때 파편 색으로도 씀)
  const OBJ_COL = {
    bench: "#7a5233", door: "#7a4a26",
    sofa: "#6b4a7a", armchair: "#6b4a7a", tv: "#1d1d22", coffee: "#7a5233", bookshelf: "#5a3d26", plant: "#4f8a3a",
    fridge: "#a8c8d4", sink: "#9aa3a8", stove: "#3a3a3a", cupboard: "#8a6440", gas: "#c0392b", table: "#5e4128", chair: "#7a5233",
    bed: "#9b4d40", wardrobe: "#6a4a30", desk: "#8a6a48", nightstand: "#7a5233", bathtub: "#e8eef0", toilet: "#eef2f2", basin: "#e8eef0",
    shelf: "#6e5c48", counter: "#6b4f38", crate: "#9a7040", barrel: "#b5402f", cart: "#9aa0a6", rack: "#777", washer: "#e6e8ea",
    pc: "#4a4a52", workbench: "#6e5a40", gunrack: "#3a2e24", oven: "#555", machine: "#2a2a2a", mirror: "#8fb8c8", gym: "#333",
    trash: "#3d6b45", barricade: "#8a6a40", pbench: "#6e5a40", pump: "#b8342a", wall: "#3a2f28", rail: "#4a3a2e", ruin: "#6a584a",
  };
  const SOFA_COL = ["#6b4a7a", "#4a6b7a", "#7a5a3a", "#3e6b55"];
  const BOOKS = ["#c0392b", "#e2b13c", "#3d8fb5", "#7db55a", "#e8e0d0", "#8e5ab5"];

  function drawRects(list, rIn, fl, dt) {
    for (const r of list) {
      if (r.dead || r.k === "door" || (r.fl || 0) !== fl || !rIn(r.x, r.y, r.w, r.h)) continue;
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
      case "wall": {
        const bb = r.b && curState && curState.buildings[r.b - 1];
        box(x, y, w, h, bb && bb.pal && bb.kind === "house" ? WALL_COL[bb.pal.wall % WALL_COL.length] : col);
        box(x, y, w, Math.min(4, h), "rgba(255,240,220,0.12)");
        break;
      }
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
      case "barricade": {
        // 나무판 여러 장 + 못
        const n = Math.max(3, Math.floor(L / 16));
        for (let i = 0; i < n; i++) seg(i, n, 1, (a, b, c, d) => { box(a, b, c, d, i % 2 ? "#8a6a40" : "#9a7a4a"); box(a + 1, b + 1, Math.max(2, c - 2), 2, "#b8955e"); });
        box(hor ? x : x + w / 2 - 2, hor ? y + h / 2 - 2 : y, hor ? w : 4, hor ? 4 : h, "#5a4028");
        break;
      }
      case "pbench":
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
      case "bench":
        box(x, y, w, h, "#7a5233");
        ctx.strokeStyle = "rgba(0,0,0,0.3)"; ctx.lineWidth = 1; ctx.beginPath();
        for (let i = 1; i < 3; i++) { if (hor) { ctx.moveTo(x, y + (h * i) / 3); ctx.lineTo(x + w, y + (h * i) / 3); } else { ctx.moveTo(x + (w * i) / 3, y); ctx.lineTo(x + (w * i) / 3, y + h); } }
        ctx.stroke();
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

  // 지붕: 내가 들어간 건물만 투명해짐. 집은 박공·모임·평지붕 3가지, 문 위에는 차양
  function drawRoofs(state, rIn, dt) {
    eachFrame(state, rIn, (G, rI, F) => drawRoofsFrame(state, G, rI, F, dt));
  }
  function drawRoofsFrame(state, G, rIn, F, dt) {
    const me0 = state.players[localPid];
    const me = me0 && EFD.World.toL(F, me0.x, me0.y); // 내 위치를 이 구역 좌표로
    const k = 1 - Math.exp(-10 * dt);
    for (const b of G.buildings) {
      const inside = me && me.x > b.x && me.x < b.x + b.w && me.y > b.y && me.y < b.y + b.h;
      const cur = roofA[b.id] === undefined ? 1 : roofA[b.id];
      const a = (roofA[b.id] = cur + ((inside ? 0 : 1) - cur) * (dt ? k : 1));
      if (a < 0.02 || !rIn(b.x - 30, b.y - 30, b.w + 60, b.h + 60)) continue;
      const pal = b.pal || { roof: b.id, type: "gable", dir: 0 };
      const col = b.kind === "house" ? HOUSE_ROOF[pal.roof % HOUSE_ROOF.length] : b.kind === "shop" ? SHOP_ROOF[(pal.roof + b.id) % SHOP_ROOF.length] : ROOF[b.kind] || ROOF.mart;
      ctx.globalAlpha = a;
      const X = b.x - 6, Y = b.y - 6, Wd = b.w + 12, Ht = b.h + 12;
      ctx.fillStyle = col[0];
      ctx.fillRect(X, Y, Wd, Ht);
      if (b.kind === "house" && pal.type === "gable") {
        // 박공지붕: 용마루 한 줄, 한쪽 면이 밝음
        ctx.fillStyle = col[1];
        if (b.w >= b.h) ctx.fillRect(X, Y, Wd, Ht / 2); else ctx.fillRect(X, Y, Wd / 2, Ht);
        ctx.strokeStyle = "rgba(0,0,0,0.18)"; ctx.lineWidth = 1; ctx.beginPath();
        if (b.w >= b.h) for (let y = Y + 12; y < Y + Ht; y += 12) { ctx.moveTo(X, y); ctx.lineTo(X + Wd, y); }
        else for (let x = X + 12; x < X + Wd; x += 12) { ctx.moveTo(x, Y); ctx.lineTo(x, Y + Ht); }
        ctx.stroke();
        ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.lineWidth = 3; ctx.beginPath();
        if (b.w >= b.h) { ctx.moveTo(X, Y + Ht / 2); ctx.lineTo(X + Wd, Y + Ht / 2); } else { ctx.moveTo(X + Wd / 2, Y); ctx.lineTo(X + Wd / 2, Y + Ht); }
        ctx.stroke();
      } else if (b.kind === "house" && pal.type === "hip") {
        // 모임지붕: 네 면이 가운데 용마루로 모임
        const r = Math.min(Wd, Ht) / 2;
        const ax = X + r, bx = X + Wd - r, ay = Y + r, by = Y + Ht - r;
        const face = (pts, c) => { ctx.fillStyle = c; ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); ctx.fill(); };
        face([[X, Y], [X + Wd, Y], [bx, ay], [ax, ay]], col[1]);
        face([[X, Y], [ax, ay], [ax, by], [X, Y + Ht]], shade(col[1], -10));
        face([[X, Y + Ht], [ax, by], [bx, by], [X + Wd, Y + Ht]], shade(col[0], -12));
        face([[X + Wd, Y], [X + Wd, Y + Ht], [bx, by], [bx, ay]], col[0]);
        ctx.strokeStyle = "rgba(0,0,0,0.3)"; ctx.lineWidth = 2; ctx.beginPath();
        ctx.moveTo(X, Y); ctx.lineTo(ax, ay); ctx.lineTo(bx, ay); ctx.lineTo(X + Wd, Y);
        ctx.moveTo(X, Y + Ht); ctx.lineTo(ax, by); ctx.lineTo(bx, by); ctx.lineTo(X + Wd, Y + Ht);
        ctx.moveTo(ax, ay); ctx.lineTo(ax, by); ctx.moveTo(bx, ay); ctx.lineTo(bx, by);
        ctx.stroke();
      } else {
        // 평지붕 (집의 옥상, 가게, 마트): 난간 테두리 + 실외기
        ctx.fillStyle = col[1];
        ctx.fillRect(b.x + 4, b.y + 4, b.w - 8, b.h - 8);
        ctx.fillStyle = "rgba(0,0,0,0.15)";
        if (b.kind === "house") {
          ctx.fillRect(b.x + b.w * 0.15, b.y + b.h * 0.2, 30, 22);
          ctx.beginPath(); ctx.arc(b.x + b.w * 0.75, b.y + b.h * 0.7, 18, 0, 6.28); ctx.fill(); // 물탱크
        } else for (let x = b.x + 30; x < b.x + b.w - 30; x += 90) ctx.fillRect(x, b.y + 20, 34, 24); // 환풍기
      }
      // 층수 표시 (집: 지붕에 작은 창)
      if (b.kind === "house" && b.floors > 1) {
        ctx.fillStyle = "rgba(255,235,180,0.35)";
        for (let i = 0; i < b.floors - 1; i++) ctx.fillRect(b.x + 14 + i * 22, b.y + 10, 14, 10);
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
      drawAwnings(b, col);
      ctx.globalAlpha = 1;
      // 폭발로 무너진 벽은 지붕 위에서도 보이게 (지붕 가장자리가 뚫리고 잔해)
      if (b.broke) for (const d of G.decos) if (d.k === "rubble" && d.b === b.id && !(d.fl || 0)) {
        ctx.globalAlpha = a * 0.85; ctx.fillStyle = "#1a120c"; ctx.fillRect(d.x + 4, d.y + 4, d.w - 8, d.h - 8); ctx.globalAlpha = 1; drawRubble(d);
      }
      // 지붕이 덮여 있어도 문이 열리고 닫히는 모습은 보이게 (문만 지붕 위에 한 번 더)
      drawDoors([b], () => true, 0, true);
    }
    // 주유소 지붕
    for (const c of G.canopies) {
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

  // 문 위 차양 + 안쪽을 가리키는 화살표 (지붕이 덮여 있어도 문 위치가 보이게)
  function drawAwnings(b, col) {
    for (const d of b.doors || []) {
      const hor = d.side === "n" || d.side === "s", out = d.side === "s" || d.side === "e" ? 1 : -1;
      const aw = d.w + 10, dp = 16;
      const ex = hor ? d.x : out > 0 ? b.x + b.w + 6 : b.x - 6, ey = hor ? (out > 0 ? b.y + b.h + 6 : b.y - 6) : d.y;
      const x = hor ? ex - aw / 2 : out > 0 ? ex : ex - dp, y = hor ? (out > 0 ? ey : ey - dp) : ey - aw / 2;
      const w = hor ? aw : dp, h = hor ? dp : aw;
      ctx.fillStyle = "rgba(0,0,0,0.25)"; ctx.fillRect(x + 3, y + 3, w, h);
      ctx.fillStyle = d.main ? "#e8dcc0" : "#bdb4a4"; ctx.fillRect(x, y, w, h);
      ctx.fillStyle = d.main ? "#d2402f" : "#6f8a96";
      const n = Math.max(3, Math.round(aw / 14));
      for (let i = 0; i < n; i += 2) {
        if (hor) ctx.fillRect(x + (i * aw) / n, y, aw / n, h); else ctx.fillRect(x, y + (i * aw) / n, w, aw / n);
      }
      // 화살표 (안쪽으로)
      const cx = hor ? ex : ex + out * dp / 2, cy = hor ? ey + out * dp / 2 : ey;
      ctx.fillStyle = d.main ? "#ffe9a8" : "#e8e0d0"; ctx.strokeStyle = "rgba(0,0,0,0.6)"; ctx.lineWidth = 2;
      ctx.beginPath();
      const s = 7, ix = hor ? 0 : -out, iy = hor ? -out : 0; // 안쪽 방향
      ctx.moveTo(cx + ix * s, cy + iy * s);
      ctx.lineTo(cx - ix * s + iy * s, cy - iy * s + ix * s);
      ctx.lineTo(cx - ix * s - iy * s, cy - iy * s - ix * s);
      ctx.closePath(); ctx.stroke(); ctx.fill();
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
    const gpoly = (pts) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath(); };
    for (const b of state.blocks) { const G = GROUND[b.ground] || GROUND.dirt; g.fillStyle = G[(b.tone || 0) % G.length]; if (b.poly) { gpoly(b.poly); g.fill(); } }
    for (const r of state.roads) {
      g.fillStyle = r.st === "dirt" ? "#7d6545" : r.main ? "#2e2c2a" : "#3d3a36";
      g.save(); g.translate(r.cx, r.cy); g.rotate(r.a); g.fillRect(-r.len / 2, -r.w / 2, r.len, r.w); g.restore();
    }
    const dk = Math.max(26, (2.2 * C.WORLD_W) / size);
    for (const G of groups(state)) {
      const F = G.fr && state.frames ? state.frames[G.fr] : null;
      g.save();
      if (F) { g.translate(F.wx, F.wy); g.rotate(F.a); g.translate(-F.lx, -F.ly); }
      g.fillStyle = "#4e4a45";
      for (const l of G.lots) g.fillRect(l.x, l.y, l.w, l.h);
      for (const b of G.buildings) { g.fillStyle = MAP_COL[b.kind] || "#999"; g.fillRect(b.x, b.y, b.w, b.h); }
      // 문 (흰 점)
      g.fillStyle = "#fff8e0";
      for (const b of G.buildings) for (const d of b.doors || []) g.fillRect(d.x - dk / 2, d.y - dk / 2, dk, dk);
      g.fillStyle = "#d9574a";
      for (const cp of G.canopies) g.fillRect(cp.x, cp.y, cp.w, cp.h);
      g.restore();
    }
    g.fillStyle = "#4f7a3a";
    for (const o of state.obstacles) if (o.k === "tree") { g.beginPath(); g.arc(o.x, o.y, o.r, 0, 6.28); g.fill(); }
    g.fillStyle = "#4f8fb0";
    for (const o of state.obstacles) if (o.k === "fountain") { g.beginPath(); g.arc(o.x, o.y, o.r, 0, 6.28); g.fill(); }
    g.fillStyle = "#6d5a47";
    for (const o of state.obstacles) if (o.k === "rock") { g.beginPath(); g.arc(o.x, o.y, o.r, 0, 6.28); g.fill(); }
    g.fillStyle = "#6b3a22";
    for (const o of state.obstacles) if (o.k === "wreck") g.fillRect(o.x - 20, o.y - 20, 40, 40);
    // 절벽 밖
    if (state.bound) {
      g.beginPath(); g.rect(-100, -100, C.WORLD_W + 200, C.WORLD_H + 200); boundPath(g, state.bound, 1);
      g.fillStyle = "#1c120b"; g.fill("evenodd");
      g.beginPath(); boundPath(g, state.bound, 1); g.strokeStyle = "#8a6440"; g.lineWidth = 30; g.stroke();
    }
    // 이름표
    const k = C.WORLD_W / size;
    g.textAlign = "center"; g.textBaseline = "middle";
    for (const b of state.buildings) {
      if (size < 520 || b.kind !== "mart") continue;
      g.font = `900 ${11 * k}px sans-serif`;
      const cc = EFD.World.center(state, b);
      g.fillStyle = "#000"; g.fillText(b.name, cc.x + 1.5 * k, cc.y + 1.5 * k);
      g.fillStyle = "#fff"; g.fillText(b.name, cc.x, cc.y);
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
      const legend = [["#fff36a", "나"], ["#e0b84a", "마트"], ["#7fae6a", "상가"], ["#b4664f", "주택"], ["#d9574a", "주유소"], ["#ff3c28", "좀비"], ["#7dffb0", "탈출"], ["#fff8e0", "문"]];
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
    if (o.k === "fountain") {
      circ(0, 0, o.r, "#a9a39a"); circ(0, 0, o.r - 8, "#4f8fb0");
      ctx.strokeStyle = "rgba(255,255,255,0.35)"; ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(0, 0, ((t * 14 + i * 14) % 40) + 6, 0, 6.28); ctx.stroke(); }
      circ(0, 0, 10, "#c9c3b8");
    } else if (o.k === "tree") {
      ctx.rotate(o.rot);
      if (o.v === 2) {
        // 야자수
        ctx.fillStyle = "#3f6b2e"; ctx.strokeStyle = "#2f5222"; ctx.lineWidth = 2;
        for (let i = 0; i < 7; i++) {
          ctx.save(); ctx.rotate((i / 7) * 6.28);
          ctx.beginPath(); ctx.ellipse(o.r * 0.75, 0, o.r * 0.85, o.r * 0.22, 0, 0, 6.28); ctx.fill(); ctx.stroke();
          ctx.restore();
        }
        circ(0, 0, o.r * 0.25, "#6b4a2a");
      } else {
        const c = o.v === 1 ? ["#6b7a35", "#87964a"] : ["#3e6b34", "#558a45"];
        circ(0, 0, o.r * 1.05, c[0]);
        circ(-o.r * 0.25, -o.r * 0.2, o.r * 0.6, c[1]);
        circ(o.r * 0.35, o.r * 0.2, o.r * 0.45, c[1]);
        circ(-o.r * 0.3, -o.r * 0.35, o.r * 0.22, "rgba(255,255,220,0.15)");
      }
    } else if (o.k === "wreck") {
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
    // 나를 알아챈 순간 머리 위에 "!"
    if (e.alertT !== undefined && state.time - e.alertT < 1.4) {
      const k = state.time - e.alertT, y = e.y - e.r - 14 - Math.min(6, k * 30);
      ctx.font = "900 18px sans-serif"; ctx.textAlign = "center";
      ctx.fillStyle = `rgba(0,0,0,${0.6 * (1 - k / 1.4)})`; ctx.fillText("!", e.x + 1, y + 1);
      ctx.fillStyle = `rgba(255,70,50,${1 - k / 1.4})`; ctx.fillText("!", e.x, y);
    }
    // 가장 가까운 플레이어 쪽을 바라봄
    let face = 0, best = 1e12;
    for (const id in state.players) {
      const p = state.players[id];
      if (!p.alive) continue;
      const d = (p.x - e.x) ** 2 + (p.y - e.y) ** 2;
      if (d < best) { best = d; face = Math.atan2(p.y - e.y, p.x - e.x); }
    }
    if (!e.hunt && e.wa !== null && e.wa !== undefined) face = e.wa; // 방황 중엔 걷는 쪽을 봄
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


    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.a);
    // 손에 든 것
    const it = p.inv && p.inv[p.sel], d = it && C.ITEMS[it.k];
    if (!it) { // 맨주먹: 휘두를 때 주먹이 앞으로 나감
      const k = p.swingT > 0 ? Math.sin((p.swingT / 0.22) * Math.PI) : 0;
      ctx.fillStyle = "#d9b27a"; ctx.strokeStyle = "#2a1a0e"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.r * 0.7 + k * 14, 6, 4.5, 0, 6.28); ctx.fill(); ctx.stroke();
    }
    if (d && d.t === "gun") {
      const L = it.k === "rifle" ? 22 : it.k === "shotgun" ? 18 : it.k === "smg" ? 14 : it.k === "bow" ? 0 : 10;
      if (it.k === "bow") {
        ctx.strokeStyle = "#7a5233"; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(p.r * 0.6, 0, p.r + 2, -1.1, 1.1); ctx.stroke();
        ctx.strokeStyle = "#ddd"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(p.r * 0.6 + Math.cos(-1.1) * (p.r + 2), Math.sin(-1.1) * (p.r + 2)); ctx.lineTo(p.r * 0.6 + Math.cos(1.1) * (p.r + 2), Math.sin(1.1) * (p.r + 2)); ctx.stroke();
      } else {
        ctx.fillStyle = "#222";
        ctx.fillRect(p.r * 0.3, -3.5, p.r + L, 7);
        ctx.fillStyle = it.k === "shotgun" ? "#6a4a2a" : "#3a3a3a";
        ctx.fillRect(p.r * 0.3, -2, p.r + L - 8, 4);
      }
    } else if (d && d.t === "melee") {
      // 휘두르는 중이면 앞에서 옆으로 쓸고 지나감
      const sw = p.swingT > 0 ? (p.swingT / 0.22 - 0.5) * d.arc : -0.5;
      const L = d.reach * 0.75;
      ctx.save(); ctx.rotate(sw);
      ctx.strokeStyle = it.k === "bat" ? "#b08850" : it.k === "knife" ? "#cfd6dc" : it.k === "spear" ? "#8a6a48" : "#7a7a80";
      ctx.lineWidth = it.k === "bat" ? 6 : it.k === "knife" ? 3 : 4;
      ctx.beginPath(); ctx.moveTo(p.r * 0.5, 0); ctx.lineTo(p.r * 0.5 + L, 0); ctx.stroke();
      if (it.k === "axe") { ctx.fillStyle = "#aab"; ctx.fillRect(p.r * 0.5 + L - 10, -9, 10, 12); }
      if (it.k === "spear") { ctx.fillStyle = "#ccd"; ctx.beginPath(); ctx.moveTo(p.r * 0.5 + L + 10, 0); ctx.lineTo(p.r * 0.5 + L - 2, -4); ctx.lineTo(p.r * 0.5 + L - 2, 4); ctx.fill(); }
      ctx.restore();
    } else if (d && d.t === "throw") {
      ctx.fillStyle = it.k === "molotov" ? "#6aa04a" : "#3e4a2e";
      ctx.beginPath(); ctx.arc(p.r + 3, 4, 5, 0, 6.28); ctx.fill();
    } else if (d) {
      ctx.font = "12px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(d.icon, p.r + 4, 5); ctx.textBaseline = "alphabetic";
    }
    if (muzzle[p.id] > 0) {
      muzzle[p.id] -= dt;
      ctx.fillStyle = "rgba(255,220,120,0.95)";
      ctx.beginPath(); ctx.moveTo(p.r * 1.3 + 12, -6); ctx.lineTo(p.r * 1.3 + 30, 0); ctx.lineTo(p.r * 1.3 + 12, 6); ctx.fill();
    }
    // 몸 (몸 장비에 따라 색이 바뀜)
    const eq = p.eq || {}, body = eq.body && eq.body.k, head = eq.head && eq.head.k;
    ctx.fillStyle = p.hurt > 0 ? "#ff8a7a" : body === "vest" ? "#5d6b45" : body === "jacket" ? "#5a3a26" : isMe ? "#d9b27a" : "#9fc0e0";
    ctx.strokeStyle = "#2a1a0e"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, 0, p.r, 0, 6.28); ctx.fill(); ctx.stroke();
    if (eq.acc1 && C.ITEMS[eq.acc1.k].bag || eq.acc2 && C.ITEMS[eq.acc2.k].bag) { ctx.fillStyle = "#6b4a2e"; roundRect(-p.r - 4, -7, 8, 14, 3); ctx.fill(); }
    // 머리 (모자·헬멧)
    ctx.fillStyle = head === "helmet" ? "#4a5a38" : head === "cap" ? "#2f4f8a" : isMe ? "#8a5a2e" : "#3e5f80";
    ctx.beginPath(); ctx.arc(-2, 0, p.r * (head === "helmet" ? 0.82 : 0.72), 0, 6.28); ctx.fill();
    if (head === "cap") { ctx.fillRect(p.r * 0.3, -5, 7, 10); }
    else if (head !== "helmet") { ctx.fillStyle = "#b3261e"; ctx.fillRect(-p.r * 0.75, -2, p.r * 0.5, 4); }
    ctx.restore();

    // 재장전 원
    if (p.reloadT > 0) {
      const k = 1 - p.reloadT / (p.reloadMax || 1);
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
