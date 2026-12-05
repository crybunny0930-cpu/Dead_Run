/* =====================================================================
 * sim.js — 게임 규칙(시뮬레이션)
 * ---------------------------------------------------------------------
 * 이 파일은 화면, 키보드, 소리를 전혀 모릅니다. 오직 "규칙"만 계산합니다.
 *
 *   state  = EFD.Sim.createState({ seed, players: [{ id, name, meta }] })
 *   EFD.Sim.step(state, { [플레이어id]: 입력 })   // 1/60초 진행
 *
 * 이렇게 나눠 두면 나중에 멀티플레이를 만들 때 이 파일을 그대로 서버(Node.js)
 * 에서 돌리고, 각 플레이어는 "입력"만 보내고 "state"만 받으면 됩니다.
 *
 * 규칙:
 *  - state 안에는 숫자/문자열/배열/객체만 넣습니다 (JSON으로 보낼 수 있게).
 *  - 무작위는 Math.random 대신 rnd(state)를 씁니다 (같은 seed → 같은 결과).
 *  - 소리·효과 같은 연출은 state.events 에 기록만 하고, 화면 쪽이 꺼내 씁니다.
 * ===================================================================== */
var EFD = (globalThis.EFD = globalThis.EFD || {});

(function () {
  const C = EFD.CONFIG;
  const DT = 1 / C.TICK_RATE;
  const TAU = Math.PI * 2;

  // ── 결정적 난수 (mulberry32) ─────────────────────────────
  function rnd(s) {
    let t = (s.rng = (s.rng + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const rrange = (s, a, b) => a + (b - a) * rnd(s);
  function pickWeighted(s, mix) {
    let total = 0;
    for (const k in mix) total += mix[k];
    let r = rnd(s) * total;
    for (const k in mix) { r -= mix[k]; if (r <= 0) return k; }
    return Object.keys(mix)[0];
  }
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const ev = (s, e) => s.events.push(e);

  // ── 상태 만들기 ─────────────────────────────────────────
  function createState(opts) {
    opts = opts || {};
    const s = {
      v: 1,
      seed: (opts.seed >>> 0) || 1,
      rng: (opts.seed >>> 0) || 1,
      tick: 0,
      time: 0,
      phase: "calm",          // calm(고요한 시간) | wave | escape | won | lost
      wave: 0,                // 다음(또는 지금) 웨이브 번호, 0부터 (화면에는 +1 해서 표시)
      phaseT: C.CALM.first,
      warned: false,
      roamAcc: 0,
      spawnAcc: 0,
      nextId: 1,
      players: {},
      enemies: [],
      bullets: [],
      ebullets: [],
      gems: [],
      items: [],              // 바닥에 떨어진 아이템 { id, it:{k,n,dur,mag}, x, y, fl }
      nades: [],              // 날아가는 수류탄·화염병
      fires: [],              // 화염병 불길
      traps: [],              // 설치한 가시 덫
      obstacles: [],          // 바위·폐차 (원형) — 나머지 맵 데이터는 world.js가 채움
      escape: null,
      boss: null,             // 보스 id
      bossKilled: false,
      scrap: 0,               // 이번 판에서 모은 고철
      events: [],
    };
    EFD.World.generate(s, rnd);
    spawnLoot(s);
    const list = opts.players && opts.players.length ? opts.players : [{ id: "p1", name: "생존자" }];
    list.forEach((pl, i) => {
      const ang = (i / list.length) * TAU;
      const off = list.length > 1 ? 40 : 0;
      s.players[pl.id] = makePlayer(s, pl, C.WORLD_W / 2 + Math.cos(ang) * off, C.WORLD_H / 2 + Math.sin(ang) * off);
    });
    // 처음부터 방황하는 좀비를 채워 둠
    for (let i = 0; i < C.CALM.roam * 2; i++) { s.roamAcc = 1; updateRoamers(s, 1); }
    s.roamAcc = 0;
    ev(s, { t: "calm", n: 1, first: true });
    return s;
  }

  /** 보관함(냉장고·서랍·옷장·상자…)마다 내용물을 넣어 둠 */
  function spawnLoot(s) {
    const byId = new Map();
    for (const b of s.buildings) byId.set(b.id, b);
    for (const q of s.rects) {
      const o = C.OBJECTS[q.k];
      if (!o || !o.box) continue;
      const B = C.BOX[o.box], b = byId.get(q.b);
      const bt = C.LOOT[(b && b.loot) || "other"] || C.LOOT.other;
      q.inv = [];
      const n = B.n[0] + Math.floor(rnd(s) * (B.n[1] - B.n[0] + 1));
      for (let i = 0; i < n; i++) {
        let table = B.t === "building" ? bt : B.t;
        if (table["*"]) { const mine = rnd(s) < table["*"] / 12; table = { ...table }; delete table["*"]; if (mine) table = bt; } // 상자는 가끔 그 건물 물건
        putBox(q, rollLoot(s, table));
      }
      const bpk = (o.box === "desk" || o.box === "book" || o.box === "gun" ? 2 : 1) * C.BP_CHANCE;
      if (rnd(s) < bpk) putBox(q, newItem(pickBp(s)));
    }
  }
  function pickBp(s) {
    const ks = Object.keys(IT).filter((k) => IT[k].t === "bp");
    return ks[Math.floor(rnd(s) * ks.length)];
  }
  function putBox(q, it) {
    const d = IT[it.k];
    if (d.max) for (const o of q.inv) if (o.k === it.k && o.n < d.max) { const mv = Math.min(d.max - o.n, it.n); o.n += mv; it.n -= mv; if (it.n <= 0) return; }
    if (q.inv.length < 12) q.inv.push(it);
  }

  function makePlayer(s, info, x, y) {
    const P = C.PLAYER, m = info.meta || {};
    const maxHp = P.maxHp + (m.m_hp || 0);
    const p = {
      id: info.id, name: info.name || info.id,
      x, y, r: P.radius, a: 0, fl: 0,
      hp: maxHp, maxHp, alive: true,
      iframe: 0, hurt: 0,
      dashT: 0, dashCd: 0, ddx: 0, ddy: 0,
      reloadT: 0, reloadMax: 0, fireCd: 0, swingT: 0, useT: 0,
      inv: new Array(2 + C.INV_SIZE).fill(null), // 0·1 = 하단 바, 나머지 = 가방 (쓸 수 있는 칸 수는 cap)
      cap: P.bag,
      eq: { head: null, body: null, arms: null, legs: null, acc1: null, acc2: null }, // 입은 장비
      known: {},                                 // 찾은 청사진 (개조 부품 이름 → true)
      sel: 0,
      hunger: 100, thirst: 100, starveT: 0,
      prevFire: false, dryT: 0,
      meta: { dmg: 1 + 0.08 * (m.m_dmg || 0), reload: Math.pow(0.93, m.m_reload || 0), speed: 1 + 0.05 * (m.m_speed || 0), bag: m.m_magnet || 0 },
      st: null,
      kills: 0, shots: 0, hits: 0,
      in: { mx: 0, my: 0, a: 0, fire: false },
    };
    recalc(p);
    // 시작 장비: 무작위 원거리 무기(탄창 가득) + 그 탄약
    const gk = C.START_GUNS[Math.floor(rnd(s) * C.START_GUNS.length)], g = C.ITEMS[gk];
    const gun = newItem(gk);
    gun.mag = g.mag;
    p.inv[0] = gun;
    const extra = Math.max(8, Math.round(g.mag * (g.mag <= 1 ? 16 : g.mag <= 6 ? 4.5 : 3.5)));
    addItem(p, newItem(g.ammo, Math.min(extra, C.ITEMS[g.ammo].max)));
    if (m.m_start) { addItem(p, newItem("bandage", 2)); addItem(p, newItem("can", 1)); addItem(p, newItem("water", 1)); }
    return p;
  }

  /** 장비·영구 강화로 정해지는 능력치를 다시 계산 */
  const SLOTS = ["head", "body", "arms", "legs", "acc1", "acc2"];
  function recalc(p) {
    const P = C.PLAYER, M = p.meta;
    const st = { dmgMul: M.dmg, meleeMul: 1, reloadMul: M.reload, moveSpeed: P.moveSpeed * M.speed, dashCd: P.dashCd, crit: C.WEAPON.crit, def: 0, light: 0 };
    let bag = 0;
    for (const sl of SLOTS) {
      const it = p.eq[sl];
      if (!it) continue;
      const d = IT[it.k];
      if (d.def) st.def += d.def;
      if (d.reload) st.reloadMul *= d.reload;
      if (d.melee) st.meleeMul *= d.melee;
      if (d.speed) st.moveSpeed *= d.speed;
      if (d.light) st.light = Math.max(st.light, d.light);
      if (d.bag) bag = Math.max(bag, d.bag);
    }
    st.def = Math.min(0.65, st.def);
    p.st = st;
    p.cap = Math.min(C.INV_SIZE, P.bag + M.bag + bag);
  }

  // ── 아이템 · 가방 ───────────────────────────────────────
  const IT = C.ITEMS;
  function newItem(k, n) {
    const d = IT[k], it = { k };
    if (d.dur) it.dur = d.dur;
    if (d.t === "gun") it.mag = 0;
    if (d.max) it.n = Math.max(1, Math.min(d.max, n || 1));
    return it;
  }
  const isHand = (d) => d.t === "gun" || d.t === "melee" || d.t === "throw";
  /** 가방에 넣기. 겹칠 수 있으면 먼저 겹치고, 남은 개수를 돌려줌 (0 = 다 들어감) */
  function addItem(p, it) {
    const d = IT[it.k];
    if (d.max) {
      for (const o of p.inv) {
        if (!o || o.k !== it.k || o.n >= d.max) continue;
        const mv = Math.min(d.max - o.n, it.n);
        o.n += mv; it.n -= mv;
        if (it.n <= 0) return 0;
      }
    }
    // 무기는 빈 하단 바 칸에 먼저, 나머지는 가방에 먼저
    const order = [];
    if (isHand(d)) order.push(0, 1);
    for (let i = 2; i < 2 + p.cap; i++) order.push(i);
    if (!isHand(d)) order.push(0, 1);
    for (const i of order) if (!p.inv[i]) { p.inv[i] = it; return 0; }
    return d.max ? it.n : 1;
  }
  function countAmmo(p, k) { let n = 0; for (const o of p.inv) if (o && o.k === k) n += o.n; return n; }
  function takeAmmo(p, k, want) {
    let got = 0;
    for (let i = p.inv.length - 1; i >= 0 && got < want; i--) {
      const o = p.inv[i];
      if (!o || o.k !== k) continue;
      const mv = Math.min(o.n, want - got);
      o.n -= mv; got += mv;
      if (o.n <= 0) p.inv[i] = null;
    }
    return got;
  }
  /** 바닥에 아이템 떨어뜨리기 */
  function dropItem(s, it, x, y, fl) {
    const a = rnd(s) * TAU, d = rnd(s) * 14;
    s.items.push({ id: s.nextId++, it, x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, fl: fl || 0 });
  }
  function rollLoot(s, table) {
    const k = pickWeighted(s, table), d = IT[k];
    const it = newItem(k, d.pack ? d.pack[0] + Math.floor(rnd(s) * (d.pack[1] - d.pack[0] + 1)) : 1);
    if (it.dur) it.dur = Math.max(1, Math.round(d.dur * (0.35 + rnd(s) * 0.65))); // 주운 무기는 조금 닳아 있음
    if (d.t === "gun") it.mag = Math.floor(rnd(s) * (d.mag + 1));
    return it;
  }
  /** 무기에 단 개조 부품 효과를 모음 */
  function modFx(it) {
    const f = { dmg: 1, rate: 1, mag: 1, spread: 1, range: 1, crit: 0, pierce: 0, exp: 0, kb: 1, wear: 1 };
    for (const k of it.mods || []) {
      const x = IT[k].fx;
      for (const n in x) { if (n === "crit" || n === "pierce" || n === "exp") f[n] += x[n]; else f[n] *= x[n]; }
    }
    return f;
  }
  /** 총의 실제 능력치 (개조 부품·장비·영구 강화 반영) */
  function gunStats(p, d, it) {
    const m = p.st, f = modFx(it || {});
    return {
      dmg: d.dmg * m.dmgMul * f.dmg, rate: d.rate * f.rate, mag: Math.max(1, Math.round(d.mag * f.mag)),
      reload: d.reload * m.reloadMul, speed: d.speed, range: d.range * f.range,
      spread: d.spread * f.spread, pellets: d.pellets, pierce: (d.pierce || 0) + f.pierce,
      crit: m.crit + f.crit, kb: d.kb * f.kb, exp: f.exp,
    };
  }
  const FIST = { k: "fist" };
  /** 손에 든 것. 빈 칸이면 맨주먹 (탄이 없어도 싸울 수 있게) */
  function held(p) { const it = p.inv[p.sel]; return it ? { it, d: IT[it.k] } : { it: FIST, d: IT.fist }; }
  /** 무기가 다 닳으면 부서짐 */
  function wear(s, p, slot) {
    const it = p.inv[slot];
    if (!it || it.dur === undefined) return;
    const w = modFx(it).wear;
    if (w < 1 && rnd(s) > w) return; // 강화 손잡이: 가끔 안 닳음
    it.dur--;
    if (it.dur <= 0) { p.inv[slot] = null; ev(s, { t: "wbreak", pid: p.id, k: it.k, x: p.x, y: p.y }); }
  }

  // ── 공간 분할 격자 (좀비가 많아도 충돌 계산이 빠르도록) ─────
  const CELL = 80;
  const GCOLS = Math.ceil(C.WORLD_W / CELL) + 1;
  const GROWS = Math.ceil(C.WORLD_H / CELL) + 1;
  const grid = Array.from({ length: GCOLS * GROWS }, () => []);
  const usedCells = [];
  function buildGrid(s) {
    for (const i of usedCells) grid[i].length = 0;
    usedCells.length = 0;
    for (const e of s.enemies) {
      if (e.dead) continue;
      const i = cellOf(e.x, e.y);
      if (grid[i].length === 0) usedCells.push(i);
      grid[i].push(e);
    }
  }
  function cellOf(x, y) {
    const cx = clamp(Math.floor(x / CELL), 0, GCOLS - 1);
    const cy = clamp(Math.floor(y / CELL), 0, GROWS - 1);
    return cx + cy * GCOLS;
  }
  function forNear(x, y, rad, fn) {
    const x0 = clamp(Math.floor((x - rad) / CELL), 0, GCOLS - 1), x1 = clamp(Math.floor((x + rad) / CELL), 0, GCOLS - 1);
    const y0 = clamp(Math.floor((y - rad) / CELL), 0, GROWS - 1), y1 = clamp(Math.floor((y + rad) / CELL), 0, GROWS - 1);
    for (let cy = y0; cy <= y1; cy++)
      for (let cx = x0; cx <= x1; cx++) {
        const cell = grid[cx + cy * GCOLS];
        for (let i = 0; i < cell.length; i++) if (fn(cell[i]) === false) return;
      }
  }

  // ── 충돌 보조 (실제 계산은 world.js) ─────────────────────
  const pushOutObstacles = (s, o) => EFD.World.pushOut(s, o);
  const hitsObstacle = (s, x, y, r, fl) => EFD.World.blocked(s, x, y, r, fl || 0);
  function livingPlayers(s) {
    const out = [];
    for (const id in s.players) if (s.players[id].alive) out.push(s.players[id]);
    return out;
  }
  // fl: 찾는 쪽의 층. strict면 같은 층만, 아니면 다른 층은 멀리 있는 것으로 침
  function nearestPlayer(s, x, y, fl, strict) {
    let best = null, bd = Infinity;
    for (const id in s.players) {
      const p = s.players[id];
      if (!p.alive) continue;
      const same = (p.fl || 0) === (fl || 0);
      if (strict && !same) continue;
      const d = (p.x - x) ** 2 + (p.y - y) ** 2 + (same ? 0 : 160000);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  // ── 메인: 한 틱 진행 ────────────────────────────────────
  function step(s, inputs) {
    if (s.phase === "won" || s.phase === "lost") return;
    s.tick++;
    s.time += DT;
    inputs = inputs || {};

    for (const id in s.players) {
      const p = s.players[id];
      if (inputs[id]) p.in = inputs[id];
      updatePlayer(s, p, p.in);
      // 대시·장전 같은 "한 번 누르기" 입력은 한 번만 쓰고 지움
      p.in = { mx: p.in.mx, my: p.in.my, a: p.in.a, fire: p.in.fire };
      p.prevFire = !!p.in.fire;
    }

    updateDirector(s);
    EFD.World.updateFlow(s);
    buildGrid(s);
    for (const e of s.enemies) if (!e.dead) updateEnemy(s, e);
    separateEnemies(s);
    buildGrid(s);
    updateBullets(s);
    updateEnemyBullets(s);
    updateNades(s);
    updateTraps(s);
    updateEscape(s);

    s.enemies = s.enemies.filter((e) => !e.dead);
    s.bullets = s.bullets.filter((b) => !b.dead);
    s.ebullets = s.ebullets.filter((b) => !b.dead);
    s.gems = s.gems.filter((g) => !g.dead);
    s.items = s.items.filter((g) => !g.dead);
    s.nades = s.nades.filter((g) => !g.dead);
    s.fires = s.fires.filter((g) => g.t > 0);
    if (s.traps.some((g) => g.dead)) s.traps = s.traps.filter((g) => !g.dead);

    if (s.phase !== "won" && livingPlayers(s).length === 0) {
      s.phase = "lost";
      ev(s, { t: "lost" });
    }
  }

  // ── 플레이어 ───────────────────────────────────────────
  function updatePlayer(s, p, inp) {
    if (!p.alive) return;
    p.iframe = Math.max(0, p.iframe - DT);
    p.hurt = Math.max(0, p.hurt - DT);
    p.fireCd = Math.max(0, p.fireCd - DT);
    movePlayer(s, p, inp, false);

    updateStatus(s, p);
    // 가방 조작 (하단 바 고르기 · 칸 바꾸기 · 쓰기 · 버리기)
    if (Array.isArray(inp.act)) for (const a of inp.act.slice(0, 8)) invAction(s, p, a);
    // E키: 가까운 아이템 줍기, 없으면 문 열기/닫기
    if (inp.use && !pickUp(s, p)) {
      const q = EFD.World.doorNear(s, p), r = q && EFD.World.useDoor(s, p);
      if (r) { const c = EFD.World.center(s, q); ev(s, { t: "door", pid: p.id, id: q.id, r, x: c.x, y: c.y, fl: 0 }); }
    }

    const h = held(p);
    p.swingT = Math.max(0, p.swingT - DT);
    p.useT = Math.max(0, p.useT - DT);
    p.dryT = Math.max(0, p.dryT - DT);
    // 재장전 (총을 바꾸면 취소)
    if (p.reloadT > 0) {
      if (!h || h.d.t !== "gun" || p.reloadSlot !== p.sel) p.reloadT = 0;
      else {
        p.reloadT -= DT;
        if (p.reloadT <= 0) {
          p.reloadT = 0;
          const g = gunStats(p, h.d, h.it);
          h.it.mag += takeAmmo(p, h.d.ammo, g.mag - h.it.mag);
          ev(s, { t: "reloaded", pid: p.id });
        }
      }
    } else if (inp.reload && h && h.d.t === "gun") startReload(s, p);

    // 사용 (사격·휘두르기·던지기·먹기)
    const press = inp.fire && !p.prevFire;
    if (inp.fire && h && p.reloadT <= 0 && p.dashT <= 0) {
      const d = h.d;
      if (d.t === "gun") {
        const g = gunStats(p, d);
        if (h.it.mag <= 0) {
          if (!startReload(s, p) && press && p.dryT <= 0) { p.dryT = 0.4; ev(s, { t: "dry", pid: p.id }); }
        } else if (p.fireCd <= 0) {
          fire(s, p, g, d);
          h.it.mag--;
          p.fireCd = 1 / g.rate;
          wear(s, p, p.sel);
          if (p.inv[p.sel] && h.it.mag <= 0) startReload(s, p);
        }
      } else if (d.t === "melee") {
        if (p.fireCd <= 0) { swing(s, p, d, h.it); p.fireCd = 1 / d.rate; }
      } else if (d.t === "throw") {
        if (press && p.fireCd <= 0) { throwNade(s, p, h.it.k, d); p.fireCd = 0.6; }
      } else if ((d.t === "food" || d.t === "med") && press && p.useT <= 0) consume(s, p, p.sel);
      else if (d.t === "build" && press && p.fireCd <= 0) { placeBuild(s, p, p.sel); p.fireCd = 0.3; }
    }
  }

  /** 이동·대시·계단 (멀티플레이 땐 내 화면에서도 이 함수로 미리 움직여 봄 = 예측) */
  function movePlayer(s, p, inp, predict) {
    const st = p.st, P = C.PLAYER;
    p.dashCd = Math.max(0, p.dashCd - DT);
    if (typeof inp.a === "number" && isFinite(inp.a)) p.a = inp.a;

    let mx = +inp.mx || 0, my = +inp.my || 0;
    const ml = Math.hypot(mx, my);
    if (ml > 1) { mx /= ml; my /= ml; }

    if (inp.dash && p.dashCd <= 0 && p.dashT <= 0) {
      let dx = mx, dy = my;
      if (Math.hypot(dx, dy) < 0.2) { dx = Math.cos(p.a); dy = Math.sin(p.a); }
      const dl = Math.hypot(dx, dy);
      p.ddx = dx / dl; p.ddy = dy / dl;
      p.dashT = P.dashTime;
      p.dashCd = st.dashCd;
      p.iframe = Math.max(p.iframe, P.dashTime + 0.08);
      if (!predict) ev(s, { t: "dash", pid: p.id, x: p.x, y: p.y });
    }

    let vx, vy;
    if (p.dashT > 0) {
      p.dashT -= DT;
      vx = p.ddx * P.dashSpeed; vy = p.ddy * P.dashSpeed;
    } else {
      const slow = inp.fire && p.reloadT <= 0 ? 0.88 : 1; // 쏘는 중엔 살짝 느려짐
      vx = mx * st.moveSpeed * slow; vy = my * st.moveSpeed * slow;
    }
    p.x += vx * DT; p.y += vy * DT;
    pushOutObstacles(s, p);
    if (EFD.World.stairs(s, p) && !predict) ev(s, { t: "floor", pid: p.id, fl: p.fl, x: p.x, y: p.y });
  }

  /** 배고픔·목마름: 시간이 지나면 줄고, 0이면 체력이 깎임 */
  function updateStatus(s, p) {
    const S = C.STATUS;
    p.hunger = Math.max(0, p.hunger - (100 / S.hungerTime) * DT);
    p.thirst = Math.max(0, p.thirst - (100 / S.thirstTime) * DT);
    if (p.hunger <= 0 || p.thirst <= 0) {
      p.starveT += DT;
      if (p.starveT >= S.starveHurt) {
        p.starveT = 0;
        p.hp -= 1;
        ev(s, { t: "phurt", pid: p.id, x: p.x, y: p.y, fl: p.fl || 0, dmg: 1, starve: true });
        if (p.hp <= 0) { p.hp = 0; p.alive = false; ev(s, { t: "pdie", pid: p.id, x: p.x, y: p.y }); }
      }
    } else p.starveT = 0;
  }

  function consume(s, p, slot) {
    const it = p.inv[slot];
    if (!it) return;
    const d = IT[it.k];
    if (d.t !== "food" && d.t !== "med") return;
    if (d.t === "med" && p.hp >= p.maxHp) { ev(s, { t: "full", pid: p.id }); return; }
    if (d.food) p.hunger = Math.min(100, Math.max(0, p.hunger + d.food));
    if (d.water) p.thirst = Math.min(100, Math.max(0, p.thirst + d.water));
    if (d.hp) p.hp = Math.min(p.maxHp, p.hp + d.hp);
    it.n--;
    if (it.n <= 0) p.inv[slot] = null;
    p.useT = 0.5;
    ev(s, { t: "consume", pid: p.id, k: it.k, x: p.x, y: p.y });
  }

  function invAction(s, p, a) {
    if (!a || typeof a !== "object") return;
    const N = 2 + p.cap, ok = (i) => Number.isInteger(i) && i >= 0 && i < N;
    if (a.op === "cycle") a = { op: "sel", i: 1 - p.sel };
    if (a.op === "sel" && (a.i === 0 || a.i === 1)) { if (p.sel !== a.i) { p.sel = a.i; p.reloadT = 0; ev(s, { t: "equip", pid: p.id }); } }
    else if (a.op === "swap" && ok(a.a) && ok(a.b) && a.a !== a.b) {
      const A = p.inv[a.a], B = p.inv[a.b];
      // 같은 종류면 겹치기
      if (A && B && A.k === B.k && IT[A.k].max) {
        const mv = Math.min(IT[A.k].max - B.n, A.n);
        B.n += mv; A.n -= mv;
        if (A.n <= 0) p.inv[a.a] = null;
      } else { p.inv[a.a] = B; p.inv[a.b] = A; }
      if (a.a === p.sel || a.b === p.sel) p.reloadT = 0;
      ev(s, { t: "invmove", pid: p.id });
    } else if (a.op === "use" && ok(a.i)) consume(s, p, a.i);
    else if (a.op === "quick") quickEat(s, p);
    else if (a.op === "equip" && ok(a.i)) equip(s, p, a.i);
    else if (a.op === "unequip" && SLOTS.includes(a.slot)) unequip(s, p, a.slot);
    else if (a.op === "mod" && ok(a.w) && ok(a.m)) attachMod(s, p, a.w, a.m);
    else if (a.op === "unmod" && ok(a.w) && Number.isInteger(a.j)) detachMod(s, p, a.w, a.j);
    else if (a.op === "craft" && Number.isInteger(a.r)) craft(s, p, a.r);
    else if (a.op === "take" || a.op === "takeall" || a.op === "put") boxAction(s, p, a);
    else if (a.op === "drop" && ok(a.i) && p.inv[a.i]) {
      dropItem(s, p.inv[a.i], p.x, p.y, p.fl);
      p.inv[a.i] = null;
      if (a.i === p.sel) p.reloadT = 0;
      ev(s, { t: "drop", pid: p.id });
    }
  }

  /** 손 닿는 곳의 아이템 하나 줍기 (가장 가까운 것) */
  function pickUp(s, p) {
    let best = null, bd = (p.r + 38) ** 2;
    for (const g of s.items) {
      if (g.dead || (g.fl || 0) !== (p.fl || 0)) continue;
      const d = (g.x - p.x) ** 2 + (g.y - p.y) ** 2;
      if (d < bd) { bd = d; best = g; }
    }
    if (!best) return false;
    if (IT[best.it.k].t === "bp") { learn(s, p, best.it.k); best.dead = true; return true; }
    const left = addItem(p, best.it);
    if (left > 0 && (!IT[best.it.k].max || left === best.it.n)) { ev(s, { t: "invfull", pid: p.id, x: p.x, y: p.y }); return true; }
    if (left > 0) best.it.n = left; else best.dead = true;
    ev(s, { t: "loot", pid: p.id, k: best.it.k, x: best.x, y: best.y, fl: best.fl });
    return true;
  }

  function learn(s, p, k) {
    const m = IT[k].mod, had = p.known[m];
    p.known[m] = true;
    ev(s, { t: "learn", pid: p.id, k: m, again: !!had });
  }
  /** Q: 가장 필요한 것부터 빠르게 먹기 (체력 → 목마름·배고픔 중 낮은 쪽) */
  function quickEat(s, p) {
    if (p.useT > 0) return;
    let best = -1, bs = 0;
    for (let i = 0; i < 2 + p.cap; i++) {
      const it = p.inv[i];
      if (!it) continue;
      const d = IT[it.k];
      let sc = 0;
      if (d.t === "med" && p.hp < p.maxHp) sc = 300 + d.hp;
      if (d.t === "food") sc = Math.min(Math.max(0, d.water || 0), 100 - p.thirst) * (p.thirst < p.hunger ? 1.5 : 1)
        + Math.min(d.food || 0, 100 - p.hunger) * (p.hunger <= p.thirst ? 1.5 : 1) + Math.min(0, d.water || 0);
      if (sc > bs) { bs = sc; best = i; }
    }
    if (best >= 0 && bs > 4) consume(s, p, best);
    else ev(s, { t: "full", pid: p.id });
  }
  /** 장비 입기 (가방 칸 i의 아이템을 맞는 부위에) */
  function equip(s, p, i) {
    const it = p.inv[i];
    if (!it || IT[it.k].t !== "wear") return;
    let sl = IT[it.k].slot;
    if (sl === "acc") sl = !p.eq.acc1 ? "acc1" : !p.eq.acc2 ? "acc2" : "acc1";
    const old = p.eq[sl], before = p.cap;
    p.eq[sl] = it; p.inv[i] = old;
    recalc(p);
    // 가방을 바꿔서 칸이 줄면, 없어지는 칸이 비어 있어야 함
    for (let k = 2 + p.cap; k < 2 + before; k++) if (p.inv[k]) {
      p.eq[sl] = old; p.inv[i] = it; recalc(p);
      ev(s, { t: "invfull", pid: p.id, x: p.x, y: p.y });
      return;
    }
    ev(s, { t: "wear", pid: p.id, k: it.k });
  }
  function unequip(s, p, sl) {
    const it = p.eq[sl];
    if (!it) return;
    p.eq[sl] = null;
    const before = p.cap;
    recalc(p);
    let bad = false, slot = -1;
    for (let k = 2 + p.cap; k < 2 + before; k++) if (p.inv[k]) bad = true;
    if (!bad) for (let k = 2; k < 2 + p.cap && slot < 0; k++) if (!p.inv[k]) slot = k;
    if (!bad && slot < 0) for (let k = 0; k < 2 && slot < 0; k++) if (!p.inv[k]) slot = k;
    if (bad || slot < 0) { p.eq[sl] = it; recalc(p); ev(s, { t: "invfull", pid: p.id, x: p.x, y: p.y }); return; }
    p.inv[slot] = it;
    ev(s, { t: "wear", pid: p.id, k: it.k });
  }
  /** 무기 개조: 가방 칸 m의 개조 부품을 칸 w의 무기에 닮 */
  function attachMod(s, p, w, m) {
    const W = p.inv[w], M = p.inv[m];
    if (!W || !M) return;
    const dw = IT[W.k], dm = IT[M.k];
    if (dm.t !== "mod" || (dw.t !== "gun" && dw.t !== "melee")) return;
    if (dm.for !== "any" && dm.for !== dw.t) return;
    W.mods = W.mods || [];
    if (W.mods.length >= C.MOD_SLOTS || W.mods.includes(M.k)) return;
    W.mods.push(M.k);
    if (M.n > 1) M.n--; else p.inv[m] = null;
    ev(s, { t: "mod", pid: p.id, k: M.k });
  }
  function detachMod(s, p, w, j) {
    const W = p.inv[w];
    if (!W || !W.mods || !W.mods[j]) return;
    if (addItem(p, newItem(W.mods[j])) > 0) { ev(s, { t: "invfull", pid: p.id, x: p.x, y: p.y }); return; }
    W.mods.splice(j, 1);
    const dw = IT[W.k];
    if (dw.t === "gun") W.mag = Math.min(W.mag, gunStats(p, dw, W).mag);
    if (w === p.sel) p.reloadT = 0;
    ev(s, { t: "mod", pid: p.id });
  }
  /** 작업대(원래 있던 것 또는 직접 설치한 것) 근처인지 */
  function nearBench(s, p) {
    let ok = false;
    EFD.World.rectsNear(s, p.x, p.y, C.BENCH_DIST, p.fl || 0, (q) => { if (q.k === "workbench" || q.k === "pbench") ok = true; });
    return ok;
  }
  function countItem(p, k) { let n = 0; for (let i = 0; i < 2 + p.cap; i++) { const o = p.inv[i]; if (o && o.k === k) n += o.n || 1; } return n; }
  function canCraft(s, p, r) {
    if (r.bp && !p.known[r.out]) return false;
    if (r.bench && !nearBench(s, p)) return false;
    for (const k in r.need) if (countItem(p, k) < r.need[k]) return false;
    return true;
  }
  function craft(s, p, ri) {
    const r = C.RECIPES[ri];
    if (!r || !canCraft(s, p, r)) { ev(s, { t: "nocraft", pid: p.id }); return; }
    for (const k in r.need) {
      let want = r.need[k];
      for (let i = 2 + p.cap - 1; i >= 0 && want > 0; i--) {
        const o = p.inv[i];
        if (!o || o.k !== k) continue;
        const mv = Math.min(o.n || 1, want);
        want -= mv;
        if (o.n && o.n > mv) o.n -= mv; else p.inv[i] = null;
      }
    }
    const it = newItem(r.out, r.n);
    if (addItem(p, it) > 0) { dropItem(s, it, p.x, p.y, p.fl); ev(s, { t: "invfull", pid: p.id, x: p.x, y: p.y }); }
    ev(s, { t: "craft", pid: p.id, k: r.out, n: r.n });
  }
  /** 보관함에서 꺼내기 / 모두 꺼내기 / 넣기 (손 닿는 곳의 보관함만) */
  function boxAction(s, p, a) {
    const q = EFD.World.boxNear(s, p, 30);
    if (!q || q.id !== a.id) return;
    if (a.op === "put") {
      if (!Number.isInteger(a.i) || a.i < 0 || a.i >= 2 + p.cap || !p.inv[a.i] || q.inv.length >= 12) return;
      q.inv.push(p.inv[a.i]);
      p.inv[a.i] = null;
      if (a.i === p.sel) p.reloadT = 0;
      ev(s, { t: "invmove", pid: p.id });
      return;
    }
    const list = a.op === "take" ? [a.i] : q.inv.map((_, i) => i).reverse();
    let got = null, full = false;
    for (const i of list) {
      const it = q.inv[i];
      if (!it) continue;
      if (IT[it.k].t === "bp") { learn(s, p, it.k); q.inv.splice(i, 1); continue; }
      const n0 = it.n, left = addItem(p, it);
      if (left === 0) { q.inv.splice(i, 1); got = it.k; }
      else { if (IT[it.k].max && left < n0) { it.n = left; got = it.k; } full = true; }
    }
    if (got) ev(s, { t: "loot", pid: p.id, k: a.op === "take" ? got : null, x: p.x, y: p.y });
    if (full) ev(s, { t: "invfull", pid: p.id, x: p.x, y: p.y });
  }
  /** 설치물 놓기: 바리케이드·작업대는 바라보는 앞에 가로로, 가시 덫은 바닥에 */
  function placeBuild(s, p, slot) {
    const it = p.inv[slot], k = it.k, fl = p.fl || 0;
    const dist = k === "spikes" ? 40 : 48;
    const x = p.x + Math.cos(p.a) * (p.r + dist), y = p.y + Math.sin(p.a) * (p.r + dist);
    let ok = false;
    if (k === "spikes") {
      ok = !EFD.World.blocked(s, x, y, 10, fl) && !s.traps.some((g) => !g.dead && g.fl === fl && Math.hypot(g.x - x, g.y - y) < 30);
      if (ok) s.traps.push({ id: s.nextId++, x, y, fl, r: C.TRAP.r, uses: C.TRAP.uses, dead: false });
    } else {
      // 설치물마다 작은 좌표계(돌아간 frame)를 만들어 바라보는 방향에 맞춤
      const a = p.a + Math.PI / 2, w = k === "barricade" ? 72 : 60, h = k === "barricade" ? 14 : 30;
      const F = { wx: x, wy: y, lx: 0, ly: 0, a, c: Math.cos(a), s: Math.sin(a), id: s.frames.length };
      s.frames.push(F);
      const q = { x: -w / 2, y: -h / 2, w, h, k, b: 0, fl, fr: F.id };
      const o = C.OBJECTS[k];
      if (o && o.hp) { q.hp = o.hp; q.mhp = o.hp; }
      const inWay = (o2) => !o2.dead && (o2.fl || 0) === fl && Math.hypot(o2.x - x, o2.y - y) < Math.hypot(w, h) / 2 + o2.r;
      ok = EFD.World.rectFree(s, q) && !s.enemies.some(inWay) && !Object.values(s.players).some((pl) => pl.alive && inWay(pl));
      if (ok) EFD.World.addRect(s, q);
      else s.frames.pop();
    }
    if (!ok) { ev(s, { t: "noplace", pid: p.id }); return; }
    it.n--;
    if (it.n <= 0) p.inv[slot] = null;
    ev(s, { t: "build", pid: p.id, k, x, y, fl });
  }
  /** 가시 덫: 밟은 좀비는 피해를 받고 잠깐 느려짐 */
  function updateTraps(s) {
    for (const g of s.traps) {
      if (g.dead) continue;
      forNear(g.x, g.y, g.r + 30, (e) => {
        if (g.dead || e.dead || (e.fl || 0) !== g.fl || (e.trapCd || 0) > s.time) return;
        if (Math.hypot(e.x - g.x, e.y - g.y) > g.r + e.r * 0.6) return;
        e.trapCd = s.time + 0.6;
        e.slowT = s.time + 1.2;
        damageEnemy(s, e, C.TRAP.dmg, 0, 0, 0, null, false);
        if (--g.uses <= 0) { g.dead = true; ev(s, { t: "trapbreak", x: g.x, y: g.y, fl: g.fl }); }
      });
    }
  }

  function startReload(s, p) {
    const h = held(p);
    if (p.reloadT > 0 || !h || h.d.t !== "gun") return false;
    const g = gunStats(p, h.d, h.it);
    if (h.it.mag >= g.mag) return false;
    if (countAmmo(p, h.d.ammo) <= 0) return false;
    p.reloadT = p.reloadMax = g.reload;
    p.reloadSlot = p.sel;
    ev(s, { t: "reload", pid: p.id });
    return true;
  }

  function fire(s, p, g, d) {
    const n = g.pellets;
    const arc = d.pellets > 1 ? 0.32 + 0.05 * (n - d.pellets) : 0.13 * (n - 1);
    const mx = p.x + Math.cos(p.a) * (p.r + 6), my = p.y + Math.sin(p.a) * (p.r + 6);
    for (let i = 0; i < n; i++) {
      const a = p.a + (n > 1 ? -arc / 2 + (arc * i) / (n - 1) : 0) + (rnd(s) - 0.5) * 2 * g.spread;
      const sp = g.speed * (d.pellets > 1 ? 0.85 + rnd(s) * 0.3 : 1);
      s.bullets.push({
        id: s.nextId++, owner: p.id, fl: p.fl || 0, k: d === IT.bow ? "arrow" : "bullet",
        x: mx, y: my, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        dmg: g.dmg, crit: rnd(s) < g.crit, pierce: g.pierce,
        life: g.range / g.speed, exp: g.exp, kb: g.kb, hit: [],
      });
    }
    p.shots++;
    makeNoise(s, p.x, p.y, p.fl || 0, d.noise || 0.5);
    ev(s, { t: "shot", pid: p.id, x: mx, y: my, a: p.a, k: p.inv[p.sel].k });
  }

  /** 근접 무기 휘두르기: 앞쪽 부채꼴 안의 좀비·가구를 침 */
  function swing(s, p, d, it) {
    const f = modFx(it || {});
    const reach = d.reach, half = d.arc / 2, dmg = d.dmg * p.st.dmgMul * p.st.meleeMul * f.dmg;
    let hitAny = false;
    const fl = p.fl || 0, hits = [];
    forNear(p.x, p.y, reach + 50, (e) => {
      if (e.dead || (e.fl || 0) !== fl) return;
      const dx = e.x - p.x, dy = e.y - p.y, dist = Math.hypot(dx, dy);
      if (dist > reach + e.r) return;
      let da = Math.atan2(dy, dx) - p.a;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      if (Math.abs(da) > half + Math.atan2(e.r, Math.max(dist, 1))) return;
      hits.push(e);
    });
    for (const e of hits) {
      const dx = e.x - p.x, dy = e.y - p.y, dl = Math.hypot(dx, dy) || 1;
      damageEnemy(s, e, dmg, dx / dl, dy / dl, d.kb * f.kb, p.id, rnd(s) < p.st.crit);
      hitAny = true;
    }
    // 앞의 가구·문도 부숨 (파밍용)
    const fx = p.x + Math.cos(p.a) * (reach * 0.7), fy = p.y + Math.sin(p.a) * (reach * 0.7);
    let obj = null;
    EFD.World.rectsNear(s, fx, fy, reach * 0.4, fl, (q) => { if (!obj && q.hp && !q.dead) obj = q; });
    if (obj) { damageObject(s, obj, dmg, p.id); hitAny = true; }
    p.swingT = 0.22;
    if (hitAny) makeNoise(s, p.x, p.y, fl, d.noise || 0.12);
    p.shots++;
    if (hits.length) p.hits++;
    ev(s, { t: "swing", pid: p.id, x: p.x, y: p.y, a: p.a, reach, arc: d.arc, hit: hitAny, k: p.inv[p.sel] ? p.inv[p.sel].k : "fist", fl });
    if (hitAny) wear(s, p, p.sel);
  }

  /** 수류탄·화염병 던지기 (하나씩 소모) */
  function throwNade(s, p, k, d) {
    const it = p.inv[p.sel];
    const dist = d.throwDist, T = 0.55;
    s.nades.push({ id: s.nextId++, k, owner: p.id, fl: p.fl || 0, x: p.x + Math.cos(p.a) * (p.r + 4), y: p.y + Math.sin(p.a) * (p.r + 4),
      vx: Math.cos(p.a) * dist / T, vy: Math.sin(p.a) * dist / T, fly: T, fuse: d.fuse, dead: false });
    it.n--;
    if (it.n <= 0) p.inv[p.sel] = null;
    ev(s, { t: "throw", pid: p.id, x: p.x, y: p.y, k });
  }
  function updateNades(s) {
    for (const n of s.nades) {
      if (n.dead) continue;
      const d = IT[n.k];
      if (n.fly > 0) {
        n.fly -= DT;
        const nx = n.x + n.vx * DT, ny = n.y + n.vy * DT;
        if (hitsObstacle(s, nx, ny, 5, n.fl)) { n.vx *= -0.3; n.vy *= -0.3; n.fly = Math.min(n.fly, 0.1); }
        else { n.x = nx; n.y = ny; }
        n.vx *= 0.985; n.vy *= 0.985;
        if (n.fly > 0) continue;
      }
      n.fuse -= DT;
      if (n.fuse > 0) continue;
      n.dead = true;
      if (n.k === "molotov") {
        explode(s, n.x, n.y, d.blast * 0.6, 0, d.dmg * 0.5, n.owner, n.fl);
        s.fires.push({ id: s.nextId++, x: n.x, y: n.y, r: d.blast, t: 5, tick: 0, fl: n.fl, owner: n.owner });
        ev(s, { t: "fire", x: n.x, y: n.y, r: d.blast, fl: n.fl });
      } else explode(s, n.x, n.y, d.blast, 1, d.dmg, n.owner, n.fl);
    }
    // 불길: 0.4초마다 안에 있는 좀비(와 나)에게 피해
    for (const f of s.fires) {
      f.t -= DT; f.tick -= DT;
      if (f.tick > 0) continue;
      f.tick = 0.4;
      forNear(f.x, f.y, f.r + 40, (e) => {
        if (!e.dead && (e.fl || 0) === f.fl && Math.hypot(e.x - f.x, e.y - f.y) < f.r + e.r * 0.5) damageEnemy(s, e, IT.molotov.dmg * 0.25, 0, 0, 0, f.owner, false);
      });
      for (const id in s.players) {
        const p = s.players[id];
        if (p.alive && (p.fl || 0) === f.fl && Math.hypot(p.x - f.x, p.y - f.y) < f.r * 0.8) hurtPlayer(s, p, 1, f.x, f.y);
      }
    }
  }

  function hurtPlayer(s, p, dmg, sx, sy) {
    if (!p.alive || p.iframe > 0) return;
    // 방어구: 확률로 공격을 막고, 막은 장비는 조금 닳음
    if (p.st.def > 0 && rnd(s) < p.st.def) {
      const worn = SLOTS.filter((sl) => p.eq[sl] && IT[p.eq[sl].k].def);
      const sl = worn[Math.floor(rnd(s) * worn.length)], it = p.eq[sl];
      p.iframe = C.PLAYER.iframe * 0.6;
      ev(s, { t: "block", pid: p.id, x: p.x, y: p.y, fl: p.fl || 0, k: it.k });
      if (--it.dur <= 0) { p.eq[sl] = null; recalc(p); ev(s, { t: "wbreak", pid: p.id, k: it.k, x: p.x, y: p.y }); }
      return;
    }
    p.hp -= dmg;
    p.iframe = C.PLAYER.iframe;
    p.hurt = 0.35;
    const dx = p.x - sx, dy = p.y - sy, d = Math.hypot(dx, dy) || 1;
    p.x += (dx / d) * 18; p.y += (dy / d) * 18;
    pushOutObstacles(s, p);
    ev(s, { t: "phurt", pid: p.id, x: p.x, y: p.y, fl: p.fl || 0, dmg });
    if (p.hp <= 0) {
      p.hp = 0; p.alive = false;
      ev(s, { t: "pdie", pid: p.id, x: p.x, y: p.y });
    }
  }

  // ── 웨이브 감독 ─────────────────────────────────────────
  function updateDirector(s) {
    const nP = Math.max(1, livingPlayers(s).length);
    const crowd = 1 + 0.6 * (nP - 1);
    const K = C.CALM;
    if (s.phase === "calm" || s.phase === "wave") updateRoamers(s, crowd);
    if (s.phase === "calm") {
      // 고요한 시간: 웨이브까지 기다림 (필드엔 방황하는 좀비만)
      s.phaseT -= DT;
      if (!s.warned && s.phaseT <= K.warn) { s.warned = true; ev(s, { t: "incoming", n: s.wave + 1, sec: K.warn }); }
      if (s.phaseT <= 0) {
        s.phase = "wave";
        s.phaseT = C.WAVES[s.wave].duration;
        s.spawnAcc = 0;
        ev(s, { t: "wave", n: s.wave + 1 });
      }
    } else if (s.phase === "wave") {
      const w = C.WAVES[s.wave];
      s.phaseT -= DT;
      s.spawnAcc += w.rate * crowd * DT;
      while (s.spawnAcc >= 1) { s.spawnAcc -= 1; const e = spawnEnemy(s, pickWeighted(s, w.mix)); if (e) aggro(s, e, true); }
      if (s.phaseT <= 0) {
        if (s.wave >= C.WAVES.length - 1) startEscape(s);
        else {
          ev(s, { t: "break", n: s.wave + 1 });
          s.wave++;
          s.phase = "calm"; s.phaseT = K.between; s.warned = false;
          ev(s, { t: "calm", n: s.wave + 1 });
        }
      }
    } else if (s.phase === "escape") {
      s.spawnAcc += C.ESCAPE.rate * crowd * DT;
      while (s.spawnAcc >= 1) { s.spawnAcc -= 1; const e = spawnEnemy(s, pickWeighted(s, C.ESCAPE.mix)); if (e) aggro(s, e, true); }
    }
  }

  /** 플레이어 주변 필드에 방황하는 좀비 수를 일정하게 유지 (너무 멀어진 방황 좀비는 조용히 사라지고 다시 채워짐) */
  function updateRoamers(s, crowd) {
    const K = C.CALM, ps = livingPlayers(s);
    if (!ps.length) return;
    const want = Math.round((K.roam + K.roamPerWave * s.wave) * crowd);
    let n = 0;
    for (const e of s.enemies) {
      if (e.hunt || e.dead) continue;
      if (s.tick % 30 === 0 && ps.every((p) => Math.hypot(p.x - e.x, p.y - e.y) > K.roamFar)) { e.dead = true; continue; }
      n++;
    }
    if (n >= want) { s.roamAcc = 0; return; }
    s.roamAcc += K.roamRate * DT;
    if (s.roamAcc < 1) return;
    s.roamAcc -= 1;
    const p = ps[Math.floor(rnd(s) * ps.length)];
    for (let i = 0; i < 12; i++) {
      const a = rnd(s) * TAU, d = rrange(s, K.roamMinDist, K.roamMaxDist);
      const x = p.x + Math.cos(a) * d, y = p.y + Math.sin(a) * d;
      const type = pickWeighted(s, K.roamMix), r = C.ENEMIES[type].r;
      if (x < r || y < r || x > C.WORLD_W - r || y > C.WORLD_H - r) continue;
      if (hitsObstacle(s, x, y, r + 4) || EFD.World.buildingAt(s, x, y, r)) continue;
      if (ps.some((q) => Math.hypot(q.x - x, q.y - y) < K.roamMinDist)) continue;
      spawnEnemy(s, type, x, y, 0);
      return;
    }
  }

  /** 좀비가 나를 알아챔 (wave = 웨이브 좀비는 끝까지 쫓아옴) */
  function aggro(s, e, wave) {
    if (!e.hunt) e.alertT = s.time;
    e.hunt = true;
    e.huntT = C.AGGRO.forget;
    if (wave) e.wave = true;
  }

  /** 소리: 소음 지수 lvl만큼 퍼져서, 방황하던 좀비가 확률로 알아채고 몰려옴 */
  function makeNoise(s, x, y, fl, lvl) {
    if (lvl <= 0) return;
    const A = C.AGGRO, R = A.radius * lvl;
    forNear(x, y, R, (e) => {
      if (e.dead || e.hunt) return;
      const d = Math.hypot(e.x - x, e.y - y);
      if (d > R) return;
      let ch = lvl * (1 - d / R) * A.chance;
      if ((e.fl || 0) !== (fl || 0)) ch *= 0.4; // 다른 층은 소리가 잘 안 들림
      if (rnd(s) < ch) aggro(s, e, false);
    });
  }

  function startEscape(s) {
    s.phase = "escape";
    s.phaseT = 0;
    const ps = livingPlayers(s);
    let cx = 0, cy = 0;
    ps.forEach((p) => { cx += p.x; cy += p.y; });
    cx /= ps.length || 1; cy /= ps.length || 1;
    const E = C.ESCAPE;
    let x = -1, y = -1;
    for (let i = 0; i < 400; i++) {
      const a = rnd(s) * TAU, d = E.zoneDist * rrange(s, 0.8, 1.3);
      const tx = clamp(cx + Math.cos(a) * d, 300, C.WORLD_W - 300);
      const ty = clamp(cy + Math.sin(a) * d, 300, C.WORLD_H - 300);
      if (hitsObstacle(s, tx, ty, E.zoneR) || EFD.World.buildingAt(s, tx, ty, E.zoneR)) continue;
      x = tx; y = ty;
      break;
    }
    if (x < 0) {
      // 빈 땅이 없으면 그 자리 건물을 치움 (안전장치)
      // (맵 가운데 쪽으로: 경계 절벽 밖에 생기지 않게)
      const a = Math.atan2(C.WORLD_H / 2 - cy, C.WORLD_W / 2 - cx), d = Math.min(E.zoneDist, Math.hypot(C.WORLD_W / 2 - cx, C.WORLD_H / 2 - cy) + E.zoneDist * 0.5);
      x = clamp(cx + Math.cos(a) * d, 300, C.WORLD_W - 300); y = clamp(cy + Math.sin(a) * d, 300, C.WORLD_H - 300);
      EFD.World.clearArea(s, x, y, E.zoneR);
    }
    s.escape = { x, y, r: E.zoneR, hold: 0, need: E.holdTime };
    ev(s, { t: "escape", x, y });
    const boss = spawnEnemy(s, "alpha");
    if (boss) { s.boss = boss.id; ev(s, { t: "boss", x: boss.x, y: boss.y }); }
  }

  function spawnEnemy(s, type, atX, atY, atFl) {
    if (s.enemies.length >= C.MAX_ENEMIES && type !== "alpha") return null;
    const cfg = C.ENEMIES[type];
    let x = atX, y = atY;
    if (x === undefined) {
      const ps = livingPlayers(s);
      if (!ps.length) return null;
      const p = ps[Math.floor(rnd(s) * ps.length)];
      let ok = false;
      for (let i = 0; i < 16 && !ok; i++) {
        const a = rnd(s) * TAU, d = rrange(s, C.SPAWN_DIST_MIN, C.SPAWN_DIST_MAX);
        x = clamp(p.x + Math.cos(a) * d, cfg.r + 5, C.WORLD_W - cfg.r - 5);
        y = clamp(p.y + Math.sin(a) * d, cfg.r + 5, C.WORLD_H - cfg.r - 5);
        ok = !hitsObstacle(s, x, y, cfg.r) && ps.every((q) => Math.hypot(q.x - x, q.y - y) > 520);
      }
      if (!ok) return null;
    }
    const nP = Object.keys(s.players).length;
    const hpMul = (1 + C.HP_SCALE_PER_WAVE * s.wave) * (1 + 0.5 * (nP - 1));
    const hp = Math.round(cfg.hp * (cfg.boss ? 1 + 0.5 * (nP - 1) : hpMul));
    const e = {
      id: s.nextId++, type, x, y, r: cfg.r, fl: atFl || 0,
      hp, maxHp: hp, kx: 0, ky: 0, flash: 0, dead: false,
      st: "walk", t: 0, cd: cfg.shootCd ? rrange(s, 0.5, cfg.shootCd) : cfg.chargeCd || 0,
      dx: 0, dy: 0, fuse: 0, sumT: 8,
      spd: cfg.speed * rrange(s, 0.9, 1.1),
    };
    if (s.phase === "escape" || cfg.boss) { e.hunt = true; e.wave = true; e.huntT = 1e9; } // 탈출 단계·보스는 처음부터 쫓아옴
    s.enemies.push(e);
    return e;
  }

  // ── 좀비 행동 ─────────────────────────────────────────
  function updateEnemy(s, e) {
    const cfg = C.ENEMIES[e.type];
    e.flash = Math.max(0, e.flash - DT);
    const p = nearestPlayer(s, e.x, e.y, e.fl, false);
    const same = p && (p.fl || 0) === (e.fl || 0);
    let mvx = 0, mvy = 0, wx = 0, wy = 0, near = false;
    // 눈으로 보기: 가까이 있으면 알아챔 (건물 안팎이 다르면 덜 보임)
    if (p && same) {
      const d = Math.hypot(p.x - e.x, p.y - e.y);
      let sight = C.AGGRO.sight;
      if (d < sight) {
        const W = EFD.World;
        if (W.buildingAt(s, p.x, p.y) !== W.buildingAt(s, e.x, e.y)) sight *= 0.5;
        if (d < sight) aggro(s, e, false);
      }
    }
    if (e.hunt && !e.wave) {
      e.huntT -= DT;
      if (e.huntT <= 0) { e.hunt = false; e.wt = 0; }
    }
    if (!e.hunt) {
      // 방황: 가끔 방향을 바꾸며 천천히 걷거나 멈춰 섬
      e.wt = (e.wt || 0) - DT;
      if (e.wt <= 0) {
        e.wt = rrange(s, 2, 6);
        e.wa = rnd(s) < 0.3 ? null : rnd(s) * TAU;
      }
      if (e.wa !== null && e.wa !== undefined) {
        const sp = e.spd * C.AGGRO.wander;
        mvx = Math.cos(e.wa) * sp; mvy = Math.sin(e.wa) * sp;
        // 막히면 다른 방향으로
        if (hitsObstacle(s, e.x + Math.cos(e.wa) * (e.r + 8), e.y + Math.sin(e.wa) * (e.r + 8), 4, e.fl)) e.wa += Math.PI * rrange(s, 0.5, 1.5);
        // 맵 가운데 쪽으로 (가장자리 절벽에 몰리지 않게)
        if (s.bound && Math.hypot(e.x - s.bound.cx, e.y - s.bound.cy) > s.bound.rin * 0.9) e.wa = Math.atan2(s.bound.cy - e.y, s.bound.cx - e.x);
      }
    } else if (p) {
      const dx = p.x - e.x, dy = p.y - e.y, d = Math.hypot(dx, dy) || 1;
      const ux = dx / d, uy = dy / d;
      near = same && d < e.r + p.r + 40;
      // 길찾기: 벽에 막혀 있으면 문 쪽으로 돌아가는 방향(wx, wy)
      const path = EFD.World.steer(s, e, p);
      wx = ux; wy = uy;
      if (!path.direct) { const tx = path.x - e.x, ty = path.y - e.y, tl = Math.hypot(tx, ty) || 1; wx = tx / tl; wy = ty / tl; }
      switch (e.type) {
        case "bomber":
          if (e.fuse > 0) {
            e.fuse -= DT;
            if (e.fuse <= 0) { killEnemy(s, e, null); return; }
          } else {
            mvx = wx * e.spd; mvy = wy * e.spd;
            if (same && d < cfg.triggerDist + p.r) { e.fuse = cfg.fuse; ev(s, { t: "fuse", x: e.x, y: e.y }); }
          }
          break;
        case "spitter": {
          if (!path.direct) { mvx = wx * e.spd; mvy = wy * e.spd; e.cd = Math.max(e.cd, 0.6); break; } // 안 보이면 다가가기만
          if (d > cfg.keepDist + 40) { mvx = ux * e.spd; mvy = uy * e.spd; }
          else if (d < cfg.keepDist - 60) { mvx = -ux * e.spd; mvy = -uy * e.spd; }
          else { mvx = -uy * e.spd * 0.5; mvy = ux * e.spd * 0.5; }
          e.cd -= DT;
          if (e.cd <= 0 && d < cfg.keepDist + 260) {
            e.cd = cfg.shootCd * rrange(s, 0.8, 1.2);
            s.ebullets.push({ id: s.nextId++, fl: e.fl || 0, x: e.x + ux * e.r, y: e.y + uy * e.r, vx: ux * cfg.projSpeed, vy: uy * cfg.projSpeed, r: cfg.projR, life: 3, dmg: 1 });
            ev(s, { t: "spit", x: e.x, y: e.y });
          }
          break;
        }
        case "alpha":
          if (e.st === "walk") {
            mvx = wx * e.spd; mvy = wy * e.spd;
            e.cd -= DT;
            if (e.cd <= 0 && d < 650 && path.direct) { e.st = "windup"; e.t = 0.65; ev(s, { t: "roar", x: e.x, y: e.y }); }
            e.sumT -= DT;
            if (e.sumT <= 0) {
              e.sumT = 9;
              for (let i = 0; i < 5; i++) {
                const a = (i / 5) * TAU;
                const sx = clamp(e.x + Math.cos(a) * 70, 20, C.WORLD_W - 20), sy = clamp(e.y + Math.sin(a) * 70, 20, C.WORLD_H - 20);
                if (!hitsObstacle(s, sx, sy, 12, e.fl)) spawnEnemy(s, "runner", sx, sy, e.fl);
              }
              ev(s, { t: "summon", x: e.x, y: e.y });
            }
          } else if (e.st === "windup") {
            e.t -= DT;
            e.dx = ux; e.dy = uy;
            if (e.t <= 0) { e.st = "charge"; e.t = cfg.chargeTime; }
          } else if (e.st === "charge") {
            e.t -= DT;
            mvx = e.dx * cfg.chargeSpeed; mvy = e.dy * cfg.chargeSpeed;
            // 돌진하면서 가구를 박살냄
            EFD.World.rectsNear(s, e.x + e.dx * 20, e.y + e.dy * 20, e.r + 6, e.fl, (q) => { if (q.hp) damageObject(s, q, 999, null); });
            if (e.t <= 0) { e.st = "walk"; e.cd = cfg.chargeCd; }
          }
          break;
        default:
          mvx = wx * e.spd; mvy = wy * e.spd;
      }
    }
    // 넉백 감쇠
    const decay = Math.exp(-9 * DT);
    e.kx *= decay; e.ky *= decay;
    if (e.slowT && e.slowT > s.time) { mvx *= C.TRAP.slow; mvy *= C.TRAP.slow; }
    e.x += (mvx + e.kx) * DT;
    e.y += (mvy + e.ky) * DT;
    pushOutObstacles(s, e);
    if (EFD.World.stairs(s, e)) { e.stuck = 0; e.sx = e.x; e.sy = e.y; }
    if (e.hunt) unstick(s, e, mvx, mvy, wx, wy, near);

    // 접촉 피해 (폭탄 좀비는 폭발로만 피해, 같은 층만)
    if (p && (p.fl || 0) === (e.fl || 0) && e.type !== "bomber") {
      const m = e.r + p.r - 2;
      if ((p.x - e.x) ** 2 + (p.y - e.y) ** 2 < m * m) hurtPlayer(s, p, cfg.dmg, e.x, e.y);
    }
  }

  /**
   * 끼임 방지: 0.5초마다 얼마나 움직였는지 확인.
   * 가려는데 거의 못 움직였으면 (1) 앞을 막은 가구를 때려 부수고 (2) 옆으로 비켜섬.
   */
  function unstick(s, e, mvx, mvy, wx, wy, near) {
    e.stT = (e.stT || 0) + DT;
    if (e.stT < 0.5) return;
    e.stT = 0;
    const want = Math.hypot(mvx, mvy) * 0.5;
    const moved = e.sx === undefined ? want : Math.hypot(e.x - e.sx, e.y - e.sy);
    e.sx = e.x; e.sy = e.y;
    if (near || want < 8 || moved > want * 0.3) { e.stuck = 0; return; }
    e.stuck = (e.stuck || 0) + 1;
    if (e.stuck < 2) return;
    // (1) 앞쪽 가구 부수기 (덩치가 클수록 세게)
    const cfg = C.ENEMIES[e.type];
    let hit = null;
    EFD.World.rectsNear(s, e.x + wx * (e.r + 10), e.y + wy * (e.r + 10), e.r + 12, e.fl || 0, (q) => { if (!hit && q.hp && !q.dead) hit = q; });
    if (hit) damageObject(s, hit, e.r >= 25 ? 8 : 3, null);
    // (2) 옆으로 비켜서기: 번갈아 왼쪽/오른쪽, 오래 끼일수록 세게
    //     한쪽으로 세 번 연달아 비켜 보고 안 되면 반대쪽으로 (번갈아 하면 제자리에서 흔들리기만 함)
    const side = (e.id + Math.floor(e.stuck / 3)) % 2 ? 1 : -1, k = Math.min(260, 70 + e.stuck * 30) * (1 - cfg.kbRes * 0.4);
    e.kx += -wy * side * k - wx * k * 0.3;
    e.ky += wx * side * k - wy * k * 0.3;
  }

  function separateEnemies(s) {
    for (const e of s.enemies) {
      if (e.dead) continue;
      forNear(e.x, e.y, e.r + 44, (o) => {
        if (o.id <= e.id || o.dead || (o.fl || 0) !== (e.fl || 0)) return;
        const dx = o.x - e.x, dy = o.y - e.y, m = e.r + o.r;
        const d2 = dx * dx + dy * dy;
        if (d2 >= m * m || d2 === 0) return;
        const d = Math.sqrt(d2), push = (m - d) * 0.5;
        const we = e.r * e.r, wo = o.r * o.r, tot = we + wo;
        const nx = dx / d, ny = dy / d;
        e.x -= nx * push * (wo / tot) * 2; e.y -= ny * push * (wo / tot) * 2;
        o.x += nx * push * (we / tot) * 2; o.y += ny * push * (we / tot) * 2;
      });
    }
  }

  function damageEnemy(s, e, dmg, nx, ny, kb, pid, crit) {
    if (!e.hunt) aggro(s, e, false); // 맞으면 알아챔
    if (e.dead) return;
    const cfg = C.ENEMIES[e.type];
    e.hp -= dmg;
    e.flash = 0.08;
    const k = kb * (1 - cfg.kbRes);
    e.kx += nx * k; e.ky += ny * k;
    ev(s, { t: "hit", x: e.x, y: e.y, fl: e.fl || 0, dmg: Math.round(dmg * 10) / 10, crit: !!crit, boss: !!cfg.boss });
    if (e.hp <= 0) killEnemy(s, e, pid);
  }

  function killEnemy(s, e, pid) {
    if (e.dead) return;
    e.dead = true;
    const cfg = C.ENEMIES[e.type];
    if (pid && s.players[pid]) s.players[pid].kills++;
    s.scrap += cfg.scrap;
    ev(s, { t: "kill", x: e.x, y: e.y, fl: e.fl || 0, type: e.type, r: e.r });
    if (rnd(s) < (cfg.boss ? 1 : C.ZOMBIE_DROP)) dropItem(s, rollLoot(s, cfg.boss ? C.BOX.gun.t : { a9: 3, a12: 2, a76: 1.5, arrow: 1, can: 1, water: 1.5, choco: 1, bandage: 1.5, cloth: 2, metal: 1.5, parts: 1 }), e.x, e.y, e.fl || 0);
    if (cfg.boss) dropItem(s, newItem(pickBp(s)), e.x, e.y, e.fl || 0);
    if (e.type === "bomber") {
      explode(s, e.x, e.y, cfg.blastR, cfg.dmg, cfg.blastDmgEnemy, null, e.fl || 0, true); // 폭탄 좀비 폭발은 벽도 무너뜨림
    }
    if (cfg.boss) {
      s.bossKilled = true;
      s.boss = null;
      ev(s, { t: "bossdie", x: e.x, y: e.y });
    }
  }

  function explode(s, x, y, R, dmgPlayer, dmgEnemy, pid, fl, walls) {
    fl = fl || 0;
    ev(s, { t: "explode", x, y, r: R, big: dmgPlayer > 0, fl });
    makeNoise(s, x, y, fl, Math.min(1.4, R / 95));
    if (walls) {
      const n = EFD.World.breakWalls(s, x, y, R * 0.85, fl);
      if (n) ev(s, { t: "wallbreak", x, y, r: R, fl });
    }
    if (dmgPlayer > 0) {
      for (const id in s.players) {
        const p = s.players[id];
        if (p.alive && (p.fl || 0) === fl && Math.hypot(p.x - x, p.y - y) < R + p.r) hurtPlayer(s, p, dmgPlayer, x, y);
      }
    }
    const hits = [];
    forNear(x, y, R + 50, (e) => {
      if (!e.dead && (e.fl || 0) === fl && Math.hypot(e.x - x, e.y - y) < R + e.r) hits.push(e);
    });
    for (const e of hits) {
      const dx = e.x - x, dy = e.y - y, d = Math.hypot(dx, dy) || 1;
      damageEnemy(s, e, dmgEnemy, dx / d, dy / d, 260, pid, false);
    }
    // 주변 가구도 부서짐 (가스통·드럼통은 연쇄 폭발)
    EFD.World.rectsNear(s, x, y, R, fl, (q) => { if (q.hp && !q.dead) damageObject(s, q, Math.max(dmgEnemy, 12), pid); });
  }

  // ── 부서지는 사물 ──────────────────────────────────────
  const SALVAGE = { bookshelf: "wood", cupboard: "wood", table: "wood", chair: "wood", wardrobe: "wood", desk: "wood", nightstand: "wood", crate: "wood",
    coffee: "wood", bench: "wood", door: "wood", barricade: "wood", pbench: "wood", shelf: "metal", fridge: "metal", cart: "metal", rack: "metal", gunrack: "metal",
    tv: "parts", pc: "parts", machine: "parts", sofa: "cloth", armchair: "cloth", bed: "cloth", trash: "metal" };
  function damageObject(s, q, dmg, pid) {
    if (q.dead || !q.hp) return;
    q.hp -= dmg;
    const cc = EFD.World.center(s, q), cx = cc.x, cy = cc.y, fl = q.fl || 0;
    ev(s, { t: "objhit", id: q.id, k: q.k, x: cx, y: cy, fl });
    if (q.hp > 0) return;
    EFD.World.destroyRect(s, q);
    const o = C.OBJECTS[q.k] || {};
    ev(s, { t: "smash", id: q.id, k: q.k, x: cx, y: cy, w: q.w, h: q.h, fl, boom: !!o.boom });
    // 보관함이 부서지면 내용물이 쏟아짐
    if (q.inv) { for (const it of q.inv) dropItem(s, it, cx, cy, fl); q.inv = null; }
    // 나무·쇠로 된 가구는 재료가 나옴
    const mat = SALVAGE[q.k];
    if (mat && rnd(s) < 0.6) dropItem(s, newItem(mat, 1 + Math.floor(rnd(s) * 2)), cx, cy, fl);
    if (o.boom) { const B = C.OBJ_BLAST; explode(s, cx, cy, B.r, B.dmgPlayer, B.dmgEnemy, pid, fl); }
  }

  // ── 총알 ───────────────────────────────────────────────
  function updateBullets(s) {
    for (const b of s.bullets) {
      if (b.dead) continue;
      const steps = 2; // 빠른 총알이 좀비를 뚫고 지나가지 않도록 반씩 나눠 이동
      for (let k = 0; k < steps && !b.dead; k++) {
        b.x += (b.vx * DT) / steps;
        b.y += (b.vy * DT) / steps;
        const out = b.x < 0 || b.y < 0 || b.x > C.WORLD_W || b.y > C.WORLD_H;
        const ob = out ? null : EFD.World.hitAt(s, b.x, b.y, 2, b.fl);
        if (out || ob) {
          b.dead = true;
          ev(s, { t: "spark", x: b.x, y: b.y, fl: b.fl });
          if (ob && ob.hp) damageObject(s, ob, b.dmg * (b.crit ? 2 : 1), b.owner);
          if (b.exp) explode(s, b.x, b.y, b.exp, 0, b.dmg * 0.6, b.owner, b.fl);
          break;
        }
        let target = null;
        forNear(b.x, b.y, 50, (e) => {
          if (e.dead || (e.fl || 0) !== b.fl || b.hit.indexOf(e.id) >= 0) return;
          const m = e.r + 4;
          if ((e.x - b.x) ** 2 + (e.y - b.y) ** 2 < m * m) { target = e; return false; }
        });
        if (target) {
          const sp = Math.hypot(b.vx, b.vy) || 1;
          b.hit.push(target.id);
          const owner = s.players[b.owner];
          if (owner) owner.hits++;
          damageEnemy(s, target, b.dmg * (b.crit ? 2 : 1), b.vx / sp, b.vy / sp, b.kb, b.owner, b.crit);
          if (b.exp) explode(s, b.x, b.y, b.exp, 0, b.dmg * 0.6, b.owner, b.fl);
          if (b.pierce-- <= 0) b.dead = true;
        }
      }
      b.life -= DT;
      if (b.life <= 0) b.dead = true;
    }
  }

  function updateEnemyBullets(s) {
    for (const b of s.ebullets) {
      b.x += b.vx * DT; b.y += b.vy * DT;
      b.life -= DT;
      if (b.life <= 0 || hitsObstacle(s, b.x, b.y, b.r, b.fl)) { b.dead = true; ev(s, { t: "splat", x: b.x, y: b.y, fl: b.fl || 0 }); continue; }
      for (const id in s.players) {
        const p = s.players[id];
        if (!p.alive || (p.fl || 0) !== (b.fl || 0)) continue;
        const m = p.r + b.r;
        if ((p.x - b.x) ** 2 + (p.y - b.y) ** 2 < m * m) {
          b.dead = true;
          if (p.dashT <= 0) hurtPlayer(s, p, b.dmg, b.x, b.y);
          ev(s, { t: "splat", x: b.x, y: b.y, fl: b.fl || 0 });
          break;
        }
      }
    }
  }

  // ── 경험치 ─────────────────────────────────────────────
  // ── 탈출 ───────────────────────────────────────────────
  function updateEscape(s) {
    const z = s.escape;
    if (!z || s.phase !== "escape") return;
    let inside = false;
    for (const id in s.players) {
      const p = s.players[id];
      if (p.alive && !p.fl && Math.hypot(p.x - z.x, p.y - z.y) < z.r) inside = true;
    }
    z.inside = inside;
    if (inside) z.hold += DT;
    else z.hold = Math.max(0, z.hold - DT * 0.5);
    if (z.hold >= z.need) {
      s.phase = "won";
      ev(s, { t: "won" });
    }
  }

  EFD.Sim = {
    DT,
    createState,
    step,
    isOver: (s) => s.phase === "won" || s.phase === "lost",
    // 화면 쪽에서 쓰기 위한 보조 함수
    gunStats: (p, it) => gunStats(p, C.ITEMS[it.k], it),
    canCraft: (s, p, r) => canCraft(s, p, r),
    nearBench: (s, p) => nearBench(s, p),
    /** 멀티플레이 예측용: 내 캐릭터의 이동만 1틱 진행 (소리·효과 없음) */
    predictMove: (s, p, inp) => { if (p.alive) movePlayer(s, p, inp || {}, true); },
  };
})();

if (typeof module !== "undefined") module.exports = EFD;
