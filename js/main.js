/* =====================================================================
 * main.js — 화면 전환, 게임 루프, 저장, HUD
 * ---------------------------------------------------------------------
 * 게임 루프는 "고정 시간 간격(1/60초)"으로 Sim.step을 부릅니다.
 * 화면이 120Hz든 30Hz든 게임 속도는 같고, 멀티플레이 서버와도 맞출 수 있어요.
 * ===================================================================== */
(function () {
  const C = EFD.CONFIG, Sim = EFD.Sim, R = EFD.Render, I = EFD.Input, A = EFD.Audio;
  const $ = (id) => document.getElementById(id);
  const SAVE_KEY = "efd-deadrun-v1";
  const PID = "p1"; // 내 플레이어 id (멀티플레이 땐 서버가 정해줌)

  // ── 저장 ──────────────────────────────────────────────
  function defaults() {
    return { scrap: 0, meta: {}, best: { wave: 0, wins: 0, kills: 0, runs: 0, fastest: 0 }, settings: { sfx: 0.7, bgm: 0.45, autoAim: true } };
  }
  function load() {
    const d = defaults();
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY)) || {};
      return { scrap: s.scrap || 0, meta: s.meta || {}, best: Object.assign(d.best, s.best), settings: Object.assign(d.settings, s.settings) };
    } catch (e) { return d; }
  }
  function store() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (e) {} }
  const save = load();
  A.setVolume({ sfx: save.settings.sfx, bgm: save.settings.bgm });

  // ── 상태 ──────────────────────────────────────────────
  let state = null;
  let mode = "title";       // title | play | over
  let paused = false;
  let acc = 0, last = performance.now();
  let endTimer = 0;
  let choiceShownAt = 0;
  let mapOpen = false;    // M키 지도 (열려 있어도 게임은 계속 진행 — 하드코어)

  // ── 화면 전환 ─────────────────────────────────────────
  const screens = ["title", "shop", "howto", "result", "pause", "levelup"];
  function show(id) {
    for (const s of screens) $(s).hidden = s !== id;
  }
  function toTitle() {
    mode = "title"; state = null; paused = false;
    document.body.classList.remove("playing");
    $("hud").hidden = true;
    show("title");
    refreshTitle();
    A.bgm("menu");
  }
  function refreshTitle() {
    $("titleScrap").textContent = `(⚙️ ${save.scrap})`;
    const b = save.best;
    $("bestLine").textContent = b.runs
      ? `최고 기록: 웨이브 ${b.wave}${b.wins ? ` · 탈출 성공 ${b.wins}회` : ""} · 최다 처치 ${b.kills}`
      : "첫 출격을 기다리는 중...";
    $("rotateHint").hidden = !(I.isTouch && innerHeight > innerWidth);
  }

  // ── 게임 시작 ─────────────────────────────────────────
  function startRun() {
    A.unlock();
    const seed = (Math.random() * 4294967296) >>> 0;
    state = Sim.createState({ seed, players: [{ id: PID, name: "나", meta: save.meta }] });
    R.setLocal(PID);
    R.reset(state);
    I.releaseAll();
    mode = "play"; paused = false; endTimer = 0; acc = 0; setMap(false);
    save.best.runs++; store();
    document.body.classList.add("playing");
    show(null);
    $("hud").hidden = false;
    $("hintL").hidden = $("hintR").hidden = !I.isTouch;
    setTimeout(() => { $("hintL").hidden = $("hintR").hidden = true; }, 7000);
    A.bgm("battle");
    drainEvents();
  }

  // ── 루프 ──────────────────────────────────────────────
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000) || 0;
    last = now;
    if (!state) { drawIdle(dt); return; }

    const me = state.players[PID];
    const choosing = mode === "play" && Sim.hasPendingChoice(state, PID);
    const frozen = paused || choosing;

    if (!frozen && (mode === "play" || mode === "over")) {
      acc += dt;
      let n = 0;
      while (acc >= Sim.DT && n < 6) { tick(); acc -= Sim.DT; n++; }
      if (n >= 6) acc = 0;
    } else acc = 0;

    if (choosing && $("levelup").hidden && !paused) openLevelUp();
    document.body.classList.toggle("choosing", choosing);

    if (mode === "play" && Sim.isOver(state)) {
      endTimer += dt;
      if (endTimer > 1.8) finishRun();
    }

    R.draw(state, frozen ? 0 : dt, { touch: I.isTouch, map: mapOpen && mode === "play" });
    updateHud(me);
  }

  // 타이틀 뒤 배경: 빈 사막을 천천히 보여줌
  let idleState = null;
  function drawIdle(dt) {
    if (!idleState) {
      idleState = Sim.createState({ seed: 4242, players: [{ id: PID }] });
      idleState.players[PID].alive = true;
      R.setLocal(PID); R.reset(idleState);
    }
    const p = idleState.players[PID];
    p.a += dt * 0.15;
    p.x = C.WORLD_W / 2 + Math.cos(performance.now() / 9000) * 300;
    p.y = C.WORLD_H / 2 + Math.sin(performance.now() / 9000) * 300;
    R.draw(idleState, dt, {});
  }

  function tick() {
    const me = state.players[PID];
    const scr = R.screenOf(me.x, me.y);
    const cmd = I.command(scr, autoAim(me));
    Sim.step(state, { [PID]: cmd });
    drainEvents();
  }

  function drainEvents() {
    for (const e of state.events) {
      R.onEvent(e, state);
      A.onEvent(e, PID);
      uiEvent(e);
    }
    state.events.length = 0;
  }

  // 터치·게임패드용 자동 조준: 사거리 안 가장 가까운 좀비
  function autoAim(me) {
    if (!save.settings.autoAim || !(I.isTouch || I.usingPad) || !me.alive) return null;
    let best = null, bd = Math.min(me.st.range, 560) ** 2;
    for (const e of state.enemies) {
      const d = (e.x - me.x) ** 2 + (e.y - me.y) ** 2;
      if (d < bd) { bd = d; best = e; }
    }
    return best ? Math.atan2(best.y - me.y, best.x - me.x) : null;
  }

  // ── 게임 이벤트 → 안내 문구 ────────────────────────────
  let bannerTimer = null;
  function banner(html, cls, ms) {
    const b = $("banner");
    b.innerHTML = html;
    b.className = "show " + (cls || "");
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => (b.className = cls || ""), ms || 2200);
  }
  function uiEvent(e) {
    switch (e.t) {
      case "wave":
        banner(`웨이브 ${e.n}<small>${e.n === C.WAVES.length ? "마지막 습격이다. 버텨라!" : "놈들이 몰려온다"}</small>`, e.n === C.WAVES.length ? "red" : "");
        break;
      case "break": banner(`웨이브 ${e.n} 돌파<small>${C.BREAK_TIME}초 뒤 다음 습격</small>`, "", 2500); break;
      case "escape": banner(`구조 트럭 도착!<small>초록 화살표를 따라가 ${C.ESCAPE.holdTime}초 버텨라</small>`, "green", 4000); A.bgm("escape"); break;
      case "boss": setTimeout(() => banner("알파 좀비 출현!<small>정면에서 돌진을 피하라</small>", "red", 2600), 2500); break;
      case "bossdie": banner("알파 좀비 처치!", "green"); break;
      case "won": banner("탈출 성공!", "green", 3000); break;
      case "pdie": if (e.pid === PID) banner("사망", "red", 3000); break;
    }
  }

  // ── HUD ───────────────────────────────────────────────
  const hudCache = {};
  function setText(id, v) { if (hudCache[id] !== v) { hudCache[id] = v; $(id).textContent = v; } }
  function setHtml(id, v) { if (hudCache[id] !== v) { hudCache[id] = v; $(id).innerHTML = v; } }
  function fmt(t) { t = Math.max(0, Math.ceil(t)); return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0"); }

  function updateHud(me) {
    if (!me || mode === "title") return;
    let hp = "";
    for (let i = 0; i < me.maxHp; i++) hp += `<span class="${i < me.hp ? "" : "e"}">❤️</span>`;
    setHtml("hp", hp);
    setText("lvl", String(me.level));
    const here = me.alive ? EFD.World.buildingAt(state, me.x, me.y) : null;
    const multi = here && ((here.floors || 1) > 1 || here.basement !== undefined);
    setText("loc", here ? "📍 " + here.name + (multi ? ` · ${EFD.World.floorName(here, me.fl || 0)}` : "") : "");
    $("xpfill").style.width = Math.min(100, (me.xp / me.xpNext) * 100) + "%";
    setText("kills", String(me.kills));
    setText("scrap", String(state.scrap));

    if (state.phase === "escape" || state.phase === "won") {
      setText("wave", "탈출!");
      setText("timer", fmt(state.time));
      $("timer").className = "esc";
    } else {
      setText("wave", `웨이브 ${state.wave + 1} / ${C.WAVES.length}${state.phase === "break" ? " 돌파" : ""}`);
      setText("timer", fmt(state.phaseT));
      $("timer").className = "";
    }

    const boss = state.boss && state.enemies.find((e) => e.id === state.boss);
    $("bossbar").hidden = !boss;
    if (boss) $("bossfill").style.width = (boss.hp / boss.maxHp) * 100 + "%";
    const z = state.escape;
    $("escbar").hidden = !z;
    if (z) {
      $("escfill").style.width = Math.min(100, (z.hold / z.need) * 100) + "%";
      setText("esclabel", z.inside ? `버티는 중... ${Math.ceil(z.need - z.hold)}초` : "탈출 지점으로 가라!");
    }

    const am = $("ammo");
    if (me.reloadT > 0) { setHtml("ammo", `장전 중...<small>${me.st.magSize}발</small>`); am.className = "rel"; }
    else { setHtml("ammo", `${me.ammo} / ${me.st.magSize}<small>${I.isTouch ? "" : "R 재장전"}</small>`); am.className = me.ammo <= Math.ceil(me.st.magSize * 0.25) ? "low" : ""; }
    $("dashfill").style.width = (1 - me.dashCd / me.st.dashCd) * 100 + "%";
    $("btnDash").classList.toggle("on", me.dashCd <= 0);
    $("btnUse").classList.toggle("show", me.alive && !!EFD.World.doorNear(state, me));
  }

  // ── 레벨업 ────────────────────────────────────────────
  const UP = {};
  C.UPGRADES.forEach((u) => (UP[u.id] = u));
  UP.heal = { id: "heal", name: "응급 처치", icon: "➕", desc: "체력 1 회복", max: 99 };

  function openLevelUp() {
    const me = state.players[PID];
    I.releaseAll();
    choiceShownAt = performance.now();
    $("cards").innerHTML = me.choices.map((id, i) => {
      const u = UP[id], lv = me.ups[id] || 0;
      return `<button class="card" data-i="${i}"><span class="key">${i + 1}</span><span class="lvtag">${id === "heal" ? "" : `${lv} → ${lv + 1} / ${u.max}`}</span>` +
        `<div class="ic">${u.icon}</div><b>${u.name}</b><p>${u.desc}</p></button>`;
    }).join("");
    $("owned").textContent = Object.keys(me.ups).map((k) => (UP[k] ? UP[k].icon : "").repeat(me.ups[k])).join("");
    $("levelup").hidden = false;
  }
  function pickChoice(i) {
    if (!state || $("levelup").hidden) return;
    if (performance.now() - choiceShownAt < 350) return; // 사격하다 실수로 누르는 것 방지
    if (Sim.applyChoice(state, PID, i)) {
      drainEvents();
      $("levelup").hidden = true;
      if (Sim.hasPendingChoice(state, PID)) openLevelUp();
    }
  }
  $("cards").addEventListener("click", (e) => {
    const c = e.target.closest(".card");
    if (c) pickChoice(+c.dataset.i);
  });

  // ── 일시정지 ──────────────────────────────────────────
  function setPause(v) {
    if (mode !== "play" || !state || Sim.isOver(state)) return;
    paused = v;
    $("pause").hidden = !v;
    if (v) {
      I.releaseAll();
      $("volSfx").value = save.settings.sfx;
      $("volBgm").value = save.settings.bgm;
      $("optAuto").checked = save.settings.autoAim;
    }
    A.pauseBgm(v);
  }
  $("volSfx").oninput = (e) => { save.settings.sfx = +e.target.value; A.setVolume({ sfx: save.settings.sfx }); store(); };
  $("volBgm").oninput = (e) => { save.settings.bgm = +e.target.value; A.setVolume({ bgm: save.settings.bgm }); store(); };
  $("optAuto").onchange = (e) => { save.settings.autoAim = e.target.checked; store(); };
  $("btnResume").onclick = () => { A.ui(); setPause(false); };
  $("btnRestart").onclick = () => { A.ui(); $("pause").hidden = true; startRun(); };
  $("btnQuit").onclick = () => { A.ui(); $("pause").hidden = true; paused = false; finishRun(true); };
  $("btnPause").onclick = () => setPause(true);
  I.onPadPause = () => setPause(!paused);
  I.onPadMap = () => toggleMap();
  function setMap(v) {
    mapOpen = v;
    document.body.classList.toggle("mapopen", v);
    $("btnMap").classList.toggle("on", v);
  }
  function toggleMap() {
    if (mode !== "play" || paused || !$("levelup").hidden) return;
    setMap(!mapOpen);
    A.ui();
  }
  $("btnMap").addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); toggleMap(); });
  document.addEventListener("visibilitychange", () => { if (document.hidden && mode === "play" && !paused) setPause(true); });

  window.addEventListener("keydown", (e) => {
    if (mode === "play" && e.code === "KeyM") toggleMap();
    if (mode === "play" && (e.code === "Escape" || e.code === "KeyP")) {
      if (!$("levelup").hidden) return;
      if (mapOpen && e.code === "Escape") { setMap(false); return; }
      setPause(!paused);
    }
    if (!$("levelup").hidden && /^Digit[1-3]$/.test(e.code)) pickChoice(+e.code.slice(5) - 1);
    if (mode === "title" && $("title").hidden === false && e.code === "Enter") startRun();
  });

  // ── 결과 ──────────────────────────────────────────────
  function finishRun(quit) {
    if (mode !== "play") return;
    mode = "over";
    setMap(false);
    const me = state.players[PID];
    const won = state.phase === "won";
    const reached = state.phase === "escape" || won ? C.WAVES.length : state.wave + 1;
    const fromKills = Math.round(state.scrap * 0.35);
    const fromWave = reached * 8;
    const fromWin = won ? 150 : 0;
    const fromBoss = state.bossKilled ? 60 : 0;
    const earned = quit ? Math.round((fromKills + fromWave) * 0.5) : fromKills + fromWave + fromWin + fromBoss;
    save.scrap += earned;
    const b = save.best;
    b.wave = Math.max(b.wave, reached);
    b.kills = Math.max(b.kills, me.kills);
    if (won) { b.wins++; b.fastest = b.fastest ? Math.min(b.fastest, state.time) : state.time; }
    store();

    $("resTitle").textContent = won ? "탈출 성공" : quit ? "후퇴" : "사망";
    $("resTitle").style.color = won ? "var(--green)" : "var(--blood)";
    $("resSub").textContent = won ? "구조 트럭이 모래폭풍 속으로 사라진다. 이번엔 살아남았다." :
      quit ? "다음엔 끝까지 버텨보자." : `웨이브 ${reached}에서 쓰러졌다. 사막은 자비가 없다.`;
    const acc = me.shots ? Math.round((me.hits / Math.max(1, me.shots * me.st.multishot)) * 100) : 0;
    $("resStat").innerHTML =
      `<span>생존 시간</span><b>${fmt(state.time)}</b>` +
      `<span>도달 웨이브</span><b>${won ? "탈출" : reached + " / " + C.WAVES.length}</b>` +
      `<span>처치</span><b>${me.kills}</b>` +
      `<span>레벨</span><b>${me.level}</b>` +
      `<span>명중률</span><b>${Math.min(100, acc)}%</b>` +
      `<span>알파 좀비</span><b>${state.bossKilled ? "처치" : "-"}</b>`;
    $("resScrap").textContent = earned;
    $("resBreak").textContent = quit ? "포기하면 고철을 절반만 얻습니다." :
      `처치 ${fromKills} + 웨이브 ${fromWave}${fromWin ? ` + 탈출 ${fromWin}` : ""}${fromBoss ? ` + 보스 ${fromBoss}` : ""} · 보유 ⚙️ ${save.scrap}`;
    show("result");
    document.body.classList.remove("playing");
    $("hud").hidden = true;
    A.bgm(won ? "menu" : null);
  }

  // ── 영구 강화 상점 ────────────────────────────────────
  function renderShop() {
    $("shopScrap").textContent = save.scrap;
    $("metaList").innerHTML = C.META.map((m) => {
      const lv = save.meta[m.id] || 0, maxed = lv >= m.max, cost = maxed ? 0 : m.cost[lv];
      return `<div class="meta"><div><b>${m.name}</b><span>${m.desc}</span><div class="pips">${"■".repeat(lv)}${"□".repeat(m.max - lv)}</div></div>` +
        `<button class="btn small ${!maxed && save.scrap >= cost ? "main" : ""}" data-id="${m.id}" ${maxed || save.scrap < cost ? "disabled" : ""}>${maxed ? "완료" : "⚙️ " + cost}</button></div>`;
    }).join("");
  }
  $("metaList").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-id]");
    if (!b) return;
    const m = C.META.find((x) => x.id === b.dataset.id);
    const lv = save.meta[m.id] || 0;
    if (lv >= m.max || save.scrap < m.cost[lv]) return;
    save.scrap -= m.cost[lv];
    save.meta[m.id] = lv + 1;
    store();
    A.ui();
    renderShop();
  });

  // ── 버튼 연결 ─────────────────────────────────────────
  const openShop = () => { A.unlock(); A.ui(); renderShop(); show("shop"); };
  $("btnStart").onclick = () => { A.ui(); startRun(); };
  $("btnShop").onclick = openShop;
  $("btnResShop").onclick = openShop;
  $("btnShopBack").onclick = () => { A.ui(); if (mode === "over") show("result"); else toTitle(); };
  $("btnHow").onclick = () => { A.unlock(); A.ui(); show("howto"); };
  $("btnHowBack").onclick = () => { A.ui(); toTitle(); };
  $("btnAgain").onclick = () => { A.ui(); startRun(); };
  $("btnResTitle").onclick = () => { A.ui(); toTitle(); };
  $("btnFull").onclick = () => {
    A.unlock();
    const el = document.documentElement;
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!document.fullscreenElement && req) {
      Promise.resolve(req.call(el)).then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock("landscape").catch(() => {})).catch(() => {});
    } else if (document.exitFullscreen) document.exitFullscreen();
  };
  const bindHold = (id, fn) => $(id).addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
  bindHold("btnDash", () => I.pressDash());
  bindHold("btnReload", () => I.pressReload());
  bindHold("btnUse", () => I.pressUse());
  document.addEventListener("pointerdown", () => A.unlock(), { once: true });

  $("zlist").innerHTML = Object.keys(C.ENEMIES).map((k) => {
    const z = C.ENEMIES[k];
    const tip = { walker: "느리지만 끝없이 몰려온다", runner: "빠르고 약하다", brute: "단단하고 아프다 (피해 2)", bomber: "가까이 오면 폭발 (피해 2, 좀비도 휘말림)", spitter: "멀리서 산성액을 뱉는다", alpha: "보스. 돌진하고 질주자를 부른다" }[k];
    return `<div><i style="background:${z.color}"></i><b>${z.name}</b><br><span style="color:var(--dim)">${tip}</span></div>`;
  }).join("");

  // ── 시작 ──────────────────────────────────────────────
  R.init($("game"));
  I.init($("game"));
  toTitle();
  requestAnimationFrame(frame);

  // 디버그/테스트용 (브라우저 콘솔에서 EFD.debug.state 로 확인 가능)
  EFD.debug = { get state() { return state; }, startRun, save };
})();
