// ============================================================
// audio.js — Procedural WebAudio synth for ambience & SFX.
// Zero external audio files; single persistent ambient graph,
// polyphony-capped one-shot voices with full node disconnect.
// Context unlocks cleanly on first user gesture; [M] toggles mute.
// ============================================================

// Centralized mix & balance knobs (exposed on window.AUDIO_MIX for easy tuning)
const AUDIO_MIX = {
  master: 0.42,              // Overall master bus gain
  rain: 0.088,               // Peak rain bed gain (refined so speech/steps/impacts stay clear)
  windBase: 0.026,           // Baseline breeze gain
  windSpeed: 0.060,          // Extra air rush from player speed / hover
  riverWater: 0.064,         // Flowing river/lake/bridge water bed (z >= 330)
  townAir: 0.024,            // Quiet muted river-town air bed (z ≈ 210..330)
  cityHum: 0.030,            // Subtle low distant urban/electrical hum (z < 210)
  tkHum: 0.072,              // Psychic TK hold / hover hum ceiling
  speechDuck: 0.36,          // Ambient bed multiplier while intro dialogue speaks
  footstep: 1.0,             // Master footstep loudness multiplier
  footstepCrouchMult: 0.34,  // Crouch [C] footstep loudness multiplier
  footstepSprintMult: 1.30,  // Sprint footstep loudness multiplier
  puddleLayer: 0.048,        // Damp rain-puddle splash layer gain
  tkGrab: 1.0,               // TK grab cue multiplier
  tkThrow: 1.0,              // TK throw cue multiplier
  impact: 1.0,               // Prop / TK impact thud multiplier
  topple: 1.0,               // Toppling stack cascade thud multiplier
  stealthSuspicious: 0.095,  // Enforcer suspicious (?) subtle tension cue
  stealthSpotted: 0.145,     // Enforcer full spotted (!) taut alert sting
  debrisCharge: 0.092,       // Slot [3] Debris Ball charge sub-rumble & harmonic hum
  debrisBoom: 1.0,           // Slot [3] Debris Ball impact / shockwave boom multiplier
};
if (typeof window !== 'undefined') window.AUDIO_MIX = AUDIO_MIX;

let AC = null, masterGain = null, muted = false;
let _amb = null;
let _lastRubbleT = -99;
let _lastImpactT = -99;
let _lastToppleT = -99;
let _lastStealthSuspT = -99;
let _lastStealthSpotT = -99;
let _activeVoices = 0;
let _ambPhase = 0;
const MAX_AUDIO_VOICES = 24;

function _clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function _smoothstep(e0, e1, x) {
  const t = _clamp01((x - e0) / (e1 - e0 || 1));
  return t * t * (3 - 2 * t);
}
function _isTimePaused() {
  return typeof window !== 'undefined' && !!window.TIME_PAUSE;
}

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

// Clean first-user-gesture AudioContext unlock (self-removing once running)
if (typeof window !== 'undefined') {
  const _unlockAudioOnGesture = () => {
    audioInit();
    if (AC && AC.state === 'running') {
      window.removeEventListener('pointerdown', _unlockAudioOnGesture);
      window.removeEventListener('keydown', _unlockAudioOnGesture);
    }
  };
  window.addEventListener('pointerdown', _unlockAudioOnGesture, { passive: true });
  window.addEventListener('keydown', _unlockAudioOnGesture, { passive: true });
}

