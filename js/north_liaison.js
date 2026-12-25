// ============================================================================
// north_liaison.js — Act 1 North Liaison Encounter (Band 3, z ~ 315..415)
//
// Builds:
//   1. Clean, non-overlapping single-story brick & architectural concrete
//      intake office along the Band 3 main north-south corridor (Valley Ave,
//      x = -15.6, z = 390.0, facing east onto the corridor sidewalk).
//      Tagged `story_protected` so the core shell remains intact while
//      allowing surface scuffs/cracks/glass dust. Zero glowing beacons.
//   2. Modest `NORTH LIAISON` exterior fascia sign, cantilevered entry awning,
//      concrete entry apron, and tidy dark-blazer Recruiter NPC (single
//      config line `recruiterModel.key` for easy 1-line model swap later).
//   3. One-shot voiced corporate-HR intake pitch (drop-in
//      `assets/audio/voices/<line_id>.mp3` with `window.speechSynthesis`
//      fallback + shared bottom `#cutsceneSubtitle` bar) referencing Dan's
//      referral and pitching steady pay, benefits, signing bonus, and the
//      "honor of protecting the city."
//   4. Clean 2-option choice card (`Consider joining` vs `Decline`):
//      sets `window.STORY_FLAGS.liaisonChoice = 'consider' | 'decline'` and
//      immediately flips `window.STORY_FLAGS.visitedNorthLiaison = true`
//      so the East Forest Mentor encounter unlocks automatically.
// ============================================================================

