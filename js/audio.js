/* =====================================================================
 * audio.js — 소리
 *  - 배경음악/일부 효과음은 원작 Escape from Death의 파일(audio/ 폴더)을 재사용합니다.
 *  - 자주 나는 소리(총소리, 타격음)는 파일 없이 코드로 합성합니다.
 * ===================================================================== */
var EFD = (globalThis.EFD = globalThis.EFD || {});

EFD.Audio = (function () {
  const BASE = "audio/";
  const SFX_FILES = { gun: "fksnd_ar.mp3", boom: "fksnd_ex.mp3", roar: "mobd_roar.mp3", scream: "mobd_scr.mp3", splash: "mobd_splash.mp3", click: "sfx_clk.mp3" };
  const BGM_FILES = { menu: "bgmd_menu.mp3", battle: "bgmd_btl.mp3", escape: "bgmd_esc.mp3" };

  let ac = null, master = null, sfxGain = null;
  const buffers = {};
  let bgmEl = null, bgmName = null;
  let vol = { sfx: 0.7, bgm: 0.45 };
  const lastPlay = {};
  let noiseBuf = null;

  function unlock() {
    if (ac) { if (ac.state === "suspended") ac.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ac = new AC();
    master = ac.createGain(); master.connect(ac.destination);
    sfxGain = ac.createGain(); sfxGain.gain.value = vol.sfx; sfxGain.connect(master);
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 0.5, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    for (const k in SFX_FILES) {
      fetch(BASE + SFX_FILES[k]).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
        .then((b) => ac.decodeAudioData(b)).then((buf) => (buffers[k] = buf)).catch(() => {});
    }
    if (bgmName && bgmEl && bgmEl.paused) bgmEl.play().catch(() => {});
  }

  function setVolume(v) {
    vol = Object.assign(vol, v);
    if (sfxGain) sfxGain.gain.value = vol.sfx;
    if (bgmEl) bgmEl.volume = vol.bgm;
  }

  function bgm(name) {
    if (bgmName === name) return;
    bgmName = name;
    if (bgmEl) { bgmEl.pause(); bgmEl = null; }
    if (!name) return;
    bgmEl = new window.Audio(BASE + BGM_FILES[name]);
    bgmEl.loop = true;
    bgmEl.volume = vol.bgm;
    bgmEl.play().catch(() => {});
  }
  function pauseBgm(p) { if (bgmEl) p ? bgmEl.pause() : bgmEl.play().catch(() => {}); }

  // ── 보조 ──
  function throttle(k, ms) {
    const now = performance.now();
    if (lastPlay[k] && now - lastPlay[k] < ms) return false;
    lastPlay[k] = now;
    return true;
  }
  function playBuf(k, gain, rate) {
    if (!ac || !buffers[k]) return false;
    const src = ac.createBufferSource();
    src.buffer = buffers[k];
    src.playbackRate.value = rate || 1;
    const g = ac.createGain(); g.gain.value = gain;
    src.connect(g); g.connect(sfxGain);
    src.start();
    return true;
  }
  function noise(dur, freq, type, gain, q) {
    if (!ac) return;
    const t = ac.currentTime;
    const src = ac.createBufferSource(); src.buffer = noiseBuf;
    const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q || 1;
    const g = ac.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f); f.connect(g); g.connect(sfxGain);
    src.start(t); src.stop(t + dur);
  }
  function tone(freq, dur, type, gain, slide) {
    if (!ac) return;
    const t = ac.currentTime;
    const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
    const g = ac.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(sfxGain);
    o.start(t); o.stop(t + dur);
  }

  // ── 게임 이벤트 → 소리 ──
  function onEvent(e, localPid) {
    if (!ac) return;
    const mine = e.pid === undefined || e.pid === localPid;
    switch (e.t) {
      case "shot":
        if (!throttle("shot", 45)) break;
        if (e.k === "bow") { noise(0.08, 1600, "bandpass", mine ? 0.2 : 0.08, 2); break; }
        if (!playBuf("gun", mine ? 0.35 : 0.15, 0.95 + Math.random() * 0.1)) {
          noise(0.08, 2400, "highpass", mine ? 0.35 : 0.15);
          tone(140, 0.07, "square", mine ? 0.12 : 0.05, 60);
        }
        break;
      case "hit": if (throttle("hit", 35)) noise(0.05, e.crit ? 1800 : 900, "bandpass", e.crit ? 0.35 : 0.22, 3); break;
      case "kill": if (throttle("kill", 50)) { noise(0.14, 400, "lowpass", 0.35); tone(110, 0.12, "sawtooth", 0.06, 50); } break;
      case "explode":
        if (!throttle("boom", 60)) break;
        if (!playBuf("boom", e.big ? 0.7 : 0.25, e.big ? 1 : 1.4)) { noise(0.5, 300, "lowpass", e.big ? 0.8 : 0.3); tone(70, 0.4, "sine", 0.4, 30); }
        break;
      case "fuse": if (throttle("fuse", 80)) tone(880, 0.25, "square", 0.08, 1760); break;
      case "phurt": if (mine) { tone(90, 0.3, "sawtooth", 0.3, 40); noise(0.2, 500, "lowpass", 0.5); } break;
      case "pdie": if (mine) { tone(200, 1.2, "sawtooth", 0.3, 30); playBuf("scream", 0.5, 0.8); } break;
      case "reload": if (mine) { tone(1200, 0.04, "square", 0.08); setTimeout(() => tone(900, 0.05, "square", 0.08), 120); } break;
      case "reloaded": if (mine) { noise(0.06, 3000, "bandpass", 0.25, 4); tone(600, 0.05, "square", 0.08); } break;
      case "pickup": if (mine && throttle("pickup", 40)) tone(900 + Math.random() * 300, 0.06, "sine", 0.08, 1500); break;
      case "levelup":
        if (mine) [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.18, "triangle", 0.16), i * 70));
        break;
      case "upgrade": if (mine) playBuf("click", 0.5) || tone(700, 0.08, "triangle", 0.15, 1000); break;
      case "dash": if (mine) noise(0.18, 1200, "bandpass", 0.25, 0.8); break;
      case "spit": if (throttle("spit", 120)) playBuf("splash", 0.18, 1.4) || noise(0.12, 700, "bandpass", 0.12, 2); break;
      case "heal": if (mine) [660, 880].forEach((f, i) => setTimeout(() => tone(f, 0.15, "sine", 0.15), i * 90)); break;
      case "wave": tone(220, 0.5, "sawtooth", 0.12, 110); setTimeout(() => tone(220, 0.6, "sawtooth", 0.12, 110), 350); break;
      case "roar": case "boss": playBuf("roar", 0.8, 0.85) || tone(80, 1, "sawtooth", 0.4, 40); break;
      case "escape": [392, 523, 659].forEach((f, i) => setTimeout(() => tone(f, 0.35, "triangle", 0.2), i * 140)); break;
      case "objhit": if (throttle("objhit", 60)) noise(0.05, e.k === "fridge" || e.k === "tv" || e.k === "barrel" || e.k === "gas" ? 2400 : 700, "bandpass", 0.18, 4); break;
      case "door": // 삐걱 + 탁
        if (e.r === "blocked") { if (mine) tone(140, 0.08, "square", 0.08); break; }
        if (e.r === "open") { tone(210, 0.28, "sawtooth", 0.035, 320); noise(0.05, 900, "bandpass", 0.18, 3); }
        else { tone(300, 0.2, "sawtooth", 0.03, 190); setTimeout(() => noise(0.08, 300, "lowpass", 0.4), 200); }
        break;
      case "smash": if (throttle("smash", 40)) { noise(0.28, 500, "lowpass", 0.4); noise(0.12, 2200, "bandpass", 0.15, 2); } break;
      case "floor": if (mine) { [0, 90, 180].forEach((d, i) => setTimeout(() => noise(0.05, e.fl ? 600 + i * 150 : 900 - i * 150, "bandpass", 0.2, 3), d)); } break;
      case "swing": if (mine) { noise(0.1, e.hit ? 600 : 2600, "bandpass", e.hit ? 0.35 : 0.15, 2); if (e.hit) tone(120, 0.08, "square", 0.1, 60); } break;
      case "throw": if (mine) noise(0.15, 1800, "bandpass", 0.15, 1); break;
      case "fire": noise(0.6, 900, "lowpass", 0.3); break;
      case "wallbreak": noise(0.9, 220, "lowpass", 0.7); setTimeout(() => noise(0.5, 600, "lowpass", 0.35), 150); break;
      case "loot": if (mine) { tone(700, 0.05, "triangle", 0.12); setTimeout(() => tone(1050, 0.07, "triangle", 0.12), 60); } break;
      case "consume": if (mine) { noise(0.12, 1200, "bandpass", 0.2, 3); setTimeout(() => noise(0.12, 900, "bandpass", 0.2, 3), 150); } break;
      case "equip": case "invmove": case "drop": if (mine) tone(500, 0.04, "square", 0.06); break;
      case "dry": if (mine) tone(1500, 0.03, "square", 0.08); break;
      case "invfull": case "full": if (mine) tone(160, 0.1, "square", 0.1); break;
      case "wbreak": if (mine) { noise(0.2, 2500, "highpass", 0.3); tone(300, 0.2, "sawtooth", 0.1, 80); } break;
      case "boxopen": if (mine) { noise(0.12, 700, "bandpass", 0.2, 2); tone(260, 0.1, "triangle", 0.05, 200); } break;
      case "craft": if (mine) { [0, 110, 220].forEach((d) => setTimeout(() => noise(0.05, 2400, "bandpass", 0.25, 4), d)); } break;
      case "build": noise(0.2, 400, "lowpass", 0.35); setTimeout(() => tone(180, 0.06, "square", 0.08), 120); break;
      case "block": if (mine) { tone(900, 0.05, "square", 0.12, 400); noise(0.08, 3000, "highpass", 0.2); } break;
      case "learn": if (mine) [440, 554, 659, 880].forEach((f, i) => setTimeout(() => tone(f, 0.14, "triangle", 0.14), i * 80)); break;
      case "wear": case "mod": if (mine) noise(0.1, 1500, "bandpass", 0.18, 2); break;
      case "noplace": case "nocraft": if (mine) tone(160, 0.1, "square", 0.1); break;
      case "won": [523, 659, 784, 1047, 1319].forEach((f, i) => setTimeout(() => tone(f, 0.3, "triangle", 0.2), i * 110)); break;
    }
  }

  function ui() { if (ac) playBuf("click", 0.4) || tone(800, 0.05, "triangle", 0.12); }

  return { unlock, bgm, pauseBgm, onEvent, setVolume, ui, get vol() { return vol; } };
})();