function _makeNoiseBuffer(seconds, pink) {
  const len = Math.floor(AC.sampleRate * seconds);
  const buf = AC.createBuffer(1, len, AC.sampleRate);
  const d = buf.getChannelData(0);
  if (!pink) {
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }
  // Voss-McCartney / Paul Kellet pink noise for softer wind, rain & water beds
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

  // Shared ambient bus so speech ducking & pause/mute ramp down cleanly together
  const ambBus = AC.createGain();
  ambBus.gain.value = 1.0;
  ambBus.connect(masterGain);

  // 1) Wind / open-air breeze & quiet town air bed
  const windSrc = AC.createBufferSource();
  windSrc.buffer = pinkBuf; windSrc.loop = true;
  const windF = AC.createBiquadFilter();
  windF.type = 'lowpass'; windF.frequency.value = 260; windF.Q.value = 0.7;
  const windG = AC.createGain();
  windG.gain.value = 0.0001;
  windSrc.connect(windF); windF.connect(windG); windG.connect(ambBus);
  windSrc.start();

  // 2) Rain / overcast weather bed (single persistent node — refined tone & level)
  const rainSrc = AC.createBufferSource();
  rainSrc.buffer = pinkBuf; rainSrc.loop = true;
  const rainF = AC.createBiquadFilter();
  rainF.type = 'bandpass'; rainF.frequency.value = 1220; rainF.Q.value = 0.55;
  const rainG = AC.createGain();
  rainG.gain.value = 0.0001;
  rainSrc.connect(rainF); rainF.connect(rainG); rainG.connect(ambBus);
  rainSrc.start();

  // 3) River / lake / bridge flowing water bed (z >= 330)
  const waterSrc = AC.createBufferSource();
  waterSrc.buffer = pinkBuf; waterSrc.loop = true;
  const waterF = AC.createBiquadFilter();
  waterF.type = 'bandpass'; waterF.frequency.value = 540; waterF.Q.value = 0.85;
  const waterG = AC.createGain();
  waterG.gain.value = 0.0001;
  waterSrc.connect(waterF); waterF.connect(waterG); waterG.connect(ambBus);
  waterSrc.start(0, 0.7); // offset start in pinkBuf to stay decorrelated from wind/rain

  // 4) Brutalist city distant urban / electrical hum (z < 210)
  const cityOsc1 = AC.createOscillator();
  const cityOsc2 = AC.createOscillator();
  cityOsc1.type = 'sine'; cityOsc1.frequency.value = 58;
  cityOsc2.type = 'triangle'; cityOsc2.frequency.value = 116;
  const cityF = AC.createBiquadFilter();
  cityF.type = 'lowpass'; cityF.frequency.value = 165; cityF.Q.value = 0.9;
  const cityG = AC.createGain();
  cityG.gain.value = 0.0001;
  cityOsc1.connect(cityF); cityOsc2.connect(cityF);
  cityF.connect(cityG); cityG.connect(ambBus);
  cityOsc1.start(); cityOsc2.start();

  // 5) TK hold / hover resonant psychic hum (dual harmonic oscillators, direct to master)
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

  // 6) Slot [3] Debris Ball accumulating charge sub-rumble + harmonic tension (direct to master)
  const dbSubOsc = AC.createOscillator();
  const dbHarmOsc = AC.createOscillator();
  dbSubOsc.type = 'sine'; dbSubOsc.frequency.value = 44;
  dbHarmOsc.type = 'triangle'; dbHarmOsc.frequency.value = 88;
  const dbRumbleSrc = AC.createBufferSource();
  dbRumbleSrc.buffer = pinkBuf; dbRumbleSrc.loop = true;
  const dbRumbleF = AC.createBiquadFilter();
  dbRumbleF.type = 'lowpass'; dbRumbleF.frequency.value = 115; dbRumbleF.Q.value = 1.4;
  const dbChargeG = AC.createGain();
  dbChargeG.gain.value = 0.0001;
  dbSubOsc.connect(dbChargeG);
  dbHarmOsc.connect(dbRumbleF);
  dbRumbleSrc.connect(dbRumbleF);
  dbRumbleF.connect(dbChargeG);
  dbChargeG.connect(masterGain);
  dbSubOsc.start(); dbHarmOsc.start();
  dbRumbleSrc.start(0, 1.4);

  _amb = {
    ambBus, pinkBuf,
    windSrc, windF, windG,
    rainSrc, rainF, rainG,
    waterSrc, waterF, waterG,
    cityOsc1, cityOsc2, cityF, cityG,
    tkOsc1, tkOsc2, tkF, tkG,
    dbSubOsc, dbHarmOsc, dbRumbleSrc, dbRumbleF, dbChargeG,
  };
}

function audioIsMuted() {
  return !!muted;
}

function audioGetContextState() {
  return {
    AC,
    masterGain,
    ambBus: _amb ? _amb.ambBus : null,
    pinkBuf: _amb ? _amb.pinkBuf : null,
    muted: !!muted,
    maxVoices: MAX_AUDIO_VOICES,
    activeVoices: _activeVoices,
    canSpawnVoice: () => _activeVoices < MAX_AUDIO_VOICES,
    incVoice: () => { _activeVoices++; },
    decVoice: () => { _activeVoices = Math.max(0, _activeVoices - 1); },
  };
}
if (typeof window !== 'undefined') {
  window.audioMuted = muted;
  window.audioIsMuted = audioIsMuted;
  window.audioGetContextState = audioGetContextState;
}

function audioInit() {
  if (AC) {
    if (!muted && AC.state === 'suspended') AC.resume().catch(() => {});
    if (typeof initDistrictAudio === 'function') initDistrictAudio();
    return;
  }
  try {
    const Ctor = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
    if (!Ctor) return;
    AC = new Ctor();
    masterGain = AC.createGain();
    masterGain.gain.value = muted ? 0 : AUDIO_MIX.master;
    masterGain.connect(AC.destination);
    _initAmbience();
    if (typeof initDistrictAudio === 'function') initDistrictAudio();
  } catch (e) { AC = null; }
}

