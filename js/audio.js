// ============================================================
// audio.js — tiny WebAudio synth for all SFX. No assets.
// Context unlocks on first user gesture; M toggles mute.
// ============================================================

let AC = null, masterGain = null, muted = false;
let _amb = null;
let _lastRubbleT = -99;
let _activeVoices = 0;
const MAX_AUDIO_VOICES = 24;

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!AC) return;
    if (document.visibilityState === 'hidden') {
      if (AC.state === 'running') AC.suspend().catch(() => {});
    } else if (!muted && AC.state === 'suspended') {
      AC.resume().catch(() => {});
    }
  });
}

function _makeNoiseBuffer(seconds, pink) {
  const len = Math.floor(AC.sampleRate * seconds);
  const buf = AC.createBuffer(1, len, AC.sampleRate);
  const d = buf.getChannelData(0);
  if (!pink) {
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }
  // Voss-McCartney / Paul Kellet pink noise for softer wind & rain beds
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  // 80ms crossfade at loop seam so looping is completely click-free
  const fade = Math.min(Math.floor(AC.sampleRate * 0.08), len >> 3);
  for (let i = 0; i < fade; i++) {
    const k = i / fade;
    d[len - fade + i] = d[len - fade + i] * (1 - k) + d[i] * k;
  }
  return buf;
}

function _initAmbience() {
  if (!AC || _amb) return;
  const pinkBuf = _makeNoiseBuffer(2.5, true);

  // 1) Wind / outdoor city air bed
  const windSrc = AC.createBufferSource();
  windSrc.buffer = pinkBuf; windSrc.loop = true;
  const windF = AC.createBiquadFilter();
  windF.type = 'lowpass'; windF.frequency.value = 260; windF.Q.value = 0.7;
  const windG = AC.createGain();
  windG.gain.value = 0.0001;
  windSrc.connect(windF); windF.connect(windG); windG.connect(masterGain);
  windSrc.start();

  // 2) Rain / overcast weather hiss
  const rainSrc = AC.createBufferSource();
  rainSrc.buffer = pinkBuf; rainSrc.loop = true;
  const rainF = AC.createBiquadFilter();
  rainF.type = 'bandpass'; rainF.frequency.value = 1550; rainF.Q.value = 0.65;
  const rainG = AC.createGain();
  rainG.gain.value = 0.0001;
  rainSrc.connect(rainF); rainF.connect(rainG); rainG.connect(masterGain);
  rainSrc.start();

  // 3) TK hold / hover resonant psychic hum (dual harmonic oscillators)
  const tkOsc1 = AC.createOscillator();
  const tkOsc2 = AC.createOscillator();
  tkOsc1.type = 'sine'; tkOsc1.frequency.value = 108;
  tkOsc2.type = 'triangle'; tkOsc2.frequency.value = 162;
  const tkF = AC.createBiquadFilter();
  tkF.type = 'bandpass'; tkF.frequency.value = 280; tkF.Q.value = 2.4;
  const tkG = AC.createGain();
  tkG.gain.value = 0.0001;
  tkOsc1.connect(tkF); tkOsc2.connect(tkF);
  tkF.connect(tkG); tkG.connect(masterGain);
  tkOsc1.start(); tkOsc2.start();

  _amb = { windF, windG, rainF, rainG, tkOsc1, tkOsc2, tkF, tkG };
}

function audioInit() {
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = AC.createGain();
    masterGain.gain.value = muted ? 0 : 0.42;
    masterGain.connect(AC.destination);
    _initAmbience();
  } catch (e) { AC = null; }
}
function audioMute() {
  muted = !muted;
  if (masterGain) masterGain.gain.value = muted ? 0 : 0.42;
  return muted;
}

function audioUpdateAmbience(dt, rainF, speed, hoverOn, heldMass) {
  if (!AC || !_amb || AC.state !== 'running') return;
  const now = AC.currentTime;
  const tau = 0.14;
  if (muted) {
    _amb.windG.gain.setTargetAtTime(0.0001, now, 0.08);
    _amb.rainG.gain.setTargetAtTime(0.0001, now, 0.08);
    _amb.tkG.gain.setTargetAtTime(0.0001, now, 0.08);
    return;
  }
  const active = (rainF > 0 || speed > 0 || hoverOn || heldMass > 0 || dt > 0);
  const sp = Math.min(1, (speed || 0) / 24);
  const wTarget = active ? (0.045 + sp * 0.075 + (hoverOn ? 0.045 : 0)) : 0.0001;
  const wFreq = 220 + sp * 280 + (hoverOn ? 110 : 0);
  _amb.windG.gain.setTargetAtTime(wTarget, now, tau);
  _amb.windF.frequency.setTargetAtTime(wFreq, now, tau);

  const rf = Math.max(0, Math.min(1, rainF || 0));
  _amb.rainG.gain.setTargetAtTime(rf > 0.01 ? rf * 0.14 : 0.0001, now, 0.25);
  _amb.rainF.frequency.setTargetAtTime(1250 + rf * 750, now, 0.25);

  const tkActive = !!hoverOn || (heldMass > 0);
  const massF = Math.min(1, Math.log10(1 + Math.max(0, heldMass || 0)) / 3);
  const tkGain = tkActive ? (0.032 + massF * 0.042 + (hoverOn ? 0.036 : 0)) : 0.0001;
  const baseHz = hoverOn ? 124 + sp * 26 : 94 + massF * 34;
  _amb.tkG.gain.setTargetAtTime(tkGain, now, 0.09);
  _amb.tkOsc1.frequency.setTargetAtTime(baseHz, now, 0.1);
  _amb.tkOsc2.frequency.setTargetAtTime(baseHz * 1.5, now, 0.1);
  _amb.tkF.frequency.setTargetAtTime(220 + massF * 240 + (hoverOn ? 120 : 0), now, 0.1);
}

