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
  let PID = "p1";   // 내 플레이어 id (멀티플레이 땐 서버가 정해줌)
  let net = null;   // 멀티플레이 연결 (혼자 할 땐 null)
  let watchId = null; // 내가 죽은 뒤 관전 중인 동료

  // ── 저장 ──────────────────────────────────────────────
  function defaults() {
    return { scrap: 0, meta: {}, best: { wave: 0, wins: 0, kills: 0, runs: 0, fastest: 0 }, settings: { sfx: 0.7, bgm: 0.45, autoAim: true, name: "", server: "" } };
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
  const screens = ["title", "shop", "howto", "result", "pause", "lobby"];
  function show(id) {
    for (const s of screens) $(s).hidden = s !== id;
  }
  function toTitle() {
    if (net) { net.close(); net = null; }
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
    if (net) { net.close(); net = null; }
    PID = "p1";
    const seed = (Math.random() * 4294967296) >>> 0;
    state = Sim.createState({ seed, players: [{ id: PID, name: "나", meta: save.meta }] });
    beginPlay();
  }
  /** 혼자 하기와 멀티 공통: state가 준비된 뒤 화면을 게임으로 */
  function beginPlay() {
    watchId = null;
    $("btnRestart").hidden = !!net;
    $("netInfo").hidden = !net;
    R.setLocal(PID);
    R.reset(state);
    I.releaseAll();
    mode = "play"; paused = false; endTimer = 0; acc = 0; setMap(false); setInv(false);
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

    const frozen = paused && !net; // 멀티에선 메뉴를 열어도 게임은 계속 (다른 사람이 있으니까)

    if (net) {
      // 멀티: 서버에서 온 효과·소리 처리 → 내 입력 보내기(60Hz) → 부드럽게 보간
      drainNet();
      if (mode === "play") {
        acc += dt;
        let n = 0;
        while (acc >= Sim.DT && n < 6) { tick(); acc -= Sim.DT; n++; }
        if (n >= 6) acc = 0;
        net.flush();
      }
      net.interp();
      updateWatch();
    } else if (!frozen && (mode === "play" || mode === "over")) {
      acc += dt;
      let n = 0;
      while (acc >= Sim.DT && n < 6) { tick(); acc -= Sim.DT; n++; }
      if (n >= 6) acc = 0;
    } else acc = 0;


    if (mode === "play" && Sim.isOver(state)) {
      endTimer += dt;
      if (endTimer > 1.8) finishRun();
    }

    const me = state.players[PID];
    // 서버 보정으로 생긴 작은 차이는 그릴 때만 살짝 밀어서 부드럽게
    const sx = net ? net.smooth.x : 0, sy = net ? net.smooth.y : 0;
    if (me) { me.x += sx; me.y += sy; }
    R.draw(state, frozen ? 0 : dt, { touch: I.isTouch, map: mapOpen && mode === "play" });
    if (me) { me.x -= sx; me.y -= sy; }
    updateHud(me);
  }

  // 타이틀 뒤 배경: 빈 사막을 천천히 보여줌
  let idleState = null;
  function drawIdle(dt) {
    if (!idleState) {
      idleState = Sim.createState({ seed: 4242, players: [{ id: "p1" }] });
      idleState.players.p1.alive = true;
      R.reset(idleState);
    }
    R.setLocal("p1");
    const p = idleState.players.p1;
    p.a += dt * 0.15;
    p.x = C.WORLD_W / 2 + Math.cos(performance.now() / 9000) * 300;
    p.y = C.WORLD_H / 2 + Math.sin(performance.now() / 9000) * 300;
    R.draw(idleState, dt, {});
  }

  function tick() {
    const me = state.players[PID];
    const scr = R.screenOf(me.x, me.y);
    const cmd = I.command(scr, autoAim(me));
    if (invOpen) cmd.fire = false; // 가방을 보는 동안은 쏘지 않음 (게임은 계속 진행)
    if (net) {
      // 멀티: 메뉴가 열려 있으면 가만히 서 있음
      net.sendCmd(paused ? { mx: 0, my: 0, a: me.a, fire: false } : cmd);
      return;
    }
    Sim.step(state, { [PID]: cmd });
    drainEvents();
  }
  function drainNet() {
    for (const e of net.takeEvents()) {
      R.onEvent(e, state);
      A.onEvent(e, PID);
      uiEvent(e);
    }
  }
  // 내가 죽었고 동료가 살아 있으면 동료를 따라다니며 관전
  function updateWatch() {
    const me = state.players[PID];
    if (!me || me.alive || Sim.isOver(state)) { if (watchId) { watchId = null; R.setLocal(PID); } return; }
    const w = watchId && state.players[watchId];
    if (w && w.alive) return;
    watchId = Object.keys(state.players).sort().find((id) => id !== PID && state.players[id].alive) || null;
    R.setLocal(watchId || PID);
    if (watchId) banner(`관전 중: ${state.players[watchId].name}<small>동료가 살아남으면 함께 탈출한 것으로 칩니다</small>`, "", 3000);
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
    // 총·근접 무기를 들었을 때만 (수류탄·음식을 저절로 쓰지 않게)
    const it = me.inv[me.sel], d = it ? C.ITEMS[it.k] : C.ITEMS.fist;
    if (d.t !== "gun" && d.t !== "melee") return null;
    let best = null, bd = (d.t === "gun" ? Math.min(d.range * me.st.rangeMul, 560) : d.reach + 30) ** 2;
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
        banner(`웨이브 ${e.n}<small>${e.n === C.WAVES.length ? "마지막 습격이다. 버텨라!" : "놈들이 몰려온다"}</small>`, e.n === C.WAVES.length ? "red" : "red");
        break;
      case "break": banner(`웨이브 ${e.n} 돌파<small>잠시 조용해진다. 다음 습격까지 ${C.CALM.between}초 — 파밍하고 대비하라</small>`, "green", 3500); break;
      case "calm": if (e.first) banner(`고요한 사막<small>첫 웨이브까지 ${C.CALM.first}초 · 건물을 뒤져 무기를 모아라. 총소리는 좀비를 부른다</small>`, "", 4500); break;
      case "incoming": banner(`웨이브 ${e.n} 접근 중!<small>${e.sec}초 뒤 습격</small>`, "red", 2600); break;
      case "escape": banner(`구조 트럭 도착!<small>초록 화살표를 따라가 ${C.ESCAPE.holdTime}초 버텨라</small>`, "green", 4000); A.bgm("escape"); break;
      case "boss": setTimeout(() => banner("알파 좀비 출현!<small>정면에서 돌진을 피하라</small>", "red", 2600), 2500); break;
      case "bossdie": banner("알파 좀비 처치!", "green"); break;
      case "won": banner("탈출 성공!", "green", 3000); break;
      case "pdie":
        if (e.pid === PID) banner("사망", "red", 3000);
        else if (net && state.players[e.pid]) toast(`💀 ${state.players[e.pid].name} 사망`, "red");
        break;
      case "pleft": toast(`🚪 ${e.name} 님이 나갔다`, "red"); break;
      case "wbreak": if (e.pid === PID) toast(`${C.ITEMS[e.k].icon} ${C.ITEMS[e.k].name}이(가) 부서졌다!`, "red"); break;
      case "invfull": if (e.pid === PID) toast("가방이 가득 찼다", "red"); break;
      case "loot": if (e.pid === PID) toast(e.k ? `${C.ITEMS[e.k].icon} ${C.ITEMS[e.k].name} 획득` : "📦 모두 가져갔다"); if (invOpen) later(); break;
      case "learn": if (e.pid === PID) banner(`📜 청사진: ${C.ITEMS[e.k].name}<small>${e.again ? "이미 알고 있는 청사진" : "작업대에서 만들 수 있다 (C: 제작)"}</small>`, "green", 2600); if (invOpen) later(); break;
      case "craft": if (e.pid === PID) toast(`🔨 ${C.ITEMS[e.k].icon} ${C.ITEMS[e.k].name}${e.n > 1 ? " ×" + e.n : ""} 제작`); break;
      case "nocraft": if (e.pid === PID) toast("재료가 부족하거나 작업대가 멀다", "red"); break;
      case "noplace": if (e.pid === PID) toast("여기엔 설치할 수 없다", "red"); break;
      case "block": if (e.pid === PID) toast(`🛡️ ${C.ITEMS[e.k].name}이(가) 막아냈다`); break;
      case "mod": if (e.pid === PID && e.k) toast(`🔧 ${C.ITEMS[e.k].name}`); if (invOpen) later(); break;
      case "consume": if (e.pid === PID) toast(`${C.ITEMS[e.k].icon} ${C.ITEMS[e.k].name} 사용`); break;
      case "full": if (e.pid === PID) toast("체력이 가득 찼다"); break;
      case "dry": if (e.pid === PID) toast("탄약이 없다!", "red"); break;
      case "wallbreak": break;
    }
  }

  // 짧은 알림 (아이템 획득 등) — 안내 문구 아래에 잠깐
  let toastT = null;
  function toast(msg, cls) {
    const el = $("pickHint");
    el.dataset.toast = "1";
    el.textContent = hudCache.pickHint = msg;
    el.style.color = cls === "red" ? "#ff8a6a" : "#ffe08a";
    clearTimeout(toastT);
    toastT = setTimeout(() => { el.dataset.toast = ""; el.style.color = ""; }, 1300);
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
    const here = me.alive ? EFD.World.buildingAt(state, me.x, me.y) : null;
    const multi = here && ((here.floors || 1) > 1 || here.basement !== undefined);
    setText("loc", here ? "📍 " + here.name + (multi ? ` · ${EFD.World.floorName(here, me.fl || 0)}` : "") : "");
    setText("kills", String(me.kills));
    if (net) {
      const alive = Object.values(state.players).filter((p) => p.alive).length, all = Object.keys(state.players).length;
      setText("netInfo", `${net.open ? "📶 " + net.rtt + "ms" : "⚠️ 연결 끊김"} · 생존 ${alive}/${all}`);
    }
    setText("scrap", String(state.scrap));

    if (state.phase === "escape" || state.phase === "won") {
      setText("wave", "탈출!");
      setText("timer", fmt(state.time));
      $("timer").className = "esc";
    } else {
      const calm = state.phase === "calm";
      setText("wave", calm ? `다음 웨이브 ${state.wave + 1}/${C.WAVES.length}` : `웨이브 ${state.wave + 1} / ${C.WAVES.length}`);
      setText("timer", fmt(state.phaseT));
      $("timer").className = calm ? (state.phaseT <= C.CALM.warn ? "warn" : "calm") : "";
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

    // 하단 바 두 칸
    for (let i = 0; i < 2; i++) setHtml("hs" + i, slotHtml(me, i));
    // 배고픔·목마름
    $("hungerFill").style.width = me.hunger + "%";
    $("thirstFill").style.width = me.thirst + "%";
    $("stH").className = me.hunger < 15 ? "crit" : "";
    $("stT").className = me.thirst < 15 ? "crit" : "";
    $("dashfill").style.width = (1 - me.dashCd / me.st.dashCd) * 100 + "%";
    $("btnDash").classList.toggle("on", me.dashCd <= 0);
    // 줍기 / 문 안내
    const item = me.alive ? nearItem(me) : null, box = me.alive && !item ? EFD.World.boxNear(state, me) : null;
    const door = me.alive && !item && !box ? EFD.World.doorNear(state, me) : null;
    const ph = $("pickHint");
    if (!ph.dataset.toast) {
      const key = I.isTouch ? "" : "[E] ";
      setText("pickHint", item ? `${key}${C.ITEMS[item.it.k].icon} ${itemLabel(item.it)} 줍기` : "");
    }
    $("btnUse").classList.toggle("show", !!(item || box || door || boxId));
    setText("btnUse", item ? "✋ 줍기" : boxId ? "✖ 닫기" : box ? "📦 열기" : "🚪 문");
    if (boxId && !curBox()) { setInv(false); }
    if (invOpen && performance.now() - invDrawn > 250) drawInv();
  }

  // ── 아이템 · 하단 바 · 가방 ─────────────────────────────
  const IT = C.ITEMS;
  function nearItem(me) {
    let best = null, bd = (me.r + 38) ** 2;
    for (const g of state.items) {
      if (g.dead || (g.fl || 0) !== (me.fl || 0)) continue;
      const d = (g.x - me.x) ** 2 + (g.y - me.y) ** 2;
      if (d < bd) { bd = d; best = g; }
    }
    return best;
  }
  function itemLabel(it) { const d = IT[it.k]; return d.name + (it.n > 1 ? ` ×${it.n}` : ""); }
  function ammoOf(me, k) { let n = 0; for (const o of me.inv) if (o && o.k === k) n += o.n; return n; }
  function countOf(me, k) { let n = 0; for (let i = 0; i < 2 + me.cap; i++) { const o = me.inv[i]; if (o && o.k === k) n += o.n || 1; } return n; }
  const CLS = { far: "원거리", mid: "중거리", near: "근거리" };
  const TYPE = { gun: "원거리 무기", melee: "근접 무기", throw: "투척 무기 (일회용)", ammo: "탄약", food: "음식", med: "의약품", mat: "재료", wear: "장비", build: "설치물", mod: "무기 개조 부품", bp: "청사진" };
  const SLOT_NAME = { head: "머리", body: "몸", arms: "팔", legs: "다리", acc1: "보조 1", acc2: "보조 2", acc: "보조" };
  const SLOT_ICON = { head: "🙂", body: "👕", arms: "💪", legs: "🦵", acc1: "➕", acc2: "➕" };
  const durBar = (it) => { const d = IT[it.k]; if (!d.dur) return ""; const k = it.dur / d.dur; return `<div class="du"><i style="width:${k * 100}%;background:${k < 0.25 ? "#ff6a4a" : k < 0.5 ? "#f0c04a" : "#8fd16a"}"></i></div>`; };
  function slotHtml(me, i) {
    const it = me.inv[i], on = me.sel === i;
    $("hs" + i).classList.toggle("on", on);
    if (!it) return `<span class="k">${i + 1}</span><span class="ic" style="opacity:.5">✊</span><span class="empty">맨주먹</span>`;
    const d = IT[it.k];
    let sub = "";
    if (d.t === "gun") {
      const mag = Sim.gunStats(me, it).mag, res = ammoOf(me, d.ammo);
      if (on && me.reloadT > 0) sub = `<div class="am rel">장전 중…</div>`;
      else sub = `<div class="am ${it.mag <= Math.ceil(mag * 0.25) ? "low" : ""}">${it.mag}<small>/${mag} 🎒${res}</small></div>`;
    } else if (d.max) sub = `<div class="am">×${it.n}${d.t === "build" ? "<small> 클릭: 설치</small>" : ""}</div>`;
    else sub = `<div class="am"><small>${CLS[d.cls] || ""}${it.mods && it.mods.length ? " " + it.mods.map((k) => IT[k].icon).join("") : ""}</small></div>`;
    return `<span class="k">${i + 1}</span><span class="ic">${d.icon}</span><div style="min-width:0"><div class="nm">${d.name}</div>${sub}</div>${durBar(it)}`;
  }
  for (let i = 0; i < 2; i++) {
    const el = document.querySelector(`.hs[data-i="${i}"]`);
    el.id = "hs" + i;
    el.addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); selectSlot(i); });
  }
  function selectSlot(i) {
    if (!state || mode !== "play") return;
    const me = state.players[PID];
    // 이미 든 칸의 음식·약을 누르면 바로 먹음 (터치용)
    if (me.sel === i && me.inv[i] && (IT[me.inv[i].k].t === "food" || IT[me.inv[i].k].t === "med")) I.pressAct({ op: "use", i });
    else I.pressAct({ op: "sel", i });
  }

  // ── 가방 창 (장비 · 가방 · 제작 · 보관함) ───────────────
  let invOpen = false, invTab = "bag", invDrawn = 0;
  let pick = null;          // 고른 칸: { inv: 번호 } 또는 { eq: "head" }
  let boxId = 0;            // 열어 둔 보관함 (0 = 없음)
  function curBox() {
    if (!boxId || !state) return null;
    const me = state.players[PID], q = EFD.World.boxNear(state, me, 30);
    return q && q.id === boxId ? q : null;
  }
  function setInv(v, tab) {
    if (v && (mode !== "play" || paused)) return;
    if (!v && !invOpen) return;
    invOpen = v; pick = null;
    if (tab) invTab = tab;
    if (!v) boxId = 0;
    $("inv").hidden = !v;
    if (v) { I.releaseAll(); drawInv(); }
    A.ui();
  }
  function toggleInv(tab) {
    if (invOpen && (!tab || tab === invTab)) setInv(false);
    else if (invOpen) { invTab = tab; pick = null; drawInv(); A.ui(); }
    else setInv(true, tab || "bag");
  }
  I.onTab = () => toggleInv("bag");
  // E키: 바닥 아이템이 없고 보관함이 가까우면 보관함을 엶 (true = 처리했음)
  I.onUse = () => {
    if (!state || mode !== "play" || paused) return false;
    const me = state.players[PID];
    if (!me.alive) return false;
    if (boxId) { setInv(false); return true; }
    if (nearItem(me)) return false;
    const q = EFD.World.boxNear(state, me);
    if (!q) return false;
    boxId = q.id;
    if (!invOpen) setInv(true, "bag"); else { invTab = "bag"; drawInv(); }
    A.onEvent({ t: "boxopen", pid: PID }, PID);
    return true;
  };
  I.onKey = (k) => {
    if (mode !== "play" || paused) return;
    if (k === "KeyC") toggleInv("craft");
    if (k === "KeyF" && boxId) { I.pressAct({ op: "takeall", id: boxId }); later(); }
  };
  const later = () => setTimeout(drawInv, 40); // 다음 틱에 반영된 뒤 다시 그림

  function cell(it, attrs, cls, label) {
    if (!it) return `<button class="ic2 ${cls}" ${attrs}>${label || ""}</button>`;
    const d = IT[it.k];
    const n = d.t === "gun" ? `${it.mag}` : it.n > 1 ? `×${it.n}` : "";
    const mods = it.mods && it.mods.length ? `<span class="md">${it.mods.map((k) => IT[k].icon).join("")}</span>` : "";
    return `<button class="ic2 ${cls}" ${attrs} title="${d.name}">${label || ""}${d.icon}<span class="n">${n}</span>${mods}${durBar(it)}</button>`;
  }
  function itemInfo(me, it, from) {
    const d = IT[it.k], st = me.st;
    let s = `<b>${d.icon} ${d.name}</b> <span style="color:var(--dim)">· ${TYPE[d.t] || ""}${d.cls && d.t !== "throw" ? " · " + CLS[d.cls] : ""}${d.slot ? " · " + SLOT_NAME[d.slot] : ""}</span><br>`;
    if (d.t === "gun") { const g = Sim.gunStats(me, it); s += `피해 ${g.dmg.toFixed(1)}${d.pellets > 1 ? ` ×${d.pellets}발` : ""} · 초당 ${g.rate.toFixed(1)}발 · 탄창 ${g.mag} · 사거리 ${Math.round(g.range)} · 탄약 ${IT[d.ammo].name} (${ammoOf(me, d.ammo)})`; }
    else if (d.t === "melee") s += `피해 ${(d.dmg * st.dmgMul * st.meleeMul).toFixed(1)} · 길이 ${d.reach} · 초당 ${d.rate}회`;
    else if (d.t === "throw") s += `피해 ${d.dmg} · 폭발 반경 ${d.blast}${it.k === "molotov" ? " · 땅에 불길" : ""}`;
    else if (d.t === "ammo") s += `총에 넣는 탄약 (최대 ${d.max}개씩 겹침)`;
    else if (d.t === "food") s += [d.food ? `배고픔 ${d.food > 0 ? "+" : ""}${d.food}` : "", d.water ? `목마름 ${d.water > 0 ? "+" : ""}${d.water}` : ""].filter(Boolean).join(" · ");
    else if (d.t === "med") s += `체력 +${d.hp}`;
    else if (d.t === "mat") s += `제작 재료 (🔨 제작 탭)`;
    else if (d.t === "wear") s += [d.def ? `막을 확률 +${Math.round(d.def * 100)}%` : "", d.bag ? `가방 +${d.bag}칸` : "", d.speed ? `이동 속도 +${Math.round((d.speed - 1) * 100)}%` : "", d.reload ? `재장전 -${Math.round((1 - d.reload) * 100)}%` : "", d.melee ? `근접 피해 +${Math.round((d.melee - 1) * 100)}%` : "", d.light ? "지하에서 더 멀리 보임" : ""].filter(Boolean).join(" · ");
    else if (d.t === "build") s += it.k === "spikes" ? "하단 바에 들고 클릭: 앞 바닥에 설치. 밟은 좀비에게 피해·감속" : it.k === "pbench" ? "하단 바에 들고 클릭: 앞에 설치. 근처에서 고급 제작 가능" : "하단 바에 들고 클릭: 앞에 가로로 설치. 좀비가 부수기 전까지 막아 줌";
    else if (d.t === "mod") s += `${d.desc} · ${d.for === "gun" ? "총·활" : d.for === "melee" ? "근접 무기" : "모든 무기"}에 장착`;
    if (d.t === "gun" || d.t === "melee" || d.t === "throw") { const nz = d.noise !== undefined ? d.noise : 0.12; s += `<br>소음 <span style="color:${nz > 0.6 ? "#ff7a5a" : nz > 0.3 ? "#f0c04a" : "#8fd16a"}">${"●".repeat(Math.max(1, Math.round(nz * 5)))}${"○".repeat(5 - Math.max(1, Math.round(nz * 5)))}</span> <small style="color:var(--dim)">(클수록 멀리 있는 좀비가 몰려옴)</small>`; }
    if (d.dur) s += `<br>내구도 ${it.dur} / ${d.dur}`;
    // 무기 업그레이드 (개조 부품 장착)
    if ((d.t === "gun" || d.t === "melee") && from !== undefined) {
      const mods = it.mods || [];
      s += `<div class="modbox"><b>🔧 무기 업그레이드 (${mods.length}/${C.MOD_SLOTS})</b>`;
      mods.forEach((k, j) => { s += `<div>${IT[k].icon} ${IT[k].name} <small>${IT[k].desc}</small> <button class="btn small" data-op="unmod" data-j="${j}">분리</button></div>`; });
      if (mods.length < C.MOD_SLOTS) {
        const can = [];
        for (let i = 0; i < 2 + me.cap; i++) { const o = me.inv[i]; if (o && IT[o.k].t === "mod" && (IT[o.k].for === "any" || IT[o.k].for === d.t) && !mods.includes(o.k)) can.push(i); }
        s += can.length ? can.map((i) => `<button class="btn small main" data-op="mod" data-m="${i}">장착: ${IT[me.inv[i].k].icon} ${IT[me.inv[i].k].name}</button>`).join("")
          : `<div style="color:var(--dim);font-size:12px">장착할 개조 부품이 없습니다. 맵에서 📜 청사진을 찾아 작업대에서 만드세요.</div>`;
      }
      s += `</div>`;
    }
    return s;
  }
  function drawEquip(me) {
    const sl = (k) => cell(me.eq[k], `data-eq="${k}"`, "eq" + (pick && pick.eq === k ? " pick" : ""), `<span class="t">${SLOT_NAME[k]}</span>${me.eq[k] ? "" : `<span class="ph">${SLOT_ICON[k]}</span>`}`);
    setIH("invEq", `<div class="body"><i></i>${sl("head")}<i></i>${sl("arms")}${sl("body")}${sl("acc1")}<i></i>${sl("legs")}${sl("acc2")}</div>`);
    const row = (a, b) => `<div><span>${a}</span><b>${b}</b></div>`;
    setIH("invStat",
      row("❤️ 체력", `${me.hp} / ${me.maxHp}`) + row("🍖 배고픔", Math.ceil(me.hunger) + " / 100") + row("💧 목마름", Math.ceil(me.thirst) + " / 100") +
      row("🛡️ 막을 확률", Math.round(me.st.def * 100) + "%") + row("🏃 이동 속도", Math.round(me.st.moveSpeed)) + row("🎒 가방", `${me.cap}칸`) +
      row("💀 처치", me.kills) + row("📜 청사진", Object.keys(me.known).length + " / " + C.RECIPES.filter((r) => r.bp).length));
  }
  function drawBag(me) {
    const box = curBox();
    let h = `<div class="lbl">손 (하단 바 1·2)</div><div class="grid">`;
    for (let i = 0; i < 2; i++) h += cell(me.inv[i], `data-i="${i}"`, "hb" + (pick && pick.inv === i ? " pick" : "") + (i === me.sel ? " on" : ""), `<span class="t">${i + 1}</span>`);
    h += `</div><div class="lbl">가방 (${me.cap}칸)</div><div class="grid">`;
    for (let i = 2; i < 2 + me.cap; i++) h += cell(me.inv[i], `data-i="${i}"`, pick && pick.inv === i ? "pick" : "");
    h += `</div><div id="invInfo">`;
    const it = pick ? (pick.eq ? me.eq[pick.eq] : me.inv[pick.inv]) : null;
    if (it) {
      const d = IT[it.k];
      h += itemInfo(me, it, pick.inv) + "<div>";
      if (pick.eq) h += `<button class="btn small" data-op="unequip">벗기</button>`;
      else {
        if (d.t === "food" || d.t === "med") h += `<button class="btn small main" data-op="use">사용</button>`;
        if (d.t === "wear") h += `<button class="btn small main" data-op="equip">입기 (${SLOT_NAME[d.slot]})</button>`;
        if (pick.inv >= 2) h += `<button class="btn small" data-op="h0">1번 칸으로</button><button class="btn small" data-op="h1">2번 칸으로</button>`;
        if (box) h += `<button class="btn small" data-op="put">보관함에 넣기</button>`;
        h += `<button class="btn small" data-op="drop">버리기</button>`;
      }
      h += "</div>";
    } else h += `<span style="color:var(--dim)">칸을 누르면 정보가 나옵니다. 고른 상태로 다른 칸을 누르면 자리를 바꿉니다.</span>`;
    h += `</div>`;
    setIH("invMain", h);
  }
  function drawCraft(me) {
    const bench = Sim.nearBench(state, me);
    let h = `<div class="lbl">작업대 근처: ${bench ? "✅ 예 — 모든 제작 가능" : "❌ 아니오 — 🛠️ 표시 제작은 작업대 옆에서만"}</div><div class="recipes">`;
    C.RECIPES.forEach((r, i) => {
      const d = IT[r.out], lock = r.bp && !me.known[r.out];
      const need = Object.keys(r.need).map((k) => { const have = countOf(me, k); return `<span class="${have >= r.need[k] ? "ok" : "no"}">${IT[k].icon}${have}/${r.need[k]}</span>`; }).join(" ");
      const can = Sim.canCraft(state, me, r);
      h += `<div class="rc${lock ? " lock" : ""}"><span class="ri">${lock ? "🔒" : d.icon}</span><div class="rn"><b>${d.name}${r.n > 1 ? ` ×${r.n}` : ""}</b>` +
        `<small>${lock ? "📜 청사진을 찾아야 만들 수 있음" : d.desc || TYPE[d.t] || ""}</small><div class="need">${need}${r.bench ? ' <span class="tag">🛠️ 작업대</span>' : ""}</div></div>` +
        `<button class="btn small ${can ? "main" : ""}" data-craft="${i}" ${can ? "" : "disabled"}>제작</button></div>`;
    });
    setIH("invMain", h + "</div>");
  }
  function drawBox(me) {
    const q = curBox();
    $("invBox").hidden = !q;
    if (!q) return;
    const o = C.OBJECTS[q.k] || {};
    let h = `<h3>📦 ${o.name || "보관함"}</h3><div class="grid g4">`;
    for (let i = 0; i < 12; i++) h += cell(q.inv[i], q.inv[i] ? `data-b="${i}"` : "", "bx");
    h += `</div>${q.inv.length ? "" : `<div style="color:var(--dim);margin:6px 0">비어 있다</div>`}<button class="btn small main" data-op="takeall" ${q.inv.length ? "" : "disabled"}>모두 가져가기 <kbd>F</kbd></button>` +
      `<div id="invTip">아이템을 누르면 바로 가방에 넣습니다. 가방 칸을 고르고 '보관함에 넣기'로 넣을 수도 있어요.</div>`;
    setIH("invBox", h);
  }
  const ihCache = {};
  /** 내용이 바뀌었을 때만 다시 그림 (누르는 중에 버튼이 바뀌어 클릭이 사라지지 않게) */
  function setIH(id, html) { if (ihCache[id] !== html) { ihCache[id] = html; $(id).innerHTML = html; } }
  function drawInv() {
    invDrawn = performance.now();
    const me = state && state.players[PID];
    if (!me || !invOpen) return;
    if (boxId && !curBox()) boxId = 0; // 멀어지면 보관함은 닫힘
    document.querySelectorAll("#inv .tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === invTab));
    drawEquip(me);
    if (invTab === "craft") drawCraft(me); else drawBag(me);
    drawBox(me);
  }
  $("inv").addEventListener("pointerdown", (e) => e.stopPropagation());
  $("inv").addEventListener("click", (e) => {
    if (!state) return;
    const me = state.players[PID];
    const t = e.target;
    const tab = t.closest("[data-tab]"), c = t.closest(".ic2"), op = t.closest("[data-op]"), cr = t.closest("[data-craft]");
    if (tab) { invTab = tab.dataset.tab; pick = null; }
    else if (cr) I.pressAct({ op: "craft", r: +cr.dataset.craft });
    else if (c && c.dataset.b !== undefined) I.pressAct({ op: "take", id: boxId, i: +c.dataset.b });
    else if (c && c.dataset.eq) pick = me.eq[c.dataset.eq] && !(pick && pick.eq === c.dataset.eq) ? { eq: c.dataset.eq } : null;
    else if (c && c.dataset.i !== undefined) {
      const i = +c.dataset.i;
      if (!pick || pick.eq) pick = me.inv[i] ? { inv: i } : null;
      else if (pick.inv === i) pick = null;
      else { I.pressAct({ op: "swap", a: pick.inv, b: i }); pick = null; }
    } else if (op) {
      const o = op.dataset.op;
      if (o === "takeall") I.pressAct({ op: "takeall", id: boxId });
      else if (pick && pick.eq && o === "unequip") { I.pressAct({ op: "unequip", slot: pick.eq }); pick = null; }
      else if (pick && pick.inv !== undefined) {
        const i = pick.inv;
        if (o === "use") I.pressAct({ op: "use", i });
        else if (o === "equip") { I.pressAct({ op: "equip", i }); pick = null; }
        else if (o === "drop") { I.pressAct({ op: "drop", i }); pick = null; }
        else if (o === "put") { I.pressAct({ op: "put", id: boxId, i }); pick = null; }
        else if (o === "mod") I.pressAct({ op: "mod", w: i, m: +op.dataset.m });
        else if (o === "unmod") I.pressAct({ op: "unmod", w: i, j: +op.dataset.j });
        else if (o === "h0" || o === "h1") { I.pressAct({ op: "swap", a: i, b: o === "h0" ? 0 : 1 }); pick = null; }
      }
    } else return;
    A.ui();
    later();
    drawInv();
  });
  $("invClose").onclick = () => setInv(false);

  // ── 일시정지 ──────────────────────────────────────────
  function setPause(v) {
    if (mode !== "play" || !state || Sim.isOver(state)) return;
    paused = v;
    $("pauseTitle").textContent = net ? "메뉴 (게임은 계속 진행 중)" : "일시정지";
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
  $("btnQuit").onclick = () => { A.ui(); $("pause").hidden = true; paused = false; if (net) net.leave(); finishRun(true); };
  $("btnPause").onclick = () => setPause(true);
  I.onPadPause = () => setPause(!paused);
  I.onPadMap = () => toggleMap();
  function setMap(v) {
    mapOpen = v;
    document.body.classList.toggle("mapopen", v);
    $("btnMap").classList.toggle("on", v);
  }
  function toggleMap() {
    if (mode !== "play" || paused) return;
    setMap(!mapOpen);
    A.ui();
  }
  $("btnMap").addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); toggleMap(); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden || mode !== "play") return;
    if (net) { net.sendCmd({ mx: 0, my: 0, a: 0, fire: false }); net.flush(); } // 탭을 떠나면 캐릭터를 멈춤
    if (!paused) setPause(true);
  });

  window.addEventListener("keydown", (e) => {
    if (mode === "play" && e.code === "KeyM") toggleMap();
    if (mode === "play" && !paused && (e.code === "Digit1" || e.code === "Digit2")) selectSlot(+e.code.slice(5) - 1);
    if (mode === "play" && (e.code === "Escape" || e.code === "KeyP")) {
      if (mapOpen && e.code === "Escape") { setMap(false); return; }
      if (invOpen && e.code === "Escape") { setInv(false); return; }
      setPause(!paused);
    }
    if (mode === "title" && $("title").hidden === false && e.code === "Enter") startRun();
  });

  // ── 결과 ──────────────────────────────────────────────
  function finishRun(quit) {
    if (mode !== "play") return;
    mode = "over";
    setMap(false); setInv(false);
    const me = state.players[PID];
    const won = state.phase === "won";
    const reached = state.phase === "escape" || won ? C.WAVES.length : state.phase === "calm" ? state.wave : state.wave + 1;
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

    $("btnAgain").textContent = net ? "대기실로" : "다시 출격";
    $("resTitle").textContent = won ? "탈출 성공" : quit ? "후퇴" : "사망";
    $("resTitle").style.color = won ? "var(--green)" : "var(--blood)";
    $("resSub").textContent = won ? "구조 트럭이 모래폭풍 속으로 사라진다. 이번엔 살아남았다." :
      quit ? "다음엔 끝까지 버텨보자." : `웨이브 ${reached}에서 쓰러졌다. 사막은 자비가 없다.`;
    const acc = me.shots ? Math.min(100, Math.round((me.hits / Math.max(1, me.shots)) * 100)) : 0;
    $("resStat").innerHTML =
      `<span>생존 시간</span><b>${fmt(state.time)}</b>` +
      `<span>도달 웨이브</span><b>${won ? "탈출" : reached + " / " + C.WAVES.length}</b>` +
      `<span>처치</span><b>${me.kills}</b>` +
      `<span>제작한 청사진</span><b>${Object.keys(me.known).length}</b>` +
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
  $("btnAgain").onclick = () => { A.ui(); if (net) openLobby(); else startRun(); };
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
  bindHold("btnBag", () => toggleInv("bag"));
  bindHold("btnEat", () => I.pressAct({ op: "quick" }));
  document.addEventListener("pointerdown", () => A.unlock(), { once: true });

  $("zlist").innerHTML = Object.keys(C.ENEMIES).map((k) => {
    const z = C.ENEMIES[k];
    const tip = { walker: "느리지만 끝없이 몰려온다", runner: "빠르고 약하다", brute: "단단하고 아프다 (피해 2)", bomber: "가까이 오면 폭발 (피해 2, 좀비도 휘말림)", spitter: "멀리서 산성액을 뱉는다", alpha: "보스. 돌진하고 질주자를 부른다" }[k];
    return `<div><i style="background:${z.color}"></i><b>${z.name}</b><br><span style="color:var(--dim)">${tip}</span></div>`;
  }).join("");

  // ── 멀티플레이 대기실 ─────────────────────────────────
  function lobMsg(msg, bad) { $("lobMsg").textContent = msg || ""; $("lobMsg").style.color = bad ? "#ff8a6a" : ""; }
  function serverUrl() { return (save.settings.server || "").trim() || EFD.Net.defaultUrl(); }
  function openLobby() {
    A.unlock();
    mode = "title"; state = null;
    document.body.classList.remove("playing");
    $("hud").hidden = true;
    if (!save.settings.name) { save.settings.name = "생존자" + Math.floor(10 + Math.random() * 90); store(); }
    $("lobName").value = save.settings.name;
    $("lobServer").value = save.settings.server || "";
    $("lobServer").placeholder = EFD.Net.defaultUrl();
    show("lobby");
    A.bgm("menu");
    if (!net || !net.open) connectNet();
    drawLobby();
  }
  function connectNet() {
    if (net) net.close();
    lobMsg("서버에 연결 중…");
    const n = (net = EFD.Net.connect(serverUrl(), { name: save.settings.name, meta: save.meta }));
    n.name = save.settings.name;
    n.on("hi", () => { if (net === n) { lobMsg(""); drawLobby(); } });
    n.on("room", () => { if (net === n) drawLobby(); });
    n.on("left", () => { if (net === n) drawLobby(); });
    n.on("err", (m) => { if (net === n) lobMsg(m.msg, true); });
    n.on("close", (m) => {
      if (net !== n) return;
      if (mode === "play") { banner("연결 끊김<small>" + m.msg + "</small>", "red", 4000); finishRun(true); }
      lobMsg(m.msg + " (서버 주소: " + n.url + ")", true);
      drawLobby();
    });
    n.on("start", (m) => {
      if (net !== n) return;
      state = m.state; PID = m.pid;
      lobMsg("");
      beginPlay();
    });    drawLobby();
  }
  function drawLobby() {
    const r = net && net.room, ok = net && net.open && net.you;
    $("lobConnect").hidden = !!r;
    $("lobRoom").hidden = !r;
    $("btnCreate").disabled = $("btnJoin").disabled = !ok;
    $("btnRetry").hidden = !!ok;
    if (!r) return;
    $("lobCodeShow").textContent = r.code;
    $("lobList").innerHTML = r.players.map((p) =>
      `<li>${p.host ? "👑" : "🙂"} ${p.name.replace(/[<>&]/g, "")}${p.id === net.you ? " <small>(나)</small>" : ""}</li>`).join("") +
      `<li class="emp">${r.players.length < 4 ? `빈자리 ${4 - r.players.length}` : "가득 참"}</li>`;
    const host = r.host === net.you;
    $("btnLobStart").hidden = !host;
    $("lobWait").hidden = host;
    $("lobWait").textContent = r.started ? "게임 진행 중… 끝나면 다음 판에 같이 할 수 있어요" : "방장이 시작하길 기다리는 중…";
    $("btnLobStart").disabled = r.started;
  }
  $("lobName").onchange = (e) => {
    save.settings.name = e.target.value.replace(/[<>&"'`]/g, "").trim().slice(0, 12) || save.settings.name; store();
    if (net && !net.room && net.name !== save.settings.name) connectNet(); // 이름은 접속할 때 보내므로 다시 접속
  };
  $("lobServer").onchange = (e) => { save.settings.server = e.target.value.trim(); store(); connectNet(); };
  $("btnRetry").onclick = () => { A.ui(); connectNet(); };
  $("btnCreate").onclick = () => { A.ui(); lobMsg(""); net.create(); };
  $("btnJoin").onclick = () => {
    A.ui();
    const code = $("lobCode").value.trim().toUpperCase();
    if (code.length !== 4) { lobMsg("방 코드 4글자를 입력해 주세요.", true); return; }
    lobMsg(""); net.join(code);
  };
  $("lobCode").addEventListener("keydown", (e) => { if (e.key === "Enter") $("btnJoin").click(); });
  $("btnLobStart").onclick = () => { A.ui(); net.start(); };
  $("btnLobLeave").onclick = () => { A.ui(); net.leave(); };
  $("btnLobBack").onclick = () => { A.ui(); toTitle(); };
  $("btnMulti").onclick = () => { A.ui(); openLobby(); };

  // ── 시작 ──────────────────────────────────────────────
  R.init($("game"));
  I.init($("game"));
  toTitle();
  requestAnimationFrame(frame);

  // 디버그/테스트용 (브라우저 콘솔에서 EFD.debug.state 로 확인 가능)
  EFD.debug = { get state() { return state; }, get net() { return net; }, get pid() { return PID; }, startRun, save };
})();
