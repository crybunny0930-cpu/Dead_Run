// 멀티플레이 자동 테스트: 서버를 띄우고 가상 플레이어 2명이 접속해 같이 움직여 봄
//   node tools/net-test.js
const { spawn } = require("child_process");
const path = require("path");
global.EFD = {};
const ROOT = path.join(__dirname, "..");
for (const f of ["config", "world", "sim", "net"]) require(path.join(ROOT, "js", f + ".js"));
const PORT = 18000 + Math.floor(Math.random() * 1000);
const srv = spawn(process.execPath, [path.join(ROOT, "server/server.js")], { env: { ...process.env, PORT }, stdio: ["ignore", "pipe", "inherit"] });
srv.stdout.on("data", (d) => process.stdout.write("  [서버] " + d));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error("시간 초과"); await wait(20); } };
let bytes = 0;
(async () => {
  await wait(600);
  const url = `ws://localhost:${PORT}/ws`;
  const A = EFD.Net.connect(url, { name: "에이", meta: { m_hp: 1 } });
  const B = EFD.Net.connect(url, { name: "비", meta: {} });
  const errs = [];
  for (const n of [A, B]) n.on("err", (m) => errs.push(m.msg));
  await until(() => A.you && B.you);
  A.create();
  await until(() => A.room);
  console.log("방 코드:", A.room.code);
  B.join("zzzz"); await wait(200);
  console.log("없는 방 참가 →", errs.shift());
  B.join(A.room.code.toLowerCase());
  await until(() => A.room.players.length === 2 && B.room);
  console.log("대기실:", A.room.players.map((p) => p.name + (p.host ? "(방장)" : "")).join(", "));
  B.start(); await wait(200);
  console.log("방장이 아닌 사람의 시작 무시:", !A.state && !B.state);
  A.start();
  await until(() => A.state && B.state, 8000);
  console.log("시작! 맵 사각형 수 A/B:", A.state.rects.length, B.state.rects.length, "pid:", A.pid, B.pid);

  // 60Hz로 입력: A는 오른쪽, B는 아래로 3초
  const t0 = Date.now();
  let ticks = 0;
  while (Date.now() - t0 < 3000) {
    const due = Math.floor((Date.now() - t0) / (1000 / 60));
    while (ticks < due) {
      A.sendCmd({ mx: 1, my: 0, a: 0, fire: false });
      B.sendCmd({ mx: 0, my: 1, a: 1.57, fire: ticks % 20 < 10, act: ticks === 30 ? [{ op: "sel", i: 0 }] : undefined, dash: ticks === 60 });
      ticks++;
    }
    A.flush(); B.flush(); A.interp(); B.interp();
    await wait(8);
  }
  // 멈추고 서버가 따라잡을 때까지
  for (let i = 0; i < 30; i++) { A.sendCmd({ mx: 0, my: 0, a: 0 }); B.sendCmd({ mx: 0, my: 0, a: 1.57 }); }
  A.flush(); B.flush();
  await wait(1000);
  for (let i = 0; i < 10; i++) { A.interp(); B.interp(); await wait(20); }
  const aMe = A.state.players[A.pid], aSeenByB = B.state.players[A.pid];
  const bMe = B.state.players[B.pid], bSeenByA = A.state.players[B.pid];
  const d1 = Math.hypot(aMe.x - aSeenByB.x, aMe.y - aSeenByB.y), d2 = Math.hypot(bMe.x - bSeenByA.x, bMe.y - bSeenByA.y);
  console.log(`A 위치 (A 화면) ${aMe.x.toFixed(1)},${aMe.y.toFixed(1)} / (B 화면) ${aSeenByB.x.toFixed(1)},${aSeenByB.y.toFixed(1)} → 차이 ${d1.toFixed(2)}`);
  console.log(`B 위치 (B 화면) ${bMe.x.toFixed(1)},${bMe.y.toFixed(1)} / (A 화면) ${bSeenByA.x.toFixed(1)},${bSeenByA.y.toFixed(1)} → 차이 ${d2.toFixed(2)}`);
  console.log("A가 이동한 거리:", (aMe.x - EFD.CONFIG.WORLD_W / 2).toFixed(0), "px · B 총 쏜 횟수:", bMe.shots, "· 좀비(A 화면):", A.state.enemies.length, "· 단계:", A.state.phase, Math.ceil(A.state.phaseT) + "초");
  console.log("RTT:", A.rtt, "ms");
  const ok = d1 < 2 && d2 < 2 && aMe.x - EFD.CONFIG.WORLD_W / 2 > 300 && bMe.shots > 0;
  // B가 나가면 A 화면에서 B가 쓰러짐
  B.leave(); await wait(500);
  console.log("B 퇴장 후 A 화면의 B 생존:", A.state.players[B.pid].alive, "· 대기실 인원:", A.room.players.length);
  A.close(); B.close(); srv.kill();
  console.log(ok ? "통과" : "실패");
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