function audioMute() {
  muted = !muted;
  if (typeof window !== 'undefined') window.audioMuted = muted;
  if (masterGain) masterGain.gain.value = muted ? 0 : AUDIO_MIX.master;
  if (AC) {
    if (muted && AC.state === 'running') {
      // Keep context alive or let gain mute cleanly; ramp amb down immediately
      if (_amb) {
        const now = AC.currentTime;
        _amb.ambBus.gain.setTargetAtTime(0.0001, now, 0.05);
        _amb.tkG.gain.setTargetAtTime(0.0001, now, 0.05);
        _amb.dbChargeG.gain.setTargetAtTime(0.0001, now, 0.05);
      }
    } else if (!muted && AC.state === 'suspended') {
      AC.resume().catch(() => {});
    }
  }
  if (typeof districtAudioOnMute === 'function') districtAudioOnMute(muted);
  return muted;
}

// Smooth location-aware ambience + refined rain + intro speech ducking.
// opts (optional): { z, speaking, paused }
function audioUpdateAmbience(dt, rainF, speed, hoverOn, heldMass, opts) {
  const hasDistrictAudio = typeof updateDistrictAudio === 'function';
  if (!AC || !_amb || AC.state !== 'running') {
    if (typeof syncAudioListener === 'function') syncAudioListener();
    return;
  }
  const now = AC.currentTime;
  const tau = 0.18;
  const isPausedOpt = !!(opts && opts.paused);
  const timePaused = _isTimePaused();
  const active = !muted && !isPausedOpt && !timePaused &&
    (rainF > 0 || speed > 0 || hoverOn || heldMass > 0 || dt > 0);

  if (!active) {
    _amb.ambBus.gain.setTargetAtTime(0.0001, now, 0.08);
    _amb.windG.gain.setTargetAtTime(0.0001, now, 0.08);
    _amb.rainG.gain.setTargetAtTime(0.0001, now, 0.08);
    _amb.waterG.gain.setTargetAtTime(0.0001, now, 0.08);
    _amb.cityG.gain.setTargetAtTime(0.0001, now, 0.08);
    _amb.tkG.gain.setTargetAtTime(0.0001, now, 0.08);
    _amb.dbChargeG.gain.setTargetAtTime(0.0001, now, 0.08);
    if (hasDistrictAudio) updateDistrictAudio(dt, 0, undefined, { paused: true });
    return;
  }

  _ambPhase += Math.min(0.05, Math.max(0, dt || 0));

  // Determine player X/Z for smooth zone crossfade
  const px = (opts && Number.isFinite(opts.x))
    ? opts.x
    : ((typeof player !== 'undefined' && player && player.pos && Number.isFinite(player.pos.x))
      ? player.pos.x : 0);
  const pz = (opts && Number.isFinite(opts.z))
    ? opts.z
    : ((typeof player !== 'undefined' && player && player.pos && Number.isFinite(player.pos.z))
      ? player.pos.z : 680);

  const riverW = _smoothstep(664, 694, pz);
  const cityW = 1.0 - _smoothstep(186, 224, pz);
  const townW = Math.max(0, 1.0 - riverW - cityW);

  // Speech ducking during intro / neighbor / mentor / liaison / Ellis / spatial voice dialogue
  const speaking = (opts && typeof opts.speaking === 'boolean')
    ? opts.speaking
    : ((typeof isIntroSpeaking === 'function' && !!isIntroSpeaking()) ||
       (typeof isEastForestSpeaking === 'function' && !!isEastForestSpeaking()) ||
       (typeof isNorthLiaisonSpeaking === 'function' && !!isNorthLiaisonSpeaking()) ||
       (typeof isEllisSpeaking === 'function' && !!isEllisSpeaking()) ||
       (typeof isSpatialVoicePlaying === 'function' && !!isSpatialVoicePlaying()));
  _amb.ambBus.gain.setTargetAtTime(speaking ? AUDIO_MIX.speechDuck : 1.0, now, 0.16);

  const rf = _clamp01(rainF || 0);
  const sp = _clamp01((speed || 0) / 24);

  if (hasDistrictAudio) {
    // Delegate 4-zone district ambience (river/forest, river town, bands 2-3 strip/utility, city)
    // to js/district_audio.js; keep audio.js wind strictly for player movement / hover air rush.
    updateDistrictAudio(dt, rf, pz, { x: px, z: pz, speaking, paused: false });
    const airRush = Math.max(0.0001, sp * AUDIO_MIX.windSpeed + (hoverOn ? 0.038 : 0));
    const airFreq = 220 + sp * 280 + (hoverOn ? 115 : 0);
    _amb.windG.gain.setTargetAtTime(airRush, now, tau);
    _amb.windF.frequency.setTargetAtTime(airFreq, now, tau);
    _amb.waterG.gain.setTargetAtTime(0.0001, now, 0.25);
    _amb.cityG.gain.setTargetAtTime(0.0001, now, 0.25);
  } else {
    // Legacy fallback when district_audio.js is not loaded
    const gust = 0.88 + 0.12 * Math.sin(_ambPhase * 0.55);
    const zoneWind = riverW * (AUDIO_MIX.windBase * 1.15) +
                     townW * (AUDIO_MIX.townAir) +
                     cityW * (AUDIO_MIX.windBase * 0.65);
    const wTarget = Math.max(0.0001, zoneWind * gust + sp * AUDIO_MIX.windSpeed + (hoverOn ? 0.038 : 0));
    const wFreq = (riverW * 310 + townW * 225 + cityW * 185) + sp * 260 + (hoverOn ? 105 : 0);
    _amb.windG.gain.setTargetAtTime(wTarget, now, tau);
    _amb.windF.frequency.setTargetAtTime(wFreq, now, tau);

    const ripple = 0.88 + 0.12 * Math.sin(_ambPhase * 0.9 + 0.6) + 0.06 * Math.sin(_ambPhase * 1.9);
    const waterGain = riverW > 0.005 ? (riverW * AUDIO_MIX.riverWater * ripple) : 0.0001;
    const waterFreq = 490 + 115 * Math.sin(_ambPhase * 0.42) + rf * 90;
    _amb.waterG.gain.setTargetAtTime(waterGain, now, 0.26);
    _amb.waterF.frequency.setTargetAtTime(Math.max(260, waterFreq), now, 0.26);

    const humSwell = 0.92 + 0.08 * Math.sin(_ambPhase * 0.35);
    const cityGain = cityW > 0.005 ? (cityW * AUDIO_MIX.cityHum * humSwell) : 0.0001;
    _amb.cityG.gain.setTargetAtTime(cityGain, now, 0.32);
    _amb.cityF.frequency.setTargetAtTime(145 + cityW * 35, now, 0.32);
  }

  // 2) Refined rain bed (warmer bandpass + moderated gain so it never drowns speech/steps/impacts)
  const rainGain = rf > 0.01 ? (rf * AUDIO_MIX.rain) : 0.0001;
  _amb.rainG.gain.setTargetAtTime(rainGain, now, 0.25);
  _amb.rainF.frequency.setTargetAtTime(1020 + rf * 520, now, 0.25);

  // 5) TK hold / hover psychic hum (also subtly driven by Mentor's silent floating-stone proof)
  const mentorHum = typeof eastForestTkHumLevel === 'function' ? _clamp01(eastForestTkHumLevel()) : 0;
  const tkActive = !!hoverOn || (heldMass > 0) || mentorHum > 0.02;
  const massF = Math.min(1, Math.log10(1 + Math.max(0, heldMass || 0)) / 3);
  const tkScale = AUDIO_MIX.tkHum / 0.074;
  const tkGain = tkActive
    ? ((hoverOn || heldMass > 0)
        ? ((0.030 + massF * 0.040 + (hoverOn ? 0.032 : 0)) * tkScale)
        : (mentorHum * 0.026 * tkScale))
    : 0.0001;
  const baseHz = hoverOn ? 124 + sp * 26 : (heldMass > 0 ? 94 + massF * 34 : 78 + mentorHum * 14);
  _amb.tkG.gain.setTargetAtTime(Math.max(0.0001, tkGain), now, 0.09);
  _amb.tkOsc1.frequency.setTargetAtTime(baseHz, now, 0.1);
  _amb.tkOsc2.frequency.setTargetAtTime(baseHz * 1.5, now, 0.1);
  _amb.tkF.frequency.setTargetAtTime((heldMass > 0 || hoverOn) ? (220 + massF * 240 + (hoverOn ? 120 : 0)) : (155 + mentorHum * 85), now, 0.1);

  // 6) Slot [3] Debris Ball charge rumble & harmonic tension
  const db = typeof getDebrisBallState === 'function' ? getDebrisBallState() : null;
  if (db && db.charging) {
    const cf = _clamp01(db.chargeFrac || 0);
    const isHeavy = db.mod === 'heavy';
    const pulse = 0.90 + 0.10 * Math.sin(_ambPhase * (4.5 + cf * 9.0));
    const dbVol = (0.024 + cf * AUDIO_MIX.debrisCharge) * pulse;
    const subHz = isHeavy ? (38 + cf * 24) : (48 + cf * 38);
    const harmHz = isHeavy ? (subHz * 1.5) : (subHz * 2.02);
    const filtHz = isHeavy ? (95 + cf * 190) : (145 + cf * 360);
    _amb.dbChargeG.gain.setTargetAtTime(Math.max(0.0001, dbVol), now, 0.08);
    _amb.dbSubOsc.frequency.setTargetAtTime(subHz, now, 0.09);
    _amb.dbHarmOsc.frequency.setTargetAtTime(harmHz, now, 0.09);
    _amb.dbRumbleF.frequency.setTargetAtTime(filtHz, now, 0.1);
  } else {
    _amb.dbChargeG.gain.setTargetAtTime(0.0001, now, 0.09);
  }
}

