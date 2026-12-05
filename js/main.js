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
    if (invOpen) cmd.fire = false; // 가방을 보는 동안은 쏘지 않음 (게임은 계속 진행)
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
        banner(`웨이브 ${e.n}<small>${e.n === C.WAVES.length ? "마지막 습격이다. 버텨라!" : "놈들이 몰려온다"}</small>`, e.n === C.WAVES.length ? "red" : "");
        break;
      case "break": banner(`웨이브 ${e.n} 돌파<small>${C.BREAK_TIME}초 뒤 다음 습격</small>`, "", 2500); break;
      case "escape": banner(`구조 트럭 도착!<small>초록 화살표를 따라가 ${C.ESCAPE.holdTime}초 버텨라</small>`, "green", 4000); A.bgm("escape"); break;
      case "boss": setTimeout(() => banner("알파 좀비 출현!<small>정면에서 돌진을 피하라</small>", "red", 2600), 2500); break;
      case "bossdie": banner("알파 좀비 처치!", "green"); break;
      case "won": banner("탈출 성공!", "green", 3000); break;
      case "pdie": if (e.pid === PID) banner("사망", "red", 3000); break;
      case "wbreak": if (e.pid === PID) toast(`${C.ITEMS[e.k].icon} ${C.ITEMS[e.k].name}이(가) 부서졌다!`, "red"); break;
      case "invfull": if (e.pid === PID) toast("가방이 가득 찼다", "red"); break;
      case "loot": if (e.pid === PID) toast(`${C.ITEMS[e.k].icon} ${C.ITEMS[e.k].name} 획득`); break;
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
    const item = me.alive ? nearItem(me) : null, door = me.alive && !item ? EFD.World.doorNear(state, me) : null;
    const ph = $("pickHint");
    if (!ph.dataset.toast) {
      const key = I.isTouch ? "" : "[E] ";
      setText("pickHint", item ? `${key}${C.ITEMS[item.it.k].icon} ${itemLabel(item.it)} 줍기` : "");
    }
    $("btnUse").classList.toggle("show", !!(item || door));
    setText("btnUse", item ? "✋ 줍기" : "🚪 문");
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
  function magOf(me, d) { return Math.max(1, Math.round(d.mag * (1 + 0.35 * me.st.magUp))); }
  const CLS = { far: "원거리", mid: "중거리", near: "근거리" };
  const durBar = (it) => { const d = IT[it.k]; if (!d.dur) return ""; const k = it.dur / d.dur; return `<div class="du"><i style="width:${k * 100}%;background:${k < 0.25 ? "#ff6a4a" : k < 0.5 ? "#f0c04a" : "#8fd16a"}"></i></div>`; };
  function slotHtml(me, i) {
    const it = me.inv[i], on = me.sel === i;
    $("hs" + i).classList.toggle("on", on);
    if (!it) return `<span class="k">${i + 1}</span><span class="ic" style="opacity:.5">✊</span><span class="empty">맨주먹</span>`;
    const d = IT[it.k];
    let sub = "";
    if (d.t === "gun") {
      const mag = magOf(me, d), res = ammoOf(me, d.ammo);
      if (on && me.reloadT > 0) sub = `<div class="am rel">장전 중…</div>`;
      else sub = `<div class="am ${it.mag <= Math.ceil(mag * 0.25) ? "low" : ""}">${it.mag}<small>/${mag} 🎒${res}</small></div>`;
    } else if (d.max) sub = `<div class="am">×${it.n}</div>`;
    else sub = `<div class="am"><small>${CLS[d.cls] || ""}</small></div>`;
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

  let invOpen = false, invPick = -1, invDrawn = 0;
  function setInv(v) {
    if (v && (mode !== "play" || paused || !$("levelup").hidden)) return;
    if (!v && !invOpen) return;
    invOpen = v; invPick = -1;
    $("inv").hidden = !v;
    if (v) { I.releaseAll(); drawInv(); }
    A.ui();
  }
  function toggleInv() { setInv(!invOpen); }
  I.onTab = toggleInv;
  function cellHtml(me, i) {
    const it = me.inv[i];
    const cls = "ic2" + (i < 2 ? " hb" : "") + (invPick === i ? " pick" : "") + (i === me.sel ? " on" : "");
    if (!it) return `<button class="${cls}" data-i="${i}">${i < 2 ? `<span class="t">${i + 1}</span>` : ""}</button>`;
    const d = IT[it.k];
    const n = d.t === "gun" ? `${it.mag}` : it.n > 1 ? `×${it.n}` : "";
    return `<button class="${cls}" data-i="${i}" title="${d.name}">${i < 2 ? `<span class="t">${i + 1}</span>` : ""}${d.icon}<span class="n">${n}</span>${durBar(it)}</button>`;
  }
  function itemInfo(me, it) {
    const d = IT[it.k];
    const tName = { gun: "원거리 무기", melee: "근접 무기", throw: "투척 무기 (일회용)", ammo: "탄약", food: "음식", med: "의약품" }[d.t];
    let s = `<b>${d.icon} ${d.name}</b> <span style="color:var(--dim)">· ${tName}${d.cls && d.t !== "throw" ? " · " + CLS[d.cls] : ""}</span><br>`;
    const m = me.st;
    if (d.t === "gun") s += `피해 ${(d.dmg * m.dmgMul).toFixed(1)}${d.pellets > 1 ? ` ×${d.pellets + m.multi}발` : ""} · 초당 ${(d.rate * m.rateMul).toFixed(1)}발 · 탄창 ${magOf(me, d)} · 사거리 ${Math.round(d.range * m.rangeMul)} · 탄약: ${IT[d.ammo].name} (${ammoOf(me, d.ammo)})`;
    else if (d.t === "melee") s += `피해 ${(d.dmg * m.dmgMul).toFixed(1)} · 길이 ${d.reach} · 초당 ${(d.rate * m.rateMul).toFixed(1)}회`;
    else if (d.t === "throw") s += `피해 ${d.dmg} · 폭발 반경 ${d.blast}${it.k === "molotov" ? " · 땅에 불길" : ""}`;
    else if (d.t === "ammo") s += `총에 넣는 탄약 (최대 ${d.max}개씩 겹침)`;
    else if (d.t === "food") s += [d.food ? `배고픔 ${d.food > 0 ? "+" : ""}${d.food}` : "", d.water ? `목마름 ${d.water > 0 ? "+" : ""}${d.water}` : ""].filter(Boolean).join(" · ");
    else if (d.t === "med") s += `체력 +${d.hp}`;
    if (d.dur) s += `<br>내구도 ${it.dur} / ${d.dur}`;
    return s;
  }
  function drawInv() {
    invDrawn = performance.now();
    const me = state && state.players[PID];
    if (!me) return;
    let h = "";
    for (let i = 0; i < 2; i++) h += cellHtml(me, i);
    $("invHand").innerHTML = h;
    h = "";
    for (let i = 2; i < me.inv.length; i++) h += cellHtml(me, i);
    $("invBag").innerHTML = h;
    const m = me.st, row = (a, b) => `<div><span>${a}</span><b>${b}</b></div>`;
    $("invStat").innerHTML =
      row("❤️ 체력", `${me.hp} / ${me.maxHp}`) + row("🍖 배고픔", Math.ceil(me.hunger) + " / 100") + row("💧 목마름", Math.ceil(me.thirst) + " / 100") +
      row("⭐ 레벨", `${me.level} (${me.xp}/${me.xpNext})`) + row("💀 처치", me.kills) + row("🏃 이동 속도", Math.round(m.moveSpeed)) +
      row("⚔️ 피해 배율", "×" + m.dmgMul.toFixed(2)) + row("🔥 공격 속도", "×" + m.rateMul.toFixed(2)) + row("🔄 재장전", "×" + m.reloadMul.toFixed(2)) +
      row("🎯 치명타", Math.round(m.crit * 100) + "%") + (m.pierce ? row("➶ 관통", "+" + m.pierce) : "") + (m.regen ? row("➕ 재생", "있음") : "");
    const sel = invPick >= 0 ? me.inv[invPick] : null;
    if (sel) {
      const d = IT[sel.k];
      $("invInfo").innerHTML = itemInfo(me, sel) + "<br>" +
        (d.t === "food" || d.t === "med" ? `<button class="btn small main" data-op="use">사용</button>` : "") +
        (invPick >= 2 ? `<button class="btn small" data-op="h0">1번 칸으로</button><button class="btn small" data-op="h1">2번 칸으로</button>` : "") +
        `<button class="btn small" data-op="drop">버리기</button>`;
    } else $("invInfo").innerHTML = `<span style="color:var(--dim)">칸을 눌러 아이템을 확인하세요.</span>`;
  }
  $("inv").addEventListener("pointerdown", (e) => e.stopPropagation());
  $("inv").addEventListener("click", (e) => {
    if (!state) return;
    const me = state.players[PID];
    const cell = e.target.closest(".ic2"), op = e.target.closest("[data-op]");
    if (cell) {
      const i = +cell.dataset.i;
      if (invPick < 0) { if (me.inv[i]) invPick = i; }
      else if (invPick === i) invPick = -1;
      else { I.pressAct({ op: "swap", a: invPick, b: i }); invPick = -1; }
      A.ui();
    } else if (op && invPick >= 0) {
      const o = op.dataset.op;
      if (o === "use") I.pressAct({ op: "use", i: invPick });
      else if (o === "drop") { I.pressAct({ op: "drop", i: invPick }); invPick = -1; }
      else { I.pressAct({ op: "swap", a: invPick, b: o === "h0" ? 0 : 1 }); invPick = -1; }
      A.ui();
    }
    setTimeout(drawInv, 40); // 다음 틱에 반영된 뒤 다시 그림
    drawInv();
  });
  $("invClose").onclick = () => setInv(false);

  // ── 레벨업 ────────────────────────────────────────────
  const UP = {};
  C.UPGRADES.forEach((u) => (UP[u.id] = u));
  UP.heal = { id: "heal", name: "응급 처치", icon: "➕", desc: "체력 1 회복", max: 99 };

  function openLevelUp() {
    const me = state.players[PID];
    setInv(false);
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
    if (mode === "play" && $("levelup").hidden && !paused && (e.code === "Digit1" || e.code === "Digit2")) selectSlot(+e.code.slice(5) - 1);
    if (mode === "play" && (e.code === "Escape" || e.code === "KeyP")) {
      if (!$("levelup").hidden) return;
      if (mapOpen && e.code === "Escape") { setMap(false); return; }
      if (invOpen && e.code === "Escape") { setInv(false); return; }
      setPause(!paused);
    }
    if (!$("levelup").hidden && /^Digit[1-3]$/.test(e.code)) pickChoice(+e.code.slice(5) - 1);
    if (mode === "title" && $("title").hidden === false && e.code === "Enter") startRun();
  });

  // ── 결과 ──────────────────────────────────────────────
  function finishRun(quit) {
    if (mode !== "play") return;
    mode = "over";
    setMap(false); setInv(false);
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
    const acc = me.shots ? Math.min(100, Math.round((me.hits / Math.max(1, me.shots)) * 100)) : 0;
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
  bindHold("btnBag", () => toggleInv());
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
