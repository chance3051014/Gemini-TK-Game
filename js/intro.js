// ============================================================
// intro.js — the opening. First-person walk north up the spawn
// road with Dan, a Combine soldier and the player's friend.
// He talks up the Combine and invites the player to sign on.
// ~44 s, skippable (Space/Esc), plays once per save — the seen
// flag lives in localStorage, separate from world resets.
// ============================================================
//
// FILE MAP:
//   persistence (seen flag) · camera path · rigs (Dan + peds,
//   GLB attach) · lifecycle (start/end/reset cutscene) ·
//   updateIntro per-frame · subtitle/fade DOM

const INTRO_SAVE_KEY = 'psion_intro_v1';
const INTRO_T = 49.0;        // cutscene duration (s) — ends right at city threshold after final line
const INTRO_PATH_END = 52.0; // path keys extend past T so the
                             // camera's look-ahead never degenerates

// walk path: [t, x, z] — south outskirts approach (0, 782) → arched south
// bridge (750..696, crown z=723) → river-town gateway (0, 680).
// Steady ~2.08 m/s walk throughout with a gentle horizontal weave.
const INTRO_PATH = [
  [0.0,   0.0, 782.0],
  [15.4,  0.3, 750.0], // bridge south abutment (y≈0.115)
  [22.2, -0.3, 735.8], // past NO LOITERING sign (-7.95, 735.80)
  [28.6,  0.2, 722.4], // bridge arch crown (y≈0.995), past overturned bucket (7.72, 722.40)
  [41.3,  0.0, 696.0], // bridge north abutment (y≈0.115)
  [49.0,  0.0, 680.0], // river-town gateway / SPAWN facing north (-Z)
  [52.0,  0.0, 673.8], // look-ahead extension straight north toward Main Street
];

// Editable prototype voice configuration.
// Drop recorded MP3s at `assets/audio/voices/<id>.mp3` to override the
// browser speechSynthesis fallback for any line without changing code.
const INTRO_VOICE_CFG = {
  enabled: true,
  basePath: 'assets/audio/voices/',
  ext: '.mp3',
  useSpeechFallback: true,
};

// Dan's script — he does all the talking; the player is silent POV.
// id = voice filename stem (`assets/audio/voices/<id>.mp3`).
// t = line start, dur = window length (typewriter fills it).
// pitch/rate/volume/voiceHint drive the browser speechSynthesis fallback.
const INTRO_LINES = [
  { id: 'dan_01', t: 3.2,  dur: 4.8, pitch: 0.92, rate: 0.88, volume: 0.9, voiceHint: 'male', text: 'You made it — I was starting to think the wilds had you.' },
  { id: 'dan_02', t: 9.4,  dur: 6.0, pitch: 0.92, rate: 0.89, volume: 0.9, voiceHint: 'male', text: 'Seen the numbers? Street crime in the valley is down a third since the Combine took the contracts.' },
  { id: 'dan_03', t: 16.8, dur: 5.9, pitch: 0.90, rate: 0.88, volume: 0.9, voiceHint: 'male', text: 'They pay fair, they don\'t ask questions, and nobody goes hungry on their watch.' },
  { id: 'dan_04', t: 24.1, dur: 6.2, pitch: 0.89, rate: 0.87, volume: 0.9, voiceHint: 'male', text: 'Word travels, you know. That business up at the ridge — people are still talking about it.' },
  { id: 'dan_05', t: 31.8, dur: 5.9, pitch: 0.93, rate: 0.89, volume: 0.9, voiceHint: 'male', text: 'Sign the contract. Wear the plate. Best decision you\'ll make all year — I mean it.' },
  { id: 'dan_06', t: 39.2, dur: 6.4, pitch: 0.91, rate: 0.87, volume: 0.9, voiceHint: 'male', text: 'Report to the liaison at the north checkpoint when you\'re ready. I\'ll vouch for you.' },
];

// background pedestrians — townsfolk walking south (+z) along the
// Central Civic Spine sidewalks, passing the player
const INTRO_PEDS = [
  { x: -4.4, z: 98, v: 1.7, shirt: 0x6b5a3e, hat: 0x4a3b28 },
  { x:  4.6, z: 80, v: 1.5, shirt: 0x3e5a6b, hat: 0x2e3b28 },
  { x: -5.2, z: 64, v: 1.9, shirt: 0x6b3e46, hat: 0x503028 },
  { x:  5.4, z: 46, v: 1.6, shirt: 0x5a6b3e, hat: 0x3a3428 },
];