function tone(o) {
  if (!AC || muted || AC.state !== 'running' || _activeVoices >= MAX_AUDIO_VOICES) return;
  _activeVoices++;
  const t0 = AC.currentTime + (o.when || 0);
  const osc = AC.createOscillator();
  const g = AC.createGain();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(Math.max(20, o.f0 || 220), t0);
  if (o.f1) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t0 + o.dur);
  const peak = Math.max(0.0002, o.vol || 0.2);
  const att = Math.min(o.dur * 0.5, o.attack || 0.01);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + att);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
  osc.connect(g); g.connect(masterGain);
  osc.onended = () => {
    _activeVoices = Math.max(0, _activeVoices - 1);
    try { osc.disconnect(); g.disconnect(); } catch (_) {}
  };
  osc.start(t0); osc.stop(t0 + o.dur + 0.05);
}

let noiseBuf = null;
function noise(o) {
  if (!AC || muted || AC.state !== 'running' || _activeVoices >= MAX_AUDIO_VOICES) return;
  _activeVoices++;
  if (!noiseBuf) noiseBuf = _makeNoiseBuffer(1.0, false);
  const t0 = AC.currentTime + (o.when || 0);
  const src = AC.createBufferSource();
  src.buffer = noiseBuf; src.loop = true;
  const f = AC.createBiquadFilter();
  f.type = o.ftype || 'lowpass';
  f.frequency.setValueAtTime(Math.max(30, o.f0 || 1000), t0);
  if (o.f1) f.frequency.exponentialRampToValueAtTime(Math.max(30, o.f1), t0 + o.dur);
  f.Q.value = o.q || 0.8;
  const g = AC.createGain();
  const peak = Math.max(0.0002, o.vol || 0.2);
  const att = Math.min(o.dur * 0.5, o.attack || 0.008);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + att);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
  src.connect(f); f.connect(g); g.connect(masterGain);
  src.onended = () => {
    _activeVoices = Math.max(0, _activeVoices - 1);
    try { src.disconnect(); f.disconnect(); g.disconnect(); } catch (_) {}
  };
  src.start(t0); src.stop(t0 + o.dur + 0.05);
}

