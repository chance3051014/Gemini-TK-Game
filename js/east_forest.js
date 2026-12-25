// ============================================================================
// east_forest.js — East Forest Expansion, Older Neighbor Hat Task, and
//                  First TK Hideout Mentor Reveal (PSION)
//
// Builds:
//   1. Winding dirt/gravel forest trail past the rounded east street end
//      (x = 148..224, z = 282..318) and a standalone dense pine forest
//      (thick multi-tier pines, undergrowth, mossy rocks, fallen logs,
//      and a dense pine sightline screen hiding the camp from the edge).
//   2. Optional Older Neighbor NPC on the east sidewalk near post-intro spawn
//      (x = 6.9, z = 326.8) with voice + subtitle hook, optional callout,
//      and in-world (non-cutscene) hat return beat + XP bump.
//   3. Hero pine tree (x = 175.8, z = 307.6) with a non-colliding worn brown
//      wide-brim hat (pale crown band, single brass pin, no feather) perched
//      on an outer sky-framed branch; live first-person TK grab + pull glide.
//   4. Quiet pause + abrupt voiced "Hey." (no subtitle/UI until walking up).
//   5. Concealed Mentor camp behind the pine bend (x = 218.5, z = 285.8):
//      NO campfire smoke, single dim hooded lantern tucked in pine cover,
//      two balanced river-stone cairns,
//      weathered tarp lean-to, crate/bench, flat boulder with balanced stones.
//   6. Calm Mentor reveal cutscene (one-shot): silent floating river stone
//      with dust/pebble trickle + low TK hum (NO arm-raise animation),
//      voiced dialogue, and a 2-option Dan choice card (Tell him vs Lie/dodge).
// ============================================================================

