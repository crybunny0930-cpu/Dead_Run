/* =====================================================================
 * net.js — 멀티플레이 클라이언트 (서버와 대화하는 쪽)
 * ---------------------------------------------------------------------
 *  - 서버가 진짜 게임을 돌리고, 여기서는 "입력"을 보내고 "스냅숏"을 받아
 *    내 화면의 state(거울 사본)를 서버와 똑같이 맞춥니다.
 *  - 예측: 내 캐릭터는 서버 답을 기다리지 않고 바로 움직여 보여줌.
 *    서버 답이 오면 그 위치에서 아직 확인 안 된 입력을 다시 적용(보정).
 *  - 보간: 다른 플레이어와 좀비는 스냅숏 사이를 부드럽게 이어서 그림.
 *
 *   const net = EFD.Net.connect(url, { name, meta });
 *   net.on("room", fn) / on("start", fn) / on("err", fn) / on("close", fn)
 *   net.create() / net.join(code) / net.start() / net.leave()
 *   net.sendCmd(cmd)   // 매 틱: 입력 보내기 + 내 캐릭터 예측
 *   net.flush()        // 모아 둔 입력을 한 번에 전송 (매 프레임)
 *   net.takeEvents()   // 서버에서 온 효과·소리 이벤트
 *   net.interp()       // 그리기 직전: 좀비·동료 위치를 부드럽게
 * ===================================================================== */
var EFD = (globalThis.EFD = globalThis.EFD || {});