// ---------- game SFX ----------
function audioGrab(mass) {
  if (_isTimePaused()) return;
  const m = AUDIO_MIX.tkGrab;
  const massF = _clamp01(Math.log10(1 + Math.max(0, mass || 8)) / 2.6);
  // Weighty telekinetic sub-bass pull + psychic sweep
  tone({ f0: 76 - massF * 18, f1: 34, dur: 0.22, type: 'sine', vol: (0.12 + massF * 0.09) * m });
  tone({ f0: 170, f1: 72, dur: 0.20, type: 'sawtooth', vol: 0.095 * m });
  noise({ dur: 0.22, f0: 480, f1: 1550, ftype: 'bandpass', q: 2.0, vol: 0.095 * m });
}

function audioThrow(speed, mass) {
  if (_isTimePaused()) return;
  const m = AUDIO_MIX.tkThrow;
  const spd = Math.max(0, speed || 8);
  const massF = _clamp01(Math.log10(1 + Math.max(0, mass || 8)) / 2.6);
  const v = Math.min(0.30, 0.08 + spd * 0.012) * m;
  // Heavier launch sub-thump + kinetic air release
  tone({ f0: 98 - massF * 22, f1: 38, dur: 0.17, type: 'sine', vol: (0.11 + massF * 0.10) * m });
  noise({ dur: 0.26, f0: 380, f1: 2450, ftype: 'bandpass', q: 1.4, vol: v });
  tone({ f0: 235, f1: 88, dur: 0.16, type: 'triangle', vol: v * 0.78 });
}

