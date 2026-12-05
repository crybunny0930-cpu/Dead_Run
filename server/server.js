/* =====================================================================
 * server.js — 멀티플레이 서버 (Node.js)
 * ---------------------------------------------------------------------
 *  실행:  npm install   (처음 한 번)
 *         npm start     → http://localhost:8080 에서 게임이 열림
 *
 *  하는 일
 *   1) 게임 파일(index.html, js/, audio/, icons/)을 웹페이지로 보여줌
 *   2) /ws 주소로 WebSocket 연결을 받아 방(최대 4명)을 만들고
 *   3) 방마다 sim.js를 1초에 60번 돌림 (진짜 판정은 서버가 함)
 *   4) 플레이어는 "입력"만 보내고, 서버는 1초에 20번 "스냅숏"을 돌려줌
 * ===================================================================== */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

global.EFD = {};
const ROOT = path.join(__dirname, "..");
require(path.join(ROOT, "js/config.js"));
require(path.join(ROOT, "js/world.js"));
require(path.join(ROOT, "js/sim.js"));
const { trackMap, mapDelta, snapFor, encode } = require("./snap.js");
const C = EFD.CONFIG, Sim = EFD.Sim;

const PORT = +process.env.PORT || 8080;
const PROTOCOL = 1;          // 클라이언트와 서버 버전이 다르면 접속을 막음
const MAX_PLAYERS = 4;
const SNAP_EVERY = 3;        // 3틱마다 = 1초에 20번
const TICK_MS = 1000 / C.TICK_RATE;

// ── 1) 게임 파일 보여주기 ───────────────────────────────
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".json": "application/json", ".webmanifest": "application/manifest+json" };
const PUBLIC = ["js", "audio", "icons"]; // 이 폴더와 index.html 만 공개 (server/, node_modules 는 숨김)
const server = http.createServer((req, res) => {
  let url = decodeURIComponent((req.url || "/").split("?")[0]);
  if (url === "/health") { res.writeHead(200, { "content-type": "text/plain" }); res.end(`ok rooms=${rooms.size}`); return; }
  if (url === "/") url = "/index.html";
  const rel = path.normalize(url).replace(/^[/\\]+/, "");
  const top = rel.split(/[/\\]/)[0];
  if (rel.includes("..") || !(rel === "index.html" || PUBLIC.includes(top))) { res.writeHead(404); res.end("not found"); return; }
  fs.readFile(path.join(ROOT, rel), (err, buf) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(rel)] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(buf);
  });
});

// ── 2) 방 ──────────────────────────────────────────────
const rooms = new Map();     // 코드 → 방
let nextUser = 1;
const CODE_CH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 헷갈리는 글자(I, O, 0, 1) 빼고
function newCode() {
  for (;;) {
    let c = "";
    for (let i = 0; i < 4; i++) c += CODE_CH[Math.floor(Math.random() * CODE_CH.length)];
    if (!rooms.has(c)) return c;
  }
}
function send(c, obj) { if (c.ws.readyState === 1) c.ws.send(typeof obj === "string" ? obj : JSON.stringify(obj)); }
function roomInfo(room) {
  return {
    t: "room", code: room.code, started: !!room.state,
    host: room.host,
    players: [...room.clients.values()].map((c) => ({ id: c.id, name: c.name, host: c.id === room.host })),
  };
}
function broadcastRoom(room) { const m = roomInfo(room); for (const c of room.clients.values()) send(c, Object.assign({ you: c.id }, m)); }

