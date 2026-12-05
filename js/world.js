/* =====================================================================
 * world.js — 맵(도시) 만들기, 벽 충돌, 좀비 길찾기
 * ---------------------------------------------------------------------
 *  - generate : seed로 도로·집·마트·상가·주유소를 만듭니다.
 *               같은 seed면 항상 같은 맵 → 멀티플레이 땐 seed만 보내면 됨
 *  - pushOut  : 캐릭터가 벽/바위 안으로 못 들어가게 밀어냄
 *  - blocked  : 그 자리에 장애물이 있는지
 *  - steer    : 좀비가 벽을 돌아 문으로 들어오도록 길 안내 (흐름장 길찾기)
 *
 *  맵 데이터 (모두 state 안에 저장, JSON 가능):
 *   s.roads     도로 사각형        s.blocks    도로 사이 구역
 *   s.buildings 건물 (지붕/이름)   s.rects     벽·선반 등 사각 장애물
 *   s.obstacles 바위·폐차 (원형)   s.lots      주차장   s.canopies 주유소 지붕
 * ===================================================================== */
var EFD = (globalThis.EFD = globalThis.EFD || {});

EFD.World = (function () {
  const C = EFD.CONFIG;
  const TW = C.TOWN;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  const SHOP_NAMES = ["편의점", "약국", "철물점", "분식집", "세탁소", "PC방", "총포사", "전당포", "카페", "미용실", "부동산", "정육점", "꽃집", "빵집", "안경점", "서점", "문구점", "치킨집", "국밥집", "노래방", "세차장", "수리점", "옷가게", "신발가게", "휴대폰 가게", "사진관", "열쇠점", "중국집", "피자가게", "헬스장"];
  const MART_NAMES = ["오아시스 마트", "사막 마트", "24시 할인마트", "모래골 마트", "선인장 마트"];

  // ── 맵 만들기 ─────────────────────────────────────────
  function generate(s, rnd) {
    const R = (a, b) => a + (b - a) * rnd(s);
    const pick = (arr) => arr[Math.floor(rnd(s) * arr.length)];
    const wpick = (obj) => {
      let tot = 0;
      for (const k in obj) tot += obj[k];
      let r = rnd(s) * tot;
      for (const k in obj) { r -= obj[k]; if (r <= 0) return k; }
      return Object.keys(obj)[0];
    };
    s.roads = []; s.blocks = []; s.buildings = []; s.rects = []; s.obstacles = []; s.lots = []; s.canopies = [];

    const { x0, y0, step, n, roadW, side } = TW;
    const x1 = x0 + step * (n - 1), y1 = y0 + step * (n - 1);
    const mid = Math.floor(n / 2);

    // 도로: 가운데 도로는 사막 끝까지 이어지는 큰길
    for (let i = 0; i < n; i++) {
      const p = x0 + i * step, full = i === mid;
      s.roads.push({ x: p - roadW / 2, y: full ? 0 : y0 - roadW / 2, w: roadW, h: full ? C.WORLD_H : y1 - y0 + roadW, v: 1, main: full });
      s.roads.push({ x: full ? 0 : x0 - roadW / 2, y: p - roadW / 2, w: full ? C.WORLD_W : x1 - x0 + roadW, h: roadW, v: 0, main: full });
    }

    // 구역 나누기: 도심일수록 상가·마트, 바깥일수록 주택
    const nb = n - 1, c = (nb - 1) / 2;
    for (let i = 0; i < nb; i++)
      for (let j = 0; j < nb; j++) {
        const bw = step - roadW - 2 * side;
        s.blocks.push({
          x: x0 + i * step + roadW / 2 + side, y: y0 + j * step + roadW / 2 + side, w: bw, h: bw,
          ring: Math.max(Math.abs(i - c), Math.abs(j - c)), kind: null, ground: "dirt",
        });
      }
    pick(s.blocks.filter((b) => b.ring < 1)).kind = "mart";
    pick(s.blocks.filter((b) => b.ring > 1 && b.ring < 2 && !b.kind)).kind = "gas";
    pick(s.blocks.filter((b) => b.ring > 2 && !b.kind)).kind = "gas";
    for (const b of s.blocks) {
      if (b.kind) continue;
      b.kind = b.ring < 1 ? wpick({ mart: 2, shops: 5, parking: 1 })
        : b.ring < 2 ? wpick({ shops: 3, houses: 3, mart: 1, parking: 1, ruins: 1 })
        : wpick({ houses: 6, ruins: 2, parking: 1 });
    }

    // ── 만들기 도우미 ──
    const rect = (x, y, w, h, k, b) => { if (w > 0.5 && h > 0.5) s.rects.push({ x, y, w, h, k, b: b || 0 }); };
    const wallH = (a, e, y, t, gaps, id, k) => {
      let cur = a;
      gaps.sort((p, q) => p[0] - q[0]).forEach((g) => { if (g[0] > cur) rect(cur, y, g[0] - cur, t, k || "wall", id); cur = Math.max(cur, g[1]); });
      if (cur < e) rect(cur, y, e - cur, t, k || "wall", id);
    };
    const wallV = (x, a, e, t, gaps, id, k) => {
      let cur = a;
      gaps.sort((p, q) => p[0] - q[0]).forEach((g) => { if (g[0] > cur) rect(x, cur, t, g[0] - cur, k || "wall", id); cur = Math.max(cur, g[1]); });
      if (cur < e) rect(x, cur, t, e - cur, k || "wall", id);
    };
    const building = (x, y, w, h, kind, name, doors) => {
      const t = TW.wall, id = s.buildings.length + 1;
      s.buildings.push({ id, x, y, w, h, kind, name });
      const g = { n: [], s: [], e: [], w: [] };
      for (const d of doors) {
        const dw = d.w || TW.door;
        if (d.side === "n" || d.side === "s") {
          const cc = clamp(x + d.at * w, x + t + dw / 2, x + w - t - dw / 2);
          g[d.side].push([cc - dw / 2, cc + dw / 2]);
        } else {
          const cc = clamp(y + d.at * h, y + t + dw / 2, y + h - t - dw / 2);
          g[d.side].push([cc - dw / 2, cc + dw / 2]);
        }
      }
      wallH(x, x + w, y, t, g.n, id);
      wallH(x, x + w, y + h - t, t, g.s, id);
      wallV(x, y + t, y + h - t, t, g.w, id);
      wallV(x + w - t, y + t, y + h - t, t, g.e, id);
      return id;
    };
    const wreck = (x, y, rot) => {
      for (const o of s.obstacles) if (Math.hypot(o.x - x, o.y - y) < o.r + 50) return;
      s.obstacles.push({ x, y, r: R(30, 38), k: "wreck", rot: rot === undefined ? rnd(s) * 6.28 : rot });
    };
    const opp = { n: "s", s: "n", e: "w", w: "e" };
    // 이름이 겹치지 않게 하나씩 꺼내 씀 (다 쓰면 "2호점"을 붙임)
    const pools = {};
    const uniq = (list) => {
      const key = list[0];
      if (!pools[key] || !pools[key].left.length) pools[key] = { left: list.slice(), round: pools[key] ? pools[key].round + 1 : 1 };
      const P = pools[key], nm = P.left.splice(Math.floor(rnd(s) * P.left.length), 1)[0];
      return P.round > 1 ? `${nm} ${P.round}호점` : nm;
    };

    // ── 구역별 건물 ──
    const builders = {
      houses(b) {
        b.ground = "yard";
        const half = b.w / 2;
        for (const qx of [0, 1])
          for (const qy of [0, 1]) {
            const lx = b.x + qx * half, ly = b.y + qy * half;
            if (rnd(s) < 0.12) { wreck(lx + half / 2, ly + half / 2); continue; }
            const w = R(175, 215), h = R(155, 195);
            const hx = lx + R(20, half - w - 20), hy = ly + R(20, half - h - 20);
            const ds = rnd(s) < 0.5 ? (qy ? "s" : "n") : qx ? "e" : "w";
            const id = building(hx, hy, w, h, "house", "주택", [{ side: ds, at: R(0.3, 0.7) }]);
            // 방을 나누는 벽 (가운데 문)
            const t = TW.wall, px = hx + w * R(0.42, 0.58), gy = hy + h * R(0.35, 0.65);
            wallV(px - 5, hy + t, hy + h - t, 10, [[gy - 34, gy + 34]], id);
            // 가구: 문 반대쪽 벽에 붙임
            const far = opp[ds];
            if (far === "n" || far === "s") {
              const fy = far === "n" ? hy + t + 4 : hy + h - t - 40;
              rect(hx + t + 10, fy, 56, 36, "bed", id);
              rect(hx + w - t - 46, fy, 36, 36, "table", id);
            } else {
              const fx = far === "w" ? hx + t + 4 : hx + w - t - 40;
              rect(fx, hy + t + 10, 36, 56, "bed", id);
              rect(fx, hy + h - t - 46, 36, 36, "table", id);
            }
            if (rnd(s) < 0.3) wreck(lx + (qx ? 30 : half - 30), ly + (qy ? 30 : half - 30));
          }
      },
      mart(b) {
        b.ground = "concrete";
        const w = b.w - 60, h = R(330, 360), t = TW.wall;
        const top = rnd(s) < 0.5;
        const bx = b.x + 30, by = top ? b.y + 15 : b.y + b.h - 15 - h;
        const front = top ? "s" : "n";
        const id = building(bx, by, w, h, "mart", uniq(MART_NAMES), [
          { side: front, at: 0.5, w: 120 }, { side: opp[front], at: 0.85 }, { side: "w", at: 0.5 }, { side: "e", at: 0.62 },
        ]);
        // 진열대 (세로줄)
        const iy0 = by + t, iy1 = by + h - t;
        const sy0 = top ? iy0 + 50 : iy0 + 95, sy1 = top ? iy1 - 95 : iy1 - 50;
        for (let k = 0; k < 4; k++) rect(bx + t + 70 + k * 78, sy0, 22, sy1 - sy0, "shelf", id);
        rect(bx + w - t - 26, iy0 + 30, 24, (iy1 - iy0) * 0.38, "fridge", id);
        // 계산대
        const cy = top ? iy1 - 62 : iy0 + 38;
        rect(bx + w * 0.16, cy, 70, 24, "counter", id);
        rect(bx + w * 0.72, cy, 70, 24, "counter", id);
        // 주차장
        const ly = top ? by + h + 15 : b.y + 10, lh = b.h - h - 40;
        s.lots.push({ x: b.x + 10, y: ly, w: b.w - 20, h: lh });
        const cars = 1 + Math.floor(rnd(s) * 3);
        for (let k = 0; k < cars; k++) wreck(b.x + 60 + rnd(s) * (b.w - 120), ly + lh / 2, R(1.3, 1.85));
      },
      shops(b) {
        b.ground = "concrete";
        const t = TW.wall;
        for (const top of [true, false]) {
          const sh = R(170, 195), sy = top ? b.y + 12 : b.y + b.h - 12 - sh;
          const out = top ? "n" : "s";
          const units = rnd(s) < 0.5 ? 3 : 4, uw = (b.w - 24) / units;
          for (let u = 0; u < units; u++) {
            const ux = b.x + 12 + u * uw;
            const doors = [{ side: out, at: R(0.35, 0.65) }];
            if (rnd(s) < 0.6) doors.push({ side: opp[out], at: R(0.3, 0.7), w: 64 });
            const id = building(ux, sy, uw, sh, "shop", uniq(SHOP_NAMES), doors);
            rect(ux + uw / 2 - 32, top ? sy + sh - t - 44 : sy + t + 20, 64, 22, "counter", id);
            rect(ux + t + 8, sy + sh / 2 - 34, 20, 68, "shelf", id);
          }
        }
        const ly = b.y + 210, lh = b.h - 420;
        if (lh > 60) {
          s.lots.push({ x: b.x + 20, y: ly, w: b.w - 40, h: lh });
          if (rnd(s) < 0.7) wreck(b.x + 80 + rnd(s) * (b.w - 160), ly + lh / 2, R(-0.2, 0.2));
        }
      },
      gas(b) {
        b.ground = "concrete";
        const cx = b.x + 50, cy = b.y + 60, cw = 300, ch = 190;
        s.canopies.push({ x: cx, y: cy, w: cw, h: ch, name: "주유소" });
        for (const px of [0.3, 0.7]) for (const py of [0.3, 0.7]) rect(cx + cw * px - 11, cy + ch * py - 17, 22, 34, "pump", 0);
        building(b.x + b.w - 210, b.y + b.h - 170, 190, 150, "gas", "주유소 매점", [{ side: "n", at: 0.4 }, { side: "w", at: 0.5 }]);
        const id = s.buildings.length, bb = s.buildings[id - 1];
        rect(bb.x + 40, bb.y + bb.h - TW.wall - 30, 80, 22, "counter", id);
        rect(bb.x + bb.w - TW.wall - 28, bb.y + 30, 22, 70, "shelf", id);
        if (rnd(s) < 0.8) wreck(cx + cw * 0.5, cy + ch * 0.3, R(-0.2, 0.2));
        s.lots.push({ x: b.x + 20, y: b.y + b.h - 160, w: b.w - 260, h: 140 });
      },
      parking(b) {
        b.ground = "asphalt";
        s.lots.push({ x: b.x + 10, y: b.y + 10, w: b.w - 20, h: b.h - 20 });
        const cars = 5 + Math.floor(rnd(s) * 5);
        for (let k = 0; k < cars; k++) {
          const row = Math.floor(rnd(s) * 3);
          wreck(b.x + 60 + rnd(s) * (b.w - 120), b.y + 70 + row * ((b.h - 140) / 2), R(1.35, 1.8));
        }
      },
      ruins(b) {
        b.ground = "dirt";
        const cnt = 1 + Math.floor(rnd(s) * 2);
        for (let k = 0; k < cnt; k++) {
          const w = R(180, 260), h = R(150, 220), t = TW.wall;
          const x = b.x + R(20, b.w - w - 20), y = b.y + (k ? b.h - h - 20 : 20);
          const gap = () => { const a = R(0.1, 0.6); return [a, a + R(0.2, 0.35)]; };
          const gh = (g) => [[x + g[0] * w, x + g[1] * w]], gv = (g) => [[y + g[0] * h, y + g[1] * h]];
          wallH(x, x + w, y, t, gh(gap()), 0, "ruin");
          wallH(x, x + w, y + h - t, t, rnd(s) < 0.5 ? gh(gap()) : [[x, x + w * 0.5]], 0, "ruin");
          wallV(x, y + t, y + h - t, t, gv(gap()), 0, "ruin");
          if (rnd(s) < 0.6) wallV(x + w - t, y + t, y + h - t, t, gv(gap()), 0, "ruin");
        }
        for (let k = 0; k < 3; k++) {
          const r = R(22, 40), x = b.x + R(r, b.w - r), y = b.y + R(r, b.h - r);
          if (!blockedRaw(s, x, y, r + 10)) s.obstacles.push({ x, y, r, k: "rock", rot: rnd(s) * 6.28 });
        }
      },
    };
    for (const b of s.blocks) builders[b.kind](b);

    // 도로 위 폐차
    const cxW = C.WORLD_W / 2, cyW = C.WORLD_H / 2;
    for (let k = 0; k < TW.roadWrecks; k++) {
      const r = pick(s.roads);
      const along = rnd(s), lane = rnd(s) < 0.5 ? -1 : 1;
      const x = r.v ? r.x + r.w / 2 + lane * 30 : r.x + along * r.w;
      const y = r.v ? r.y + along * r.h : r.y + r.h / 2 + lane * 30;
      if (Math.hypot(x - cxW, y - cyW) < 420) continue;
      wreck(x, y, (r.v ? Math.PI / 2 : 0) + R(-0.35, 0.35));
    }

    // 사막 바위 (도시 바깥)
    let tries = 0, rocks = 0;
    while (rocks < C.ROCKS && tries++ < 6000) {
      const r = R(26, 80), x = R(100, C.WORLD_W - 100), y = R(100, C.WORLD_H - 100);
      if (x > x0 - roadW && x < x1 + roadW && y > y0 - roadW && y < y1 + roadW) continue;
      if (Math.abs(x - cxW) < roadW / 2 + r + 30 || Math.abs(y - cyW) < roadW / 2 + r + 30) continue;
      let ok = true;
      for (const o of s.obstacles) if (Math.hypot(o.x - x, o.y - y) < o.r + r + 90) { ok = false; break; }
      if (!ok) continue;
      s.obstacles.push({ x, y, r, k: "rock", rot: rnd(s) * 6.28 });
      rocks++;
    }
  }

  // ── 충돌용 공간 색인 (장애물을 128px 칸에 나눠 담음) ─────────
  const IC = 128;
  let ix = null;
  function index(s) {
    if (ix && ix.o === s.obstacles && ix.r === s.rects) return ix;
    const cols = Math.ceil(C.WORLD_W / IC), rows = Math.ceil(C.WORLD_H / IC);
    const cells = Array.from({ length: cols * rows }, () => ({ c: [], r: [] }));
    const put = (ax, ay, bx, by, fn) => {
      const cx0 = clamp(Math.floor(ax / IC), 0, cols - 1), cx1 = clamp(Math.floor(bx / IC), 0, cols - 1);
      const cy0 = clamp(Math.floor(ay / IC), 0, rows - 1), cy1 = clamp(Math.floor(by / IC), 0, rows - 1);
      for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) fn(cells[x + y * cols]);
    };
    s.obstacles.forEach((o) => put(o.x - o.r, o.y - o.r, o.x + o.r, o.y + o.r, (cell) => cell.c.push(o)));
    s.rects.forEach((r) => put(r.x, r.y, r.x + r.w, r.y + r.h, (cell) => cell.r.push(r)));
    ix = { o: s.obstacles, r: s.rects, cols, rows, cells, nav: null };
    buildNav(s, ix);
    return ix;
  }
  function eachNear(s, x, y, rad, fnC, fnR) {
    const I = index(s);
    const cx0 = clamp(Math.floor((x - rad) / IC), 0, I.cols - 1), cx1 = clamp(Math.floor((x + rad) / IC), 0, I.cols - 1);
    const cy0 = clamp(Math.floor((y - rad) / IC), 0, I.rows - 1), cy1 = clamp(Math.floor((y + rad) / IC), 0, I.rows - 1);
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const cell = I.cells[cx + cy * I.cols];
        for (let i = 0; i < cell.c.length; i++) if (fnC(cell.c[i]) === true) return true;
        for (let i = 0; i < cell.r.length; i++) if (fnR(cell.r[i]) === true) return true;
      }
    return false;
  }

  /** 원(o.x, o.y, o.r)을 장애물 밖으로 밀어냄 */
  function pushOut(s, o) {
    eachNear(s, o.x, o.y, o.r + 2,
      (ob) => {
        const dx = o.x - ob.x, dy = o.y - ob.y, m = ob.r + o.r, d2 = dx * dx + dy * dy;
        if (d2 < m * m) { const d = Math.sqrt(d2) || 0.01; o.x = ob.x + (dx / d) * m; o.y = ob.y + (dy / d) * m; }
      },
      (r) => {
        const nx = clamp(o.x, r.x, r.x + r.w), ny = clamp(o.y, r.y, r.y + r.h);
        const dx = o.x - nx, dy = o.y - ny, d2 = dx * dx + dy * dy;
        if (d2 >= o.r * o.r) return;
        if (d2 > 1e-6) { const d = Math.sqrt(d2); o.x = nx + (dx / d) * o.r; o.y = ny + (dy / d) * o.r; }
        else {
          // 중심이 벽 안에 들어감 → 가장 가까운 면으로 빼냄
          const l = o.x - r.x, rr = r.x + r.w - o.x, t = o.y - r.y, b = r.y + r.h - o.y, m = Math.min(l, rr, t, b);
          if (m === l) o.x = r.x - o.r; else if (m === rr) o.x = r.x + r.w + o.r; else if (m === t) o.y = r.y - o.r; else o.y = r.y + r.h + o.r;
        }
      });
    o.x = clamp(o.x, o.r, C.WORLD_W - o.r);
    o.y = clamp(o.y, o.r, C.WORLD_H - o.r);
  }

  /** 그 자리(반지름 r)에 장애물이 겹치는지 */
  function blocked(s, x, y, r) {
    return eachNear(s, x, y, r + 2,
      (ob) => (x - ob.x) ** 2 + (y - ob.y) ** 2 < (ob.r + r) ** 2,
      (q) => { const nx = clamp(x, q.x, q.x + q.w), ny = clamp(y, q.y, q.y + q.h); return (x - nx) ** 2 + (y - ny) ** 2 < r * r; });
  }
  // 맵을 만드는 중(색인 전)에 쓰는 느린 버전
  function blockedRaw(s, x, y, r) {
    for (const ob of s.obstacles) if ((x - ob.x) ** 2 + (y - ob.y) ** 2 < (ob.r + r) ** 2) return true;
    for (const q of s.rects) { const nx = clamp(x, q.x, q.x + q.w), ny = clamp(y, q.y, q.y + q.h); if ((x - nx) ** 2 + (y - ny) ** 2 < r * r) return true; }
    return false;
  }

  /** (x,y)가 들어 있는 건물 (없으면 null) */
  function buildingAt(s, x, y, r) {
    r = r || 0;
    for (const b of s.buildings) if (x > b.x - r && x < b.x + b.w + r && y > b.y - r && y < b.y + b.h + r) return b;
    return null;
  }

  /** 탈출 지점 등을 위해 그 주변 장애물·건물을 통째로 치움 */
  function clearArea(s, x, y, r) {
    const gone = new Set();
    for (const b of s.buildings) if (x + r > b.x && x - r < b.x + b.w && y + r > b.y && y - r < b.y + b.h) gone.add(b.id);
    s.buildings = s.buildings.filter((b) => !gone.has(b.id));
    s.rects = s.rects.filter((q) => {
      if (q.b && gone.has(q.b)) return false;
      const nx = clamp(x, q.x, q.x + q.w), ny = clamp(y, q.y, q.y + q.h);
      return (x - nx) ** 2 + (y - ny) ** 2 >= r * r;
    });
    s.obstacles = s.obstacles.filter((o) => Math.hypot(o.x - x, o.y - y) > o.r + r);
  }

  // ── 좀비 길찾기 (흐름장) ───────────────────────────────
  // 맵을 32px 칸으로 나누고, 플레이어 위치에서부터 "몇 칸 떨어졌는지"를 퍼뜨려 기록.
  // 좀비는 숫자가 작아지는 옆 칸으로 걸어가면 벽을 돌아 문으로 들어오게 됨.
  const NC = 32, MAXD = 110, FAR = 65535;
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function buildNav(s, I) {
    const cols = Math.ceil(C.WORLD_W / NC), rows = Math.ceil(C.WORLD_H / NC), n = cols * rows;
    const blk = new Uint8Array(n);
    for (const r of s.rects) {
      const ax = Math.floor(r.x / NC), bx = Math.floor((r.x + r.w - 0.01) / NC);
      const ay = Math.floor(r.y / NC), by = Math.floor((r.y + r.h - 0.01) / NC);
      for (let y = Math.max(0, ay); y <= Math.min(rows - 1, by); y++) for (let x = Math.max(0, ax); x <= Math.min(cols - 1, bx); x++) blk[x + y * cols] = 1;
    }
    for (const o of s.obstacles) {
      const ax = Math.floor((o.x - o.r) / NC), bx = Math.floor((o.x + o.r) / NC);
      const ay = Math.floor((o.y - o.r) / NC), by = Math.floor((o.y + o.r) / NC);
      for (let y = Math.max(0, ay); y <= Math.min(rows - 1, by); y++)
        for (let x = Math.max(0, ax); x <= Math.min(cols - 1, bx); x++)
          if (Math.hypot((x + 0.5) * NC - o.x, (y + 0.5) * NC - o.y) < o.r + 6) blk[x + y * cols] = 1;
    }
    I.nav = { cols, rows, blk, dist: new Uint16Array(n).fill(FAR), q: new Int32Array(n), tick: -1 };
  }

  /** 매 틱 호출: 12틱(0.2초)마다 길 지도를 새로 계산 */
  function updateFlow(s) {
    const N = index(s).nav;
    if (N.tick >= 0 && N.s === s && s.tick % 12 !== 0) return;
    N.s = s; N.tick = s.tick;
    const { cols, rows, blk, dist, q } = N;
    dist.fill(FAR);
    let head = 0, tail = 0;
    for (const id in s.players) {
      const p = s.players[id];
      if (!p.alive) continue;
      const c = clamp(Math.floor(p.x / NC), 0, cols - 1) + clamp(Math.floor(p.y / NC), 0, rows - 1) * cols;
      if (dist[c] !== 0) { dist[c] = 0; q[tail++] = c; }
    }
    while (head < tail) {
      const c = q[head++], d = dist[c];
      if (d >= MAXD) continue;
      const cx = c % cols, cy = (c / cols) | 0;
      for (let k = 0; k < 8; k++) {
        const nx = cx + DIRS[k][0], ny = cy + DIRS[k][1];
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const nIdx = nx + ny * cols;
        if (blk[nIdx] || dist[nIdx] !== FAR) continue;
        if (k >= 4 && (blk[nx + cy * cols] || blk[cx + ny * cols])) continue; // 벽 모서리 대각선 통과 금지
        dist[nIdx] = d + 1;
        q[tail++] = nIdx;
      }
    }
  }

  /**
   * 좀비 e가 플레이어 p에게 가려면 어디로 걸어야 하는지.
   * 반환: { x, y, direct } — direct=true면 벽 없이 곧장 보이는 상태
   */
  function steer(s, e, p) {
    const N = index(s).nav;
    const { cols, rows, blk, dist } = N;
    const cx = clamp(Math.floor(e.x / NC), 0, cols - 1), cy = clamp(Math.floor(e.y / NC), 0, rows - 1);
    const c = cx + cy * cols;
    const cheb = Math.max(Math.abs(Math.floor(p.x / NC) - cx), Math.abs(Math.floor(p.y / NC) - cy));
    const dc = dist[c];
    if (!blk[c] && (dc === FAR || dc <= cheb + 1)) return { x: p.x, y: p.y, direct: true };
    let best = blk[c] ? FAR : dc, bi = -1;
    for (let k = 0; k < 8; k++) {
      const nx = cx + DIRS[k][0], ny = cy + DIRS[k][1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const nIdx = nx + ny * cols;
      if (blk[nIdx] || dist[nIdx] >= best) continue;
      if (!blk[c] && k >= 4 && (blk[nx + cy * cols] || blk[cx + ny * cols])) continue;
      best = dist[nIdx]; bi = nIdx;
    }
    if (bi < 0) return { x: p.x, y: p.y, direct: !blk[c] };
    return { x: ((bi % cols) + 0.5) * NC, y: (((bi / cols) | 0) + 0.5) * NC, direct: false };
  }

  return { generate, pushOut, blocked, buildingAt, clearArea, updateFlow, steer, index };
})();

if (typeof module !== "undefined") module.exports = EFD;
