/* =====================================================================
 * world.js — 맵(도시) 만들기, 벽 충돌, 층/계단, 부서지는 사물, 좀비 길찾기
 * ---------------------------------------------------------------------
 *  - generate : seed로 도로·집·마트·상가·주유소와 그 안의 가구를 만듭니다.
 *               같은 seed면 항상 같은 맵 → 멀티플레이 땐 seed만 보내면 됨
 *  - pushOut  : 캐릭터가 벽/가구 안으로 못 들어가게 밀어냄 (같은 층끼리만)
 *  - stairs   : 계단 끝에 닿으면 위/아래 층으로 이동
 *  - steer    : 좀비가 벽을 돌아 문과 계단으로 따라오도록 길 안내
 *
 *  맵 데이터 (모두 state 안, JSON 가능):
 *   s.roads 도로   s.blocks 구역   s.buildings 건물(floors = 층 수)
 *   s.rects 벽·가구 (fl = 층, hp가 있으면 부서짐, dead = 부서짐)
 *   s.stairs 계단 (fl 층 ↔ fl+1 층)   s.decos 깔개 같은 장식
 *   s.obstacles 바위·폐차 (원형, 1층만)   s.lots 주차장   s.canopies 주유소 지붕
 *  층 번호: 0 = 1층, 1 = 2층, 2 = 3층
 * ===================================================================== */
var EFD = (globalThis.EFD = globalThis.EFD || {});