function tone(o) {
  if (!AC || muted || _activeVoices >= MAX_AUDIO_VOICES) return;
  _activeVoices++;
  const t0 = AC.currentTime + (o.when || 0);
  const osc = AC.createOscillator();
  const g = AC.createGain();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(o.f0, t0);
  if (o.f1) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t0 + o.dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(o.vol || 0.2, t0 + (o.attack || 0.01));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
  osc.connect(g); g.connect(masterGain);
  osc.onended = () => { _activeVoices = Math.max(0, _activeVoices - 1); };
  osc.start(t0); osc.stop(t0 + o.dur + 0.05);
}
let noiseBuf = null;
function noise(o) {
  if (!AC || muted || _activeVoices >= MAX_AUDIO_VOICES) return;
  _activeVoices++;
  if (!noiseBuf) noiseBuf = _makeNoiseBuffer(1.0, false);
  const t0 = AC.currentTime + (o.when || 0);
  const src = AC.createBufferSource();
  src.buffer = noiseBuf; src.loop = true;
  const f = AC.createBiquadFilter();
  f.type = o.ftype || 'lowpass';
  f.frequency.setValueAtTime(o.f0 || 1000, t0);
  if (o.f1) f.frequency.exponentialRampToValueAtTime(Math.max(30, o.f1), t0 + o.dur);
  f.Q.value = o.q || 0.8;
  const g = AC.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(o.vol || 0.2, t0 + (o.attack || 0.008));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
  src.connect(f); f.connect(g); g.connect(masterGain);
  src.onended = () => { _activeVoices = Math.max(0, _activeVoices - 1); };
  src.start(t0); src.stop(t0 + o.dur + 0.05);
}