function audioImpact(intensity, mass, dist) {
  if (!AC || muted || _isTimePaused() || AC.state !== 'running') return;
  const now = AC.currentTime;
  if (now - _lastImpactT < 0.055) return;
  _lastImpactT = now;

  const d = Number.isFinite(dist) ? Math.max(1, dist) : 6;
  const att = _clamp01(24 / (d + 12));
  if (att < 0.05) return;

  const inten = _clamp01((intensity || 5) / 14);
  const massF = _clamp01(Math.log10(1 + Math.max(0.4, mass || 6)) / 2.4);
  const mix = AUDIO_MIX.impact * att;

  // Heavy low-end thud (sub punch scales with mass & impact velocity)
  const subF0 = 84 - massF * 28 + inten * 18;
  const subVol = (0.10 + inten * 0.14 + massF * 0.11) * mix;
  tone({ f0: subF0, f1: Math.max(26, subF0 * 0.42), dur: 0.15 + massF * 0.11, type: 'sine', vol: Math.min(0.38, subVol) });

  // Filtered body/grit crunch
  const gritVol = (0.08 + inten * 0.16) * mix;
  noise({
    dur: 0.11 + massF * 0.08,
    f0: 540 + inten * 520 - massF * 180,
    f1: 120,
    ftype: 'lowpass',
    q: 0.9,
    vol: Math.min(0.32, gritVol),
  });

  // Crisp transient crack on harder hits
  if (inten > 0.48) {
    tone({ f0: 210 - massF * 60, f1: 68, dur: 0.075, type: 'triangle', vol: Math.min(0.16, 0.11 * inten * mix) });
  }
}

function audioTopple(pieceCount, dist) {
  if (!AC || muted || _isTimePaused() || AC.state !== 'running') return;
  const now = AC.currentTime;
  if (now - _lastToppleT < 0.12) return;
  _lastToppleT = now;

  const d = Number.isFinite(dist) ? Math.max(1, dist) : 8;
  const att = _clamp01(26 / (d + 12));
  if (att < 0.06) return;

  const count = Math.max(1, Math.min(8, pieceCount || 3));
  const mix = AUDIO_MIX.topple * att;
  // Grounded low-end tumble thud
  tone({ f0: 76, f1: 30, dur: 0.24, type: 'sine', vol: Math.min(0.30, (0.14 + count * 0.018) * mix) });
  noise({ dur: 0.20, f0: 460, f1: 140, ftype: 'lowpass', q: 1.0, vol: Math.min(0.24, 0.14 * mix) });
  // Staggered wooden/crate/metal clatter ticks (capped to 2 extra voices)
  const taps = count >= 4 ? 2 : 1;
  for (let i = 0; i < taps; i++) {
    const jitter = 0.88 + Math.random() * 0.24;
    noise({
      dur: 0.065,
      f0: 760 * jitter,
      f1: 240,
      ftype: 'bandpass',
      q: 1.3,
      vol: Math.min(0.15, (0.09 - i * 0.02) * mix),
      when: 0.055 + i * 0.065,
    });
  }
}

function audioStealthCue(kind) {
  if (!AC || muted || _isTimePaused() || AC.state !== 'running') return;
  const now = AC.currentTime;
  if (kind === 'spotted') {
    if (now - _lastStealthSpotT < 2.2) return;
    _lastStealthSpotT = now;
    const v = AUDIO_MIX.stealthSpotted;
    // Taut low-end alert hit + dissonant minor-second/tritone tension shimmer
    tone({ f0: 86, f1: 44, dur: 0.34, type: 'sine', attack: 0.008, vol: v * 1.15 });
    tone({ f0: 311, f1: 294, dur: 0.42, type: 'triangle', attack: 0.015, vol: v * 0.65 });
    tone({ f0: 440, f1: 415, dur: 0.46, type: 'sine', attack: 0.02, vol: v * 0.52, when: 0.03 });
  } else {
    if (now - _lastStealthSuspT < 1.5) return;
    _lastStealthSuspT = now;
    const v = AUDIO_MIX.stealthSuspicious;
    // Subtle suspicious (?) low-mid swell — tense without feeling arcadey
    tone({ f0: 196, f1: 185, dur: 0.34, type: 'sine', attack: 0.04, vol: v });
    tone({ f0: 294, f1: 277, dur: 0.32, type: 'triangle', attack: 0.045, vol: v * 0.45, when: 0.04 });
  }
}

function audioShove() {
  if (_isTimePaused()) return;
  noise({ dur: 0.14, f0: 600, f1: 2400, ftype: 'highpass', vol: 0.14 });
  tone({ f0: 210, f1: 80, dur: 0.12, type: 'square', vol: 0.07 });
  tone({ f0: 84, f1: 36, dur: 0.14, type: 'sine', vol: 0.11 });
}

function audioBreak() {
  if (_isTimePaused()) return;
  noise({ dur: 0.14, f0: 1400, ftype: 'bandpass', q: 0.7, vol: 0.26 });
  tone({ f0: 190, f1: 55, dur: 0.11, type: 'square', vol: 0.11 });
  tone({ f0: 82, f1: 34, dur: 0.13, type: 'sine', vol: 0.13 });
}