const INTRO = {
  active: false, t: 0, fade: 1, fadeTarget: 0,
  dan: null, danRig: null, peds: [],
  lineIdx: -1, lineChars: 0, lineStartT: 0, lineCursor: 0, lineDoneT: -99,
  att: 0, skipBound: false, skipped: false,
};
const _ip = new THREE.Vector3();
const _ip2 = new THREE.Vector3();

// ---------- persistence ----------
function persistIntroSeen() {
  try { localStorage.setItem(INTRO_SAVE_KEY, '1'); } catch (_) {}
}
function introSeen() {
  try { return localStorage.getItem(INTRO_SAVE_KEY) === '1'; } catch (_) { return false; }
}
function hasSeenIntro() { return introSeen(); } // legacy alias

function _introGroundY(x, z) {
  if (typeof southRiverSurfaceY === 'function') {
    const sy = southRiverSurfaceY(x, z);
    if (sy !== null && Number.isFinite(sy)) return sy;
  }
  return (typeof heightAt === 'function') ? heightAt(x, z) : 0;
}

// ---------- voice playback (mp3 first, speechSynthesis fallback; 3D panner via district_audio.js) ----------
let _introAudio = null;
let _introSpatialVoice = null;
let _introActiveUtt = null;
let _introVoiceToken = 0;
let _introVoiceActive = false;
let _introVoiceDone = true;
let _introVoiceTimer = null;

function isIntroSpeaking() {
  return !!(INTRO.active && (_introVoiceActive || INTRO.lineIdx >= 0));
}

function _markIntroVoiceFinished(token) {
  if (token !== _introVoiceToken) return;
  if (_introVoiceTimer) {
    clearTimeout(_introVoiceTimer);
    _introVoiceTimer = null;
  }
  _introVoiceActive = false;
  _introVoiceDone = true;
  _introActiveUtt = null;
  _introAudio = null;
  _introSpatialVoice = null;
}

function _armIntroVoiceFallback(line, token) {
  if (_introVoiceTimer) {
    clearTimeout(_introVoiceTimer);
    _introVoiceTimer = null;
  }
  const words = String((line && line.text) || '').trim().split(/\s+/).filter(Boolean).length;
  const rate = Math.max(0.5, (line && Number.isFinite(line.rate)) ? line.rate : 0.88);
  const estSec = words > 0 ? (words / (2.0 * rate)) : ((line && line.dur) || 4.5);
  const safeSec = Math.max(((line && line.dur) || 4.5) + 4.0, estSec + 4.5);
  _introVoiceTimer = setTimeout(() => {
    _markIntroVoiceFinished(token);
  }, Math.round(safeSec * 1000));
}

function stopIntroVoice() {
  _introVoiceToken++;
  if (_introVoiceTimer) {
    clearTimeout(_introVoiceTimer);
    _introVoiceTimer = null;
  }
  _introVoiceActive = false;
  _introVoiceDone = true;
  _introActiveUtt = null;
  if (_introSpatialVoice) {
    if (typeof stopSpatialVoice === 'function') stopSpatialVoice(_introSpatialVoice);
    _introSpatialVoice = null;
  }
  if (_introAudio) {
    try { _introAudio.pause(); _introAudio.currentTime = 0; } catch (_) {}
    _introAudio = null;
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try { window.speechSynthesis.cancel(); } catch (_) {}
  }
}

function _pickSpeechVoice(hint) {
  if (typeof window === 'undefined' || !window.speechSynthesis || typeof window.speechSynthesis.getVoices !== 'function') {
    return null;
  }
  let voices = [];
  try { voices = window.speechSynthesis.getVoices() || []; } catch (_) { return null; }
  if (!voices.length) return null;
  const h = String(hint || '').trim().toLowerCase();
  const isEn = (v) => /^en([-_]|$)/i.test(v && v.lang || '');
  const enVoices = voices.filter(isEn);
  const pool = enVoices.length ? enVoices : voices;
  if (h) {
    const exact = pool.find(v => (v.name || '').toLowerCase().includes(h));
    if (exact) return exact;
    if (h === 'male') {
      const mRe = /\b(david|daniel|mark|george|matthew|alex|guy|james|john|paul|michael|brian|ryan|eric|thomas|oliver|arthur|male)\b/i;
      const found = pool.find(v => mRe.test(v.name || ''));
      if (found) return found;
    } else if (h === 'female') {
      const fRe = /\b(samantha|zira|hazel|susan|aria|jenny|ava|emma|kate|sarah|victoria|karen|female)\b/i;
      const found = pool.find(v => fRe.test(v.name || ''));
      if (found) return found;
    }
  }
  return enVoices[0] || null;
}

