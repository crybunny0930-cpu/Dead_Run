/* =====================================================================
 * snap.js — 서버가 클라이언트에게 보낼 "스냅숏(지금 게임 상태)"을 만드는 곳
 * ---------------------------------------------------------------------
 * 게임 상태 전체는 약 480KB라서 매번 보내면 너무 무겁습니다. 그래서:
 *  - 시작할 때 한 번만 전체를 보냄 (압축하면 약 140KB)
 *  - 그 뒤로는 1초에 20번, "움직이는 것"과 "바뀐 것"만 보냄
 *     · 좀비·총알·바닥 아이템은 그 플레이어 근처 것만
 *     · 맵(벽·가구·보관함)은 부서지거나 내용물이 바뀐 것만
 *     · 숫자는 소수점 둘째 자리까지만
 * ===================================================================== */

// 시작 뒤에도 바뀔 수 있는 맵 목록 (설치물·벽 붕괴·탈출 지점 정리 등)
const MAP_KEYS = ["rects", "frames", "decos", "buildings", "stairs", "obstacles", "roads", "blocks", "lots", "canopies"];
// 화면에 필요한 좀비 정보만 (길찾기·타이머 같은 서버 전용 값은 뺌)
const ENEMY_KEYS = ["id", "type", "x", "y", "r", "fl", "hp", "maxHp", "flash", "st", "dx", "dy", "fuse", "wa", "hunt", "alertT", "a", "big"];
const VIEW = 1900;      // 이 거리 안의 좀비·총알만 보냄
const ITEM_VIEW = 2600; // 바닥 아이템은 조금 더 멀리까지

function rectSig(q) {
  return `${q.hp}|${q.dead ? 1 : 0}${q.open ? 1 : 0}${q.broken ? 1 : 0}|${q.inv ? JSON.stringify(q.inv) : q.inv === null ? "n" : ""}`;
}
const rectPart = (q) => ({ hp: q.hp, dead: !!q.dead, open: !!q.open, broken: !!q.broken, inv: q.inv === undefined ? undefined : q.inv });

/** 방마다 하나: 지금까지 보낸 맵 상태를 기억 */
function trackMap(s) {
  const t = { arr: {}, len: {}, sig: s.rects.map(rectSig) };
  for (const k of MAP_KEYS) { t.arr[k] = s[k]; t.len[k] = s[k].length; }
  return t;
}

/** 지난번 이후 바뀐 맵 부분. 아무것도 없으면 null */
function mapDelta(s, t, wallbreak) {
  const d = {};
  let any = false;
  for (const k of MAP_KEYS) {
    const a = s[k];
    if (a !== t.arr[k] || a.length < t.len[k]) {
      (d.full = d.full || {})[k] = a;
      t.arr[k] = a; t.len[k] = a.length;
      if (k === "rects") t.sig = a.map(rectSig);
      any = true;
    } else if (k === "rects") {
      const ch = [];
      for (let i = 0; i < t.len.rects; i++) {
        const g = rectSig(a[i]);
        if (g !== t.sig[i]) { t.sig[i] = g; ch.push([i, rectPart(a[i])]); }
      }
      if (ch.length) { d.rc = ch; any = true; }
      if (a.length > t.len.rects) {
        d.rt = a.slice(t.len.rects);
        for (const q of d.rt) t.sig.push(rectSig(q));
        t.len.rects = a.length; any = true;
      }
    } else if (a.length > t.len[k]) {
      (d.tail = d.tail || {})[k] = a.slice(t.len[k]);
      t.len[k] = a.length; any = true;
    }
  }
  // 벽이 무너지면 건물 모양(부서진 표시)도 다시 보냄
  if (wallbreak && !(d.full && d.full.buildings)) { (d.full = d.full || {}).buildings = s.buildings; any = true; }
  return any ? d : null;
}

/** 숫자, 문자, 작은 값(escape)만 — 배열·플레이어는 따로 */
function scalars(s) {
  const g = {};
  for (const k in s) {
    const v = s[k];
    if (k === "events" || k === "seed" || k === "rng") continue;
    if (v === null || typeof v !== "object") g[k] = v;
  }
  g.escape = s.escape;
  return g;
}

const slimEnemy = (e) => { const o = {}; for (const k of ENEMY_KEYS) if (e[k] !== undefined) o[k] = e[k]; return o; };
const slimBullet = (b) => { const o = Object.assign({}, b); delete o.hit; return o; };

/** 이 플레이어가 볼 위치: 살아 있으면 자기, 죽었으면 관전 중인 동료 */
function viewOf(s, pid) {
  const me = s.players[pid];
  if (me && me.alive) return me;
  for (const id of Object.keys(s.players).sort()) if (s.players[id].alive) return s.players[id];
  return me || { x: 0, y: 0 };
}

/** 한 사람에게 보낼 스냅숏 (아직 JSON 아님) */
function snapFor(s, pid, ack, events, map) {
  const v = viewOf(s, pid);
  const near = (R) => (o) => (o.x - v.x) ** 2 + (o.y - v.y) ** 2 < R * R;
  const nv = near(VIEW), ni = near(ITEM_VIEW);
  const players = {};
  for (const id in s.players) { const p = Object.assign({}, s.players[id]); delete p.prevFire; players[id] = p; }
  return {
    t: "s", k: s.tick, ack,
    g: scalars(s),
    p: players,
    e: s.enemies.filter((e) => nv(e) || e.id === s.boss).map(slimEnemy),
    b: s.bullets.filter(nv).map(slimBullet),
    eb: s.ebullets.filter(nv),
    n: s.nades, f: s.fires, tr: s.traps,
    it: s.items.filter(ni),
    ev: events,
    m: map,
  };
}

/** JSON으로: 소수는 둘째 자리까지 */
function encode(o) {
  return JSON.stringify(o, (k, v) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v));
}

module.exports = { trackMap, mapDelta, snapFor, encode, MAP_KEYS };
