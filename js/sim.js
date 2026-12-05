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
      phase: "wave",          // wave | break | escape | won | lost
      wave: 0,                // 0부터 시작 (화면에는 +1 해서 표시)
      phaseT: C.WAVES[0].duration,
      spawnAcc: 0,
      nextId: 1,
      players: {},
      enemies: [],
      bullets: [],
      ebullets: [],
      gems: [],
      obstacles: [],          // 바위·폐차 (원형) — 나머지 맵 데이터는 world.js가 채움
      escape: null,
      boss: null,             // 보스 id
      bossKilled: false,
      scrap: 0,               // 이번 판에서 모은 고철
      events: [],
    };
    EFD.World.generate(s, rnd);
    const list = opts.players && opts.players.length ? opts.players : [{ id: "p1", name: "생존자" }];
    list.forEach((pl, i) => {
      const ang = (i / list.length) * TAU;
      const off = list.length > 1 ? 40 : 0;
      s.players[pl.id] = makePlayer(s, pl, C.WORLD_W / 2 + Math.cos(ang) * off, C.WORLD_H / 2 + Math.sin(ang) * off);
    });
    ev(s, { t: "wave", n: 1 });
    return s;
  }

  function makePlayer(s, info, x, y) {
    const P = C.PLAYER, W = C.WEAPON, m = info.meta || {};
    const st = {
      dmg: W.dmg * (1 + 0.08 * (m.m_dmg || 0)),
      fireRate: W.fireRate,
      magSize: W.magSize,
      reloadTime: W.reloadTime * Math.pow(0.93, m.m_reload || 0),
      bulletSpeed: W.bulletSpeed,
      range: W.range,
      multishot: W.multishot,
      spread: W.spread,
      pierce: W.pierce,
      crit: W.crit,
      knockback: W.knockback,
      explosive: W.explosive,
      moveSpeed: P.moveSpeed * (1 + 0.05 * (m.m_speed || 0)),
      dashCd: P.dashCd,
      magnet: P.magnet * (1 + 0.2 * (m.m_magnet || 0)),
      regen: 0,
    };
    const maxHp = P.maxHp + (m.m_hp || 0);
    const p = {
      id: info.id, name: info.name || info.id,
      x, y, r: P.radius, a: 0, fl: 0,
      hp: maxHp, maxHp, alive: true,
      iframe: 0, hurt: 0,
      dashT: 0, dashCd: 0, ddx: 0, ddy: 0,
      ammo: st.magSize, reloadT: 0, fireCd: 0,
      xp: 0, level: 1, xpNext: C.XP_BASE,
      pendingLevels: 0, choices: null,
      ups: {}, st,
      regenT: 0,
      kills: 0, shots: 0, hits: 0,
      in: { mx: 0, my: 0, a: 0, fire: false },
    };
    if (m.m_start) gainLevel(s, p);
    return p;
  }

  // ── 레벨업 / 업그레이드 ─────────────────────────────────
  function gainLevel(s, p) {
    p.level++;
    p.xpNext = Math.round(C.XP_BASE * Math.pow(C.XP_GROWTH, p.level - 1));
    p.pendingLevels++;
    if (!p.choices) rollChoices(s, p);
    ev(s, { t: "levelup", pid: p.id, x: p.x, y: p.y });
  }

  function rollChoices(s, p) {
    const pool = C.UPGRADES.filter((u) => (p.ups[u.id] || 0) < u.max).map((u) => u.id);
    const out = [];
    while (out.length < 3 && pool.length) out.push(pool.splice(Math.floor(rnd(s) * pool.length), 1)[0]);
    if (!out.length) out.push("heal");
    p.choices = out;
  }

  /** 플레이어가 레벨업 카드 중 하나를 골랐을 때 호출 (멀티플레이에선 서버가 호출) */
  function applyChoice(s, pid, idx) {
    const p = s.players[pid];
    if (!p || !p.choices || idx < 0 || idx >= p.choices.length) return false;
    const id = p.choices[idx];
    applyUpgrade(p, id);
    p.pendingLevels--;
    p.choices = null;
    if (p.pendingLevels > 0) rollChoices(s, p);
    ev(s, { t: "upgrade", pid, id });
    return true;
  }

  function applyUpgrade(p, id) {
    const st = p.st;
    p.ups[id] = (p.ups[id] || 0) + 1;
    const n = p.ups[id];
    switch (id) {
      case "dmg": st.dmg *= 1.25; break;
      case "rate": st.fireRate *= 1.18; break;
      case "mag": st.magSize += 6; if (p.reloadT <= 0) p.ammo += 6; break;
      case "reload": st.reloadTime *= 0.8; break;
      case "multi": st.multishot += 1; break;
      case "pierce": st.pierce += 1; break;
      case "velocity": st.bulletSpeed *= 1.2; st.range *= 1.15; break;
      case "speed": st.moveSpeed *= 1.1; break;
      case "hp": p.maxHp += 1; p.hp = p.maxHp; break;
      case "dash": st.dashCd *= 0.8; break;
      case "magnet": st.magnet *= 1.5; break;
      case "crit": st.crit += 0.1; break;
      case "explosive": st.explosive = 40 + 22 * (n - 1); break;
      case "knock": st.knockback *= 1.6; break;
      case "regen": st.regen = [40, 28, 18][Math.min(n, 3) - 1]; break;
      case "heal": p.hp = Math.min(p.maxHp, p.hp + 1); break;
    }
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
    }

    updateDirector(s);
    EFD.World.updateFlow(s);
    buildGrid(s);
    for (const e of s.enemies) if (!e.dead) updateEnemy(s, e);
    separateEnemies(s);
    buildGrid(s);
    updateBullets(s);
    updateEnemyBullets(s);
    updateGems(s);
    updateEscape(s);

    s.enemies = s.enemies.filter((e) => !e.dead);
    s.bullets = s.bullets.filter((b) => !b.dead);
    s.ebullets = s.ebullets.filter((b) => !b.dead);
    s.gems = s.gems.filter((g) => !g.dead);

    if (s.phase !== "won" && livingPlayers(s).length === 0) {
      s.phase = "lost";
      ev(s, { t: "lost" });
    }
  }

  // ── 플레이어 ───────────────────────────────────────────
  function updatePlayer(s, p, inp) {
    if (!p.alive) return;
    const st = p.st, P = C.PLAYER;
    p.iframe = Math.max(0, p.iframe - DT);
    p.hurt = Math.max(0, p.hurt - DT);
    p.dashCd = Math.max(0, p.dashCd - DT);
    p.fireCd = Math.max(0, p.fireCd - DT);

    if (st.regen > 0 && p.hp < p.maxHp) {
      p.regenT += DT;
      if (p.regenT >= st.regen) {
        p.regenT = 0; p.hp++;
        ev(s, { t: "heal", pid: p.id, x: p.x, y: p.y });
      }
    }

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
      ev(s, { t: "dash", pid: p.id, x: p.x, y: p.y });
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
    if (EFD.World.stairs(s, p)) ev(s, { t: "floor", pid: p.id, fl: p.fl, x: p.x, y: p.y });

    // 재장전
    // 문 열기/닫기 (E키)
    if (inp.use) {
      const q = EFD.World.doorNear(s, p), r = q && EFD.World.useDoor(s, p);
      if (r) { const c = EFD.World.center(s, q); ev(s, { t: "door", pid: p.id, id: q.id, r, x: c.x, y: c.y, fl: 0 }); }
    }
    if (p.reloadT > 0) {
      p.reloadT -= DT;
      if (p.reloadT <= 0) { p.reloadT = 0; p.ammo = st.magSize; ev(s, { t: "reloaded", pid: p.id }); }
    } else if (inp.reload && p.ammo < st.magSize) {
      startReload(s, p);
    }

    // 사격
    if (inp.fire && p.reloadT <= 0 && p.dashT <= 0) {
      if (p.ammo <= 0) startReload(s, p);
      else if (p.fireCd <= 0) {
        fire(s, p);
        p.ammo--;
        p.fireCd = 1 / st.fireRate;
        if (p.ammo <= 0) startReload(s, p);
      }
    }
  }

  function startReload(s, p) {
    if (p.reloadT > 0) return;
    p.reloadT = p.st.reloadTime;
    ev(s, { t: "reload", pid: p.id });
  }

  function fire(s, p) {
    const st = p.st, n = st.multishot;
    const arc = 0.13 * (n - 1);
    const mx = p.x + Math.cos(p.a) * (p.r + 6), my = p.y + Math.sin(p.a) * (p.r + 6);
    for (let i = 0; i < n; i++) {
      const a = p.a + (n > 1 ? -arc / 2 + (arc * i) / (n - 1) : 0) + (rnd(s) - 0.5) * 2 * st.spread;
      s.bullets.push({
        id: s.nextId++, owner: p.id, fl: p.fl || 0,
        x: mx, y: my, vx: Math.cos(a) * st.bulletSpeed, vy: Math.sin(a) * st.bulletSpeed,
        dmg: st.dmg, crit: rnd(s) < st.crit, pierce: st.pierce,
        life: st.range / st.bulletSpeed, exp: st.explosive, kb: st.knockback, hit: [],
      });
    }
    p.shots++;
    ev(s, { t: "shot", pid: p.id, x: mx, y: my, a: p.a });
  }

  function hurtPlayer(s, p, dmg, sx, sy) {
    if (!p.alive || p.iframe > 0) return;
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
    if (s.phase === "wave") {
      const w = C.WAVES[s.wave];
      s.phaseT -= DT;
      s.spawnAcc += w.rate * crowd * DT;
      while (s.spawnAcc >= 1) { s.spawnAcc -= 1; spawnEnemy(s, pickWeighted(s, w.mix)); }
      if (s.phaseT <= 0) {
        if (s.wave >= C.WAVES.length - 1) startEscape(s);
        else { s.phase = "break"; s.phaseT = C.BREAK_TIME; ev(s, { t: "break", n: s.wave + 1 }); }
      }
    } else if (s.phase === "break") {
      s.phaseT -= DT;
      if (s.phaseT <= 0) {
        s.wave++;
        s.phase = "wave";
        s.phaseT = C.WAVES[s.wave].duration;
        ev(s, { t: "wave", n: s.wave + 1 });
      }
    } else if (s.phase === "escape") {
      s.spawnAcc += C.ESCAPE.rate * crowd * DT;
      while (s.spawnAcc >= 1) { s.spawnAcc -= 1; spawnEnemy(s, pickWeighted(s, C.ESCAPE.mix)); }
    }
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
    if (p) {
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
    e.x += (mvx + e.kx) * DT;
    e.y += (mvy + e.ky) * DT;
    pushOutObstacles(s, e);
    if (EFD.World.stairs(s, e)) { e.stuck = 0; e.sx = e.x; e.sy = e.y; }
    unstick(s, e, mvx, mvy, wx, wy, near);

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
    // 경험치 떨어뜨리기
    let xp = cfg.xp;
    const pieces = Math.min(xp, cfg.boss ? 12 : 3);
    for (let i = 0; i < pieces; i++) {
      const v = Math.ceil(xp / (pieces - i));
      xp -= v;
      const a = rnd(s) * TAU, d = pieces > 1 ? rrange(s, 4, e.r) : 0;
      s.gems.push({ id: s.nextId++, x: e.x + Math.cos(a) * d, y: e.y + Math.sin(a) * d, v, pull: false, fl: e.fl || 0 });
    }
    if (s.gems.length > 400) {
      const g = s.gems.shift();
      s.gems[s.gems.length - 1].v += g.v;
    }
    if (e.type === "bomber") {
      explode(s, e.x, e.y, cfg.blastR, cfg.dmg, cfg.blastDmgEnemy, null, e.fl || 0);
    }
    if (cfg.boss) {
      s.bossKilled = true;
      s.boss = null;
      ev(s, { t: "bossdie", x: e.x, y: e.y });
    }
  }

  function explode(s, x, y, R, dmgPlayer, dmgEnemy, pid, fl) {
    fl = fl || 0;
    ev(s, { t: "explode", x, y, r: R, big: dmgPlayer > 0, fl });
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
  function damageObject(s, q, dmg, pid) {
    if (q.dead || !q.hp) return;
    q.hp -= dmg;
    const cc = EFD.World.center(s, q), cx = cc.x, cy = cc.y, fl = q.fl || 0;
    ev(s, { t: "objhit", id: q.id, k: q.k, x: cx, y: cy, fl });
    if (q.hp > 0) return;
    EFD.World.destroyRect(s, q);
    const o = C.OBJECTS[q.k] || {};
    ev(s, { t: "smash", id: q.id, k: q.k, x: cx, y: cy, w: q.w, h: q.h, fl, boom: !!o.boom });
    if (o.loot && rnd(s) < o.loot) s.gems.push({ id: s.nextId++, x: cx, y: cy, v: rnd(s) < 0.3 ? 2 : 1, pull: false, fl });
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
  function updateGems(s) {
    for (const g of s.gems) {
      const p = nearestPlayer(s, g.x, g.y, g.fl, true);
      if (!p) continue;
      const dx = p.x - g.x, dy = p.y - g.y, d = Math.hypot(dx, dy);
      if (d < p.st.magnet || g.pull) {
        g.pull = true;
        const sp = 260 + Math.max(0, 700 - d) * 0.9;
        g.x += (dx / (d || 1)) * sp * DT;
        g.y += (dy / (d || 1)) * sp * DT;
      }
      if (d < p.r + 8) {
        g.dead = true;
        p.xp += g.v;
        ev(s, { t: "pickup", pid: p.id });
        while (p.xp >= p.xpNext) { p.xp -= p.xpNext; gainLevel(s, p); }
      }
    }
  }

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
    applyChoice,
    isOver: (s) => s.phase === "won" || s.phase === "lost",
    // 화면 쪽에서 쓰기 위한 보조 함수
    hasPendingChoice: (s, pid) => !!(s.players[pid] && s.players[pid].alive && s.players[pid].choices),
  };
})();

if (typeof module !== "undefined") module.exports = EFD;