function audioShoot() {
  if (_isTimePaused()) return;
  noise({ dur: 0.095, f0: 2600, f1: 420, ftype: 'bandpass', q: 0.65, vol: 0.26 });
  noise({ dur: 0.045, f0: 4200, f1: 1100, ftype: 'highpass', q: 0.9, vol: 0.14 });
  tone({ f0: 175, f1: 52, dur: 0.085, type: 'square', vol: 0.11 });
  // crisp metallic slide-blowback snap
  tone({ f0: 1280, f1: 680, dur: 0.032, type: 'triangle', vol: 0.045, when: 0.045 });
}

function audioClubSwing() {
  if (_isTimePaused()) return;
  noise({ dur: 0.19, f0: 260, f1: 1150, ftype: 'bandpass', q: 1.5, vol: 0.16 });
  tone({ f0: 185, f1: 88, dur: 0.14, type: 'triangle', vol: 0.065, when: 0.03 });
}

function audioClubHit(heavy) {
  if (_isTimePaused()) return;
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
  if (!AC || muted || _isTimePaused()) return;
  const d = Math.max(1, dist || 10);
  const att = Math.max(0.06, Math.min(1, 22 / (d + 12)));
  const fTop = Math.max(900, 2900 - d * 18);
  noise({ dur: 0.085, f0: fTop, f1: 420, ftype: 'bandpass', q: 0.9, vol: 0.23 * att });
  tone({ f0: 190, f1: 64, dur: 0.075, type: 'sawtooth', vol: 0.085 * att });
}

function audioRubbleCollapse(dist) {
  if (!AC || muted || _isTimePaused()) return;
  const now = AC.currentTime;
  if (now - _lastRubbleT < 0.14) return;
  _lastRubbleT = now;
  const d = Math.max(1, dist || 12);
  const att = Math.max(0.05, Math.min(1, 28 / (d + 14)));
  noise({ dur: 0.36, f0: 620, f1: 110, ftype: 'lowpass', q: 0.9, vol: 0.30 * att });
  tone({ f0: 84, f1: 34, dur: 0.28, type: 'sine', vol: 0.24 * att });
}

function audioDroneScan(alert) {
  if (!AC || muted || _isTimePaused()) return;
  if (alert) {
    tone({ f0: 980, f1: 1460, dur: 0.09, type: 'triangle', vol: 0.11 });
    tone({ f0: 1220, f1: 1780, dur: 0.12, type: 'triangle', vol: 0.12, when: 0.11 });
  } else {
    tone({ f0: 640, f1: 880, dur: 0.11, type: 'sine', vol: 0.06 });
  }
}

function audioExplode() {
  if (_isTimePaused()) return;
  noise({ dur: 0.55, f0: 900, f1: 70, vol: 0.5 });
  tone({ f0: 65, f1: 28, dur: 0.45, type: 'sine', vol: 0.42 });
  noise({ dur: 0.2, f0: 3000, f1: 500, ftype: 'highpass', vol: 0.12, when: 0.02 });
}

function audioDebrisBallRelease(chargeFrac, mod) {
  if (!AC || muted || _isTimePaused() || AC.state !== 'running') return;
  const cf = _clamp01(chargeFrac || 0);
  const isHeavy = mod === 'heavy';
  const mix = AUDIO_MIX.debrisBoom;
  // Calm resonant compression snap + deep air-displacement whoosh
  tone({
    f0: isHeavy ? (96 - cf * 32) : (140 - cf * 38),
    f1: isHeavy ? 28 : 42,
    dur: 0.26 + cf * 0.22,
    type: 'sine',
    vol: Math.min(0.42, (0.16 + cf * 0.22) * mix),
  });
  noise({
    dur: 0.28 + cf * 0.24,
    f0: isHeavy ? (280 + cf * 420) : (480 + cf * 880),
    f1: 140,
    ftype: 'bandpass',
    q: isHeavy ? 1.1 : 1.5,
    vol: Math.min(0.36, (0.12 + cf * 0.20) * mix),
  });
  tone({
    f0: isHeavy ? 180 : 320,
    f1: isHeavy ? 64 : 110,
    dur: 0.16,
    type: 'triangle',
    vol: Math.min(0.18, (0.07 + cf * 0.09) * mix),
  });
}

