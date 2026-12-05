/* =====================================================================
 * input.js — 키보드 / 마우스 / 터치 / 게임패드 입력을 "명령"으로 바꿉니다.
 * ---------------------------------------------------------------------
 * 명령 형식 (멀티플레이 때 서버로 보낼 내용과 똑같음):
 *   { mx, my, a, fire, dash, reload }
 *   mx,my : 이동 방향 (-1 ~ 1)
 *   a     : 조준 각도 (라디안)
 *   fire  : 사격 중인지
 *   dash  : 이번에 대시를 눌렀는지 (한 번만 true)
 *   reload: 이번에 재장전을 눌렀는지 (한 번만 true)
 *   use   : 이번에 줍기·문 열기(E)를 눌렀는지 (한 번만 true)
 *   act   : 가방 조작 목록 [{op:"sel"|"cycle"|"swap"|"use"|"drop", ...}] (없으면 빠짐)
 * ===================================================================== */
var EFD = (globalThis.EFD = globalThis.EFD || {});

EFD.Input = (function () {
  const keys = new Set();
  const mouse = { x: 0, y: 0, down: false, active: false };
  let dashLatch = false, reloadLatch = false, useLatch = false;
  let acts = [];
  let clickLatch = false; // 아주 짧은 클릭도 한 번은 쏘도록
  let isTouch = false;
  let lastAim = 0;

  // 터치 조이스틱 상태 (화면 왼쪽 = 이동, 오른쪽 = 조준·사격)
  const STICK_R = 60;
  const sticks = {
    move: { id: null, ox: 0, oy: 0, x: 0, y: 0, vx: 0, vy: 0 },
    aim: { id: null, ox: 0, oy: 0, x: 0, y: 0, vx: 0, vy: 0 },
  };

  function init(canvas) {
    window.addEventListener("keydown", (e) => {
      if (e.repeat) return;
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return; // 닉네임·방 코드 입력 중엔 게임 조작 아님
      const k = e.code;
      keys.add(k);
      if (k === "Space" || k === "ShiftLeft" || k === "ShiftRight") dashLatch = true;
      if (k === "KeyR") reloadLatch = true;
      if (k === "KeyE") pressUse();
      if (k === "KeyQ") acts.push({ op: "quick" });
      if (EFD.Input.onKey) EFD.Input.onKey(k);
      if (k === "Tab") { e.preventDefault(); if (EFD.Input.onTab) EFD.Input.onTab(); }
      if (k === "Space" || k.startsWith("Arrow")) e.preventDefault();
    });
    window.addEventListener("keyup", (e) => keys.delete(e.code));
    // 마우스 휠: 하단 바 두 칸 사이를 바꿈
    let wheelT = 0;
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const now = performance.now();
      if (now - wheelT < 120 || Math.abs(e.deltaY) < 1) return;
      wheelT = now;
      acts.push({ op: "cycle" });
    }, { passive: false });
    window.addEventListener("blur", () => { keys.clear(); mouse.down = false; });

    canvas.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") return touchDown(e);
      setTouch(false);
      mouse.active = true;
      if (e.button === 0) { mouse.down = true; clickLatch = true; }
      if (e.button === 2) dashLatch = true;
    });
    window.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return touchMove(e);
      mouse.x = e.clientX; mouse.y = e.clientY;
      if (!isTouch) mouse.active = true; // 터치 기기의 가짜 마우스 이동은 무시
    });
    window.addEventListener("pointerup", (e) => {
      if (e.pointerType === "touch") return touchUp(e);
      if (e.button === 0) mouse.down = false;
    });
    window.addEventListener("pointercancel", (e) => { if (e.pointerType === "touch") touchUp(e); });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    if (matchMedia("(pointer: coarse)").matches) setTouch(true);
  }

  function setTouch(v) {
    if (isTouch === v) return;
    isTouch = v;
    document.body.classList.toggle("touch", v);
  }

  function touchDown(e) {
    setTouch(true);
    const left = e.clientX < window.innerWidth / 2;
    const st = left ? sticks.move : sticks.aim;
    if (st.id !== null) return;
    st.id = e.pointerId;
    st.ox = st.x = e.clientX; st.oy = st.y = e.clientY;
    st.vx = st.vy = 0;
  }
  function touchMove(e) {
    for (const k in sticks) {
      const st = sticks[k];
      if (st.id !== e.pointerId) continue;
      let dx = e.clientX - st.ox, dy = e.clientY - st.oy;
      const d = Math.hypot(dx, dy);
      if (d > STICK_R) {
        // 손가락이 멀리 가면 조이스틱 중심이 따라감
        st.ox += (dx / d) * (d - STICK_R); st.oy += (dy / d) * (d - STICK_R);
        dx = e.clientX - st.ox; dy = e.clientY - st.oy;
      }
      st.x = e.clientX; st.y = e.clientY;
      st.vx = dx / STICK_R; st.vy = dy / STICK_R;
    }
  }
  function touchUp(e) {
    for (const k in sticks) {
      const st = sticks[k];
      if (st.id === e.pointerId) { st.id = null; st.vx = st.vy = 0; }
    }
  }

  function pressDash() { dashLatch = true; }
  function pressReload() { reloadLatch = true; }
  // E: 화면 쪽(main)이 먼저 보관함 열기를 처리하면 true를 돌려줌 → 그땐 줍기·문 명령을 보내지 않음
  function pressUse() { if (!(EFD.Input.onUse && EFD.Input.onUse())) useLatch = true; }
  function pressAct(a) { if (acts.length < 8) acts.push(a); }
  function releaseAll() {
    keys.clear(); mouse.down = false;
    for (const k in sticks) { sticks[k].id = null; sticks[k].vx = sticks[k].vy = 0; }
  }

  function readPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      const dz = (v) => (Math.abs(v) < 0.2 ? 0 : v);
      return {
        mx: dz(gp.axes[0] || 0), my: dz(gp.axes[1] || 0),
        ax: dz(gp.axes[2] || 0), ay: dz(gp.axes[3] || 0),
        fire: !!(gp.buttons[7] && gp.buttons[7].pressed) || !!(gp.buttons[5] && gp.buttons[5].pressed),
        dash: !!((gp.buttons[0] && gp.buttons[0].pressed) || (gp.buttons[4] && gp.buttons[4].pressed) || (gp.buttons[6] && gp.buttons[6].pressed)),
        reload: !!(gp.buttons[2] && gp.buttons[2].pressed),
        use: !!(gp.buttons[3] && gp.buttons[3].pressed),
        cycle: !!(gp.buttons[1] && gp.buttons[1].pressed),
        pause: !!(gp.buttons[9] && gp.buttons[9].pressed),
        map: !!(gp.buttons[8] && gp.buttons[8].pressed),
      };
    }
    return null;
  }
  let padPrev = { dash: false, reload: false, use: false, cycle: false, pause: false, map: false };

  /**
   * 현재 입력을 명령으로 만듭니다.
   * view: { px, py } = 화면 위 내 캐릭터 위치(픽셀)
   * autoAim: 자동 조준 각도(없으면 null) — 터치에서 오른쪽 스틱을 안 쓸 때 사용
   */
  function command(view, autoAim) {
    let mx = 0, my = 0, a = lastAim, fire = false;

    if (keys.has("KeyA") || keys.has("ArrowLeft")) mx -= 1;
    if (keys.has("KeyD") || keys.has("ArrowRight")) mx += 1;
    if (keys.has("KeyW") || keys.has("ArrowUp")) my -= 1;
    if (keys.has("KeyS") || keys.has("ArrowDown")) my += 1;

    if (!isTouch && mouse.active) {
      a = Math.atan2(mouse.y - view.py, mouse.x - view.px);
      fire = mouse.down || clickLatch;
    }

    if (isTouch) {
      const m = sticks.move, s = sticks.aim;
      if (m.id !== null) { mx = m.vx; my = m.vy; }
      const sl = Math.hypot(s.vx, s.vy);
      if (s.id !== null && sl > 0.2) { a = Math.atan2(s.vy, s.vx); fire = sl > 0.35; }
      else if (autoAim !== null && autoAim !== undefined) { a = autoAim; fire = true; }
      else if (Math.hypot(mx, my) > 0.2) a = Math.atan2(my, mx);
    }

    const pad = readPad();
    if (pad) {
      if (pad.mx || pad.my) { mx = pad.mx; my = pad.my; }
      if (Math.hypot(pad.ax, pad.ay) > 0.3) a = Math.atan2(pad.ay, pad.ax);
      else if (autoAim !== null && autoAim !== undefined && !mouse.active) { a = autoAim; fire = true; }
      if (pad.fire) fire = true;
      if (pad.dash && !padPrev.dash) dashLatch = true;
      if (pad.reload && !padPrev.reload) reloadLatch = true;
      if (pad.use && !padPrev.use) pressUse();
      if (pad.cycle && !padPrev.cycle) acts.push({ op: "cycle" });
      if (pad.pause && !padPrev.pause && EFD.Input.onPadPause) EFD.Input.onPadPause();
      if (pad.map && !padPrev.map && EFD.Input.onPadMap) EFD.Input.onPadMap();
      padPrev = pad;
    }

    lastAim = a;
    const cmd = { mx, my, a, fire, dash: dashLatch, reload: reloadLatch, use: useLatch };
    if (acts.length) { cmd.act = acts; acts = []; }
    dashLatch = false; reloadLatch = false; useLatch = false; clickLatch = false;
    return cmd;
  }

  return {
    init, command, pressDash, pressReload, pressUse, pressAct, releaseAll, sticks, STICK_R,
    get isTouch() { return isTouch; },
    get usingPad() { return !!readPad(); },
    onPadPause: null,
    onPadMap: null,
    onTab: null,
    onUse: null,
    onKey: null,
  };
})();