function _speakIntroFallback(line, token) {
  if (token !== _introVoiceToken) return;
  if (!INTRO_VOICE_CFG.useSpeechFallback || !line || !line.text ||
      typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance !== 'function') {
    _markIntroVoiceFinished(token);
    return;
  }
  try {
    const utt = new SpeechSynthesisUtterance(line.text);
    if (Number.isFinite(line.pitch)) utt.pitch = Math.max(0, Math.min(2, line.pitch));
    if (Number.isFinite(line.rate)) utt.rate = Math.max(0.1, Math.min(4, line.rate));
    if (Number.isFinite(line.volume)) utt.volume = Math.max(0, Math.min(1, line.volume));
    const voice = _pickSpeechVoice(line.voiceHint);
    if (voice) utt.voice = voice;
    _introActiveUtt = utt; // strong ref prevents Chrome/WebKit GC dropping onend
    _introVoiceActive = true;
    _introVoiceDone = false;
    utt.onend = () => _markIntroVoiceFinished(token);
    utt.onerror = () => _markIntroVoiceFinished(token);
    _armIntroVoiceFallback(line, token);
    window.speechSynthesis.speak(utt);
  } catch (_) {
    _markIntroVoiceFinished(token);
  }
}

function playIntroVoice(line) {
  stopIntroVoice();
  if (!INTRO_VOICE_CFG.enabled || !line) return;
  const token = _introVoiceToken;
  _introVoiceActive = true;
  _introVoiceDone = false;
  _armIntroVoiceFallback(line, token);

  // Route through shared 3D PannerNode voice pipeline when loaded (tracks Dan's live world position)
  if (typeof playSpatialVoice === 'function') {
    const isDan = String(line.speaker || '').toUpperCase() === 'DAN';
    const posFn = isDan ? (() => (INTRO && INTRO.dan && INTRO.dan.group ? INTRO.dan.group.position : null)) : null;
    _introSpatialVoice = playSpatialVoice({
      id: line.id || null,
      basePath: INTRO_VOICE_CFG.basePath,
      ext: INTRO_VOICE_CFG.ext || '.mp3',
      text: line.text || '',
      pos: posFn,
      yOffset: 1.55,
      volume: Number.isFinite(line.volume) ? line.volume : 0.95,
      dur: line.dur || 4.5,
      allowFallback: !!INTRO_VOICE_CFG.useSpeechFallback,
      speech: {
        rate: line.rate,
        pitch: line.pitch,
        volume: line.volume,
        voiceHint: line.voiceHint,
      },
      onEnded: () => _markIntroVoiceFinished(token),
    });
    return;
  }

  const hasFile = !!(line.id && typeof fetch === 'function' && typeof Audio === 'function');
  if (!hasFile) {
    _speakIntroFallback(line, token);
    return;
  }
  const url = `${INTRO_VOICE_CFG.basePath}${line.id}${INTRO_VOICE_CFG.ext || '.mp3'}`;
  fetch(url, { method: 'HEAD' }).then((res) => {
    if (token !== _introVoiceToken) return;
    if (!res || !res.ok) {
      _speakIntroFallback(line, token);
      return;
    }
    const audio = new Audio(url);
    if (Number.isFinite(line.volume)) audio.volume = Math.max(0, Math.min(1, line.volume));
    audio.onended = () => _markIntroVoiceFinished(token);
    audio.onerror = () => {
      if (token !== _introVoiceToken) return;
      if (_introAudio === audio) _introAudio = null;
      _speakIntroFallback(line, token);
    };
    _introAudio = audio;
    let p = null;
    try { p = audio.play(); } catch (_) { _speakIntroFallback(line, token); return; }
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        if (token !== _introVoiceToken) return;
        if (_introAudio === audio) _introAudio = null;
        _speakIntroFallback(line, token);
      });
    }
  }).catch(() => {
    if (token !== _introVoiceToken) return;
    _speakIntroFallback(line, token);
  });
}