function audioDebrisBallImpact(intensity, mass, mod, dist) {
  if (!AC || muted || _isTimePaused() || AC.state !== 'running') return;
  const d = Number.isFinite(dist) ? Math.max(1, dist) : 12;
  const att = _clamp01(48 / (d + 16));
  if (att < 0.04) return;
  const inten = _clamp01((intensity || 1) / 1.0);
  const massF = _clamp01(Math.log10(1 + Math.max(10, mass || 400)) / 5.0);
  const isHeavy = mod === 'heavy';
  const mix = AUDIO_MIX.debrisBoom * att;

  // Deep seismic sub-boom scaling with accumulated mass
  tone({
    f0: isHeavy ? (62 - massF * 20) : (78 - massF * 18),
    f1: 22,
    dur: 0.34 + massF * 0.38,
    type: 'sine',
    vol: Math.min(0.50, (0.22 + massF * 0.24 + inten * 0.08) * mix),
  });
  // Concrete crush & masonry fracture roar
  noise({
    dur: 0.32 + massF * 0.36,
    f0: isHeavy ? (520 + inten * 380) : (980 + inten * 740),
    f1: 68,
    ftype: 'lowpass',
    q: 0.85,
    vol: Math.min(0.46, (0.20 + massF * 0.22) * mix),
  });
  // Shrapnel crack (stronger for Burst nova) or rebar shear crunch (Heavy)
  noise({
    dur: isHeavy ? 0.18 : 0.28,
    f0: isHeavy ? 1450 : 2850,
    f1: isHeavy ? 320 : 640,
    ftype: isHeavy ? 'bandpass' : 'highpass',
    q: 1.0,
    vol: Math.min(0.28, (isHeavy ? 0.14 : 0.22) * (0.6 + massF * 0.4) * mix),
    when: 0.015,
  });
}

function audioTick() {
  tone({ f0: 950, f1: 700, dur: 0.05, type: 'square', vol: 0.07 });
}

// Surface-aware footsteps: 'grass' | 'dirt' | 'bridge' | 'asphalt' | 'sidewalk' | 'stone' | 'water'
// opts (optional): { speed, sprint, crouch, rainF }
function audioStep(surface, opts) {
  if (!AC || muted || _isTimePaused() || AC.state !== 'running') return;
  const o = opts || {};
  const crouch = !!o.crouch;
  const sprint = !crouch && !!o.sprint;
  const rainF = _clamp01(
    Number.isFinite(o.rainF) ? o.rainF
      : ((typeof weather !== 'undefined' && weather) ? (weather.rainF || 0) : 0)
  );
  const spdFactor = Number.isFinite(o.speed) ? Math.max(0.65, Math.min(1.25, o.speed / 6.5)) : 1.0;
  const stanceMult = crouch ? AUDIO_MIX.footstepCrouchMult : (sprint ? AUDIO_MIX.footstepSprintMult : 1.0);
  const volMult = AUDIO_MIX.footstep * stanceMult * spdFactor;
  const jitter = 0.88 + Math.random() * 0.24;

  if (surface === 'water') {
    noise({ dur: 0.095, f0: 1180 * jitter, f1: 420, ftype: 'bandpass', q: 1.05, vol: 0.078 * volMult });
    noise({ dur: 0.065, f0: 2350 * jitter, f1: 900, ftype: 'highpass', q: 0.9, vol: 0.028 * volMult, when: 0.01 });
    return;
  }

  if (surface === 'bridge') {
    // Hollow resonant concrete/timber bridge deck thump
    tone({ f0: 146 * jitter, f1: 68, dur: 0.068, type: 'triangle', vol: 0.044 * volMult });
    noise({ dur: 0.056, f0: 540 * jitter, f1: 210, ftype: 'bandpass', q: 1.6, vol: 0.054 * volMult });
  } else if (surface === 'asphalt' || surface === 'sidewalk' || surface === 'stone') {
    // Crisp stone/tarmac heel tap
    noise({ dur: 0.042, f0: (surface === 'sidewalk' ? 940 : 820) * jitter, f1: 280, ftype: 'bandpass', q: 1.5, vol: 0.052 * volMult });
    tone({ f0: 158 * jitter, f1: 72, dur: 0.036, type: 'triangle', vol: 0.028 * volMult });
  } else {
    // Grass / dirt: soft earthy brush + muted low sole thud
    noise({ dur: 0.068, f0: 360 * jitter, f1: 160, ftype: 'bandpass', q: 0.85, vol: 0.048 * volMult });
    tone({ f0: 88 * jitter, f1: 46, dur: 0.042, type: 'sine', vol: 0.022 * volMult });
  }

  // Damp puddle splash layer when raining (stronger on hard outdoor surfaces)
  if (rainF > 0.15) {
    const hardBoost = (surface === 'asphalt' || surface === 'sidewalk' || surface === 'stone' || surface === 'bridge') ? 1.0 : 0.62;
    const pudVol = rainF * AUDIO_MIX.puddleLayer * hardBoost * stanceMult;
    noise({
      dur: 0.072,
      f0: 1520 * jitter,
      f1: 520,
      ftype: 'bandpass',
      q: 1.15,
      vol: Math.min(0.085, pudVol),
      when: 0.008,
    });
  }
}

function audioLand(hard) {
  if (_isTimePaused()) return;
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