(function (global) {
  'use strict';

  // ---------- Central Config (1-Line Model Swap Hook & Non-Overlapping Band 3 Coords) ----------
  const NORTH_LIAISON_CFG = {
    // 1-line model swap hook — change `key` (in CHAR_GLB) to swap Recruiter rig cleanly
    recruiterModel: {
      key: 'casual_man',
      height: 1.80,
      tint: 0x394554,          // cool slate-navy corporate blazer tint when GLB attaches
      blazerColor: 0x1f2733,   // structured dark navy/charcoal blazer
      shirtColor: 0xe2e7ec,    // crisp pale collar shirt
      tieColor: 0x263445,      // muted corporate slate tie
      trouserColor: 0x181c22,  // tailored dark charcoal trousers
      hairColor: 0x2f2822,     // neat dark brown hair
      badgeColor: 0xc9b480,    // subtle brass lapel pin
    },

    // Non-overlapping Band 3 corridor lot (between B3-AUTO at x=-21 and Valley Ave sidewalk at x=-8.3,
    // cleanly clear of BF3-06 at z=367 and BF3-07 at z=406.25)
    officePos: { x: -15.6, z: 390.0, yaw: 0 }, // faces +X (east) straight onto Valley Ave
    officeDims: { w: 8.4, h: 4.15, d: 14.0 },  // w along X (-19.8..-11.4), d along Z (383.0..397.0)
    apronPos:  { x: -14.5, z: 390.0 },
    apronDims: { w: 11.4, d: 18.0 },           // x = -20.2..-8.8 (meets Valley Ave west sidewalk cleanly)

    // Recruiter standing calmly right under the entry awning facing east toward Valley Ave
    recruiterPos: { x: -10.35, z: 390.0, yaw: Math.PI * 0.5 },

    // Prompt & gentle walk-up auto-trigger radii (meters from Recruiter)
    interactRadius: 4.8,
    autoTriggerRadius: 3.1,

    // Shared voice hook pattern (matches js/intro.js & js/east_forest.js)
    voiceBasePath: 'assets/audio/voices/',
    voiceExt: '.mp3',
  };

  // ---------- Voice Line Scripts (Polite HR Farce Over Occupation) ----------
  const NL_LINES = {
    intro_1: {
      id: 'liaison_intro_01',
      speaker: 'NORTH LIAISON RECRUITER',
      text: "Welcome in! You must be the walk-in Dan called ahead about — he speaks very highly of you. Always lovely to see a bright new face come up from the river.",
      speech: { rate: 1.01, pitch: 1.04, volume: 0.95 },
      dur: 5.6,
    },
    intro_2: {
      id: 'liaison_intro_02',
      speaker: 'NORTH LIAISON RECRUITER',
      text: "We're onboarding Safety Enforcer specialists right now. Steady salaried pay, full medical and housing benefits, a generous signing bonus on day one — and honestly, the honor of protecting the city.",
      speech: { rate: 1.00, pitch: 1.03, volume: 0.95 },
      dur: 6.4,
    },
    intro_3: {
      id: 'liaison_intro_03',
      speaker: 'NORTH LIAISON RECRUITER',
      text: "Dan already put his name on your intake folder. All we need is your signature to get you fitted for a kit. What do you say?",
      speech: { rate: 0.99, pitch: 1.02, volume: 0.95 },
      dur: 4.8,
    },
    reply_consider: {
      id: 'liaison_reply_consider_01',
      speaker: 'NORTH LIAISON RECRUITER',
      text: "Wonderful! No rush at all — good careers start with a clear head. I'll keep your folder right on top of my desk, and I'll let Dan know you're leaning in.",
      speech: { rate: 1.01, pitch: 1.05, volume: 0.95 },
      dur: 5.6,
    },
    reply_decline: {
      id: 'liaison_reply_decline_01',
      speaker: 'NORTH LIAISON RECRUITER',
      text: "Oh. I see. Well... we always respect a civilian's right to step back. Though I have to be honest — Dan is going to be very disappointed to hear you turned this down. Have a safe walk home.",
      speech: { rate: 0.92, pitch: 0.91, volume: 0.95 },
      dur: 6.8,
    },
  };

  // ---------- Shared Story Flags & Persistence Helpers ----------
  function _sharedFlags() {
    if (typeof window !== 'undefined') {
      if (!window.STORY_FLAGS || typeof window.STORY_FLAGS !== 'object') {
        window.STORY_FLAGS = { visitedNorthLiaison: false, heardForestRumor: false };
      }
      return window.STORY_FLAGS;
    }
    if (typeof globalThis !== 'undefined') {
      if (!globalThis.STORY_FLAGS || typeof globalThis.STORY_FLAGS !== 'object') {
        globalThis.STORY_FLAGS = { visitedNorthLiaison: false, heardForestRumor: false };
      }
      return globalThis.STORY_FLAGS;
    }
    return _fallbackShared;
  }
  const _fallbackShared = { visitedNorthLiaison: false, heardForestRumor: false };

  function _saveFlagsObj() {
    if (typeof prog !== 'undefined' && prog) {
      if (!prog.story || typeof prog.story !== 'object') prog.story = { flags: {} };
      if (!prog.story.flags || typeof prog.story.flags !== 'object') prog.story.flags = {};
      return prog.story.flags;
    }
    return _fallbackPersist;
  }
  const _fallbackPersist = {};

  function _persistNow() {
    if (typeof saveProgress === 'function') {
      try { saveProgress(true); } catch (_) {}
    }
  }

  function _isCompleted() {
    const sf = _sharedFlags();
    const pf = _saveFlagsObj();
    return Boolean(sf.visitedNorthLiaison || pf.visitedNorthLiaison || pf.northLiaisonDone);
  }

  // ---------- Module State ----------
  let _nlRoot = null;
  let _nlMaterials = [];
  let _nlTextures = [];
  let _nlAabbs = [];
  let _nlBodies = [];
  let _nlBuilt = false;
  let _recruiter = null; // { root, primRoot, glb, pos, baseYaw, curYaw, glbTryT, headGroup, smileMesh, sternAmt }

  // Voice & subtitle state
  let _voiceAudio = null;
  let _voiceSpeaking = false;
  let _voiceTimer = 0;

  // Focused encounter / choice state (strictly one-shot)
  const _sceneState = {
    active: false,
    phase: 'idle', // 'cam_in' | 'dialogue' | 'choice' | 'reply' | 'cam_out'
    t: 0,
    lineIdx: 0,
    lines: [],
    lineWait: 0,
    choiceOpen: false,
    choiceMade: null,
    savedCamPos: new THREE.Vector3(),
    savedCamQuat: new THREE.Quaternion(),
    targetCamPos: new THREE.Vector3(),
    targetLookAt: new THREE.Vector3(),
  };

  let _choiceEl = null;
  let _choiceKeyHandler = null;

  // ---------- Math & Surface Helpers ----------
  function _ease(t) {
    const u = Math.max(0, Math.min(1, t));
    return u * u * (3 - 2 * u);
  }

  function _groundY(x, z) {
    if (typeof heightAt === 'function') {
      const y = heightAt(x, z);
      if (Number.isFinite(y)) return y;
    }
    return 0;
  }

  function _makeCanvasTex(w, h, drawFn) {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (ctx) drawFn(ctx, w, h);
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    tex.anisotropy = 4;
    _nlTextures.push(tex);
    return tex;
  }

  // ---------- Shared Subtitle & Voice Hook (MP3 drop-in + speechSynthesis fallback) ----------
  function _ensureSubtitleEl() {
    if (typeof document === 'undefined' || !document.body) return null;
    let el = document.getElementById('cutsceneSubtitle');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cutsceneSubtitle';
      el.setAttribute('data-speaker', '');
      document.body.appendChild(el);
    }
    return el;
  }

  function _showSubtitle(speaker, text) {
    const el = _ensureSubtitleEl();
    if (!el) return;
    el.setAttribute('data-speaker', speaker || '');
    el.textContent = text || '';
    el.classList.add('show');
  }

  function _hideSubtitle() {
    const el = typeof document !== 'undefined' ? document.getElementById('cutsceneSubtitle') : null;
    if (el) el.classList.remove('show');
  }

  function _stopVoice() {
    if (_voiceAudio) {
      if (typeof _voiceAudio.stop === 'function' && typeof stopSpatialVoice === 'function') {
        try { stopSpatialVoice(_voiceAudio); } catch (_) {}
      } else {
        try { _voiceAudio.pause(); _voiceAudio.currentTime = 0; } catch (_) {}
      }
      _voiceAudio = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis && window.speechSynthesis.cancel) {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }
    _voiceSpeaking = false;
    _voiceTimer = 0;
  }

  function _playLine(line, onEnded) {
    if (!line) { if (onEnded) onEnded(); return; }
    _stopVoice();
    _showSubtitle(line.speaker || '', line.text || '');

    _voiceSpeaking = true;
    _voiceTimer = (line.dur || 4.8) + 0.6;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      _voiceSpeaking = false;
      if (onEnded) onEnded();
    };

    // Route through shared 3D PannerNode voice pipeline when loaded
    if (typeof playSpatialVoice === 'function') {
      const sp = line.speech || {};
      _voiceAudio = playSpatialVoice({
        id: line.id,
        basePath: NORTH_LIAISON_CFG.voiceBasePath,
        ext: NORTH_LIAISON_CFG.voiceExt,
        text: line.text,
        pos: () => (_recruiter && _recruiter.pos ? _recruiter.pos : NORTH_LIAISON_CFG.recruiterPos),
        yOffset: 1.55,
        volume: sp.volume != null ? sp.volume : 0.95,
        dur: line.dur || 4.8,
        speech: {
          rate: sp.rate || 1.0,
          pitch: sp.pitch || 1.0,
          volume: sp.volume != null ? sp.volume : 0.94,
          voiceRegex: /female|samantha|victoria|karen|zira|aria|jenny|ava/i,
          voiceHint: 'female',
        },
        onEnded: () => { _voiceAudio = null; finish(); },
      });
      return;
    }

    const isMuted = (typeof audioMuted !== 'undefined' && audioMuted);
    const url = NORTH_LIAISON_CFG.voiceBasePath + line.id + NORTH_LIAISON_CFG.voiceExt;

    const speakFallback = () => {
      if (isMuted || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
        setTimeout(finish, Math.max(1000, (line.dur || 4.2) * 1000));
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(line.text);
        const sp = line.speech || {};
        utt.rate = sp.rate || 1.0;
        utt.pitch = sp.pitch || 1.0;
        utt.volume = sp.volume != null ? sp.volume : 0.94;
        const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
        if (voices && voices.length) {
          const en = voices.find(v => /^en/i.test(v.lang) && /female|samantha|victoria|karen|zira|aria|jenny|ava/i.test(v.name)) ||
                     voices.find(v => /^en/i.test(v.lang));
          if (en) utt.voice = en;
        }
        const guard = setTimeout(finish, Math.max(1500, (line.dur || 4.5) * 1000 + 900));
        utt.onend = () => { clearTimeout(guard); finish(); };
        utt.onerror = () => { clearTimeout(guard); finish(); };
        window.speechSynthesis.speak(utt);
      } catch (_) {
        setTimeout(finish, Math.max(1000, (line.dur || 4.2) * 1000));
      }
    };

    if (isMuted || typeof fetch !== 'function' || typeof Audio === 'undefined') {
      speakFallback();
      return;
    }

    fetch(url, { method: 'HEAD' }).then(res => {
      if (res && res.ok) {
        const a = new Audio(url);
        a.volume = 0.95;
        _voiceAudio = a;
        const guard = setTimeout(finish, Math.max(1600, (line.dur || 4.8) * 1000 + 2000));
        a.onended = () => { clearTimeout(guard); _voiceAudio = null; finish(); };
        a.onerror = () => { clearTimeout(guard); _voiceAudio = null; speakFallback(); };
        a.play().catch(() => { clearTimeout(guard); _voiceAudio = null; speakFallback(); });
      } else {
        speakFallback();
      }
    }).catch(() => speakFallback());
  }

  // ---------- 1. Tidy Single-Story Brick & Concrete North Liaison Office ----------
  function _buildLiaisonOffice(root) {
    const op = NORTH_LIAISON_CFG.officePos;
    const od = NORTH_LIAISON_CFG.officeDims;
    const ap = NORTH_LIAISON_CFG.apronPos;
    const ad = NORTH_LIAISON_CFG.apronDims;
    const gy = _groundY(op.x, op.z);

    const officeGroup = new THREE.Group();
    officeGroup.name = 'NORTH_LIAISON_OFFICE';
    officeGroup.userData.destructionTier = 'story_protected';

    // Procedural muted brick texture (warm weathered civic brick)
    const brickTex = _makeCanvasTex(256, 256, (c, w, h) => {
      c.fillStyle = '#8b8378';
      c.fillRect(0, 0, w, h);
      const rowH = 16, colW = 42, gap = 2;
      for (let r = 0; r < Math.ceil(h / rowH); r++) {
        const off = (r % 2) * (colW * 0.5);
        for (let col = -1; col <= Math.ceil(w / colW); col++) {
          const v = ((Math.sin(r * 19.3 + col * 37.7) * 43758.5453) % 1);
          const dv = Math.floor((Math.abs(v) - 0.5) * 24);
          c.fillStyle = `rgb(${132 + dv},${88 + Math.floor(dv * 0.7)},${72 + Math.floor(dv * 0.6)})`;
          c.fillRect(col * colW + off + 1, r * rowH + 1, colW - gap, rowH - gap);
        }
      }
    });
    if (brickTex) {
      brickTex.wrapS = brickTex.wrapT = THREE.RepeatWrapping;
      brickTex.repeat.set(3.2, 1.4);
    }

    // Procedural architectural precast concrete texture
    const concTex = _makeCanvasTex(256, 256, (c, w, h) => {
      c.fillStyle = '#b4b1aa';
      c.fillRect(0, 0, w, h);
      c.strokeStyle = 'rgba(55,58,62,0.18)';
      c.lineWidth = 2;
      for (let y = 64; y < h; y += 64) {
        c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
      }
      for (let x = 64; x < w; x += 64) {
        c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke();
      }
      for (let i = 0; i < 420; i++) {
        const px = Math.abs(Math.sin(i * 12.7) * 43758.5) % 1;
        const py = Math.abs(Math.sin(i * 78.2) * 24634.6) % 1;
        c.fillStyle = i % 2 ? 'rgba(255,255,255,0.06)' : 'rgba(30,32,35,0.07)';
        c.fillRect(px * w, py * h, 3, 3);
      }
    });
    if (concTex) {
      concTex.wrapS = concTex.wrapT = THREE.RepeatWrapping;
      concTex.repeat.set(2.5, 2.5);
    }

    // Modest architectural exterior fascia sign: "NORTH LIAISON" (NO neon / NO beacon!)
    const signTex = _makeCanvasTex(512, 128, (c, w, h) => {
      c.fillStyle = '#252c35';
      c.fillRect(0, 0, w, h);
      c.strokeStyle = '#9aa3ab';
      c.lineWidth = 5;
      c.strokeRect(8, 8, w - 16, h - 16);
      // Subtle civic stripe
      c.fillStyle = '#b59d6b';
      c.fillRect(22, 82, w - 44, 3);
      c.fillStyle = '#ebe6da';
      c.font = 'bold 46px Arial, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('NORTH LIAISON', w * 0.5, 48);
      c.fillStyle = '#b8c0c8';
      c.font = 'bold 17px Arial, sans-serif';
      c.fillText('ENFORCER INTAKE  ·  DISTRICT 3', w * 0.5, 102);
    });

    const brickMat = new THREE.MeshStandardMaterial({ map: brickTex, roughness: 0.91, metalness: 0.02 });
    const concMat  = new THREE.MeshStandardMaterial({ map: concTex, roughness: 0.89, metalness: 0.03 });
    const apronMat = new THREE.MeshStandardMaterial({ map: concTex, color: 0xa9a7a1, roughness: 0.92, metalness: 0.02 });
    const trimMat  = new THREE.MeshStandardMaterial({ color: 0x2b323b, roughness: 0.62, metalness: 0.42 });
    const roofMat  = new THREE.MeshStandardMaterial({ color: 0x3b3f44, roughness: 0.93, metalness: 0.04 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x4b6270, emissive: 0x243138, emissiveIntensity: 0.25,
      roughness: 0.18, metalness: 0.35,
    });
    const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.65, metalness: 0.12 });
    _nlMaterials.push(brickMat, concMat, apronMat, trimMat, roofMat, glassMat, signMat);

    // 1. Grounded concrete entry apron meeting Valley Ave west sidewalk cleanly
    const apron = new THREE.Mesh(new THREE.BoxGeometry(ad.w, 0.12, ad.d), apronMat);
    apron.position.set(ap.x, gy + 0.03, ap.z);
    apron.receiveShadow = true;
    apron.name = 'NORTH_LIAISON_APRON';
    officeGroup.add(apron);

    // Concrete curb border along north/south/west apron edges
    const curbMat = new THREE.MeshStandardMaterial({ color: 0x91908a, roughness: 0.94, metalness: 0.02 });
    _nlMaterials.push(curbMat);
    for (const sgn of [-1, 1]) {
      const curbNS = new THREE.Mesh(new THREE.BoxGeometry(ad.w, 0.14, 0.28), curbMat);
      curbNS.position.set(ap.x, gy + 0.08, ap.z + sgn * (ad.d * 0.5 - 0.14));
      curbNS.receiveShadow = true;
      officeGroup.add(curbNS);
    }

    // 2. Foundation concrete plinth + main brick body + precast concrete upper fascia
    const plinthH = 0.42;
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(od.w + 0.28, plinthH + 0.24, od.d + 0.28), concMat);
    plinth.position.set(op.x, gy + plinthH * 0.5 - 0.08, op.z);
    plinth.castShadow = plinth.receiveShadow = true;
    officeGroup.add(plinth);

    const bodyH = od.h - plinthH - 0.88;
    const body = new THREE.Mesh(new THREE.BoxGeometry(od.w, bodyH, od.d), brickMat);
    body.position.set(op.x, gy + plinthH + bodyH * 0.5, op.z);
    body.castShadow = body.receiveShadow = true;
    body.name = 'NORTH_LIAISON_BUILDING_CORE';
    officeGroup.add(body);

    // Upper concrete fascia band & dark steel roof parapet coping
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(od.w + 0.20, 0.88, od.d + 0.20), concMat);
    fascia.position.set(op.x, gy + plinthH + bodyH + 0.44, op.z);
    fascia.castShadow = fascia.receiveShadow = true;
    officeGroup.add(fascia);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(od.w - 0.24, 0.18, od.d - 0.24), roofMat);
    roof.position.set(op.x, gy + od.h - 0.06, op.z);
    roof.receiveShadow = true;
    officeGroup.add(roof);

    const coping = new THREE.Mesh(new THREE.BoxGeometry(od.w + 0.34, 0.14, od.d + 0.34), trimMat);
    coping.position.set(op.x, gy + od.h + 0.07, op.z);
    coping.castShadow = true;
    officeGroup.add(coping);

    // Rooftop HVAC unit (subtle architectural silhouette)
    const hvac = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.82, 2.25), concMat);
    hvac.position.set(op.x - 1.2, gy + od.h + 0.41, op.z - 2.6);
    hvac.castShadow = hvac.receiveShadow = true;
    officeGroup.add(hvac);

    // 3. East-facing Entry Facade (x = op.x + od.w * 0.5 = -11.4, facing Valley Ave)
    const eastX = op.x + od.w * 0.5;

    // Concrete entry step & welcome landing
    const step = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.18, 4.4), concMat);
    step.position.set(eastX + 1.05, gy + 0.12, op.z);
    step.receiveShadow = true;
    officeGroup.add(step);

    // Double glass-and-dark-steel intake entrance doors
    const doorFrame = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.48, 2.35), trimMat);
    doorFrame.position.set(eastX + 0.02, gy + plinthH + 1.22, op.z);
    officeGroup.add(doorFrame);
    for (const sgn of [-1, 1]) {
      const doorGlass = new THREE.Mesh(new THREE.BoxGeometry(0.10, 2.18, 0.94), glassMat);
      doorGlass.position.set(eastX + 0.08, gy + plinthH + 1.20, op.z + sgn * 0.54);
      officeGroup.add(doorGlass);
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 0.04), trimMat);
      handle.position.set(eastX + 0.14, gy + plinthH + 1.08, op.z + sgn * 0.12);
      officeGroup.add(handle);
    }

    // Flanking storefront office windows (north & south of doors)
    for (const zOff of [-4.2, 4.2]) {
      const winFrame = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.72, 3.65), trimMat);
      winFrame.position.set(eastX + 0.02, gy + plinthH + 1.48, op.z + zOff);
      officeGroup.add(winFrame);
      const winPane = new THREE.Mesh(new THREE.BoxGeometry(0.10, 1.48, 3.38), glassMat);
      winPane.position.set(eastX + 0.07, gy + plinthH + 1.48, op.z + zOff);
      officeGroup.add(winPane);
      const sill = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.10, 3.85), concMat);
      sill.position.set(eastX + 0.08, gy + plinthH + 0.58, op.z + zOff);
      officeGroup.add(sill);
    }

    // Side windows on north & south walls
    for (const sgn of [-1, 1]) {
      const sideFrame = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.50, 0.18), trimMat);
      sideFrame.position.set(op.x + 0.6, gy + plinthH + 1.50, op.z + sgn * (od.d * 0.5 + 0.02));
      officeGroup.add(sideFrame);
      const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(2.96, 1.28, 0.10), glassMat);
      sideGlass.position.set(op.x + 0.6, gy + plinthH + 1.50, op.z + sgn * (od.d * 0.5 + 0.06));
      officeGroup.add(sideGlass);
    }

    // Cantilevered dark steel entry awning supported by two slim steel posts (leaves clear space for Recruiter)
    const awning = new THREE.Mesh(new THREE.BoxGeometry(2.35, 0.18, 5.2), trimMat);
    awning.position.set(eastX + 1.15, gy + plinthH + 2.66, op.z);
    awning.castShadow = awning.receiveShadow = true;
    officeGroup.add(awning);
    for (const sgn of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.072, plinthH + 2.55, 8), trimMat);
      post.position.set(eastX + 2.15, gy + (plinthH + 2.55) * 0.5 + 0.06, op.z + sgn * 2.38);
      post.castShadow = true;
      officeGroup.add(post);
    }

    // Modest architectural exterior sign mounted cleanly on the east upper concrete fascia
    const signBoard = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.02, 4.4), signMat);
    signBoard.position.set(eastX + 0.14, gy + od.h - 0.36, op.z);
    signBoard.name = 'NORTH_LIAISON_SIGN';
    officeGroup.add(signBoard);

    // Subtle concrete planter boxes flanking the entry step (no neon, tidy civic look)
    const soilMat = new THREE.MeshStandardMaterial({ color: 0x3a3228, roughness: 0.96 });
    const hedgeMat = new THREE.MeshStandardMaterial({ color: 0x3b4d37, roughness: 0.90, flatShading: true });
    _nlMaterials.push(soilMat, hedgeMat);
    for (const sgn of [-1, 1]) {
      const pBox = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.52, 1.45), concMat);
      pBox.position.set(eastX + 0.56, gy + 0.32, op.z + sgn * 3.15);
      pBox.castShadow = pBox.receiveShadow = true;
      officeGroup.add(pBox);
      const hedge = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.42, 1.24), hedgeMat);
      hedge.position.set(eastX + 0.56, gy + 0.68, op.z + sgn * 3.15);
      hedge.castShadow = true;
      officeGroup.add(hedge);
    }

    // Register story-protected zone (keeps core shell intact while allowing surface damage decals/dust)
    if (typeof registerStoryProtectedZone === 'function') {
      registerStoryProtectedZone({
        id: 'story_north_liaison',
        parcelId: 'NORTH_LIAISON',
        label: 'North Liaison Office',
        x: op.x,
        y: gy + od.h * 0.5,
        z: op.z,
        w: od.w,
        h: od.h + 0.4,
        d: od.d,
        yaw: 0,
      });
    }

    // Static walk-blocking AABB + static Cannon collider for the office building mass
    if (typeof STATIC_AABBS !== 'undefined' && Array.isArray(STATIC_AABBS)) {
      const box = {
        minX: op.x - od.w * 0.5 - 0.2,
        maxX: op.x + od.w * 0.5 + 0.2,
        minY: gy - 0.5,
        maxY: gy + od.h + 0.3,
        minZ: op.z - od.d * 0.5 - 0.2,
        maxZ: op.z + od.d * 0.5 + 0.2,
      };
      STATIC_AABBS.push(box);
      _nlAabbs.push(box);
    }
    const physWorld = (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) ? PHYS_WORLD : ((typeof world !== 'undefined' && world) ? world : null);
    if (physWorld && typeof CANNON !== 'undefined') {
      try {
        const body = new CANNON.Body({ mass: 0 });
        body.addShape(new CANNON.Box(new CANNON.Vec3(od.w * 0.5, od.h * 0.5, od.d * 0.5)));
        body.position.set(op.x, gy + od.h * 0.5, op.z);
        physWorld.addBody(body);
        _nlBodies.push(body);
      } catch (_) {}
    }

    root.add(officeGroup);
  }

  // ---------- 2. Tidy Corporate-HR Recruiter NPC Rig (1-Line GLB Swap + Fallback) ----------
  function _tryAttachRecruiterGlb(npc) {
    if (!npc || npc.glb || typeof charGLBSpawn !== 'function') return;
    try {
      const cfg = NORTH_LIAISON_CFG.recruiterModel;
      const inst = charGLBSpawn(cfg.key, cfg.height || 1.80, cfg.tint || null);
      if (inst && inst.root) {
        npc.glb = inst;
        npc.primRoot.visible = false;
        npc.root.add(inst.root);
      }
    } catch (_) {}
  }

  function _buildRecruiterNpc(root) {
    const cfg = NORTH_LIAISON_CFG.recruiterModel;
    const pos = NORTH_LIAISON_CFG.recruiterPos;
    const gy = _groundY(pos.x, pos.z) + 0.09; // stands flush on concrete entry apron

    const npcRoot = new THREE.Group();
    npcRoot.name = 'NORTH_LIAISON_RECRUITER_NPC';
    npcRoot.position.set(pos.x, gy, pos.z);
    npcRoot.rotation.y = pos.yaw;

    const primRoot = new THREE.Group();
    const skinMat    = new THREE.MeshStandardMaterial({ color: 0xcfa98d, roughness: 0.82, metalness: 0.02 });
    const blazerMat  = new THREE.MeshStandardMaterial({ color: cfg.blazerColor, roughness: 0.80, metalness: 0.05 });
    const shirtMat   = new THREE.MeshStandardMaterial({ color: cfg.shirtColor, roughness: 0.86, metalness: 0.02 });
    const tieMat     = new THREE.MeshStandardMaterial({ color: cfg.tieColor, roughness: 0.72, metalness: 0.06 });
    const pantMat    = new THREE.MeshStandardMaterial({ color: cfg.trouserColor, roughness: 0.86, metalness: 0.04 });
    const shoeMat    = new THREE.MeshStandardMaterial({ color: 0x131518, roughness: 0.55, metalness: 0.14 });
    const hairMat    = new THREE.MeshStandardMaterial({ color: cfg.hairColor, roughness: 0.82, metalness: 0.04 });
    const badgeMat   = new THREE.MeshStandardMaterial({ color: cfg.badgeColor, roughness: 0.32, metalness: 0.78 });
    const folderMat  = new THREE.MeshStandardMaterial({ color: 0xc9b896, roughness: 0.88, metalness: 0.02 });
    const eyeMat     = new THREE.MeshStandardMaterial({ color: 0x1b1e22, roughness: 0.40 });
    _nlMaterials.push(skinMat, blazerMat, shirtMat, tieMat, pantMat, shoeMat, hairMat, badgeMat, folderMat, eyeMat);

    const hScale = (cfg.height || 1.80) / 1.78;
    primRoot.scale.setScalar(hScale);

    // Tailored legs & polished shoes
    for (const sx of [-0.105, 0.105]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.058, 0.82, 8), pantMat);
      leg.position.set(sx, 0.44, 0);
      leg.castShadow = true;
      primRoot.add(leg);
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.085, 0.24), shoeMat);
      shoe.position.set(sx, 0.042, 0.045);
      shoe.castShadow = true;
      primRoot.add(shoe);
    }

    // Structured corporate blazer torso + shirt V-front + tie + lapel badge
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.58, 0.24), blazerMat);
    torso.position.set(0, 1.13, 0);
    torso.castShadow = true;
    primRoot.add(torso);

    const shirtV = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.26, 0.04), shirtMat);
    shirtV.position.set(0, 1.29, 0.112);
    primRoot.add(shirtV);

    const tie = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.28, 0.024), tieMat);
    tie.position.set(0, 1.22, 0.128);
    primRoot.add(tie);

    const badge = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.032, 0.014), badgeMat);
    badge.position.set(0.12, 1.29, 0.125);
    primRoot.add(badge);

    // Arms: right arm relaxed at side, left forearm holding Dan's intake clipboard/folder
    const rArm = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.046, 0.56, 8), blazerMat);
    rArm.position.set(-0.26, 1.10, 0.01);
    rArm.rotation.z = 0.08;
    rArm.castShadow = true;
    primRoot.add(rArm);
    const rHand = new THREE.Mesh(new THREE.SphereGeometry(0.048, 8, 6), skinMat);
    rHand.position.set(-0.28, 0.80, 0.02);
    primRoot.add(rHand);

    const lUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.048, 0.32, 8), blazerMat);
    lUpper.position.set(0.25, 1.22, 0.03);
    lUpper.rotation.z = -0.14;
    lUpper.rotation.x = -0.22;
    lUpper.castShadow = true;
    primRoot.add(lUpper);
    const lFore = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.042, 0.28, 8), blazerMat);
    lFore.position.set(0.22, 1.03, 0.16);
    lFore.rotation.x = -1.18;
    lFore.rotation.z = 0.24;
    primRoot.add(lFore);
    const folder = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.30, 0.022), folderMat);
    folder.position.set(0.14, 1.04, 0.24);
    folder.rotation.set(-0.45, -0.35, 0.12);
    folder.castShadow = true;
    primRoot.add(folder);

    // Head group (allows subtle nod on warm pitch and cool tilt on decline)
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.54, 0);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.066, 0.12, 8), skinMat);
    neck.position.set(0, -0.09, 0);
    headGroup.add(neck);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 12, 10), skinMat);
    head.scale.set(0.95, 1.06, 0.96);
    head.castShadow = true;
    headGroup.add(head);
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.128, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.56), hairMat);
    hair.position.set(0, 0.02, -0.01);
    hair.scale.set(0.98, 1.04, 1.02);
    headGroup.add(hair);
    for (const sx of [-0.042, 0.042]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.012, 6, 6), eyeMat);
      eye.position.set(sx, 0.018, 0.112);
      headGroup.add(eye);
    }
    // Subtle mouth line — turns slightly upward in HR pitch, flattens when declined
    const smileMesh = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.010, 0.010), new THREE.MeshStandardMaterial({ color: 0x7c5044, roughness: 0.8 }));
    _nlMaterials.push(smileMesh.material);
    smileMesh.position.set(0, -0.046, 0.116);
    headGroup.add(smileMesh);

    primRoot.add(headGroup);
    npcRoot.add(primRoot);
    root.add(npcRoot);

    const npc = {
      root: npcRoot,
      primRoot,
      headGroup,
      smileMesh,
      glb: null,
      pos: new THREE.Vector3(pos.x, gy, pos.z),
      baseYaw: pos.yaw,
      curYaw: pos.yaw,
      glbTryT: 0,
      sternAmt: 0,
    };
    _tryAttachRecruiterGlb(npc);
    return npc;
  }

  // ---------- 3. Clean 2-Option Choice Card UI ----------
  function _ensureChoiceCard() {
    if (_choiceEl || typeof document === 'undefined' || !document.body) return _choiceEl;
    const wrap = document.createElement('div');
    wrap.id = 'liaisonChoiceCard';
    wrap.className = 'hidden';
    wrap.innerHTML =
      '<div class="mc-prompt">NORTH LIAISON — ENFORCER INTAKE</div>' +
      '<div class="mc-opts">' +
      '  <button type="button" class="mc-btn" data-choice="consider">' +
      '    <span class="mc-key">1</span>' +
      '    <span class="mc-copy"><b>Consider joining</b><small>"I\'ll think it over. Keep the folder open for now."</small></span>' +
      '  </button>' +
      '  <button type="button" class="mc-btn" data-choice="decline">' +
      '    <span class="mc-key">2</span>' +
      '    <span class="mc-copy"><b>Decline</b><small>"Not interested. I\'m not putting on that uniform."</small></span>' +
      '  </button>' +
      '</div>';
    document.body.appendChild(wrap);
    wrap.querySelectorAll('.mc-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        _selectLiaisonChoice(btn.dataset.choice);
      });
    });
    _choiceEl = wrap;
    return wrap;
  }

  function _openChoiceCard() {
    const el = _ensureChoiceCard();
    _sceneState.choiceOpen = true;
    if (typeof uiModalOpen !== 'undefined') {
      try { uiModalOpen = true; } catch (_) {}
    }
    if (typeof document !== 'undefined') {
      if (document.pointerLockElement && document.exitPointerLock) {
        try { document.exitPointerLock(); } catch (_) {}
      }
      const pause = document.getElementById('pauseOverlay');
      if (pause) pause.style.display = 'none';
    }
    if (el) el.classList.remove('hidden');

    if (!_choiceKeyHandler && typeof window !== 'undefined') {
      _choiceKeyHandler = (e) => {
        if (!_sceneState.choiceOpen) return;
        if (e.code === 'Digit1' || e.code === 'Numpad1') {
          e.preventDefault();
          _selectLiaisonChoice('consider');
        } else if (e.code === 'Digit2' || e.code === 'Numpad2') {
          e.preventDefault();
          _selectLiaisonChoice('decline');
        }
      };
      window.addEventListener('keydown', _choiceKeyHandler);
    }
  }

  function _closeChoiceCard() {
    _sceneState.choiceOpen = false;
    if (_choiceEl) _choiceEl.classList.add('hidden');
    if (_choiceKeyHandler && typeof window !== 'undefined') {
      window.removeEventListener('keydown', _choiceKeyHandler);
      _choiceKeyHandler = null;
    }
    if (typeof uiModalOpen !== 'undefined') {
      try { uiModalOpen = false; } catch (_) {}
    }
  }

  function _selectLiaisonChoice(choice) {
    if (!_sceneState.active || _sceneState.phase !== 'choice') return;
    if (choice !== 'consider' && choice !== 'decline') return;
    _closeChoiceCard();
    if (typeof audioUi === 'function') audioUi();

    _sceneState.choiceMade = choice;
    _sceneState.phase = 'reply';
    _sceneState.t = 0;

    // Immediately record choice & flip visitedNorthLiaison = true to unlock East Forest Mentor!
    const sf = _sharedFlags();
    sf.liaisonChoice = choice;
    sf.visitedNorthLiaison = true;

    const pf = _saveFlagsObj();
    pf.liaisonChoice = choice;
    pf.visitedNorthLiaison = true;
    pf.northLiaisonDone = true;
    _persistNow();

    // Subtle cool posture / smile drop if player declines
    if (_recruiter && choice === 'decline') {
      _recruiter.sternAmt = 1.0;
    }

    const replyLine = (choice === 'consider') ? NL_LINES.reply_consider : NL_LINES.reply_decline;
    _sceneState.lineWait = (replyLine.dur || 6.0) + 1.4;
    _playLine(replyLine, () => {
      if (_sceneState.active && _sceneState.phase === 'reply') {
        _sceneState.phase = 'cam_out';
        _sceneState.t = 0;
        _hideSubtitle();
      }
    });
  }

  // ---------- 4. One-Shot Focused Conversation Lifecycle ----------
  function _startLiaisonEncounter() {
    if (_sceneState.active || !_recruiter || _isCompleted()) return false;

    _stopVoice();
    _sceneState.active = true;
    _sceneState.phase = 'cam_in';
    _sceneState.t = 0;
    _sceneState.lineIdx = 0;
    _sceneState.choiceMade = null;
    _sceneState.choiceOpen = false;
    _sceneState.lines = [NL_LINES.intro_1, NL_LINES.intro_2, NL_LINES.intro_3];

    if (typeof camera !== 'undefined' && camera) {
      _sceneState.savedCamPos.copy(camera.position);
      _sceneState.savedCamQuat.copy(camera.quaternion);
    }
    if (typeof player !== 'undefined' && player && player.vel) {
      player.vel.set(0, 0, 0);
    }

    // Calm medium framing facing the Recruiter under the North Liaison entry awning
    const rp = _recruiter.pos;
    _sceneState.targetCamPos.set(rp.x + 2.55, rp.y + 1.56, rp.z + 0.62);
    _sceneState.targetLookAt.set(rp.x - 0.15, rp.y + 1.44, rp.z - 0.05);
    _recruiter.baseYaw = Math.atan2(_sceneState.targetCamPos.x - rp.x, _sceneState.targetCamPos.z - rp.z);

    if (typeof tk !== 'undefined' && tk && tk.held && typeof releaseHeld === 'function') {
      try { releaseHeld(0); } catch (_) {}
    }
    if (typeof document !== 'undefined') {
      const hud = document.getElementById('hud');
      if (hud) hud.classList.add('cutscene');
    }
    if (typeof uiSetInteract === 'function') uiSetInteract('');
    return true;
  }

  function _finishLiaisonEncounter() {
    _closeChoiceCard();
    _hideSubtitle();
    _sceneState.active = false;
    _sceneState.phase = 'idle';

    // Guarantee unlock flags are set on clean exit
    const sf = _sharedFlags();
    sf.visitedNorthLiaison = true;
    const pf = _saveFlagsObj();
    pf.visitedNorthLiaison = true;
    pf.northLiaisonDone = true;
    _persistNow();

    if (typeof camera !== 'undefined' && camera && typeof player !== 'undefined' && player) {
      const rp = _recruiter ? _recruiter.pos : NORTH_LIAISON_CFG.recruiterPos;
      player.yaw = Math.atan2(-(rp.x - player.pos.x), -(rp.z - player.pos.z));
      player.pitch = -0.02;
      camera.position.set(player.pos.x, player.pos.y + (player.eyeH || 1.68), player.pos.z);
      camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
    }

    if (typeof document !== 'undefined') {
      const hud = document.getElementById('hud');
      if (hud) hud.classList.remove('cutscene');
      const pause = document.getElementById('pauseOverlay');
      if (pause) pause.style.display = 'none';
      if (typeof renderer !== 'undefined' && renderer && renderer.domElement && renderer.domElement.requestPointerLock) {
        try {
          const p = renderer.domElement.requestPointerLock();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      }
    }

    if (typeof uiToast === 'function') {
      uiToast('NORTH LIAISON', _sceneState.choiceMade === 'decline'
        ? 'offer declined — dan will hear about it'
        : 'intake folder left open');
    }
  }

  function _playNextLine() {
    if (!_sceneState.active || _sceneState.phase !== 'dialogue') return;
    if (_sceneState.lineIdx >= _sceneState.lines.length) {
      _sceneState.phase = 'choice';
      _sceneState.t = 0;
      _openChoiceCard();
      return;
    }
    const line = _sceneState.lines[_sceneState.lineIdx];
    _sceneState.lineWait = (line.dur || 5.0) + 1.5;
    _playLine(line, () => {
      if (_sceneState.active && _sceneState.phase === 'dialogue') {
        _sceneState.lineIdx++;
        _playNextLine();
      }
    });
  }

  const _tmpPos = new THREE.Vector3();
  const _tmpMat = new THREE.Matrix4();
  const _tmpQuat = new THREE.Quaternion();
  const _upVec = new THREE.Vector3(0, 1, 0);

  function _updateEncounter(dt, time) {
    if (!_sceneState.active || typeof camera === 'undefined' || !camera) return;
    _sceneState.t += dt;

    _tmpMat.lookAt(_sceneState.targetCamPos, _sceneState.targetLookAt, _upVec);
    _tmpQuat.setFromRotationMatrix(_tmpMat);

    if (_sceneState.phase === 'cam_in') {
      const k = _ease(_sceneState.t / 0.80);
      camera.position.lerpVectors(_sceneState.savedCamPos, _sceneState.targetCamPos, k);
      camera.quaternion.slerpQuaternions(_sceneState.savedCamQuat, _tmpQuat, k);
      if (_sceneState.t >= 0.80) {
        _sceneState.phase = 'dialogue';
        _sceneState.t = 0;
        _sceneState.lineIdx = 0;
        _playNextLine();
      }
      return;
    }

    if (_sceneState.phase === 'dialogue' || _sceneState.phase === 'choice' || _sceneState.phase === 'reply') {
      _tmpPos.copy(_sceneState.targetCamPos);
      _tmpPos.x += Math.sin(time * 0.45) * 0.025;
      _tmpPos.y += Math.sin(time * 0.65) * 0.015;
      camera.position.copy(_tmpPos);
      camera.lookAt(_sceneState.targetLookAt);
    }

    if (_sceneState.phase === 'dialogue') {
      _sceneState.lineWait -= dt;
      if (_sceneState.lineWait <= 0 && !_voiceSpeaking) {
        _sceneState.lineIdx++;
        _playNextLine();
      }
      return;
    }

    if (_sceneState.phase === 'reply') {
      _sceneState.lineWait -= dt;
      if (_sceneState.lineWait <= 0) {
        _sceneState.phase = 'cam_out';
        _sceneState.t = 0;
        _hideSubtitle();
      }
      return;
    }

    if (_sceneState.phase === 'cam_out') {
      const k = _ease(_sceneState.t / 0.72);
      const returnPos = (typeof player !== 'undefined' && player)
        ? new THREE.Vector3(player.pos.x, player.pos.y + (player.eyeH || 1.68), player.pos.z)
        : _sceneState.savedCamPos;
      camera.position.lerpVectors(_sceneState.targetCamPos, returnPos, k);
      camera.quaternion.slerpQuaternions(_tmpQuat, _sceneState.savedCamQuat, k);
      if (_sceneState.t >= 0.72) {
        _finishLiaisonEncounter();
      }
    }
  }

  // ---------- 5. Public Lifecycle, Per-Frame Update & [E] Interaction Hooks ----------
  function disposeNorthLiaison() {
    _stopVoice();
    _closeChoiceCard();
    if (_sceneState.active) {
      _sceneState.active = false;
      _sceneState.phase = 'idle';
      if (typeof document !== 'undefined') {
        const hud = document.getElementById('hud');
        if (hud) hud.classList.remove('cutscene');
      }
    }
    if (_nlRoot && _nlRoot.parent) {
      _nlRoot.parent.remove(_nlRoot);
      _nlRoot.traverse(o => {
        if (o.geometry && typeof o.geometry.dispose === 'function') {
          try { o.geometry.dispose(); } catch (_) {}
        }
      });
    }
    for (let i = 0; i < _nlMaterials.length; i++) { try { _nlMaterials[i].dispose(); } catch (_) {} }
    for (let i = 0; i < _nlTextures.length; i++) { try { _nlTextures[i].dispose(); } catch (_) {} }
    _nlMaterials.length = 0;
    _nlTextures.length = 0;

    if (typeof STATIC_AABBS !== 'undefined' && Array.isArray(STATIC_AABBS) && _nlAabbs.length) {
      for (let i = 0; i < _nlAabbs.length; i++) {
        const idx = STATIC_AABBS.indexOf(_nlAabbs[i]);
        if (idx >= 0) STATIC_AABBS.splice(idx, 1);
      }
    }
    _nlAabbs.length = 0;

    const physWorld = (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) ? PHYS_WORLD : ((typeof world !== 'undefined' && world) ? world : null);
    if (physWorld && _nlBodies.length) {
      for (let i = 0; i < _nlBodies.length; i++) {
        try { physWorld.removeBody(_nlBodies[i]); } catch (_) {}
      }
    }
    _nlBodies.length = 0;

    _nlRoot = null;
    _recruiter = null;
    _nlBuilt = false;
  }

  function initNorthLiaison(parentRoot) {
    if (typeof THREE === 'undefined') return null;
    const host = parentRoot || (typeof scene !== 'undefined' ? scene : null);
    if (!host) return null;
    disposeNorthLiaison();

    // Sync persisted completion back into shared STORY_FLAGS on reload
    const pf = _saveFlagsObj();
    const sf = _sharedFlags();
    if (pf.visitedNorthLiaison || pf.northLiaisonDone) {
      sf.visitedNorthLiaison = true;
      if (pf.liaisonChoice) sf.liaisonChoice = pf.liaisonChoice;
    }

    const nlRoot = new THREE.Group();
    nlRoot.name = 'NORTH_LIAISON_ROOT';

    _buildLiaisonOffice(nlRoot);
    _recruiter = _buildRecruiterNpc(nlRoot);

    if (sf.liaisonChoice === 'decline' && _recruiter) {
      _recruiter.sternAmt = 1.0;
    }

    host.add(nlRoot);
    _nlRoot = nlRoot;
    _nlBuilt = true;
    return nlRoot;
  }

  function updateNorthLiaison(dt, time) {
    if (!_nlBuilt) return;
    const h = Math.min(0.05, Math.max(0, dt || 0));
    const t = time || 0;

    if (_voiceSpeaking) {
      _voiceTimer -= h;
      if (_voiceTimer <= 0) _voiceSpeaking = false;
    }

    // Recruiter idle breathing, lazy GLB attach, and polite turn toward nearby player
    if (_recruiter) {
      if (!_recruiter.glb) {
        _recruiter.glbTryT += h;
        if (_recruiter.glbTryT >= 0.6) {
          _recruiter.glbTryT = 0;
          _tryAttachRecruiterGlb(_recruiter);
        }
      } else if (_recruiter.glb.mixer) {
        _recruiter.glb.mixer.update(h);
      }

      const breathe = Math.sin(t * 1.7 + 0.8) * 0.007;
      _recruiter.root.scale.set(1, 1 + breathe, 1);

      if (typeof player !== 'undefined' && player && player.pos) {
        const dx = player.pos.x - _recruiter.pos.x;
        const dz = player.pos.z - _recruiter.pos.z;
        const dist = Math.hypot(dx, dz);
        let desiredYaw = _recruiter.baseYaw;
        if (dist < 11.5 && dist > 0.25) {
          desiredYaw = Math.atan2(dx, dz);
        }
        let diff = desiredYaw - _recruiter.curYaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        _recruiter.curYaw += diff * Math.min(1, h * 3.2);
        _recruiter.root.rotation.y = _recruiter.curYaw;
      }

      // Subtle HR warmth vs slight cool posture/smile drop on Decline
      if (_recruiter.headGroup) {
        if (_recruiter.sternAmt > 0) {
          _recruiter.headGroup.rotation.x = 0.05 * _recruiter.sternAmt;
          _recruiter.headGroup.rotation.z = -0.04 * _recruiter.sternAmt;
          if (_recruiter.smileMesh) _recruiter.smileMesh.scale.set(0.85, 0.75, 1);
        } else if (_sceneState.active && _sceneState.phase === 'dialogue') {
          _recruiter.headGroup.rotation.x = Math.sin(t * 2.4) * 0.03;
          _recruiter.headGroup.rotation.z = 0;
        }
      }
    }

    if (_sceneState.active) {
      _updateEncounter(h, t);
      return;
    }

    // Proximity walk-up trigger (only while live in free-roam and not yet completed)
    const introActive = (typeof INTRO !== 'undefined' && INTRO && INTRO.active);
    const efActive = (typeof isEastForestCutsceneActive === 'function' && isEastForestCutsceneActive());
    const playerAlive = (typeof player !== 'undefined' && player && !player.dead && player.pos);
    if (introActive || efActive || !playerAlive || !_recruiter || _isCompleted()) return;

    const d = Math.hypot(player.pos.x - _recruiter.pos.x, player.pos.z - _recruiter.pos.z);
    if (d <= NORTH_LIAISON_CFG.autoTriggerRadius) {
      _startLiaisonEncounter();
    }
  }

  function northLiaisonInteractPrompt() {
    if (!_nlBuilt || _sceneState.active || !_recruiter || _isCompleted()) return null;
    if (typeof player === 'undefined' || !player || !player.pos) return null;
    const d = Math.hypot(player.pos.x - _recruiter.pos.x, player.pos.z - _recruiter.pos.z);
    if (d > NORTH_LIAISON_CFG.interactRadius) return null;
    return '[E] Talk to North Liaison';
  }

  function northLiaisonInteract() {
    if (!_nlBuilt || _sceneState.active || !_recruiter || _isCompleted()) return false;
    if (typeof player === 'undefined' || !player || !player.pos) return false;
    const d = Math.hypot(player.pos.x - _recruiter.pos.x, player.pos.z - _recruiter.pos.z);
    if (d > NORTH_LIAISON_CFG.interactRadius) return false;
    return _startLiaisonEncounter();
  }

  function isNorthLiaisonActive() { return !!_sceneState.active; }
  function isNorthLiaisonChoiceOpen() { return !!_sceneState.choiceOpen; }
  function isNorthLiaisonSpeaking() { return !!_voiceSpeaking; }

  function getNorthLiaisonState() {
    const sf = _sharedFlags();
    return {
      built: _nlBuilt,
      officePos: { ...NORTH_LIAISON_CFG.officePos },
      officeDims: { ...NORTH_LIAISON_CFG.officeDims },
      recruiterPos: { ...NORTH_LIAISON_CFG.recruiterPos },
      interactRadius: NORTH_LIAISON_CFG.interactRadius,
      autoTriggerRadius: NORTH_LIAISON_CFG.autoTriggerRadius,
      completed: _isCompleted(),
      active: _sceneState.active,
      phase: _sceneState.phase,
      choiceOpen: _sceneState.choiceOpen,
      liaisonChoice: sf.liaisonChoice || null,
      visitedNorthLiaison: Boolean(sf.visitedNorthLiaison),
      mentorUnlocked: (typeof isMentorUnlocked === 'function') ? isMentorUnlocked() : Boolean(sf.visitedNorthLiaison || sf.heardForestRumor),
      selectLiaisonChoice: _selectLiaisonChoice,
      triggerEncounter: _startLiaisonEncounter,
    };
  }

  // Export cleanly to global scope
  global.NORTH_LIAISON_CFG = NORTH_LIAISON_CFG;
  global.initNorthLiaison = initNorthLiaison;
  global.disposeNorthLiaison = disposeNorthLiaison;
  global.updateNorthLiaison = updateNorthLiaison;
  global.northLiaisonInteractPrompt = northLiaisonInteractPrompt;
  global.northLiaisonInteract = northLiaisonInteract;
  global.isNorthLiaisonActive = isNorthLiaisonActive;
  global.isNorthLiaisonChoiceOpen = isNorthLiaisonChoiceOpen;
  global.isNorthLiaisonSpeaking = isNorthLiaisonSpeaking;
  global.getNorthLiaisonState = getNorthLiaisonState;
  if (typeof globalThis !== 'undefined') {
    globalThis.NORTH_LIAISON_CFG = NORTH_LIAISON_CFG;
    globalThis.initNorthLiaison = initNorthLiaison;
    globalThis.disposeNorthLiaison = disposeNorthLiaison;
    globalThis.updateNorthLiaison = updateNorthLiaison;
    globalThis.northLiaisonInteractPrompt = northLiaisonInteractPrompt;
    globalThis.northLiaisonInteract = northLiaisonInteract;
    globalThis.isNorthLiaisonActive = isNorthLiaisonActive;
    globalThis.isNorthLiaisonChoiceOpen = isNorthLiaisonChoiceOpen;
    globalThis.isNorthLiaisonSpeaking = isNorthLiaisonSpeaking;
    globalThis.getNorthLiaisonState = getNorthLiaisonState;
  }
})(typeof window !== 'undefined' ? window : globalThis);