// ---------- game SFX ----------
function audioGrab() {
  tone({ f0: 170, f1: 70, dur: 0.2, type: 'sawtooth', vol: 0.10 });
  noise({ dur: 0.22, f0: 500, f1: 1600, ftype: 'bandpass', q: 2, vol: 0.10 });
}
function audioThrow(speed) {
  const v = Math.min(0.3, 0.08 + speed * 0.012);
  noise({ dur: 0.28, f0: 400, f1: 2600, ftype: 'bandpass', q: 1.4, vol: v });
  tone({ f0: 240, f1: 90, dur: 0.16, type: 'triangle', vol: v * 0.8 });
}
function audioShove() {
  noise({ dur: 0.14, f0: 600, f1: 2400, ftype: 'highpass', vol: 0.14 });
  tone({ f0: 210, f1: 80, dur: 0.12, type: 'square', vol: 0.07 });
}
function audioBreak() {
  noise({ dur: 0.13, f0: 1400, ftype: 'bandpass', q: 0.7, vol: 0.28 });
  tone({ f0: 190, f1: 55, dur: 0.1, type: 'square', vol: 0.12 });
}
function audioShoot() {
  noise({ dur: 0.095, f0: 2600, f1: 420, ftype: 'bandpass', q: 0.65, vol: 0.26 });
  noise({ dur: 0.045, f0: 4200, f1: 1100, ftype: 'highpass', q: 0.9, vol: 0.14 });
  tone({ f0: 175, f1: 52, dur: 0.085, type: 'square', vol: 0.11 });
  // crisp metallic slide-blowback snap
  tone({ f0: 1280, f1: 680, dur: 0.032, type: 'triangle', vol: 0.045, when: 0.045 });
}
function audioClubSwing() {
  noise({ dur: 0.19, f0: 260, f1: 1150, ftype: 'bandpass', q: 1.5, vol: 0.16 });
  tone({ f0: 185, f1: 88, dur: 0.14, type: 'triangle', vol: 0.065, when: 0.03 });
}
function audioClubHit(heavy) {
  noise({ dur: 0.14, f0: heavy ? 850 : 1200, f1: 180, ftype: 'bandpass', q: 0.8, vol: heavy ? 0.30 : 0.22 });
  tone({ f0: heavy ? 130 : 165, f1: 42, dur: 0.12, type: 'triangle', vol: heavy ? 0.24 : 0.16 });
  tone({ f0: 620, f1: 240, dur: 0.045, type: 'square', vol: 0.05 });
}
function audioWeaponEquip(kind) {
  if (kind === 'gun') {
    // metallic slide-rack / holster draw click
    noise({ dur: 0.07, f0: 1800, f1: 900, ftype: 'bandpass', q: 1.4, vol: 0.09 });
    tone({ f0: 920, f1: 1380, dur: 0.045, type: 'triangle', vol: 0.055, when: 0.04 });
    tone({ f0: 1180, f1: 760, dur: 0.04, type: 'triangle', vol: 0.05, when: 0.10 });
  } else if (kind === 'club') {
    // heavy wood/steel grip draw thump
    noise({ dur: 0.11, f0: 520, f1: 260, ftype: 'bandpass', q: 1.1, vol: 0.10 });
    tone({ f0: 210, f1: 115, dur: 0.08, type: 'triangle', vol: 0.07, when: 0.03 });
  } else {
    // crisp holster stow rustle
    noise({ dur: 0.09, f0: 950, f1: 380, ftype: 'lowpass', q: 0.9, vol: 0.075 });
  }
}
function audioEnemyShot(dist) {
  if (!AC || muted) return;
  const d = Math.max(1, dist || 10);
  const att = Math.max(0.06, Math.min(1, 22 / (d + 12)));
  const fTop = Math.max(900, 2900 - d * 18);
  noise({ dur: 0.085, f0: fTop, f1: 420, ftype: 'bandpass', q: 0.9, vol: 0.23 * att });
  tone({ f0: 190, f1: 64, dur: 0.075, type: 'sawtooth', vol: 0.085 * att });
}
function audioRubbleCollapse(dist) {
  if (!AC || muted) return;
  const now = AC.currentTime;
  if (now - _lastRubbleT < 0.14) return;
  _lastRubbleT = now;
  const d = Math.max(1, dist || 12);
  const att = Math.max(0.05, Math.min(1, 28 / (d + 14)));
  noise({ dur: 0.36, f0: 620, f1: 110, ftype: 'lowpass', q: 0.9, vol: 0.30 * att });
  tone({ f0: 84, f1: 34, dur: 0.28, type: 'sine', vol: 0.22 * att });
}
function audioDroneScan(alert) {
  if (!AC || muted) return;
  if (alert) {
    tone({ f0: 980, f1: 1460, dur: 0.09, type: 'triangle', vol: 0.11 });
    tone({ f0: 1220, f1: 1780, dur: 0.12, type: 'triangle', vol: 0.12, when: 0.11 });
  } else {
    tone({ f0: 640, f1: 880, dur: 0.11, type: 'sine', vol: 0.06 });
  }
}
function audioExplode() {
  noise({ dur: 0.55, f0: 900, f1: 70, vol: 0.5 });
  tone({ f0: 65, f1: 28, dur: 0.45, type: 'sine', vol: 0.42 });
  noise({ dur: 0.2, f0: 3000, f1: 500, ftype: 'highpass', vol: 0.12, when: 0.02 });
}
function audioTick() {
  tone({ f0: 950, f1: 700, dur: 0.05, type: 'square', vol: 0.07 });
}
function audioStep(surface) {
  const jitter = 0.88 + Math.random() * 0.24;
  if (surface === 'water') {
    noise({ dur: 0.09, f0: 1150 * jitter, f1: 420, ftype: 'bandpass', q: 1.1, vol: 0.075 });
  } else if (surface === 'stone') {
    noise({ dur: 0.042, f0: 780 * jitter, f1: 260, ftype: 'bandpass', q: 1.4, vol: 0.052 });
    tone({ f0: 135 * jitter, f1: 68, dur: 0.038, type: 'triangle', vol: 0.026 });
  } else {
    noise({ dur: 0.055, f0: 340 * jitter, ftype: 'lowpass', vol: 0.045 });
  }
}
function audioLand(hard) {
  noise({ dur: hard ? 0.16 : 0.08, f0: 260, vol: hard ? 0.24 : 0.09 });
  if (hard) tone({ f0: 75, f1: 40, dur: 0.14, type: 'sine', vol: 0.2 });
}
function audioUi() {
  tone({ f0: 620, f1: 880, dur: 0.07, type: 'sine', vol: 0.08 });
}
function audioLevelUp() {
  tone({ f0: 440, dur: 0.12, type: 'sine', vol: 0.14 });
  tone({ f0: 554, dur: 0.12, type: 'sine', vol: 0.14, when: 0.09 });
  tone({ f0: 659, dur: 0.2,  type: 'sine', vol: 0.16, when: 0.18 });
  tone({ f0: 880, dur: 0.3,  type: 'triangle', vol: 0.12, when: 0.26 });
}
function audioDenied() {
  tone({ f0: 130, f1: 70, dur: 0.22, type: 'square', vol: 0.12 });
  noise({ dur: 0.15, f0: 300, vol: 0.1 });
}
