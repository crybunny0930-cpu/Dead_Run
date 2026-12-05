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

  // ── 돌아간 좌표계(frame) ──
  //  구역마다 살짝 돌아간 좌표계가 있고, 그 안의 사각형들(q.fr = 좌표계 번호)은 "구역 좌표"로 저장됨.
  //  F = { wx, wy(세상 기준점), lx, ly(구역 기준점), a(각도), c, s }
  const toL = (F, x, y) => {
    if (!F) return { x, y };
    const dx = x - F.wx, dy = y - F.wy;
    return { x: F.lx + dx * F.c + dy * F.s, y: F.ly - dx * F.s + dy * F.c };
  };
  const toW = (F, x, y) => {
    if (!F) return { x, y };
    const dx = x - F.lx, dy = y - F.ly;
    return { x: F.wx + dx * F.c - dy * F.s, y: F.wy + dx * F.s + dy * F.c };
  };
  /** 점과 선분 사이 거리 */
  const segDist = (x, y, a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
    const k = clamp(((x - a.x) * dx + (y - a.y) * dy) / l2, 0, 1);
    return Math.hypot(x - a.x - dx * k, y - a.y - dy * k);
  };
  /** 점이 다각형 안인지 */
  const inPoly = (P, x, y) => {
    let c = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const a = P[i], b = P[j];
      if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  };
  /** 맵 경계(절벽) 밖이거나 경계에서 r 안쪽인지 */
  const outside = (s, x, y, r) => {
    const B = s.bound;
    if (!B) return false;
    const dx = x - B.cx, dy = y - B.cy;
    if (dx * dx + dy * dy < (B.rin - r) * (B.rin - r) && B.rin > r) return false; // 가운데 쪽은 빠르게 통과
    if (!inPoly(B.pts, x, y)) return true;
    const P = B.pts;
    for (let i = 0; i < P.length; i++) if (segDist(x, y, P[i], P[(i + 1) % P.length]) < r) return true;
    return false;
  };
  /** 경계 밖으로 나간 원을 안으로 되돌림 */
  const pushIn = (s, o) => {
    const P = s.bound.pts;
    let best = null, bd = 1e9;
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
      const k = clamp(((o.x - a.x) * dx + (o.y - a.y) * dy) / l2, 0, 1), qx = a.x + dx * k, qy = a.y + dy * k;
      const d = Math.hypot(o.x - qx, o.y - qy);
      if (d < bd) { bd = d; best = { x: qx, y: qy }; }
    }
    // 가장 가까운 경계점에서 안쪽(가운데 방향)으로 r만큼
    let nx = s.bound.cx - best.x, ny = s.bound.cy - best.y;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    o.x = best.x + nx * (o.r + 0.5); o.y = best.y + ny * (o.r + 0.5);
  };
  const EDGE = { k: "edge" };
  // 길찾기 격자에서 사각형 둘레를 얼마나 넓게 막을지: 얇은 벽·난간은 기울어지면 24px 칸 사이로 새므로 넓게
  const navM = (q) => (q.k === "rail" || q.k === "wall" || q.k === "ruin" ? 12 : 6);
  const frameOf = (s, q) => (q && q.fr && s.frames ? s.frames[q.fr] : null);
  /** 사각형 q의 세상 좌표 외곽 상자 */
  const worldBox = (s, q) => {
    const F = frameOf(s, q);
    if (!F) return { x: q.x, y: q.y, w: q.w, h: q.h };
    const ps = [toW(F, q.x, q.y), toW(F, q.x + q.w, q.y), toW(F, q.x, q.y + q.h), toW(F, q.x + q.w, q.y + q.h)];
    const x = Math.min(ps[0].x, ps[1].x, ps[2].x, ps[3].x), y = Math.min(ps[0].y, ps[1].y, ps[2].y, ps[3].y);
    return { x, y, w: Math.max(ps[0].x, ps[1].x, ps[2].x, ps[3].x) - x, h: Math.max(ps[0].y, ps[1].y, ps[2].y, ps[3].y) - y };
  };
  /** 세상 좌표 점 (x,y)를 q의 좌표계로 (계산용 임시값 LX, LY에 담음: 매번 객체를 만들지 않게) */
  let LX = 0, LY = 0;
  const loc = (s, q, x, y) => {
    const F = q.fr && s.frames ? s.frames[q.fr] : null;
    if (!F) { LX = x; LY = y; return; }
    const dx = x - F.wx, dy = y - F.wy;
    LX = F.lx + dx * F.c + dy * F.s; LY = F.ly - dx * F.s + dy * F.c;
  };
  /** 세상 좌표 (x,y)가 사각형 q 안인지 (여유 m) */
  const inside = (s, q, x, y, m) => { loc(s, q, x, y); m = m || 0; return LX > q.x - m && LX < q.x + q.w + m && LY > q.y - m && LY < q.y + q.h + m; };
  /** 사각형 q의 가운데 (세상 좌표) */
  const center = (s, q) => toW(frameOf(s, q), q.x + q.w / 2, q.y + q.h / 2);

  // 지하층 번호 (위층 번호와 겹치지 않게 맨 뒤 번호를 씀)
  const BASE = C.HOUSE.floorChance.length;
  const hasFloor = (b, f) => f === 0 || f < (b.floors || 1) || (b.basement !== undefined && b.basement === f);
  const floorName = (b, f) => (f === BASE ? "지하" : `${f + 1}층`);
  const floorHeight = (f) => (f === BASE ? -1 : f);

  /**
   * 계단 기하. 계단 st = {x,y,w,h, fl(출발 층 A), to(도착 층 B), dir}
   *  dir: A층에서 이 방향으로 걸어가 끝에 닿으면 B층으로 감 (n/s/e/w)
   *  B층에서는 반대로 걸어 나와 시작 쪽 끝에 닿으면 A층으로 돌아감
   *  a = 시작 끝(0)에서 먼 끝(L)까지의 거리, c = 가로 방향 좌표
   */
  function geo(st) {
    const v = st.dir === "n" || st.dir === "s";
    const L = v ? st.h : st.w, c0 = v ? st.x : st.y, c1 = v ? st.x + st.w : st.y + st.h;
    const toA = (x, y) => (st.dir === "n" ? st.y + st.h - y : st.dir === "s" ? y - st.y : st.dir === "e" ? x - st.x : st.x + st.w - x);
    const pt = (a, c) => (st.dir === "n" ? { x: c, y: st.y + st.h - a } : st.dir === "s" ? { x: c, y: st.y + a } : st.dir === "e" ? { x: st.x + a, y: c } : { x: st.x + st.w - a, y: c });
    const box = (a0, a1, cc0, cc1) => { const p = pt(a0, cc0), q = pt(a1, cc1); return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) }; };
    return { v, L, c0, c1, cm: (c0 + c1) / 2, toA, pt, box };
  }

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
    cellar: [W("shelf", 66, 22, 1, 2), W("crate", 34, 34, 2, 4), W("barrel", 26, 26, 0, 2), W("workbench", 70, 28, 0, 1), W("washer", 32, 32, 0, 1), W("gas", 18, 18, 0, 1)],
    stock: [W("shelf", 62, 22, 2, 4), W("crate", 34, 34, 3, 6), W("fridge", 38, 34, 0, 2), W("barrel", 26, 26, 0, 2), M("cart", 30, 44, 0, 1)],
    martx: [M("cart", 30, 44, 2, 4), W("crate", 34, 34, 2, 5), W("barrel", 26, 26, 0, 1)],
  };
  const FIXED = { wall: 1, rail: 1, ruin: 1, door: 1 }; // 길이 막혀도 치우면 안 되는 것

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
    let curF = null; // 지금 짓고 있는 구역의 좌표계

    const { step, n, side } = TW;
    const mid = Math.floor(n / 2);
    // 도로 위치: 가운데 큰길은 맵 한가운데 고정, 나머지는 간격을 들쭉날쭉하게
    const lines = (center) => {
      const p = new Array(n);
      p[mid] = center;
      for (let i = mid - 1; i >= 0; i--) p[i] = p[i + 1] - step - R(0, 120);
      for (let i = mid + 1; i < n; i++) p[i] = p[i - 1] + step + R(0, 120);
      return p;
    };
    const xs = lines(C.WORLD_W / 2), ys = lines(C.WORLD_H / 2);
    const widthOf = (i) => (i === mid ? TW.mainW : pick(TW.roadWs));
    const xw = xs.map((_, i) => widthOf(i)), yw = ys.map((_, i) => widthOf(i));
    // 교차로 위치 비틀기:
    //  1) 도시 전체를 가운데를 축으로 소용돌이처럼 돌림 (가운데는 거의 그대로, 바깥으로 갈수록 많이 돎)
    //     → 큰길은 완만하게 휘고, 구역마다 기울기가 달라짐
    //  2) 교차로마다 조금씩 흔들어서 도로가 제각각 비스듬해짐
    const NJ = TW.jitter, cxT = C.WORLD_W / 2, cyT = C.WORLD_H / 2;
    const swirl = (rnd(s) < 0.5 ? -1 : 1) * R(TW.swirl[0], TW.swirl[1]), tilt = R(-TW.tilt, TW.tilt);
    const twist = (x, y) => {
      const dx = x - cxT, dy = y - cyT, r = Math.hypot(dx, dy), a = tilt + swirl * Math.min(1, r / TW.swirlR);
      return { x: cxT + dx * Math.cos(a) - dy * Math.sin(a), y: cyT + dx * Math.sin(a) + dy * Math.cos(a) };
    };
    const node = [];
    for (let i = 0; i < n; i++) {
      node.push([]);
      for (let j = 0; j < n; j++) {
        const onMain = i === mid || j === mid;
        const k = onMain ? 0.35 : 1;
        const p = twist(xs[i], ys[j]);
        node[i].push({ x: p.x + R(-NJ, NJ) * k, y: p.y + R(-NJ, NJ) * k });
      }
    }
    // 도로 포장: 큰길은 아스팔트, 바깥쪽은 흙길이 섞이고, 안쪽은 낡은 길이 섞임
    const style = (i) => {
      if (i === mid) return { st: "asphalt", tone: 0 };
      if ((i === 0 || i === n - 1) && rnd(s) < 0.45) return { st: "dirt", tone: RI(0, 2) };
      return rnd(s) < 0.35 ? { st: "worn", tone: RI(0, 2) } : { st: "asphalt", tone: RI(0, 2) };
    };
    // 일부 도로 구간을 없애서 두 구역을 하나로 합침 (바둑판이 덜 반복되게)
    const cutV = new Set(), cutH = new Set(), used = new Set(); // "i,j"
    const nb = n - 1, c = (nb - 1) / 2;
    for (let tries = 0; tries < 30 && cutV.size + cutH.size < 4; tries++) {
      const vert = rnd(s) < 0.5, i = RI(1, n - 2), j = RI(0, nb - 1);
      if (i === mid) continue;
      // 세로 도로 i의 j번째 구간 → 구역 (i-1,j)+(i,j) / 가로 도로 i의 j번째 구간 → 구역 (j,i-1)+(j,i)
      const A = vert ? `${i - 1},${j}` : `${j},${i - 1}`, B = vert ? `${i},${j}` : `${j},${i}`;
      if (used.has(A) || used.has(B)) continue;
      used.add(A); used.add(B);
      (vert ? cutV : cutH).add(`${i},${j}`);
    }
    // 도시 윤곽: 방향마다 반지름이 다른 다각형. 그 밖의 구역(과 그 구역에만 닿는 도로)은 짓지 않음
    const SP = TW.shapePts, shR = [];
    for (let k = 0; k < SP; k++) shR.push(TW.shapeR * R(TW.shapeMin, 1));
    const shapeAt = (a) => {
      const f = ((a / (Math.PI * 2)) % 1 + 1) % 1 * SP, k0 = Math.floor(f) % SP, k1 = (k0 + 1) % SP, u = f - Math.floor(f);
      return shR[k0] * (1 - u) + shR[k1] * u;
    };
    const keepCell = [];
    for (let i = 0; i < n - 1; i++) {
      keepCell.push([]);
      for (let j = 0; j < n - 1; j++) {
        const q = [node[i][j], node[i + 1][j], node[i][j + 1], node[i + 1][j + 1]];
        const x = (q[0].x + q[1].x + q[2].x + q[3].x) / 4 - cxT, y = (q[0].y + q[1].y + q[2].y + q[3].y) / 4 - cyT;
        const ring = Math.max(Math.abs(i - (n - 2) / 2), Math.abs(j - (n - 2) / 2));
        keepCell[i].push(ring < 1.6 || Math.hypot(x, y) < shapeAt(Math.atan2(y, x)));
      }
    }
    // 합친 구역은 둘 다 남기거나 둘 다 뺌
    const kc = (i, j) => i >= 0 && j >= 0 && i < n - 1 && j < n - 1 && keepCell[i][j];
    for (const key of cutV) { const [i, j] = key.split(",").map(Number); const k = kc(i - 1, j) || kc(i, j); keepCell[i - 1][j] = keepCell[i][j] = k; }
    for (const key of cutH) { const [i, j] = key.split(",").map(Number); const k = kc(j, i - 1) || kc(j, i); keepCell[j][i - 1] = keepCell[j][i] = k; }

    /** 도로 한 토막: 두 교차점 사이를 잇는 비스듬한 띠. e1/e2 = 양 끝을 교차로 안으로 더 늘린 길이 */
    const seg = (p, q, w, v, main, sty, e1, e2) => {
      const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      const ux = dx / len, uy = dy / len;
      const ax = p.x - ux * e1, ay = p.y - uy * e1, bx = q.x + ux * e2, by = q.y + uy * e2;
      const hx = -uy * w / 2, hy = ux * w / 2;
      const xs4 = [ax + hx, ax - hx, bx + hx, bx - hx], ys4 = [ay + hy, ay - hy, by + hy, by - hy];
      const x = Math.min(...xs4), y = Math.min(...ys4);
      s.roads.push({ cx: (ax + bx) / 2, cy: (ay + by) / 2, len: len + e1 + e2, w, a, v, main, ...sty, seed: RI(1, 1e6),
        e1, e2, x, y, bw: Math.max(...xs4) - x, bh: Math.max(...ys4) - y, p1: { x: ax, y: ay }, p2: { x: bx, y: by } });
    };
    for (let i = 0; i < n; i++) {
      const full = i === mid;
      const sv = style(i), sh = style(i);
      // 세로 도로 i: 교차점 (i,j) → (i,j+1)
      for (let j = 0; j < nb; j++) {
        if (cutV.has(`${i},${j}`)) continue;
        if (!full && !kc(i - 1, j) && !kc(i, j)) continue; // 양옆 구역이 다 없으면 도로도 없음
        seg(node[i][j], node[i][j + 1], xw[i], 1, full, sv, yw[j] / 2 + 6, yw[j + 1] / 2 + 6);
      }
      // 가로 도로 i: 교차점 (j,i) → (j+1,i)
      for (let j = 0; j < nb; j++) {
        if (cutH.has(`${i},${j}`)) continue;
        if (!full && !kc(j, i - 1) && !kc(j, i)) continue;
        seg(node[j][i], node[j + 1][i], yw[i], 0, full, sh, xw[j] / 2 + 6, xw[j + 1] / 2 + 6);
      }
      // 큰길은 맵 끝까지
      if (full) {
        const t0 = node[i][0], t1 = node[i][n - 1], l0 = node[0][i], l1 = node[n - 1][i];
        const k0 = s.roads.length;
        seg({ x: t0.x, y: 0 }, t0, xw[i], 1, true, sv, 0, yw[0] / 2);
        seg(t1, { x: t1.x, y: C.WORLD_H }, xw[i], 1, true, sv, yw[n - 1] / 2, 0);
        seg({ x: 0, y: l0.y }, l0, yw[i], 0, true, sh, 0, xw[0] / 2);
        seg(l1, { x: C.WORLD_W, y: l1.y }, yw[i], 0, true, sh, xw[n - 1] / 2, 0);
        for (let k = k0; k < s.roads.length; k++) s.roads[k].ext = 1; // 도시 밖으로 이어지는 큰길
      }
    }
    // 흙길이 아스팔트 위를 덮지 않도록 흙길을 먼저 그림
    s.roads.sort((a, b) => (a.st === "dirt" ? 0 : 1) - (b.st === "dirt" ? 0 : 1));
    let tx0 = 1e9, ty0 = 1e9, tx1 = -1e9, ty1 = -1e9;
    for (const r of s.roads) if (!r.ext) for (const p of [r.p1, r.p2]) { tx0 = Math.min(tx0, p.x); ty0 = Math.min(ty0, p.y); tx1 = Math.max(tx1, p.x); ty1 = Math.max(ty1, p.y); }
    s.town = { x0: tx0 - TW.mainW / 2 - 20, y0: ty0 - TW.mainW / 2 - 20, x1: tx1 + TW.mainW / 2 + 20, y1: ty1 + TW.mainW / 2 + 20 };

    // ── 구역: 네 교차점 사이. 구역마다 도로 방향에 맞춰 살짝 돌아간 "제 좌표계(frame)"를 가짐 ──
    // 구역 안의 모든 것(건물·가구·계단…)은 그 좌표계의 반듯한 사각형으로 만들고, 그릴 때·부딪힐 때만 돌림
    s.frames = [null];
    const mkFrame = (i, j, sx, sy) => {
      const ring = [];
      for (let a = 0; a <= sx; a++) ring.push(node[i + a][j]);
      for (let b2 = 1; b2 <= sy; b2++) ring.push(node[i + sx][j + b2]);
      for (let a = sx - 1; a >= 0; a--) ring.push(node[i + a][j + sy]);
      for (let b2 = sy - 1; b2 >= 1; b2--) ring.push(node[i][j + b2]);
      // 방향: 위·아래 변 + (왼·오른 변을 90도 돌린 것)의 평균
      let vx = 0, vy = 0;
      const add = (p, q, rot) => { const dx = q.x - p.x, dy = q.y - p.y, l = Math.hypot(dx, dy); if (rot) { vx += dy / l; vy -= dx / l; } else { vx += dx / l; vy += dy / l; } };
      add(node[i][j], node[i + sx][j], 0); add(node[i][j + sy], node[i + sx][j + sy], 0);
      add(node[i][j], node[i][j + sy], 1); add(node[i + sx][j], node[i + sx][j + sy], 1);
      const a = Math.atan2(vy, vx);
      let px = 0, py = 0;
      for (const p of ring) { px += p.x; py += p.y; }
      px /= ring.length; py /= ring.length;
      const F = { wx: px, wy: py, lx: px, ly: py, a, c: Math.cos(a), s: Math.sin(a) };
      const L = (p) => toL(F, p.x, p.y);
      const colX = (ii) => { const out = []; for (let b2 = 0; b2 <= sy; b2++) out.push(L(node[ii][j + b2]).x); return out; };
      const rowY = (jj) => { const out = []; for (let a2 = 0; a2 <= sx; a2++) out.push(L(node[i + a2][jj]).y); return out; };
      const pad = side + 6;
      const x0 = Math.max(...colX(i)) + xw[i] / 2 + pad, x1 = Math.min(...colX(i + sx)) - xw[i + sx] / 2 - pad;
      const y0 = Math.max(...rowY(j)) + yw[j] / 2 + pad, y1 = Math.min(...rowY(j + sy)) - yw[j + sy] / 2 - pad;
      F.id = s.frames.length;
      s.frames.push(F);
      return { F, x0, y0, x1, y1, ring, colX, rowY };
    };
    for (let i = 0; i < nb; i++)
      for (let j = 0; j < nb; j++) {
        const ring = Math.max(Math.abs(i - c), Math.abs(j - c));
        const base = { ring, kind: null, ground: "dirt", tone: RI(0, 3), walk: RI(0, 2) };
        if (!keepCell[i][j]) continue; // 도시 윤곽 밖
        const bigV = cutV.has(`${i + 1},${j}`), bigH = cutH.has(`${j + 1},${i}`);
        if (bigV || bigH) {
          // 오른쪽(또는 아래) 구역과 합친 큰 구역: 옛 도로 자리를 사이에 두고 두 부분으로 나눠 지음
          const m = mkFrame(i, j, bigV ? 2 : 1, bigH ? 2 : 1);
          let A, B;
          if (bigV) {
            const xm = (m.colX(i + 1).reduce((p, q) => p + q, 0)) / 2, hw = xw[i + 1] / 2 + side;
            A = { x: m.x0, y: m.y0, w: xm - hw - m.x0, h: m.y1 - m.y0 }; B = { x: xm + hw, y: m.y0, w: m.x1 - xm - hw, h: m.y1 - m.y0 };
          } else {
            const ym = (m.rowY(j + 1).reduce((p, q) => p + q, 0)) / 2, hw = yw[j + 1] / 2 + side;
            A = { x: m.x0, y: m.y0, w: m.x1 - m.x0, h: ym - hw - m.y0 }; B = { x: m.x0, y: ym + hw, w: m.x1 - m.x0, h: m.y1 - ym - hw };
          }
          s.blocks.push({ ...base, x: m.x0, y: m.y0, w: m.x1 - m.x0, h: m.y1 - m.y0, parts: [A, B], big: true, fr: m.F.id, poly: m.ring.map((p) => ({ x: p.x, y: p.y })) });
          continue;
        }
        if (cutV.has(`${i},${j}`) || cutH.has(`${j},${i}`)) continue; // 왼쪽(위) 구역에 합쳐짐
        const m = mkFrame(i, j, 1, 1);
        s.blocks.push({ ...base, x: m.x0, y: m.y0, w: m.x1 - m.x0, h: m.y1 - m.y0, fr: m.F.id, poly: m.ring.map((p) => ({ x: p.x, y: p.y })) });
      }
    for (const b of s.blocks) if (b.big) b.kind = wpick({ park: 3, houses: 3, ruins: 1 });
    const set = (list, k) => { if (list.length) pick(list).kind = k; };
    set(s.blocks.filter((b) => b.ring < 1 && !b.kind), "mart");
    set(s.blocks.filter((b) => b.ring > 1 && b.ring < 2 && !b.kind), "gas");
    set(s.blocks.filter((b) => b.ring > 2 && !b.kind), "gas");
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
    const building = (x, y, w, h, kind, name, doors, floors, basement) => {
      const t = TW.wall, id = s.buildings.length + 1;
      floors = floors || 1;
      const rec = { id, x, y, w, h, kind, name, floors, basement: basement ? BASE : undefined, doors: [], pal: { roof: RI(0, 7), wall: RI(0, 5), floor: RI(0, 5), type: pick(["gable", "gable", "hip", "flat"]), dir: rnd(s) < 0.5 ? 0 : 1 } };
      s.buildings.push(rec);
      const g = { n: [], s: [], e: [], w: [] }, zones = [], keys = [];
      for (const d of doors) {
        const dw = d.w || TW.door;
        if (d.side === "n" || d.side === "s") {
          const cc = clamp(x + d.at * w, x + t + dw / 2, x + w - t - dw / 2);
          g[d.side].push([cc - dw / 2, cc + dw / 2]);
          rec.doors.push({ side: d.side, x: cc, y: d.side === "n" ? y + t / 2 : y + h - t / 2, w: dw, main: rec.doors.length === 0 });
          zones.push({ x: cc - dw / 2 - 8, y: d.side === "n" ? y + t : y + h - t - 56, w: dw + 16, h: 56 });
          keys.push({ x: cc, y: d.side === "n" ? y + t + 18 : y + h - t - 18 });
        } else {
          const cc = clamp(y + d.at * h, y + t + dw / 2, y + h - t - dw / 2);
          g[d.side].push([cc - dw / 2, cc + dw / 2]);
          rec.doors.push({ side: d.side, x: d.side === "w" ? x + t / 2 : x + w - t / 2, y: cc, w: dw, main: rec.doors.length === 0 });
          zones.push({ x: d.side === "w" ? x + t : x + w - t - 56, y: cc - dw / 2 - 8, w: 56, h: dw + 16 });
          keys.push({ x: d.side === "w" ? x + t + 18 : x + w - t - 18, y: cc });
        }
      }
      const fls = [];
      for (let f = 0; f < floors; f++) fls.push(f);
      if (basement) fls.push(BASE);
      for (const f of fls) {
        const gg = f === 0 ? g : { n: [], s: [], e: [], w: [] };
        wallH(x, x + w, y, t, gg.n, id, "wall", f);
        wallH(x, x + w, y + h - t, t, gg.s, id, "wall", f);
        wallV(x, y + t, y + h - t, t, gg.w, id, "wall", f);
        wallV(x + w - t, y + t, y + h - t, t, gg.e, id, "wall", f);
      }
      // 문짝: 벽 틈을 막는 사각형 (닫힘 = 막힘, open = 열림, 부서지면 dead)
      rec.doors.forEach((d, i) => {
        const hor = d.side === "n" || d.side === "s";
        const q = hor ? rect(d.x - d.w / 2, d.side === "n" ? y : y + h - t, d.w, t, "door", id, 0)
          : rect(d.side === "w" ? x : x + w - t, d.y - d.w / 2, t, d.w, "door", id, 0);
        q.open = false; q.di = i; d.rid = q.id;
      });
      rec.zones = zones; rec.keys = keys;
      return rec;
    };

    // 문 앞은 비워 둠
    const nearDoor = (x, y, r) => s.buildings.some((b) => b.doors.some((d) => Math.hypot(d.x - x, d.y - y) < r + d.w / 2 + 40));
    // 문 앞 비워둘 자리 (building과 같은 계산, 건물을 만들기 전에 씀)
    const doorZones = (x, y, w, h, doors) => doors.map((d) => {
      const t = TW.wall, dw = d.w || TW.door;
      if (d.side === "n" || d.side === "s") { const cc = clamp(x + d.at * w, x + t + dw / 2, x + w - t - dw / 2); return { x: cc - dw / 2 - 8, y: d.side === "n" ? y + t : y + h - t - 56, w: dw + 16, h: 56 }; }
      const cc = clamp(y + d.at * h, y + t + dw / 2, y + h - t - dw / 2);
      return { x: d.side === "w" ? x + t : x + w - t - 56, y: cc - dw / 2 - 8, w: 56, h: dw + 16 };
    });
    const SW = 84, SL = 112; // 계단 폭(난간 포함, 실제 통로 68) · 길이
    /** 계단 후보가 쓸 수 있는지 검사. avoidA = A층에서 피할 것, others = 이미 놓인 계단 */
    const fitStair = (st, inner, avoidA, others) => {
      const g = geo(st);
      st.res = g.box(-64, g.L + 64, g.c0 - 4, g.c1 + 4);  // 계단 + 양쪽 끝 64 (가구 금지)
      st.res.stair = true;
      const resA = g.box(-68, g.L + 4, g.c0, g.c1);            // A층에서 실제로 쓰는 곳
      const resB = g.box(-4, g.L + 64, g.c0, g.c1);            // B층 도착 자리
      const inn = { x: inner.x - 1, y: inner.y - 1, w: inner.w + 2, h: inner.h + 2 };
      const within = (r) => r.x >= inn.x && r.y >= inn.y && r.x + r.w <= inn.x + inn.w && r.y + r.h <= inn.y + inn.h;
      if (!within(resA) || !within(resB)) return null;
      if (avoidA.some((z) => overlap(z, resA))) return null;
      const share = (o) => [o.fl, o.to].some((f) => f === st.fl || f === st.to);
      // 같은 층을 쓰는 계단끼리는 옆으로도 사람이 지나갈 틈(40)을 둠 (층이 둘로 갈라지지 않게)
      const wide = g.box(-64, g.L + 64, g.c0 - 44, g.c1 + 44);
      if (others.some((o) => share(o) && overlap(o.res, wide))) return null;
      return st;
    };
    /** 벽을 따라 놓는 계단 후보 하나 (dir 방향으로 올라가거나 내려감) */
    const stairCand = (inner, dir, wall, fl, to, id) => {
      const v = dir === "n" || dir === "s";
      const w = v ? SW : SL, h = v ? SL : SW;
      let x, y;
      if (v) { x = wall === "w" ? inner.x : wall === "e" ? inner.x + inner.w - w : R(inner.x, inner.x + inner.w - w); y = R(inner.y + 70, inner.y + inner.h - 70 - h); }
      else { y = wall === "n" ? inner.y : wall === "s" ? inner.y + inner.h - h : R(inner.y, inner.y + inner.h - h); x = R(inner.x + 70, inner.x + inner.w - 70 - w); }
      return { x, y, w, h, fl, to, dir, b: id };
    };
    /** 계단을 맵에 넣고 난간을 세움 (A층: 양옆 + 먼 끝 / B층: 양옆 + 시작 끝) */
    const addStair = (st) => {
      s.stairs.push({ x: st.x, y: st.y, w: st.w, h: st.h, fl: st.fl, to: st.to, dir: st.dir, b: st.b });
      const g = geo(st), id = st.b;
      for (const f of [st.fl, st.to]) {
        const r1 = g.box(0, g.L, g.c0, g.c0 + 8), r2 = g.box(0, g.L, g.c1 - 8, g.c1);
        rect(r1.x, r1.y, r1.w, r1.h, "rail", id, f);
        rect(r2.x, r2.y, r2.w, r2.h, "rail", id, f);
        const cap = f === st.fl ? g.box(g.L, g.L + 8, g.c0, g.c1) : g.box(-8, 0, g.c0, g.c1);
        rect(cap.x, cap.y, cap.w, cap.h, "rail", id, f);
      }
    };
    /** 계단 양쪽의 "꼭 이어져야 하는 지점" (층별) */
    const stairKeys = (st, f) => {
      const g = geo(st), out = [];
      if (st.fl === f) out.push(g.pt(14, g.cm), g.pt(-34, g.cm));
      if (st.to === f) out.push(g.pt(g.L - 22, g.cm), g.pt(g.L + 34, g.cm));
      return out;
    };

    const wreck = (x, y, rot) => {
      for (const o of s.obstacles) if (Math.hypot(o.x - x, o.y - y) < o.r + 50) return;
      if (nearDoor(x, y, 40)) return;
      // 벽·가구와 사이에 큰 좀비가 낄 만한 좁은 틈을 만들지 않게
      for (const q of s.rects) if (!q.fl && circleHitsRect(s, x, y, 38 + 60, q)) return;
      s.obstacles.push({ x, y, r: R(30, 38), k: "wreck", rot: rot === undefined ? rnd(s) * 6.28 : rot });
    };
    // 바깥에 놓는 작은 물건 (다른 것과 겹치면 건너뜀)
    const prop = (k, x, y, w, h) => {
      const q = { x, y, w, h };
      for (const o of s.obstacles) if (Math.hypot(o.x - (x + w / 2), o.y - (y + h / 2)) < o.r + 30) return;
      for (const r of s.rects) if (!r.fl && overlap(grow(r, 24), q)) return;
      for (const b of s.buildings) if (overlap(grow(b, 30), q)) return;
      if (nearDoor(x + w / 2, y + h / 2, Math.max(w, h) / 2 + 10)) return;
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
        if (walkable(bld, fl, keys) && walkableNav(bld, fl, keys)) return;
        const furn = s.rects.filter((q) => q.b === bld.id && q.fl === fl && !FIXED[q.k]);
        if (!furn.length) return;
        const q = pick(furn);
        s.rects.splice(s.rects.indexOf(q), 1);
        // 식탁을 치우면 그 둘레 의자도 같이 치움
        if (q.k === "table") for (const c of furn) if (c.k === "chair" && overlap(grow(q, 8), c)) { const i = s.rects.indexOf(c); if (i >= 0) s.rects.splice(i, 1); }
      }
    }
    // 좀비 길찾기 격자(24px, 칸 가운데로 판정)로도 이어지는지 확인
    function walkableNav(bld, fl, keys) {
      if (!keys.length) return true;
      // 좀비 길찾기 격자는 세상 좌표 기준이라, 돌아간 건물이면 격자 칸 가운데를 건물 좌표로 바꿔서 판정
      const WB = worldBox({ frames: [null, curF] }, { fr: curF ? 1 : 0, x: bld.x, y: bld.y, w: bld.w, h: bld.h });
      const x0 = Math.floor(WB.x / NC), y0 = Math.floor(WB.y / NC);
      const cols = Math.floor((WB.x + WB.w) / NC) - x0 + 1, rows = Math.floor((WB.y + WB.h) / NC) - y0 + 1;
      const blk = new Uint8Array(cols * rows);
      const lp = new Float64Array(cols * rows * 2);
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < cols; x++) {
          const p = toL(curF, (x0 + x + 0.5) * NC, (y0 + y + 0.5) * NC), i = x + y * cols;
          lp[i * 2] = p.x; lp[i * 2 + 1] = p.y;
          if (p.x < bld.x || p.x > bld.x + bld.w || p.y < bld.y || p.y > bld.y + bld.h) blk[i] = 1;
        }
      for (const q of s.rects) {
        if (q.b !== bld.id || q.fl !== fl || q.k === "door") continue;
        const m = navM(q);
        for (let i = 0; i < cols * rows; i++) {
          const cx = lp[i * 2], cy = lp[i * 2 + 1];
          if (cx > q.x - m && cx < q.x + q.w + m && cy > q.y - m && cy < q.y + q.h + m) blk[i] = 1;
        }
      }
      const cellOf = (p0) => {
        const p = toW(curF, p0.x, p0.y);
        const x = Math.floor(p.x / NC) - x0, y = Math.floor(p.y / NC) - y0;
        for (let r = 0; r <= 1; r++)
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
        for (let k = 0; k < 8; k++) {
          const nx = x + DIRS[k][0], ny = y + DIRS[k][1];
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const ni = nx + ny * cols;
          if (blk[ni] || seen[ni]) continue;
          if (k >= 4 && (blk[nx + y * cols] || blk[x + ny * cols])) continue;
          seen[ni] = 1; q.push(ni);
        }
      }
      if (!ks.every((k) => seen[k])) return false;
      // 문에서 못 가는 빈 공간이 크게 남아도 안 됨 (가구에 갇힌 구석)
      let lost = 0;
      for (let i = 0; i < blk.length; i++) if (!blk[i] && !seen[i]) lost++;
      return lost <= 3;
    }
    function walkable(bld, fl, keys) {
      if (keys.length < 2) return true;
      const g = 10, cols = Math.ceil(bld.w / g), rows = Math.ceil(bld.h / g);
      const blk = new Uint8Array(cols * rows);
      for (const q of s.rects) {
        if (q.b !== bld.id || q.fl !== fl || q.k === "door") continue;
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
        // 계단 옆에 방 벽을 세우면 좁은 틈만 남으니 계단과는 넉넉히 띄움
        if (avoid.some((z) => overlap(z.stair ? grow(z, 48) : z, line))) continue;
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

    // 가게·마트 지하 창고: 방을 나누고 창고 물건으로 채움
    function fillBasement(B, inner, st) {
      const keys = stairKeys(st, BASE), rooms = [], dz = [];
      splitRooms(inner, [st.res], B.id, BASE, rooms, dz, keys, 0);
      const placed = [];
      for (const r of rooms) furnish(r, ROOM.stock, B.id, BASE, [st.res].concat(dz), placed);
      ensureWalkable(B, BASE, keys);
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
      const preZones = doorZones(x, y, w, h, doors);

      // 계단: 옆벽을 따라 세로로 (북쪽 또는 남쪽으로 오름)
      const stairs = [];
      let sd = doorSide === "w" || doorSide === "e" ? opp[doorSide] : rnd(s) < 0.5 ? "w" : "e";
      const place = (fl, to) => {
        for (let tries = 0; tries < 30; tries++) {
          if (tries === 15) sd = opp[sd]; // 한쪽 벽이 안 되면 반대쪽 벽에
          // 지하 계단은 가로(앞뒤 벽을 따라)로도 놓아 봄
          const horiz = to === BASE && tries % 2 === 1;
          const dir = horiz ? (rnd(s) < 0.5 ? "e" : "w") : rnd(s) < 0.5 ? "n" : "s";
          const st = fitStair(stairCand(inner, dir, horiz ? (rnd(s) < 0.5 ? "n" : "s") : sd, fl, to, id), inner, fl === 0 ? preZones : [], stairs);
          if (st) { stairs.push(st); sd = opp[sd]; return st; }
        }
        return null;
      };
      for (let k = 0; k < floors - 1; k++) if (!place(k, k + 1)) { floors = k + 1; break; }
      // 지하실
      const basement = rnd(s) < C.HOUSE.basementChance && !!place(0, BASE);

      const name = floors === 1 ? "단층 주택" : floors === 2 ? "2층 주택" : "3층 빌라";
      const B = building(x, y, w, h, "house", name, doors, floors, basement);
      B.loot = "house";
      for (const st of stairs) addStair(st);

      const fls = [];
      for (let f = 0; f < floors; f++) fls.push(f);
      if (basement) fls.push(BASE);
      for (const f of fls) {
        const avoid = [];
        const keys = [];
        if (f === 0) { avoid.push(...B.zones); keys.push(...B.keys); }
        for (const st of stairs) if (st.fl === f || st.to === f) { avoid.push(st.res); keys.push(...stairKeys(st, f)); }
        const rooms = [], dz = [];
        splitRooms(inner, avoid.slice(), id, f, rooms, dz, keys, 0);
        const zonesAll = avoid.concat(dz);
        // 방 종류 정하기
        const byArea = rooms.slice().sort((a, b) => b.w * b.h - a.w * a.h);
        const type = new Map();
        if (f === BASE) {
          byArea.forEach((r, i) => type.set(r, i === 0 || rnd(s) < 0.5 ? "cellar" : "storage"));
        } else if (f === 0) {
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
        if (rooms.length === 1) type.set(rooms[0], f === 0 ? "living" : f === BASE ? "cellar" : "bedroom");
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
        const made = [];
        const lay = wpick({ side: b.w >= 480 ? 3 : 0, stack: b.h >= 500 ? 1 : 0, big: 3, mix: b.w >= 560 && b.h >= 470 ? 2 : 0 });
        if (lay === "side") {
          // 집 두 채 (좌우)
          for (const half of [0, 1]) {
            const hw = R(190, Math.max(190, Math.min(250, b.w / 2 - 46))), hh = R(380, Math.min(500, b.h - 24));
            const hx = half ? b.x + b.w / 2 + R(36, b.w / 2 - hw - 10) : b.x + R(10, b.w / 2 - hw - 36), hy = b.y + R(12, b.h - hh - 12);
            const ds = rnd(s) < 0.6 ? (half ? "e" : "w") : rnd(s) < 0.5 ? "n" : "s";
            made.push(makeHouse(hx, hy, hw, hh, ds));
          }
        } else if (lay === "stack") {
          // 집 두 채 (위아래)
          for (const half of [0, 1]) {
            const hh = R(190, Math.max(190, Math.min(250, b.h / 2 - 46))), hw = R(360, Math.min(500, b.w - 24));
            const hy = half ? b.y + b.h / 2 + R(36, b.h / 2 - hh - 10) : b.y + R(10, b.h / 2 - hh - 36), hx = b.x + R(12, b.w - hw - 12);
            const ds = rnd(s) < 0.6 ? (half ? "s" : "n") : rnd(s) < 0.5 ? "w" : "e";
            made.push(makeHouse(hx, hy, hw, hh, ds));
          }
        } else if (lay === "mix") {
          // 큰 집 + 작은 집
          const left = rnd(s) < 0.5;
          const bw = R(290, Math.max(290, Math.min(360, b.w - 290))), bh = R(320, Math.min(420, b.h - 24));
          const sw = Math.min(R(180, 220), b.w - bw - 24 - 70), shh = R(220, 280);
          const bx = left ? b.x + 12 : b.x + b.w - bw - 12;
          const sx = left ? b.x + b.w - sw - 12 : b.x + 12;
          made.push(makeHouse(bx, b.y + R(12, b.h - bh - 12), bw, bh, left ? "w" : "e"));
          made.push(makeHouse(sx, b.y + R(12, b.h - shh - 12), sw, shh, pick(["n", "s", left ? "e" : "w"])));
        } else {
          // 큰 집 한 채
          const hw = R(380, Math.min(500, b.w - 30)), hh = R(320, Math.min(440, b.h - 30));
          const hx = b.x + R(15, b.w - hw - 15), hy = b.y + R(15, b.h - hh - 15);
          made.push(makeHouse(hx, hy, hw, hh, pick(["n", "s", "w", "e"])));
        }
        // 현관에서 인도까지 돌길
        for (const H of made) {
          const d = H.doors[0]; if (!d) continue;
          const pw = d.w * 0.8;
          let q;
          if (d.side === "n") q = { x: d.x - pw / 2, y: b.y - 4, w: pw, h: H.y - b.y + 4 };
          else if (d.side === "s") q = { x: d.x - pw / 2, y: H.y + H.h, w: pw, h: b.y + b.h - H.y - H.h + 4 };
          else if (d.side === "w") q = { x: b.x - 4, y: d.y - pw / 2, w: H.x - b.x + 4, h: pw };
          else q = { x: H.x + H.w, y: d.y - pw / 2, w: b.x + b.w - H.x - H.w + 4, h: pw };
          if (made.some((o) => o !== H && overlap(grow(o, 2), q))) continue;
          s.decos.push({ k: "path", ...q, fl: 0, b: H.id, c: b.tone });
        }
        // 마당 나무 (부딪힘)
        let trees = RI(2, 5);
        for (let k = 0; k < 40 && trees > 0; k++) {
          const r = R(16, 24), x = b.x + R(r + 6, b.w - r - 6), y = b.y + R(r + 6, b.h - r - 6);
          const q = { x: x - r, y: y - r, w: 2 * r, h: 2 * r };
          if (made.some((H) => overlap(grow(H, 60), q)) || nearDoor(x, y, r + 20)) continue; // 큰 좀비도 지나갈 틈
          if (s.decos.some((d) => d.k === "path" && overlap(grow(d, 20), q))) continue;
          if (s.obstacles.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + 20)) continue;
          s.obstacles.push({ x, y, r, k: "tree", rot: rnd(s) * 6.28, v: RI(0, 2) });
          trees--;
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
        const doors = [{ side: front, at: 0.5, w: 120 }, { side: opp[front], at: 0.85 }, { side: "w", at: 0.5 }, { side: "e", at: 0.62 }];
        const inner = { x: bx + t, y: by + t, w: w - 2 * t, h: h - 2 * t };
        // 고정 가구 위치를 먼저 계산 (지하 계단 자리를 피하려고)
        const plan = [];
        const P = (x, y, ww, hh, k) => plan.push({ x, y, w: ww, h: hh, k });
        const iy0 = by + t, iy1 = by + h - t;
        const sy0 = top ? iy0 + 50 : iy0 + 95, sy1 = top ? iy1 - 95 : iy1 - 50;
        for (let k = 0; k < 4; k++) P(bx + t + 70 + k * 78, sy0, 22, sy1 - sy0, "shelf");
        P(bx + w - t - 26, iy0 + 30, 24, (iy1 - iy0) * 0.38, "fridge");
        const cy = top ? iy1 - 62 : iy0 + 38;
        P(bx + w * 0.16, cy, 70, 24, "counter");
        P(bx + w * 0.72, cy, 70, 24, "counter");
        // 지하 창고 계단 (자리가 없으면 진열대 하나를 빼고 다시)
        let st = null;
        if (rnd(s) < C.HOUSE.martBasement) {
          const pre = doorZones(bx, by, w, h, doors), nid = s.buildings.length + 1;
          for (let round = 0; round < 2 && !st; round++) {
            if (round === 1) { plan.splice(3, 1); plan.pop(); } // 진열대 하나, 계산대 하나를 빼서 자리 만들기
            for (let tries = 0; tries < 40 && !st; tries++)
              st = fitStair(stairCand(inner, pick(["n", "s", "e", "w"]), null, 0, BASE, nid), inner, pre.concat(plan.map((q) => grow(q, 30))), []);
          }
        }
        const B = building(bx, by, w, h, "mart", uniq(MART_NAMES), doors, 1, !!st);
        B.loot = "mart";
        const id = B.id, placed = [];
        const add = (x, y, ww, hh, k) => { placed.push({ x, y, w: ww, h: hh }); rect(x, y, ww, hh, k, id, 0); };
        for (const q of plan) add(q.x, q.y, q.w, q.h, q.k);
        if (st) { addStair(st); placed.push(st.res); }
        furnish({ x: bx + t, y: iy0, w: w - 2 * t, h: iy1 - iy0 }, ROOM.martx, id, 0, B.zones, placed);
        ensureWalkable(B, 0, st ? B.keys.concat(stairKeys(st, 0)) : B.keys);
        if (st) fillBasement(B, inner, st);
        const ly = top ? by + h + 15 : b.y + 10, lh = b.h - h - 40;
        s.lots.push({ x: b.x + 10, y: ly, w: b.w - 20, h: lh });
        const cars = 1 + Math.floor(rnd(s) * 3);
        for (let k = 0; k < cars; k++) wreck(b.x + 60 + rnd(s) * (b.w - 120), ly + lh / 2, R(1.3, 1.85));
      },
      shops(b) {
        b.ground = "concrete";
        const t = TW.wall;
        for (const top of [true, false]) {
          // 앞뒤 두 줄 사이에 뒷골목(110 이상)을 남김
          const sh = Math.min(R(170, 195), (b.h - 24 - 110) / 2), sy = top ? b.y + 12 : b.y + b.h - 12 - sh;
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
            // 두 칸짜리 가게는 뒷벽을 따라 지하 창고 계단 (가로)
            const inner = { x: ux + t, y: sy + t, w: w2 - 2 * t, h: sh - 2 * t };
            let st = null;
            if (span > 1 && rnd(s) < C.HOUSE.shopBasement) {
              const pre = doorZones(ux, sy, w2, sh, doors), nid = s.buildings.length + 1;
              for (let tries = 0; tries < 30 && !st; tries++)
                st = fitStair(stairCand(inner, rnd(s) < 0.5 ? "e" : "w", opp[out], 0, BASE, nid), inner, pre, []);
            }
            const B = building(ux, sy, w2, sh, "shop", nm, doors, 1, !!st);
            B.loot = { conv: "mart", gun: "gun", hardware: "hardware", food: "food", cafe: "food", bakery: "food", meat: "food", store: "store" }[kind] || "other";
            if (st) addStair(st);
            furnish(inner, ROOM[kind], B.id, 0, st ? B.zones.concat([st.res]) : B.zones, st ? [st.res] : []);
            ensureWalkable(B, 0, st ? B.keys.concat(stairKeys(st, 0)) : B.keys);
            if (st) fillBasement(B, inner, st);
            u += span;
          }
        }
        const ly = b.y + 210, lh = b.h - 420; // (상가 줄 높이 최대 195 + 여백)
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
        B.loot = "gas";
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
      park(b) {
        b.ground = "yard"; b.tone = rnd(s) < 0.5 ? 0 : 2;
        const cx = b.x + b.w / 2, cy = b.y + b.h / 2, pw = 54;
        // 십자 산책로 + 가운데 분수
        s.decos.push({ k: "path", x: b.x - 4, y: cy - pw / 2, w: b.w + 8, h: pw, fl: 0, b: 0, c: 1 });
        s.decos.push({ k: "path", x: cx - pw / 2, y: b.y - 4, w: pw, h: b.h + 8, fl: 0, b: 0, c: 1 });
        s.obstacles.push({ x: cx, y: cy, r: 54, k: "fountain", rot: 0 });
        // 산책로 옆 벤치
        for (let k = 0; k < 6; k++) {
          const along = rnd(s) < 0.5, sgn = rnd(s) < 0.5 ? -1 : 1;
          if (along) { const x = b.x + R(30, b.w - 80); if (Math.abs(x + 25 - cx) < 110) continue; prop("bench", x, cy + sgn * (pw / 2 + 8) - (sgn < 0 ? 16 : 0), 50, 16); }
          else { const y = b.y + R(30, b.h - 80); if (Math.abs(y + 25 - cy) < 110) continue; prop("bench", cx + sgn * (pw / 2 + 8) - (sgn < 0 ? 16 : 0), y, 16, 50); }
        }
        // 나무
        let trees = RI(10, 16);
        for (let k = 0; k < 120 && trees > 0; k++) {
          const r = R(18, 28), x = b.x + R(r + 8, b.w - r - 8), y = b.y + R(r + 8, b.h - r - 8);
          if (Math.abs(x - cx) < pw / 2 + r + 14 || Math.abs(y - cy) < pw / 2 + r + 14) continue;
          if (s.obstacles.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + 40)) continue;
          if (blockedRaw(s, x, y, r + 20, 0)) continue;
          s.obstacles.push({ x, y, r, k: "tree", rot: rnd(s) * 6.28, v: RI(0, 2) });
          trees--;
        }
        for (let k = 0; k < 2; k++) prop("trash", b.x + R(20, b.w - 40), b.y + R(20, b.h - 40), 22, 22);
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
    for (const b of s.blocks) {
      // 이 구역 안에서 새로 생긴 것들을 기억했다가, 다 지은 뒤 구역 좌표계 번호를 붙임
      curF = s.frames[b.fr];
      const n0 = { r: s.rects.length, b: s.buildings.length, st: s.stairs.length, d: s.decos.length, l: s.lots.length, c: s.canopies.length, o: s.obstacles.length };
      if (b.big && b.kind !== "park") {
        // 큰 구역: 원래 두 구역 자리에 각각 짓고, 사이(옛 도로 자리)는 마당으로 이어짐
        for (const part of b.parts) { const sub = { ...b, ...part, big: false }; builders[b.kind](sub); b.ground = sub.ground; }
      } else builders[b.kind](b);
      for (const [list, k] of [[s.rects, "r"], [s.buildings, "b"], [s.stairs, "st"], [s.decos, "d"], [s.lots, "l"], [s.canopies, "c"]])
        for (let i = n0[k]; i < list.length; i++) list[i].fr = b.fr;
      // 둥근 장애물(나무·분수·폐차)은 세상 좌표로 바꿔 둠
      for (let i = n0.o; i < s.obstacles.length; i++) {
        const o = s.obstacles[i], w = toW(curF, o.x, o.y);
        o.x = w.x; o.y = w.y; o.rot = (o.rot || 0) + curF.a;
      }
    }
    curF = null;
    // 세상 좌표 외곽 상자 (빠른 충돌 검사·그리기용)
    for (const list of [s.rects, s.buildings, s.stairs, s.decos, s.lots, s.canopies, s.blocks]) for (const q of list) q.wb = worldBox(s, q);

    // 도로 위 폐차
    const cxW = C.WORLD_W / 2, cyW = C.WORLD_H / 2;
    const T2 = s.town;
    const inner = s.roads.filter((r) => !r.ext);
    for (let k = 0; k < TW.roadWrecks; k++) {
      const r = pick(inner);
      const along = R(-0.4, 0.4) * r.len, lane = (rnd(s) < 0.5 ? -1 : 1) * 30;
      const x = r.cx + Math.cos(r.a) * along - Math.sin(r.a) * lane;
      const y = r.cy + Math.sin(r.a) * along + Math.cos(r.a) * lane;
      if (Math.hypot(x - cxW, y - cyW) < 420) continue;
      if (blockedRaw(s, x, y, 38 + 60, 0)) continue; // 벽·나무와 사이에 큰 좀비가 낄 틈을 만들지 않게
      wreck(x, y, r.a + R(-0.35, 0.35));
    }

    // 맵 경계 (절벽): 방향마다 도시 끝보다 margin 이상 떨어진 다각형
    {
      const K = C.BOUND.pts, Rmax = Math.min(C.WORLD_W, C.WORLD_H) / 2 - 120, pts = [];
      const far = [];
      for (const b of s.blocks) far.push(...b.poly);
      for (const r of s.roads) if (!r.ext) far.push(r.p1, r.p2);
      const a0 = R(0, Math.PI * 2);
      for (let k = 0; k < K; k++) {
        const a = a0 + (k / K) * Math.PI * 2 + R(-0.12, 0.12);
        let ext = 0;
        for (const p of far) {
          const dx = p.x - cxT, dy = p.y - cyT, d = Math.hypot(dx, dy);
          let da = Math.abs(Math.atan2(dy, dx) - a) % (Math.PI * 2);
          if (da > Math.PI) da = Math.PI * 2 - da;
          if (da < (Math.PI * 2 / K) * 1.6) ext = Math.max(ext, d * Math.cos(Math.min(da, 1.2)));
        }
        const r = clamp(Math.max(ext + C.BOUND.margin, Rmax * R(C.BOUND.min, 1)), 0, Rmax);
        pts.push({ x: cxT + Math.cos(a) * r, y: cyT + Math.sin(a) * r });
      }
      let rin = 1e9;
      for (let k = 0; k < K; k++) rin = Math.min(rin, segDist(cxT, cyT, pts[k], pts[(k + 1) % K]));
      s.bound = { pts, cx: cxT, cy: cyT, rin };
    }
    const inTownAt = (x, y, m) => s.blocks.some((b) => inPoly(b.poly, x, y)) || s.roads.some((rd) => segDist(x, y, rd.p1, rd.p2) < rd.w / 2 + m);

    // 사막 바위 (도시 바깥)
    let tries = 0, rocks = 0;
    while (rocks < C.ROCKS && tries++ < 6000) {
      const r = R(26, 80), x = R(100, C.WORLD_W - 100), y = R(100, C.WORLD_H - 100);
      if (outside(s, x, y, r + 60) || inTownAt(x, y, r + 60)) continue;
      let ok = true;
      for (const o of s.obstacles) if (Math.hypot(o.x - x, o.y - y) < o.r + r + 90) { ok = false; break; }
      if (!ok) continue;
      s.obstacles.push({ x, y, r, k: "rock", rot: rnd(s) * 6.28 });
      rocks++;
    }
  }

  // ── 충돌용 공간 색인 (장애물을 128px 칸에 나눠 담음) ─────────
  const IC = 128;
  // 찾기 목록은 state마다 따로 (서버 한 대에서 여러 방이 동시에 돌아가도 섞이지 않게)
  const IXS = new WeakMap();
  function index(s) {
    let ix = IXS.get(s);
    if (ix && ix.o === s.obstacles && ix.r === s.rects && ix.st === s.stairs) return ix;
    const cols = Math.ceil(C.WORLD_W / IC), rows = Math.ceil(C.WORLD_H / IC);
    const cells = Array.from({ length: cols * rows }, () => ({ c: [], r: [], st: [] }));
    const put = (ax, ay, bx, by, fn) => {
      const cx0 = clamp(Math.floor(ax / IC), 0, cols - 1), cx1 = clamp(Math.floor(bx / IC), 0, cols - 1);
      const cy0 = clamp(Math.floor(ay / IC), 0, rows - 1), cy1 = clamp(Math.floor(by / IC), 0, rows - 1);
      for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) fn(cells[x + y * cols]);
    };
    s.obstacles.forEach((o) => put(o.x - o.r, o.y - o.r, o.x + o.r, o.y + o.r, (cell) => cell.c.push(o)));
    const wb = (r) => r.wb || r;
    s.rects.forEach((r) => { const b = wb(r); put(b.x, b.y, b.x + b.w, b.y + b.h, (cell) => cell.r.push(r)); });
    (s.stairs || []).forEach((r) => { const b = wb(r); put(b.x, b.y, b.x + b.w, b.y + b.h, (cell) => cell.st.push(r)); });
    ix = { o: s.obstacles, r: s.rects, st: s.stairs, cols, rows, cells, nav: null };
    IXS.set(s, ix);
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
          if (q.dead || q.open || (q.fl || 0) !== fl) continue;
          if (fnR(q) === true) return true;
        }
      }
    return false;
  }
  // 원(세상 좌표)이 사각형 q(제 좌표계)에 겹치는지
  const circleHitsRect = (s, x, y, r, q) => {
    loc(s, q, x, y);
    const nx = clamp(LX, q.x, q.x + q.w), ny = clamp(LY, q.y, q.y + q.h);
    return (LX - nx) ** 2 + (LY - ny) ** 2 < r * r;
  };

  /** 원(o.x, o.y, o.r)을 같은 층 장애물 밖으로 밀어냄 */
  function pushOut(s, o) {
    eachNear(s, o.x, o.y, o.r + 2, o.fl || 0,
      (ob) => {
        const dx = o.x - ob.x, dy = o.y - ob.y, m = ob.r + o.r, d2 = dx * dx + dy * dy;
        if (d2 < m * m) { const d = Math.sqrt(d2) || 0.01; o.x = ob.x + (dx / d) * m; o.y = ob.y + (dy / d) * m; }
      },
      (r) => {
        // 사각형의 좌표계에서 밀어낸 뒤 세상 좌표로 되돌림
        loc(s, r, o.x, o.y);
        let x = LX, y = LY;
        const nx = clamp(x, r.x, r.x + r.w), ny = clamp(y, r.y, r.y + r.h);
        const dx = x - nx, dy = y - ny, d2 = dx * dx + dy * dy;
        if (d2 >= o.r * o.r) return;
        if (d2 > 1e-6) { const d = Math.sqrt(d2); x = nx + (dx / d) * o.r; y = ny + (dy / d) * o.r; }
        else {
          const l = x - r.x, rr = r.x + r.w - x, t = y - r.y, b = r.y + r.h - y, m = Math.min(l, rr, t, b);
          if (m === l) x = r.x - o.r; else if (m === rr) x = r.x + r.w + o.r; else if (m === t) y = r.y - o.r; else y = r.y + r.h + o.r;
        }
        const F = frameOf(s, r);
        if (!F) { o.x = x; o.y = y; return; }
        const w = toW(F, x, y);
        o.x = w.x; o.y = w.y;
      });
    o.x = clamp(o.x, o.r, C.WORLD_W - o.r);
    o.y = clamp(o.y, o.r, C.WORLD_H - o.r);
    if (!(o.fl || 0) && outside(s, o.x, o.y, o.r)) pushIn(s, o);
  }

  /** 그 자리(반지름 r, 층 fl)에 장애물이 겹치는지 */
  function blocked(s, x, y, r, fl) {
    return !!hitAt(s, x, y, r, fl);
  }
  /** 겹치는 장애물 하나를 돌려줌 (총알이 무엇에 맞았는지 알기 위해) */
  function hitAt(s, x, y, r, fl) {
    if (!fl && outside(s, x, y, r)) return EDGE;
    let found = null;
    eachNear(s, x, y, r + 2, fl || 0,
      (ob) => { if ((x - ob.x) ** 2 + (y - ob.y) ** 2 < (ob.r + r) ** 2) { found = ob; return true; } },
      (q) => { if (circleHitsRect(s, x, y, r, q)) { found = q; return true; } });
    return found;
  }
  /** 범위 안의 (같은 층) 사각 사물마다 fn 호출 — 폭발 피해용 */
  function rectsNear(s, x, y, R, fl, fn) {
    const seen = new Set(), list = [];
    eachNear(s, x, y, R, fl || 0, () => {}, (q) => { if (!seen.has(q) && circleHitsRect(s, x, y, R, q)) { seen.add(q); list.push(q); } });
    list.forEach(fn);
  }
  function blockedRaw(s, x, y, r, fl) {
    fl = fl || 0;
    if (!fl && outside(s, x, y, r)) return true;
    if (!fl) for (const ob of s.obstacles) if ((x - ob.x) ** 2 + (y - ob.y) ** 2 < (ob.r + r) ** 2) return true;
    for (const q of s.rects) if (!q.dead && !q.open && (q.fl || 0) === fl && circleHitsRect(s, x, y, r, q)) return true;
    return false;
  }

  /** (x,y)가 들어 있는 건물 (없으면 null) */
  function buildingAt(s, x, y, r) {
    r = r || 0;
    for (const b of s.buildings) if (inside(s, b, x, y, r)) return b;
    return null;
  }
  /** (x,y)가 들어 있고 fl층이 있는 건물 */
  function buildingOn(s, x, y, fl) {
    for (const b of s.buildings) if (hasFloor(b, fl) && inside(s, b, x, y)) return b;
    return null;
  }

  /** 계단: 계단 가운데를 지나면 층이 바뀜. 바뀌면 +1(올라감) / -1(내려감) */
  function stairs(s, o) {
    const I = index(s);
    const cx = clamp(Math.floor(o.x / IC), 0, I.cols - 1), cy = clamp(Math.floor(o.y / IC), 0, I.rows - 1);
    const list = I.cells[cx + cy * I.cols].st;
    const f = o.fl || 0;
    for (const st of list) {
      if (st.fl !== f && st.to !== f) continue;
      if (!inside(s, st, o.x, o.y)) continue;
      // 위치는 그대로 두고, 계단 가운데를 지나면 층만 바뀜 (오락가락하지 않게 55% / 45%)
      const g = geo(st), a = g.toA(LX, LY);
      let nf = f;
      if (st.fl === f && a > g.L * 0.55) nf = st.to;
      else if (st.to === f && a < g.L * 0.45) nf = st.fl;
      if (nf === f) continue;
      o.fl = nf;
      return floorHeight(nf) > floorHeight(f) ? 1 : -1;
    }
    return 0;
  }

  /** 플레이어 p 옆(손 닿는 거리)의 문 (없으면 null) */
  function doorNear(s, p) {
    if ((p.fl || 0) !== 0) return null;
    let best = null, bd = 1e9;
    eachNearAll(s, p.x, p.y, p.r + 60, (q) => {
      if (q.k !== "door" || q.dead) return;
      const c = center(s, q), d = Math.hypot(c.x - p.x, c.y - p.y);
      if (d < bd && circleHitsRect(s, p.x, p.y, p.r + 34, q)) { bd = d; best = q; }
    });
    return best;
  }
  /** 문 열기/닫기. 닫을 때 문틀에 누가 서 있으면 못 닫음. 반환: "open" | "close" | "blocked" | null */
  function useDoor(s, p) {
    const q = doorNear(s, p);
    if (!q) return null;
    if (!q.open) { q.open = true; return "open"; }
    const inWay = (o) => (o.fl || 0) === 0 && !o.dead && circleHitsRect(s, o.x, o.y, o.r, q);
    for (const id in s.players) if (s.players[id].alive && inWay(s.players[id])) return "blocked";
    for (const e of s.enemies) if (inWay(e)) return "blocked";
    q.open = false;
    return "close";
  }
  /** 플레이어 p 손 닿는 곳의 보관함 (냉장고·서랍 등, 없으면 null) */
  function boxNear(s, p, extra) {
    const fl = p.fl || 0;
    let best = null, bd = 1e9;
    eachNearAll(s, p.x, p.y, p.r + 70, (q) => {
      if (!q.inv || q.dead || (q.fl || 0) !== fl) return;
      if (!circleHitsRect(s, p.x, p.y, p.r + 26 + (extra || 0), q)) return;
      const c = center(s, q), d = Math.hypot(c.x - p.x, c.y - p.y);
      if (d < bd) { bd = d; best = q; }
    });
    return best;
  }
  /** 게임 중에 사각형 사물(바리케이드·작업대 등)을 새로 놓음: 찾기 목록과 길찾기 지도를 그 자리만 고침 */
  function addRect(s, q) {
    const I = index(s), N = I.nav;
    if (!s.rid) s.rid = s.rects.reduce((m, r) => Math.max(m, r.id || 0), 0);
    q.id = ++s.rid;
    q.wb = worldBox(s, q);
    s.rects.push(q);
    const B = q.wb;
    const cx0 = clamp(Math.floor(B.x / IC), 0, I.cols - 1), cx1 = clamp(Math.floor((B.x + B.w) / IC), 0, I.cols - 1);
    const cy0 = clamp(Math.floor(B.y / IC), 0, I.rows - 1), cy1 = clamp(Math.floor((B.y + B.h) / IC), 0, I.rows - 1);
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) I.cells[cx + cy * I.cols].r.push(q);
    const f = q.fl || 0;
    const ax = Math.max(0, Math.floor((B.x - 16) / NC)), bx = Math.min(N.cols - 1, Math.floor((B.x + B.w + 16) / NC));
    const ay = Math.max(0, Math.floor((B.y - 16) / NC)), by = Math.min(N.rows - 1, Math.floor((B.y + B.h + 16) / NC));
    for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) N.blk[f * N.n + x + y * N.cols] = navBlocked(s, f, (x + 0.5) * NC, (y + 0.5) * NC) ? 1 : 0;
    s.rv = (s.rv || 0) + 1;
    return q;
  }
  /** 사각형 q가 다른 사물·벽과 겹치는지 (설치 가능한지 확인용) */
  function rectFree(s, q) {
    const B = worldBox(s, q), cx = B.x + B.w / 2, cy = B.y + B.h / 2, R = Math.hypot(B.w, B.h) / 2 + 4;
    const fl = q.fl || 0;
    if (!fl && outside(s, cx, cy, 10)) return false;
    const F = frameOf(s, q);
    // 사각형 안의 여러 점을 찍어 보며 겹침 확인
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 2; j++) {
      const w = toW(F, q.x + (q.w * i) / 4, q.y + (q.h * j) / 2);
      if (hitAt(s, w.x, w.y, 3, fl)) return false;
    }
    if (fl > 0 && !buildingOn(s, cx, cy, fl)) return false;
    return R > 0;
  }

  /** 닫힘/열림과 상관없이 근처 사각형 모두 (문 찾기용) */
  function eachNearAll(s, x, y, rad, fn) {
    const I = index(s);
    const cx0 = clamp(Math.floor((x - rad) / IC), 0, I.cols - 1), cx1 = clamp(Math.floor((x + rad) / IC), 0, I.cols - 1);
    const cy0 = clamp(Math.floor((y - rad) / IC), 0, I.rows - 1), cy1 = clamp(Math.floor((y + rad) / IC), 0, I.rows - 1);
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) for (const q of I.cells[cx + cy * I.cols].r) fn(q);
  }

  /** 부서진 사물: 표시만 하고 길찾기 지도에서 그 자리를 뚫어줌 */
  function destroyRect(s, q) {
    q.dead = true; q.hp = 0;
    const I = index(s), N = I.nav;
    const f = q.fl || 0, B = q.wb || q;
    const ax = Math.max(0, Math.floor((B.x - 16) / NC)), bx = Math.min(N.cols - 1, Math.floor((B.x + B.w + 16) / NC));
    const ay = Math.max(0, Math.floor((B.y - 16) / NC)), by = Math.min(N.rows - 1, Math.floor((B.y + B.h + 16) / NC));
    for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) N.blk[f * N.n + x + y * N.cols] = navBlocked(s, f, (x + 0.5) * NC, (y + 0.5) * NC) ? 1 : 0;
  }

  /** 폭발로 벽 무너뜨리기: 반경 R 안의 벽(같은 층)에 구멍을 뚫고 잔해를 남김. 무너진 벽 수를 돌려줌 */
  function breakWalls(s, x, y, R, fl) {
    fl = fl || 0;
    const I = index(s), N = I.nav, hit = [];
    rectsNear(s, x, y, R, fl, (q) => { if ((q.k === "wall" || q.k === "ruin") && !q.dead) hit.push(q); });
    if (!hit.length) return 0;
    if (!s.rid) s.rid = s.rects.reduce((m, q) => Math.max(m, q.id || 0), 0);
    let n = 0;
    const touched = [];
    for (const q of hit) {
      loc(s, q, x, y);
      const hor = q.w >= q.h;
      const along = hor ? LX : LY, a0 = hor ? q.x : q.y, a1 = hor ? q.x + q.w : q.y + q.h;
      const d = Math.abs(hor ? LY - (q.y + q.h / 2) : LX - (q.x + q.w / 2));
      if (d >= R) continue;
      const half = Math.sqrt(R * R - d * d) * 0.8;
      const h0 = Math.max(a0, along - half), h1 = Math.min(a1, along + half);
      if (h1 - h0 < 12) continue;
      q.dead = true; q.broken = true;
      touched.push(q.wb || q);
      const piece = (p0, p1) => {
        if (p1 - p0 < 8) return;
        const nq = { ...q, id: ++s.rid, dead: false, broken: false };
        if (hor) { nq.x = p0; nq.w = p1 - p0; } else { nq.y = p0; nq.h = p1 - p0; }
        nq.wb = worldBox(s, nq);
        s.rects.push(nq);
        const B = nq.wb;
        const cx0 = clamp(Math.floor(B.x / IC), 0, I.cols - 1), cx1 = clamp(Math.floor((B.x + B.w) / IC), 0, I.cols - 1);
        const cy0 = clamp(Math.floor(B.y / IC), 0, I.rows - 1), cy1 = clamp(Math.floor((B.y + B.h) / IC), 0, I.rows - 1);
        for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) I.cells[cx + cy * I.cols].r.push(nq);
      };
      piece(a0, h0); piece(h1, a1);
      // 잔해 (벽이 있던 자리에 흩어진 돌무더기)
      const rb = hor ? { x: h0, y: q.y - 10, w: h1 - h0, h: q.h + 20 } : { x: q.x - 10, y: h0, w: q.w + 20, h: h1 - h0 };
      const dc = { k: "rubble", ...rb, fl: q.fl || 0, b: q.b, fr: q.fr, seed: q.id };
      dc.wb = worldBox(s, dc);
      s.decos.push(dc);
      const bb = q.b && s.buildings.find((x) => x.id === q.b);
      if (bb && !(q.fl || 0)) bb.broke = true;
      n++;
    }
    // 길찾기 지도에서 그 자리를 다시 계산
    for (const B of touched) {
      const ax = Math.max(0, Math.floor((B.x - 16) / NC)), bx = Math.min(N.cols - 1, Math.floor((B.x + B.w + 16) / NC));
      const ay = Math.max(0, Math.floor((B.y - 16) / NC)), by = Math.min(N.rows - 1, Math.floor((B.y + B.h + 16) / NC));
      for (let yy = ay; yy <= by; yy++) for (let xx = ax; xx <= bx; xx++) N.blk[fl * N.n + xx + yy * N.cols] = navBlocked(s, fl, (xx + 0.5) * NC, (yy + 0.5) * NC) ? 1 : 0;
    }
    if (n) s.rv = (s.rv || 0) + 1;
    return n;
  }

  /** 탈출 지점 등을 위해 그 주변 장애물·건물을 통째로 치움 */
  function clearArea(s, x, y, r) {
    const gone = new Set();
    for (const b of s.buildings) if (inside(s, b, x, y, r)) gone.add(b.id);
    s.buildings = s.buildings.filter((b) => !gone.has(b.id));
    s.stairs = s.stairs.filter((st) => !gone.has(st.b));
    s.decos = s.decos.filter((d) => !gone.has(d.b));
    s.rects = s.rects.filter((q) => {
      if (q.b && gone.has(q.b)) return false;
      return !circleHitsRect(s, x, y, r, q);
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
      if (!buildingOn(s, cx, cy, f)) return true;
    }
    const m = 6;
    if (!f && outside(s, cx, cy, m)) return true;
    return eachNear(s, cx, cy, 20, f,
      (o) => (cx - o.x) ** 2 + (cy - o.y) ** 2 < (o.r + m) ** 2,
      (q) => q.k !== "door" && q.k !== "barricade" && inside(s, q, cx, cy, navM(q)));
  }
  function buildNav(s, I) {
    const cols = Math.ceil(C.WORLD_W / NC), rows = Math.ceil(C.WORLD_H / NC), n = cols * rows;
    let F = 1;
    for (const b of s.buildings) F = Math.max(F, b.floors || 1, b.basement !== undefined ? b.basement + 1 : 1);
    const blk = new Uint8Array(F * n);
    // 2층 이상은 건물 안만 갈 수 있음
    for (let f = 1; f < F; f++) {
      blk.fill(1, f * n, (f + 1) * n);
      for (const b of s.buildings) {
        if (!hasFloor(b, f)) continue;
        const B = b.wb || b;
        for (let y = Math.max(0, Math.floor(B.y / NC)); y <= Math.min(rows - 1, Math.floor((B.y + B.h) / NC)); y++)
          for (let x = Math.max(0, Math.floor(B.x / NC)); x <= Math.min(cols - 1, Math.floor((B.x + B.w) / NC)); x++)
            if (inside(s, b, (x + 0.5) * NC, (y + 0.5) * NC)) blk[f * n + x + y * cols] = 0;
      }
    }
    const m = 6;
    for (const q of s.rects) {
      if (q.dead || q.k === "door" || q.k === "barricade") continue; // 문·바리케이드는 길로 침 (좀비가 부수고 들어옴)
      const f = q.fl || 0, m = navM(q);
      const B = q.wb || q;
      for (let y = Math.max(0, Math.floor((B.y - m) / NC)); y <= Math.min(rows - 1, Math.floor((B.y + B.h + m) / NC)); y++)
        for (let x = Math.max(0, Math.floor((B.x - m) / NC)); x <= Math.min(cols - 1, Math.floor((B.x + B.w + m) / NC)); x++)
          if (inside(s, q, (x + 0.5) * NC, (y + 0.5) * NC, m)) blk[f * n + x + y * cols] = 1;
    }
    // 맵 경계 밖 (절벽)
    if (s.bound) for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (outside(s, (x + 0.5) * NC, (y + 0.5) * NC, m)) blk[x + y * cols] = 1;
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
      if (st.to >= F) continue;
      // 계단 축을 따라 a0 → a1 방향으로 가며 처음 나오는 빈칸 (난간 너머 칸을 고르지 않게)
      const g0 = geo(st), SF = frameOf(s, st);
      const g = { ...g0, pt: (a, cc) => { const p = g0.pt(a, cc); return toW(SF, p.x, p.y); } };
      const along = (k, a0, a1) => {
        const sg = a1 > a0 ? 1 : -1;
        for (let a = a0; sg * (a1 - a) >= 0; a += sg * 6) {
          const p = g.pt(a, g.cm), i = k * n + clamp(Math.floor(p.x / NC), 0, cols - 1) + clamp(Math.floor(p.y / NC), 0, rows - 1) * cols;
          if (!blk[i]) return i;
        }
        return -1;
      };
      // 계단 중간에서 층이 바뀌므로, 계단 위 칸끼리 이어줌 (앞으로 걸어가면 자연히 층이 바뀜)
      const T1 = g.pt(g.L * 0.75, g.cm), T2 = g.pt(g.L * 0.25, g.cm);
      // 계단 위의 칸마다 다리를 놓아, 계단 어디에 있든 앞으로(또는 뒤로) 계속 걷게 함
      const cellsOn = (k, a0, a1) => {
        const out = new Set();
        for (let a = a0; a <= a1; a += 6) {
          const p = g.pt(a, g.cm), i = k * n + clamp(Math.floor(p.x / NC), 0, cols - 1) + clamp(Math.floor(p.y / NC), 0, rows - 1) * cols;
          if (!blk[i]) out.add(i);
        }
        return out;
      };
      const upTo = along(st.to, g.L * 0.75, g.L - 6), downTo = along(st.fl, g.L * 0.25, 6);
      for (const c of cellsOn(st.fl, g.L * 0.3, g.L - 6)) link(c, upTo, T1.x, T1.y);
      for (const c of cellsOn(st.to, 6, g.L * 0.7)) link(c, downTo, T2.x, T2.y);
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
      const pcx = clamp(Math.floor(p.x / NC), 0, cols - 1), pcy = clamp(Math.floor(p.y / NC), 0, rows - 1), base = (p.fl || 0) * n;
      const c = base + pcx + pcy * cols;
      if (dist[c] !== 0) { dist[c] = 0; q[tail++] = c; }
      // 플레이어 칸이 가구 가장자리에 걸려 막힌 칸이면 주변 빈칸에서도 출발
      // (칸이 비었어도 사방이 막힌 외딴 칸이면 마찬가지)
      let lone = !blk[c];
      for (let k = 0; k < 8 && lone; k++) {
        const nx = pcx + DIRS[k][0], ny = pcy + DIRS[k][1];
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || blk[base + nx + ny * cols]) continue;
        if (k >= 4 && (blk[base + nx + pcy * cols] || blk[base + pcx + ny * cols])) continue; // 모서리는 못 빠져나감
        lone = false;
      }
      if (blk[c] || lone) for (let r = 1, got = 0; r <= 2 && !got; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const nx = pcx + dx, ny = pcy + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const ni = base + nx + ny * cols;
        if (!blk[ni] && dist[ni] !== 0) { dist[ni] = 0; q[tail++] = ni; got = 1; }
      }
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

  return { BASE, hasFloor, floorName, floorHeight, geo, generate, pushOut, blocked, hitAt, rectsNear, buildingAt, buildingOn, stairs, destroyRect, breakWalls, boxNear, addRect, rectFree, clearArea, updateFlow, steer, index,
    toL, toW, frameOf, inside, center, doorNear, useDoor, outside, inPoly };
})();

if (typeof module !== "undefined") module.exports = EFD;
