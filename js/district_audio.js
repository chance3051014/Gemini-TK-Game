// ============================================================================
// district_audio.js — Procedural WebAudio District Ambience & 3D Voice Panner
//
// 1. Smoothly crossfaded 4-zone procedural WebAudio district ambience
//    (zero external files; single persistent ambient graph attached to
//    audio.js's ambBus so speech ducking, pause, and [M] mute stay in sync):
//      - River / Bridge / East Forest (z >= 696, plus East Forest woods pine):
//          gentle pine wind + subtle river water murmur
//      - Band 1 River Town (z ~ 540..696):
//          quiet open-air breeze + subtle distant outdoor tone
//      - Bands 2–3 Commercial Strip & Utility (z ~ 315..540):
//          light distant road hum + faint low Band 3 electrical transformer hum
//      - Band 4 & Brutalist City (z <= 315):
//          muted low urban drone + air pressure hum + rare quiet distant siren
//    Layers softly with rain weather state (weather.rainF) when active.
//
// 2. WebAudio 3D directional voice pipeline (PannerNode):
//      - Routes drop-in MP3 lines (`assets/audio/voices/<line_id>.mp3`) through
//        AudioBufferSourceNode -> GainNode -> PannerNode -> masterGain synced
//        every frame to camera/player AudioListener position & orientation.
//      - Gracefully falls back to `window.speechSynthesis` with subtle
//        distance-based volume attenuation when no MP3 is present.
//      - Respects [M] mute, first-user-gesture AudioContext unlock, and
//        audio.js MAX_AUDIO_VOICES polyphony caps.
//
// Console test hook:
//      testSpatialVoice('left')  / testSpatialVoice('right')
//      testSpatialVoice({ x, y, z })
//      testSpatialVoice('left', { id: 'ellis_pre_01', text: 'Easy, kid.' })
// ============================================================================

