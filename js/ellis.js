// ============================================================================
// ellis.js — Act 1 River Town Local: Ellis (Band 1, outside Valley Diner)
//
// Builds:
//   1. Non-overlapping grounded civilian NPC standing casually beside the
//      east corner of Valley Diner's front overhang (x = 7.1, z = 649.1),
//      facing south-southwest toward the Main Street / bridge junction.
//      No glowing beacons. Single config line `ellisModel.key` for GLB swap.
//   2. 2-state voiced dialogue (drop-in `assets/audio/voices/<line_id>.mp3`
//      with `window.speechSynthesis` fallback + shared `#cutsceneSubtitle`):
//        - State A (before North Liaison): subtle local warning about the
//          kid from town taken from down by the bridge; keep head down north.
//        - State B (after North Liaison): reacts to `liaisonChoice`
//          ('consider' vs 'decline') and drops a quiet hook toward the city
//          and east edge of town.
//   3. Sets `window.STORY_FLAGS.metEllis = true` (persisted when available)
//      and prevents accidental instant re-trigger spam on leaving range.
// ============================================================================

(function (global) {
  'use strict';

  // ---------- Central Config (1-Line Model Swap Hook & Non-Overlapping Band 1 Coords) ----------
  const ELLIS_CFG = {
    // 1-line model swap hook — change `key` (in CHAR_GLB) to swap Ellis's rig cleanly
    ellisModel: {
      key: 'casual_man',
      height: 1.79,
      tint: 0x5c6158,         // muted weathered olive-slate tint when GLB attaches
      jacketColor: 0x4b514a,  // worn olive canvas work jacket
      shirtColor: 0x9c968b,   // faded flannel-grey undershirt
      trouserColor: 0x2e3237, // dark faded work denim
      shoeColor: 0x25201c,    // scuffed brown boots
      hairColor: 0x3b332c,    // dark dusty brown hair
      skinColor: 0xc9a385,
    },

    // Beside Valley Diner (TM-01, center 2.0, 643.0, front wall z~646.2, overhang z~648.2,
    // parking stalls z~650.5..656.3). Clear of doors, shrubs, stalls, and Older Neighbor.
    pos: { x: 7.1, z: 649.1, yaw: -0.22 },

    // Interaction & gentle anti-spam walk-up radii (meters)
    interactRadius: 4.8,
    autoTriggerRadius: 2.35,
    rearmRadius: 7.8,
    manualCooldownSec: 2.0,
    autoCooldownSec: 12.0,

    // Shared voice hook pattern (matches js/north_liaison.js & js/east_forest.js)
    voiceBasePath: 'assets/audio/voices/',
    voiceExt: '.mp3',
  };

  // ---------- Grounded 2-State Dialogue Scripts ----------
  const ELLIS_LINES = {
    pre: [
      {
        id: 'ellis_pre_01',
        speaker: 'ELLIS',
        text: "Easy, kid. You're headed north, keep your head down past the strip.",
        speech: { rate: 0.94, pitch: 0.88, volume: 0.95 },
        dur: 3.6,
      },
      {
        id: 'ellis_pre_02',
        speaker: 'ELLIS',
        text: "Things got tight after the enforcers hauled off a kid from town who used to hang out down by the bridge. Nobody's heard a word since.",
        speech: { rate: 0.92, pitch: 0.86, volume: 0.95 },
        dur: 5.8,
      },
      {
        id: 'ellis_pre_03',
        speaker: 'ELLIS',
        text: "Just don't give 'em a reason to remember your face.",
        speech: { rate: 0.93, pitch: 0.87, volume: 0.95 },
        dur: 3.1,
      },
    ],
    postConsider: [
      {
        id: 'ellis_post_consider_01',
        speaker: 'ELLIS',
        text: "Heard you stopped by the liaison office. Dan's been telling folks they're looking out for us.",
        speech: { rate: 0.93, pitch: 0.87, volume: 0.95 },
        dur: 4.4,
      },
      {
        id: 'ellis_post_consider_02',
        speaker: 'ELLIS',
        text: "Don't let the smiles and the benefits talk fool you. That's just paint over how the enforcers really run things up there.",
        speech: { rate: 0.92, pitch: 0.85, volume: 0.95 },
        dur: 5.4,
      },
      {
        id: 'ellis_post_hook_01',
        speaker: 'ELLIS',
        text: "Stay sharp heading toward the city — and keep an eye on the east edge of town. Folks who know the truth don't linger on Main Street.",
        speech: { rate: 0.93, pitch: 0.86, volume: 0.95 },
        dur: 5.6,
      },
    ],
    postDecline: [
      {
        id: 'ellis_post_decline_01',
        speaker: 'ELLIS',
        text: "Good on you for walking out of there. Half the block acts like a steady check fixes everything.",
        speech: { rate: 0.94, pitch: 0.88, volume: 0.95 },
        dur: 4.5,
      },
      {
        id: 'ellis_post_decline_02',
        speaker: 'ELLIS',
        text: "They aren't what Dan thinks they are. Ask around about who went quiet down by the bridge — nobody just leaves town with no word.",
        speech: { rate: 0.92, pitch: 0.86, volume: 0.95 },
        dur: 5.7,
      },
      {
        id: 'ellis_post_hook_01',
        speaker: 'ELLIS',
        text: "Stay sharp heading toward the city — and keep an eye on the east edge of town. Folks who know the truth don't linger on Main Street.",
        speech: { rate: 0.93, pitch: 0.86, volume: 0.95 },
        dur: 5.6,
      },
    ],
  };

  // ---------- Shared Story Flags & Persistence Helpers ----------
  const _fallbackShared = { visitedNorthLiaison: false, heardForestRumor: false, metEllis: false };
  const _fallbackPersist = {};

  function _sharedFlags() {
    if (typeof window !== 'undefined') {
      if (!window.STORY_FLAGS || typeof window.STORY_FLAGS !== 'object') {
        window.STORY_FLAGS = { visitedNorthLiaison: false, heardForestRumor: false, metEllis: false };
      }
      return window.STORY_FLAGS;
    }
    if (typeof globalThis !== 'undefined') {
      if (!globalThis.STORY_FLAGS || typeof globalThis.STORY_FLAGS !== 'object') {
        globalThis.STORY_FLAGS = { visitedNorthLiaison: false, heardForestRumor: false, metEllis: false };
      }
      return globalThis.STORY_FLAGS;
    }
    return _fallbackShared;
  }

  function _saveFlagsObj() {
    if (typeof prog !== 'undefined' && prog) {
      if (!prog.story || typeof prog.story !== 'object') prog.story = { flags: {} };
      if (!prog.story.flags || typeof prog.story.flags !== 'object') prog.story.flags = {};
      return prog.story.flags;
    }
    return _fallbackPersist;
  }

  function _persistNow() {
    if (typeof saveProgress === 'function') {
      try { saveProgress(true); } catch (_) {}
    }
  }

  function _surfaceY(x, z) {
    if (typeof surfaceHeightAt === 'function') {
      const sy = surfaceHeightAt(x, z);
      if (Number.isFinite(sy)) return sy;
    }
    if (typeof heightAt === 'function') {
      const y = heightAt(x, z);
      if (Number.isFinite(y)) return y;
    }
    return 0;
  }

  // ---------- Module State ----------
  let _ellisRoot = null;
  let _ellisNpc = null; // { root, primRoot, glb, pos, baseYaw, curYaw, glbTryT, headGroup }
  let _ellisMaterials = [];
  let _ellisBuilt = false;

  // Voice & dialogue state
  let _voiceAudio = null;
  let _voiceSpeaking = false;
  let _voiceToken = 0;

  const _dlg = {
    active: false,
    lines: [],
    idx: 0,
    stateKey: null,         // 'pre' | 'postConsider' | 'postDecline'
    lineElapsed: 0,
    lineDur: 0,
    manualCd: 0,
    autoCd: 0,
    autoArmed: true,
    heardPre: false,
    heardPost: false,
    lastCompletedState: null,
  };

  // ---------- Shared Subtitle & Voice Playback ----------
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
    if (typeof document === 'undefined') return;
    const el = document.getElementById('cutsceneSubtitle');
    if (el && el.getAttribute('data-speaker') === 'ELLIS') {
      el.classList.remove('show');
    }
  }

  function _stopVoice() {
    _voiceToken++;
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
  }

  function _playLine(line, onEnded) {
    if (!line) { if (onEnded) onEnded(); return; }
    _stopVoice();
    const tok = _voiceToken;
    _showSubtitle(line.speaker || 'ELLIS', line.text || '');

    _voiceSpeaking = true;
    let finished = false;
    const finish = () => {
      if (finished || tok !== _voiceToken) return;
      finished = true;
      _voiceSpeaking = false;
      if (onEnded) onEnded();
    };

    // Route through shared 3D PannerNode voice pipeline when loaded
    if (typeof playSpatialVoice === 'function') {
      const sp = line.speech || {};
      _voiceAudio = playSpatialVoice({
        id: line.id,
        basePath: ELLIS_CFG.voiceBasePath,
        ext: ELLIS_CFG.voiceExt,
        text: line.text,
        pos: () => (_ellisNpc && _ellisNpc.pos ? _ellisNpc.pos : ELLIS_CFG.pos),
        yOffset: 1.55,
        volume: sp.volume != null ? sp.volume : 0.95,
        dur: line.dur || 4.0,
        speech: {
          rate: sp.rate || 0.93,
          pitch: sp.pitch || 0.87,
          volume: sp.volume != null ? sp.volume : 0.95,
          voiceRegex: /male|david|mark|daniel|george|alex|guy|matthew/i,
          voiceHint: 'male',
        },
        onEnded: () => { _voiceAudio = null; finish(); },
      });
      return;
    }

    const isMuted = (typeof muted !== 'undefined' && muted) || (typeof audioMuted !== 'undefined' && audioMuted);
    const url = ELLIS_CFG.voiceBasePath + line.id + ELLIS_CFG.voiceExt;

    const speakFallback = () => {
      if (tok !== _voiceToken) return;
      if (isMuted || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
        setTimeout(finish, Math.max(1000, (line.dur || 3.8) * 1000));
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(line.text);
        const sp = line.speech || {};
        utt.rate = sp.rate || 0.93;
        utt.pitch = sp.pitch || 0.87;
        utt.volume = sp.volume != null ? sp.volume : 0.95;
        const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
        if (voices && voices.length) {
          const en = voices.find(v => /^en/i.test(v.lang) && /male|david|mark|daniel|george|alex|guy|matthew/i.test(v.name)) ||
                     voices.find(v => /^en/i.test(v.lang));
          if (en) utt.voice = en;
        }
        const guard = setTimeout(finish, Math.max(1500, (line.dur || 4.0) * 1000 + 900));
        utt.onend = () => { clearTimeout(guard); finish(); };
        utt.onerror = () => { clearTimeout(guard); finish(); };
        window.speechSynthesis.speak(utt);
      } catch (_) {
        setTimeout(finish, Math.max(1000, (line.dur || 3.8) * 1000));
      }
    };

    if (isMuted || typeof fetch !== 'function' || typeof Audio === 'undefined') {
      speakFallback();
      return;
    }

    fetch(url, { method: 'HEAD' }).then(res => {
      if (tok !== _voiceToken) return;
      if (res && res.ok) {
        const a = new Audio(url);
        a.volume = 0.95;
        _voiceAudio = a;
        const guard = setTimeout(finish, Math.max(1500, (line.dur || 4.0) * 1000 + 2000));
        a.onended = () => { clearTimeout(guard); _voiceAudio = null; finish(); };
        a.onerror = () => { clearTimeout(guard); _voiceAudio = null; speakFallback(); };
        a.play().catch(() => { clearTimeout(guard); _voiceAudio = null; speakFallback(); });
      } else {
        speakFallback();
      }
    }).catch(() => speakFallback());
  }

  // ---------- Dialogue Selection & Progression ----------
  function _currentDialogueKey() {
    const sf = _sharedFlags();
    const pf = _saveFlagsObj();
    const visitedLiaison = Boolean(sf.visitedNorthLiaison || pf.visitedNorthLiaison || pf.northLiaisonDone);
    if (!visitedLiaison) return 'pre';
    const choice = sf.liaisonChoice || pf.liaisonChoice || 'decline';
    return choice === 'consider' ? 'postConsider' : 'postDecline';
  }

  function _markEllisMet() {
    const sf = _sharedFlags();
    const pf = _saveFlagsObj();
    sf.metEllis = true;
    pf.metEllis = true;
    _persistNow();
  }

  function _finishDialogue() {
    _dlg.active = false;
    _dlg.lastCompletedState = _dlg.stateKey;
    if (_dlg.stateKey === 'pre') _dlg.heardPre = true;
    else _dlg.heardPost = true;
    _dlg.manualCd = ELLIS_CFG.manualCooldownSec;
    _dlg.autoCd = ELLIS_CFG.autoCooldownSec;
    _dlg.autoArmed = false; // Must step outside rearmRadius before auto-triggering again
    _markEllisMet();
    _hideSubtitle();
  }

  function _playNextLine() {
    if (!_dlg.active) return;
    if (_dlg.idx >= _dlg.lines.length) {
      _finishDialogue();
      return;
    }
    const line = _dlg.lines[_dlg.idx];
    _dlg.lineElapsed = 0;
    _dlg.lineDur = (line.dur || 4.0) + 0.55;
    _dlg.idx++;
    _playLine(line, () => {
      if (!_dlg.active) return;
      _playNextLine();
    });
  }

  function startEllisDialogue(opts) {
    if (!_ellisBuilt || !_ellisNpc || _dlg.active) return false;
    if (typeof player === 'undefined' || !player || player.dead) return false;
    const isAuto = opts && opts.auto;
    if (isAuto) {
      if (!_dlg.autoArmed || _dlg.autoCd > 0) return false;
    } else {
      if (_dlg.manualCd > 0) return false;
    }

    const key = _currentDialogueKey();
    if (isAuto) {
      // Do not auto-repeat the exact same state once already heard
      if (key === 'pre' && _dlg.heardPre) return false;
      if (key !== 'pre' && _dlg.heardPost) return false;
    }

    _dlg.active = true;
    _dlg.stateKey = key;
    _dlg.lines = ELLIS_LINES[key].slice();
    _dlg.idx = 0;
    _dlg.autoArmed = false;
    _markEllisMet(); // Set flag immediately upon engaging Ellis in conversation
    _playNextLine();
    return true;
  }

  function _cancelDialogue() {
    if (!_dlg.active) return;
    _stopVoice();
    _hideSubtitle();
    _dlg.active = false;
    _dlg.manualCd = ELLIS_CFG.manualCooldownSec;
    _dlg.autoCd = ELLIS_CFG.autoCooldownSec;
    _dlg.autoArmed = false;
  }

  // ---------- Civilian NPC Rig (1-Line GLB Swap + Grounded Procedural Fallback) ----------
  function _tryAttachEllisGlb(npc) {
    if (!npc || npc.glb || typeof charGLBSpawn !== 'function') return;
    try {
      const cfg = ELLIS_CFG.ellisModel;
      const inst = charGLBSpawn(cfg.key, cfg.height || 1.79, cfg.tint || null);
      if (inst && inst.root) {
        npc.glb = inst;
        npc.primRoot.visible = false;
        npc.root.add(inst.root);
      }
    } catch (_) {}
  }

  function _buildEllisNpc(root) {
    const cfg = ELLIS_CFG.ellisModel;
    const pos = ELLIS_CFG.pos;
    const gy = _surfaceY(pos.x, pos.z);

    const npcRoot = new THREE.Group();
    npcRoot.name = 'ELLIS_NPC';
    npcRoot.position.set(pos.x, gy, pos.z);
    npcRoot.rotation.y = pos.yaw;

    const primRoot = new THREE.Group();
    const skinMat   = new THREE.MeshStandardMaterial({ color: cfg.skinColor, roughness: 0.84, metalness: 0.02 });
    const jacketMat = new THREE.MeshStandardMaterial({ color: cfg.jacketColor, roughness: 0.90, metalness: 0.02 });
    const shirtMat  = new THREE.MeshStandardMaterial({ color: cfg.shirtColor, roughness: 0.92, metalness: 0.01 });
    const pantMat   = new THREE.MeshStandardMaterial({ color: cfg.trouserColor, roughness: 0.89, metalness: 0.02 });
    const shoeMat   = new THREE.MeshStandardMaterial({ color: cfg.shoeColor, roughness: 0.82, metalness: 0.05 });
    const hairMat   = new THREE.MeshStandardMaterial({ color: cfg.hairColor, roughness: 0.86, metalness: 0.02 });
    const eyeMat    = new THREE.MeshStandardMaterial({ color: 0x1e2022, roughness: 0.45 });
    _ellisMaterials.push(skinMat, jacketMat, shirtMat, pantMat, shoeMat, hairMat, eyeMat);

    const hScale = (cfg.height || 1.79) / 1.78;
    primRoot.scale.setScalar(hScale);

    // Legs & scuffed work boots
    for (const sx of [-0.105, 0.105]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.074, 0.060, 0.82, 8), pantMat);
      leg.position.set(sx, 0.44, 0);
      leg.castShadow = true;
      primRoot.add(leg);
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.09, 0.245), shoeMat);
      shoe.position.set(sx, 0.045, 0.045);
      shoe.castShadow = true;
      primRoot.add(shoe);
    }

    // Muted canvas work jacket + faded undershirt V-panel
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.58, 0.25), jacketMat);
    torso.position.set(0, 1.13, 0);
    torso.castShadow = true;
    primRoot.add(torso);

    const shirt = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.46, 0.03), shirtMat);
    shirt.position.set(0, 1.17, 0.118);
    primRoot.add(shirt);

    // Relaxed arms (hands resting low near jacket pockets)
    for (const sgn of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.048, 0.56, 8), jacketMat);
      arm.position.set(sgn * 0.265, 1.09, 0.02);
      arm.rotation.z = -sgn * 0.10;
      arm.rotation.x = -0.06;
      arm.castShadow = true;
      primRoot.add(arm);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.047, 8, 6), skinMat);
      hand.position.set(sgn * 0.29, 0.80, 0.04);
      primRoot.add(hand);
    }

    // Head group
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.54, 0);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.059, 0.067, 0.12, 8), skinMat);
    neck.position.set(0, -0.09, 0);
    headGroup.add(neck);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 12, 10), skinMat);
    head.scale.set(0.96, 1.06, 0.96);
    head.castShadow = true;
    headGroup.add(head);
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.129, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
    hair.position.set(0, 0.022, -0.012);
    hair.scale.set(0.99, 1.05, 1.03);
    headGroup.add(hair);
    for (const sx of [-0.042, 0.042]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.012, 6, 6), eyeMat);
      eye.position.set(sx, 0.018, 0.112);
      headGroup.add(eye);
    }
    primRoot.add(headGroup);

    npcRoot.add(primRoot);
    root.add(npcRoot);

    const npc = {
      root: npcRoot,
      primRoot,
      glb: null,
      pos: { x: pos.x, y: gy, z: pos.z },
      baseYaw: pos.yaw,
      curYaw: pos.yaw,
      glbTryT: 0,
      headGroup,
    };
    _tryAttachEllisGlb(npc);
    return npc;
  }

  // ---------- Lifecycle ----------
  function disposeEllis() {
    _stopVoice();
    _hideSubtitle();
    _dlg.active = false;
    if (_ellisRoot && _ellisRoot.parent) {
      _ellisRoot.parent.remove(_ellisRoot);
      _ellisRoot.traverse(o => {
        if (o.geometry && typeof o.geometry.dispose === 'function') {
          try { o.geometry.dispose(); } catch (_) {}
        }
      });
    }
    for (let i = 0; i < _ellisMaterials.length; i++) {
      try { _ellisMaterials[i].dispose(); } catch (_) {}
    }
    _ellisMaterials.length = 0;
    _ellisRoot = null;
    _ellisNpc = null;
    _ellisBuilt = false;
  }

  function initEllis(parentRoot) {
    if (typeof THREE === 'undefined') return null;
    const host = parentRoot || (typeof scene !== 'undefined' ? scene : null);
    if (!host) return null;
    disposeEllis();

    // Sync persisted metEllis flag into shared STORY_FLAGS on reload
    const sf = _sharedFlags();
    const pf = _saveFlagsObj();
    if (pf.metEllis) sf.metEllis = true;
    else if (typeof sf.metEllis !== 'boolean') sf.metEllis = false;

    const root = new THREE.Group();
    root.name = 'ELLIS_RIVER_TOWN_ROOT';
    _ellisNpc = _buildEllisNpc(root);

    host.add(root);
    _ellisRoot = root;
    _ellisBuilt = true;
    return root;
  }

  function updateEllis(dt, time) {
    if (!_ellisBuilt || !_ellisNpc) return;
    const h = Math.min(0.05, Math.max(0, dt || 0));
    const t = time || 0;

    if (_dlg.manualCd > 0) _dlg.manualCd = Math.max(0, _dlg.manualCd - h);
    if (_dlg.autoCd > 0) _dlg.autoCd = Math.max(0, _dlg.autoCd - h);

    // Lazy GLB attach & subtle breathing idle
    if (!_ellisNpc.glb) {
      _ellisNpc.glbTryT += h;
      if (_ellisNpc.glbTryT >= 0.6) {
        _ellisNpc.glbTryT = 0;
        _tryAttachEllisGlb(_ellisNpc);
      }
    } else if (_ellisNpc.glb.mixer) {
      _ellisNpc.glb.mixer.update(h);
    }

    const breathe = Math.sin(t * 1.55 + 1.4) * 0.006;
    _ellisNpc.root.scale.set(1, 1 + breathe, 1);

    const playerAlive = (typeof player !== 'undefined' && player && !player.dead && player.pos);
    let dist = Infinity;
    if (playerAlive) {
      const dx = player.pos.x - _ellisNpc.pos.x;
      const dz = player.pos.z - _ellisNpc.pos.z;
      dist = Math.hypot(dx, dz);

      let desiredYaw = _ellisNpc.baseYaw;
      if (dist < 10.5 && dist > 0.25) {
        desiredYaw = Math.atan2(dx, dz);
      }
      let diff = desiredYaw - _ellisNpc.curYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      _ellisNpc.curYaw += diff * Math.min(1, h * 3.0);
      _ellisNpc.root.rotation.y = _ellisNpc.curYaw;
    }

    if (_ellisNpc.headGroup) {
      if (_dlg.active) {
        _ellisNpc.headGroup.rotation.x = Math.sin(t * 2.1) * 0.025;
      } else {
        // Subtle watchful look left/right toward road & bridge
        _ellisNpc.headGroup.rotation.x = 0;
        _ellisNpc.headGroup.rotation.y = Math.sin(t * 0.42) * 0.14;
      }
    }

    // Active conversation watchdog (cancels cleanly if player walks far away)
    if (_dlg.active) {
      if (!playerAlive || dist > 11.5) {
        _cancelDialogue();
        return;
      }
      if (_voiceSpeaking) {
        _dlg.lineElapsed += h;
        if (_dlg.lineElapsed > _dlg.lineDur + 2.5) {
          _stopVoice();
          _playNextLine();
        }
      }
      return;
    }

    // Rearm auto-trigger only once player leaves rearmRadius (prevents instant spam)
    if (!_dlg.autoArmed && dist > ELLIS_CFG.rearmRadius) {
      _dlg.autoArmed = true;
    }

    // Optional gentle walk-up trigger (blocked during intro or other active story beats)
    const introActive = (typeof INTRO !== 'undefined' && INTRO && INTRO.active);
    const efActive = (typeof isEastForestCutsceneActive === 'function' && isEastForestCutsceneActive());
    const nlActive = (typeof isNorthLiaisonActive === 'function' && isNorthLiaisonActive());
    if (introActive || efActive || nlActive || !playerAlive) return;

    if (dist <= ELLIS_CFG.autoTriggerRadius && _dlg.autoArmed && _dlg.autoCd <= 0) {
      startEllisDialogue({ auto: true });
    }
  }

  function ellisInteractPrompt() {
    if (!_ellisBuilt || !_ellisNpc || _dlg.active) return null;
    if (typeof player === 'undefined' || !player || player.dead || !player.pos) return null;
    const d = Math.hypot(player.pos.x - _ellisNpc.pos.x, player.pos.z - _ellisNpc.pos.z);
    if (d > ELLIS_CFG.interactRadius) return null;
    return '[E] Talk to Ellis';
  }

  function ellisInteract() {
    if (!_ellisBuilt || !_ellisNpc || _dlg.active) return false;
    if (typeof player === 'undefined' || !player || player.dead || !player.pos) return false;
    const d = Math.hypot(player.pos.x - _ellisNpc.pos.x, player.pos.z - _ellisNpc.pos.z);
    if (d > ELLIS_CFG.interactRadius) return false;
    return startEllisDialogue({ auto: false });
  }

  function isEllisSpeaking() {
    return !!_dlg.active;
  }

  function getEllisState() {
    const sf = _sharedFlags();
    return {
      built: _ellisBuilt,
      pos: { ...ELLIS_CFG.pos },
      modelKey: ELLIS_CFG.ellisModel.key,
      interactRadius: ELLIS_CFG.interactRadius,
      autoTriggerRadius: ELLIS_CFG.autoTriggerRadius,
      rearmRadius: ELLIS_CFG.rearmRadius,
      active: _dlg.active,
      stateKey: _dlg.active ? _dlg.stateKey : _currentDialogueKey(),
      metEllis: Boolean(sf.metEllis),
      visitedNorthLiaison: Boolean(sf.visitedNorthLiaison),
      liaisonChoice: sf.liaisonChoice || null,
      heardPre: _dlg.heardPre,
      heardPost: _dlg.heardPost,
      autoArmed: _dlg.autoArmed,
      manualCd: _dlg.manualCd,
      autoCd: _dlg.autoCd,
    };
  }

  // Export cleanly to global scope
  global.ELLIS_CFG = ELLIS_CFG;
  global.initEllis = initEllis;
  global.disposeEllis = disposeEllis;
  global.updateEllis = updateEllis;
  global.ellisInteractPrompt = ellisInteractPrompt;
  global.ellisInteract = ellisInteract;
  global.startEllisDialogue = startEllisDialogue;
  global.isEllisSpeaking = isEllisSpeaking;
  global.getEllisState = getEllisState;
  if (typeof globalThis !== 'undefined') {
    globalThis.ELLIS_CFG = ELLIS_CFG;
    globalThis.initEllis = initEllis;
    globalThis.disposeEllis = disposeEllis;
    globalThis.updateEllis = updateEllis;
    globalThis.ellisInteractPrompt = ellisInteractPrompt;
    globalThis.ellisInteract = ellisInteract;
    globalThis.startEllisDialogue = startEllisDialogue;
    globalThis.isEllisSpeaking = isEllisSpeaking;
    globalThis.getEllisState = getEllisState;
  }
})(typeof window !== 'undefined' ? window : globalThis);