// ---------- path ----------
function introPosAt(t, out) {
  let i = 0;
  while (i < INTRO_PATH.length - 2 && t > INTRO_PATH[i + 1][0]) i++;
  const a = INTRO_PATH[i], b = INTRO_PATH[i + 1];
  const u = Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0] || 1)));
  const e = u * u * (3 - 2 * u);
  out.set(a[1] + (b[1] - a[1]) * e, 0, a[2] + (b[2] - a[2]) * e);
  return out;
}

// ---------- rigs ----------
// Dan — a Combine soldier (camo trooper), warm-tinted so he reads
// as an ally against the cooler hostile patrols.
// Dan's GLB attach — same recipe as attachEnemyGLB but he's not a spawned
// enemy: hide primitives (weapon group stays for the arm rig), seat the
// model inside the death-tilt pivot, park the weapon on the hand bone.
function attachDanGLB(rig) {
  if (rig.gltf || typeof charGLBSpawn !== 'function') return;
  const glb = charGLBSpawn('soldier_camo', 1.85, { tint: 0xe8c890 });
  if (!glb) { rig.gltfWant = 'soldier_camo'; return; }
  const keep = new Set();
  if (rig.weaponGroup) rig.weaponGroup.traverse(o => keep.add(o));
  rig.tilt.traverse(o => { if (o.isMesh && !keep.has(o)) o.visible = false; });
  rig.tilt.add(glb.root);
  charGLBAttachWeapon(glb, rig.weaponGroup, null, rig.group);
  // bones for the over-the-shoulder glance — the primitive chest/neck
  // pivots don't exist on the rifleman rig, so the turn is applied to
  // the skeleton directly after each mixer.update
  glb._spineB = charGLBBone(glb.root, /spine_?0?2|spine02/i);
  glb._neckB = charGLBBone(glb.root, /^neck$/i);
  rig.gltf = glb;
}
function buildDanRig() {
  // rifleman primitive rig as the no-GLB fallback — its visor is already
  // amber, which is the ally read the old enforcer-swap used to fake
  const rig = buildRiflemanRig();
  attachDanGLB(rig);
  return rig;
}

// background walker — capsule townsfolk with swinging leg pivots
function buildPedRig(p) {
  const g = new THREE.Group();
  const shirtM = charMat({ base: p.shirt });
  const skinM = new THREE.MeshStandardMaterial({ color: 0xc9a184, roughness: 0.85 });
  const hatM = charMat({ base: p.hat }, { roughness: 1 });
  const pantsM = charMat({ base: 0x2e3440 }, { roughness: 0.95 });
  const legL = new THREE.Group(); legL.position.set(-0.105, 0.8, 0); g.add(legL);
  const legR = new THREE.Group(); legR.position.set(0.105, 0.8, 0); g.add(legR);
  pMesh(legL, pCap(0.1, 0.58), pantsM, 0, -0.39, 0, 1, 1, 1.1);
  pMesh(legR, pCap(0.1, 0.58), pantsM, 0, -0.39, 0, 1, 1, 1.1);
  pMesh(g, pCap(0.19, 0.28), shirtM, 0, 1.16, 0, 1.25, 1, 0.78);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), skinM);
  head.position.y = 1.56; head.scale.set(0.95, 1.1, 0.98); head.castShadow = true; g.add(head);
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.185, 0.05, 10), hatM);
  brim.position.y = 1.68; g.add(brim);
  const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.11, 0.1, 8), hatM);
  crown.position.y = 1.75; g.add(crown);
  // GLB townsfolk — same late-attach pattern as settlement NPCs: primitives
  // hide once the Quaternius clone lands, leg pivots keep taking writes
  const civSeed = (p.x || 0) * 5.1 + (p.z || 0) * 2.9;
  const gltfWant = typeof charGLBSpawn === 'function'
    ? (typeof charCivKeyUnique === 'function' ? charCivKeyUnique(civSeed) : charCivKey(civSeed))
    : null;
  let gltf = null;
  if (gltfWant) {
    gltf = charGLBSpawn(gltfWant, 1.78,
      typeof charCivTint === 'function' ? { tint: charCivTint(civSeed) } : undefined);
    if (gltf) {
      g.traverse(o => { if (o.isMesh) o.visible = false; });
      g.add(gltf.root);
    } else gltf = null;
  }
  return { group: g, legL, legR, phase: Math.random() * 6, gltf, gltfWant };
}