(function (global) {
  'use strict';

  // ---------- Centralized Config & Zone Thresholds ----------
  const DISTRICT_AUDIO_CFG = {
    // Smoothstep crossfade midpoints & half-widths (world Z meters)
    zones: {
      riverForestMidZ: 696,   // z >= 696: River / Bridge / East Forest
      riverForestHalf: 18,    // crossfade span: 678..714
      riverTownMidZ: 540,     // z ~ 540..696: Band 1 River Town
      riverTownHalf: 18,      // crossfade span: 522..558
      cityCoreMidZ: 315,      // z <= 315: Band 4 & Brutalist City (315..540: Bands 2–3)
      cityCoreHalf: 18,       // crossfade span: 297..333
      band3HumFadeStartZ: 375, // Band 3 transformer hum full below 375, fades out by 445
      band3HumFadeEndZ: 445,
      // East Forest pine clearing/woods boost (x >= 130, z ~ 585..735)
      eastForestMinX: 130,
      eastForestFullX: 168,
      eastForestMinZ: 585,
      eastForestMaxZ: 735,
    },

    // Gentle, non-fatiguing mix levels (pre-masterGain & pre-ambBus)
    mix: {
      pineWind: 0.032,        // River / Bridge / East Forest pine canopy breeze
      riverMurmur: 0.044,     // River / Bridge flowing water murmur
      townBreeze: 0.021,      // Band 1 River Town quiet open-air breeze
      townOutdoorTone: 0.0045,// Subtle distant open-air resonance
      roadHum: 0.024,         // Bands 2–3 light distant commercial-strip road hum
      transformerHum: 0.013,  // Band 3 faint low electrical/utility transformer hum
      cityDrone: 0.023,       // Band 4 & City muted low urban drone
      cityAirHum: 0.015,      // Band 4 & City subtle concrete-canyon air pressure hum
      distantSiren: 0.0115,   // Rare quiet distant city siren peak gain
      rainBedSoften: 0.22,    // Gentle bed reduction during heavy rain (rainF = 1)
    },

    // Rare distant siren cadence in Band 4 / Brutalist City (seconds)
    siren: {
      minCityWeight: 0.35,
      initialMinDelay: 14,
      initialMaxDelay: 24,
      minInterval: 26,
      maxInterval: 48,
      minDur: 3.6,
      maxDur: 5.2,
    },

    // 3D Voice PannerNode defaults
    voice: {
      basePath: 'assets/audio/voices/',
      ext: '.mp3',
      panningModel: 'HRTF',
      distanceModel: 'inverse',
      refDistance: 3.5,
      maxDistance: 45,
      rolloffFactor: 1.15,
      speechFallbackDistScale: 18,
      speechFallbackMinAtt: 0.22,
      maxCacheEntries: 48,
    },
  };

  // ---------- Pure Math Helpers ----------
  function _clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function _clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function _smoothstep(e0, e1, x) {
    const t = _clamp01((x - e0) / (e1 - e0 || 1));
    return t * t * (3 - 2 * t);
  }

  // ---------- Module State (Zero Per-Frame Allocations) ----------
  let _graph = null;
  let _phase = 0;
  let _sirenCountdown = 18;
  let _sirenActive = false;

  // Reusable scratch state for listener & zone weights
  const _weights = {
    riverForest: 0,
    eastForestPine: 0,
    riverTown: 0,
    stripUtility: 0,
    band3Transformer: 0,
    cityCore: 0,
    rainF: 0,
    x: 0,
    z: 680,
  };

  const _listenerState = {
    px: 0, py: 1.7, pz: 680,
    fx: 0, fy: 0, fz: -1,
    ux: 0, uy: 1, uz: 0,
    rx: 1, ry: 0, rz: 0,
  };

  let _tmpVecPos = null;
  let _tmpVecFwd = null;
  let _tmpVecUp = null;
  const _resolvedPos = { x: 0, y: 0, z: 0 };

  // Spatial voice tracking & decoded AudioBuffer cache
  const _activeVoices = new Set();
  const _bufferCache = new Map();
  const _missingUrlCache = new Set();
  let _voiceSeq = 0;

  // ---------- Bridge to audio.js ----------
  function _ctxState() {
    if (typeof audioGetContextState === 'function') {
      return audioGetContextState();
    }
    return null;
  }

  function _isMuted() {
    if (typeof audioIsMuted === 'function') return !!audioIsMuted();
    if (typeof window !== 'undefined' && typeof window.audioMuted === 'boolean') return window.audioMuted;
    const st = _ctxState();
    return !!(st && st.muted);
  }

  function _setParam(param, val, now, tau) {
    if (!param) return;
    if (typeof param.setTargetAtTime === 'function' && Number.isFinite(now)) {
      try { param.setTargetAtTime(val, now, tau || 0.04); return; } catch (_) {}
    }
    try { param.value = val; } catch (_) {}
  }

  function _setParamImmediate(param, val, now) {
    if (!param) return;
    if (typeof param.setValueAtTime === 'function' && Number.isFinite(now)) {
      try { param.setValueAtTime(val, now); return; } catch (_) {}
    }
    try { param.value = val; } catch (_) {}
  }

  // ---------- Zone Crossfade Weight Computation ----------
  function computeDistrictWeights(z, x, out) {
    const Z = DISTRICT_AUDIO_CFG.zones;
    const pz = Number.isFinite(z) ? z : 680;
    const px = Number.isFinite(x) ? x : 0;

    // Partition-of-unity smoothstep weights across the 4 districts:
    //   sRiver: 1 in River / Bridge (z >= 696)
    //   sTown:  1 in Band 1 River Town & south (z >= 540)
    //   sStrip: 1 in Bands 2–3 & south (z >= 315)
    const sRiver = _smoothstep(Z.riverForestMidZ - Z.riverForestHalf, Z.riverForestMidZ + Z.riverForestHalf, pz);
    const sTown  = _smoothstep(Z.riverTownMidZ - Z.riverTownHalf,     Z.riverTownMidZ + Z.riverTownHalf,     pz);
    const sStrip = _smoothstep(Z.cityCoreMidZ - Z.cityCoreHalf,       Z.cityCoreMidZ + Z.cityCoreHalf,       pz);

    const riverForest  = sRiver;
    const riverTown    = Math.max(0, sTown - sRiver);
    const stripUtility = Math.max(0, sStrip - sTown);
    const cityCore     = Math.max(0, 1.0 - sStrip);

    // Band 3 utility / electrical transformer sub-weight (peaks z ~ 315..375, fades by 445)
    const band3Transformer = stripUtility * (1.0 - _smoothstep(Z.band3HumFadeStartZ, Z.band3HumFadeEndZ, pz));

    // East Forest canopy boost when walking east into the pines (x >= 130, z ~ 585..735)
    const efX = _smoothstep(Z.eastForestMinX, Z.eastForestFullX, px);
    const efZ = _smoothstep(Z.eastForestMinZ, Z.eastForestMinZ + 32, pz) *
                (1.0 - _smoothstep(Z.eastForestMaxZ - 28, Z.eastForestMaxZ, pz));
    const eastForestPine = efX * efZ;

    const target = out || {};
    target.riverForest = riverForest;
    target.eastForestPine = eastForestPine;
    target.riverTown = riverTown;
    target.stripUtility = stripUtility;
    target.band3Transformer = band3Transformer;
    target.cityCore = cityCore;
    target.x = px;
    target.z = pz;
    return target;
  }

  // ---------- Persistent Procedural Ambience Graph ----------
  function initDistrictAudio() {
    const st = _ctxState();
    if (!st || !st.AC || !st.ambBus || !st.pinkBuf) return false;
    if (_graph && _graph.AC === st.AC) return true;

    const AC = st.AC;
    const pinkBuf = st.pinkBuf;

    try {
      const districtBus = AC.createGain();
      districtBus.gain.value = 1.0;
      districtBus.connect(st.ambBus);

      // 1A) Pine wind (River / Bridge / East Forest) — gentle bandpass pink noise
      const pineSrc = AC.createBufferSource();
      pineSrc.buffer = pinkBuf;
      pineSrc.loop = true;
      const pineF = AC.createBiquadFilter();
      pineF.type = 'bandpass';
      pineF.frequency.value = 510;
      pineF.Q.value = 1.05;
      const pineG = AC.createGain();
      pineG.gain.value = 0.0001;
      pineSrc.connect(pineF);
      pineF.connect(pineG);
      pineG.connect(districtBus);
      pineSrc.start(0, 0.15);

      // 1B) River water murmur — decorrelated pink noise through bandpass + warm lowpass
      const waterSrc = AC.createBufferSource();
      waterSrc.buffer = pinkBuf;
      waterSrc.loop = true;
      const waterBp = AC.createBiquadFilter();
      waterBp.type = 'bandpass';
      waterBp.frequency.value = 530;
      waterBp.Q.value = 0.85;
      const waterLp = AC.createBiquadFilter();
      waterLp.type = 'lowpass';
      waterLp.frequency.value = 1650;
      waterLp.Q.value = 0.6;
      const waterG = AC.createGain();
      waterG.gain.value = 0.0001;
      waterSrc.connect(waterBp);
      waterBp.connect(waterLp);
      waterLp.connect(waterG);
      waterG.connect(districtBus);
      waterSrc.start(0, 0.72);

      // 2A) Band 1 River Town — quiet open-air breeze
      const townAirSrc = AC.createBufferSource();
      townAirSrc.buffer = pinkBuf;
      townAirSrc.loop = true;
      const townAirF = AC.createBiquadFilter();
      townAirF.type = 'lowpass';
      townAirF.frequency.value = 265;
      townAirF.Q.value = 0.65;
      const townAirG = AC.createGain();
      townAirG.gain.value = 0.0001;
      townAirSrc.connect(townAirF);
      townAirF.connect(townAirG);
      townAirG.connect(districtBus);
      townAirSrc.start(0, 1.28);

      // 2B) Band 1 River Town — subtle distant outdoor open-air tone
      const townToneOsc = AC.createOscillator();
      townToneOsc.type = 'sine';
      townToneOsc.frequency.value = 112;
      const townToneF = AC.createBiquadFilter();
      townToneF.type = 'lowpass';
      townToneF.frequency.value = 175;
      townToneF.Q.value = 0.7;
      const townToneG = AC.createGain();
      townToneG.gain.value = 0.0001;
      townToneOsc.connect(townToneF);
      townToneF.connect(townToneG);
      townToneG.connect(districtBus);
      townToneOsc.start();

      // 3A) Bands 2–3 Commercial Strip — light distant road hum
      const roadSrc = AC.createBufferSource();
      roadSrc.buffer = pinkBuf;
      roadSrc.loop = true;
      const roadF = AC.createBiquadFilter();
      roadF.type = 'bandpass';
      roadF.frequency.value = 210;
      roadF.Q.value = 1.1;
      const roadG = AC.createGain();
      roadG.gain.value = 0.0001;
      roadSrc.connect(roadF);
      roadF.connect(roadG);
      roadG.connect(districtBus);
      roadSrc.start(0, 1.84);

      // 3B) Band 3 Utility — faint low industrial/electrical transformer hum (60 Hz + 120 Hz)
      const transOsc1 = AC.createOscillator();
      const transOsc2 = AC.createOscillator();
      transOsc1.type = 'sine';
      transOsc1.frequency.value = 60;
      transOsc2.type = 'triangle';
      transOsc2.frequency.value = 120;
      const transF = AC.createBiquadFilter();
      transF.type = 'lowpass';
      transF.frequency.value = 185;
      transF.Q.value = 0.9;
      const transG = AC.createGain();
      transG.gain.value = 0.0001;
      transOsc1.connect(transF);
      transOsc2.connect(transF);
      transF.connect(transG);
      transG.connect(districtBus);
      transOsc1.start();
      transOsc2.start();

      // 4A) Band 4 & Brutalist City — muted low urban drone (sub oscillators + lowpassed rumble)
      const cityOsc1 = AC.createOscillator();
      const cityOsc2 = AC.createOscillator();
      cityOsc1.type = 'sine';
      cityOsc1.frequency.value = 48;
      cityOsc2.type = 'triangle';
      cityOsc2.frequency.value = 72;
      const cityRumSrc = AC.createBufferSource();
      cityRumSrc.buffer = pinkBuf;
      cityRumSrc.loop = true;
      const cityDroneF = AC.createBiquadFilter();
      cityDroneF.type = 'lowpass';
      cityDroneF.frequency.value = 128;
      cityDroneF.Q.value = 0.85;
      const cityDroneG = AC.createGain();
      cityDroneG.gain.value = 0.0001;
      cityOsc1.connect(cityDroneF);
      cityOsc2.connect(cityDroneF);
      cityRumSrc.connect(cityDroneF);
      cityDroneF.connect(cityDroneG);
      cityDroneG.connect(districtBus);
      cityOsc1.start();
      cityOsc2.start();
      cityRumSrc.start(0, 0.42);

      // 4B) Band 4 & Brutalist City — subtle concrete-canyon air pressure hum
      const cityAirSrc = AC.createBufferSource();
      cityAirSrc.buffer = pinkBuf;
      cityAirSrc.loop = true;
      const cityAirF = AC.createBiquadFilter();
      cityAirF.type = 'bandpass';
      cityAirF.frequency.value = 310;
      cityAirF.Q.value = 1.25;
      const cityAirG = AC.createGain();
      cityAirG.gain.value = 0.0001;
      cityAirSrc.connect(cityAirF);
      cityAirF.connect(cityAirG);
      cityAirG.connect(districtBus);
      cityAirSrc.start(0, 2.05);

      const S = DISTRICT_AUDIO_CFG.siren;
      _sirenCountdown = S.initialMinDelay + Math.random() * (S.initialMaxDelay - S.initialMinDelay);

      _graph = {
        AC,
        districtBus,
        pineSrc, pineF, pineG,
        waterSrc, waterBp, waterLp, waterG,
        townAirSrc, townAirF, townAirG,
        townToneOsc, townToneF, townToneG,
        roadSrc, roadF, roadG,
        transOsc1, transOsc2, transF, transG,
        cityOsc1, cityOsc2, cityRumSrc, cityDroneF, cityDroneG,
        cityAirSrc, cityAirF, cityAirG,
      };
      return true;
    } catch (_) {
      _graph = null;
      return false;
    }
  }

  // ---------- Rare Quiet Distant City Siren Texture (Polyphony-Safe One-Shot) ----------
  function _triggerDistantSiren(cityWeight) {
    const st = _ctxState();
    if (!st || !st.AC || !_graph || _sirenActive || _isMuted()) return false;
    if (typeof st.canSpawnVoice === 'function' && !st.canSpawnVoice()) return false;

    const AC = st.AC;
    const now = AC.currentTime;
    const S = DISTRICT_AUDIO_CFG.siren;
    const dur = S.minDur + Math.random() * (S.maxDur - S.minDur);
    const peak = Math.max(0.0005, DISTRICT_AUDIO_CFG.mix.distantSiren * _clamp01(cityWeight));

    try {
      if (typeof st.incVoice === 'function') st.incVoice();
      _sirenActive = true;

      const osc = AC.createOscillator();
      osc.type = 'sine';
      const baseHz = 415 + Math.random() * 55;
      const highHz = baseHz * (1.36 + Math.random() * 0.14);
      osc.frequency.setValueAtTime(baseHz, now);
      osc.frequency.linearRampToValueAtTime(highHz, now + dur * 0.42);
      osc.frequency.linearRampToValueAtTime(baseHz * 0.94, now + dur);

      const lp = AC.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 620;
      lp.Q.value = 0.9;

      const gain = AC.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + dur * 0.28);
      gain.gain.setValueAtTime(peak * 0.92, now + dur * 0.62);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      let panNode = null;
      if (typeof AC.createStereoPanner === 'function') {
        panNode = AC.createStereoPanner();
        panNode.pan.value = (Math.random() < 0.5 ? -1 : 1) * (0.35 + Math.random() * 0.45);
      }

      osc.connect(lp);
      lp.connect(gain);
      if (panNode) {
        gain.connect(panNode);
        panNode.connect(_graph.districtBus);
      } else {
        gain.connect(_graph.districtBus);
      }

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        _sirenActive = false;
        if (typeof st.decVoice === 'function') st.decVoice();
        try { osc.disconnect(); } catch (_) {}
        try { lp.disconnect(); } catch (_) {}
        try { gain.disconnect(); } catch (_) {}
        if (panNode) { try { panNode.disconnect(); } catch (_) {} }
      };

      osc.onended = cleanup;
      osc.start(now);
      osc.stop(now + dur + 0.04);
      setTimeout(cleanup, Math.ceil((dur + 0.4) * 1000));
      return true;
    } catch (_) {
      _sirenActive = false;
      if (typeof st.decVoice === 'function') st.decVoice();
      return false;
    }
  }

  // ---------- AudioListener Sync (Camera -> Player Fallback, Zero Allocations) ----------
  function syncAudioListener() {
    let px = _listenerState.px, py = _listenerState.py, pz = _listenerState.pz;
    let fx = _listenerState.fx, fy = _listenerState.fy, fz = _listenerState.fz;
    let ux = 0, uy = 1, uz = 0;

    if (typeof camera !== 'undefined' && camera && camera.position) {
      if (typeof THREE !== 'undefined' && typeof camera.getWorldPosition === 'function' && typeof camera.getWorldDirection === 'function') {
        if (!_tmpVecPos) {
          _tmpVecPos = new THREE.Vector3();
          _tmpVecFwd = new THREE.Vector3();
          _tmpVecUp  = new THREE.Vector3();
        }
        camera.getWorldPosition(_tmpVecPos);
        camera.getWorldDirection(_tmpVecFwd);
        _tmpVecUp.set(0, 1, 0);
        if (camera.quaternion && typeof _tmpVecUp.applyQuaternion === 'function') {
          _tmpVecUp.applyQuaternion(camera.quaternion);
        }
        px = _tmpVecPos.x; py = _tmpVecPos.y; pz = _tmpVecPos.z;
        fx = _tmpVecFwd.x; fy = _tmpVecFwd.y; fz = _tmpVecFwd.z;
        ux = _tmpVecUp.x;  uy = _tmpVecUp.y;  uz = _tmpVecUp.z;
      } else {
        px = camera.position.x; py = camera.position.y; pz = camera.position.z;
      }
    } else if (typeof player !== 'undefined' && player && player.pos) {
      px = player.pos.x;
      py = (Number.isFinite(player.pos.y) ? player.pos.y : 0) + 1.65;
      pz = player.pos.z;
      const yaw = Number.isFinite(player.yaw) ? player.yaw : 0;
      const pitch = Number.isFinite(player.pitch) ? player.pitch : 0;
      const cp = Math.cos(pitch);
      fx = -Math.sin(yaw) * cp;
      fy = Math.sin(pitch);
      fz = -Math.cos(yaw) * cp;
    }

    // Normalize forward & compute right vector (forward x up)
    const fLen = Math.hypot(fx, fy, fz) || 1;
    fx /= fLen; fy /= fLen; fz /= fLen;
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen; uy /= uLen; uz /= uLen;

    let rx = fy * uz - fz * uy;
    let ry = fz * ux - fx * uz;
    let rz = fx * uy - fy * ux;
    const rLen = Math.hypot(rx, ry, rz) || 1;
    rx /= rLen; ry /= rLen; rz /= rLen;

    _listenerState.px = px; _listenerState.py = py; _listenerState.pz = pz;
    _listenerState.fx = fx; _listenerState.fy = fy; _listenerState.fz = fz;
    _listenerState.ux = ux; _listenerState.uy = uy; _listenerState.uz = uz;
    _listenerState.rx = rx; _listenerState.ry = ry; _listenerState.rz = rz;

    const st = _ctxState();
    const AC = st && st.AC;
    if (!AC || !AC.listener) return _listenerState;

    const L = AC.listener;
    const now = AC.currentTime;
    if (L.positionX && L.forwardX && L.upX) {
      _setParamImmediate(L.positionX, px, now);
      _setParamImmediate(L.positionY, py, now);
      _setParamImmediate(L.positionZ, pz, now);
      _setParamImmediate(L.forwardX, fx, now);
      _setParamImmediate(L.forwardY, fy, now);
      _setParamImmediate(L.forwardZ, fz, now);
      _setParamImmediate(L.upX, ux, now);
      _setParamImmediate(L.upY, uy, now);
      _setParamImmediate(L.upZ, uz, now);
    } else {
      if (typeof L.setPosition === 'function') {
        try { L.setPosition(px, py, pz); } catch (_) {}
      }
      if (typeof L.setOrientation === 'function') {
        try { L.setOrientation(fx, fy, fz, ux, uy, uz); } catch (_) {}
      }
    }
    return _listenerState;
  }

  // ---------- Per-Frame District Ambience & Live Panner Update ----------
  function updateDistrictAudio(dt, rainF, pz, opts) {
    const h = Math.min(0.05, Math.max(0, dt || 0));
    syncAudioListener();

    // Update any active spatial voices tracking moving speakers
    if (_activeVoices.size > 0) {
      const stV = _ctxState();
      const nowV = stV && stV.AC ? stV.AC.currentTime : 0;
      _activeVoices.forEach((v) => {
        if (v && v.panner && v.posSource) {
          const p = _resolveWorldPos(v.posSource, v.yOffset, _resolvedPos);
          if (p) _applyPannerPosition(v.panner, p.x, p.y, p.z, nowV);
        }
      });
    }

    const st = _ctxState();
    if (!st || !st.AC || st.AC.state !== 'running') return;
    if (!_graph || _graph.AC !== st.AC) {
      if (!initDistrictAudio()) return;
    }

    const AC = st.AC;
    const now = AC.currentTime;
    const paused = !!(opts && opts.paused) || _isMuted();

    if (paused) {
      _setParam(_graph.districtBus.gain, 0.0001, now, 0.08);
      return;
    }

    _phase += h;
    _setParam(_graph.districtBus.gain, 1.0, now, 0.14);

    // Resolve player X/Z & rain weather state
    const x = (opts && Number.isFinite(opts.x))
      ? opts.x
      : ((typeof player !== 'undefined' && player && player.pos && Number.isFinite(player.pos.x))
        ? player.pos.x : _listenerState.px);
    const z = Number.isFinite(pz)
      ? pz
      : ((opts && Number.isFinite(opts.z))
        ? opts.z
        : ((typeof player !== 'undefined' && player && player.pos && Number.isFinite(player.pos.z))
          ? player.pos.z : _listenerState.pz));

    const rfRaw = Number.isFinite(rainF)
      ? rainF
      : ((typeof weather !== 'undefined' && weather && Number.isFinite(weather.rainF)) ? weather.rainF : 0);
    const rf = _clamp01(rfRaw);

    computeDistrictWeights(z, x, _weights);
    _weights.rainF = rf;

    const M = DISTRICT_AUDIO_CFG.mix;
    const rainSoft = 1.0 - rf * M.rainBedSoften;
    const tau = 0.28;

    // 1) River / Bridge / East Forest (z >= 696 + East Forest woods pine canopy)
    const pineWeight = Math.min(1.0, Math.max(_weights.riverForest, _weights.eastForestPine * 0.92));
    const pineSway = 0.84 + 0.16 * Math.sin(_phase * 0.43) + 0.08 * Math.sin(_phase * 1.12 + 0.8);
    const pineGain = pineWeight > 0.004
      ? Math.max(0.0001, pineWeight * M.pineWind * pineSway * (1.0 - rf * 0.10))
      : 0.0001;
    const pineHz = 455 + 125 * Math.sin(_phase * 0.31) + _weights.eastForestPine * 75 - rf * 60;
    _setParam(_graph.pineG.gain, pineGain, now, tau);
    _setParam(_graph.pineF.frequency, _clamp(pineHz, 280, 780), now, tau);

    const waterWeight = _weights.riverForest;
    const waterRipple = 0.88 + 0.12 * Math.sin(_phase * 0.86 + 0.5) + 0.05 * Math.sin(_phase * 1.85);
    const waterGain = waterWeight > 0.004
      ? Math.max(0.0001, waterWeight * M.riverMurmur * waterRipple * (1.0 - rf * 0.12))
      : 0.0001;
    const waterHz = 505 + 95 * Math.sin(_phase * 0.39) + rf * 75;
    _setParam(_graph.waterG.gain, waterGain, now, tau);
    _setParam(_graph.waterBp.frequency, _clamp(waterHz, 320, 820), now, tau);
    _setParam(_graph.waterLp.frequency, 1650 - rf * 260, now, tau);

    // 2) Band 1 River Town (z ~ 540..696)
    const townWeight = _weights.riverTown * (1.0 - _weights.eastForestPine * 0.55);
    const townGust = 0.88 + 0.12 * Math.sin(_phase * 0.52 + 1.4);
    const townAirGain = townWeight > 0.004
      ? Math.max(0.0001, townWeight * M.townBreeze * townGust * rainSoft)
      : 0.0001;
    const townToneGain = townWeight > 0.004
      ? Math.max(0.0001, townWeight * M.townOutdoorTone * (0.90 + 0.10 * Math.sin(_phase * 0.27)) * rainSoft)
      : 0.0001;
    _setParam(_graph.townAirG.gain, townAirGain, now, tau);
    _setParam(_graph.townAirF.frequency, 265 - rf * 45 + 25 * Math.sin(_phase * 0.33), now, tau);
    _setParam(_graph.townToneG.gain, townToneGain, now, 0.35);

    // 3) Bands 2–3 Commercial Strip & Utility (z ~ 315..540)
    const stripWeight = _weights.stripUtility;
    const roadSwell = 0.84 + 0.16 * Math.sin(_phase * 0.24 + 0.9) + 0.07 * Math.sin(_phase * 0.61);
    const roadGain = stripWeight > 0.004
      ? Math.max(0.0001, stripWeight * M.roadHum * roadSwell * rainSoft)
      : 0.0001;
    _setParam(_graph.roadG.gain, roadGain, now, 0.32);
    _setParam(_graph.roadF.frequency, 205 + 28 * Math.sin(_phase * 0.29) - rf * 25, now, 0.32);

    const transWeight = _weights.band3Transformer;
    const transPulse = 0.94 + 0.06 * Math.sin(_phase * 0.72);
    const transGain = transWeight > 0.004
      ? Math.max(0.0001, transWeight * M.transformerHum * transPulse * rainSoft)
      : 0.0001;
    _setParam(_graph.transG.gain, transGain, now, 0.32);

    // 4) Band 4 & Brutalist City (z <= 315)
    const cityWeight = _weights.cityCore;
    const droneSwell = 0.90 + 0.10 * Math.sin(_phase * 0.21 + 2.1);
    const cityDroneGain = cityWeight > 0.004
      ? Math.max(0.0001, cityWeight * M.cityDrone * droneSwell * rainSoft)
      : 0.0001;
    const cityAirGain = cityWeight > 0.004
      ? Math.max(0.0001, cityWeight * M.cityAirHum * (0.86 + 0.14 * Math.sin(_phase * 0.37)) * rainSoft)
      : 0.0001;
    _setParam(_graph.cityDroneG.gain, cityDroneGain, now, 0.35);
    _setParam(_graph.cityDroneF.frequency, 125 + cityWeight * 24 - rf * 18, now, 0.35);
    _setParam(_graph.cityAirG.gain, cityAirGain, now, 0.35);
    _setParam(_graph.cityAirF.frequency, 300 + 35 * Math.sin(_phase * 0.28) - rf * 40, now, 0.35);

    // Rare quiet distant siren texture (only in Band 4 / Brutalist City, never during dialogue)
    const speaking = !!(opts && opts.speaking);
    const S = DISTRICT_AUDIO_CFG.siren;
    if (cityWeight >= S.minCityWeight && !speaking) {
      _sirenCountdown -= h;
      if (_sirenCountdown <= 0) {
        _triggerDistantSiren(cityWeight);
        _sirenCountdown = S.minInterval + Math.random() * (S.maxInterval - S.minInterval);
      }
    } else if (_sirenCountdown < 6) {
      _sirenCountdown = 8 + Math.random() * 8;
    }
  }

  // ---------- 3D Spatial Voice Pipeline Helpers ----------
  function _resolveWorldPos(posSource, yOffset, out) {
    if (!posSource) return null;
    const src = (typeof posSource === 'function') ? posSource() : posSource;
    if (!src || !Number.isFinite(src.x) || !Number.isFinite(src.z)) return null;
    const target = out || { x: 0, y: 0, z: 0 };
    target.x = src.x;
    target.y = (Number.isFinite(src.y) ? src.y : 0) + (Number.isFinite(yOffset) ? yOffset : 0);
    target.z = src.z;
    return target;
  }

  function _applyPannerPosition(panner, x, y, z, now) {
    if (!panner) return;
    if (panner.positionX && panner.positionY && panner.positionZ) {
      _setParamImmediate(panner.positionX, x, now);
      _setParamImmediate(panner.positionY, y, now);
      _setParamImmediate(panner.positionZ, z, now);
    } else if (typeof panner.setPosition === 'function') {
      try { panner.setPosition(x, y, z); } catch (_) {}
    }
  }

  function _createVoicePanner(AC, pos, opts) {
    if (!AC || typeof AC.createPanner !== 'function') return null;
    const V = DISTRICT_AUDIO_CFG.voice;
    const panner = AC.createPanner();
    try { panner.panningModel = (opts && opts.panningModel) || V.panningModel; }
    catch (_) { try { panner.panningModel = 'equalpower'; } catch (__) {} }
    try { panner.distanceModel = (opts && opts.distanceModel) || V.distanceModel; } catch (_) {}
    panner.refDistance = (opts && Number.isFinite(opts.refDistance)) ? opts.refDistance : V.refDistance;
    panner.maxDistance = (opts && Number.isFinite(opts.maxDistance)) ? opts.maxDistance : V.maxDistance;
    panner.rolloffFactor = (opts && Number.isFinite(opts.rolloffFactor)) ? opts.rolloffFactor : V.rolloffFactor;
    panner.coneInnerAngle = 360;
    panner.coneOuterAngle = 360;
    panner.coneOuterGain = 1;
    if (pos) _applyPannerPosition(panner, pos.x, pos.y, pos.z, AC.currentTime);
    return panner;
  }

  function computeDistanceAttenuation(pos, opts) {
    if (!pos) return 1.0;
    const V = DISTRICT_AUDIO_CFG.voice;
    const refDist = (opts && Number.isFinite(opts.refDistance)) ? opts.refDistance : V.refDistance;
    const d = Math.hypot(
      pos.x - _listenerState.px,
      pos.y - _listenerState.py,
      pos.z - _listenerState.pz
    );
    const extra = Math.max(0, d - refDist);
    return _clamp(1.0 / (1.0 + extra / V.speechFallbackDistScale), V.speechFallbackMinAtt, 1.0);
  }

  function _pickSpeechVoice(speechCfg) {
    if (typeof window === 'undefined' || !window.speechSynthesis || typeof window.speechSynthesis.getVoices !== 'function') {
      return null;
    }
    let voices = [];
    try { voices = window.speechSynthesis.getVoices() || []; } catch (_) { return null; }
    if (!voices.length) return null;
    const isEn = (v) => /^en([-_]|$)/i.test((v && v.lang) || '');
    const enVoices = voices.filter(isEn);
    const pool = enVoices.length ? enVoices : voices;

    if (speechCfg && speechCfg.voiceRegex instanceof RegExp) {
      const m = pool.find(v => speechCfg.voiceRegex.test(v.name || ''));
      if (m) return m;
    }
    const hint = String((speechCfg && speechCfg.voiceHint) || '').trim().toLowerCase();
    if (hint) {
      const exact = pool.find(v => (v.name || '').toLowerCase().includes(hint));
      if (exact) return exact;
      if (hint === 'male') {
        const mRe = /\b(david|daniel|mark|george|matthew|alex|guy|james|john|paul|michael|brian|ryan|eric|thomas|oliver|arthur|aaron|male)\b/i;
        const found = pool.find(v => mRe.test(v.name || ''));
        if (found) return found;
      } else if (hint === 'female') {
        const fRe = /\b(samantha|zira|hazel|susan|aria|jenny|ava|emma|kate|sarah|victoria|karen|female)\b/i;
        const found = pool.find(v => fRe.test(v.name || ''));
        if (found) return found;
      }
    }
    return enVoices[0] || null;
  }

  function _decodeAudioBuffer(AC, arrayBuf) {
    return new Promise((resolve, reject) => {
      try {
        const copy = arrayBuf.slice(0);
        const maybePromise = AC.decodeAudioData(copy, resolve, reject);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  function _stopHandle(handle) {
    if (!handle || handle.stopped) return;
    handle.stopped = true;
    _activeVoices.delete(handle);

    if (handle.guardTimer) {
      clearTimeout(handle.guardTimer);
      handle.guardTimer = null;
    }
    if (handle.source) {
      try { handle.source.onended = null; } catch (_) {}
      try { handle.source.stop(); } catch (_) {}
      try { handle.source.disconnect(); } catch (_) {}
      handle.source = null;
    }
    if (handle.gain) {
      try { handle.gain.disconnect(); } catch (_) {}
      handle.gain = null;
    }
    if (handle.panner) {
      try { handle.panner.disconnect(); } catch (_) {}
      handle.panner = null;
    }
    if (handle.htmlAudio) {
      try { handle.htmlAudio.pause(); handle.htmlAudio.currentTime = 0; } catch (_) {}
      handle.htmlAudio = null;
    }
    if (handle.countedVoice) {
      handle.countedVoice = false;
      const st = _ctxState();
      if (st && typeof st.decVoice === 'function') st.decVoice();
    }
    if (handle.utterance) {
      handle.utterance = null;
      if (typeof window !== 'undefined' && window.speechSynthesis && typeof window.speechSynthesis.cancel === 'function') {
        try { window.speechSynthesis.cancel(); } catch (_) {}
      }
    }
  }

  function stopSpatialVoice(handle) {
    if (handle) {
      _stopHandle(handle);
      return;
    }
    const list = Array.from(_activeVoices);
    for (let i = 0; i < list.length; i++) {
      _stopHandle(list[i]);
    }
  }

  function isSpatialVoicePlaying() {
    return _activeVoices.size > 0;
  }

  function districtAudioOnMute(isMuted) {
    if (!isMuted) return;
    const st = _ctxState();
    const now = st && st.AC ? st.AC.currentTime : 0;
    if (_graph && _graph.districtBus) {
      _setParam(_graph.districtBus.gain, 0.0001, now, 0.05);
    }
    // Silence active speechSynthesis or WebAudio voice gain immediately without breaking dialogue timers
    _activeVoices.forEach((h) => {
      if (h.gain && st && st.AC) {
        _setParam(h.gain.gain, 0.0001, now, 0.04);
      }
      if (h.htmlAudio) {
        try { h.htmlAudio.muted = true; } catch (_) {}
      }
      if (h.utterance && typeof window !== 'undefined' && window.speechSynthesis && typeof window.speechSynthesis.cancel === 'function') {
        try { window.speechSynthesis.cancel(); } catch (_) {}
      }
    });
  }

  // Main 3D directional voice playback entry point.
  // opts: { id, url, basePath, ext, text, pos, yOffset, volume, dur, speech,
  //         refDistance, maxDistance, rolloffFactor, allowFallback, onEnded }
  function playSpatialVoice(opts) {
    const cfg = opts || {};
    const V = DISTRICT_AUDIO_CFG.voice;
    syncAudioListener();

    const handle = {
      id: ++_voiceSeq,
      lineId: cfg.id || null,
      posSource: cfg.pos || null,
      yOffset: Number.isFinite(cfg.yOffset) ? cfg.yOffset : 0,
      source: null,
      gain: null,
      panner: null,
      htmlAudio: null,
      utterance: null,
      guardTimer: null,
      countedVoice: false,
      mode: 'pending',
      attenuation: 1.0,
      stopped: false,
      stop() { _stopHandle(handle); },
    };

    _activeVoices.add(handle);

    let doneCalled = false;
    const finish = () => {
      if (doneCalled) return;
      doneCalled = true;
      const wasStopped = handle.stopped;
      _stopHandle(handle);
      if (!wasStopped && typeof cfg.onEnded === 'function') {
        try { cfg.onEnded(); } catch (_) {}
      }
    };

    const baseVol = Number.isFinite(cfg.volume) ? _clamp01(cfg.volume) : 0.95;
    const durSec = Number.isFinite(cfg.dur) ? Math.max(0.5, cfg.dur) : 4.0;
    const allowFallback = cfg.allowFallback !== false;

    // Muted fast-path: keep dialogue cadence intact without emitting sound
    if (_isMuted()) {
      handle.mode = 'muted';
      handle.guardTimer = setTimeout(finish, Math.max(850, Math.round(durSec * 1000)));
      return handle;
    }

    const speakFallback = () => {
      if (handle.stopped) return;
      syncAudioListener();
      const pos = _resolveWorldPos(handle.posSource, handle.yOffset, _resolvedPos);
      const att = computeDistanceAttenuation(pos, cfg);
      handle.attenuation = att;

      if (!allowFallback || !cfg.text || typeof window === 'undefined' ||
          !window.speechSynthesis || typeof SpeechSynthesisUtterance !== 'function') {
        handle.mode = 'silent_timer';
        handle.guardTimer = setTimeout(finish, Math.max(850, Math.round(durSec * 1000)));
        return;
      }

      try {
        if (typeof window.speechSynthesis.cancel === 'function') {
          window.speechSynthesis.cancel();
        }
        const sp = cfg.speech || {};
        const utt = new SpeechSynthesisUtterance(cfg.text);
        if (Number.isFinite(sp.rate)) utt.rate = _clamp(sp.rate, 0.1, 4.0);
        if (Number.isFinite(sp.pitch)) utt.pitch = _clamp(sp.pitch, 0, 2.0);
        const spVol = Number.isFinite(sp.volume) ? sp.volume : baseVol;
        utt.volume = _clamp01(spVol * att);

        const voice = _pickSpeechVoice(sp);
        if (voice) utt.voice = voice;

        handle.mode = 'speechSynthesis';
        handle.utterance = utt; // strong ref prevents WebKit/Chrome GC dropping onend
        handle.guardTimer = setTimeout(finish, Math.max(1500, Math.round((durSec + 1.4) * 1000)));
        utt.onend = () => finish();
        utt.onerror = () => finish();
        window.speechSynthesis.speak(utt);
      } catch (_) {
        handle.mode = 'silent_timer';
        handle.guardTimer = setTimeout(finish, Math.max(850, Math.round(durSec * 1000)));
      }
    };

    const playDecodedBuffer = (AC, masterGain, audioBuf) => {
      if (handle.stopped || !AC || !masterGain || !audioBuf) {
        if (!handle.stopped) speakFallback();
        return;
      }
      const st = _ctxState();
      if (st && typeof st.canSpawnVoice === 'function' && !st.canSpawnVoice()) {
        speakFallback();
        return;
      }
      try {
        syncAudioListener();
        const pos = _resolveWorldPos(handle.posSource, handle.yOffset, _resolvedPos);
        const src = AC.createBufferSource();
        src.buffer = audioBuf;

        const gain = AC.createGain();
        // Compensate gently for masterGain (0.42) so voices remain crisp & intelligible
        gain.gain.value = _clamp(baseVol * 1.45, 0, 2.0);

        const panner = pos ? _createVoicePanner(AC, pos, cfg) : null;
        src.connect(gain);
        if (panner) {
          gain.connect(panner);
          panner.connect(masterGain);
        } else {
          gain.connect(masterGain);
        }

        if (st && typeof st.incVoice === 'function') {
          st.incVoice();
          handle.countedVoice = true;
        }
        handle.source = src;
        handle.gain = gain;
        handle.panner = panner;
        handle.mode = panner ? 'webaudio_panner' : 'webaudio_2d';

        const bufDur = Number.isFinite(audioBuf.duration) && audioBuf.duration > 0 ? audioBuf.duration : durSec;
        handle.guardTimer = setTimeout(finish, Math.max(1200, Math.round((bufDur + 1.5) * 1000)));
        src.onended = () => finish();
        src.start(0);
      } catch (_) {
        speakFallback();
      }
    };

    // Resolve drop-in MP3 URL
    const url = cfg.url || (cfg.id ? `${cfg.basePath || V.basePath}${cfg.id}${cfg.ext || V.ext}` : null);
    if (!url || _missingUrlCache.has(url) || typeof fetch !== 'function') {
      speakFallback();
      return handle;
    }

    // Ensure AudioContext if unlocked; never throw on autoplay restrictions
    let st = _ctxState();
    if ((!st || !st.AC) && typeof audioInit === 'function') {
      try { audioInit(); } catch (_) {}
      st = _ctxState();
    }

    const AC = st && st.AC;
    const masterGain = st && st.masterGain;
    const canUseWebAudio = !!(AC && masterGain && AC.state === 'running');

    if (canUseWebAudio && _bufferCache.has(url)) {
      playDecodedBuffer(AC, masterGain, _bufferCache.get(url));
      return handle;
    }

    fetch(url).then((res) => {
      if (handle.stopped) return;
      if (!res || !res.ok) {
        _missingUrlCache.add(url);
        speakFallback();
        return;
      }
      // Re-check AudioContext state right after fetch completes
      const stNow = _ctxState();
      const acNow = stNow && stNow.AC;
      const mgNow = stNow && stNow.masterGain;
      if (acNow && mgNow && acNow.state === 'running' && typeof res.arrayBuffer === 'function') {
        res.arrayBuffer().then((ab) => {
          if (handle.stopped) return;
          return _decodeAudioBuffer(acNow, ab);
        }).then((decoded) => {
          if (handle.stopped || !decoded) return;
          if (_bufferCache.size >= V.maxCacheEntries) {
            const firstKey = _bufferCache.keys().next().value;
            if (firstKey !== undefined) _bufferCache.delete(firstKey);
          }
          _bufferCache.set(url, decoded);
          playDecodedBuffer(acNow, mgNow, decoded);
        }).catch(() => {
          if (!handle.stopped) speakFallback();
        });
        return;
      }

      // Context not yet unlocked: try HTMLAudioElement cleanly, else speechSynthesis
      if (typeof Audio === 'function') {
        try {
          const a = new Audio(url);
          const pos = _resolveWorldPos(handle.posSource, handle.yOffset, _resolvedPos);
          handle.attenuation = computeDistanceAttenuation(pos, cfg);
          a.volume = _clamp01(baseVol * handle.attenuation);
          handle.htmlAudio = a;
          handle.mode = 'html_audio';
          handle.guardTimer = setTimeout(finish, Math.max(1500, Math.round((durSec + 2.0) * 1000)));
          a.onended = () => finish();
          a.onerror = () => { handle.htmlAudio = null; speakFallback(); };
          const p = a.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => { handle.htmlAudio = null; speakFallback(); });
          }
          return;
        } catch (_) {}
      }
      speakFallback();
    }).catch(() => {
      if (!handle.stopped) speakFallback();
    });

    return handle;
  }

  // ---------- Console Test Hook for 3D Voice Panner ----------
  // Usage:
  //   testSpatialVoice('left')
  //   testSpatialVoice('right')
  //   testSpatialVoice('behind', { dist: 8 })
  //   testSpatialVoice({ x: 12, y: 1.7, z: 650 })
  //   testSpatialVoice('left', { id: 'ellis_pre_01', text: 'Easy, kid.' })
  function testSpatialVoice(posOrSide, opts) {
    const cfg = opts || {};
    if (typeof audioInit === 'function') {
      try { audioInit(); } catch (_) {}
    }
    const L = syncAudioListener();
    const dist = Number.isFinite(cfg.dist) ? Math.max(0.5, cfg.dist) : 5.5;

    let pos = null;
    if (typeof posOrSide === 'string') {
      const side = posOrSide.toLowerCase();
      let dx = 0, dz = 0, d = dist;
      if (side === 'left' || side === 'far-left') {
        d = side === 'far-left' ? Math.max(16, dist) : dist;
        dx = -L.rx * d; dz = -L.rz * d;
      } else if (side === 'right' || side === 'far-right') {
        d = side === 'far-right' ? Math.max(16, dist) : dist;
        dx = L.rx * d; dz = L.rz * d;
      } else if (side === 'behind' || side === 'back') {
        dx = -L.fx * d; dz = -L.fz * d;
      } else {
        dx = L.fx * d; dz = L.fz * d;
      }
      pos = { x: L.px + dx, y: L.py, z: L.pz + dz };
    } else if (posOrSide && Number.isFinite(posOrSide.x) && Number.isFinite(posOrSide.z)) {
      pos = {
        x: posOrSide.x,
        y: Number.isFinite(posOrSide.y) ? posOrSide.y : L.py,
        z: posOrSide.z,
      };
    } else {
      pos = { x: L.px + L.rx * dist, y: L.py, z: L.pz + L.rz * dist };
    }

    const vx = pos.x - L.px, vy = pos.y - L.py, vz = pos.z - L.pz;
    const actualDist = Math.hypot(vx, vy, vz);
    const sideDot = actualDist > 0.001 ? ((vx * L.rx + vy * L.ry + vz * L.rz) / actualDist) : 0;

    // If caller supplied a line id or text, exercise the full playSpatialVoice pipeline
    if (cfg.id || cfg.text) {
      const h = playSpatialVoice({
        id: cfg.id || null,
        text: cfg.text || null,
        pos,
        volume: cfg.volume != null ? cfg.volume : 0.95,
        dur: cfg.dur || 3.0,
        speech: cfg.speech || { rate: 0.95, pitch: 0.95, volume: 0.95 },
      });
      return {
        mode: h.mode,
        pos,
        listener: { x: L.px, y: L.py, z: L.pz },
        distance: Number(actualDist.toFixed(2)),
        sideDot: Number(sideDot.toFixed(3)),
        attenuation: Number(computeDistanceAttenuation(pos, cfg).toFixed(3)),
        handle: h,
      };
    }

    // Otherwise synthesize a crisp 0.85s vocal-formant double-cue routed through PannerNode
    const st = _ctxState();
    if (!st || !st.AC || !st.masterGain || _isMuted()) {
      return {
        mode: _isMuted() ? 'muted' : 'audio_context_locked',
        pos,
        listener: { x: L.px, y: L.py, z: L.pz },
        distance: Number(actualDist.toFixed(2)),
        sideDot: Number(sideDot.toFixed(3)),
      };
    }

    const AC = st.AC;
    if (AC.state === 'suspended' && typeof AC.resume === 'function') {
      AC.resume().catch(() => {});
    }
    if (typeof st.canSpawnVoice === 'function' && !st.canSpawnVoice()) {
      return { mode: 'polyphony_capped', pos, distance: Number(actualDist.toFixed(2)) };
    }

    const now = AC.currentTime;
    const dur = 0.85;
    const panner = _createVoicePanner(AC, pos, cfg);
    const formant = AC.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.value = 680;
    formant.Q.value = 2.6;

    const env = AC.createGain();
    env.gain.setValueAtTime(0.0001, now);
    // Double vocal syllable pulse ("hey — hey") for effortless left/right localization
    env.gain.linearRampToValueAtTime(0.42, now + 0.04);
    env.gain.exponentialRampToValueAtTime(0.02, now + 0.34);
    env.gain.linearRampToValueAtTime(0.42, now + 0.44);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    const osc1 = AC.createOscillator();
    const osc2 = AC.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(165, now);
    osc1.frequency.linearRampToValueAtTime(192, now + 0.25);
    osc1.frequency.setValueAtTime(175, now + 0.42);
    osc1.frequency.linearRampToValueAtTime(148, now + dur);
    osc2.frequency.setValueAtTime(330, now);
    osc2.frequency.linearRampToValueAtTime(296, now + dur);

    osc1.connect(formant);
    osc2.connect(formant);
    formant.connect(env);
    if (panner) {
      env.connect(panner);
      panner.connect(st.masterGain);
    } else {
      env.connect(st.masterGain);
    }

    if (typeof st.incVoice === 'function') st.incVoice();
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (typeof st.decVoice === 'function') st.decVoice();
      try { osc1.disconnect(); } catch (_) {}
      try { osc2.disconnect(); } catch (_) {}
      try { formant.disconnect(); } catch (_) {}
      try { env.disconnect(); } catch (_) {}
      if (panner) { try { panner.disconnect(); } catch (_) {} }
    };
    osc1.onended = cleanup;
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + dur + 0.03);
    osc2.stop(now + dur + 0.03);
    setTimeout(cleanup, 1150);

    return {
      mode: panner ? 'webaudio_panner_test' : 'webaudio_2d_test',
      panningModel: panner ? panner.panningModel : null,
      pos,
      listener: { x: L.px, y: L.py, z: L.pz },
      distance: Number(actualDist.toFixed(2)),
      sideDot: Number(sideDot.toFixed(3)),
    };
  }

  function getDistrictAudioState() {
    return {
      initialized: !!_graph,
      muted: _isMuted(),
      zones: { ...DISTRICT_AUDIO_CFG.zones },
      weights: { ..._weights },
      listener: { ..._listenerState },
      activeSpatialVoices: _activeVoices.size,
      sirenCountdown: Number(_sirenCountdown.toFixed(2)),
      sirenActive: _sirenActive,
      cachedVoiceBuffers: _bufferCache.size,
    };
  }

  // Export cleanly to global scope
  const exportsObj = {
    DISTRICT_AUDIO_CFG,
    initDistrictAudio,
    updateDistrictAudio,
    districtAudioOnMute,
    computeDistrictWeights,
    syncAudioListener,
    computeDistanceAttenuation,
    playSpatialVoice,
    stopSpatialVoice,
    isSpatialVoicePlaying,
    testSpatialVoice,
    getDistrictAudioState,
  };
  for (const k in exportsObj) {
    global[k] = exportsObj[k];
    if (typeof globalThis !== 'undefined') globalThis[k] = exportsObj[k];
  }
})(typeof window !== 'undefined' ? window : globalThis);
