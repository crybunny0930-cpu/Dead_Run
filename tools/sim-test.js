// 화면 없이 게임 규칙만 돌려보는 테스트 (node tools/sim-test.js)
require("../js/config.js");
require("../js/world.js");
const EFD = require("../js/sim.js");
const C = EFD.CONFIG, Sim = EFD.Sim;

function run(seed, nPlayers, godMode) {
  const players = Array.from({ length: nPlayers }, (_, i) => ({ id: "p" + (i + 1), name: "봇" + (i + 1) }));
  const s = Sim.createState({ seed, players });
  let maxEnemies = 0, evCount = {};
  const t0 = Date.now();
  for (let i = 0; i < 60 * 60 * 10 && !Sim.isOver(s); i++) {
    const inputs = {};
    for (const id in s.players) {
      const p = s.players[id];
      if (godMode) { p.hp = p.maxHp; }
      // 가장 가까운 좀비를 조준하고, 반대 방향/탈출 지점으로 이동
      let best = null, bd = 1e9;
      for (const e of s.enemies) { const d = Math.hypot(e.x - p.x, e.y - p.y); if (d < bd) { bd = d; best = e; } }
      let mx = 0, my = 0, a = p.a;
      if (best) { a = Math.atan2(best.y - p.y, best.x - p.x); if (bd < 250) { mx = -Math.cos(a); my = -Math.sin(a); } }
      if (s.escape) { mx = s.escape.x - p.x; my = s.escape.y - p.y; const l = Math.hypot(mx, my) || 1; mx /= l; my /= l; }
      inputs[id] = { mx, my, a, fire: !!best && bd < 600, dash: bd < 60 && i % 20 === 0 };
      if (p.choices) Sim.applyChoice(s, id, i % p.choices.length);
    }
    Sim.step(s, inputs);
    maxEnemies = Math.max(maxEnemies, s.enemies.length);
    for (const e of s.events) evCount[e.t] = (evCount[e.t] || 0) + 1;
    s.events.length = 0;
    // 직렬화 가능 확인 (가끔)
    if (i % 3000 === 0) JSON.parse(JSON.stringify(s));
  }
  const ms = Date.now() - t0;
  const p = s.players.p1;
  console.log(`seed=${seed} players=${nPlayers} god=${godMode} → phase=${s.phase} wave=${s.wave + 1} time=${s.time.toFixed(1)}s ` +
    `lvl=${p.level} kills=${p.kills} scrap=${s.scrap} maxEnemies=${maxEnemies} boss=${s.bossKilled} ` +
    `stateBytes=${JSON.stringify(s).length} ${ms}ms`);
  console.log("  events:", JSON.stringify(evCount));
  return s;
}

run(1, 1, false);
run(2, 1, true);
run(3, 2, true);
// 결정성: 같은 seed + 같은 입력 = 같은 결과
const a = run(7, 1, true), b = run(7, 1, true);
console.log("deterministic:", JSON.stringify(a) === JSON.stringify(b));