function cleanName(n) { return String(n || "").replace(/[<>&"'`\u0000-\u001f]/g, "").trim().slice(0, 12) || "생존자"; }
function cleanMeta(m) {
  const out = {};
  if (m && typeof m === "object") for (const x of C.META) { const v = Math.floor(+m[x.id] || 0); if (v > 0) out[x.id] = Math.min(v, x.max); }
  return out;
}
// 입력은 믿지 않고 모양만 확인 (숫자는 숫자로, 가방 조작은 8개까지)
function cleanCmd(c) {
  if (!c || typeof c !== "object") return null;
  const num = (v, lim) => (typeof v === "number" && isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);
  const o = { mx: num(c.mx, 1), my: num(c.my, 1), a: num(c.a, 10), fire: !!c.fire };
  if (c.dash) o.dash = true;
  if (c.reload) o.reload = true;
  if (c.use) o.use = true;
  if (Array.isArray(c.act) && c.act.length) o.act = c.act.slice(0, 8).filter((a) => a && typeof a === "object" && typeof a.op === "string");
  return o;
}
// 밀린 입력 두 개를 하나로 (움직임은 나중 것, "한 번 누르기"는 둘 다 살림)
function mergeCmd(a, b) {
  const o = Object.assign({}, b);
  if (a.dash) o.dash = true;
  if (a.reload) o.reload = true;
  if (a.use) o.use = true;
  if (a.act || b.act) o.act = [...(a.act || []), ...(b.act || [])].slice(0, 8);
  return o;
}

function startGame(room) {
  const seed = (Math.random() * 4294967296) >>> 0;
  const list = [...room.clients.values()].map((c) => ({ id: c.id, name: c.name, meta: c.meta }));
  const s = Sim.createState({ seed, players: list });
  room.state = s;
  room.events = s.events.splice(0);
  room.map = trackMap(s);
  room.tickAcc = 0;
  room.next = performance.now();
  room.overAt = 0;
  for (const c of room.clients.values()) { c.q = []; c.ack = 0; c.last = { mx: 0, my: 0, a: 0, fire: false }; c.lastRecv = 0; c.inGame = true; }
  const json = JSON.stringify(s); // 전체 상태는 한 번만 문자열로 만들어 모두에게
  for (const c of room.clients.values()) send(c, `{"t":"start","pid":${JSON.stringify(c.id)},"state":${json}}`);
  broadcastRoom(room);
  console.log(`[${room.code}] 시작: ${list.map((p) => p.name).join(", ")} (seed ${seed})`);
}

function stepRoom(room) {
  const s = room.state;
  const inputs = {};
  for (const c of room.clients.values()) {
    if (!c.inGame || !s.players[c.id]) continue;
    while (c.q.length > 3) { const a = c.q.shift(); c.q[0].c = mergeCmd(a.c, c.q[0].c); }
    if (c.q.length) {
      const x = c.q.shift();
      inputs[c.id] = x.c; c.ack = x.seq; c.last = x.c;
    } else if (performance.now() - c.lastRecv < 300) inputs[c.id] = { mx: c.last.mx, my: c.last.my, a: c.last.a, fire: c.last.fire }; // 입력이 조금 늦으면 직전 움직임 유지
    else inputs[c.id] = { mx: 0, my: 0, a: c.last.a, fire: false };                                 // 한참 안 오면(탭 전환 등) 멈춤
  }
  Sim.step(s, inputs);
  if (s.events.length) { for (const e of s.events) room.events.push(e); s.events.length = 0; }
  room.tickAcc++;
  if (room.tickAcc % SNAP_EVERY === 0 || Sim.isOver(s)) sendSnaps(room);
  if (Sim.isOver(s) && !room.overAt) room.overAt = performance.now();
}

function sendSnaps(room) {
  const s = room.state;
  const evs = room.events; room.events = [];
  const map = mapDelta(s, room.map, evs.some((e) => e.t === "wallbreak"));
  for (const c of room.clients.values()) {
    if (!c.inGame) continue;
    send(c, encode(snapFor(s, c.id, c.ack, evs, map)));
  }
}

function endGame(room) {
  room.state = null;
  for (const c of room.clients.values()) c.inGame = false;
  broadcastRoom(room);
  console.log(`[${room.code}] 판 종료 → 대기실`);
}

function leaveRoom(c) {
  const room = c.room;
  if (!room) return;
  c.room = null;
  room.clients.delete(c.id);
  if (room.state && room.state.players[c.id]) {
    const p = room.state.players[c.id];
    if (p.alive) { p.alive = false; p.hp = 0; }
    room.state.events.push({ t: "pleft", pid: c.id, name: c.name, x: p.x, y: p.y });
  }
  if (!room.clients.size) { rooms.delete(room.code); console.log(`[${room.code}] 빈 방 삭제`); return; }
  if (room.host === c.id) room.host = room.clients.keys().next().value; // 방장이 나가면 다음 사람이 방장
  broadcastRoom(room);
}

// ── 3) WebSocket ───────────────────────────────────────
const wss = new WebSocketServer({ server, path: "/ws", perMessageDeflate: { threshold: 512 }, maxPayload: 64 * 1024 });
wss.on("connection", (ws) => {
  const c = { ws, id: "u" + nextUser++, name: "생존자", meta: {}, room: null, q: [], ack: 0, last: null, inGame: false, hello: false };
  ws.on("message", (data) => {
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m !== "object") return;
    if (m.t === "hello") {
      if (m.v !== PROTOCOL) { send(c, { t: "err", msg: "게임 버전이 서버와 다릅니다. 새로고침 해 주세요." }); return; }
      c.name = cleanName(m.name); c.meta = cleanMeta(m.meta); c.hello = true;
      send(c, { t: "hi", you: c.id });
      return;
    }
    if (!c.hello) return;
    const room = c.room;
    switch (m.t) {
      case "create": {
        if (room) leaveRoom(c);
        const r = { code: newCode(), clients: new Map(), host: c.id, state: null, events: [] };
        rooms.set(r.code, r);
        r.clients.set(c.id, c); c.room = r;
        broadcastRoom(r);
        console.log(`[${r.code}] 방 만듦: ${c.name}`);
        break;
      }
      case "join": {
        const r = rooms.get(String(m.code || "").toUpperCase().trim());
        if (!r) { send(c, { t: "err", msg: "그런 방이 없습니다. 코드를 확인해 주세요." }); break; }
        if (r.state) { send(c, { t: "err", msg: "이미 게임이 진행 중인 방입니다." }); break; }
        if (r.clients.size >= MAX_PLAYERS) { send(c, { t: "err", msg: `방이 가득 찼습니다 (최대 ${MAX_PLAYERS}명).` }); break; }
        if (room) leaveRoom(c);
        r.clients.set(c.id, c); c.room = r;
        broadcastRoom(r);
        break;
      }
      case "start":
        if (room && room.host === c.id && !room.state) startGame(room);
        break;
      case "in": {
        if (!room || !room.state || !c.inGame || !Array.isArray(m.q)) break;
        c.lastRecv = performance.now();
        for (const x of m.q.slice(0, 30)) {
          const cmd = Array.isArray(x) && cleanCmd(x[1]);
          if (cmd && typeof x[0] === "number") c.q.push({ seq: x[0], c: cmd });
        }
        if (c.q.length > 40) c.q.splice(0, c.q.length - 40); // 너무 밀리면 오래된 것 버림
        break;
      }
      case "leave":
        leaveRoom(c);
        send(c, { t: "left" });
        break;
      case "ping":
        send(c, { t: "pong", c: m.c });
        break;
    }
  });
  ws.on("close", () => leaveRoom(c));
  ws.on("error", () => {});
});

// ── 4) 게임 루프 (방마다 60틱) ─────────────────────────
setInterval(() => {
  const now = performance.now();
  for (const room of rooms.values()) {
    if (!room.state) continue;
    if (room.overAt) { if (now - room.overAt > 4000) endGame(room); continue; }
    let n = 0;
    while (room.next <= now && n < 6) { stepRoom(room); room.next += TICK_MS; n++; if (room.overAt) break; }
    if (n >= 6) room.next = now; // 서버가 많이 밀리면 따라잡기를 포기 (느려지는 대신 멈추지 않게)
  }
}, 4);

server.listen(PORT, () => console.log(`데드 런 서버: http://localhost:${PORT}  (WebSocket: /ws)`));