// ---------- lifecycle ----------
function initIntro() {
  // the player stands at the path start — the intro walks them north
  const p0 = introPosAt(0, _ip);
  player.pos.set(p0.x, _introGroundY(p0.x, p0.z), p0.z);
  player.respawnPos.copy(player.pos);
  player.vel.set(0, 0, 0);
  player.yaw = 0; player.pitch = 0;
  player.hover = false;
}

function playerControlActive() {
  return !INTRO.active &&
         !(typeof isEastForestCutsceneActive === 'function' && isEastForestCutsceneActive()) &&
         !(typeof isNorthLiaisonActive === 'function' && isNorthLiaisonActive());
}

function startIntroCutscene() {
  if (INTRO.active || introSeen()) return;
  INTRO.active = true;
  INTRO.t = 0;
  INTRO.fade = 1;
  INTRO.fadeTarget = 0;
  INTRO.lineIdx = -1; INTRO.lineChars = 0; INTRO.lineStartT = 0;
  INTRO.lineCursor = 0; INTRO.lineDoneT = -99; INTRO.skipped = false; INTRO.att = 0;

  // Dan falls in on the player's left, a half-step ahead
  const p0 = introPosAt(0, _ip);
  INTRO.danRig = buildDanRig();
  const dx = p0.x - 1.4, dz = p0.z - 0.6;
  INTRO.danRig.group.position.set(dx, _introGroundY(dx, dz), dz);
  scene.add(INTRO.danRig.group);
  INTRO.dan = { x: dx, z: dz, phase: 0 };

  // pedestrians already on the road ahead, walking south to meet us
  INTRO.peds = [];
  for (const p of INTRO_PEDS) {
    const rig = buildPedRig(p);
    rig.group.position.set(p.x, _introGroundY(p.x, p.z), p.z);
    scene.add(rig.group);
    INTRO.peds.push({ ...p, rig });
  }

  // hide the HUD — this is a cutscene, not gameplay
  const hud = document.getElementById('hud');
  if (hud) hud.classList.add('cutscene');
  showSubtitle('');
  showFade(1);
  bindIntroSkip();
  audioUi();
}

function bindIntroSkip() {
  if (INTRO.skipBound) return;
  INTRO.skipBound = true;
  window.addEventListener('keydown', (e) => {
    if (!INTRO.active) return;
    if (e.code === 'Space' || e.code === 'Enter' || e.code === 'Escape') {
      e.preventDefault();
      INTRO.skipped = true;
      stopIntroVoice();
      INTRO.t = INTRO_T; // fast-forward — the end sequence handles the rest
    }
  });
}

function cleanupIntroActors() {
  if (INTRO.danRig) { scene.remove(INTRO.danRig.group); INTRO.danRig = null; }
  INTRO.dan = null;
  for (const p of INTRO.peds) scene.remove(p.rig.group);
  INTRO.peds = [];
}

function endCutscene(silent) {
  stopIntroVoice();
  if (!INTRO.active && silent) return;
  INTRO.active = false;
  cleanupIntroActors();
  hideSubtitle();
  const hud = document.getElementById('hud');
  if (hud) hud.classList.remove('cutscene');
  // hand the camera back to the player — the final frame is composed
  // from the player's eye, so there's no jump
  camera.rotation.set(player.pitch, player.yaw, 0);
  INTRO.fadeTarget = 0;
  if (!silent) {
    persistIntroSeen();
    audioUi();
    uiToast('THE VALLEY', 'Dan vouches for you at the north checkpoint');
  }
}

// full character restart — wipe the seen flag so the intro replays,
// stand the player back at the path start with fresh vitals.
// Called after resetWorld(); startIntroCutscene() replays the intro.
function restartIntro() {
  try { localStorage.removeItem(INTRO_SAVE_KEY); } catch (_) {}
  endCutscene(true);
  initIntro();
  player.hp = PLAYER.hpMax;
  player.lastDamageT = -99;
  player.dead = false;
  player.yaw = 0; player.pitch = 0;
}
function resetIntro() {
  // world reset — just end a running cutscene; nothing else to rebuild
  endCutscene(true);
}