EFD.World = (function () {
  const C = EFD.CONFIG;
  const TW = C.TOWN;
  const OBJ = C.OBJECTS;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  const grow = (r, m) => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });

  const SHOP_NAMES = ["편의점", "약국", "철물점", "분식집", "세탁소", "PC방", "총포사", "전당포", "카페", "미용실", "부동산", "정육점", "꽃집", "빵집",
    "안경점", "서점", "문구점", "치킨집", "국밥집", "노래방", "수리점", "옷가게", "신발가게", "휴대폰 가게", "사진관", "열쇠점", "중국집", "피자가게", "헬스장"];
  const SHOP_TYPE = {
    편의점: "conv", 약국: "store", 철물점: "hardware", 분식집: "food", 세탁소: "laundry", PC방: "pc", 총포사: "gun", 전당포: "store", 카페: "cafe",
    미용실: "salon", 부동산: "office", 정육점: "meat", 꽃집: "flower", 빵집: "bakery", 안경점: "store", 서점: "books", 문구점: "store", 치킨집: "food",
    국밥집: "food", 노래방: "karaoke", 수리점: "hardware", 옷가게: "clothes", 신발가게: "store", "휴대폰 가게": "store", 사진관: "office", 열쇠점: "hardware",
    중국집: "food", 피자가게: "food", 헬스장: "gym",
  };
  const MART_NAMES = ["오아시스 마트", "사막 마트", "24시 할인마트", "모래골 마트", "선인장 마트"];

  // ── 방·가게 종류별 가구 목록 ─────────────────────────────
  //  W(종류, 벽을 따라 길이, 벽에서 깊이, 최소 개수, 최대 개수) : 벽에 붙이는 물건
  //  M(종류, 가로, 세로, 최소, 최대)                         : 방 가운데 놓는 물건
  //  D(식탁 가로, 세로, 의자 수, 최소, 최대)                  : 식탁 + 의자 세트
  //  RUG                                                       : 깔개 (밟고 지나감)
  const W = (k, a, d, mn = 1, mx = mn) => ({ t: "w", k, a, d, mn, mx });
  const M = (k, w, h, mn = 1, mx = mn) => ({ t: "m", k, w, h, mn, mx });
  const D = (w, h, ch, mn = 1, mx = mn) => ({ t: "d", w, h, ch, mn, mx });
  const RUG = { t: "rug", mn: 1, mx: 1 };
  const ROOM = {
    // 주택
    living: [W("sofa", 96, 36), W("tv", 64, 18), W("bookshelf", 66, 22, 0, 1), W("armchair", 36, 36, 0, 2), W("plant", 22, 22, 1, 2), M("coffee", 54, 30), RUG],
    kitchen: [W("sink", 84, 26), W("stove", 36, 28), W("fridge", 38, 34), W("cupboard", 58, 20, 0, 1), W("gas", 18, 18), D(60, 40, 4)],
    bedroom: [W("bed", 58, 88), W("wardrobe", 72, 28), W("nightstand", 22, 22, 1, 2), W("desk", 60, 30, 0, 1), W("plant", 22, 22, 0, 1), RUG],
    bathroom: [W("bathtub", 74, 38), W("toilet", 24, 28), W("basin", 32, 24)],
    study: [W("bookshelf", 66, 22, 2, 3), W("desk", 64, 32), W("armchair", 36, 36, 0, 1), W("plant", 22, 22, 0, 1), RUG],
    storage: [W("crate", 34, 34, 2, 4), W("wardrobe", 72, 28, 0, 1), W("barrel", 26, 26, 0, 1), W("shelf", 66, 22, 0, 1)],
    // 가게
    conv: [W("fridge", 38, 34, 1, 2), W("shelf", 62, 22, 1, 2), W("counter", 58, 26)],
    store: [W("shelf", 62, 22, 1, 3), W("counter", 58, 26), W("plant", 22, 22, 0, 1)],
    food: [W("sink", 66, 26), W("stove", 34, 28), W("fridge", 38, 34), W("shelf", 62, 22, 0, 1), W("gas", 18, 18), D(40, 40, 2, 2, 4)],
    cafe: [W("counter", 58, 26), W("machine", 30, 24), W("fridge", 38, 34, 0, 1), D(36, 36, 2, 2, 3), W("plant", 22, 22, 0, 1)],
    laundry: [W("washer", 32, 32, 2, 4), W("rack", 60, 16, 1, 2), W("counter", 58, 26, 0, 1)],
    clothes: [W("rack", 60, 16, 2, 4), W("mirror", 50, 18, 0, 1), W("counter", 58, 26)],
    pc: [W("pc", 60, 28, 3, 5)],
    gun: [W("gunrack", 62, 16, 2, 3), W("counter", 58, 26), W("crate", 34, 34, 1, 2)],
    salon: [W("mirror", 66, 20, 1, 2), W("chair", 22, 22, 2, 3), W("counter", 58, 26, 0, 1)],
    office: [W("desk", 62, 32, 1, 2), W("sofa", 90, 34, 0, 1), W("bookshelf", 62, 22, 0, 1), W("plant", 22, 22)],
    meat: [W("fridge", 38, 34, 2, 3), W("counter", 58, 26), W("sink", 66, 26, 0, 1)],
    flower: [W("plant", 22, 22, 4, 7), W("counter", 58, 26, 0, 1)],
    bakery: [W("oven", 40, 32), W("shelf", 62, 22, 1, 2), W("counter", 58, 26)],
    books: [W("bookshelf", 62, 22, 3, 5), W("counter", 58, 26, 0, 1)],
    hardware: [W("workbench", 70, 28), W("shelf", 62, 22, 1, 2), W("crate", 34, 34, 1, 3)],
    karaoke: [W("sofa", 90, 34), W("tv", 60, 18), M("coffee", 50, 28)],
    gym: [M("gym", 34, 62, 1, 3), W("mirror", 66, 20, 0, 1)],
    martx: [M("cart", 30, 44, 2, 4), W("crate", 34, 34, 2, 5), W("barrel", 26, 26, 0, 1)],
  };
  const FIXED = { wall: 1, rail: 1, ruin: 1 }; // 길이 막혀도 치우면 안 되는 것

  // ── 맵 만들기 ─────────────────────────────────────────
  function generate(s, rnd) {
    const R = (a, b) => a + (b - a) * rnd(s);
    const RI = (a, b) => a + Math.floor(rnd(s) * (b - a + 1));
    const pick = (arr) => arr[Math.floor(rnd(s) * arr.length)];
    const wpick = (obj) => {
      let tot = 0;
      for (const k in obj) tot += obj[k];
      let r = rnd(s) * tot;
      for (const k in obj) { r -= obj[k]; if (r <= 0) return k; }
      return Object.keys(obj)[0];
    };
    s.roads = []; s.blocks = []; s.buildings = []; s.rects = []; s.obstacles = []; s.lots = []; s.canopies = []; s.stairs = []; s.decos = [];
    let rid = 0;

    const { x0, y0, step, n, roadW, side } = TW;
    const x1 = x0 + step * (n - 1), y1 = y0 + step * (n - 1);
    const mid = Math.floor(n / 2);

    for (let i = 0; i < n; i++) {
      const p = x0 + i * step, full = i === mid;
      s.roads.push({ x: p - roadW / 2, y: full ? 0 : y0 - roadW / 2, w: roadW, h: full ? C.WORLD_H : y1 - y0 + roadW, v: 1, main: full });
      s.roads.push({ x: full ? 0 : x0 - roadW / 2, y: p - roadW / 2, w: full ? C.WORLD_W : x1 - x0 + roadW, h: roadW, v: 0, main: full });
    }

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
    const rect = (x, y, w, h, k, b, fl) => {
      if (w <= 0.5 || h <= 0.5) return null;
      const q = { id: ++rid, x, y, w, h, k, b: b || 0, fl: fl || 0 };
      const o = OBJ[k];
      if (o && o.hp) { q.hp = o.hp; q.mhp = o.hp; }
      s.rects.push(q);
      return q;
    };
    const wallH = (a, e, y, t, gaps, id, k, fl) => {
      let cur = a;
      gaps.slice().sort((p, q) => p[0] - q[0]).forEach((g) => { if (g[0] > cur) rect(cur, y, g[0] - cur, t, k || "wall", id, fl); cur = Math.max(cur, g[1]); });
      if (cur < e) rect(cur, y, e - cur, t, k || "wall", id, fl);
    };
    const wallV = (x, a, e, t, gaps, id, k, fl) => {
      let cur = a;
      gaps.slice().sort((p, q) => p[0] - q[0]).forEach((g) => { if (g[0] > cur) rect(x, cur, t, g[0] - cur, k || "wall", id, fl); cur = Math.max(cur, g[1]); });
      if (cur < e) rect(x, cur, t, e - cur, k || "wall", id, fl);
    };
    const opp = { n: "s", s: "n", e: "w", w: "e" };

    /** 건물 외벽 (1층에만 문). 반환값에 문 앞 비워둘 자리(zones)와 문 안쪽 지점(keys) */
    const building = (x, y, w, h, kind, name, doors, floors) => {
      const t = TW.wall, id = s.buildings.length + 1;
      floors = floors || 1;
      const rec = { id, x, y, w, h, kind, name, floors };
      s.buildings.push(rec);
      const g = { n: [], s: [], e: [], w: [] }, zones = [], keys = [];
      for (const d of doors) {
        const dw = d.w || TW.door;
        if (d.side === "n" || d.side === "s") {
          const cc = clamp(x + d.at * w, x + t + dw / 2, x + w - t - dw / 2);
          g[d.side].push([cc - dw / 2, cc + dw / 2]);
          zones.push({ x: cc - dw / 2 - 8, y: d.side === "n" ? y + t : y + h - t - 56, w: dw + 16, h: 56 });
          keys.push({ x: cc, y: d.side === "n" ? y + t + 18 : y + h - t - 18 });
        } else {
          const cc = clamp(y + d.at * h, y + t + dw / 2, y + h - t - dw / 2);
          g[d.side].push([cc - dw / 2, cc + dw / 2]);
          zones.push({ x: d.side === "w" ? x + t : x + w - t - 56, y: cc - dw / 2 - 8, w: 56, h: dw + 16 });
          keys.push({ x: d.side === "w" ? x + t + 18 : x + w - t - 18, y: cc });
        }
      }
      for (let f = 0; f < floors; f++) {
        const gg = f === 0 ? g : { n: [], s: [], e: [], w: [] };
        wallH(x, x + w, y, t, gg.n, id, "wall", f);
        wallH(x, x + w, y + h - t, t, gg.s, id, "wall", f);
        wallV(x, y + t, y + h - t, t, gg.w, id, "wall", f);
        wallV(x + w - t, y + t, y + h - t, t, gg.e, id, "wall", f);
      }
      rec.zones = zones; rec.keys = keys;
      return rec;
    };

    const wreck = (x, y, rot) => {
      for (const o of s.obstacles) if (Math.hypot(o.x - x, o.y - y) < o.r + 50) return;
      s.obstacles.push({ x, y, r: R(30, 38), k: "wreck", rot: rot === undefined ? rnd(s) * 6.28 : rot });
    };
    // 바깥에 놓는 작은 물건 (다른 것과 겹치면 건너뜀)
    const prop = (k, x, y, w, h) => {
      const q = { x, y, w, h };
      for (const o of s.obstacles) if (Math.hypot(o.x - (x + w / 2), o.y - (y + h / 2)) < o.r + 30) return;
      for (const r of s.rects) if (!r.fl && overlap(grow(r, 24), q)) return;
      for (const b of s.buildings) if (overlap(grow(b, 30), q)) return;
      rect(x, y, w, h, k, 0, 0);
    };

    const pools = {};
    const uniq = (list) => {
      const key = list[0];
      if (!pools[key] || !pools[key].left.length) pools[key] = { left: list.slice(), round: pools[key] ? pools[key].round + 1 : 1 };
      const P = pools[key], nm = P.left.splice(Math.floor(rnd(s) * P.left.length), 1)[0];
      return P.round > 1 ? `${nm} ${P.round}호점` : nm;
    };

    // ── 가구 배치 ──
    function furnish(room, list, id, fl, avoid, placed) {
      const ORD = { d: 0, m: 1, w: 2, rug: 3 }; // 식탁·가운데 물건을 먼저 놓고 벽 쪽은 남은 자리에
      for (const spec of list.slice().sort((a, b) => ORD[a.t] - ORD[b.t])) {
        const cnt = RI(spec.mn, spec.mx);
        for (let i = 0; i < cnt; i++) {
          if (spec.t === "rug") {
            if (room.w < 120 || room.h < 120) break;
            const rw = room.w * R(0.4, 0.55), rh = room.h * R(0.35, 0.5);
            s.decos.push({ k: "rug", x: room.x + (room.w - rw) / 2, y: room.y + (room.h - rh) / 2, w: rw, h: rh, fl, b: id, c: RI(0, 3) });
            break;
          }
          for (let tries = 0; tries < 24; tries++) {
            let cand = null, margin = 2;
            if (spec.t === "w") {
              const sd = pick(["n", "s", "w", "e"]);
              if (sd === "n" || sd === "s") {
                if (spec.a > room.w - 4 || spec.d > room.h - 50) continue;
                cand = [{ x: room.x + R(2, room.w - spec.a - 2), y: sd === "n" ? room.y : room.y + room.h - spec.d, w: spec.a, h: spec.d, k: spec.k }];
              } else {
                if (spec.a > room.h - 4 || spec.d > room.w - 50) continue;
                cand = [{ x: sd === "w" ? room.x : room.x + room.w - spec.d, y: room.y + R(2, room.h - spec.a - 2), w: spec.d, h: spec.a, k: spec.k }];
              }
            } else if (spec.t === "m") {
              if (room.w < spec.w + 100 || room.h < spec.h + 100) break;
              cand = [{ x: room.x + R(50, room.w - spec.w - 50), y: room.y + R(50, room.h - spec.h - 50), w: spec.w, h: spec.h, k: spec.k }];
              margin = 34;
            } else if (spec.t === "d") {
              // 식탁 + 의자. 방이 좁으면 세로로 돌리거나 의자를 2개로 줄임
              const cs = 18, gap = 4, e = cs + gap, pad = 20;
              let opts = [];
              const v0 = rnd(s) < 0.5;
              for (const sc of [1, 0.72]) for (const vert of [v0, !v0]) for (const ch of spec.ch >= 4 ? [4, 2] : [2]) {
                if (opts.length) break;
                const tw = Math.round((vert ? spec.h : spec.w) * sc), th = Math.round((vert ? spec.w : spec.h) * sc);
                const ex = vert ? (ch >= 4 ? e : 0) : e, ey = vert ? e : (ch >= 4 ? e : 0);
                if (room.w >= tw + 2 * ex + 2 * pad && room.h >= th + 2 * ey + 2 * pad) opts = [vert, ch, tw, th, ex, ey];
              }
              if (!opts.length) break;
              const [vert, ch, tw, th, ex, ey] = opts;
              const tx = room.x + R(pad + ex, room.w - tw - pad - ex), ty = room.y + R(pad + ey, room.h - th - pad - ey);
              const C2 = (x, y) => ({ x, y, w: cs, h: cs, k: "chair" });
              cand = [{ x: tx, y: ty, w: tw, h: th, k: "table" }];
              const side = [C2(tx - e, ty + th / 2 - cs / 2), C2(tx + tw + gap, ty + th / 2 - cs / 2)];
              const ends = [C2(tx + tw / 2 - cs / 2, ty - e), C2(tx + tw / 2 - cs / 2, ty + th + gap)];
              cand.push(...(vert ? ends : side));
              if (ch >= 4) cand.push(...(vert ? side : ends));
              margin = 20;
            }
            if (!cand) continue;
            const ok = cand.every((q) => !avoid.some((z) => overlap(z, q)) && !placed.some((p) => overlap(grow(p, margin), q)));
            if (!ok) continue;
            for (const q of cand) { placed.push(q); rect(q.x, q.y, q.w, q.h, q.k, id, fl); }
            break;
          }
        }
      }
    }

    // 문·계단까지 실제로 걸어갈 수 있는지 확인. 막혔으면 가구를 하나씩 치움
    function ensureWalkable(bld, fl, keys) {
      for (let attempt = 0; attempt < 40; attempt++) {
        if (walkable(bld, fl, keys)) return;
        const furn = s.rects.filter((q) => q.b === bld.id && q.fl === fl && !FIXED[q.k]);
        if (!furn.length) return;
        const q = pick(furn);
        s.rects.splice(s.rects.indexOf(q), 1);
        // 식탁을 치우면 그 둘레 의자도 같이 치움
        if (q.k === "table") for (const c of furn) if (c.k === "chair" && overlap(grow(q, 8), c)) { const i = s.rects.indexOf(c); if (i >= 0) s.rects.splice(i, 1); }
      }
    }
    function walkable(bld, fl, keys) {
      if (keys.length < 2) return true;
      const g = 10, cols = Math.ceil(bld.w / g), rows = Math.ceil(bld.h / g);
      const blk = new Uint8Array(cols * rows);
      for (const q of s.rects) {
        if (q.b !== bld.id || q.fl !== fl) continue;
        const m = 13;
        const ax = Math.max(0, Math.floor((q.x - m - bld.x) / g)), bx = Math.min(cols - 1, Math.floor((q.x + q.w + m - bld.x) / g));
        const ay = Math.max(0, Math.floor((q.y - m - bld.y) / g)), by = Math.min(rows - 1, Math.floor((q.y + q.h + m - bld.y) / g));
        for (let y = ay; y <= by; y++)
          for (let x = ax; x <= bx; x++) {
            const cx = bld.x + (x + 0.5) * g, cy = bld.y + (y + 0.5) * g;
            if (cx > q.x - m && cx < q.x + q.w + m && cy > q.y - m && cy < q.y + q.h + m) blk[x + y * cols] = 1;
          }
      }
      const cellOf = (p) => {
        const x = clamp(Math.floor((p.x - bld.x) / g), 0, cols - 1), y = clamp(Math.floor((p.y - bld.y) / g), 0, rows - 1);
        for (let r = 0; r <= 2; r++)
          for (let dy = -r; dy <= r; dy++)
            for (let dx = -r; dx <= r; dx++) {
              const nx = x + dx, ny = y + dy;
              if (nx >= 0 && ny >= 0 && nx < cols && ny < rows && !blk[nx + ny * cols]) return nx + ny * cols;
            }
        return -1;
      };
      const ks = keys.map(cellOf);
      if (ks.some((k) => k < 0)) return false;
      const seen = new Uint8Array(cols * rows), q = [ks[0]];
      seen[ks[0]] = 1;
      while (q.length) {
        const cc = q.pop(), x = cc % cols, y = (cc / cols) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const ni = nx + ny * cols;
          if (blk[ni] || seen[ni]) continue;
          seen[ni] = 1; q.push(ni);
        }
      }
      return ks.every((k) => seen[k]);
    }

    // 방 나누기 (공간을 반복해서 둘로 쪼갬, 나눈 벽마다 문 하나)
    function splitRooms(area, avoid, id, fl, rooms, doorZones, keys, depth) {
      const MIN = C.HOUSE.minRoom, IW = 10;
      const canV = area.w >= 2 * MIN + IW, canH = area.h >= 2 * MIN + IW;
      const big = area.w * area.h > 210 * 180;
      if ((!canV && !canH) || depth > 4 || (!big && rnd(s) < 0.65)) { rooms.push(area); return; }
      const vert = canV && (!canH || area.w > area.h * R(0.8, 1.2));
      for (let tries = 0; tries < 14; tries++) {
        let line, gc, dz;
        if (vert) {
          const pos = area.x + R(MIN, area.w - MIN - IW);
          line = { x: pos, y: area.y, w: IW, h: area.h };
          gc = area.y + R(46, area.h - 46);
          dz = { x: pos - 46, y: gc - 40, w: IW + 92, h: 80 };
        } else {
          const pos = area.y + R(MIN, area.h - MIN - IW);
          line = { x: area.x, y: pos, w: area.w, h: IW };
          gc = area.x + R(46, area.w - 46);
          dz = { x: gc - 40, y: pos - 46, w: 80, h: IW + 92 };
        }
        if (avoid.some((z) => overlap(z, line))) continue;
        if (vert) {
          wallV(line.x, area.y, area.y + area.h, IW, [[gc - 32, gc + 32]], id, "wall", fl);
          keys.push({ x: line.x + IW / 2, y: gc });
        } else {
          wallH(area.x, area.x + area.w, line.y, IW, [[gc - 32, gc + 32]], id, "wall", fl);
          keys.push({ x: gc, y: line.y + IW / 2 });
        }
        doorZones.push(dz);
        const av2 = avoid.concat([dz]);
        const A = vert ? { x: area.x, y: area.y, w: line.x - area.x, h: area.h } : { x: area.x, y: area.y, w: area.w, h: line.y - area.y };
        const B = vert ? { x: line.x + IW, y: area.y, w: area.x + area.w - line.x - IW, h: area.h } : { x: area.x, y: line.y + IW, w: area.w, h: area.y + area.h - line.y - IW };
        splitRooms(A, av2, id, fl, rooms, doorZones, keys, depth + 1);
        splitRooms(B, av2, id, fl, rooms, doorZones, keys, depth + 1);
        return;
      }
      rooms.push(area);
    }

    // ── 집 한 채 (방 여러 개, 층과 계단) ──
    function makeHouse(x, y, w, h, doorSide) {
      const t = TW.wall, id = s.buildings.length + 1;
      const fc = C.HOUSE.floorChance;
      const rf = rnd(s);
      let floors = rf < fc[0] ? 1 : rf < fc[0] + fc[1] ? 2 : 3;
      const inner = { x: x + t, y: y + t, w: w - 2 * t, h: h - 2 * t };
      const doors = [{ side: doorSide, at: R(0.35, 0.65) }];
      if (rnd(s) < 0.5) doors.push({ side: opp[doorSide], at: R(0.3, 0.7), w: 64 });

      // 문 앞 자리를 미리 계산 (계단이 문을 막지 않도록)
      const preZones = doors.map((d) => {
        const dw = d.w || TW.door;
        if (d.side === "n" || d.side === "s") { const cc = clamp(x + d.at * w, x + t + dw / 2, x + w - t - dw / 2); return { x: cc - dw / 2 - 8, y: d.side === "n" ? y + t : y + h - t - 56, w: dw + 16, h: 56 }; }
        const cc = clamp(y + d.at * h, y + t + dw / 2, y + h - t - dw / 2);
        return { x: d.side === "w" ? x + t : x + w - t - 56, y: cc - dw / 2 - 8, w: 56, h: dw + 16 };
      });

      // 계단: 바깥벽을 따라 세로로, 북쪽으로 올라감
      const SW = 56, SL = 112;
      const stairs = [];
      let sd = doorSide === "w" || doorSide === "e" ? opp[doorSide] : rnd(s) < 0.5 ? "w" : "e";
      for (let k = 0; k < floors - 1; k++) {
        let st = null;
        for (let tries = 0; tries < 20 && !st; tries++) {
          const sx = sd === "w" ? inner.x : inner.x + inner.w - SW;
          const lo = inner.y + 66, hi = inner.y + inner.h - 66 - SL;
          if (hi <= lo) break;
          const sy = R(lo, hi);
          const res = { x: sd === "w" ? sx : sx - 20, y: sy - 64, w: SW + 20, h: SL + 128 };
          if (k === 0 && preZones.some((z) => overlap(z, res))) continue;
          if (stairs.some((o) => overlap(o.res, res))) continue;
          st = { x: sx, y: sy, w: SW, h: SL, fl: k, b: id, side: sd, res };
        }
        if (!st) { floors = k + 1; break; }
        stairs.push(st);
        sd = opp[sd];
      }

      const name = floors === 1 ? "단층 주택" : floors === 2 ? "2층 주택" : "3층 빌라";
      const B = building(x, y, w, h, "house", name, doors, floors);
      for (const st of stairs) {
        s.stairs.push({ x: st.x, y: st.y, w: st.w, h: st.h, fl: st.fl, b: id, side: st.side });
        const rx = st.side === "w" ? st.x + st.w - 8 : st.x;
        // 아래층: 안쪽 난간 + 북쪽 막힘 / 위층: 안쪽 난간 + 남쪽 막힘 (구멍)
        rect(rx, st.y, 8, st.h, "rail", id, st.fl);
        rect(st.x, st.y - 8, st.w, 8, "rail", id, st.fl);
        rect(rx, st.y, 8, st.h, "rail", id, st.fl + 1);
        rect(st.x, st.y + st.h, st.w, 8, "rail", id, st.fl + 1);
      }

      for (let f = 0; f < floors; f++) {
        const avoid = [];
        const keys = [];
        if (f === 0) { avoid.push(...B.zones); keys.push(...B.keys); }
        for (const st of stairs) {
          const cx = st.x + st.w / 2;
          if (st.fl === f) { avoid.push(st.res); keys.push({ x: cx, y: st.y + st.h - 14 }, { x: cx, y: st.y + st.h + 34 }); }
          if (st.fl + 1 === f) { avoid.push(st.res); keys.push({ x: cx, y: st.y + 22 }, { x: cx, y: st.y - 34 }); }
        }
        const rooms = [], dz = [];
        splitRooms(inner, avoid.slice(), id, f, rooms, dz, keys, 0);
        const zonesAll = avoid.concat(dz);
        // 방 종류 정하기
        const byArea = rooms.slice().sort((a, b) => b.w * b.h - a.w * a.h);
        const type = new Map();
        if (f === 0) {
          const front = byArea.find((r) => B.zones.some((z) => overlap(grow(r, 4), z))) || byArea[0];
          type.set(front, "living");
          const rest = byArea.filter((r) => r !== front);
          if (rest.length) type.set(rest[0], "kitchen");
          if (rest.length >= 3) type.set(rest[rest.length - 1], "bathroom");
          rest.forEach((r) => { if (!type.has(r)) type.set(r, rnd(s) < 0.75 ? "bedroom" : "study"); });
        } else {
          if (byArea.length >= 3 || (byArea.length === 2 && rnd(s) < 0.5)) type.set(byArea[byArea.length - 1], "bathroom");
          byArea.forEach((r) => { if (!type.has(r)) type.set(r, rnd(s) < 0.65 ? "bedroom" : rnd(s) < 0.5 ? "study" : "storage"); });
        }
        if (rooms.length === 1) type.set(rooms[0], f === 0 ? "living" : "bedroom");
        const placed = [];
        for (const r of rooms) furnish(r, ROOM[type.get(r)], id, f, zonesAll, placed);
        ensureWalkable(B, f, keys);
      }
      return B;
    }

    // ── 구역별 ──
    const builders = {
      houses(b) {
        b.ground = "yard";
        if (rnd(s) < 0.5) {
          // 집 두 채 (좌우)
          for (const half of [0, 1]) {
            const hw = R(215, 240), hh = R(410, 480);
            const hx = b.x + half * (b.w / 2) + R(10, b.w / 2 - hw - 10), hy = b.y + R(12, b.h - hh - 12);
            const ds = rnd(s) < 0.6 ? (half ? "e" : "w") : rnd(s) < 0.5 ? "n" : "s";
            makeHouse(hx, hy, hw, hh, ds);
          }
        } else {
          // 큰 집 한 채
          const hw = R(390, 470), hh = R(330, 420);
          const hx = b.x + R(15, b.w - hw - 15), hy = b.y + R(15, b.h - hh - 15);
          makeHouse(hx, hy, hw, hh, pick(["n", "s", "w", "e"]));
        }
        if (rnd(s) < 0.5) prop("trash", b.x + R(10, b.w - 30), b.y + (rnd(s) < 0.5 ? 4 : b.h - 26), 22, 22);
        if (rnd(s) < 0.25) wreck(b.x + R(40, b.w - 40), b.y + (rnd(s) < 0.5 ? 30 : b.h - 30));
      },
      mart(b) {
        b.ground = "concrete";
        const w = b.w - 60, h = R(330, 360), t = TW.wall;
        const top = rnd(s) < 0.5;
        const bx = b.x + 30, by = top ? b.y + 15 : b.y + b.h - 15 - h;
        const front = top ? "s" : "n";
        const B = building(bx, by, w, h, "mart", uniq(MART_NAMES), [
          { side: front, at: 0.5, w: 120 }, { side: opp[front], at: 0.85 }, { side: "w", at: 0.5 }, { side: "e", at: 0.62 },
        ]);
        const id = B.id, placed = [];
        const add = (x, y, ww, hh, k) => { placed.push({ x, y, w: ww, h: hh }); rect(x, y, ww, hh, k, id, 0); };
        const iy0 = by + t, iy1 = by + h - t;
        const sy0 = top ? iy0 + 50 : iy0 + 95, sy1 = top ? iy1 - 95 : iy1 - 50;
        for (let k = 0; k < 4; k++) add(bx + t + 70 + k * 78, sy0, 22, sy1 - sy0, "shelf");
        add(bx + w - t - 26, iy0 + 30, 24, (iy1 - iy0) * 0.38, "fridge");
        const cy = top ? iy1 - 62 : iy0 + 38;
        add(bx + w * 0.16, cy, 70, 24, "counter");
        add(bx + w * 0.72, cy, 70, 24, "counter");
        furnish({ x: bx + t, y: iy0, w: w - 2 * t, h: iy1 - iy0 }, ROOM.martx, id, 0, B.zones, placed);
        ensureWalkable(B, 0, B.keys);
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
          for (let u = 0; u < units; ) {
            const nm = uniq(SHOP_NAMES);
            const base = nm.replace(/ \d+호점$/, ""), kind = SHOP_TYPE[base] || "store";
            // 식당·카페·헬스장은 손님 자리가 필요해서 두 칸을 씀
            const span = (kind === "food" || kind === "cafe" || kind === "gym" || kind === "karaoke") && u < units - 1 ? 2 : 1;
            const ux = b.x + 12 + u * uw, w2 = uw * span;
            const doors = [{ side: out, at: span > 1 ? R(0.2, 0.35) : R(0.35, 0.65) }];
            const dine = kind === "food" || kind === "cafe";
            if (dine ? span > 1 && rnd(s) < 0.35 : rnd(s) < 0.6) doors.push({ side: opp[out], at: span > 1 ? R(0.82, 0.9) : R(0.3, 0.7), w: 64 });
            const B = building(ux, sy, w2, sh, "shop", nm, doors);
            furnish({ x: ux + t, y: sy + t, w: w2 - 2 * t, h: sh - 2 * t }, ROOM[kind], B.id, 0, B.zones, []);
            ensureWalkable(B, 0, B.keys);
            u += span;
          }
        }
        const ly = b.y + 210, lh = b.h - 420;
        if (lh > 60) {
          s.lots.push({ x: b.x + 20, y: ly, w: b.w - 40, h: lh });
          if (rnd(s) < 0.7) wreck(b.x + 80 + rnd(s) * (b.w - 160), ly + lh / 2, R(-0.2, 0.2));
          for (let k = 0; k < 2; k++) if (rnd(s) < 0.6) prop("trash", b.x + R(30, b.w - 50), ly + R(6, lh - 28), 22, 22);
        }
      },
      gas(b) {
        b.ground = "concrete";
        const cx = b.x + 50, cy = b.y + 60, cw = 300, ch = 190;
        s.canopies.push({ x: cx, y: cy, w: cw, h: ch, name: "주유소" });
        for (const px of [0.3, 0.7]) for (const py of [0.3, 0.7]) rect(cx + cw * px - 11, cy + ch * py - 17, 22, 34, "pump", 0, 0);
        const B = building(b.x + b.w - 210, b.y + b.h - 170, 190, 150, "gas", "주유소 매점", [{ side: "n", at: 0.4 }, { side: "w", at: 0.5 }]);
        furnish({ x: B.x + TW.wall, y: B.y + TW.wall, w: B.w - 2 * TW.wall, h: B.h - 2 * TW.wall }, ROOM.conv, B.id, 0, B.zones, []);
        ensureWalkable(B, 0, B.keys);
        if (rnd(s) < 0.8) wreck(cx + cw * 0.5, cy + ch * 0.3, R(-0.2, 0.2));
        // 드럼통 (총에 맞으면 폭발!)
        for (let k = 0; k < 4; k++) prop("barrel", cx + cw + R(14, 60), cy + R(0, ch - 26), 26, 26);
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
        for (let k = 0; k < 3; k++) prop(rnd(s) < 0.5 ? "barrel" : "crate", b.x + R(20, b.w - 50), b.y + R(20, b.h - 50), 28, 28);
      },
      ruins(b) {
        b.ground = "dirt";
        const cnt = 1 + Math.floor(rnd(s) * 2);
        for (let k = 0; k < cnt; k++) {
          const w = R(180, 260), h = R(150, 220), t = TW.wall;
          const x = b.x + R(20, b.w - w - 20), y = b.y + (k ? b.h - h - 20 : 20);
          const gap = () => { const a = R(0.1, 0.6); return [a, a + R(0.2, 0.35)]; };
          const gh = (g) => [[x + g[0] * w, x + g[1] * w]], gv = (g) => [[y + g[0] * h, y + g[1] * h]];
          wallH(x, x + w, y, t, gh(gap()), 0, "ruin", 0);
          wallH(x, x + w, y + h - t, t, rnd(s) < 0.5 ? gh(gap()) : [[x, x + w * 0.5]], 0, "ruin", 0);
          wallV(x, y + t, y + h - t, t, gv(gap()), 0, "ruin", 0);
          if (rnd(s) < 0.6) wallV(x + w - t, y + t, y + h - t, t, gv(gap()), 0, "ruin", 0);
        }
        for (let k = 0; k < 3; k++) {
          const r = R(22, 40), x = b.x + R(r, b.w - r), y = b.y + R(r, b.h - r);
          if (!blockedRaw(s, x, y, r + 10, 0)) s.obstacles.push({ x, y, r, k: "rock", rot: rnd(s) * 6.28 });
        }
        for (let k = 0; k < 5; k++) prop(rnd(s) < 0.6 ? "crate" : "barrel", b.x + R(20, b.w - 50), b.y + R(20, b.h - 50), 30, 30);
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
    if (ix && ix.o === s.obstacles && ix.r === s.rects && ix.st === s.stairs) return ix;
    const cols = Math.ceil(C.WORLD_W / IC), rows = Math.ceil(C.WORLD_H / IC);
    const cells = Array.from({ length: cols * rows }, () => ({ c: [], r: [], st: [] }));
    const put = (ax, ay, bx, by, fn) => {
      const cx0 = clamp(Math.floor(ax / IC), 0, cols - 1), cx1 = clamp(Math.floor(bx / IC), 0, cols - 1);
      const cy0 = clamp(Math.floor(ay / IC), 0, rows - 1), cy1 = clamp(Math.floor(by / IC), 0, rows - 1);
      for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) fn(cells[x + y * cols]);
    };
    s.obstacles.forEach((o) => put(o.x - o.r, o.y - o.r, o.x + o.r, o.y + o.r, (cell) => cell.c.push(o)));
    s.rects.forEach((r) => put(r.x, r.y, r.x + r.w, r.y + r.h, (cell) => cell.r.push(r)));
    (s.stairs || []).forEach((r) => put(r.x, r.y, r.x + r.w, r.y + r.h, (cell) => cell.st.push(r)));
    ix = { o: s.obstacles, r: s.rects, st: s.stairs, cols, rows, cells, nav: null };
    buildNav(s, ix);
    return ix;
  }
  function eachNear(s, x, y, rad, fl, fnC, fnR) {
    const I = index(s);
    const cx0 = clamp(Math.floor((x - rad) / IC), 0, I.cols - 1), cx1 = clamp(Math.floor((x + rad) / IC), 0, I.cols - 1);
    const cy0 = clamp(Math.floor((y - rad) / IC), 0, I.rows - 1), cy1 = clamp(Math.floor((y + rad) / IC), 0, I.rows - 1);
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const cell = I.cells[cx + cy * I.cols];
        if (!fl) for (let i = 0; i < cell.c.length; i++) if (fnC(cell.c[i]) === true) return true;
        for (let i = 0; i < cell.r.length; i++) {
          const q = cell.r[i];
          if (q.dead || (q.fl || 0) !== fl) continue;
          if (fnR(q) === true) return true;
        }
      }
    return false;
  }
  const circleHitsRect = (x, y, r, q) => {
    const nx = clamp(x, q.x, q.x + q.w), ny = clamp(y, q.y, q.y + q.h);
    return (x - nx) ** 2 + (y - ny) ** 2 < r * r;
  };

  /** 원(o.x, o.y, o.r)을 같은 층 장애물 밖으로 밀어냄 */
  function pushOut(s, o) {
    eachNear(s, o.x, o.y, o.r + 2, o.fl || 0,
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
          const l = o.x - r.x, rr = r.x + r.w - o.x, t = o.y - r.y, b = r.y + r.h - o.y, m = Math.min(l, rr, t, b);
          if (m === l) o.x = r.x - o.r; else if (m === rr) o.x = r.x + r.w + o.r; else if (m === t) o.y = r.y - o.r; else o.y = r.y + r.h + o.r;
        }
      });
    o.x = clamp(o.x, o.r, C.WORLD_W - o.r);
    o.y = clamp(o.y, o.r, C.WORLD_H - o.r);
  }

  /** 그 자리(반지름 r, 층 fl)에 장애물이 겹치는지 */
  function blocked(s, x, y, r, fl) {
    return !!hitAt(s, x, y, r, fl);
  }
  /** 겹치는 장애물 하나를 돌려줌 (총알이 무엇에 맞았는지 알기 위해) */
  function hitAt(s, x, y, r, fl) {
    let found = null;
    eachNear(s, x, y, r + 2, fl || 0,
      (ob) => { if ((x - ob.x) ** 2 + (y - ob.y) ** 2 < (ob.r + r) ** 2) { found = ob; return true; } },
      (q) => { if (circleHitsRect(x, y, r, q)) { found = q; return true; } });
    return found;
  }
  /** 범위 안의 (같은 층) 사각 사물마다 fn 호출 — 폭발 피해용 */
  function rectsNear(s, x, y, R, fl, fn) {
    const seen = new Set(), list = [];
    eachNear(s, x, y, R, fl || 0, () => {}, (q) => { if (!seen.has(q) && circleHitsRect(x, y, R, q)) { seen.add(q); list.push(q); } });
    list.forEach(fn);
  }
  function blockedRaw(s, x, y, r, fl) {
    fl = fl || 0;
    if (!fl) for (const ob of s.obstacles) if ((x - ob.x) ** 2 + (y - ob.y) ** 2 < (ob.r + r) ** 2) return true;
    for (const q of s.rects) if (!q.dead && (q.fl || 0) === fl && circleHitsRect(x, y, r, q)) return true;
    return false;
  }

  /** (x,y)가 들어 있는 건물 (없으면 null) */
  function buildingAt(s, x, y, r) {
    r = r || 0;
    for (const b of s.buildings) if (x > b.x - r && x < b.x + b.w + r && y > b.y - r && y < b.y + b.h + r) return b;
    return null;
  }

  /** 계단: 끝에 닿으면 층을 바꿈. 바뀌면 +1(올라감) / -1(내려감) */
  function stairs(s, o) {
    const I = index(s);
    const cx = clamp(Math.floor(o.x / IC), 0, I.cols - 1), cy = clamp(Math.floor(o.y / IC), 0, I.rows - 1);
    const list = I.cells[cx + cy * I.cols].st;
    const f = o.fl || 0;
    for (const st of list) {
      if (o.x < st.x || o.x > st.x + st.w) continue;
      const mx = clamp(o.x, st.x + o.r, st.x + st.w - o.r);
      if (st.fl === f && o.y > st.y && o.y < st.y + o.r + 10) {
        o.fl = f + 1; o.x = mx; o.y = st.y - o.r - 4;
        return 1;
      }
      if (st.fl + 1 === f && o.y < st.y + st.h && o.y > st.y + st.h - o.r - 10) {
        o.fl = st.fl; o.x = mx; o.y = st.y + st.h + o.r + 4;
        return -1;
      }
    }
    return 0;
  }

  /** 부서진 사물: 표시만 하고 길찾기 지도에서 그 자리를 뚫어줌 */
  function destroyRect(s, q) {
    q.dead = true; q.hp = 0;
    const I = index(s), N = I.nav;
    const f = q.fl || 0;
    const ax = Math.max(0, Math.floor((q.x - 8) / NC)), bx = Math.min(N.cols - 1, Math.floor((q.x + q.w + 8) / NC));
    const ay = Math.max(0, Math.floor((q.y - 8) / NC)), by = Math.min(N.rows - 1, Math.floor((q.y + q.h + 8) / NC));
    for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) N.blk[f * N.n + x + y * N.cols] = navBlocked(s, f, (x + 0.5) * NC, (y + 0.5) * NC) ? 1 : 0;
  }

  /** 탈출 지점 등을 위해 그 주변 장애물·건물을 통째로 치움 */
  function clearArea(s, x, y, r) {
    const gone = new Set();
    for (const b of s.buildings) if (x + r > b.x && x - r < b.x + b.w && y + r > b.y && y - r < b.y + b.h) gone.add(b.id);
    s.buildings = s.buildings.filter((b) => !gone.has(b.id));
    s.stairs = s.stairs.filter((st) => !gone.has(st.b));
    s.decos = s.decos.filter((d) => !gone.has(d.b));
    s.rects = s.rects.filter((q) => {
      if (q.b && gone.has(q.b)) return false;
      return !circleHitsRect(x, y, r, q);
    });
    s.obstacles = s.obstacles.filter((o) => Math.hypot(o.x - x, o.y - y) > o.r + r);
  }

  // ── 좀비 길찾기 (흐름장, 층 포함) ──────────────────────────
  // 맵을 24px 칸으로 나누고, 플레이어 위치에서부터 "몇 칸 떨어졌는지"를 퍼뜨려 기록.
  // 계단은 아래층 칸과 위층 칸을 잇는 "다리"로 연결됨.
  const NC = 24, MAXD = 130, FAR = 65535;
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function navBlocked(s, f, cx, cy) {
    if (f > 0) {
      let inside = false;
      for (const b of s.buildings) if (b.floors > f && cx > b.x && cx < b.x + b.w && cy > b.y && cy < b.y + b.h) { inside = true; break; }
      if (!inside) return true;
    }
    const m = 6;
    return eachNear(s, cx, cy, 14, f,
      (o) => (cx - o.x) ** 2 + (cy - o.y) ** 2 < (o.r + m) ** 2,
      (q) => { const k = q.k === "rail" ? 12 : m; return cx > q.x - k && cx < q.x + q.w + k && cy > q.y - k && cy < q.y + q.h + k; });
  }
  function buildNav(s, I) {
    const cols = Math.ceil(C.WORLD_W / NC), rows = Math.ceil(C.WORLD_H / NC), n = cols * rows;
    let F = 1;
    for (const b of s.buildings) F = Math.max(F, b.floors || 1);
    const blk = new Uint8Array(F * n);
    // 2층 이상은 건물 안만 갈 수 있음
    for (let f = 1; f < F; f++) {
      blk.fill(1, f * n, (f + 1) * n);
      for (const b of s.buildings) {
        if ((b.floors || 1) <= f) continue;
        for (let y = Math.floor(b.y / NC); y <= Math.floor((b.y + b.h) / NC); y++)
          for (let x = Math.floor(b.x / NC); x <= Math.floor((b.x + b.w) / NC); x++) {
            const cx = (x + 0.5) * NC, cy = (y + 0.5) * NC;
            if (cx > b.x && cx < b.x + b.w && cy > b.y && cy < b.y + b.h) blk[f * n + x + y * cols] = 0;
          }
      }
    }
    const m = 6;
    for (const q of s.rects) {
      if (q.dead) continue;
      const f = q.fl || 0, m = q.k === "rail" ? 12 : 6; // 얇은 난간은 칸 사이로 새지 않게 넓게
      for (let y = Math.max(0, Math.floor((q.y - m) / NC)); y <= Math.min(rows - 1, Math.floor((q.y + q.h + m) / NC)); y++)
        for (let x = Math.max(0, Math.floor((q.x - m) / NC)); x <= Math.min(cols - 1, Math.floor((q.x + q.w + m) / NC)); x++) {
          const cx = (x + 0.5) * NC, cy = (y + 0.5) * NC;
          if (cx > q.x - m && cx < q.x + q.w + m && cy > q.y - m && cy < q.y + q.h + m) blk[f * n + x + y * cols] = 1;
        }
    }
    for (const o of s.obstacles) {
      for (let y = Math.max(0, Math.floor((o.y - o.r) / NC)); y <= Math.min(rows - 1, Math.floor((o.y + o.r) / NC)); y++)
        for (let x = Math.max(0, Math.floor((o.x - o.r) / NC)); x <= Math.min(cols - 1, Math.floor((o.x + o.r) / NC)); x++)
          if (Math.hypot((x + 0.5) * NC - o.x, (y + 0.5) * NC - o.y) < o.r + m) blk[x + y * cols] = 1;
    }
    // 계단 다리
    const fwd = new Map(), rev = new Map(), hasRev = new Uint8Array(F * n);
    const free = (f, x, y) => {
      const cx = clamp(Math.floor(x / NC), 0, cols - 1), cy = clamp(Math.floor(y / NC), 0, rows - 1);
      for (let r = 0; r <= 1; r++)
        for (let dy = -r; dy <= r; dy++)
          for (let dx = -r; dx <= r; dx++) {
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
            if (!blk[f * n + nx + ny * cols]) return f * n + nx + ny * cols;
          }
      return -1;
    };
    const link = (from, to, tx, ty) => {
      if (from < 0 || to < 0) return;
      fwd.set(from, { to, tx, ty });
      if (!rev.has(to)) rev.set(to, []);
      rev.get(to).push(from);
      hasRev[to] = 1;
    };
    for (const st of s.stairs || []) {
      const cx = st.x + st.w / 2, f = st.fl;
      if (f + 1 >= F) continue;
      link(free(f, cx, st.y + 20), free(f + 1, cx, st.y - 22), cx, st.y + 2);
      link(free(f + 1, cx, st.y + st.h - 20), free(f, cx, st.y + st.h + 22), cx, st.y + st.h - 2);
    }
    I.nav = { cols, rows, n, F, blk, fwd, rev, hasRev, dist: new Uint16Array(F * n).fill(FAR), q: new Int32Array(F * n), tick: -1 };
  }

  /** 매 틱 호출: 12틱(0.2초)마다 길 지도를 새로 계산 */
  function updateFlow(s) {
    const N = index(s).nav;
    if (N.tick >= 0 && N.s === s && s.tick % 12 !== 0) return;
    N.s = s; N.tick = s.tick;
    const { cols, rows, n, blk, dist, q, rev, hasRev } = N;
    dist.fill(FAR);
    let head = 0, tail = 0;
    for (const id in s.players) {
      const p = s.players[id];
      if (!p.alive) continue;
      const c = (p.fl || 0) * n + clamp(Math.floor(p.x / NC), 0, cols - 1) + clamp(Math.floor(p.y / NC), 0, rows - 1) * cols;
      if (dist[c] !== 0) { dist[c] = 0; q[tail++] = c; }
    }
    while (head < tail) {
      const node = q[head++], d = dist[node];
      if (d >= MAXD) continue;
      const f = (node / n) | 0, c = node - f * n, base = f * n;
      const cx = c % cols, cy = (c / cols) | 0;
      for (let k = 0; k < 8; k++) {
        const nx = cx + DIRS[k][0], ny = cy + DIRS[k][1];
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const ni = base + nx + ny * cols;
        if (blk[ni] || dist[ni] !== FAR) continue;
        if (k >= 4 && (blk[base + nx + cy * cols] || blk[base + cx + ny * cols])) continue;
        dist[ni] = d + 1;
        q[tail++] = ni;
      }
      if (hasRev[node]) for (const from of rev.get(node)) if (dist[from] === FAR) { dist[from] = d + 1; q[tail++] = from; }
    }
  }

  /**
   * 좀비 e가 플레이어 p에게 가려면 어디로 걸어야 하는지.
   * 반환: { x, y, direct } — direct=true면 같은 층에서 벽 없이 곧장 보이는 상태
   */
  function steer(s, e, p) {
    const N = index(s).nav;
    const { cols, rows, n, blk, dist, fwd } = N;
    const ef = Math.min(e.fl || 0, N.F - 1), pf = p.fl || 0;
    const cx = clamp(Math.floor(e.x / NC), 0, cols - 1), cy = clamp(Math.floor(e.y / NC), 0, rows - 1);
    const base = ef * n, node = base + cx + cy * cols;
    const cheb = Math.max(Math.abs(Math.floor(p.x / NC) - cx), Math.abs(Math.floor(p.y / NC) - cy));
    const dc = dist[node];
    if (ef === pf && !blk[node] && (dc === FAR || dc <= cheb + 1)) return { x: p.x, y: p.y, direct: true };
    let best = blk[node] ? FAR : dc, tx = 0, ty = 0, found = false;
    for (let k = 0; k < 8; k++) {
      const nx = cx + DIRS[k][0], ny = cy + DIRS[k][1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const ni = base + nx + ny * cols;
      if (blk[ni] || dist[ni] >= best) continue;
      if (!blk[node] && k >= 4 && (blk[base + nx + cy * cols] || blk[base + cx + ny * cols])) continue;
      best = dist[ni]; tx = (nx + 0.5) * NC; ty = (ny + 0.5) * NC; found = true;
    }
    const L = fwd.get(node);
    if (L && dist[L.to] < best) { best = dist[L.to]; tx = L.tx; ty = L.ty; found = true; }
    if (!found) return { x: p.x, y: p.y, direct: ef === pf && !blk[node] };
    return { x: tx, y: ty, direct: false };
  }

  return { generate, pushOut, blocked, hitAt, rectsNear, buildingAt, stairs, destroyRect, clearArea, updateFlow, steer, index };
})();

if (typeof module !== "undefined") module.exports = EFD;