(function () {
  'use strict';

  // ---------- Clean Central Config (including 1-line GLB model swap hooks) ----------
  const EAST_FOREST_CFG = {
    // Model config entries — swap `key` (in CHAR_GLB) or `url` to replace rigs cleanly
    neighborModel: {
      key: 'casual_man',
      height: 1.72,
      tint: 0x9b8e7e,        // muted warm cardigan / weathered town clothes
      hairColor: 0xc2c4c6,   // silver-grey hair
      jacketColor: 0x6d5c4d,
      trouserColor: 0x3b3d42,
    },
    mentorModel: {
      key: 'casual_man',
      height: 1.83,
      tint: 0x5c6457,        // weathered olive/charcoal outdoor jacket & dark trousers
      jacketColor: 0x3e473b,
      trouserColor: 0x26292c,
      beanieColor: 0x2a2d30, // dark knit beanie (or grey-silver hair rim underneath)
      hairColor: 0xa6aaad,
    },

    // Key world coordinates (shifted by exact +350 m with southern river-town; Y resolved from terrain/surface at build time)
    neighborPos: { x: 6.9, z: 676.8, yaw: -2.42 },       // east gateway sidewalk, ~7.6m ahead-right from spawn (0, 680)
    neighborEastPos: { x: 19.8, z: 673.0, yaw: 1.466 },   // post-Liaison spot east along south Main St sidewalk, facing east pines
    neighborRelocateDist: 100.0,                          // off-screen distance (m) before quietly relocating neighbor
    neighborRumorCalloutRadius: 16.0,                     // natural earshot radius (m) for post-Liaison callout
    hatTreePos:  { x: 193.5, z: 713.2 },                  // scenic dry SE Lake Overlook right above north shore
    hatPerchPos: { x: 191.2, yOff: 4.38, z: 715.6 },      // outer sky-framed branch pointing toward lake clearing
    overlookBenchPos:  { x: 188.6, z: 716.6, yaw: 0.18 }, // weathered park bench facing SSE across East Lake
    overlookBucketPos: { x: 190.2, z: 716.9, yaw: -0.62 },// overturned fishing bucket moved from bridge
    overlookSignPos:   { x: 184.4, z: 711.6, yaw: -0.45 },// "NO LOITERING" sign moved from bridge
    campPos:     { x: 218.0, z: 662.0 },                  // tucked deep off-trail NE inside dense pines
    mentorPos:   { x: 218.6, z: 661.6, yaw: -2.35 },      // standing calmly facing SW toward the narrow pine gap
    boulderPos:  { x: 217.4, z: 662.3 },                  // flat mossy boulder holding the floating river stone
    lanternPos:  { x: 219.25, yOff: 0.44, z: 660.95 },    // dim hooded lantern casting a faint sliver when unlocked
    gapCairnPos: { x: 197.5, z: 676.0 },                  // single subtle river-stone cairn marking the off-trail gap
    mentorTriggerRadius: 4.5,                             // tightened clearing radius (m) for "Hey." & reveal

    // Curved completely dry dirt trail: leaves River Town rounded nose (x=151.8, z=665),
    // curves gently SE through dry East Forest straight to the Hat Tree & Scenic Lake Overlook,
    // never crossing water and never passing through the Mentor camp.
    trailPts: [
      { x: 151.8, z: 665.0, hw: 3.10 },
      { x: 159.5, z: 666.8, hw: 2.60 },
      { x: 167.2, z: 671.5, hw: 2.30 },
      { x: 173.8, z: 679.2, hw: 2.15 },
      { x: 178.8, z: 688.8, hw: 2.10 },
      { x: 182.6, z: 699.0, hw: 2.25 },
      { x: 186.0, z: 707.8, hw: 2.65 }, // opens into dry scenic lake overlook clearing
      { x: 189.2, z: 713.6, hw: 3.25 }, // overlook apron facing south/southeast across East Lake
      { x: 194.8, z: 715.2, hw: 2.55 },
      { x: 200.5, z: 714.6, hw: 1.50 },
      { x: 205.5, z: 712.8, hw: 0.65 }, // tapers gently into lakeside grass/moss
    ],

    // Voice asset hook (matches js/intro.js: assets/audio/voices/<id>.mp3 + speechSynthesis fallback)
    voiceBasePath: 'assets/audio/voices/',
    voiceExt: '.mp3',
  };

  // ---------- Voice Line Scripts ----------
  const EF_LINES = {
    neighbor_callout: {
      id: 'neighbor_callout_01',
      speaker: 'OLDER NEIGHBOR',
      text: "Hey — excuse me! Wind took my brown hat right past the end of the street to the right, into those pines. Caught on a high branch — too high for my knees.",
      speech: { rate: 0.94, pitch: 0.86, volume: 0.95 },
      dur: 6.4,
    },
    neighbor_remind: {
      id: 'neighbor_remind_01',
      speaker: 'OLDER NEIGHBOR',
      text: "Just follow this street east to the right, past where the pavement ends. My brown hat's caught up on a pine branch near the trail.",
      speech: { rate: 0.94, pitch: 0.86, volume: 0.95 },
      dur: 5.2,
    },
    neighbor_thanks: {
      id: 'neighbor_thanks_01',
      speaker: 'OLDER NEIGHBOR',
      text: "Well I'll be— didn't even get a scratch on the brim. Thank you, kid. Keep your head down out here, alright?",
      speech: { rate: 0.96, pitch: 0.90, volume: 0.95 },
      dur: 5.0,
    },
    neighbor_rumor_callout: {
      id: 'neighbor_rumor_callout_01',
      speaker: 'OLDER NEIGHBOR',
      text: "Hey! Come here one more time.",
      speech: { rate: 0.95, pitch: 0.87, volume: 0.96 },
      dur: 2.8,
    },
    neighbor_rumor: {
      id: 'neighbor_rumor_01',
      speaker: 'OLDER NEIGHBOR',
      text: "Listen — a little while ago I saw someone slip right past the dead end into those east pines, same way my hat blew off. Definitely wasn't one of the locals. Figured you ought to know.",
      speech: { rate: 0.93, pitch: 0.85, volume: 0.95 },
      dur: 7.4,
    },
    // Abrupt mentor callout — NO subtitle text shown on screen until walking up!
    mentor_hey: {
      id: 'mentor_hey',
      speaker: '',
      text: 'Hey.',
      noSubtitle: true,
      speech: { rate: 0.88, pitch: 0.72, volume: 0.96 },
      dur: 1.1,
    },
    mentor_intro_1: {
      id: 'mentor_reveal_01',
      speaker: 'STRANGER IN THE PINES',
      text: "Quiet out here, isn't it. Most people don't pull a hat off a twelve-foot pine branch without climbing.",
      speech: { rate: 0.91, pitch: 0.78, volume: 0.95 },
      dur: 5.0,
    },
    mentor_intro_1_nohat: {
      id: 'mentor_reveal_01b',
      speaker: 'STRANGER IN THE PINES',
      text: "Quiet out here, isn't it. Not many people find this bend without looking for something they shouldn't.",
      speech: { rate: 0.91, pitch: 0.78, volume: 0.95 },
      dur: 4.9,
    },
    mentor_intro_2: {
      id: 'mentor_reveal_02',
      speaker: 'STRANGER IN THE PINES',
      text: "Keep your voice low. No fires, no smoke — patrols sweep the bridge road twice a day.",
      speech: { rate: 0.90, pitch: 0.76, volume: 0.95 },
      dur: 4.5,
    },
    mentor_intro_3: {
      id: 'mentor_reveal_03',
      speaker: 'STRANGER IN THE PINES',
      text: "I saw you cross over with an enforcer. White kit, visor up. Who is he to you?",
      speech: { rate: 0.89, pitch: 0.75, volume: 0.95 },
      dur: 4.6,
    },
    mentor_reply_told: {
      id: 'mentor_reply_told_01',
      speaker: 'STRANGER IN THE PINES',
      text: "Dan. Don't trust him. Doesn't matter who he was before the suit — my friend was an enforcer too, right up until the badge mattered more than my name. Come back when you're ready to learn real control.",
      speech: { rate: 0.88, pitch: 0.72, volume: 0.96 },
      dur: 8.6,
    },
    mentor_reply_dodged: {
      id: 'mentor_reply_dodged_01',
      speaker: 'STRANGER IN THE PINES',
      text: "Smart. Keep your cards close out here — I won't pry. You've got the spark, just no grip on it yet. Whenever you want to learn how to use it without lighting up every scanner in town, you know where the trail ends.",
      speech: { rate: 0.90, pitch: 0.76, volume: 0.95 },
      dur: 8.8,
    },
  };

  // ---------- Persistent Lightweight Story Flags ----------
  function _efFlags() {
    if (typeof prog !== 'undefined' && prog) {
      if (!prog.story || typeof prog.story !== 'object') {
        prog.story = { flags: {} };
      }
      if (!prog.story.flags || typeof prog.story.flags !== 'object') {
        prog.story.flags = {};
      }
      return prog.story.flags;
    }
    return _fallbackFlags;
  }
  const _fallbackFlags = {};

  function _saveFlags() {
    if (typeof saveProgress === 'function') {
      try { saveProgress(true); } catch (_) {}
    }
  }

  // ---------- Module State ----------
  let _efRoot = null;
  let _efMaterials = [];
  let _efTextures = [];
  let _efCtx = null;
  let _efBuilt = false;

  // Dynamic entities & animation handles
  let _neighbor = null;     // { root, primRoot, glb, hatOnHead, pos, baseYaw, glbRetried }
  let _mentor = null;       // { root, primRoot, glb, pos, baseYaw, glbRetried, tenseAmt }
  let _hat = null;          // { group, hitMesh, perchPos, pos, state:'perched'|'held'|'gliding'|'collected', glideT, glideFrom, glideCtrl, holdT, baseRot }
  let _lanternLight = null;
  let _lanternCore = null;
  let _proofStone = null;   // { mesh, basePos, dustPoints, dustPos, dustVel, dustLife, active, phaseT, humLevel }

  // Narrative beat state
  let _neighborCalloutArmedT = 0;
  let _neighborCalloutDone = false;
  let _neighborRemindCd = 0;
  let _neighborRelocated = false;
  let _neighborRumorCalloutDone = false;
  let _neighborRumorDone = false;
  let _mentorHeyTimer = -1;     // >0 counts down 1.45s quiet pause once inside unlocked clearing bend
  let _mentorHeyPostDelay = 0;  // brief beat after spoken "Hey." before cutscene camera glides in
  let _mentorHeyPlayed = false;

  function _hasVisitedNorthLiaison() {
    if (typeof window !== 'undefined' && window.STORY_FLAGS && window.STORY_FLAGS.visitedNorthLiaison) {
      return true;
    }
    const f = _efFlags();
    return Boolean(f.visitedNorthLiaison || f.northLiaisonDone);
  }

  function _hasHeardForestRumor() {
    if (typeof window !== 'undefined' && window.STORY_FLAGS && window.STORY_FLAGS.heardForestRumor) {
      return true;
    }
    return Boolean(_efFlags().heardForestRumor);
  }

  function _isMentorUnlocked() {
    if (typeof window !== 'undefined' && typeof window.isMentorUnlocked === 'function') {
      return Boolean(window.isMentorUnlocked());
    }
    if (typeof window !== 'undefined' && window.STORY_FLAGS) {
      return Boolean(window.STORY_FLAGS.visitedNorthLiaison || window.STORY_FLAGS.heardForestRumor);
    }
    return false;
  }

  function _neighborLivePos() {
    if (!_neighbor) return null;
    if (_neighbor.root && _neighbor.root.position) return _neighbor.root.position;
    return _neighbor.pos || null;
  }

  function _isNeighborRumorReady(flags) {
    const f = flags || _efFlags();
    return Boolean(
      _hasVisitedNorthLiaison() &&
      !f.mentorRevealed &&
      !_neighborRumorDone &&
      !_hasHeardForestRumor()
    );
  }

  function _syncMentorAvailability(t) {
    const unlocked = _isMentorUnlocked();
    if (_mentor && _mentor.root) {
      _mentor.root.visible = unlocked;
    }
    if (_lanternLight) {
      _lanternLight.visible = unlocked;
      if (unlocked) {
        const flk = 1.0 + Math.sin(t * 4.2) * 0.045 + Math.sin(t * 9.7) * 0.025;
        _lanternLight.intensity = 1.38 * flk;
        if (_lanternCore && _lanternCore.material) {
          if (_lanternCore.material.color && _lanternCore.material.color.setHex) {
            _lanternCore.material.color.setHex(0xffe0a8);
          }
          _lanternCore.material.emissiveIntensity = 1.45 * flk;
        }
      } else {
        _lanternLight.intensity = 0;
        if (_lanternCore && _lanternCore.material) {
          if (_lanternCore.material.color && _lanternCore.material.color.setHex) {
            _lanternCore.material.color.setHex(0x464844);
          }
          _lanternCore.material.emissiveIntensity = 0;
        }
      }
    }
    if (!unlocked) {
      _mentorHeyTimer = -1;
      _mentorHeyPostDelay = 0;
    }
    return unlocked;
  }

  // Active voice / subtitle playback state
  let _voiceAudio = null;
  let _voiceSpeaking = false;
  let _voiceTimer = 0;
  let _subtitleHoldTimer = 0;
  let _subtitleActive = false;

  // Mentor reveal cutscene state (strictly one-shot)
  const _cutscene = {
    active: false,
    phase: 'idle', // 'cam_in' | 'proof' | 'dialogue' | 'choice' | 'reply' | 'cam_out'
    t: 0,
    lineIdx: 0,
    lines: [],
    lineWait: 0,
    choiceMade: null, // 'told' | 'dodged'
    savedCamPos: new THREE.Vector3(),
    savedCamQuat: new THREE.Quaternion(),
    savedYaw: 0,
    savedPitch: 0,
    targetCamPos: new THREE.Vector3(),
    targetLookAt: new THREE.Vector3(),
    choiceOpen: false,
  };

  let _choiceEl = null;
  let _choiceKeyHandler = null;

  // ---------- Utility Helpers ----------
  function _ss(e0, e1, x) {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  }
  function _ease(t) {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  }
  function _makeRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function _groundY(x, z) {
    if (_efCtx && typeof _efCtx.groundY === 'function') return _efCtx.groundY(x, z);
    const th = (typeof heightAt === 'function') ? heightAt(x, z) : 0;
    const sy = (typeof southRiverSurfaceY === 'function') ? southRiverSurfaceY(x, z) : null;
    return (sy !== null && sy > th) ? sy : th;
  }
  function _terrainY(x, z) {
    return (typeof heightAt === 'function') ? heightAt(x, z) : 0;
  }

  // Distance from point (x, z) to the winding east forest trail polyline
  function _trailDistInfo(x, z) {
    const pts = EAST_FOREST_CFG.trailPts;
    let bestD2 = 1e9;
    let bestHW = 2.0;
    let bestT = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const l2 = dx * dx + dz * dz || 1;
      const u = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
      const px = a.x + dx * u, pz = a.z + dz * u;
      const ex = x - px, ez = z - pz;
      const d2 = ex * ex + ez * ez;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestHW = a.hw + (b.hw - a.hw) * u;
        bestT = (i + u) / (pts.length - 1);
      }
    }
    return { dist: Math.sqrt(bestD2), hw: bestHW, t: bestT };
  }

  // Walkable slight packed-earth trail elevation hooked by southRiverSurfaceY
  function eastForestTrailSurfaceY(x, z) {
    if (x < 151.0 || x > 212.0 || z < 658.0 || z > 722.0) return null;
    const info = _trailDistInfo(x, z);
    if (info.dist > info.hw + 0.65) return null;
    const gy = _terrainY(x, z);
    const u = Math.min(1, info.dist / (info.hw + 0.65));
    const endFade = info.t > 0.88 ? (1 - _ss(0.88, 1.0, info.t)) : 1.0;
    return gy + 0.044 * (1 - u * u) * endFade;
  }

  // ---------- Procedural Textures ----------
  function _makeDirtTrailMat() {
    let tex = null;
    if (typeof document !== 'undefined') {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 256;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#4e463a';
      ctx.fillRect(0, 0, 256, 256);
      const rnd = _makeRng(0x54524149);
      for (let i = 0; i < 1800; i++) {
        const px = rnd() * 256, py = rnd() * 256;
        const r = 1 + rnd() * 4.5;
        const k = rnd();
        if (k < 0.35) ctx.fillStyle = 'rgba(116,104,86,0.22)';     // dry gravel grit
        else if (k < 0.72) ctx.fillStyle = 'rgba(54,46,36,0.28)';  // damp forest earth
        else ctx.fillStyle = 'rgba(72,62,42,0.24)';                // pine needle litter
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // Subtle wheel/foot ruts along V
      ctx.fillStyle = 'rgba(42,36,28,0.16)';
      ctx.fillRect(68, 0, 28, 256);
      ctx.fillRect(160, 0, 28, 256);
      tex = new THREE.CanvasTexture(cv);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
      _efTextures.push(tex);
    }
    // Soft feathered alpha strip map so edges and tapered east end dissolve naturally into grass
    let alphaTex = null;
    if (typeof document !== 'undefined') {
      const acv = document.createElement('canvas');
      acv.width = 128;
      acv.height = 256;
      const actx = acv.getContext('2d');
      actx.fillStyle = '#000';
      actx.fillRect(0, 0, 128, 256);
      const grd = actx.createLinearGradient(0, 0, 128, 0);
      grd.addColorStop(0.0, '#101010');
      grd.addColorStop(0.16, '#c8c8c8');
      grd.addColorStop(0.50, '#ffffff');
      grd.addColorStop(0.84, '#c8c8c8');
      grd.addColorStop(1.0, '#101010');
      actx.fillStyle = grd;
      actx.fillRect(0, 0, 128, 256);
      alphaTex = new THREE.CanvasTexture(acv);
      alphaTex.wrapS = THREE.ClampToEdgeWrapping;
      alphaTex.wrapT = THREE.RepeatWrapping;
      _efTextures.push(alphaTex);
    }
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      alphaMap: alphaTex,
      color: 0xb8ae9c,
      roughness: 0.95,
      metalness: 0.02,
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    _efMaterials.push(mat);
    return mat;
  }

  // ---------- Voice + Bottom Subtitle Hook (matches js/intro.js) ----------
  function _getSubEl() {
    if (typeof document === 'undefined') return null;
    let el = document.getElementById('cutsceneSubtitle');
    if (!el && document.body) {
      el = document.createElement('div');
      el.id = 'cutsceneSubtitle';
      document.body.appendChild(el);
    }
    return el;
  }

  function _showSubtitle(speaker, text, holdSec) {
    const el = _getSubEl();
    if (!el) return;
    if (!text) {
      el.classList.remove('show');
      _subtitleActive = false;
      _subtitleHoldTimer = 0;
      return;
    }
    el.setAttribute('data-speaker', speaker || '');
    el.textContent = text;
    el.classList.remove('hidden');
    el.classList.add('show');
    _subtitleActive = true;
    _subtitleHoldTimer = Math.max(1.5, holdSec || 4.0);
  }

  function _hideSubtitle() {
    // Do not clobber Dan's intro cutscene subtitle if intro is active
    if (typeof INTRO !== 'undefined' && INTRO && INTRO.active) return;
    const el = _getSubEl();
    if (el) el.classList.remove('show');
    _subtitleActive = false;
    _subtitleHoldTimer = 0;
  }

  function _stopEfVoice() {
    _voiceSpeaking = false;
    _voiceTimer = 0;
    if (_voiceAudio) {
      if (typeof _voiceAudio.stop === 'function' && typeof stopSpatialVoice === 'function') {
        try { stopSpatialVoice(_voiceAudio); } catch (_) {}
      } else {
        try { _voiceAudio.pause(); _voiceAudio.currentTime = 0; } catch (_) {}
      }
      _voiceAudio = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }
  }

  function _efSpeakerWorldPos(line) {
    const spk = String((line && line.speaker) || '').toUpperCase();
    const id = String((line && line.id) || '').toLowerCase();
    if (spk.includes('MENTOR') || id.startsWith('mentor_')) {
      return () => (_mentor && _mentor.root ? _mentor.root.position : EAST_FOREST_CFG.mentorPos);
    }
    if (spk.includes('NEIGHBOR') || id.startsWith('neighbor_')) {
      return () => (_neighbor && _neighbor.root ? _neighbor.root.position : EAST_FOREST_CFG.neighborPos);
    }
    return null;
  }

  function _playEfLine(line, onDone) {
    if (!line) { if (onDone) onDone(); return; }
    _stopEfVoice();
    _voiceSpeaking = true;
    _voiceTimer = (line.dur || 4.5) + 0.35;

    if (!line.noSubtitle) {
      _showSubtitle(line.speaker, line.text, (line.dur || 4.5) + 0.6);
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      _voiceSpeaking = false;
      if (onDone) onDone();
    };

    // Route through shared 3D PannerNode voice pipeline when loaded
    if (typeof playSpatialVoice === 'function') {
      const sp = line.speech || {};
      _voiceAudio = playSpatialVoice({
        id: line.id,
        basePath: EAST_FOREST_CFG.voiceBasePath,
        ext: EAST_FOREST_CFG.voiceExt,
        text: line.text,
        pos: _efSpeakerWorldPos(line),
        yOffset: 1.55,
        volume: sp.volume != null ? sp.volume : 0.95,
        dur: line.dur || 4.5,
        speech: {
          rate: sp.rate || 0.92,
          pitch: sp.pitch || 0.85,
          volume: sp.volume != null ? sp.volume : 0.94,
          voiceRegex: /male|daniel|david|alex|george|aaron|guy/i,
          voiceHint: 'male',
        },
        onEnded: () => { _voiceAudio = null; finish(); },
      });
      return;
    }

    const isMuted = (typeof audioIsMuted === 'function') ? audioIsMuted() : false;
    const url = EAST_FOREST_CFG.voiceBasePath + line.id + EAST_FOREST_CFG.voiceExt;

    const speakFallback = () => {
      if (isMuted || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
        setTimeout(finish, Math.max(850, (line.dur || 3.5) * 1000));
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(line.text);
        const sp = line.speech || {};
        utt.rate = sp.rate || 0.92;
        utt.pitch = sp.pitch || 0.85;
        utt.volume = sp.volume != null ? sp.volume : 0.94;
        const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
        if (voices && voices.length) {
          const en = voices.find(v => /^en/i.test(v.lang) && /male|daniel|david|alex|george|aaron|guy/i.test(v.name)) ||
                     voices.find(v => /^en/i.test(v.lang));
          if (en) utt.voice = en;
        }
        let guard = setTimeout(finish, Math.max(1200, (line.dur || 4.0) * 1000 + 800));
        utt.onend = () => { clearTimeout(guard); finish(); };
        utt.onerror = () => { clearTimeout(guard); finish(); };
        window.speechSynthesis.speak(utt);
      } catch (_) {
        setTimeout(finish, Math.max(900, (line.dur || 3.5) * 1000));
      }
    };

    if (isMuted || typeof fetch !== 'function' || typeof Audio === 'undefined') {
      speakFallback();
      return;
    }

    // Check drop-in MP3 cleanly via HEAD (matches js/intro.js pattern)
    fetch(url, { method: 'HEAD' }).then(res => {
      if (res && res.ok) {
        const a = new Audio(url);
        a.volume = 0.95;
        _voiceAudio = a;
        let guard = setTimeout(finish, Math.max(1500, (line.dur || 4.5) * 1000 + 2000));
        a.onended = () => { clearTimeout(guard); _voiceAudio = null; finish(); };
        a.onerror = () => { clearTimeout(guard); _voiceAudio = null; speakFallback(); };
        a.play().catch(() => { clearTimeout(guard); _voiceAudio = null; speakFallback(); });
      } else {
        speakFallback();
      }
    }).catch(() => speakFallback());
  }

  // ---------- Composite Worn Brown Wide-Brim Hat (NO feather, NO beacon) ----------
  function _buildBrownHatMesh(name) {
    const g = new THREE.Group();
    g.name = name || 'NEIGHBOR_BROWN_HAT';

    const feltMat = new THREE.MeshStandardMaterial({
      color: 0x6f4324,      // warm worn cognac-brown felt
      roughness: 0.90,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const feltUnderMat = new THREE.MeshStandardMaterial({
      color: 0x4f2e17,
      roughness: 0.94,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const bandMat = new THREE.MeshStandardMaterial({
      color: 0xdccbb2,      // pale cream/linen crown band for crisp silhouette readability
      roughness: 0.84,
      metalness: 0.03,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xc9a14a,      // single small brass pin
      roughness: 0.28,
      metalness: 0.86,
    });
    _efMaterials.push(feltMat, feltUnderMat, bandMat, brassMat);

    // Wide contoured brim via LatheGeometry (subtle downturned front/back dip)
    const brimProfile = [
      new THREE.Vector2(0.115, 0.008),
      new THREE.Vector2(0.165, 0.004),
      new THREE.Vector2(0.215, -0.006),
      new THREE.Vector2(0.242, -0.015),
    ];
    const brimGeo = new THREE.LatheGeometry(brimProfile, 22);
    // Slight organic brim curl (oval along Z, subtle saddle dip)
    const bp = brimGeo.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const vx = bp.getX(i), vy = bp.getY(i), vz = bp.getZ(i);
      const r = Math.hypot(vx, vz);
      const dip = (vz * vz - vx * vx * 0.45) * 0.34;
      bp.setXYZ(i, vx * 0.95, vy - dip * Math.min(1, r * 3.8), vz * 1.12);
    }
    brimGeo.computeVertexNormals();
    const brim = new THREE.Mesh(brimGeo, feltMat);
    brim.castShadow = true;
    brim.receiveShadow = true;
    g.add(brim);

    // Underside sweatband / crown cavity shadow cap
    const underCap = new THREE.Mesh(new THREE.CircleGeometry(0.115, 16), feltUnderMat);
    underCap.rotation.x = Math.PI * 0.5;
    underCap.position.y = 0.004;
    g.add(underCap);

    // Tapered pinched crown
    const crownGeo = new THREE.CylinderGeometry(0.095, 0.122, 0.132, 18, 3, false);
    const cp = crownGeo.attributes.position;
    for (let i = 0; i < cp.count; i++) {
      let vx = cp.getX(i), vy = cp.getY(i), vz = cp.getZ(i);
      const topF = _ss(0.01, 0.066, vy);
      // Center-crease pinch at top of crown
      if (vy > 0.048) {
        vy -= Math.exp(-(vx * vx) / 0.0032) * 0.020 * topF;
      }
      // Subtle front pinch
      if (vz > 0.02) {
        vx *= (1 - 0.14 * topF * Math.min(1, vz * 8));
      }
      cp.setXYZ(i, vx * 0.94, vy, vz * 1.09);
    }
    crownGeo.computeVertexNormals();
    const crown = new THREE.Mesh(crownGeo, feltMat);
    crown.position.y = 0.068;
    crown.castShadow = true;
    crown.receiveShadow = true;
    g.add(crown);

    // Pale/light linen crown band around base of crown
    const bandGeo = new THREE.CylinderGeometry(0.118, 0.125, 0.030, 18, 1, true);
    bandGeo.scale(0.955, 1.0, 1.105);
    const band = new THREE.Mesh(bandGeo, bandMat);
    band.position.y = 0.022;
    g.add(band);

    // Single small brass pin tucked on left-side ribbon band (NO feather!)
    const pinHead = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.006, 10), brassMat);
    pinHead.rotation.z = Math.PI * 0.5;
    pinHead.position.set(-0.116, 0.024, 0.026);
    g.add(pinHead);

    const pinShaft = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.005, 0.034), brassMat);
    pinShaft.position.set(-0.117, 0.021, 0.018);
    pinShaft.rotation.x = 0.24;
    g.add(pinShaft);

    return g;
  }

  // ---------- Humanoid NPC Builder (reuses existing charGLBSpawn + clean fallback) ----------
  function _buildHumanNpc(cfgModel, pos, yaw, name, opts) {
    opts = opts || {};
    const root = new THREE.Group();
    root.name = name;
    const gy = _groundY(pos.x, pos.z);
    root.position.set(pos.x, gy, pos.z);
    root.rotation.y = yaw;

    // Clean primitive fallback rig (hidden automatically once GLB spawns)
    const primRoot = new THREE.Group();
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xc9a388, roughness: 0.84, metalness: 0.02 });
    const jacketMat = new THREE.MeshStandardMaterial({ color: cfgModel.jacketColor || 0x484f44, roughness: 0.88, metalness: 0.04 });
    const pantMat = new THREE.MeshStandardMaterial({ color: cfgModel.trouserColor || 0x2a2d30, roughness: 0.90, metalness: 0.03 });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x26211d, roughness: 0.85, metalness: 0.06 });
    const hairMat = new THREE.MeshStandardMaterial({ color: cfgModel.hairColor || 0xb6b9bc, roughness: 0.86, metalness: 0.02 });
    _efMaterials.push(skinMat, jacketMat, pantMat, bootMat, hairMat);

    const hScale = (cfgModel.height || 1.78) / 1.78;
    primRoot.scale.setScalar(hScale);

    // Legs & boots
    for (const sx of [-0.11, 0.11]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.062, 0.82, 8), pantMat);
      leg.position.set(sx, 0.44, 0);
      leg.castShadow = true;
      primRoot.add(leg);
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.10, 0.22), bootMat);
      boot.position.set(sx, 0.05, 0.04);
      boot.castShadow = true;
      primRoot.add(boot);
    }
    // Torso / weathered jacket
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.18, 0.62, 10), jacketMat);
    torso.scale.set(1.12, 1.0, 0.72);
    torso.position.set(0, 1.13, 0);
    torso.castShadow = true;
    primRoot.add(torso);
    // Relaxed hanging arms (NEVER raised awkwardly!)
    for (const sx of [-0.25, 0.25]) {
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.046, 0.58, 7), jacketMat);
      arm.position.set(sx, 1.08, 0.01);
      arm.rotation.z = sx < 0 ? 0.08 : -0.08;
      arm.castShadow = true;
      primRoot.add(arm);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.046, 7, 6), skinMat);
      hand.position.set(sx * 1.08, 0.77, 0.02);
      primRoot.add(hand);
    }
    // Head
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 12, 10), skinMat);
    head.scale.set(0.92, 1.08, 0.96);
    head.position.set(0, 1.60, 0.01);
    head.castShadow = true;
    primRoot.add(head);

    // Hair or knit beanie
    if (opts.beanie) {
      const bMat = new THREE.MeshStandardMaterial({ color: cfgModel.beanieColor || 0x26292c, roughness: 0.92, metalness: 0.02 });
      _efMaterials.push(bMat);
      const beanie = new THREE.Mesh(new THREE.SphereGeometry(0.132, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.56), bMat);
      beanie.position.set(0, 1.62, 0.005);
      beanie.castShadow = true;
      primRoot.add(beanie);
      const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.122, 0.024, 7, 14), bMat);
      cuff.rotation.x = Math.PI * 0.5;
      cuff.position.set(0, 1.62, 0.005);
      primRoot.add(cuff);
    } else {
      const hair = new THREE.Mesh(new THREE.SphereGeometry(0.130, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), hairMat);
      hair.position.set(0, 1.615, -0.005);
      primRoot.add(hair);
    }
    root.add(primRoot);

    // Optional beanie overlay mounted near top of GLB head too (for Mentor)
    let headwearGroup = null;
    if (opts.beanie) {
      const bMat = new THREE.MeshStandardMaterial({ color: cfgModel.beanieColor || 0x26292c, roughness: 0.92, metalness: 0.02 });
      _efMaterials.push(bMat);
      headwearGroup = new THREE.Group();
      const beanie = new THREE.Mesh(new THREE.SphereGeometry(0.145, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.56), bMat);
      const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.134, 0.024, 8, 16), bMat);
      cuff.rotation.x = Math.PI * 0.5;
      headwearGroup.add(beanie, cuff);
      headwearGroup.scale.set(0.98, 1.0, 1.08);
      headwearGroup.position.set(0, (cfgModel.height || 1.83) - 0.11, -0.018);
      headwearGroup.visible = false; // enabled when GLB mounts
      root.add(headwearGroup);
    }

    // Optional returned hat slot on Neighbor's head
    let hatOnHead = null;
    if (opts.canWearReturnedHat) {
      hatOnHead = _buildBrownHatMesh('NEIGHBOR_RETURNED_HAT');
      hatOnHead.position.set(0, (cfgModel.height || 1.72) - 0.105, -0.016);
      hatOnHead.rotation.set(-0.03, 0.06, 0.02);
      hatOnHead.scale.setScalar(1.02);
      hatOnHead.visible = !!_efFlags().neighborHatReturned;
      root.add(hatOnHead);
    }

    const rec = {
      root,
      primRoot,
      headwearGroup,
      hatOnHead,
      glb: null,
      cfgModel,
      pos: new THREE.Vector3(pos.x, gy, pos.z),
      baseYaw: yaw,
      curYaw: yaw,
      glbTryT: 0,
      tenseAmt: 0,
    };

    _tryAttachGlb(rec);
    return rec;
  }

  function _tryAttachGlb(rec) {
    if (!rec || rec.glb || typeof charGLBSpawn !== 'function') return false;
    const g = charGLBSpawn(rec.cfgModel.key, rec.cfgModel.height || 1.78, { tint: rec.cfgModel.tint });
    if (!g) return false;
    rec.glb = g;
    rec.root.add(g.root);
    rec.primRoot.visible = false;
    if (rec.headwearGroup) rec.headwearGroup.visible = true;
    if (typeof charGLBSetAnim === 'function') {
      charGLBSetAnim(g, 'idle', 0.2);
    }
    return true;
  }

  // ---------- 1. Build Trail & Standalone Dense Pine Forest ----------
  function _buildTrailAndForest(root, mats, ctx) {
    const trailMat = _makeDirtTrailMat();
    const pts = EAST_FOREST_CFG.trailPts;

    // Sample smooth Catmull-Rom spline along trailPts for organic winding forest path
    const curvePts = pts.map(p => new THREE.Vector3(p.x, 0, p.z));
    const spline = new THREE.CatmullRomCurve3(curvePts);
    const segs = 92;
    const pos = [], uvs = [], cols = [], idx = [];
    let dist = 0;
    let prevX = pts[0].x, prevZ = pts[0].z;

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const pt = spline.getPoint(t);
      const tan = spline.getTangent(t);
      const tl = Math.hypot(tan.x, tan.z) || 1;
      const nx = -tan.z / tl, nz = tan.x / tl;
      if (i > 0) dist += Math.hypot(pt.x - prevX, pt.z - prevZ);
      prevX = pt.x; prevZ = pt.z;

      // Interpolate trail half-width smoothly + gentle natural width wobble
      const fIdx = t * (pts.length - 1);
      const i0 = Math.min(pts.length - 2, Math.floor(fIdx));
      const frac = fIdx - i0;
      const baseHW = pts[i0].hw + (pts[i0 + 1].hw - pts[i0].hw) * frac;
      const wobble = 1.0 + Math.sin(dist * 0.27) * 0.10 + Math.cos(dist * 0.14) * 0.06;
      const hw = Math.max(0.32, baseHW * wobble);

      const lx = pt.x - nx * hw, lz = pt.z - nz * hw;
      const rx = pt.x + nx * hw, rz = pt.z + nz * hw;
      // Raised cleanly above terrain & gravel fan (zero z-fighting)
      const yl = _terrainY(lx, lz) + 0.030;
      const yc = _terrainY(pt.x, pt.z) + 0.048;
      const yr = _terrainY(rx, rz) + 0.030;

      // Darken subtly into mossy forest earth as the track tapers out into the lake woods
      const fadeT = t > 0.72 ? _ss(0.72, 1.0, t) : 0;
      const edgeR = 0.78 * (1 - fadeT) + 0.34 * fadeT;
      const edgeG = 0.76 * (1 - fadeT) + 0.42 * fadeT;
      const edgeB = 0.72 * (1 - fadeT) + 0.30 * fadeT;
      const midR = 1.0 * (1 - fadeT) + 0.42 * fadeT;
      const midG = 0.98 * (1 - fadeT) + 0.48 * fadeT;
      const midB = 0.94 * (1 - fadeT) + 0.36 * fadeT;

      const v = dist * 0.22;
      pos.push(lx, yl, lz, pt.x, yc, pt.z, rx, yr, rz);
      uvs.push(0, v, 0.5, v, 1, v);
      cols.push(edgeR, edgeG, edgeB, midR, midG, midB, edgeR, edgeG, edgeB);
      if (i > 0) {
        const a = (i - 1) * 3, c = i * 3;
        idx.push(a, a + 1, c, a + 1, c + 1, c);
        idx.push(a + 1, a + 2, c + 1, a + 2, c + 2, c + 1);
      }
    }
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    trailGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    trailGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    trailGeo.setIndex(idx);
    trailGeo.computeVertexNormals();
    const trailMesh = new THREE.Mesh(trailGeo, trailMat);
    trailMesh.name = 'EAST_FOREST_DIRT_TRAIL';
    trailMesh.receiveShadow = true;
    root.add(trailMesh);

    // Discreet tucked packed-earth clearing disc inside the hidden south camp pocket
    const camp = EAST_FOREST_CFG.campPos;
    const campFloorMat = new THREE.MeshStandardMaterial({
      color: 0x5c5345,
      roughness: 0.96,
      metalness: 0.01,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    _efMaterials.push(campFloorMat);
    const campFloor = new THREE.Mesh(new THREE.CircleGeometry(4.5, 18), campFloorMat);
    campFloor.rotation.x = -Math.PI * 0.5;
    campFloor.position.set(camp.x, _terrainY(camp.x, camp.z) + 0.018, camp.z);
    campFloor.receiveShadow = true;
    campFloor.name = 'EAST_FOREST_CAMP_FLOOR';
    root.add(campFloor);

    // ---- Dense Standalone Pine Forest (Instanced Trunks + 4-Tier Conifer Canopies) ----
    const trunkGeo = new THREE.CylinderGeometry(0.15, 0.34, 5.4, 7);
    trunkGeo.translate(0, 2.7, 0);
    const trunkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.94, metalness: 0.02, flatShading: true,
    });
    _efMaterials.push(trunkMat);

    // 4-tier layered conifer canopy (taller, denser woods silhouette)
    const tierSpecs = [
      { r: 2.75, h: 3.4, y: 3.5 },
      { r: 2.25, h: 3.1, y: 5.5 },
      { r: 1.68, h: 2.7, y: 7.3 },
      { r: 1.05, h: 2.2, y: 8.9 },
    ];
    const cPos = [], cNorm = [], cIdx = [];
    for (const ts of tierSpecs) {
      const cg = new THREE.ConeGeometry(ts.r, ts.h, 7, 1);
      cg.translate(0, ts.y, 0);
      const base = cPos.length / 3;
      const p = cg.attributes.position, n = cg.attributes.normal;
      for (let i = 0; i < p.count; i++) {
        cPos.push(p.getX(i), p.getY(i), p.getZ(i));
        cNorm.push(n.getX(i), n.getY(i), n.getZ(i));
      }
      if (cg.index) {
        const ix = cg.index.array;
        for (let i = 0; i < ix.length; i++) cIdx.push(base + ix[i]);
      }
      cg.dispose();
    }
    const canopyGeo = new THREE.BufferGeometry();
    canopyGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
    canopyGeo.setAttribute('normal', new THREE.Float32BufferAttribute(cNorm, 3));
    canopyGeo.setIndex(cIdx);
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.89, metalness: 0.0, flatShading: true,
    });
    _efMaterials.push(canopyMat);

    const rnd = _makeRng(0x45464f52);
    const treeSpots = [];
    const hatTree = EAST_FOREST_CFG.hatTreePos;
    const hatPerch = EAST_FOREST_CFG.hatPerchPos;

    // Helper: distance from point to the narrow off-trail NE pine gap (mid-trail 180.0,686.5 -> cairn 197.5,676.0 -> camp)
    const _gapDist = (x, z) => {
      const ax = 180.0, az = 686.5, bx = camp.x - 1.2, bz = camp.z + 1.8;
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz || 1;
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      return Math.hypot(x - (ax + dx * u), z - (az + dz * u));
    };

    // Helper: keep plants strictly on dry land north of East Lake shoreline
    const _onDryLakeShore = (x, z) => {
      if (typeof southRiverCarve === 'function' && southRiverCarve(x, z) < -0.18) return false;
      const lx = (x - 166.0) / 112.0;
      const lz = (z - 776.0) / 64.0;
      return (lx * lx + lz * lz) >= 1.0;
    };

    // Helper: clear scenic overlook vista south/southeast of bench & Hat Tree toward East Lake
    const _inOverlookVista = (x, z) => {
      return x >= 179.5 && x <= 207.5 && z >= 711.0 && z <= 738.0;
    };

    // Helper: keep trail, overlook clearing/vista, hat tree, narrow off-trail gap, and tucked camp interior walkable
    const _treeAllowed = (x, z, minTrailGap, minSpacing, allowTightEdge) => {
      if (x < 153 || x > 286 || z < 598 || z > 728) return false;
      if (!_onDryLakeShore(x, z)) return false;
      if (_inOverlookVista(x, z)) return false;
      const gy = _terrainY(x, z);
      if (gy < -0.20) return false;
      const td = _trailDistInfo(x, z);
      if (td.dist < td.hw + (allowTightEdge ? 1.15 : (minTrailGap || 1.65))) return false;
      // Keep the narrow angled pine gap leading NE to the tucked Mentor camp walkable (1.85m clearance)
      if (_gapDist(x, z) < 1.85) return false;
      // Keep clear sky-framed pocket around the hero hat tree, its outer branch & overlook props
      if (Math.hypot(x - hatTree.x, z - hatTree.z) < 5.2) return false;
      if (Math.hypot(x - hatPerch.x, z - hatPerch.z) < 5.0) return false;
      if (Math.hypot(x - EAST_FOREST_CFG.overlookBenchPos.x, z - EAST_FOREST_CFG.overlookBenchPos.z) < 4.5) return false;
      if (Math.hypot(x - EAST_FOREST_CFG.overlookSignPos.x, z - EAST_FOREST_CFG.overlookSignPos.z) < 3.6) return false;
      // Keep hidden camp interior clear
      if (Math.hypot(x - camp.x, z - camp.z) < 5.4) return false;
      // Keep rounded east road mouth clear
      if (x < 158.0 && Math.abs(z - 665.0) < 7.8) return false;
      const sp2 = (minSpacing || 3.4) * (minSpacing || 3.4);
      for (let i = 0; i < treeSpots.length; i++) {
        const dx = treeSpots[i].x - x, dz = treeSpots[i].z - z;
        if (dx * dx + dz * dz < sp2) return false;
      }
      return true;
    };

    // A. Curated dense staggered pine sightline screens shielding the tucked Mentor camp (218.0, 662.0):
    //    1) Blocks rounded road end (148..156, 665) & upper trail (160..186, 666..706) -> camp
    //    2) Blocks scenic lake overlook / Hat Tree (184..204, 710..717) -> camp
    //    3) Dense pine wrap north, east, and south behind camp
    const screenAnchors = [
      // West screen between River Town road mouth / north trail & camp
      [172.0, 664.2, 1.30], [178.4, 667.8, 1.38], [184.6, 665.4, 1.28], [189.8, 669.2, 1.42],
      [194.2, 662.8, 1.34], [199.4, 666.8, 1.40], [204.2, 661.4, 1.32], [208.6, 665.6, 1.36],
      [206.4, 656.2, 1.28], [211.2, 658.4, 1.44], [209.6, 672.2, 1.38], [214.2, 673.4, 1.34],
      // South screen between Hat Tree overlook (189, 714) & Mentor camp (218, 662)
      [191.6, 694.8, 1.38], [196.8, 699.4, 1.42], [202.4, 695.2, 1.34], [208.2, 690.4, 1.46],
      [213.6, 684.8, 1.38], [219.4, 679.2, 1.44], [225.2, 675.4, 1.36], [201.4, 685.6, 1.32],
      [206.8, 680.4, 1.40], [212.4, 677.6, 1.32], [194.6, 686.8, 1.28], [199.2, 691.2, 1.36],
      // Dense wrap north & east behind camp
      [214.5, 651.2, 1.42], [220.4, 652.4, 1.36], [226.2, 654.8, 1.44], [227.6, 661.4, 1.34],
      [226.8, 668.6, 1.46], [231.4, 658.2, 1.38], [233.6, 666.8, 1.42], [219.6, 646.4, 1.48],
      [228.8, 648.6, 1.38], [237.4, 652.4, 1.40], [239.2, 664.2, 1.34],
      // Asymmetric staggered pines framing the curved trail to the SE Lake Overlook (no hallway)
      [162.8, 675.4, 1.12], [169.4, 683.8, 1.32], [174.2, 693.6, 1.20], [177.2, 703.4, 1.36],
      [172.2, 669.2, 1.18], [178.6, 676.4, 1.26], [186.2, 689.6, 1.30], [189.4, 700.6, 1.18],
      [197.8, 705.2, 1.28], [204.2, 706.8, 1.34], [210.8, 712.4, 1.26], [215.2, 704.8, 1.38],
      [180.6, 709.4, 1.16],
    ];
    for (const [sx, sz, sc] of screenAnchors) {
      if (_treeAllowed(sx, sz, 1.2, 3.0, true)) {
        treeSpots.push({ x: sx, y: _terrainY(sx, sz), z: sz, sc });
      }
    }

    // A2. Dense screening pine baffle directly across mid-gap approach so camp stays hidden until entering
    const tentScreenAnchors = [
      [196.4, 672.0, 1.32],
      [201.8, 674.2, 1.36],
      [206.4, 668.4, 1.30],
      [211.0, 668.2, 1.38],
      [213.8, 660.2, 1.34],
    ];
    for (const [sx, sz, sc] of tentScreenAnchors) {
      if (_treeAllowed(sx, sz, 1.1, 2.35, true)) {
        treeSpots.push({ x: sx, y: _terrainY(sx, sz), z: sz, sc });
      }
    }

    // B. Dark irregular pine backdrop north/east of the Hat Tree so the brown hat silhouette pops clearly
    const hatBackdrop = [
      [196.2, 707.4, 1.32], [200.8, 709.2, 1.22], [190.2, 704.4, 1.18], [203.2, 718.6, 1.16],
      [164.0, 658.2, 1.22], [159.8, 660.0, 0.90], [160.2, 674.8, 1.18],
    ];
    for (const [bx, bz, sc] of hatBackdrop) {
      if (_treeAllowed(bx, bz, 1.4, 3.2, true)) {
        treeSpots.push({ x: bx, y: _terrainY(bx, bz), z: bz, sc });
      }
    }

    // C. Fill the expanded dry wild pine forest north of East Lake (wrapping deeply around Mentor camp)
    for (let tries = 0; tries < 6800 && treeSpots.length < 288; tries++) {
      let x, z;
      if (tries < 1100 && rnd() < 0.55) {
        // Dense surround around tucked Mentor camp & between camp and overlook
        x = 186 + rnd() * 68;
        z = 640 + rnd() * 64;
      } else {
        x = 154 + rnd() * 130;
        z = 600 + rnd() * 124;
      }
      const tight = rnd() < 0.35;
      const edgeGap = tight ? 1.25 : (2.2 + rnd() * 2.8);
      if (!_treeAllowed(x, z, edgeGap, 3.45 + rnd() * 1.15, tight)) continue;
      // Mix saplings (0.70..0.92), mid pines, and towering old-growth (1.28..1.58)
      const rScale = rnd();
      const sc = rScale < 0.22 ? (0.70 + rnd() * 0.22)
        : (rScale > 0.76 ? (1.28 + rnd() * 0.30) : (0.94 + rnd() * 0.34));
      treeSpots.push({ x, y: _terrainY(x, z), z, sc });
    }

    if (treeSpots.length) {
      const trunkIM = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpots.length);
      const canopyIM = new THREE.InstancedMesh(canopyGeo, canopyMat, treeSpots.length);
      trunkIM.name = 'EAST_FOREST_TRUNKS';
      canopyIM.name = 'EAST_FOREST_CANOPIES';
      trunkIM.castShadow = trunkIM.receiveShadow = true;
      canopyIM.castShadow = canopyIM.receiveShadow = true;

      const dummy = new THREE.Object3D();
      const col = new THREE.Color();
      const treeEntries = [];
      for (let i = 0; i < treeSpots.length; i++) {
        const s = treeSpots[i];
        const sc = s.sc || 1.0;
        dummy.position.set(s.x, s.y - 0.14, s.z);
        dummy.rotation.set((rnd() - 0.5) * 0.04, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.04);
        dummy.scale.set(sc * (0.90 + rnd() * 0.22), sc, sc * (0.90 + rnd() * 0.22));
        dummy.updateMatrix();
        trunkIM.setMatrixAt(i, dummy.matrix);
        canopyIM.setMatrixAt(i, dummy.matrix);

        const tv = 0.24 + rnd() * 0.11;
        col.setRGB(tv * 1.12, tv * 0.82, tv * 0.58);
        trunkIM.setColorAt(i, col);

        // Subtle muted natural pine / olive / dusty-sage canopy variety (no neon)
        const tintPick = rnd();
        const gv = 0.74 + rnd() * 0.32;
        if (tintPick < 0.48) {
          col.setRGB(0.12 * gv, 0.24 * gv, 0.14 * gv); // deep pine
        } else if (tintPick < 0.78) {
          col.setRGB(0.17 * gv, 0.23 * gv, 0.12 * gv); // muted olive
        } else {
          col.setRGB(0.18 * gv, 0.26 * gv, 0.19 * gv); // dusty sage
        }
        canopyIM.setColorAt(i, col);

        // Real physical trunk cover collider
        let colBody = null;
        if (ctx && typeof ctx.addColliderBox === 'function') {
          colBody = ctx.addColliderBox(s.x, s.y + 2.2 * sc, s.z, 0.34 * sc, 2.2 * sc, 0.34 * sc, 0, true);
        }
        treeEntries.push({
          idx: i, x: s.x, y: s.y, z: s.z, sc,
          matrix: dummy.matrix.clone(),
          colliderBody: colBody,
          mass: Math.round(190 + sc * 55),
        });
      }
      trunkIM.instanceMatrix.needsUpdate = true;
      canopyIM.instanceMatrix.needsUpdate = true;
      if (trunkIM.instanceColor) trunkIM.instanceColor.needsUpdate = true;
      if (canopyIM.instanceColor) canopyIM.instanceColor.needsUpdate = true;
      trunkIM.frustumCulled = canopyIM.frustumCulled = false;
      root.add(trunkIM, canopyIM);
      if (typeof registerBreakableTreePool === 'function') {
        registerBreakableTreePool('east_forest_pines', trunkIM, canopyIM, treeEntries);
      }
    }

    // ---- Low Undergrowth / Ferns / Forest Shrubs (1 InstancedMesh) ----
    const shrubPos = [], shrubNorm = [], shrubIdx = [];
    for (let b = 0; b < 6; b++) {
      const ang = (b / 6) * Math.PI * 2 + 0.25;
      const g = new THREE.DodecahedronGeometry(0.42 + (b % 2) * 0.14, 0);
      g.scale(1.15, 0.65 + (b % 3) * 0.12, 1.15);
      g.translate(Math.cos(ang) * 0.38, 0.28 + (b % 2) * 0.12, Math.sin(ang) * 0.38);
      const base = shrubPos.length / 3;
      const p = g.attributes.position, n = g.attributes.normal;
      for (let k = 0; k < p.count; k++) {
        shrubPos.push(p.getX(k), p.getY(k), p.getZ(k));
        shrubNorm.push(n.getX(k), n.getY(k), n.getZ(k));
      }
      if (g.index) {
        for (let k = 0; k < g.index.array.length; k++) shrubIdx.push(base + g.index.array[k]);
      } else {
        for (let k = 0; k < p.count; k++) shrubIdx.push(base + k);
      }
      g.dispose();
    }
    const shrubGeo = new THREE.BufferGeometry();
    shrubGeo.setAttribute('position', new THREE.Float32BufferAttribute(shrubPos, 3));
    shrubGeo.setAttribute('normal', new THREE.Float32BufferAttribute(shrubNorm, 3));
    shrubGeo.setIndex(shrubIdx);
    const shrubMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.92, metalness: 0.0, flatShading: true,
    });
    _efMaterials.push(shrubMat);

    const shrubSpots = [];
    // Curated dense tall undergrowth screening the tucked Mentor camp from trail & overlook
    const tentScreenShrubs = [
      [191.2, 672.2, 1.65], [195.8, 670.4, 1.72], [202.4, 672.8, 1.78], [207.8, 674.6, 1.66],
      [212.6, 675.2, 1.74], [218.2, 674.4, 1.82], [206.4, 669.2, 1.62], [210.8, 667.8, 1.68],
      [199.2, 686.4, 1.70], [204.2, 688.8, 1.76], [209.6, 684.2, 1.68], [214.4, 680.8, 1.74],
      [205.8, 658.4, 1.62], [211.4, 656.8, 1.66], [223.4, 655.6, 1.64], [225.2, 668.0, 1.72],
    ];
    for (const [sx, sz, sc] of tentScreenShrubs) {
      if (_gapDist(sx, sz) < 1.35) continue;
      if (Math.hypot(sx - camp.x, sz - camp.z) < 4.5) continue;
      if (!_onDryLakeShore(sx, sz) || _inOverlookVista(sx, sz)) continue;
      shrubSpots.push({ x: sx, y: _terrainY(sx, sz), z: sz, sc });
    }
    for (let tries = 0; tries < 3800 && shrubSpots.length < 335; tries++) {
      const x = 153 + rnd() * 132;
      const z = 598 + rnd() * 128;
      if (!_onDryLakeShore(x, z) || _inOverlookVista(x, z)) continue;
      const td = _trailDistInfo(x, z);
      if (td.dist < td.hw + 0.35) continue;
      if (_gapDist(x, z) < 1.35) continue;
      if (Math.hypot(x - camp.x, z - camp.z) < 4.4) continue;
      const gy = _terrainY(x, z);
      if (gy < -0.20) continue;
      shrubSpots.push({ x, y: gy, z });
    }
    if (shrubSpots.length) {
      const shrubIM = new THREE.InstancedMesh(shrubGeo, shrubMat, shrubSpots.length);
      shrubIM.name = 'EAST_FOREST_UNDERGROWTH';
      shrubIM.castShadow = shrubIM.receiveShadow = true;
      const dummy = new THREE.Object3D();
      const col = new THREE.Color();
      for (let i = 0; i < shrubSpots.length; i++) {
        const s = shrubSpots[i];
        const sc = s.sc || (0.75 + rnd() * 0.95);
        const hMul = s.sc ? (1.05 + rnd() * 0.25) : (0.7 + rnd() * 0.55);
        dummy.position.set(s.x, s.y - 0.04, s.z);
        dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
        dummy.scale.set(sc * (0.85 + rnd() * 0.4), sc * hMul, sc * (0.85 + rnd() * 0.4));
        dummy.updateMatrix();
        shrubIM.setMatrixAt(i, dummy.matrix);
        const gv = 0.65 + rnd() * 0.42;
        const t = rnd();
        if (t < 0.52) col.setRGB(0.16 * gv, 0.29 * gv, 0.14 * gv);      // pine undergrowth
        else if (t < 0.82) col.setRGB(0.22 * gv, 0.27 * gv, 0.13 * gv); // muted olive
        else col.setRGB(0.21 * gv, 0.28 * gv, 0.20 * gv);               // dusty sage
        shrubIM.setColorAt(i, col);
      }
      shrubIM.instanceMatrix.needsUpdate = true;
      if (shrubIM.instanceColor) shrubIM.instanceColor.needsUpdate = true;
      shrubIM.frustumCulled = false;
      root.add(shrubIM);
    }

    // ---- Mossy Forest Rocks (1 InstancedMesh) ----
    const rockGeo = new THREE.DodecahedronGeometry(0.68, 1);
    const rp = rockGeo.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      const vx = rp.getX(i), vy = rp.getY(i), vz = rp.getZ(i);
      const wobble = 0.82 + 0.32 * Math.sin(vx * 4.3 + vz * 3.1) * Math.cos(vy * 3.7);
      rp.setXYZ(i, vx * wobble, vy * wobble * 0.68, vz * wobble);
    }
    rockGeo.computeVertexNormals();
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.93, metalness: 0.03, flatShading: true,
    });
    _efMaterials.push(rockMat);

    const rockSpots = [];
    for (let tries = 0; tries < 2400 && rockSpots.length < 158; tries++) {
      const x = 154 + rnd() * 132;
      const z = 600 + rnd() * 126;
      if (!_onDryLakeShore(x, z) || _inOverlookVista(x, z)) continue;
      const td = _trailDistInfo(x, z);
      if (td.dist < td.hw + 0.35) continue;
      if (_gapDist(x, z) < 1.25) continue;
      if (Math.hypot(x - camp.x, z - camp.z) < 4.2) continue;
      const gy = _terrainY(x, z);
      if (gy < -0.20) continue;
      rockSpots.push({ x, y: gy, z });
    }
    if (rockSpots.length) {
      const rockIM = new THREE.InstancedMesh(rockGeo, rockMat, rockSpots.length);
      rockIM.name = 'EAST_FOREST_MOSSY_ROCKS';
      rockIM.castShadow = rockIM.receiveShadow = true;
      const dummy = new THREE.Object3D();
      const col = new THREE.Color();
      for (let i = 0; i < rockSpots.length; i++) {
        const s = rockSpots[i];
        const sc = 0.55 + rnd() * 1.45;
        dummy.position.set(s.x, s.y + sc * 0.12, s.z);
        dummy.rotation.set((rnd() - 0.5) * 0.35, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.35);
        dummy.scale.set(sc * (0.85 + rnd() * 0.5), sc * (0.55 + rnd() * 0.45), sc * (0.85 + rnd() * 0.5));
        dummy.updateMatrix();
        rockIM.setMatrixAt(i, dummy.matrix);
        const v = 0.28 + rnd() * 0.16;
        const moss = 0.05 + rnd() * 0.09;
        col.setRGB(v * 0.92, v + moss, v * 0.86);
        rockIM.setColorAt(i, col);
      }
      rockIM.instanceMatrix.needsUpdate = true;
      if (rockIM.instanceColor) rockIM.instanceColor.needsUpdate = true;
      rockIM.frustumCulled = false;
      root.add(rockIM);
    }

    // ---- Fallen Mossy Logs (10 composite logs with bark + moss caps + low cover colliders) ----
    const logBarkMat = new THREE.MeshStandardMaterial({ color: 0x453528, roughness: 0.95, metalness: 0.02, flatShading: true });
    const logMossMat = new THREE.MeshStandardMaterial({ color: 0x3b5332, roughness: 0.94, metalness: 0.0, flatShading: true });
    _efMaterials.push(logBarkMat, logMossMat);

    const logSpecs = [
      { x: 162.4, z: 680.8, len: 4.8, r: 0.29, yaw: 0.42 },
      { x: 171.2, z: 654.8, len: 4.2, r: 0.25, yaw: -0.65 },
      { x: 183.4, z: 663.8, len: 5.4, r: 0.32, yaw: 1.15 },
      { x: 188.6, z: 649.2, len: 4.6, r: 0.28, yaw: 0.22 },
      { x: 196.2, z: 657.4, len: 5.0, r: 0.31, yaw: -0.92 },
      { x: 193.0, z: 666.8, len: 4.6, r: 0.28, yaw: 0.54 },
      { x: 209.6, z: 642.2, len: 5.2, r: 0.30, yaw: -0.34 },
      { x: 215.4, z: 653.4, len: 4.5, r: 0.27, yaw: 1.38 },
      { x: 224.8, z: 648.6, len: 5.0, r: 0.30, yaw: 0.62 },
      { x: 179.6, z: 645.4, len: 4.9, r: 0.28, yaw: -1.12 },
      { x: 209.2, z: 675.0, len: 4.7, r: 0.29, yaw: 0.85 },
      { x: 197.8, z: 673.4, len: 4.4, r: 0.26, yaw: -0.48 },
      { x: 233.6, z: 638.0, len: 4.9, r: 0.27, yaw: 0.96 },
      { x: 238.2, z: 647.2, len: 4.6, r: 0.26, yaw: -0.74 },
      // Expanded deeper east & south-backdrop woods
      { x: 218.5, z: 686.5, len: 5.1, r: 0.30, yaw: 0.38 },
      { x: 194.2, z: 688.8, len: 4.8, r: 0.29, yaw: -0.58 },
      { x: 249.4, z: 654.2, len: 5.3, r: 0.31, yaw: 1.12 },
      { x: 256.8, z: 634.5, len: 4.7, r: 0.28, yaw: -0.41 },
      { x: 264.2, z: 618.4, len: 5.0, r: 0.29, yaw: 0.72 },
      { x: 274.5, z: 642.0, len: 5.2, r: 0.31, yaw: -1.04 },
    ];
    for (const ls of logSpecs) {
      const gy = _terrainY(ls.x, ls.z);
      const lg = new THREE.Group();
      lg.name = 'EAST_FOREST_FALLEN_LOG';
      lg.position.set(ls.x, gy + ls.r * 0.72, ls.z);
      lg.rotation.y = ls.yaw;

      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(ls.r * 0.86, ls.r, ls.len, 8), logBarkMat);
      cyl.rotation.z = Math.PI * 0.5;
      cyl.castShadow = cyl.receiveShadow = true;
      lg.add(cyl);

      // Moss cushion ridge along upper face
      const moss = new THREE.Mesh(new THREE.CylinderGeometry(ls.r * 0.78, ls.r * 0.84, ls.len * 0.74, 7, 1, false, 0, Math.PI), logMossMat);
      moss.rotation.z = Math.PI * 0.5;
      moss.rotation.x = -Math.PI * 0.5;
      moss.position.y = ls.r * 0.16;
      lg.add(moss);

      root.add(lg);
      if (ctx && typeof ctx.addYawColliderBox === 'function') {
        ctx.addYawColliderBox(ls.x, gy + ls.r * 0.75, ls.z, ls.len * 0.48, ls.r * 0.8, ls.r * 0.9, ls.yaw, true);
      }
    }
  }

  // ---------- 2. Hero Hat Pine Tree + Non-Colliding Stuck Brown Hat ----------
  function _buildHeroHatTreeAndHat(root, ctx) {
    const tp = EAST_FOREST_CFG.hatTreePos;
    const hp = EAST_FOREST_CFG.hatPerchPos;
    const gy = _terrainY(tp.x, tp.z);

    const treeGroup = new THREE.Group();
    treeGroup.name = 'EAST_FOREST_HAT_TREE';
    treeGroup.position.set(tp.x, gy, tp.z);

    const barkMat = new THREE.MeshStandardMaterial({ color: 0x4b382a, roughness: 0.95, metalness: 0.02, flatShading: true });
    const needleMat = new THREE.MeshStandardMaterial({ color: 0x203722, roughness: 0.89, metalness: 0.0, flatShading: true });
    _efMaterials.push(barkMat, needleMat);

    // Tall tapered trunk
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.42, 7.2, 9), barkMat);
    trunk.position.y = 3.6;
    trunk.castShadow = trunk.receiveShadow = true;
    treeGroup.add(trunk);

    // Higher upper canopy tiers (starting at y=5.4m so the lower outer hat branch at y=4.38m
    // is cleanly sky-framed against the clearing!)
    const tiers = [
      { r: 2.8, h: 3.1, y: 6.4 },
      { r: 2.2, h: 2.9, y: 8.3 },
      { r: 1.5, h: 2.5, y: 10.0 },
      { r: 0.9, h: 2.0, y: 11.4 },
    ];
    for (const tr of tiers) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(tr.r, tr.h, 8), needleMat);
      cone.position.y = tr.y;
      cone.castShadow = cone.receiveShadow = true;
      treeGroup.add(cone);
    }

    // Hero outer branch reaching directly from trunk to exact hatPerchPos (sky-framed!)
    const bx = hp.x - tp.x;
    const by = hp.yOff - 0.06;
    const bz = hp.z - tp.z;
    const bOrigin = new THREE.Vector3(0, by - 0.52, 0);
    const bTip = new THREE.Vector3(bx, by, bz);
    const bDir = new THREE.Vector3().subVectors(bTip, bOrigin);
    const bLen = bDir.length();
    const branchGeo = new THREE.CylinderGeometry(0.045, 0.115, bLen, 7);
    branchGeo.translate(0, bLen * 0.5, 0);
    const branch = new THREE.Mesh(branchGeo, barkMat);
    branch.position.copy(bOrigin);
    branch.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), bDir.clone().normalize());
    branch.castShadow = true;
    treeGroup.add(branch);

    // Small twig fork near the branch tip where the hat sits perched
    const twig = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.032, 0.48, 5), barkMat);
    twig.position.set(bx * 0.86, by + 0.08, bz * 0.86);
    twig.rotation.set(0.45, 0.3, -0.55);
    treeGroup.add(twig);

    // Pine tuft on the trunk side of the branch (NOT blocking the outer hat tip!)
    const bTuft = new THREE.Mesh(new THREE.ConeGeometry(0.85, 1.35, 6), needleMat);
    bTuft.position.set(bx * 0.42, by + 0.12, bz * 0.42);
    bTuft.rotation.z = 0.28;
    treeGroup.add(bTuft);

    root.add(treeGroup);
    // Solid trunk collider only (outer branch & hat are NON-COLLIDING so zero branch-snagging!)
    let hatTreeBody = null;
    if (ctx && typeof ctx.addColliderBox === 'function') {
      hatTreeBody = ctx.addColliderBox(tp.x, gy + 2.5, tp.z, 0.42, 2.5, 0.42, 0, true);
    }
    // Register hero hat tree as breakable ONLY AFTER the brown hat has been grabbed (`hasNeighborHat`)!
    if (typeof registerBreakableHeroTree === 'function') {
      registerBreakableHeroTree({
        id: 'east_forest_hat_tree',
        group: treeGroup,
        colliderBody: hatTreeBody,
        x: tp.x, y: gy, z: tp.z,
        sc: 1.15,
        mass: 240,
        isProtected: () => {
          const fl = _efFlags();
          return !(fl.hasNeighborHat || fl.neighborHatReturned);
        },
        protectedMsg: 'the neighbor\'s hat is still up there — grab it first',
      });
    }

    // ---- Stuck Brown Hat (NON-COLLIDING, zero Cannon.js body!) ----
    const flags = _efFlags();
    const hatGroup = _buildBrownHatMesh('EAST_FOREST_STUCK_HAT');
    const perchPos = new THREE.Vector3(hp.x, gy + hp.yOff, hp.z);
    hatGroup.position.copy(perchPos);
    hatGroup.rotation.set(0.18, 0.62, -0.24); // tilted naturally on the branch tip
    hatGroup.scale.setScalar(1.22);           // slightly crisp readable silhouette from trail distance

    // Invisible generous hit proxy sphere for comfortable TK targeting from trail (no glow, no physics)
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    _efMaterials.push(hitMat);
    const hitMesh = new THREE.Mesh(new THREE.SphereGeometry(0.56, 8, 6), hitMat);
    hitMesh.position.set(0, 0.04, 0);
    hatGroup.add(hitMesh);

    const alreadyCollected = !!(flags.hasNeighborHat || flags.neighborHatReturned);
    hatGroup.visible = !alreadyCollected;
    root.add(hatGroup);

    _hat = {
      group: hatGroup,
      hitMesh,
      perchPos: perchPos.clone(),
      pos: perchPos.clone(),
      baseRot: hatGroup.rotation.clone(),
      state: alreadyCollected ? 'collected' : 'perched',
      glideT: 0,
      glideFrom: new THREE.Vector3(),
      glideCtrl: new THREE.Vector3(),
      holdT: 0,
      pullAccum: 0,
    };
  }

  // ---------- 2B. Scenic Lake Overlook Props (Bench + Moved Fishing Bucket + Moved NO LOITERING Sign) ----------
  function _buildLakeOverlookProps(root, mats, ctx) {
    const grp = new THREE.Group();
    grp.name = 'EAST_FOREST_LAKE_OVERLOOK_PROPS';

    const woodMat = new THREE.MeshStandardMaterial({ color: 0x67523e, roughness: 0.90, metalness: 0.03 });
    const darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x4b3b2d, roughness: 0.93, metalness: 0.02 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x2c3236, roughness: 0.60, metalness: 0.68 });
    const steelMat = (mats && mats.steelMat) ? mats.steelMat : ironMat;
    _efMaterials.push(woodMat, darkWoodMat, ironMat);

    // 1. Simple weathered wooden park bench facing south-southeast across East Lake
    {
      const bp = EAST_FOREST_CFG.overlookBenchPos;
      const by = _terrainY(bp.x, bp.z);
      const bench = new THREE.Group();
      bench.name = 'OVERLOOK_BENCH';
      bench.position.set(bp.x, by, bp.z);
      bench.rotation.y = bp.yaw;

      // Cast-iron/steel end legs + armrests
      for (const sx of [-0.76, 0.76]) {
        const fLeg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.44, 0.06), ironMat);
        fLeg.position.set(sx, 0.22, 0.19);
        fLeg.castShadow = fLeg.receiveShadow = true;
        bench.add(fLeg);

        const bLeg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.86, 0.06), ironMat);
        bLeg.position.set(sx, 0.43, -0.21);
        bLeg.rotation.x = -0.14;
        bLeg.castShadow = bLeg.receiveShadow = true;
        bench.add(bLeg);

        const seatBar = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.045, 0.46), ironMat);
        seatBar.position.set(sx, 0.42, -0.01);
        bench.add(seatBar);

        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.04, 0.42), darkWoodMat);
        arm.position.set(sx, 0.62, -0.02);
        arm.castShadow = true;
        bench.add(arm);

        const armPost = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.20, 0.045), ironMat);
        armPost.position.set(sx, 0.52, 0.17);
        bench.add(armPost);
      }

      // Weathered seat slats
      for (let i = 0; i < 3; i++) {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.045, 0.125), i === 1 ? darkWoodMat : woodMat);
        slat.position.set(0, 0.455, -0.12 + i * 0.145);
        slat.castShadow = slat.receiveShadow = true;
        bench.add(slat);
      }

      // Sloped backrest slats
      for (let i = 0; i < 3; i++) {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.11, 0.038), i === 1 ? woodMat : darkWoodMat);
        slat.position.set(0, 0.62 + i * 0.135, -0.24 - i * 0.019);
        slat.rotation.x = -0.14;
        slat.castShadow = slat.receiveShadow = true;
        bench.add(slat);
      }

      grp.add(bench);
      if (ctx && typeof ctx.addYawColliderBox === 'function') {
        ctx.addYawColliderBox(bp.x, by + 0.42, bp.z, 0.90, 0.42, 0.28, bp.yaw, true);
      }
    }

    // 2. Overturned galvanized metal fishing bucket (moved from bridge deck)
    {
      const pk = EAST_FOREST_CFG.overlookBucketPos;
      const py = _terrainY(pk.x, pk.z);
      const rTop = 0.165, rBot = 0.130, h = 0.30;
      const coneTilt = Math.atan2(rTop - rBot, h);

      const galvMat = new THREE.MeshStandardMaterial({
        color: 0x7b8082, roughness: 0.64, metalness: 0.58, side: THREE.DoubleSide,
      });
      const rustRimMat = new THREE.MeshStandardMaterial({
        color: 0x5c4234, roughness: 0.86, metalness: 0.34,
      });
      const darkInMat = new THREE.MeshStandardMaterial({
        color: 0x26292a, roughness: 0.94, metalness: 0.15,
      });
      _efMaterials.push(galvMat, rustRimMat, darkInMat);

      const bucketRoot = new THREE.Group();
      bucketRoot.name = 'OVERLOOK_OVERTURNED_BUCKET';
      bucketRoot.position.set(pk.x, py, pk.z);
      bucketRoot.rotation.y = pk.yaw;

      const bodyPivot = new THREE.Group();
      bodyPivot.position.y = ((rTop + rBot) * 0.5) * Math.cos(coneTilt) + 0.004;
      bodyPivot.rotation.z = Math.PI * 0.5 - coneTilt;

      const shell = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, 14, 1, true), galvMat);
      shell.castShadow = shell.receiveShadow = true;
      bodyPivot.add(shell);

      const bottomCap = new THREE.Mesh(new THREE.CircleGeometry(rBot - 0.002, 14), rustRimMat);
      bottomCap.rotation.x = Math.PI * 0.5;
      bottomCap.position.y = -h * 0.5 + 0.012;
      bodyPivot.add(bottomCap);

      const innerFloor = new THREE.Mesh(new THREE.CircleGeometry(rBot - 0.004, 14), darkInMat);
      innerFloor.rotation.x = -Math.PI * 0.5;
      innerFloor.position.y = -h * 0.5 + 0.016;
      bodyPivot.add(innerFloor);

      const lip = new THREE.Mesh(new THREE.TorusGeometry(rTop, 0.011, 7, 16), rustRimMat);
      lip.rotation.x = Math.PI * 0.5;
      lip.position.y = h * 0.5;
      lip.castShadow = true;
      bodyPivot.add(lip);

      const chime = new THREE.Mesh(new THREE.TorusGeometry(rBot, 0.008, 6, 14), rustRimMat);
      chime.rotation.x = Math.PI * 0.5;
      chime.position.y = -h * 0.5 + 0.006;
      bodyPivot.add(chime);

      const handle = new THREE.Mesh(new THREE.TorusGeometry(rTop + 0.012, 0.006, 5, 14, Math.PI), steelMat);
      handle.position.y = h * 0.5 - 0.025;
      handle.rotation.x = 0.88;
      handle.castShadow = true;
      bodyPivot.add(handle);

      bucketRoot.add(bodyPivot);
      grp.add(bucketRoot);
    }

    // 3. Weathered "NO LOITERING" steel signpost (moved from bridge deck)
    {
      const sp = EAST_FOREST_CFG.overlookSignPos;
      const sy = _terrainY(sp.x, sp.z);
      const drawSign = (c, s) => {
        const w = s, h = s;
        c.fillStyle = '#c8c8c3';
        c.fillRect(0, 0, w, h);
        const hFn = (ctx && typeof ctx.hash === 'function')
          ? ctx.hash
          : ((a, b) => Math.abs(Math.sin(a * 12.9898 + b * 78.233)));
        for (let i = 0; i < 650; i++) {
          const px = Math.floor(hFn(i, 13) * w);
          const py = Math.floor(hFn(i, 29) * h);
          const dark = hFn(i, 47) > 0.45;
          c.fillStyle = dark ? 'rgba(62,64,66,0.08)' : 'rgba(104,72,52,0.07)';
          c.fillRect(px, py, 2 + Math.floor(hFn(i, 53) * 4), 2 + Math.floor(hFn(i, 61) * 14));
        }
        c.strokeStyle = '#53473e';
        c.lineWidth = 10;
        c.strokeRect(5, 5, w - 10, h - 10);
        c.strokeStyle = '#1f2326';
        c.lineWidth = 8;
        c.strokeRect(18, 18, w - 36, h - 36);
        for (const [bx, by] of [[w * 0.5, 42], [w * 0.5, h - 42]]) {
          c.fillStyle = 'rgba(98,62,40,0.45)';
          c.fillRect(bx - 5, by, 10, 26);
          c.fillStyle = '#474c50';
          c.beginPath();
          c.arc(bx, by, 6, 0, Math.PI * 2);
          c.fill();
        }
        c.fillStyle = '#181b1e';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = 'bold 58px sans-serif';
        c.fillText('NO', w * 0.5, h * 0.39);
        c.font = 'bold 34px sans-serif';
        c.fillText('LOITERING', w * 0.5, h * 0.59);
      };

      let signTex = null;
      if (ctx && typeof ctx.makeCanvasTex === 'function') {
        signTex = ctx.makeCanvasTex(256, drawSign, true, 1, 1);
      } else if (typeof document !== 'undefined' && document.createElement) {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 256;
        const c2 = cv.getContext('2d');
        if (c2) drawSign(c2, 256);
        signTex = new THREE.CanvasTexture(cv);
        if (THREE.sRGBEncoding) signTex.encoding = THREE.sRGBEncoding;
        _efTextures.push(signTex);
      }
      if (signTex) signTex.wrapS = signTex.wrapT = THREE.ClampToEdgeWrapping;

      const signFaceMat = new THREE.MeshStandardMaterial({
        map: signTex, color: 0xffffff, roughness: 0.72, metalness: 0.24,
      });
      const signBackMat = new THREE.MeshStandardMaterial({
        color: 0x5c6266, roughness: 0.62, metalness: 0.64,
      });
      _efMaterials.push(signFaceMat, signBackMat);

      const signGroup = new THREE.Group();
      signGroup.name = 'OVERLOOK_SIGN_NO_LOITERING';
      signGroup.position.set(sp.x, sy, sp.z);
      signGroup.rotation.y = sp.yaw;

      const basePlate = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.025, 0.24), steelMat);
      basePlate.position.y = 0.0125;
      basePlate.castShadow = basePlate.receiveShadow = true;
      signGroup.add(basePlate);

      const postH = 2.38;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.044, postH, 8), signBackMat);
      post.position.y = postH * 0.5;
      post.castShadow = post.receiveShadow = true;
      signGroup.add(post);

      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.03, 8), steelMat);
      cap.position.y = postH + 0.01;
      signGroup.add(cap);

      const panelW = 0.68, panelH = 0.80, panelY = 1.90;
      const backing = new THREE.Mesh(new THREE.BoxGeometry(panelW, panelH, 0.018), signBackMat);
      backing.position.set(0, panelY, 0.052);
      backing.castShadow = backing.receiveShadow = true;
      signGroup.add(backing);

      const face = new THREE.Mesh(new THREE.PlaneGeometry(panelW - 0.01, panelH - 0.01), signFaceMat);
      face.position.set(0, panelY, 0.0625);
      face.receiveShadow = true;
      signGroup.add(face);

      for (const cy of [panelY - 0.24, panelY + 0.24]) {
        const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.045, 0.11), steelMat);
        clamp.position.set(0, cy, 0.008);
        signGroup.add(clamp);
      }

      grp.add(signGroup);
      if (ctx && typeof ctx.addColliderBox === 'function') {
        ctx.addColliderBox(sp.x, sy + 1.15, sp.z, 0.08, 1.15, 0.08, 0, true);
      }
    }

    root.add(grp);
  }

  // ---------- 3. Hidden Mentor Camp (Zero Campfire/Smoke, Concealed Dim Lantern) ----------
  function _buildHiddenMentorCamp(root, ctx) {
    const camp = EAST_FOREST_CFG.campPos;
    const gy = _terrainY(camp.x, camp.z);
    const campGroup = new THREE.Group();
    campGroup.name = 'EAST_FOREST_MENTOR_CAMP';
    campGroup.userData.destructionTier = 'story_protected';
    if (typeof registerStoryProtectedZone === 'function') {
      registerStoryProtectedZone({
        id: 'story_mentor_camp',
        parcelId: 'MENTOR_CAMP',
        label: 'Mentor Forest Camp',
        x: camp.x,
        y: gy + 1.4,
        z: camp.z,
        w: 7.0,
        h: 3.4,
        d: 7.0,
        yaw: 0,
      });
    }

    const poleMat = new THREE.MeshStandardMaterial({ color: 0x4c3c2d, roughness: 0.94, metalness: 0.02, flatShading: true });
    const tarpMat = new THREE.MeshStandardMaterial({ color: 0x3b4437, roughness: 0.91, metalness: 0.02, side: THREE.DoubleSide });
    const crateMat = new THREE.MeshStandardMaterial({ color: 0x5c4734, roughness: 0.90, metalness: 0.03 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x222528, roughness: 0.62, metalness: 0.72 });
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x62676a, roughness: 0.84, metalness: 0.04, flatShading: true });
    const boulderMat = new THREE.MeshStandardMaterial({ color: 0x4d544f, roughness: 0.92, metalness: 0.03, flatShading: true });
    _efMaterials.push(poleMat, tarpMat, crateMat, ironMat, stoneMat, boulderMat);

    // ---- A. Weathered Tarp Lean-To Shelter (south-east back side of camp, opening north-west toward gap) ----
    {
      const lt = new THREE.Group();
      lt.name = 'MENTOR_TARP_LEANTO';
      const lx = camp.x + 2.2, lz = camp.z + 2.0;
      const ly = _terrainY(lx, lz);
      lt.position.set(lx, ly, lz);
      lt.rotation.y = -2.55; // opens north-west toward the boulder, Mentor & incoming pine gap

      // Front ridge posts
      for (const sx of [-1.55, 1.55]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.058, 2.05, 6), poleMat);
        post.position.set(sx, 1.0, 0.82);
        post.castShadow = true;
        lt.add(post);
        // Back low stakes
        const backPost = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.045, 0.78, 6), poleMat);
        backPost.position.set(sx, 0.36, -1.12);
        lt.add(backPost);
        // Sloped side rafters
        const raf = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.042, 2.48, 6), poleMat);
        raf.position.set(sx, 1.24, -0.15);
        raf.rotation.x = 1.04;
        lt.add(raf);
      }
      // Horizontal ridge pole
      const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.048, 3.45, 6), poleMat);
      ridge.rotation.z = Math.PI * 0.5;
      ridge.position.set(0, 1.96, 0.80);
      lt.add(ridge);

      // Sloped weathered canvas tarp (gentle sag in center)
      const tarpGeo = new THREE.PlaneGeometry(3.35, 2.55, 6, 4);
      const tp = tarpGeo.attributes.position;
      for (let i = 0; i < tp.count; i++) {
        const vx = tp.getX(i), vy = tp.getY(i);
        const sag = -0.09 * Math.cos((vx / 1.7) * Math.PI * 0.5) * Math.cos((vy / 1.3) * Math.PI * 0.5);
        tp.setZ(i, sag);
      }
      tarpGeo.computeVertexNormals();
      const tarp = new THREE.Mesh(tarpGeo, tarpMat);
      tarp.position.set(0, 1.26, -0.16);
      tarp.rotation.x = -0.53;
      tarp.castShadow = tarp.receiveShadow = true;
      lt.add(tarp);

      // Rolled wool bedroll tucked underneath
      const rollMat = new THREE.MeshStandardMaterial({ color: 0x4b423b, roughness: 0.94, metalness: 0.0 });
      _efMaterials.push(rollMat);
      const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.19, 1.35, 10), rollMat);
      roll.rotation.z = Math.PI * 0.5;
      roll.position.set(0.1, 0.18, -0.45);
      roll.castShadow = true;
      lt.add(roll);

      campGroup.add(lt);
      if (ctx && typeof ctx.addYawColliderBox === 'function') {
        ctx.addYawColliderBox(lx, ly + 0.9, lz, 1.65, 0.9, 1.05, -0.58, true);
      }
    }

    // ---- B. Wood Crate & Rough Plank Bench ----
    {
      const cx = camp.x - 1.9, cz = camp.z + 1.4;
      const cy = _terrainY(cx, cz);
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.54, 0.58), crateMat);
      crate.position.set(cx, cy + 0.27, cz);
      crate.rotation.y = 0.34;
      crate.castShadow = crate.receiveShadow = true;
      campGroup.add(crate);

      // Rough timber bench next to crate
      const bx = camp.x - 1.4, bz = camp.z + 2.35;
      const by = _terrainY(bx, bz);
      const bench = new THREE.Group();
      bench.position.set(bx, by, bz);
      bench.rotation.y = 0.42;
      const plank = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.075, 0.36), crateMat);
      plank.position.y = 0.44;
      plank.castShadow = plank.receiveShadow = true;
      bench.add(plank);
      for (const sx of [-0.52, 0.52]) {
        const stump = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.42, 7), poleMat);
        stump.position.set(sx, 0.21, 0);
        stump.castShadow = true;
        bench.add(stump);
      }
      campGroup.add(bench);
    }

    // ---- C. Concealed Dim Warm Lantern (tucked inside pine cover, shielded on west side!) ----
    {
      const lp = EAST_FOREST_CFG.lanternPos;
      const ly = _terrainY(lp.x, lp.z);
      const lan = new THREE.Group();
      lan.name = 'MENTOR_CONCEALED_LANTERN';
      lan.position.set(lp.x, ly + lp.yOff, lp.z);

      // Sitting on a mossy low log stump tucked right beside the lean-to & pine cover
      const stump = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.24, lp.yOff, 8), poleMat);
      stump.position.y = -lp.yOff * 0.5;
      stump.castShadow = true;
      lan.add(stump);

      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.11, 0.055, 10), ironMat);
      base.position.y = 0.028;
      lan.add(base);

      const cap = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.09, 10), ironMat);
      cap.position.y = 0.285;
      lan.add(cap);

      // Partial dark-iron baffle shielding west & south-east while letting a faint warm sliver peek
      // north-northwest between the pine trunks toward the subtle cairn gap when unlocked
      const shield = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.092, 0.20, 10, 1, true, Math.PI * 0.95, Math.PI * 1.25), ironMat);
      shield.position.y = 0.15;
      lan.add(shield);

      // Warm dim glowing wick glass core
      const coreMat = new THREE.MeshStandardMaterial({
        color: 0xffe0a8,
        emissive: 0xff9a3c,
        emissiveIntensity: 1.45,
        roughness: 0.35,
      });
      _efMaterials.push(coreMat);
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.054, 0.16, 10), coreMat);
      core.position.y = 0.145;
      lan.add(core);
      _lanternCore = core;

      // Single dim warm PointLight — short falloff (distance 9.4m) so only a faint sliver peeks
      // through the pine gap when unlocked while lighting the boulder & Mentor softly
      const pLight = new THREE.PointLight(0xffb464, 1.38, 9.4, 2.0);
      pLight.position.set(-0.08, 0.22, -0.08);
      lan.add(pLight);
      _lanternLight = pLight;

      campGroup.add(lan);
    }

    // ---- D. Single Subtle River-Stone Cairn at Narrow South Pine Gap (zero beacons) ----
    const gc = EAST_FOREST_CFG.gapCairnPos;
    const cairnSpots = [
      { x: gc.x, z: gc.z, name: 'MENTOR_CAIRN_GAP' },
    ];
    for (const cs of cairnSpots) {
      const cg = new THREE.Group();
      cg.name = cs.name;
      cg.position.set(cs.x, _terrainY(cs.x, cs.z), cs.z);
      let yAcc = 0;
      const radii = [0.22, 0.175, 0.14, 0.105, 0.072];
      const heights = [0.095, 0.082, 0.074, 0.064, 0.052];
      for (let k = 0; k < radii.length; k++) {
        const st = new THREE.Mesh(new THREE.DodecahedronGeometry(radii[k], 1), stoneMat);
        st.scale.set(1.08, heights[k] / radii[k], 0.94);
        st.position.set((k % 2 === 0 ? 0.008 : -0.008), yAcc + heights[k] * 0.45, 0);
        st.rotation.y = k * 0.9;
        st.castShadow = st.receiveShadow = true;
        cg.add(st);
        yAcc += heights[k] * 0.84;
      }
      campGroup.add(cg);
    }

    // ---- E. Flat Mossy Boulder Beside Mentor + Balanced Stones + Hero TK-Proof River Stone ----
    {
      const bp = EAST_FOREST_CFG.boulderPos;
      const by = _terrainY(bp.x, bp.z);
      const bGeo = new THREE.CylinderGeometry(0.76, 0.92, 0.56, 11);
      const bPos = bGeo.attributes.position;
      for (let i = 0; i < bPos.count; i++) {
        const vx = bPos.getX(i), vy = bPos.getY(i), vz = bPos.getZ(i);
        const w = 0.88 + 0.18 * Math.sin(vx * 3.8 + vz * 2.9);
        // Keep top surface cleanly flat for balanced stones
        bPos.setXYZ(i, vx * w, vy > 0.24 ? 0.28 : vy, vz * w);
      }
      bGeo.computeVertexNormals();
      const boulder = new THREE.Mesh(bGeo, boulderMat);
      boulder.position.set(bp.x, by + 0.24, bp.z);
      boulder.castShadow = boulder.receiveShadow = true;
      boulder.name = 'MENTOR_FLAT_BOULDER';
      campGroup.add(boulder);

      const topY = by + 0.52;
      // Three small static balanced stones on the back-left edge of the boulder
      const staticStones = [
        { ox: -0.34, oz: -0.18, r: 0.085, h: 0.042 },
        { ox: -0.33, oz: -0.17, r: 0.058, h: 0.032, yOff: 0.038 },
        { ox:  0.28, oz: -0.24, r: 0.072, h: 0.038 },
      ];
      for (const ss of staticStones) {
        const m = new THREE.Mesh(new THREE.DodecahedronGeometry(ss.r, 1), stoneMat);
        m.scale.set(1.1, ss.h / ss.r, 0.92);
        m.position.set(bp.x + ss.ox, topY + (ss.yOff || 0) + ss.h * 0.45, bp.z + ss.oz);
        m.castShadow = true;
        campGroup.add(m);
      }

      // Hero TK-Proof River Stone (smooth dark river cobble that silently floats during reveal cutscene)
      const heroStoneMat = new THREE.MeshStandardMaterial({
        color: 0x6f767a, roughness: 0.62, metalness: 0.08, flatShading: true,
      });
      _efMaterials.push(heroStoneMat);
      const heroStone = new THREE.Mesh(new THREE.DodecahedronGeometry(0.115, 1), heroStoneMat);
      heroStone.scale.set(1.22, 0.66, 0.98);
      const stoneBasePos = new THREE.Vector3(bp.x + 0.05, topY + 0.075, bp.z + 0.06);
      heroStone.position.copy(stoneBasePos);
      heroStone.castShadow = true;
      heroStone.name = 'MENTOR_TK_PROOF_STONE';
      campGroup.add(heroStone);

      // Subtle dust/pebble trickle particles for the silent TK-proof stone lift
      const pCount = 26;
      const pPos = new Float32Array(pCount * 3);
      const pVel = new Float32Array(pCount * 3);
      const pLife = new Float32Array(pCount);
      for (let i = 0; i < pCount; i++) {
        pPos[i * 3] = stoneBasePos.x;
        pPos[i * 3 + 1] = stoneBasePos.y - 10;
        pPos[i * 3 + 2] = stoneBasePos.z;
        pLife[i] = 0;
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
      const pMat = new THREE.PointsMaterial({
        color: 0xb9b09f,
        size: 0.042,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      });
      _efMaterials.push(pMat);
      const dustPoints = new THREE.Points(pGeo, pMat);
      dustPoints.visible = false;
      dustPoints.frustumCulled = false;
      campGroup.add(dustPoints);

      _proofStone = {
        mesh: heroStone,
        basePos: stoneBasePos,
        dustPoints,
        dustPos: pPos,
        dustVel: pVel,
        dustLife: pLife,
        active: false,
        phaseT: 0,
        humLevel: 0,
      };
    }

    root.add(campGroup);
  }

  // ---------- 4. Public Build & Dispose ----------
  function buildEastForest(root, mats, ctx) {
    disposeEastForest();
    _efCtx = ctx || null;
    if (!root || typeof THREE === 'undefined') return null;

    const efRoot = new THREE.Group();
    efRoot.name = 'EAST_FOREST_EXPANSION_ROOT';

    _buildTrailAndForest(efRoot, mats, ctx);
    _buildHeroHatTreeAndHat(efRoot, ctx);
    _buildLakeOverlookProps(efRoot, mats, ctx);
    _buildHiddenMentorCamp(efRoot, ctx);

    // Sync one-shot narrative state from persisted story flags
    const flags = _efFlags();
    _neighborCalloutDone = !!(flags.neighborCalloutDone || flags.hasNeighborHat || flags.neighborHatReturned);
    _neighborRelocated = !!((flags.neighborRelocated || (_hasVisitedNorthLiaison() && flags.neighborHatReturned)) && !flags.mentorRevealed);
    _neighborRumorCalloutDone = !!(flags.neighborRumorCalloutDone || flags.heardForestRumor || flags.mentorRevealed);
    _neighborRumorDone = !!(flags.heardForestRumor || _hasHeardForestRumor() || flags.mentorRevealed);
    _mentorHeyPlayed = !!(flags.mentorHeyPlayed || flags.mentorRevealed);
    _neighborCalloutArmedT = 0;
    _mentorHeyTimer = -1;
    _mentorHeyPostDelay = 0;

    // Older Neighbor NPC (original gateway sidewalk, or already relocated east if persisted before Mentor reveal)
    const startNeighborPos = _neighborRelocated ? EAST_FOREST_CFG.neighborEastPos : EAST_FOREST_CFG.neighborPos;
    _neighbor = _buildHumanNpc(
      EAST_FOREST_CFG.neighborModel,
      startNeighborPos,
      startNeighborPos.yaw,
      'EAST_FOREST_OLDER_NEIGHBOR',
      { canWearReturnedHat: true }
    );
    efRoot.add(_neighbor.root);

    // Hidden Mentor NPC (standing calmly beside flat boulder & lean-to)
    _mentor = _buildHumanNpc(
      EAST_FOREST_CFG.mentorModel,
      EAST_FOREST_CFG.mentorPos,
      EAST_FOREST_CFG.mentorPos.yaw,
      'EAST_FOREST_MENTOR',
      { beanie: true }
    );
    efRoot.add(_mentor.root);

    // Gate Mentor visibility & concealed lantern lighting immediately behind STORY_FLAGS
    _syncMentorAvailability(0);

    root.add(efRoot);
    _efRoot = efRoot;
    _efBuilt = true;
    return efRoot;
  }

  function disposeEastForest() {
    _stopEfVoice();
    _closeChoiceCard();
    if (_cutscene.active) {
      _cutscene.active = false;
      _cutscene.choiceOpen = false;
      if (typeof document !== 'undefined') {
        const hud = document.getElementById('hud');
        if (hud) hud.classList.remove('cutscene');
      }
    }
    if (_efRoot && _efRoot.parent) {
      _efRoot.parent.remove(_efRoot);
      _efRoot.traverse(o => {
        if (o.geometry && typeof o.geometry.dispose === 'function') {
          try { o.geometry.dispose(); } catch (_) {}
        }
      });
    }
    for (const m of _efMaterials) { try { m.dispose(); } catch (_) {} }
    for (const t of _efTextures) { try { t.dispose(); } catch (_) {} }
    _efMaterials.length = 0;
    _efTextures.length = 0;
    _efRoot = null;
    _neighbor = null;
    _mentor = null;
    _hat = null;
    _proofStone = null;
    _lanternLight = null;
    _lanternCore = null;
    _efBuilt = false;
  }

  // ---------- 5. Live First-Person TK Hat Targeting, Seize & Smooth Pull Glide ----------
  const _pickVec = new THREE.Vector3();
  const _pickTo = new THREE.Vector3();

  function eastForestHatPick(raycaster, maxRange) {
    if (!_hat || _hat.state !== 'perched' || !_hat.group || !_hat.group.visible) return null;
    const range = Math.max(12, maxRange || 16);
    const origin = raycaster.ray.origin;
    const dir = raycaster.ray.direction;
    _pickTo.subVectors(_hat.pos, origin);
    const proj = _pickTo.dot(dir);
    if (proj <= 0.4 || proj > range) return null;
    _pickVec.copy(origin).addScaledVector(dir, proj);
    const perpDist = _pickVec.distanceTo(_hat.pos);
    // Comfortable analytic sphere pick radius (0.62m) so aiming at the hat on the branch feels crisp
    if (perpDist > 0.62) return null;
    return {
      kind: 'story_hat',
      rec: _hat,
      point: _hat.pos.clone(),
      dist: proj,
      body: null,
      dims: [0.56, 0.30, 0.56],
    };
  }

  function eastForestHatSeize() {
    if (!_hat || _hat.state !== 'perched') return false;
    _hat.state = 'held';
    _hat.holdT = 0;
    _hat.pullAccum = 0;
    if (typeof audioGrab === 'function') audioGrab(2);
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('grab', 0.72);
    return true;
  }

  // Triggered when player scrolls wheel back, presses RMB pull, or gently holds/tugs the grabbed hat
  function eastForestHatTriggerPull() {
    if (!_hat || (_hat.state !== 'held' && _hat.state !== 'perched')) return false;
    _hat.state = 'gliding';
    _hat.glideT = 0;
    _hat.glideFrom.copy(_hat.group.position);

    // Compute clean elevated mid-control point arcing gently off the outer branch toward the player
    const camP = new THREE.Vector3();
    if (typeof camera !== 'undefined' && camera) camera.getWorldPosition(camP);
    else if (typeof player !== 'undefined' && player && player.pos) camP.copy(player.pos).add(new THREE.Vector3(0, 1.55, 0));
    _hat.glideCtrl.lerpVectors(_hat.glideFrom, camP, 0.45);
    _hat.glideCtrl.y += 0.52;

    if (typeof audioGrab === 'function') audioGrab(3);
    if (typeof fpTriggerImpulse === 'function') fpTriggerImpulse('pull', 0.82);
    if (typeof fxGrabBurst === 'function') {
      try { fxGrabBurst(_hat.glideFrom); } catch (_) {}
    }
    return true;
  }

  function eastForestHatRelease() {
    if (!_hat) return;
    if (_hat.state === 'held') {
      // If released after a brief tug (>0.22s), smoothly finish pulling it in; otherwise let it stay perched
      if (_hat.holdT >= 0.22 || _hat.pullAccum > 0.1) {
        eastForestHatTriggerPull();
      } else {
        _hat.state = 'perched';
        _hat.group.position.copy(_hat.perchPos);
        _hat.pos.copy(_hat.perchPos);
      }
    }
  }

  function eastForestHatScroll(deltaY) {
    if (!_hat || _hat.state !== 'held') return false;
    // Scrolling back (deltaY > 0) pulls the hat smoothly off the branch directly to the player
    if (deltaY > 0) {
      eastForestHatTriggerPull();
      return true;
    }
    return false;
  }

  function _completeHatRetrieval() {
    if (!_hat) return;
    _hat.state = 'collected';
    _hat.group.visible = false;
    if (typeof tk !== 'undefined' && tk && tk.held && tk.held.kind === 'story_hat') {
      tk.held = null;
    }
    const flags = _efFlags();
    flags.hasNeighborHat = true;
    _saveFlags();

    if (typeof audioUi === 'function') audioUi();
    if (typeof uiToast === 'function') {
      uiToast('BROWN HAT', 'return it to the neighbor by the bridge');
    }
    // Note: Mentor "Hey." is NO LONGER fired on hat pickup — it only triggers once
    // STORY_FLAGS unlock the Mentor and the player enters the clearing bend near him.
  }

  // ---------- 6. Clean 2-Option Dan Choice Card UI ----------
  function _ensureChoiceCard() {
    if (_choiceEl || typeof document === 'undefined' || !document.body) return _choiceEl;
    const wrap = document.createElement('div');
    wrap.id = 'mentorChoiceCard';
    wrap.className = 'hidden';
    wrap.innerHTML =
      '<div class="mc-prompt">WHO IS DAN TO YOU?</div>' +
      '<div class="mc-opts">' +
      '  <button type="button" class="mc-btn" data-choice="told">' +
      '    <span class="mc-key">1</span>' +
      '    <span class="mc-copy"><b>Tell him</b><small>"That\'s Dan. An old friend — he\'s an enforcer now, but he got me across."</small></span>' +
      '  </button>' +
      '  <button type="button" class="mc-btn" data-choice="dodged">' +
      '    <span class="mc-key">2</span>' +
      '    <span class="mc-copy"><b>Lie / dodge</b><small>"Just a guard on the bridge. I don\'t know him."</small></span>' +
      '  </button>' +
      '</div>';
    document.body.appendChild(wrap);
    wrap.querySelectorAll('.mc-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        _selectDanChoice(btn.dataset.choice);
      });
    });
    _choiceEl = wrap;
    return wrap;
  }

  function _openChoiceCard() {
    const el = _ensureChoiceCard();
    _cutscene.choiceOpen = true;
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
        if (!_cutscene.choiceOpen) return;
        if (e.code === 'Digit1' || e.code === 'Numpad1') {
          e.preventDefault();
          _selectDanChoice('told');
        } else if (e.code === 'Digit2' || e.code === 'Numpad2') {
          e.preventDefault();
          _selectDanChoice('dodged');
        }
      };
      window.addEventListener('keydown', _choiceKeyHandler);
    }
  }

  function _closeChoiceCard() {
    _cutscene.choiceOpen = false;
    if (_choiceEl) _choiceEl.classList.add('hidden');
    if (_choiceKeyHandler && typeof window !== 'undefined') {
      window.removeEventListener('keydown', _choiceKeyHandler);
      _choiceKeyHandler = null;
    }
    if (typeof uiModalOpen !== 'undefined') {
      try { uiModalOpen = false; } catch (_) {}
    }
  }

  function _selectDanChoice(choice) {
    if (!_cutscene.active || _cutscene.phase !== 'choice') return;
    if (choice !== 'told' && choice !== 'dodged') return;
    _closeChoiceCard();
    if (typeof audioUi === 'function') audioUi();

    _cutscene.choiceMade = choice;
    _cutscene.phase = 'reply';
    _cutscene.t = 0;

    const flags = _efFlags();
    flags.mentorDanChoice = choice;
    flags.mentorRevealed = true;
    _saveFlags();

    // Subtle posture tightening when told about Dan
    if (_mentor && choice === 'told') {
      _mentor.tenseAmt = 1.0;
    }

    const replyLine = (choice === 'told') ? EF_LINES.mentor_reply_told : EF_LINES.mentor_reply_dodged;
    _cutscene.lineWait = (replyLine.dur || 8.0) + 1.4;
    _playEfLine(replyLine, () => {
      if (_cutscene.active && _cutscene.phase === 'reply') {
        _cutscene.phase = 'cam_out';
        _cutscene.t = 0;
        _hideSubtitle();
      }
    });
  }

  // ---------- 7. Brief Focused Mentor Reveal Cutscene (One-Shot) ----------
  function _startMentorCutscene() {
    if (_cutscene.active || !_mentor || !_proofStone || !_isMentorUnlocked()) return;
    const flags = _efFlags();
    if (flags.mentorRevealed) return;

    _stopEfVoice();
    _cutscene.active = true;
    _cutscene.phase = 'cam_in';
    _cutscene.t = 0;
    _cutscene.lineIdx = 0;
    _cutscene.choiceMade = null;
    _cutscene.choiceOpen = false;

    // Build grounded line sequence
    const intro1 = flags.hasNeighborHat ? EF_LINES.mentor_intro_1 : EF_LINES.mentor_intro_1_nohat;
    _cutscene.lines = [intro1, EF_LINES.mentor_intro_2, EF_LINES.mentor_intro_3];

    if (typeof camera !== 'undefined' && camera) {
      _cutscene.savedCamPos.copy(camera.position);
      _cutscene.savedCamQuat.copy(camera.quaternion);
    }
    if (typeof player !== 'undefined' && player) {
      _cutscene.savedYaw = player.yaw || 0;
      _cutscene.savedPitch = player.pitch || 0;
      if (player.vel) player.vel.set(0, 0, 0);
    }

    // Compose calm medium shot: Mentor calmly standing right-of-center, flat boulder + stone left-of-center
    const mp = _mentor.pos;
    const bp = _proofStone.basePos;
    const midX = (mp.x + bp.x) * 0.5;
    const midZ = (mp.z + bp.z) * 0.5;
    _cutscene.targetCamPos.set(midX - 2.35, mp.y + 1.48, midZ - 2.75);
    _cutscene.targetLookAt.set(midX + 0.15, mp.y + 1.18, midZ + 0.15);

    // Face Mentor calmly toward the player/camera
    _mentor.baseYaw = Math.atan2(_cutscene.targetCamPos.x - mp.x, _cutscene.targetCamPos.z - mp.z);

    // Hide HUD cleanly & drop any held TK object
    if (typeof tk !== 'undefined' && tk && tk.held && typeof releaseHeld === 'function') {
      try { releaseHeld(0); } catch (_) {}
    }
    if (typeof document !== 'undefined') {
      const hud = document.getElementById('hud');
      if (hud) hud.classList.add('cutscene');
    }
    if (typeof uiSetInteract === 'function') uiSetInteract('');

    // Arm silent TK-proof floating stone right after camera settles
    _proofStone.active = false;
    _proofStone.phaseT = 0;
    _proofStone.humLevel = 0;
  }

  function _finishMentorCutscene() {
    _closeChoiceCard();
    _hideSubtitle();
    _cutscene.active = false;
    _cutscene.phase = 'idle';

    if (_proofStone) {
      _proofStone.active = false;
      _proofStone.humLevel = 0;
      _proofStone.mesh.position.copy(_proofStone.basePos);
      _proofStone.dustPoints.visible = false;
    }

    if (typeof camera !== 'undefined' && camera && typeof player !== 'undefined' && player) {
      // Face player cleanly toward the Mentor on exit
      const mp = _mentor ? _mentor.pos : EAST_FOREST_CFG.mentorPos;
      player.yaw = Math.atan2(-(mp.x - player.pos.x), -(mp.z - player.pos.z));
      player.pitch = -0.04;
      camera.position.set(player.pos.x, player.pos.y + (player.eyeH || 1.68), player.pos.z);
      camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
    }

    if (typeof document !== 'undefined') {
      const hud = document.getElementById('hud');
      if (hud) hud.classList.remove('cutscene');
      const pause = document.getElementById('pauseOverlay');
      if (pause) pause.style.display = 'none';
      // Re-acquire pointer lock cleanly if allowed by browser gesture, otherwise stay ready for click
      if (typeof renderer !== 'undefined' && renderer && renderer.domElement && renderer.domElement.requestPointerLock) {
        try {
          const p = renderer.domElement.requestPointerLock();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      }
    }

    const flags = _efFlags();
    flags.mentorRevealed = true;
    _saveFlags();

    if (typeof awardXP === 'function') {
      try { awardXP(50, 'HIDEOUT FOUND'); } catch (_) {}
    } else if (typeof uiToast === 'function') {
      uiToast('STRANGER IN THE PINES', 'return when you are ready to train');
    }
  }

  function _updateProofStone(dt, time) {
    if (!_proofStone) return;
    if (!_proofStone.active) {
      _proofStone.humLevel = Math.max(0, _proofStone.humLevel - dt * 2.5);
      return;
    }
    _proofStone.phaseT += dt;
    const dur = 3.6;
    const u = Math.min(1, _proofStone.phaseT / dur);

    // Smooth lift (0..0.32), quiet hover (0.32..0.72), gentle settle back down (0.72..1.0)
    let lift = 0;
    if (u < 0.32) {
      lift = _ease(u / 0.32);
    } else if (u < 0.72) {
      lift = 1.0 + Math.sin((u - 0.32) * Math.PI * 5.0) * 0.045;
    } else {
      lift = 1.0 - _ease((u - 0.72) / 0.28);
    }

    const maxLift = 0.66;
    _proofStone.mesh.position.set(
      _proofStone.basePos.x + Math.sin(time * 1.4) * 0.015 * lift,
      _proofStone.basePos.y + lift * maxLift,
      _proofStone.basePos.z + Math.cos(time * 1.1) * 0.015 * lift
    );
    _proofStone.mesh.rotation.y += dt * 0.55 * lift;
    _proofStone.mesh.rotation.x = Math.sin(time * 1.2) * 0.14 * lift;
    _proofStone.humLevel = Math.max(0, Math.min(1, lift));

    // Faint dust / pebble trickle falling softly from the floating stone
    const posArr = _proofStone.dustPos;
    const velArr = _proofStone.dustVel;
    const lifeArr = _proofStone.dustLife;
    const pCount = lifeArr.length;
    const sx = _proofStone.mesh.position.x;
    const sy = _proofStone.mesh.position.y;
    const sz = _proofStone.mesh.position.z;
    _proofStone.dustPoints.visible = lift > 0.05;

    for (let i = 0; i < pCount; i++) {
      lifeArr[i] -= dt;
      if (lifeArr[i] <= 0 && lift > 0.15 && Math.random() < dt * 7.5) {
        lifeArr[i] = 0.55 + Math.random() * 0.55;
        const a = Math.random() * Math.PI * 2;
        const r = 0.03 + Math.random() * 0.09;
        posArr[i * 3]     = sx + Math.cos(a) * r;
        posArr[i * 3 + 1] = sy - 0.04 + Math.random() * 0.04;
        posArr[i * 3 + 2] = sz + Math.sin(a) * r;
        velArr[i * 3]     = Math.cos(a) * 0.04;
        velArr[i * 3 + 1] = -0.35 - Math.random() * 0.35;
        velArr[i * 3 + 2] = Math.sin(a) * 0.04;
      } else if (lifeArr[i] > 0) {
        velArr[i * 3 + 1] -= 1.4 * dt;
        posArr[i * 3]     += velArr[i * 3] * dt;
        posArr[i * 3 + 1] += velArr[i * 3 + 1] * dt;
        posArr[i * 3 + 2] += velArr[i * 3 + 2] * dt;
        if (posArr[i * 3 + 1] < _proofStone.basePos.y - 0.06) {
          lifeArr[i] = 0;
          posArr[i * 3 + 1] = _proofStone.basePos.y - 10;
        }
      } else {
        posArr[i * 3 + 1] = _proofStone.basePos.y - 10;
      }
    }
    _proofStone.dustPoints.geometry.attributes.position.needsUpdate = true;

    if (u >= 1.0) {
      _proofStone.active = false;
      _proofStone.humLevel = 0;
      _proofStone.mesh.position.copy(_proofStone.basePos);
      _proofStone.dustPoints.visible = false;
    }
  }

  const _camTmpPos = new THREE.Vector3();
  const _camTmpMat = new THREE.Matrix4();
  const _camTmpQuat = new THREE.Quaternion();
  const _camUp = new THREE.Vector3(0, 1, 0);

  function _updateMentorCutscene(dt, time) {
    if (!_cutscene.active || typeof camera === 'undefined' || !camera) return;
    _cutscene.t += dt;

    // Gentle framing target quaternion
    _camTmpMat.lookAt(_cutscene.targetCamPos, _cutscene.targetLookAt, _camUp);
    _camTmpQuat.setFromRotationMatrix(_camTmpMat);

    if (_cutscene.phase === 'cam_in') {
      const k = _ease(_cutscene.t / 0.95);
      camera.position.lerpVectors(_cutscene.savedCamPos, _cutscene.targetCamPos, k);
      camera.quaternion.slerpQuaternions(_cutscene.savedCamQuat, _camTmpQuat, k);
      if (_cutscene.t >= 0.95) {
        _cutscene.phase = 'proof';
        _cutscene.t = 0;
        if (_proofStone) {
          _proofStone.active = true;
          _proofStone.phaseT = 0;
        }
      }
      return;
    }

    // Subtle organic breathing camera drift during proof / dialogue / choice / reply
    if (_cutscene.phase === 'proof' || _cutscene.phase === 'dialogue' ||
        _cutscene.phase === 'choice' || _cutscene.phase === 'reply') {
      _camTmpPos.copy(_cutscene.targetCamPos);
      _camTmpPos.x += Math.sin(time * 0.42) * 0.04;
      _camTmpPos.y += Math.sin(time * 0.65) * 0.02;
      camera.position.copy(_camTmpPos);
      camera.lookAt(_cutscene.targetLookAt);
    }

    if (_cutscene.phase === 'proof') {
      // Quiet silent TK proof: single river stone lifts, hovers, settles while Mentor stands still
      if (_cutscene.t >= 3.75) {
        _cutscene.phase = 'dialogue';
        _cutscene.t = 0;
        _cutscene.lineIdx = 0;
        _playNextCutsceneLine();
      }
      return;
    }

    if (_cutscene.phase === 'dialogue') {
      // Safety fallback timeout if speechSynthesis fails to fire onend in headless/muted browser
      _cutscene.lineWait -= dt;
      if (_cutscene.lineWait <= 0 && !_voiceSpeaking) {
        _advanceCutsceneLine();
      }
      return;
    }

    if (_cutscene.phase === 'reply') {
      _cutscene.lineWait -= dt;
      if (_cutscene.lineWait <= 0) {
        _cutscene.phase = 'cam_out';
        _cutscene.t = 0;
        _hideSubtitle();
      }
      return;
    }

    if (_cutscene.phase === 'cam_out') {
      const k = _ease(_cutscene.t / 0.78);
      const returnPos = (typeof player !== 'undefined' && player)
        ? new THREE.Vector3(player.pos.x, player.pos.y + (player.eyeH || 1.68), player.pos.z)
        : _cutscene.savedCamPos;
      camera.position.lerpVectors(_cutscene.targetCamPos, returnPos, k);
      camera.quaternion.slerpQuaternions(_camTmpQuat, _cutscene.savedCamQuat, k);
      if (_cutscene.t >= 0.78) {
        _finishMentorCutscene();
      }
    }
  }

  function _playNextCutsceneLine() {
    if (!_cutscene.active || _cutscene.phase !== 'dialogue') return;
    if (_cutscene.lineIdx >= _cutscene.lines.length) {
      _cutscene.phase = 'choice';
      _cutscene.t = 0;
      _openChoiceCard();
      return;
    }
    const line = _cutscene.lines[_cutscene.lineIdx];
    _cutscene.lineWait = (line.dur || 4.5) + 1.5;
    _playEfLine(line, () => {
      if (_cutscene.active && _cutscene.phase === 'dialogue') {
        _advanceCutsceneLine();
      }
    });
  }

  function _advanceCutsceneLine() {
    _cutscene.lineIdx++;
    _playNextCutsceneLine();
  }

  // ---------- 8. Hat Return Beat (In-World, NO Cutscene) ----------
  function _performHatReturn() {
    const flags = _efFlags();
    if (!flags.hasNeighborHat || flags.neighborHatReturned) return false;
    flags.neighborHatReturned = true;
    _saveFlags();

    if (_neighbor && _neighbor.hatOnHead) {
      _neighbor.hatOnHead.visible = true;
    }
    _playEfLine(EF_LINES.neighbor_thanks, null);
    if (typeof awardXP === 'function') {
      try { awardXP(35, 'NEIGHBOR HELPED'); } catch (_) {}
    } else if (typeof uiToast === 'function') {
      uiToast('HAT RETURNED', '+35 TK XP');
    }
    return true;
  }

  function _relocateNeighborEast(flags) {
    if (!_neighbor || _neighborRelocated) return false;
    const ep = EAST_FOREST_CFG.neighborEastPos;
    const gy = _groundY(ep.x, ep.z);
    _neighbor.pos.set(ep.x, gy, ep.z);
    _neighbor.root.position.set(ep.x, gy, ep.z);
    _neighbor.baseYaw = ep.yaw;
    _neighbor.curYaw = ep.yaw;
    _neighbor.root.rotation.y = ep.yaw;
    if (_neighbor.hatOnHead && flags.neighborHatReturned) {
      _neighbor.hatOnHead.visible = true;
    }
    _neighborRelocated = true;
    flags.neighborRelocated = true;
    _saveFlags();
    return true;
  }

  function _performNeighborRumor() {
    const flags = _efFlags();
    if (_neighborRumorDone || _hasHeardForestRumor() || flags.mentorRevealed) return false;
    _neighborRumorDone = true;
    _neighborRumorCalloutDone = true;
    flags.neighborRumorCalloutDone = true;
    flags.heardForestRumor = true;
    if (typeof window !== 'undefined') {
      if (!window.STORY_FLAGS || typeof window.STORY_FLAGS !== 'object') {
        window.STORY_FLAGS = { visitedNorthLiaison: false, heardForestRumor: false };
      }
      window.STORY_FLAGS.heardForestRumor = true;
    }
    _saveFlags();
    _syncMentorAvailability(0);
    _playEfLine(EF_LINES.neighbor_rumor, null);
    return true;
  }

  // ---------- 9. Per-Frame Update ----------
  function updateEastForest(dt, time) {
    if (!_efBuilt) return;
    const h = Math.min(0.05, Math.max(0, dt || 0));
    const t = time || 0;

    // 1. Sync Mentor NPC visibility & concealed lantern state with shared STORY_FLAGS
    const mentorUnlocked = _syncMentorAvailability(t);

    // 2. Lazy GLB attachment & subtle idle animation for Neighbor and (when unlocked) Mentor
    for (const npc of [_neighbor, _mentor]) {
      if (!npc) continue;
      if (npc === _mentor && !mentorUnlocked) continue;
      if (!npc.glb) {
        npc.glbTryT += h;
        if (npc.glbTryT >= 0.6) {
          npc.glbTryT = 0;
          _tryAttachGlb(npc);
        }
      } else if (npc.glb.mixer) {
        npc.glb.mixer.update(h);
      }
      // Subtle calm idle breathing (zero awkward arm-raise!)
      const breathe = Math.sin(t * 1.65 + (npc === _mentor ? 1.9 : 0.4)) * 0.008;
      npc.root.scale.set(1, 1 + breathe, 1);

      // Gentle turn toward player when nearby
      if (typeof player !== 'undefined' && player && player.pos) {
        const dx = player.pos.x - npc.pos.x;
        const dz = player.pos.z - npc.pos.z;
        const dist = Math.hypot(dx, dz);
        let desiredYaw = npc.baseYaw;
        if (dist < 11.0 && dist > 0.25) {
          desiredYaw = Math.atan2(dx, dz);
        }
        let diff = desiredYaw - npc.curYaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        npc.curYaw += diff * Math.min(1, h * 3.0);
        npc.root.rotation.y = npc.curYaw;
      }
      if (npc.tenseAmt > 0) {
        npc.root.rotation.x = -0.04 * npc.tenseAmt;
      }
    }

    // 4. Stuck brown hat gentle breeze sway / TK hold quiver / smooth scripted pull glide
    if (_hat && _hat.group && _hat.group.visible) {
      if (_hat.state === 'perched') {
        const sway = Math.sin(t * 1.85) * 0.065 + Math.sin(t * 3.4) * 0.022;
        _hat.group.rotation.set(
          _hat.baseRot.x + sway * 0.6,
          _hat.baseRot.y + sway * 0.35,
          _hat.baseRot.z + sway
        );
        _hat.group.position.set(
          _hat.perchPos.x + Math.sin(t * 1.85) * 0.015,
          _hat.perchPos.y + Math.cos(t * 2.1) * 0.010,
          _hat.perchPos.z
        );
        _hat.pos.copy(_hat.group.position);
      } else if (_hat.state === 'held') {
        _hat.holdT += h;
        // Subtle telekinetic tug quiver on the branch while held
        const tug = Math.min(1, _hat.holdT * 2.2);
        const jitter = Math.sin(t * 28.0) * 0.014 * tug;
        _hat.group.position.set(
          _hat.perchPos.x + jitter,
          _hat.perchPos.y + 0.05 * tug + Math.cos(t * 22.0) * 0.01 * tug,
          _hat.perchPos.z + jitter
        );
        _hat.group.rotation.z = _hat.baseRot.z + Math.sin(t * 18.0) * 0.08 * tug;
        _hat.pos.copy(_hat.group.position);
        // If player holds RMB pull or holds LMB steadily for 0.65s, smoothly glide hat to player
        if ((typeof tk !== 'undefined' && tk && tk.rmb) || _hat.holdT >= 0.65) {
          eastForestHatTriggerPull();
        }
      } else if (_hat.state === 'gliding') {
        _hat.glideT += h / 0.74;
        const u = Math.min(1, _hat.glideT);
        const e = _ease(u);
        const dest = new THREE.Vector3();
        if (typeof camera !== 'undefined' && camera) {
          camera.getWorldPosition(dest);
          const fwd = new THREE.Vector3();
          camera.getWorldDirection(fwd);
          dest.addScaledVector(fwd, 0.55);
          dest.y -= 0.22;
        } else if (typeof player !== 'undefined' && player && player.pos) {
          dest.copy(player.pos).add(new THREE.Vector3(0, 1.35, 0));
        }
        const inv = 1 - e;
        _hat.group.position.set(
          inv * inv * _hat.glideFrom.x + 2 * inv * e * _hat.glideCtrl.x + e * e * dest.x,
          inv * inv * _hat.glideFrom.y + 2 * inv * e * _hat.glideCtrl.y + e * e * dest.y,
          inv * inv * _hat.glideFrom.z + 2 * inv * e * _hat.glideCtrl.z + e * e * dest.z
        );
        _hat.group.rotation.y += h * 4.6;
        _hat.group.rotation.z *= (1 - h * 4.0);
        _hat.pos.copy(_hat.group.position);
        if (u >= 1.0) {
          _completeHatRetrieval();
        }
      }
    }

    // 5. Subtitle auto-hide timer (for non-cutscene lines)
    if (_subtitleActive && !_cutscene.active) {
      _subtitleHoldTimer -= h;
      if (_subtitleHoldTimer <= 0 && !_voiceSpeaking) {
        _hideSubtitle();
      }
    }
    if (_voiceSpeaking) {
      _voiceTimer -= h;
      if (_voiceTimer <= 0) _voiceSpeaking = false;
    }
    if (_neighborRemindCd > 0) _neighborRemindCd = Math.max(0, _neighborRemindCd - h);

    // 6. Quiet 1.45s pause -> abrupt spoken "Hey." (NO subtitle text until walking up!)
    if (mentorUnlocked && _mentorHeyTimer > 0) {
      _mentorHeyTimer -= h;
      if (_mentorHeyTimer <= 0) {
        _mentorHeyTimer = -1;
        _mentorHeyPlayed = true;
        _mentorHeyPostDelay = 0.85;
        const flags = _efFlags();
        flags.mentorHeyPlayed = true;
        _saveFlags();
        _playEfLine(EF_LINES.mentor_hey, null);
      }
    }
    if (_mentorHeyPostDelay > 0) {
      _mentorHeyPostDelay = Math.max(0, _mentorHeyPostDelay - h);
    }

    // 7. Update floating TK-proof river stone & active Mentor reveal cutscene
    _updateProofStone(h, t);
    if (_cutscene.active) {
      _updateMentorCutscene(h, t);
      return;
    }

    // 8. Gameplay proximity triggers (only while player is live in free-roam!)
    const introActive = (typeof INTRO !== 'undefined' && INTRO && INTRO.active);
    const playerAlive = (typeof player !== 'undefined' && player && !player.dead && player.pos);
    if (introActive || !playerAlive) return;

    const flags = _efFlags();

    const nLivePos = _neighborLivePos();

    // 8a. Optional Older Neighbor post-intro callout (brief, ~2.0s after intro finishes while near spawn)
    if (!_neighborCalloutDone && !_neighborRelocated && !_hasVisitedNorthLiaison() && nLivePos) {
      const dN = Math.hypot(player.pos.x - nLivePos.x, player.pos.z - nLivePos.z);
      if (dN < 14.5) {
        _neighborCalloutArmedT += h;
        if (_neighborCalloutArmedT >= 2.0) {
          _neighborCalloutDone = true;
          flags.neighborCalloutDone = true;
          _saveFlags();
          _playEfLine(EF_LINES.neighbor_callout, null);
        }
      }
    }

    // 8a2. Post-Liaison off-screen relocation (while player is far north of River Town, e.g. > 100 m north in Band 3)
    if (nLivePos && !_neighborRelocated && _hasVisitedNorthLiaison() && !flags.mentorRevealed) {
      const dFromNeighbor = Math.hypot(player.pos.x - nLivePos.x, player.pos.z - nLivePos.z);
      if (dFromNeighbor > EAST_FOREST_CFG.neighborRelocateDist && player.pos.z < 580) {
        _relocateNeighborEast(flags);
      }
    }

    // 8a3. Post-Liaison follow-up callout near Neighbor's live position (one-shot, before Mentor reveal)
    const nLiveAfter = _neighborLivePos();
    if (nLiveAfter && _isNeighborRumorReady(flags) && !_neighborRumorCalloutDone) {
      const dN = Math.hypot(player.pos.x - nLiveAfter.x, player.pos.z - nLiveAfter.z);
      if (dN < EAST_FOREST_CFG.neighborRumorCalloutRadius) {
        _neighborRumorCalloutDone = true;
        flags.neighborRumorCalloutDone = true;
        _saveFlags();
        _playEfLine(EF_LINES.neighbor_rumor_callout, null);
      }
    }

    // 8b. Older Neighbor in-world hat return beat (NO cutscene!)
    if (nLiveAfter && flags.hasNeighborHat && !flags.neighborHatReturned) {
      const dN = Math.hypot(player.pos.x - nLiveAfter.x, player.pos.z - nLiveAfter.z);
      if (dN < 3.85) {
        _performHatReturn();
      }
    }

    // 8c. Hidden Mentor clearing-bend trigger (ONLY when isMentorUnlocked() and within 4.5 m):
    //     1.45s quiet pause -> abrupt spoken "Hey." (no subtitle) -> brief beat -> reveal cutscene (one-shot).
    if (mentorUnlocked && _mentor && !flags.mentorRevealed) {
      const dM = Math.hypot(player.pos.x - _mentor.pos.x, player.pos.z - _mentor.pos.z);
      if (dM < EAST_FOREST_CFG.mentorTriggerRadius) {
        if (!_mentorHeyPlayed) {
          if (_mentorHeyTimer < 0) _mentorHeyTimer = 1.45;
        } else if (_mentorHeyPostDelay <= 0) {
          _startMentorCutscene();
        }
      }
    }
  }

  // ---------- 10. Optional [E] Interaction Helper for Older Neighbor ----------
  function eastForestInteractPrompt() {
    if (!_efBuilt || _cutscene.active || !_neighbor || typeof player === 'undefined' || !player || !player.pos) return null;
    const nPos = _neighborLivePos();
    if (!nPos) return null;
    const dN = Math.hypot(player.pos.x - nPos.x, player.pos.z - nPos.z);
    if (dN > 4.4) return null;
    const flags = _efFlags();
    if (flags.hasNeighborHat && !flags.neighborHatReturned) return '[E] Return Brown Hat';
    if (_isNeighborRumorReady(flags)) return '[E] Talk to Neighbor';
    if (!flags.neighborHatReturned) return '[E] Talk to Neighbor';
    return null;
  }

  function eastForestInteract() {
    if (!_efBuilt || _cutscene.active || !_neighbor || typeof player === 'undefined' || !player || !player.pos) return false;
    const nPos = _neighborLivePos();
    if (!nPos) return false;
    const dN = Math.hypot(player.pos.x - nPos.x, player.pos.z - nPos.z);
    if (dN > 4.6) return false;
    const flags = _efFlags();
    if (flags.hasNeighborHat && !flags.neighborHatReturned) {
      return _performHatReturn();
    }
    if (_isNeighborRumorReady(flags)) {
      return _performNeighborRumor();
    }
    if (!flags.neighborHatReturned && _neighborRemindCd <= 0) {
      _neighborRemindCd = 4.5;
      _playEfLine(EF_LINES.neighbor_remind, null);
      return true;
    }
    return false;
  }

  // ---------- Public Accessors ----------
  function isEastForestCutsceneActive() { return !!_cutscene.active; }
  function isEastForestChoiceOpen() { return !!_cutscene.choiceOpen; }
  function isEastForestSpeaking() { return !!_voiceSpeaking; }
  function eastForestTkHumLevel() { return (_proofStone && _proofStone.humLevel) ? _proofStone.humLevel : 0; }

  // Debug / test inspection helper
  function getEastForestState() {
    const flags = _efFlags();
    return {
      built: _efBuilt,
      neighborPos: { ...EAST_FOREST_CFG.neighborPos },
      neighborEastPos: { ...EAST_FOREST_CFG.neighborEastPos },
      neighborCurrentPos: (() => {
        const lp = _neighborLivePos();
        return lp ? { x: lp.x, y: lp.y, z: lp.z, yaw: _neighbor.baseYaw } : null;
      })(),
      neighborHatVisible: !!(_neighbor && _neighbor.hatOnHead && _neighbor.hatOnHead.visible),
      neighborRelocated: _neighborRelocated,
      neighborRumorCalloutDone: _neighborRumorCalloutDone,
      heardForestRumor: _hasHeardForestRumor(),
      hatTreePos: { ...EAST_FOREST_CFG.hatTreePos },
      hatPerchPos: { ...EAST_FOREST_CFG.hatPerchPos },
      overlookBenchPos: { ...EAST_FOREST_CFG.overlookBenchPos },
      overlookBucketPos: { ...EAST_FOREST_CFG.overlookBucketPos },
      overlookSignPos: { ...EAST_FOREST_CFG.overlookSignPos },
      campPos: { ...EAST_FOREST_CFG.campPos },
      mentorPos: { ...EAST_FOREST_CFG.mentorPos },
      boulderPos: { ...EAST_FOREST_CFG.boulderPos },
      lanternPos: { ...EAST_FOREST_CFG.lanternPos },
      gapCairnPos: { ...EAST_FOREST_CFG.gapCairnPos },
      hatState: _hat ? _hat.state : null,
      hasNeighborHat: !!flags.hasNeighborHat,
      neighborHatReturned: !!flags.neighborHatReturned,
      mentorHeyPlayed: _mentorHeyPlayed,
      mentorHeyTimer: _mentorHeyTimer,
      mentorUnlocked: _isMentorUnlocked(),
      mentorVisible: !!(_mentor && _mentor.root && _mentor.root.visible),
      lanternLit: !!(_lanternLight && _lanternLight.visible && _lanternLight.intensity > 0),
      mentorTriggerRadius: EAST_FOREST_CFG.mentorTriggerRadius,
      mentorRevealed: !!flags.mentorRevealed,
      mentorDanChoice: flags.mentorDanChoice || null,
      cutsceneActive: _cutscene.active,
      cutscenePhase: _cutscene.phase,
      choiceOpen: _cutscene.choiceOpen,
      proofStoneHum: eastForestTkHumLevel(),
      selectDanChoice: _selectDanChoice,
      triggerMentorCutscene: _startMentorCutscene,
    };
  }

  // Export cleanly to global scope (matches classic <script> architecture)
  window.EAST_FOREST_CFG = EAST_FOREST_CFG;
  window.buildEastForest = buildEastForest;
  window.disposeEastForest = disposeEastForest;
  window.updateEastForest = updateEastForest;
  window.eastForestTrailSurfaceY = eastForestTrailSurfaceY;
  window.eastForestHatPick = eastForestHatPick;
  window.eastForestHatSeize = eastForestHatSeize;
  window.eastForestHatTriggerPull = eastForestHatTriggerPull;
  window.eastForestHatRelease = eastForestHatRelease;
  window.eastForestHatScroll = eastForestHatScroll;
  window.eastForestInteractPrompt = eastForestInteractPrompt;
  window.eastForestInteract = eastForestInteract;
  window.isEastForestCutsceneActive = isEastForestCutsceneActive;
  window.isEastForestChoiceOpen = isEastForestChoiceOpen;
  window.isEastForestSpeaking = isEastForestSpeaking;
  window.eastForestTkHumLevel = eastForestTkHumLevel;
  window.getEastForestState = getEastForestState;
})();