// ---------- per-frame ----------
function updateIntro(dt, time) {
  // the fade envelope settles EVERY frame — endCutscene() hands control
  // back while fadeTarget is still 0 and this is the only place that
  // keeps lerping INTRO.fade toward it
  INTRO.fade += (INTRO.fadeTarget - INTRO.fade) * Math.min(1, dt * 3.0);
  applyFade(INTRO.fade);
  if (!INTRO.active) return;

  INTRO.t += dt;
  const t = INTRO.t;

  // ---- player walks the path; player.pos follows so world streaming,
  // lighting, and enemy AI all track the moving camera ----
  const pp = introPosAt(Math.min(t, INTRO_T), _ip);
  player.pos.set(pp.x, _introGroundY(pp.x, pp.z), pp.z);
  player.vel.set(0, 0, 0);

  // ---- Dan: left of the path, walk cycle, turns to face the player
  // while he's delivering a line ----
  const rig = INTRO.danRig;
  if (rig && !rig.gltf && rig.gltfWant) attachDanGLB(rig);
  if (rig && INTRO.dan) {
    const d = INTRO.dan;
    const dp = introPosAt(Math.min(t, INTRO_T), _ip2);
    const fadeStart = INTRO_T - 2.8;
    const exitWalk = t > fadeStart ? (t - fadeStart) * 1.15 : 0;
    d.x = dp.x - 1.4; d.z = dp.z - 0.6 - exitWalk;
    const gy = _introGroundY(d.x, d.z);
    rig.group.position.set(d.x, gy, d.z);
    // facing: feet stay on the path line; while he speaks the turn
    // toward the player is distributed — hips drift, chest rotates,
    // head leads — an over-the-shoulder glance, not a turret spin
    const ahead = introPosAt(Math.min(t + 0.4, INTRO_PATH_END), _ip);
    const moveYaw = Math.atan2(ahead.x - dp.x, ahead.z - dp.z);
    const faceYaw = Math.atan2(player.pos.x - d.x, player.pos.z - d.z);
    const speaking = INTRO.lineIdx >= 0;
    INTRO.att += ((speaking ? 1 : 0) - INTRO.att) * Math.min(1, dt * 3);
    let rel = faceYaw - moveYaw;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    const turn = Math.max(-1.6, Math.min(1.6, rel)) * INTRO.att;
    // 15% hips / 50% waist / 35% neck — chest+neck rotations are local
    // to their pivots, so they stack on the group's yaw
    const groupT = moveYaw + turn * 0.15;
    let dyaw = groupT - rig.group.rotation.y;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    rig.group.rotation.y += dyaw * Math.min(1, dt * 5);
    if (rig.chest) rig.chest.rotation.y += (turn * 0.5 - rig.chest.rotation.y) * Math.min(1, dt * 4);
    if (rig.neck) rig.neck.rotation.y += (turn * 0.35 - rig.neck.rotation.y) * Math.min(1, dt * 4);
    // Velocity-driven walk cycle with clamped dt and smooth joint lerping
    const adt = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, Math.max(0.0001, dt || 1 / 60));
    if (!d.loco && typeof locoCreateState === 'function') d.loco = locoCreateState(d.x, d.z, d.phase);
    if (d.loco && typeof locoStep === 'function') {
      locoStep(d.loco, d.x, d.z, adt, { grounded: true, noRun: true });
      d.phase = d.loco.phase;
      locoApplyRig(d.loco, rig, adt, { legSign: 1, rightArmRest: -0.15, skipRightArm: speaking });
      if (speaking) {
        const tgtArmR = -0.5 + Math.sin(time * 4.2) * 0.16;
        const jA = 1 - Math.exp(-10 * adt);
        d.loco.armR += (tgtArmR - d.loco.armR) * jA;
        rig.armR.rotation.x = d.loco.armR;
      }
      rig.group.position.y = gy + d.loco.bobY;
    } else {
      d.phase += adt * 4.5;
      const sw = Math.sin(d.phase) * 0.5;
      rig.legL.rotation.x = sw;
      rig.legR.rotation.x = -sw;
      rig.armL.rotation.x = -sw * 0.7;
      rig.armR.rotation.x = speaking ? -0.5 + Math.sin(time * 4.2) * 0.16 : sw * 0.7 - 0.15;
      rig.group.position.y = gy + Math.abs(Math.sin(d.phase)) * 0.03;
    }
    if (rig.gltf) {
      const dState = d.loco ? d.loco.state : 'walk';
      const dSpd = d.loco ? d.loco.smoothSpd : 1.75;
      charGLBSetAnim(rig.gltf, dState);
      if (typeof charGLBSetSpeed === 'function') charGLBSetSpeed(rig.gltf, dState, dSpd, adt);
      rig.gltf.mixer.update(adt);
      // same layered glance the chest/neck pivots gave the primitive
      // enforcer rig: 50% spine twist + 35% neck lead, exponentially
      // smoothed, applied to the bones after the mixer writes them
      const g = rig.gltf;
      if (g._spineB) {
        g._yawC = (g._yawC || 0) + (turn * 0.35 - (g._yawC || 0)) * (1 - Math.exp(-4 * adt));
        g._yawN = (g._yawN || 0) + (turn * 0.2 - (g._yawN || 0)) * (1 - Math.exp(-4 * adt));
        charGLBBoneYaw(g._spineB, g._yawC);
        if (g._neckB) charGLBBoneYaw(g._neckB, g._yawN);
      }
    }
  }

  // ---- pedestrians: southbound townsfolk on the road edges ----
  const pedDt = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, Math.max(0.0001, dt || 1 / 60));
  for (let i = INTRO.peds.length - 1; i >= 0; i--) {
    const p = INTRO.peds[i];
    if (!p.rig.gltf && p.rig.gltfWant) {
      const glb = charGLBSpawn(p.rig.gltfWant, 1.78);
      if (glb) {
        p.rig.group.traverse(o => { if (o.isMesh) o.visible = false; });
        p.rig.group.add(glb.root);
        p.rig.gltf = glb;
      }
    }
    if (!p.loco && typeof locoCreateState === 'function') p.loco = locoCreateState(p.x, p.z, p.rig.phase);
    p.z += p.v * pedDt;
    if (p.loco && typeof locoStep === 'function') {
      locoStep(p.loco, p.x, p.z, pedDt, { grounded: true, noRun: true });
      p.rig.phase = p.loco.phase;
      locoApplyRig(p.loco, p.rig, pedDt, { legSign: 1 });
    } else {
      p.rig.phase += (Math.abs(p.v) * pedDt / 1.95) * Math.PI * 2;
      const sw = Math.sin(p.rig.phase) * 0.5;
      p.rig.legL.rotation.x = sw;
      p.rig.legR.rotation.x = -sw;
    }
    p.rig.group.position.set(p.x, _introGroundY(p.x, p.z) + (p.loco ? p.loco.bobY : 0), p.z);
    p.rig.group.rotation.y = 0; // GLB faces +z at rotation.y=0, matching p.z += p.v * pedDt (south, toward spawn)
    if (p.rig.gltf) {
      const pState = p.loco ? p.loco.state : 'walk';
      const pSpd = p.loco ? p.loco.smoothSpd : Math.abs(p.v);
      charGLBSetAnim(p.rig.gltf, pState);
      if (typeof charGLBSetSpeed === 'function') charGLBSetSpeed(p.rig.gltf, pState, pSpd, pedDt);
      p.rig.gltf.mixer.update(pedDt);
    }
    if (p.z > 148) { scene.remove(p.rig.group); INTRO.peds.splice(i, 1); }
  }

  // ---- camera: eye height on the path + walk bob + handheld sway ----
  const cam = introPosAt(Math.min(t, INTRO_T), _ip);
  const gy = _introGroundY(cam.x, cam.z);
  const bob = Math.sin(t * 9.6) * 0.035;
  camera.position.set(cam.x + Math.sin(t * 1.3) * 0.02, gy + EYE_HEIGHT + bob, cam.z);

  // look target: a point ahead on the path, blended toward Dan's head
  // while he speaks (INTRO.att eases the blend)
  const look = introPosAt(Math.min(t + 1.4, INTRO_PATH_END), _ip2);
  let tx = look.x, ty = _introGroundY(look.x, look.z) + 1.5, tz = look.z;
  if (INTRO.att > 0.02 && INTRO.danRig) {
    const dh = INTRO.danRig.group.position;
    tx += (dh.x - tx) * INTRO.att;
    ty += (dh.y + 1.6 - ty) * INTRO.att;
    tz += (dh.z - tz) * INTRO.att;
  }
  _ip.set(tx - camera.position.x, ty - camera.position.y, tz - camera.position.z).normalize();
  const yaw = Math.atan2(-_ip.x, -_ip.z);
  const pitch = Math.asin(Math.max(-1, Math.min(1, _ip.y)));
  const swayY = Math.sin(time * 0.9) * 0.012 + Math.sin(time * 2.3) * 0.006;
  const swayP = Math.sin(time * 1.1 + 1.7) * 0.010 + Math.sin(time * 1.9) * 0.005;
  camera.rotation.set(pitch + swayP, yaw + swayY, 0);
  if (Math.abs(camera.fov - 65) > 0.01) {
    camera.fov = 65;
    camera.updateProjectionMatrix();
  }

  // ---- dialogue: voice-synced delivery (waits for onend/onended + safe fallback, never clips) ----
  if (INTRO.lineIdx >= 0) {
    const L = INTRO_LINES[INTRO.lineIdx];
    const elapsed = Math.max(0, t - INTRO.lineStartT);
    const want = Math.min(L.text.length, Math.floor(elapsed * 26));
    if (want > INTRO.lineChars) {
      INTRO.lineChars = want;
      showSubtitle(L.text.slice(0, want));
      if (want % 3 === 0) audioTick();
    }
    const minRead = Math.min(L.dur, Math.max(2.2, L.text.length / 26 + 0.55));
    const voiceReady = _introVoiceDone || INTRO.skipped;
    if (voiceReady && (elapsed >= minRead || INTRO.skipped)) {
      INTRO.lineIdx = -1;
      INTRO.lineChars = 0;
      INTRO.lineDoneT = t;
      hideSubtitle();
    }
  }
  if (INTRO.lineIdx < 0 && !INTRO.skipped && INTRO.lineCursor < INTRO_LINES.length) {
    const nextL = INTRO_LINES[INTRO.lineCursor];
    const breathOk = (t - INTRO.lineDoneT) >= 0.45;
    if (t >= nextL.t && breathOk) {
      INTRO.lineIdx = INTRO.lineCursor;
      INTRO.lineCursor++;
      INTRO.lineStartT = t;
      INTRO.lineChars = 0;
      playIntroVoice(nextL);
    }
  }

  // ---- end: fade out as Dan walks ahead into the city threshold, then hand over ----
  const finalVoicePending = !INTRO.skipped && (INTRO.lineIdx >= 0 || !_introVoiceDone);
  const endT = INTRO.skipped ? INTRO_T : Math.max(INTRO_T, INTRO.lineDoneT + 0.8);
  if (t >= endT - 2.8 && !finalVoicePending) INTRO.fadeTarget = 1;
  if (t >= endT && !finalVoicePending) {
    applyFade(1);
    // settle the player at the path end, facing north toward the village
    const end = introPosAt(INTRO_T, _ip2);
    player.pos.set(end.x, _introGroundY(end.x, end.z), end.z);
    player.respawnPos.copy(player.pos);
    player.yaw = 0; player.pitch = 0;
    endCutscene(false);
  }
}

// ---------- subtitle + fade DOM ----------
let _subtitleEl = null, _fadeEl = null;
function ensureCutsceneDom() {
  if (!_subtitleEl) {
    _subtitleEl = document.createElement('div');
    _subtitleEl.id = 'cutsceneSubtitle';
    document.body.appendChild(_subtitleEl);
  }
  if (!_fadeEl) {
    _fadeEl = document.createElement('div');
    _fadeEl.id = 'cutsceneFade';
    document.body.appendChild(_fadeEl);
  }
}
function showSubtitle(text) {
  ensureCutsceneDom();
  _subtitleEl.setAttribute('data-speaker', 'DAN — COMBINE ENFORCER');
  _subtitleEl.textContent = text;
  _subtitleEl.classList.add('show');
}
function hideSubtitle() {
  if (_subtitleEl) _subtitleEl.classList.remove('show');
}
function showFade(opacity) {
  ensureCutsceneDom();
  _fadeEl.style.opacity = opacity;
}
function applyFade(v) { if (_fadeEl) _fadeEl.style.opacity = v.toFixed(3); }