EFD.Net = (function () {
  const PROTOCOL = 1;
  const SNAP_MS = 50;       // 서버는 1초에 20번 보냄
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  /** 기본 서버 주소: 이 페이지를 보여준 서버 */
  function defaultUrl() {
    if (typeof location === "undefined" || !/^https?:$/.test(location.protocol)) return "ws://localhost:8080/ws";
    return (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws";
  }

  function connect(url, who) {
    const ls = {};
    const on = (t, fn) => { (ls[t] = ls[t] || []).push(fn); return api; };
    const emit = (t, m) => { for (const fn of ls[t] || []) fn(m); };
    let ws;
    try { ws = new WebSocket(url); } catch (e) { setTimeout(() => emit("close", { msg: "서버 주소가 올바르지 않습니다." }), 0); }

    const api = {
      url, state: null, pid: null, room: null, you: null, rtt: 0, open: false,
      on, create, join, start, leave, close, sendCmd, flush, takeEvents, interp, smooth: { x: 0, y: 0 },
    };
    let seq = 0, pending = [], outbox = [], events = [], snapAt = 0, pingT = null;

    function raw(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
    if (ws) {
      ws.onopen = () => {
        api.open = true;
        raw({ t: "hello", v: PROTOCOL, name: who.name, meta: who.meta });
        pingT = setInterval(() => raw({ t: "ping", c: now() }), 2000);
      };
      ws.onclose = () => {
        api.open = false; clearInterval(pingT);
        emit("close", { msg: api.state ? "서버와 연결이 끊어졌습니다." : "서버에 연결할 수 없습니다." });
      };
      ws.onerror = () => {};
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        switch (m.t) {
          case "hi": api.you = m.you; emit("hi", m); break;
          case "room": api.room = m; emit("room", m); break;
          case "err": emit("err", m); break;
          case "left": api.room = null; api.state = null; emit("left", m); break;
          case "pong": api.rtt = Math.round(now() - m.c); break;
          case "start":
            api.state = m.state; api.pid = m.pid;
            seq = 0; pending = []; outbox = []; events = []; snapAt = now();
            api.smooth.x = api.smooth.y = 0;
            emit("start", m);
            break;
          case "s": if (api.state) applySnap(m); break;
        }
      };
    }

    function create() { raw({ t: "create" }); }
    function join(code) { raw({ t: "join", code }); }
    function start() { raw({ t: "start" }); }
    function leave() { raw({ t: "leave" }); api.state = null; }
    function close() { clearInterval(pingT); if (ws) { ws.onclose = null; ws.close(); } api.open = false; }

    // ── 입력 보내기 + 내 캐릭터 예측 ──
    function sendCmd(cmd) {
      const s = api.state;
      if (!s) return;
      seq++;
      outbox.push([seq, cmd]);
      pending.push({ seq, cmd });
      if (pending.length > 180) pending.shift();
      const me = s.players[api.pid];
      if (me) EFD.Sim.predictMove(s, me, cmd);
    }
    function flush() {
      if (!outbox.length) return;
      raw({ t: "in", q: outbox });
      outbox = [];
    }
    function takeEvents() { const e = events; events = []; return e; }

    // ── 스냅숏 적용 ──
    function applySnap(m) {
      const s = api.state;
      applyMap(s, m.m);
      Object.assign(s, m.g);

      // 플레이어
      const old = s.players;
      for (const id in m.p) {
        const np = m.p[id], op = old[id];
        if (id === api.pid) {
          // 서버가 확인한 위치에서, 아직 확인 안 된 입력을 다시 적용
          const bx = op ? op.x + api.smooth.x : np.x, by = op ? op.y + api.smooth.y : np.y, bfl = op ? op.fl : np.fl;
          pending = pending.filter((x) => x.seq > m.ack);
          s.players[id] = np;
          for (const x of pending) EFD.Sim.predictMove(s, np, x.cmd);
          // 작은 차이는 순간이동 대신 몇 프레임에 걸쳐 따라잡음
          const dx = bx - np.x, dy = by - np.y;
          if (bfl === np.fl && dx * dx + dy * dy < 80 * 80) { api.smooth.x = dx; api.smooth.y = dy; }
          else api.smooth.x = api.smooth.y = 0;
        } else {
          lerpFrom(np, op);
          s.players[id] = np;
        }
      }
      // 좀비 · 수류탄: 같은 id면 지금 보이는 위치에서 새 위치로 이어서
      s.enemies = byId(m.e, s.enemies);
      s.nades = byId(m.n, s.nades);
      s.bullets = m.b; s.ebullets = m.eb;
      s.fires = m.f; s.traps = m.tr; s.items = m.it;
      snapAt = now();
      for (const e of m.ev) events.push(e);
      if (events.length > 400) events.splice(0, events.length - 400); // 탭이 꺼져 있던 동안 쌓인 것은 버림
    }
    function lerpFrom(n, o) {
      if (o && (o.fl || 0) === (n.fl || 0) && (o.x - n.x) ** 2 + (o.y - n.y) ** 2 < 300 * 300) { n._fx = o.x; n._fy = o.y; }
      else { n._fx = n.x; n._fy = n.y; }
      n._tx = n.x; n._ty = n.y;
      n.x = n._fx; n.y = n._fy;
    }
    function byId(list, prev) {
      const map = new Map();
      for (const o of prev) map.set(o.id, o);
      for (const o of list) lerpFrom(o, map.get(o.id));
      return list;
    }

    // ── 그리기 직전: 보간 · 총알 앞으로 · 내 위치 보정 ──
    let lastI = now();
    function interp() {
      const s = api.state;
      if (!s) return;
      const t = now(), dt = Math.min(0.1, (t - lastI) / 1000);
      lastI = t;
      const k = Math.min(1, (t - snapAt) / SNAP_MS);
      const mv = (o) => { if (o._tx !== undefined) { o.x = o._fx + (o._tx - o._fx) * k; o.y = o._fy + (o._ty - o._fy) * k; } };
      for (const e of s.enemies) mv(e);
      for (const n of s.nades) mv(n);
      for (const id in s.players) if (id !== api.pid) mv(s.players[id]);
      for (const b of s.bullets) { b.x += b.vx * dt; b.y += b.vy * dt; }
      for (const b of s.ebullets) { b.x += b.vx * dt; b.y += b.vy * dt; }
      const f = Math.pow(0.0005, dt); // 보정 차이를 약 0.3초에 걸쳐 0으로
      api.smooth.x *= f; api.smooth.y *= f;
    }

    return api;
  }

  /** 맵 변화 적용 (부서진 가구, 열린 문, 보관함 내용물, 새 설치물, 무너진 벽…) */
  function applyMap(s, d) {
    if (!d) return;
    if (d.full) for (const k in d.full) s[k] = d.full[k];
    if (d.tail) for (const k in d.tail) {
      if (k === "frames") for (const f of d.tail[k]) s.frames.push(f); // 좌표계는 번호로 찾으므로 그대로 이어 붙임
      else s[k] = s[k].concat(d.tail[k]);                              // 새 배열 → 충돌 목록·화면이 다시 만들어짐
    }
    if (d.rc) for (const [i, part] of d.rc) {
      const q = s.rects[i];
      if (!q) continue;
      q.hp = part.hp; q.dead = part.dead; q.open = part.open; q.broken = part.broken;
      if ("inv" in part) q.inv = part.inv;
    }
    if (d.rt) s.rects = s.rects.concat(d.rt);
  }

  return { connect, defaultUrl, applyMap, PROTOCOL };
})();

if (typeof module !== "undefined") module.exports = EFD;
