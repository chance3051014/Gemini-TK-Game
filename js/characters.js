// characters.js — glTF character models (Grab3D, CC0). Loads via the UMD GLTFLoader/SkeletonUtils in lib/, clones skinned
// hierarchies per spawn, and drives clips through THREE.AnimationMixer.
// Primitive rigs stay in the scene (invisible) — they carry the logic pivots,
// TK hit proxies fall back to them, and they remain the no-GLB fallback.
//
// FILE MAP:
//   CHAR_GLB/CHAR_KIND model maps · GLB load/preload/cache ·
//   charGLBSpawn (normalize+tint) · walk override/retarget ·
//   clip driver (setAnim/update) · bone helpers (yaw/rot/walkFix) ·
//   weapon attach

const CHAR_GLB = {
  // Combine — armored troopers (Grab3D, CC0): white exo-suit + visor helmet
  // reads as a Combine enforcer; camo trooper reads as APD/rebel regulars.
  // Rigged versions ship walk+run clips only — see CHAR_CLIP_ALIAS.
  scifi_soldier: 'assets/characters/realistic/scifi_soldier.glb',
  soldier_camo:  'assets/characters/realistic/soldier_camo.glb',
  // rebels — hooded leather scavenger (Grab3D, CC0): the "listed" fight
  // in rags against the Combine's issued kit. Rigged version ships
  // walk+run only — see CHAR_CLIP_ALIAS.
  rogue_hooded:  'assets/characters/realistic/rogue_hooded.glb',
  // civilians — Grab3D "Casual Man" (CC0): bomber jacket, knit sweater,
  // jeans; same rig family as the soldiers so clips + aliases apply.
  // Ships walk+run natively; 'idle' was retargeted in (tools/retarget_char.py).
  casual_man:    'assets/characters/realistic/casual_man.glb',
};

// per-kind overrides: native GLB height is normalized by charGLBSpawn, this is
// the on-screen stature in metres. tint multiplies the atlas (Combine warm,
// APD steel) — cloned per instance so variants don't bleed.
const CHAR_KIND = {
  enforcer:    { key: 'scifi_soldier',  height: 1.95, tint: 0xffd2a0 },
  cop:         { key: 'soldier_camo',   height: 1.85, tint: 0x9db8d8 },
  rifleman:    { key: 'soldier_camo',   height: 1.9,  tint: 0xd8cfa8 },
  rebel:       { key: 'rogue_hooded',    height: 1.78 },
  rebel_rifle: { key: 'rogue_hooded',    height: 1.78 },
};

// Some rigs ship weapon/shield accessory meshes parented to the rig — the
// game uses its own primitive weapons, so strip theirs at clone time.
const _ACCESSORY_RE = /sword|shield|knife|crossbow|throwable|staff|wand|orb|book|arrow|bolt|potion|mug|1h_|2h_|offhand/i;

const _gltfLoader = (typeof THREE !== 'undefined' && THREE.GLTFLoader) ? new THREE.GLTFLoader() : null;
const _gltfCache = new Map();    // url -> gltf {scene, animations}
const _gltfPending = new Map();  // url -> Promise
const _gltfFailed = new Set();   // url -> permanently failed (stop per-frame retry loops)

// Shared async asset load queue: caps concurrent GLB/FBX fetches to avoid
// HTTP 429 rate limits and retries transient errors with exponential backoff.
const _CHAR_MAX_CONCURRENT = 2;
const _CHAR_RETRY_BACKOFFS = [800, 1600, 3200];
const _charLoadQueue = [];
let _charActiveLoads = 0;

function _charPumpLoadQueue() {
  while (_charActiveLoads < _CHAR_MAX_CONCURRENT && _charLoadQueue.length > 0) {
    const task = _charLoadQueue.shift();
    _charActiveLoads++;
    Promise.resolve()
      .then(task.run)
      .then(
        val => { _charActiveLoads--; _charPumpLoadQueue(); task.res(val); },
        err => { _charActiveLoads--; _charPumpLoadQueue(); task.rej(err); }
      );
  }
}

function _charEnqueueLoad(run) {
  return new Promise((res, rej) => {
    _charLoadQueue.push({ run, res, rej });
    _charPumpLoadQueue();
  });
}

function _charLoadWithRetry(attemptFn) {
  const maxRetries = _CHAR_RETRY_BACKOFFS.length;
  function step(attempt) {
    return _charEnqueueLoad(() => attemptFn(attempt)).catch(err => {
      if (attempt >= maxRetries) throw err;
      const delay = _CHAR_RETRY_BACKOFFS[attempt];
      return new Promise(resolve => {
        const t = setTimeout(resolve, delay);
        if (t && typeof t.unref === 'function') t.unref();
      }).then(() => step(attempt + 1));
    });
  }
  return step(0);
}

function charGLBLoad(url) {
  if (_gltfCache.has(url)) return Promise.resolve(_gltfCache.get(url));
  if (_gltfPending.has(url)) return _gltfPending.get(url);
  if (_gltfFailed.has(url)) return Promise.reject(new Error('GLB previously failed: ' + url));
  if (!_gltfLoader) {
    _gltfFailed.add(url);
    console.warn('[chars] GLTFLoader unavailable — characters stay primitive');
    return Promise.reject(new Error('GLTFLoader unavailable'));
  }
  const fetchUrl = url.includes('?') ? url : url + '?v=4';
  const p = _charLoadWithRetry(() => new Promise((res, rej) => {
    _gltfLoader.load(fetchUrl, res, undefined,
      ev => rej(ev instanceof Error ? ev : new Error('GLB load failed: ' + url)));
  })).then(g => {
    _gltfCache.set(url, g);
    _gltfPending.delete(url);
    return g;
  });
  _gltfPending.set(url, p);
  p.catch(err => {
    _gltfPending.delete(url);
    _gltfFailed.add(url);
    console.warn('[chars] GLB failed to load:', url, '-', err && err.message);
  });
  return p;
}

// Kick off all model downloads in the background — runs at script eval so the
// title screen loads them while the player reads the menu.
function preloadCharacters() {
  if (!_gltfLoader) {
    console.warn('[chars] THREE.GLTFLoader missing — lib/GLTFLoader.js not loaded?');
    return;
  }
  // Preload all 4 character GLBs (~815 KB total) during the title screen so
  // neither enemies nor townsfolk trigger a mid-game load/compile hitch.
  const seen = new Set();
  for (const k in CHAR_GLB) {
    const u = CHAR_GLB[k];
    if (u && !seen.has(u)) seen.add(u);
  }
  Promise.allSettled([...seen].map(charGLBLoad)).then(rs => {
    const ok = rs.filter(r => r.status === 'fulfilled').length;
    console.info(`[chars] ${ok}/${seen.size} character models loaded`);
    warmupLoadedCharacters([...seen]);
  });
}
preloadCharacters();

// ---------- Mixamo FBX runtime animation clips (Blender-free) ----------
// Loads external Mixamo FBX clips via THREE.FBXLoader + fflate, retargets
// Mixamo T-pose bone tracks onto each Grab3D model's exact bind pose (fixing
// swapped Spine/Spine02 hierarchy, per-rig A-pose->T-pose orientation, and
// differing local bone axes; locking Hips X/Z to bind pose to prevent root
// drift while preserving scaled vertical bob), and binds lazily onto every
// humanoid AnimationMixer. Falls back silently to embedded GLB clips +
// procedural stances if any FBX is missing.
const CHAR_MIXAMO_CLIPS = {
  rifle_idle:  'assets/animations/mixamo/Rifle Aiming Idle.fbx',
  rifle_fire:  'assets/animations/mixamo/Firing Rifle.fbx',
  rifle_walk:  'assets/animations/mixamo/Walk With Rifle.fbx',
  rifle_run:   'assets/animations/mixamo/Rifle Run.fbx',
  pistol_idle: 'assets/animations/mixamo/Pistol Idle.fbx',
};

// Grab3D hierarchy runs Hips -> Spine02 (lower waist) -> Spine01 (mid) -> Spine (chest),
// which is inverted vs Mixamo's Hips -> Spine -> Spine1 -> Spine2.
const _MIXAMO_BONE_MAP = {
  hips: 'Hips',
  spine: 'Spine02',
  spine1: 'Spine01', spine01: 'Spine01',
  spine2: 'Spine', spine02: 'Spine',
  neck: 'neck',
  head: 'Head',
  leftshoulder: 'LeftShoulder', leftarm: 'LeftArm', leftforearm: 'LeftForeArm', lefthand: 'LeftHand',
  rightshoulder: 'RightShoulder', rightarm: 'RightArm', rightforearm: 'RightForeArm', righthand: 'RightHand',
  leftupleg: 'LeftUpLeg', leftleg: 'LeftLeg', leftfoot: 'LeftFoot', lefttoebase: 'LeftToeBase',
  rightupleg: 'RightUpLeg', rightleg: 'RightLeg', rightfoot: 'RightFoot', righttoebase: 'RightToeBase',
};

// Segment child hints used to compute shortest-arc bind alignment (e.g. Grab3D A-pose -> Mixamo T-pose).
const _MIXAMO_CHILD_HINT = {
  Spine02: 'Spine01', Spine01: 'Spine', Spine: 'neck', neck: 'Head',
  LeftShoulder: 'LeftArm', LeftArm: 'LeftForeArm', LeftForeArm: 'LeftHand',
  RightShoulder: 'RightArm', RightArm: 'RightForeArm', RightForeArm: 'RightHand',
  LeftUpLeg: 'LeftLeg', LeftLeg: 'LeftFoot', LeftFoot: 'LeftToeBase',
  RightUpLeg: 'RightLeg', RightLeg: 'RightFoot', RightFoot: 'RightToeBase',
};
const _MIXAMO_LEAF_PARENT = {
  LeftHand: 'LeftForeArm', RightHand: 'RightForeArm',
  LeftToeBase: 'LeftFoot', RightToeBase: 'RightFoot',
};

const _fbxLoader = (typeof THREE !== 'undefined' && typeof THREE.FBXLoader === 'function')
  ? new THREE.FBXLoader() : null;
const _mixamoRaw = new Map();      // clipKey -> { fbx, rawClip }
const _mixamoClips = new Map();    // `${modelKey}:${clipKey}` -> retargeted THREE.AnimationClip
const _mixamoPending = new Map();  // clipKey -> Promise
const _mixamoFailed = new Set();   // clipKey -> permanently failed (no retry spam)
let _mixamoVersion = 0;

function _remapMixamoBoneName(rawName) {
  if (!rawName) return null;
  let leaf = rawName;
  const slash = Math.max(leaf.lastIndexOf('/'), leaf.lastIndexOf('|'));
  if (slash >= 0) leaf = leaf.slice(slash + 1);
  // Strip Mixamo rig prefixes ('mixamorig:', 'mixamorig1:', 'mixamorig_', 'mixamorig')
  leaf = leaf.replace(/^mixamorig\d*[:_]?/i, '').trim();
  const mapped = _MIXAMO_BONE_MAP[leaf.toLowerCase()];
  return mapped || null;
}

function _mixamoBoneDir(a, b, va, vb) {
  if (!a || !b) return null;
  a.getWorldPosition(va);
  b.getWorldPosition(vb);
  const d = vb.sub(va);
  return d.lengthSq() > 1e-8 ? d.normalize().clone() : null;
}

// Retarget a raw Mixamo FBX clip onto a specific Grab3D target bind pose:
//   W_target(t) = W_src(t) * W_src_bind^-1 * O_align * W_tgt_bind
// where O_align aligns target's bind limb vector onto Mixamo's T-pose vector.
function _retargetMixamoClip(clipKey, rawEntry, targetScene) {
  if (!rawEntry || !rawEntry.rawClip || !rawEntry.fbx || !targetScene) return null;
  const { fbx, rawClip } = rawEntry;
  if (!rawClip.tracks || !rawClip.tracks.length) return null;

  fbx.updateMatrixWorld(true);
  targetScene.updateMatrixWorld(true);

  const srcByTgt = {};
  fbx.traverse(o => {
    if (!o.isBone && o.type !== 'Bone') return;
    const tn = _remapMixamoBoneName(o.name);
    if (tn && !srcByTgt[tn]) srcByTgt[tn] = o;
  });

  const tgtByTgt = {};
  const tgtByLower = {};
  targetScene.traverse(o => {
    if (!o.isBone && o.type !== 'Bone') return;
    const low = (o.name || '').toLowerCase();
    if (!tgtByLower[low]) tgtByLower[low] = o;
  });
  for (const k in _MIXAMO_BONE_MAP) {
    const tn = _MIXAMO_BONE_MAP[k];
    if (!tgtByTgt[tn]) {
      const found = tgtByLower[tn.toLowerCase()];
      if (found) tgtByTgt[tn] = found;
    }
  }

  const va = new THREE.Vector3(), vb = new THREE.Vector3();
  const wS0 = new THREE.Quaternion(), wT0 = new THREE.Quaternion();
  const C = {};
  for (const tn in tgtByTgt) {
    const sb = srcByTgt[tn], tb = tgtByTgt[tn];
    if (!sb || !tb) continue;
    sb.getWorldQuaternion(wS0);
    tb.getWorldQuaternion(wT0);
    const oAlign = new THREE.Quaternion();
    const childName = _MIXAMO_CHILD_HINT[tn];
    if (childName && childName !== tn) {
      const dT = _mixamoBoneDir(tb, tgtByTgt[childName], va, vb);
      const dS = _mixamoBoneDir(sb, srcByTgt[childName], va, vb);
      if (dT && dS) oAlign.setFromUnitVectors(dT, dS);
    } else if (_MIXAMO_LEAF_PARENT[tn]) {
      const pName = _MIXAMO_LEAF_PARENT[tn];
      const dT = _mixamoBoneDir(tgtByTgt[pName], tb, va, vb);
      const dS = _mixamoBoneDir(srcByTgt[pName], sb, va, vb);
      if (dT && dS) oAlign.setFromUnitVectors(dT, dS);
    }
    C[tn] = wS0.clone().invert().multiply(oAlign).multiply(wT0);
  }

  const tracks = [];
  const seenQuat = new Set();
  let sawHipPos = false;
  const q = new THREE.Quaternion();
  const prevQ = new THREE.Quaternion();
  const wParT = new THREE.Quaternion();
  const wParS = new THREE.Quaternion();

  for (let i = 0; i < rawClip.tracks.length; i++) {
    const tr = rawClip.tracks[i];
    if (!tr || !tr.name) continue;
    const dot = tr.name.lastIndexOf('.');
    if (dot < 0) continue;
    const prop = tr.name.slice(dot + 1);
    const tn = _remapMixamoBoneName(tr.name.slice(0, dot));
    if (!tn) continue;
    const tb = tgtByTgt[tn];
    if (!tb) continue;

    if (prop === 'position' && tn === 'Hips' && !sawHipPos) {
      sawHipPos = true;
      const sb = srcByTgt['Hips'];
      const srcBindY = sb ? sb.position.y : 0;
      const tgtBindX = tb.position.x, tgtBindY = tb.position.y, tgtBindZ = tb.position.z;
      const yScale = (srcBindY > 1e-3 && tgtBindY > 1e-3) ? (tgtBindY / srcBindY) : 1;
      const vals = new Float32Array(tr.values.length);
      for (let j = 0; j < tr.values.length; j += 3) {
        vals[j]     = tgtBindX; // drop horizontal X drift
        vals[j + 1] = tgtBindY + (tr.values[j + 1] - srcBindY) * yScale; // preserve vertical bob/crouch
        vals[j + 2] = tgtBindZ; // drop horizontal Z drift
      }
      tracks.push(new THREE.VectorKeyframeTrack(tb.name + '.position', tr.times.slice(), vals));
      continue;
    }

    if (prop !== 'quaternion' || seenQuat.has(tn) || !C[tn]) continue;
    seenQuat.add(tn);

    const par = tb.parent;
    let cParInv = null;
    if (par && (par.isBone || par.type === 'Bone')) {
      for (const pKey in tgtByTgt) {
        if (tgtByTgt[pKey] === par && C[pKey]) {
          cParInv = C[pKey].clone().invert();
          break;
        }
      }
    }
    if (!cParInv) {
      if (par) par.getWorldQuaternion(wParT); else wParT.identity();
      const sb = srcByTgt[tn];
      if (sb && sb.parent) sb.parent.getWorldQuaternion(wParS); else wParS.identity();
      cParInv = wParT.clone().invert().multiply(wParS);
    }

    const cSelf = C[tn];
    const vals = new Float32Array(tr.values.length);
    for (let j = 0; j < tr.values.length; j += 4) {
      q.set(tr.values[j], tr.values[j + 1], tr.values[j + 2], tr.values[j + 3]).normalize();
      q.premultiply(cParInv).multiply(cSelf).normalize();
      if (j > 0 && q.dot(prevQ) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      prevQ.copy(q);
      vals[j] = q.x; vals[j + 1] = q.y; vals[j + 2] = q.z; vals[j + 3] = q.w;
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(tb.name + '.quaternion', tr.times.slice(), vals));
  }

  if (!tracks.length) return null;
  const dur = (Number.isFinite(rawClip.duration) && rawClip.duration > 0.01) ? rawClip.duration : -1;
  const clip = new THREE.AnimationClip(clipKey, dur, tracks);
  clip.userData = { mixamo: true, mixamoKey: clipKey };
  return clip;
}

// Walk With Rifle.fbx authors a static 1-keyframe low-pelvis carry on all 8 arm
// bones (hands down at Hips height ~0.96m). Transfer Rifle Aiming Idle's upper-body
// arm pose into Walk With Rifle's chest (Spine) frame so walking riflemen hold
// their weapon at chest/shoulder aiming height instead of snapping down to pelvis.
function _applyRifleWalkReadyArms(walkClip, modelKey, targetScene) {
  if (!walkClip || !targetScene || !_mixamoRaw.has('rifle_idle')) return false;
  const idleClip = _getMixamoClipForModel('rifle_idle', modelKey, targetScene);
  if (!idleClip) return false;
  const getBone = (root, name) => {
    let found = null;
    root.traverse(o => { if (!found && (o.isBone || o.type === 'Bone') && o.name === name) found = o; });
    return found;
  };

  // Evaluate both clips at t=0 on isolated clones so cached scenes stay pristine
  const sWalk = THREE.SkeletonUtils.clone(targetScene);
  const mWalk = new THREE.AnimationMixer(sWalk);
  mWalk.clipAction(walkClip).play();
  mWalk.setTime(0);
  sWalk.updateMatrixWorld(true);

  const sIdle = THREE.SkeletonUtils.clone(targetScene);
  const mIdle = new THREE.AnimationMixer(sIdle);
  mIdle.clipAction(idleClip).play();
  mIdle.setTime(0);
  sIdle.updateMatrixWorld(true);

  const chestWalk = getBone(sWalk, 'Spine');
  if (!chestWalk) return false;
  const wChestWalk = new THREE.Quaternion();
  chestWalk.getWorldQuaternion(wChestWalk);
  const wChestWalkInv = wChestWalk.clone().invert();

  const armTracks = {};
  for (const side of ['Left', 'Right']) {
    const shIdle = getBone(sIdle, side + 'Shoulder');
    if (shIdle) {
      const wShIdle = new THREE.Quaternion();
      shIdle.getWorldQuaternion(wShIdle);
      const qSh = wChestWalkInv.clone().multiply(wShIdle);
      armTracks[side + 'Shoulder.quaternion'] = new THREE.QuaternionKeyframeTrack(
        side + 'Shoulder.quaternion', [0], [qSh.x, qSh.y, qSh.z, qSh.w]
      );
    }
    for (const seg of ['Arm', 'ForeArm', 'Hand']) {
      const bIdle = getBone(sIdle, side + seg);
      if (bIdle) {
        const q = bIdle.quaternion;
        armTracks[side + seg + '.quaternion'] = new THREE.QuaternionKeyframeTrack(
          side + seg + '.quaternion', [0], [q.x, q.y, q.z, q.w]
        );
      }
    }
  }

  walkClip.tracks = walkClip.tracks.map(tr => armTracks[tr.name] || tr);
  if (walkClip.userData) walkClip.userData.hasReadyArms = true;
  return true;
}

function _getMixamoClipForModel(clipKey, modelKey, fallbackRoot) {
  const rawEntry = _mixamoRaw.get(clipKey);
  if (!rawEntry) return null;
  const cacheKey = (modelKey || 'default') + ':' + clipKey;
  if (_mixamoClips.has(cacheKey)) return _mixamoClips.get(cacheKey);
  const url = modelKey && CHAR_GLB[modelKey];
  const cachedGltf = url && _gltfCache.get(url);
  const targetScene = (cachedGltf && cachedGltf.scene) || fallbackRoot;
  if (!targetScene) return null;
  const clip = _retargetMixamoClip(clipKey, rawEntry, targetScene);
  if (clip) {
    if (clipKey === 'rifle_walk') _applyRifleWalkReadyArms(clip, modelKey, targetScene);
    _mixamoClips.set(cacheKey, clip);
  }
  return clip;
}

function charMixamoLoad(key) {
  if (_mixamoRaw.has(key)) return Promise.resolve(_mixamoRaw.get(key));
  if (_mixamoPending.has(key)) return _mixamoPending.get(key);
  if (_mixamoFailed.has(key)) return Promise.reject(new Error('Mixamo FBX previously failed: ' + key));
  const url = CHAR_MIXAMO_CLIPS[key];
  if (!url || !_fbxLoader) {
    _mixamoFailed.add(key);
    return Promise.reject(new Error('FBXLoader or clip URL unavailable: ' + key));
  }
  const encoded = encodeURI(url);
  const fetchUrl = encoded.includes('?') ? encoded : encoded + '?v=1';
  const p = _charLoadWithRetry(() => new Promise((res, rej) => {
    _fbxLoader.load(
      fetchUrl,
      res,
      undefined,
      ev => rej(ev instanceof Error ? ev : new Error('Mixamo FBX load failed: ' + url))
    );
  })).then(fbx => {
    const anims = fbx && fbx.animations;
    const rawClip = anims && anims.length ? (anims.find(a => a && a.tracks && a.tracks.length) || anims[0]) : null;
    if (!rawClip) throw new Error('No valid humanoid bone tracks in FBX: ' + url);
    const entry = { fbx, rawClip };
    _mixamoRaw.set(key, entry);
    // If rifle_idle finished after rifle_walk was already retargeted, rebuild
    // rifle_walk so its static pelvis-level arms lift to ready aiming height.
    if (key === 'rifle_idle') {
      for (const ck of [..._mixamoClips.keys()]) {
        if (ck.endsWith(':rifle_walk')) {
          const cClip = _mixamoClips.get(ck);
          if (!cClip || !cClip.userData || !cClip.userData.hasReadyArms) _mixamoClips.delete(ck);
        }
      }
    }
    _mixamoVersion++;
    _mixamoPending.delete(key);
    return entry;
  });
  _mixamoPending.set(key, p);
  p.catch(err => {
    _mixamoPending.delete(key);
    _mixamoFailed.add(key);
    console.warn('[chars] Mixamo clip fallback (using embedded GLB):', key, '-', err && err.message);
  });
  return p;
}

function preloadMixamoClips() {
  if (!_fbxLoader) return;
  const keys = Object.keys(CHAR_MIXAMO_CLIPS);
  Promise.allSettled(keys.map(charMixamoLoad)).then(rs => {
    const ok = rs.filter(r => r.status === 'fulfilled').length;
    if (ok > 0) console.info(`[chars] ${ok}/${keys.length} Mixamo FBX clips loaded`);
  });
}
preloadMixamoClips();

function charGLBBindMixamo(c) {
  if (!c || !c.mixer || !c.actions) return false;
  if (c._mixamoVer === _mixamoVersion) return !!(c._mixamoKeys && c._mixamoKeys.size);
  c._mixamoVer = _mixamoVersion;
  if (!_mixamoRaw.size) return false;
  if (!c._mixamoKeys) c._mixamoKeys = new Set();
  let bound = false;
  _mixamoRaw.forEach((_, key) => {
    const oldAct = c.actions[key];
    const oldClip = oldAct && oldAct.getClip && oldAct.getClip();
    const needsReadyUpgrade = key === 'rifle_walk' && _mixamoRaw.has('rifle_idle') &&
      (!oldClip || !oldClip.userData || !oldClip.userData.hasReadyArms);
    if (!c._mixamoKeys.has(key) || needsReadyUpgrade) {
      const clip = _getMixamoClipForModel(key, c.modelKey, c.root);
      if (clip && clip !== oldClip) {
        const wasCurrent = oldAct && c.current === oldAct;
        const prevTime = oldAct ? oldAct.time : 0;
        if (oldAct) {
          oldAct.setEffectiveWeight(0);
          oldAct.stop();
          if (oldClip) c.mixer.uncacheClip(oldClip);
        }
        const nextAct = c.mixer.clipAction(clip);
        c.actions[key] = nextAct;
        c._mixamoKeys.add(key);
        if (wasCurrent) {
          nextAct.reset();
          nextAct.time = prevTime;
          nextAct.setEffectiveWeight(1).play();
          c.current = nextAct;
        }
        bound = true;
      }
    }
  });
  return bound || c._mixamoKeys.size > 0;
}

function charGLBHasMixamo(c, key) {
  return !!(c && c._mixamoKeys && c._mixamoKeys.has(key) && c.actions && c.actions[key]);
}

function charGLBIsMixamoActive(c) {
  if (!c) return false;
  if (c.current && c.current.getClip) {
    const clip = c.current.getClip();
    if (clip && clip.userData && clip.userData.mixamo) return true;
  }
  if (c._overlay && c._overlay.act && c._overlay.act.getClip) {
    const oClip = c._overlay.act.getClip();
    if (oClip && oClip.userData && oClip.userData.mixamo) return true;
  }
  return false;
}

// Upload textures for loaded models and run ONE batched compile while still
// on the title screen. Never run full-scene renderer.compile(scene, camera)
// once gameplay has started — that walks every mesh in the world and stalls.
const _warmedUrls = new Set();
function _initCharTextures(root) {
  if (typeof renderer === 'undefined' || !renderer) return;
  root.traverse(o => {
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) {
      for (const k in m) {
        const t = m[k];
        if (t && t.isTexture) { try { renderer.initTexture(t); } catch (_) {} }
      }
    }
  });
}

function warmupLoadedCharacters(urls) {
  if (typeof renderer === 'undefined' || !renderer || typeof scene === 'undefined' || !scene ||
      typeof camera === 'undefined' || !camera) return;
  const _t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
  const started = typeof uiStartedFlag === 'function' && uiStartedFlag();
  const staged = [];
  const fwd = new THREE.Vector3();
  camera.getWorldDirection(fwd);
  for (const url of urls) {
    if (_warmedUrls.has(url) || !_gltfCache.has(url)) continue;
    const key = Object.keys(CHAR_GLB).find(k => CHAR_GLB[k] === url);
    if (!key) continue;
    _warmedUrls.add(url);
    const c = charGLBSpawn(key, 1.8);
    if (!c) continue;
    _initCharTextures(c.root);
    if (!started) {
      c.root.traverse(o => { if (o.isMesh) o.frustumCulled = false; });
      c.root.position.copy(camera.position).addScaledVector(fwd, 6 + staged.length * 1.6);
      scene.add(c.root);
      staged.push(c.root);
    }
  }
  if (staged.length) {
    try {
      renderer.compile(scene, camera);
      if (renderer.shadowMap && renderer.shadowMap.enabled && typeof sunLight !== 'undefined' && sunLight && sunLight.castShadow) {
        renderer.shadowMap.needsUpdate = true;
      }
      const prevRT = renderer.getRenderTarget();
      const targetRT = (typeof _fx !== 'undefined' && _fx && typeof _fxEnabled !== 'undefined' && _fxEnabled) ? _fx.sceneRT : null;
      renderer.setRenderTarget(targetRT);
      renderer.render(scene, camera);
      renderer.setRenderTarget(prevRT);
    } catch (e) { console.warn('[chars] warmup failed', e); }
    for (const w of staged) scene.remove(w);
  }
  if (_t0 && typeof profAsyncRecord === 'function') {
    profAsyncRecord('charWarmup', performance.now() - _t0, staged.length + ' staged');
  }
}

function warmupCharacterUrl(url) {
  warmupLoadedCharacters([url]);
}

function charGLBReady(key) {
  const u = CHAR_GLB[key];
  return !!u && _gltfCache.has(u);
}

// Civilians share one body — the Grab3D "Casual Man" (bomber jacket,
// knit sweater, jeans) — plus per-spot tint (charCivTint) for subtle
// variety. Named civs (Ellis, handler) use casual_man with distinct tints.
const _CIV_KEYS = ['casual_man'];
function charCivKey(seed) {
  return _CIV_KEYS[Math.abs(Math.floor((seed || Math.random()) * 997)) % _CIV_KEYS.length];
}
// subtle near-white tints multiplied over the whole atlas — reads as a
// different shirt/complexion at distance without dyeing the body
const _CIV_TINTS = [0xffffff, 0xfff0e0, 0xe8f0ff, 0xf0f5e8, 0xf5ecf2, 0xeef2f5, 0xf5f0e4];
function charCivTint(seed) {
  return _CIV_TINTS[Math.abs(Math.floor((seed || Math.random()) * 997)) % _CIV_TINTS.length];
}
// Townsfolk shouldn't repeat bodies while the pool still has unused
// models — deterministic seed pick, then scan forward for a free key.
const _civUsed = new Set();
function charCivKeyUnique(seed) {
  const n = _CIV_KEYS.length;
  let i = Math.abs(Math.floor((seed || Math.random()) * 997)) % n;
  if (_civUsed.has(_CIV_KEYS[i])) {
    for (let k = 1; k < n; k++) {
      const j = (i + k) % n;
      if (!_civUsed.has(_CIV_KEYS[j])) { i = j; break; }
    }
  }
  _civUsed.add(_CIV_KEYS[i]);
  return _CIV_KEYS[i];
}

// Spawn a skinned clone normalized to `height` metres with feet at y=0.
// Returns {root, mixer, actions, current} or null when the GLB isn't cached.
function charGLBSpawn(key, height, opts) {
  opts = opts || {};
  const url = CHAR_GLB[key];
  let g = url && _gltfCache.get(url);
  if (!g) {
    if (url && !_gltfFailed.has(url)) charGLBLoad(url).then(() => warmupCharacterUrl(url)).catch(() => {}); // lazy-load: retry callers pick it up later
    return null;
  }
  const root = THREE.SkeletonUtils.clone(g.scene);
  // decimated '_lod' skinned twins (tools/make_lod.py) pair into
  // THREE.LOD distance swaps — characters are ~half the scene's visible
  // tris and most sit far from the camera. Identity LOD wrapper keeps
  // world transforms; both levels share the same skeleton/bones.
  const CHAR_LOD_DIST = 30;
  root.userData = root.userData || {};
  root.userData.assetClass = 'character';
  const _skinned = [];
  root.traverse(o => { if (o.isSkinnedMesh) _skinned.push(o); });
  for (const lo of _skinned) {
    if (!/_lod$/.test(lo.name)) continue;
    const hi = _skinned.find(m => m.name === lo.name.slice(0, -4));
    if (!hi || hi.parent !== lo.parent) continue;
    const lod = new THREE.LOD();
    lo.parent.add(lod);
    lod.add(hi); lod.add(lo);
    lod.addLevel(hi, 0);
    lod.addLevel(lo, CHAR_LOD_DIST);
  }
  // strip accessory meshes (swords/shields/etc.) — keep body + capes
  if (_ACCESSORY_RE.source) {
    root.traverse(o => {
      if (o.isMesh || o.isSkinnedMesh) {
        for (let p = o; p; p = p.parent) {
          if (p.name && _ACCESSORY_RE.test(p.name)) { o.visible = false; break; }
        }
      }
    });
  }
  // measure only VISIBLE meshes — hidden accessory meshes (swords etc.)
  // would otherwise inflate the box and shrink the normalized character.
  // Skinned meshes also expand the box by their skeleton's bone positions:
  // some exports (the Grab3D soldiers) store mesh geometry in metres but
  // bones in centimetres under a 0.01 armature, so the geometry box alone
  // reads ~100x too small and the root gets scaled ~100x — bones then
  // render the character ~170 m in the air.
  const box = new THREE.Box3();
  const _bv = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse(o => {
    if (!(o.isMesh || o.isSkinnedMesh) || !o.visible) return;
    box.expandByObject(o);
    if (o.isSkinnedMesh && o.skeleton) {
      for (const b of o.skeleton.bones) {
        b.getWorldPosition(_bv);
        box.expandByPoint(_bv);
      }
    }
    // skinned verts are positioned by bones, not the mesh node — the
    // geometry bounding sphere can't be trusted for culling
    o.frustumCulled = false;
  });
  if (box.isEmpty()) box.setFromObject(root);
  const h = Math.max(0.01, box.max.y - box.min.y);
  const s = (height || 1.8) / h;
  root.scale.setScalar(s);
  root.position.y = -box.min.y * s; // feet on the floor
  if (opts.tint != null) {
    const c = new THREE.Color(opts.tint);
    root.traverse(o => {
      if ((o.isMesh || o.isSkinnedMesh) && o.material) {
        if (Array.isArray(o.material)) {
          o.material = o.material.map(m => { const mc = m.clone(); if (mc.color) mc.color.multiply(c); return mc; });
        } else {
          const mc = o.material.clone();
          if (mc.color) mc.color.multiply(c);
          o.material = mc;
        }
      }
    });
  }
  // Snapshot neutral lower-body + clavicle bind quaternions before any clip runs
  // so partial clips ('idle', 'rifle_fire', 'hit_reaction') never freeze legs mid-stride.
  const standBind = [];
  root.traverse(o => {
    if (!o.isBone && o.type !== 'Bone') return;
    const n = o.name || '';
    if (/^(hips|pelvis)$|upleg|thigh|leftleg|rightleg|shin|calf|foot|toe|shoulder|clavicle/i.test(n) && !/end|ik|twist/i.test(n)) {
      standBind.push({ bone: o, quat: o.quaternion.clone() });
    }
  });
  const mixer = new THREE.AnimationMixer(root);
  const actions = {};
  for (const clip of g.animations || []) actions[clip.name.toLowerCase()] = mixer.clipAction(clip);
  // unified humanoid walk — everyone walks like Dan (the soldier_camo
  // stride). Only same-rig models can take the clip directly: the
  // rogue_hooded rebels share the Grab3D skeleton. Cross-rig retargeting
  // is disabled — different bind conventions produced broken limb poses.
  const walkClip = charWalkOverride(key, root);
  if (walkClip) actions['walk'] = mixer.clipAction(walkClip);
  const handle = { root, mixer, actions, current: null, height: h * s,
                   alias: CHAR_CLIP_ALIAS[key] || null, standBind,
                   modelKey: key, _mixamoVer: -1, _mixamoKeys: null };
  charGLBBindMixamo(handle);
  return handle;
}

let _soldierWalkClip = null;
function charWalkOverride(key, root) {
  if (key !== 'rogue_hooded') return null; // same Grab3D rig as the soldiers
  const sg = _gltfCache.get(CHAR_GLB.soldier_camo);
  if (!sg) return null; // soldier still parsing — later spawns pick it up
  if (!_soldierWalkClip) {
    _soldierWalkClip = (sg.animations || []).find(c => /^walk$/i.test(c.name)) || null;
  }
  return _soldierWalkClip;
}

// Preferred clip names per state — first match wins, then prefix match so
// 'death' finds 'death_a'/'death_b' and 'walk' finds 'walking_a'.
const CHAR_ANIM_PREFS = {
  idle:        ['idle', 'unarmed_idle', 'idle_fight'],
  walk:        ['walk', 'walking_a', 'walking_b', 'walking_c', 'walk_carry', 'rifle_walk', 'pistol_walk'],
  run:         ['run', 'running_a', 'running_b', 'run_carry', 'sprint', 'rifle_run'],
  rifle_idle:  ['rifle_idle', 'idle', 'unarmed_idle'],
  rifle_walk:  ['rifle_walk', 'walk', 'walking_a'],
  rifle_run:   ['rifle_run', 'run', 'running_a'],
  rifle_fire:  ['rifle_fire', 'shoot', 'idle'],
  pistol_idle: ['pistol_idle', 'idle', 'unarmed_idle'],
  attack: ['1h_melee_attack_chop', '1h_melee_attack_slice_diagonal',
           'swordslash', 'unarmed_melee_attack_punch_a', 'punch', 'kick',
           'stealth_kill_attacker'],
  shoot:  ['rifle_fire', 'pistol_idle', '1h_ranged_shoot', 'shoot_onehanded',
           '1h_ranged_shooting'],
  hit:    ['hit_reaction', 'hit_head', 'hit_a', 'receivehit', 'hit_b',
           'hit_knockout', 'defeat', 'hit'],
  death:  ['death', 'death_a', 'death_b', 'death_walking'],
};
// one-shot clips freeze on their last frame instead of looping
const CHAR_ANIM_ONCE = new Set(['attack', 'shoot', 'rifle_fire', 'hit', 'death']);

// Melee attacks are now driven by procedural torso+arm arcs (charGLBMeleeSwing)
// over live locomotion rather than aliasing 'attack' onto slow 0.4x walk.
const CHAR_CLIP_ALIAS = {};

// ---------- velocity-driven humanoid locomotion engine ----------
// Shared across enemy troops (enemies.js), sidewalk strollers / townsfolk
// (settlement.js), and intro walkers (intro.js). Eliminates fixed-timer
// frantic shuffling, standing leg jitter, and threshold chattering by:
//   1. Clamping delta time (LOCO_CFG.dtMax) against GC/tab-switch spikes
//   2. Filtering measured horizontal displacement speed (removes 60Hz/120Hz
//      Cannon substep 0x/2x velocity ripple and wall-grinding false runs)
//   3. Enforcing Schmitt-trigger hysteresis between idle, relaxed long-stride
//      walk (patrol), and sprint/run (pursuit)
//   4. Advancing stride phase strictly from ground speed / stride length
//   5. Exponentially lerping every limb joint and heading yaw
const LOCO_CFG = {
  dtMax: 0.05,          // max clamped dt (s) for animation & phase integration
  walkEnter: 0.30,      // m/s: idle -> walk
  walkExit:  0.16,      // m/s: walk -> idle (hysteresis)
  runEnter:  2.65,      // m/s: walk -> run  (above patrol speeds ~1.55–2.2 m/s)
  runExit:   2.25,      // m/s: run  -> walk (hysteresis)
  walkCycleDist: 1.95,  // m per full 2-step relaxed patrol walk cycle (~0.975 m/step)
  runCycleDist:  2.75,  // m per full 2-step pursuit sprint cycle (~1.375 m/step)
  walkRefSpd: 2.15,     // m/s at which GLB walk clip plays at 1.0x
  runRefSpd:  3.55,     // m/s at which GLB run clip plays at 1.0x
  velSmoothHz:  8.5,    // low-pass smoothing rate on horizontal ground speed
  gaitBlendHz:  6.5,    // smooth idle/walk/run kinematic weight blending
  jointLerpHz: 11.5,    // smooth exponential lerp for leg/arm/knee/elbow/torso joints
  yawLerpHz:    9.0,    // smooth angular damping for heading yaw
};

function locoClampDt(dt) {
  if (!Number.isFinite(dt) || dt <= 0) return 1 / 60;
  return dt > LOCO_CFG.dtMax ? LOCO_CFG.dtMax : dt;
}

function locoLerpYaw(cur, target, dt, rateHz) {
  if (!Number.isFinite(target)) return Number.isFinite(cur) ? cur : 0;
  const c = Number.isFinite(cur) ? cur : target;
  const h = locoClampDt(dt);
  let diff = target - c;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const a = 1 - Math.exp(-(rateHz || LOCO_CFG.yawLerpHz) * h);
  return c + diff * a;
}

function locoCreateState(x, z, seed) {
  const ph = Number.isFinite(seed) ? seed : Math.random() * Math.PI * 2;
  return {
    prevX: Number.isFinite(x) ? x : null,
    prevZ: Number.isFinite(z) ? z : null,
    rawSpd: 0,
    smoothSpd: 0,
    fwdDot: 1,
    rightDot: 0,
    moveDir: 'forward', // 'forward' | 'backward' | 'strafe'
    state: 'idle', // 'idle' | 'walk' | 'run'
    walkWeight: 0,
    runWeight: 0,
    phase: ph % (Math.PI * 2),
    idleT: ph,
    legL: 0, legR: 0,
    legLZ: 0, legRZ: 0,
    kneeL: 0, kneeR: 0,
    armL: 0, armR: 0,
    elbowL: 0, elbowR: 0,
    torsoX: 0, torsoZ: 0,
    headX: 0, headZ: 0,
    bobY: 0,
  };
}

function locoResetState(loco, x, z, armRRest) {
  if (!loco) return;
  loco.prevX = Number.isFinite(x) ? x : null;
  loco.prevZ = Number.isFinite(z) ? z : null;
  loco.rawSpd = 0;
  loco.smoothSpd = 0;
  loco.fwdDot = 1;
  loco.rightDot = 0;
  loco.moveDir = 'forward';
  loco.state = 'idle';
  loco.walkWeight = 0;
  loco.runWeight = 0;
  loco.legL = 0; loco.legR = 0;
  loco.legLZ = 0; loco.legRZ = 0;
  loco.kneeL = 0; loco.kneeR = 0;
  loco.armL = 0; loco.armR = armRRest || 0;
  loco.elbowL = 0; loco.elbowR = 0;
  loco.torsoX = 0; loco.torsoZ = 0;
  loco.headX = 0; loco.headZ = 0;
  loco.bobY = 0;
}

// Advance velocity-driven locomotion state from actual horizontal world position (x, z).
// opts: { grounded, forceIdle, noRun, strideScale, maxSpd, walkEnter, walkExit, runEnter, runExit, facingYaw }
function locoStep(loco, x, z, dt, opts) {
  if (!loco) return null;
  const h = locoClampDt(dt);
  const grounded = !(opts && opts.grounded === false);
  const maxSpd = (opts && opts.maxSpd) || 8.0;

  let instSpd = 0;
  let stepDx = 0;
  let stepDz = 0;
  let stepDist = 0;
  if (loco.prevX !== null && Number.isFinite(x) && Number.isFinite(z)) {
    stepDx = x - loco.prevX;
    stepDz = z - loco.prevZ;
    stepDist = Math.hypot(stepDx, stepDz);
    // Reject single-frame teleports (> 1.5m in one clamped frame) so respawns never spike speed
    if (grounded && stepDist < 1.5) {
      instSpd = Math.min(maxSpd, stepDist / h);
    }
  }
  if (Number.isFinite(x)) loco.prevX = x;
  if (Number.isFinite(z)) loco.prevZ = z;
  loco.rawSpd = instSpd;

  // Exponential low-pass filter eliminates 60Hz/120Hz physics substep ripple
  const vRate = grounded ? LOCO_CFG.velSmoothHz : 14.0;
  const vAlpha = 1 - Math.exp(-vRate * h);
  loco.smoothSpd += (instSpd - loco.smoothSpd) * vAlpha;
  if (loco.smoothSpd < 0.005 && instSpd === 0) loco.smoothSpd = 0;

  // Dot product between horizontal facing vector (+Z rotated by yaw) and actual movement velocity
  let targetFwd = 1;
  let targetRight = 0;
  const hasYaw = opts && Number.isFinite(opts.facingYaw);
  if (grounded && hasYaw && stepDist > 1e-4 && stepDist < 1.5 && instSpd > 0.08) {
    const yaw = opts.facingYaw;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const vx = stepDx / stepDist, vz = stepDz / stepDist;
    targetFwd = Math.max(-1, Math.min(1, vx * fx + vz * fz));
    targetRight = Math.max(-1, Math.min(1, vx * rx + vz * rz));
  }
  const dAlpha = 1 - Math.exp(-10.5 * h);
  loco.fwdDot = (Number.isFinite(loco.fwdDot) ? loco.fwdDot : 1) + (targetFwd - (Number.isFinite(loco.fwdDot) ? loco.fwdDot : 1)) * dAlpha;
  loco.rightDot = (Number.isFinite(loco.rightDot) ? loco.rightDot : 0) + (targetRight - (Number.isFinite(loco.rightDot) ? loco.rightDot : 0)) * dAlpha;
  if (loco.fwdDot < -0.20) loco.moveDir = 'backward';
  else if (Math.abs(loco.rightDot) > Math.abs(loco.fwdDot) + 0.15 && Math.abs(loco.rightDot) > 0.35) loco.moveDir = 'strafe';
  else loco.moveDir = 'forward';

  // Schmitt-trigger hysteresis between idle, relaxed walk, and sprint/run.
  // Never allow forward sprint ('run') when backpedaling or pure lateral strafing!
  const v = loco.smoothSpd;
  const walkEnter = (opts && opts.walkEnter) || LOCO_CFG.walkEnter;
  const walkExit  = (opts && opts.walkExit)  || LOCO_CFG.walkExit;
  const runEnter  = (opts && opts.runEnter)  || LOCO_CFG.runEnter;
  const runExit   = (opts && opts.runExit)   || LOCO_CFG.runExit;
  const allowRun  = !(opts && opts.noRun) && loco.fwdDot >= 0.25;

  let st = loco.state || 'idle';
  if (!grounded || (opts && opts.forceIdle)) {
    st = 'idle';
  } else if (st === 'idle') {
    if (allowRun && v >= runEnter) st = 'run';
    else if (v >= walkEnter) st = 'walk';
  } else if (st === 'walk') {
    if (v <= walkExit) st = 'idle';
    else if (allowRun && v >= runEnter) st = 'run';
  } else if (st === 'run') {
    if (v <= walkExit) st = 'idle';
    else if (!allowRun || v <= runExit) st = 'walk';
  }
  loco.state = st;

  // Smooth kinematic envelope weights (no abrupt pose snaps on start/stop/sprint)
  const bAlpha = 1 - Math.exp(-LOCO_CFG.gaitBlendHz * h);
  const wantMove = st === 'idle' ? 0
    : Math.min(1, Math.max(0.32, (v - walkExit) / Math.max(0.35, 1.35 - walkExit)));
  const wantRun = st === 'run' ? 1 : 0;
  loco.walkWeight += (wantMove - loco.walkWeight) * bAlpha;
  loco.runWeight  += (wantRun - loco.runWeight) * bAlpha;
  if (loco.walkWeight < 0.002 && wantMove === 0) loco.walkWeight = 0;
  if (loco.runWeight < 0.002 && wantRun === 0) loco.runWeight = 0;

  // Advance stride phase strictly proportional to horizontal ground distance travelled,
  // reversing smoothly when backpedaling (fwdDot < -0.15) so legs never run forward while moving backward.
  const strideScale = (opts && opts.strideScale) || 1.0;
  const cycleDist = (LOCO_CFG.walkCycleDist + (LOCO_CFG.runCycleDist - LOCO_CFG.walkCycleDist) * loco.runWeight) * strideScale;
  if (grounded && v > 0.04 && loco.walkWeight > 0.01) {
    const rawDPhase = (v * h / Math.max(0.5, cycleDist)) * Math.PI * 2;
    const phaseSign = loco.fwdDot < -0.15
      ? -Math.max(0.45, Math.min(1, -loco.fwdDot))
      : (Math.abs(loco.fwdDot) < 0.25 && Math.abs(loco.rightDot) > 0.35 ? 0.72 : 1.0);
    const tau = Math.PI * 2;
    loco.phase = (((loco.phase + rawDPhase * phaseSign) % tau) + tau) % tau;
  }
  loco.idleT += h;
  return loco;
}

// Apply smoothed velocity-driven stride & idle pose onto a humanoid rig's joints.
// opts: { legSign, legAmpScale, armAmpScale, rightArmRest, skipRightArm, skipUpper, bobScale }
function locoApplyRig(loco, rig, dt, opts) {
  if (!loco || !rig) return;
  const h = locoClampDt(dt);
  const jAlpha = 1 - Math.exp(-LOCO_CFG.jointLerpHz * h);
  const legSign = (opts && opts.legSign != null) ? opts.legSign : 1;
  const legScale = (opts && opts.legAmpScale != null) ? opts.legAmpScale : 1;
  const armScale = (opts && opts.armAmpScale != null) ? opts.armAmpScale : 1;
  const armRRest = (opts && opts.rightArmRest != null) ? opts.rightArmRest : 0;
  const bobScale = (opts && opts.bobScale != null) ? opts.bobScale : 1;

  const wMove = loco.walkWeight;
  const wRun = loco.runWeight;
  const ph = loco.phase;
  const sw = Math.sin(ph);
  const fwdDot = Number.isFinite(loco.fwdDot) ? loco.fwdDot : 1;
  const rightDot = Number.isFinite(loco.rightDot) ? loco.rightDot : 0;
  const isBack = fwdDot < -0.15;
  const latMag = Math.min(1, Math.abs(rightDot));
  const fwdMag = Math.min(1, Math.abs(fwdDot));

  // Directional stride scaling: shorter controlled step when backpedaling,
  // attenuated forward pitch + lateral abduction when sidestepping/strafing.
  const pitchBlend = isBack ? (0.68 + 0.16 * fwdMag) : Math.max(0.32, fwdMag + 0.25 * (1 - latMag));
  const legAmp = (0.56 + 0.30 * wRun) * wMove * legScale * pitchBlend;
  const armAmp = (0.36 + 0.34 * wRun) * wMove * armScale * (isBack ? 0.65 : Math.max(0.45, pitchBlend));
  const idleW = 1 - wMove;
  const idleBreathe = Math.sin(loco.idleT * 1.55) * 0.032 * idleW;

  const tLegL = legSign * sw * legAmp;
  const tLegR = -legSign * sw * legAmp;
  // Lateral strafe leg swing when sidestepping relative to facing direction
  const strafeLegAmp = latMag * 0.24 * wMove * legScale;
  const tLegLZ = sw * strafeLegAmp;
  const tLegRZ = -sw * strafeLegAmp;
  // Trailing-leg knee flexion peaks during swing-through, relaxes cleanly to ~0 at idle
  const kPhaseL = legSign > 0 ? (ph - 0.85) : (-ph - 0.85);
  const kPhaseR = legSign > 0 ? (-ph - 0.85) : (ph - 0.85);
  const kneeAmp = (0.46 + 0.32 * wRun) * wMove * (isBack ? 0.72 : 1.0);
  const tKneeL = (0.04 + Math.max(0, Math.sin(kPhaseL)) * kneeAmp) * wMove;
  const tKneeR = (0.04 + Math.max(0, Math.sin(kPhaseR)) * kneeAmp) * wMove;

  // Arms swing opposite to legs; at idle, subtle calm breathing sway (zero leg movement)
  const tArmL = -legSign * sw * armAmp + idleBreathe;
  const tArmR = legSign * sw * armAmp + armRRest - idleBreathe;
  const elbBase = (0.18 + 0.36 * wRun) * wMove;
  const elbDyn = (0.14 + 0.22 * wRun) * wMove;
  const tElbowL = -(elbBase + Math.max(0, -legSign * sw) * elbDyn);
  const tElbowR = -(elbBase + Math.max(0, legSign * sw) * elbDyn);

  const tTorsoX = (isBack ? -0.045 : (0.045 + 0.115 * wRun) * Math.max(0.25, fwdDot)) * wMove;
  const tTorsoZ = Math.sin(loco.idleT * 0.65) * 0.018 * idleW + sw * 0.025 * wMove - rightDot * 0.055 * wMove;
  const tHeadX = (-0.03 - 0.06 * wRun) * wMove + Math.sin(loco.idleT * 0.48) * 0.028 * idleW;
  const tHeadZ = Math.sin(loco.idleT * 0.72) * 0.042 * idleW;
  const tBobY = Math.abs(sw) * (0.024 + 0.024 * wRun) * wMove * bobScale;

  // Smooth exponential lerp on every joint (eliminates snapping & micro-jitter)
  loco.legL   += (tLegL   - loco.legL)   * jAlpha;
  loco.legR   += (tLegR   - loco.legR)   * jAlpha;
  loco.legLZ  = (loco.legLZ || 0) + (tLegLZ - (loco.legLZ || 0)) * jAlpha;
  loco.legRZ  = (loco.legRZ || 0) + (tLegRZ - (loco.legRZ || 0)) * jAlpha;
  loco.kneeL  += (tKneeL  - loco.kneeL)  * jAlpha;
  loco.kneeR  += (tKneeR  - loco.kneeR)  * jAlpha;
  loco.armL   += (tArmL   - loco.armL)   * jAlpha;
  loco.armR   += (tArmR   - loco.armR)   * jAlpha;
  loco.elbowL += (tElbowL - loco.elbowL) * jAlpha;
  loco.elbowR += (tElbowR - loco.elbowR) * jAlpha;
  loco.torsoX += (tTorsoX - loco.torsoX) * jAlpha;
  loco.torsoZ += (tTorsoZ - loco.torsoZ) * jAlpha;
  loco.headX  += (tHeadX  - loco.headX)  * jAlpha;
  loco.headZ  += (tHeadZ  - loco.headZ)  * jAlpha;
  loco.bobY   += (tBobY   - loco.bobY)   * jAlpha;

  if (rig.legL) { rig.legL.rotation.x = loco.legL; rig.legL.rotation.z = loco.legLZ; }
  if (rig.legR) { rig.legR.rotation.x = loco.legR; rig.legR.rotation.z = loco.legRZ; }
  if (rig.kneeL) rig.kneeL.rotation.x = loco.kneeL;
  if (rig.kneeR) rig.kneeR.rotation.x = loco.kneeR;
  if (!opts || !opts.skipUpper) {
    if (rig.armL) rig.armL.rotation.x = loco.armL;
    if (rig.armR && !(opts && opts.skipRightArm)) rig.armR.rotation.x = loco.armR;
    if (rig.elbowL) rig.elbowL.rotation.x = loco.elbowL;
    if (rig.elbowR && !(opts && opts.skipRightArm)) rig.elbowR.rotation.x = loco.elbowR;
    if (rig.torso) {
      rig.torso.rotation.x = loco.torsoX;
      rig.torso.rotation.z = loco.torsoZ;
      rig.torso.scale.y = 1 + Math.sin(loco.idleT * 1.9) * 0.010 * idleW;
    }
    if (rig.headG) {
      rig.headG.rotation.x = loco.headX;
      rig.headG.rotation.z = loco.headZ;
    }
  }
}

function _charResolveAction(c, want) {
  if (!c || !c.actions) return null;
  const alias = c.alias && c.alias[want];
  const pref = CHAR_ANIM_PREFS[alias || want] || [alias || want];
  for (const p of pref) {
    if (c.actions[p]) return c.actions[p];
    for (const k in c.actions) {
      if (k.indexOf(p) === 0) return c.actions[k];
    }
  }
  return null;
}

// Non-destructive upper-body overlay for partial clips ('rifle_fire', 'hit_reaction')
// so lower-body walk/run/idle stays live underneath instead of freezing legs mid-stride.
function charGLBTriggerOverlay(c, want, weight) {
  if (!c || !c.actions) return null;
  const act = _charResolveAction(c, want);
  if (!act || act === c.current) return null;
  if (c._overlay && c._overlay.act && c._overlay.act !== act) {
    c._overlay.act.stop();
  }
  const clip = act.getClip && act.getClip();
  const dur = Math.min(0.45, Math.max(0.18, (clip && clip.duration) || 0.30));
  const w = weight != null ? weight : (want === 'shoot' ? 0.45 : 0.55);
  act.setLoop(THREE.LoopOnce, 1);
  act.clampWhenFinished = false;
  act.timeScale = 1.0;
  act.reset().setEffectiveWeight(w).play();
  c._overlay = { act, t: 0, dur, weight: w };
  return act;
}

function charGLBUpdateOverlay(c, dt) {
  const ov = c && c._overlay;
  if (!ov || !ov.act) return;
  ov.t += locoClampDt(dt);
  if (ov.t >= ov.dur) {
    ov.act.setEffectiveWeight(0);
    ov.act.stop();
    c._overlay = null;
    return;
  }
  const fadeStart = ov.dur * 0.62;
  if (ov.t > fadeStart) {
    const k = Math.max(0, 1 - (ov.t - fadeStart) / Math.max(0.04, ov.dur - fadeStart));
    ov.act.setEffectiveWeight(ov.weight * k);
  }
}

function charGLBStopOverlay(c) {
  if (c && c._overlay && c._overlay.act) {
    c._overlay.act.setEffectiveWeight(0);
    c._overlay.act.stop();
    c._overlay = null;
  }
}

function charGLBSetAnim(c, want, fade) {
  if (!c) return null;
  charGLBBindMixamo(c);
  // Never replace live grounded locomotion with partial upper-body clips
  // ('shoot' / 'rifle_fire' / 'hit') or non-existent 'attack' — route them
  // into the non-destructive overlay so legs/pelvis keep moving naturally.
  const isLiveBase = c._wantState === 'walk' || c._wantState === 'run' || c._wantState === 'idle' ||
    c._wantState === 'rifle_walk' || c._wantState === 'rifle_run' ||
    c._wantState === 'rifle_idle' || c._wantState === 'pistol_idle';
  if ((want === 'shoot' || want === 'rifle_fire' || want === 'hit') && fade !== 'full' && c.current && isLiveBase) {
    return charGLBTriggerOverlay(c, want);
  }
  if (want === 'attack' && c.current && isLiveBase) {
    return c.current;
  }
  const alias = c.alias && c.alias[want];
  const act = _charResolveAction(c, want);
  if (!act) return null;
  // aliased states always loop — the alias target is a locomotion clip, not
  // a one-shot, even when the requested state (hit/shoot) is normally once
  const once = CHAR_ANIM_ONCE.has(want) && !alias;
  const ts = alias ? (want === 'idle' ? 0.06 : 0.7) : 1;
  // State-tuned crossfade durations: snappy for combat reactions, silky for locomotion
  const fDur = (typeof fade === 'number') ? fade
    : (want === 'hit' || want === 'shoot' || want === 'rifle_fire' || want === 'attack') ? 0.10
    : (want === 'death') ? 0.14
    : (want === 'idle' || want === 'rifle_idle' || want === 'pistol_idle') ? 0.22
    : 0.28;
  const prevState = c._wantState;
  const prev = c.current;
  c._wantState = want;
  if (want === 'death') charGLBStopOverlay(c);
  if (prev === act) {
    act.enabled = true;
    act.setEffectiveWeight(1);
    if (once && !act.isRunning()) act.reset().play();
    if (!c._speedDriven) act.timeScale = ts;
    return act;
  }
  const ovAct = c._overlay && c._overlay.act;
  const prevClip = prev && prev.getClip && prev.getClip();
  const nextClip = act.getClip && act.getClip();
  const prevIsMix = !!(prevClip && prevClip.userData && prevClip.userData.mixamo);
  const nextIsMix = !!(nextClip && nextClip.userData && nextClip.userData.mixamo);
  // Immediately kill any lingering 3rd+ action so old GLB locomotion clips
  // can never retain partial blend weights across rapid transitions.
  for (const k in c.actions) {
    const a = c.actions[k];
    if (!a || a === act || a === prev || a === ovAct) continue;
    a.setEffectiveWeight(0);
    a.stop();
  }
  act.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
  act.clampWhenFinished = once;
  act.timeScale = ts;
  act.enabled = true;
  // Phase-matched walk <-> run crossfade prevents mid-stride foot popping
  const prevWalk = prevState === 'walk' || prevState === 'rifle_walk';
  const prevRun  = prevState === 'run'  || prevState === 'rifle_run';
  const nextWalk = want === 'walk'      || want === 'rifle_walk';
  const nextRun  = want === 'run'       || want === 'rifle_run';
  const isLocoSwap = (prevWalk && nextRun) || (prevRun && nextWalk);
  const hardCutMixamo = prev && (nextIsMix !== prevIsMix);
  if (prev) {
    if (hardCutMixamo) {
      prev.setEffectiveWeight(0);
      prev.stop();
    } else {
      prev.fadeOut(fDur);
    }
  }
  act.reset();
  if (isLocoSwap && prev) {
    if (prevClip && nextClip && prevClip.duration > 0.01 && nextClip.duration > 0.01) {
      const norm = (((prev.time % prevClip.duration) + prevClip.duration) % prevClip.duration) / prevClip.duration;
      act.time = norm * nextClip.duration;
    }
  }
  act.setEffectiveWeight(1);
  if (hardCutMixamo || !prev) {
    act.play();
  } else {
    act.fadeIn(fDur).play();
  }
  c.current = act;
  return act;
}

// Speed-matched directional locomotion: scales walk/run clip playback rate to actual
// horizontal ground speed and reverses walk playback cleanly when backpedaling (fwdDot < -0.15)
// so GLB characters never play a forward run cycle while moving backwards.
function charGLBSetSpeed(c, want, speed, dt, fwdDot, rightDot) {
  if (!c || !c.current) return;
  const alias = c.alias && c.alias[want];
  if (alias) { c._speedDriven = false; return; }
  const isWalk = want === 'walk' || want === 'rifle_walk';
  const isRun  = want === 'run'  || want === 'rifle_run';
  if (isWalk || isRun) {
    const h = locoClampDt(dt);
    const fd = Number.isFinite(fwdDot) ? fwdDot : 1;
    const rd = Number.isFinite(rightDot) ? rightDot : 0;
    const isBack = fd < -0.15;
    const isStrafe = !isBack && Math.abs(fd) < 0.35 && Math.abs(rd) > 0.40;
    const refSpd = (isRun && !isBack) ? LOCO_CFG.runRefSpd : LOCO_CFG.walkRefSpd;
    const minTs = (isRun && !isBack) ? 0.78 : 0.48;
    const maxTs = isBack ? 0.98 : isStrafe ? 0.85 : (isRun ? 1.35 : 1.22);
    const spd = Number.isFinite(speed) ? Math.max(0, speed) : refSpd;
    let target = Math.max(minTs, Math.min(maxTs, spd / refSpd));
    if (isBack) {
      target = -target;
      const clip = c.current.getClip && c.current.getClip();
      if (clip && clip.duration > 0.01 && c.current.time <= 0.002) {
        c.current.time = clip.duration - 0.002;
      }
    }
    const cur = Number.isFinite(c.current.timeScale) ? c.current.timeScale : (isBack ? -0.7 : 1);
    const alpha = 1 - Math.exp(-8.5 * h);
    c.current.timeScale = cur + (target - cur) * alpha;
    c._speedDriven = true;
  } else {
    c._speedDriven = false;
  }
}

function charGLBUpdate(c, dt) {
  if (c && c.mixer) c.mixer.update(locoClampDt(dt));
}

// Lazy cache of common humanoid bones for procedural secondary motion
function _charMotionBones(c) {
  if (!c || !c.root) return null;
  if (c._mBones !== undefined) return c._mBones;
  const b = {};
  c.root.traverse(o => {
    if (!o.isBone && o.type !== 'Bone') return;
    const n = o.name || '';
    if (/^(hips|pelvis)$/i.test(n) && !b.hips) b.hips = o;
    else if (/spine2|chest|upperchest/i.test(n) && !b.chest) b.chest = o;
    else if (/spine/i.test(n) && !/end|ik|twist/i.test(n) && !b.spine) b.spine = o;
    else if (/^neck/i.test(n) && !b.neck) b.neck = o;
    else if (/^head$/i.test(n) && !b.head) b.head = o;
    else if (/leftshoulder|clavicle_l|shoulder_l/i.test(n) && !b.clavL) b.clavL = o;
    else if (/rightshoulder|clavicle_r|shoulder_r/i.test(n) && !b.clavR) b.clavR = o;
    else if (/leftarm|upperarm_l/i.test(n) && !b.uaL) b.uaL = o;
    else if (/rightarm|upperarm_r/i.test(n) && !b.uaR) b.uaR = o;
    else if (/leftforearm|lowerarm_l/i.test(n) && !b.faL) b.faL = o;
    else if (/rightforearm|lowerarm_r/i.test(n) && !b.faR) b.faR = o;
    else if (/leftupleg|thigh_l/i.test(n) && !b.ulL) b.ulL = o;
    else if (/rightupleg|thigh_r/i.test(n) && !b.ulR) b.ulR = o;
    else if (/leftleg|shin_l|calf_l/i.test(n) && !b.llL) b.llL = o;
    else if (/rightleg|shin_r|calf_r/i.test(n) && !b.llR) b.llR = o;
  });
  c._mBones = (b.chest || b.spine || b.head || b.neck) ? b : null;
  return c._mBones;
}

const _lkHeadP = new THREE.Vector3(), _lkTo = new THREE.Vector3(),
      _lkFwd = new THREE.Vector3(), _lkRight = new THREE.Vector3(),
      _lkQ = new THREE.Quaternion(), _lkUp = new THREE.Vector3(0, 1, 0);

// Organic breathing, clavicle lift, subtle standing weight shift, and grounded
// lower-body bind recovery so partial 'idle' clips never freeze legs mid-stride.
// Phase-offset per entity so squads never breathe in unison. Call AFTER mixer.update.
function charGLBBreathe(c, time, phase, dt, isIdle, fwdObj) {
  const b = _charMotionBones(c);
  if (!b) return;
  const h = locoClampDt(dt || 0.016);
  const idleGoal = (isIdle === undefined) ? 1 : (isIdle ? 1 : 0);
  c._idleW = (c._idleW === undefined ? idleGoal : c._idleW) + (idleGoal - (c._idleW === undefined ? idleGoal : c._idleW)) * Math.min(1, h * 7.5);
  const iw = c._idleW;

  const mixamoActive = charGLBIsMixamoActive(c);
  // Full-body Mixamo clips own their torso breathing/sway and have per-rig
  // non-identity clavicle/hip local axes — skip Euler breathing offsets so we
  // never twist shoulders/chest/hips on Mixamo locomotion or idle clips.
  if (mixamoActive) return;
  // Return un-animated lower-body & clavicle bones cleanly to standing bind pose
  // when idle on partial embedded GLB clips.
  if (iw > 0.02 && c.standBind && c.standBind.length) {
    const kBind = Math.min(0.92, iw * 0.88);
    for (let i = 0; i < c.standBind.length; i++) {
      const sb = c.standBind[i];
      sb.bone.quaternion.slerp(sb.quat, kBind);
    }
  }

  const ph = phase || 0;
  const tB = (time || 0) * 1.65 + ph;
  const tS = (time || 0) * 0.56 + ph * 1.73;
  const tH = (time || 0) * 0.41 + ph * 2.17;
  const breath = Math.sin(tB);
  const mixScale = 1.0;
  const sway = Math.sin(tS) * iw * mixScale;
  const amp = (0.55 + 0.45 * iw) * mixScale;

  if (b.chest) {
    b.chest.rotation.x += breath * 0.026 * amp;
    b.chest.rotation.z += sway * 0.024;
  }
  if (b.spine) {
    b.spine.rotation.x += breath * 0.014 * amp;
    b.spine.rotation.z += sway * 0.018;
  }
  // Clavicles rise gently on inhale
  const clavLift = (breath * 0.5 + 0.5) * 0.032 * amp;
  if (b.clavL) b.clavL.rotation.z += clavLift;
  if (b.clavR) b.clavR.rotation.z -= clavLift;
  // Subtle weight shift on hips + relaxed idle head observation
  if (b.hips && iw > 0.02) {
    b.hips.rotation.z += -sway * 0.022;
    b.hips.rotation.y += Math.sin(tS * 0.7) * 0.028 * iw;
  }
  if (b.head && iw > 0.02) {
    b.head.rotation.x += -breath * 0.016 * iw;
    b.head.rotation.y += Math.sin(tH) * 0.045 * iw;
    b.head.rotation.z += Math.cos(tH * 0.8) * 0.022 * iw;
  }
}

// Clamped smooth head/neck look-at toward targetPos — call AFTER mixer.update
function charGLBLookAt(c, dt, targetPos, fwdObj, weight) {
  const b = _charMotionBones(c);
  if (!b || (!b.head && !b.neck) || !targetPos) return;
  const head = b.head || b.neck;
  let wantYaw = 0, wantPitch = 0;
  if (weight > 0.01 && fwdObj) {
    fwdObj.updateWorldMatrix(true, false);
    fwdObj.getWorldQuaternion(_lkQ);
    _lkFwd.set(0, 0, 1).applyQuaternion(_lkQ); _lkFwd.y = 0;
    if (_lkFwd.lengthSq() > 1e-5) {
      _lkFwd.normalize();
      _lkRight.crossVectors(_lkUp, _lkFwd).normalize();
      head.getWorldPosition(_lkHeadP);
      _lkTo.set(targetPos.x - _lkHeadP.x, (targetPos.y + 1.55) - _lkHeadP.y, targetPos.z - _lkHeadP.z);
      const horiz = Math.hypot(_lkTo.x, _lkTo.z);
      if (horiz > 0.4 && horiz < 24) {
        const fwdDot = (_lkTo.x * _lkFwd.x + _lkTo.z * _lkFwd.z) / horiz;
        if (fwdDot > 0.15) {
          const rightDot = (_lkTo.x * _lkRight.x + _lkTo.z * _lkRight.z) / horiz;
          wantYaw = Math.max(-0.58, Math.min(0.58, Math.atan2(rightDot, fwdDot))) * weight;
          wantPitch = Math.max(-0.24, Math.min(0.24, -Math.atan2(_lkTo.y, horiz))) * weight;
        }
      }
    }
  }
  const k = Math.min(1, (dt || 0.016) * 5.5);
  c._lkYaw = (c._lkYaw || 0) + (wantYaw - (c._lkYaw || 0)) * k;
  c._lkPitch = (c._lkPitch || 0) + (wantPitch - (c._lkPitch || 0)) * k;
  if (Math.abs(c._lkYaw) > 0.004) {
    if (b.neck) charGLBBoneYaw(b.neck, c._lkYaw * 0.42);
    if (b.head) charGLBBoneYaw(b.head, c._lkYaw * 0.58);
  }
  if (Math.abs(c._lkPitch) > 0.004 && _lkRight.lengthSq() > 0.5) {
    if (b.head) charGLBBoneRot(b.head, _lkRight, c._lkPitch);
  }
}

// Procedural hit-flinch spring layered over any locomotion/aim animation
function charGLBFlinch(c, strength) {
  if (!c) return;
  const s = Math.max(0.2, Math.min(1.0, strength || 0.6));
  c._flinchV = (c._flinchV || 0) + s * 7.5;
  c._flinchSide = (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.5);
}
function charGLBApplyFlinch(c, dt, fwdObj) {
  if (!c) return;
  let f = c._flinch || 0, v = c._flinchV || 0;
  if (Math.abs(f) < 0.003 && Math.abs(v) < 0.003) { c._flinch = 0; c._flinchV = 0; return; }
  const h = Math.min(dt || 0.016, 0.05);
  // Critically damped spring (omega = 15)
  const acc = -225 * f - 30 * v;
  v += acc * h;
  f = Math.max(-0.35, Math.min(0.55, f + v * h));
  c._flinch = f; c._flinchV = v;
  const b = _charMotionBones(c);
  if (!b || !fwdObj) return;
  fwdObj.getWorldQuaternion(_lkQ);
  _lkFwd.set(0, 0, 1).applyQuaternion(_lkQ); _lkFwd.y = 0;
  if (_lkFwd.lengthSq() < 1e-5) return;
  _lkFwd.normalize();
  _lkRight.crossVectors(_lkUp, _lkFwd).normalize();
  const spine = b.chest || b.spine;
  if (spine) {
    charGLBBoneRot(spine, _lkRight, -f * 0.65);
    charGLBBoneYaw(spine, f * (c._flinchSide || 1) * 0.35);
  }
  if (b.head) charGLBBoneRot(b.head, _lkRight, -f * 0.35);
}

// Damped mid-air struggle when seized or pinned by Telekinesis — constrained within
// anatomical limb angles with low-frequency sway instead of wild un-damped flailing.
function charGLBTkFlail(c, dt, time) {
  const b = _charMotionBones(c);
  if (!b) return;
  const h = locoClampDt(dt);
  const t = (time || 0) * 4.2 + (c._flailSeed || (c._flailSeed = Math.random() * 10));
  const s1 = Math.sin(t), s2 = Math.cos(t * 1.13), s3 = Math.sin(t * 0.68);
  const k = 1 - Math.exp(-7.5 * h);
  c._fChestZ = (c._fChestZ || 0) + (s3 * 0.10 - (c._fChestZ || 0)) * k;
  c._fChestX = (c._fChestX || 0) + (s2 * 0.08 - (c._fChestX || 0)) * k;
  c._fArmL = (c._fArmL || 0) + ((-0.42 + s1 * 0.24) - (c._fArmL || 0)) * k;
  c._fArmR = (c._fArmR || 0) + ((-0.42 - s1 * 0.24) - (c._fArmR || 0)) * k;
  c._fLegL = (c._fLegL || 0) + ((0.18 + s2 * 0.22) - (c._fLegL || 0)) * k;
  c._fLegR = (c._fLegR || 0) + ((0.18 - s2 * 0.22) - (c._fLegR || 0)) * k;
  if (b.chest) { b.chest.rotation.z += c._fChestZ; b.chest.rotation.x += c._fChestX; }
  if (b.uaL) { b.uaL.rotation.x += c._fArmL; b.uaL.rotation.z += -0.22 + s2 * 0.10; }
  if (b.uaR) { b.uaR.rotation.x += c._fArmR; b.uaR.rotation.z +=  0.22 - s2 * 0.10; }
  if (b.faL) b.faL.rotation.x += -0.32 + s2 * 0.14;
  if (b.faR) b.faR.rotation.x += -0.32 - s2 * 0.14;
  if (b.ulL) b.ulL.rotation.x += c._fLegL;
  if (b.ulR) b.ulR.rotation.x += c._fLegR;
  if (b.llL) b.llL.rotation.x += 0.28 + Math.max(0, -s2) * 0.22;
  if (b.llR) b.llR.rotation.x += 0.28 + Math.max(0,  s2) * 0.22;
}

// Additive world-space yaw (about +Y) layered onto a bone's local
// rotation. Call AFTER mixer.update each frame — the mixer rewrites bone
// locals from track values, so the offset must be re-applied every frame.
// Used for Dan's over-the-shoulder glance: the primitive rigs fake it
// with chest/neck pivot groups, but the GLB has real spine/neck bones.
const _ybYaw = new THREE.Quaternion(), _ybPar = new THREE.Quaternion(),
      _ybParI = new THREE.Quaternion(), _ybUp = new THREE.Vector3(0, 1, 0);
const _brAxis = new THREE.Vector3();
function charGLBBoneYaw(bone, angle) {
  charGLBBoneRot(bone, _ybUp, angle);
}
// Additive rotation of `bone` about a WORLD-space axis (conjugated into
// the parent bone's frame). Call AFTER mixer.update each frame.
function charGLBBoneRot(bone, axisWorld, angle) {
  if (!bone || !angle) return;
  const par = bone.parent;
  par.updateWorldMatrix(true, false);
  par.getWorldQuaternion(_ybPar);
  _ybParI.copy(_ybPar).invert();
  _brAxis.copy(axisWorld).normalize();
  _ybYaw.setFromAxisAngle(_brAxis, angle);
  _ybYaw.premultiply(_ybParI).multiply(_ybPar); // par^-1 * rot * par
  bone.quaternion.premultiply(_ybYaw);
}

// Shared temps for the additive bone-rotation helpers (charGLBAimPose
// and friends) — declared once, never held across calls.
const _fixRight = new THREE.Vector3(), _fixQ = new THREE.Quaternion();

// Aim pose for gun enemies — additive world-axis bone rotations applied
// after mixer.update (same post-mixer contract as charGLBBoneRot). Two
// clean procedural stance profiles (pistol = slightly bent two-hand combat
// pose; rifle = bent-elbow shouldered forward-leaning ADS) plus clamped
// vertical pitch tracking (±35°) and snappy decaying firing recoil.
const _AIM_PROFILES = {
  pistol: {
    spinePitch: 0.18, spineYaw: 0.10,
    wUpperPitch: -1.18, wUpperYaw: -0.22, wUpperRoll: 0.16,
    wForePitch: -0.52,  wForeYaw: -0.08,
    sUpperPitch: -1.12, sUpperYaw: 0.28,
    sForePitch: -0.48,
    headPitch: -0.15, headYaw: -0.09, headRoll: 0.03,
    recoilArm: -0.24, recoilFore: -0.18, recoilWrist: -0.26, recoilSpine: -0.06,
    recoilBarrel: 0.22,
  },
  rifle: {
    spinePitch: 0.36, spineYaw: 0.26,
    wUpperPitch: -1.06, wUpperYaw: -0.14, wUpperRoll: 0.24,
    wForePitch: -1.04,  wForeYaw: -0.22,
    sUpperPitch: -1.10, sUpperYaw: 0.26,
    sForePitch: -0.62,
    headPitch: -0.30, headYaw: -0.22, headRoll: 0.16,
    recoilArm: -0.18, recoilFore: -0.14, recoilWrist: -0.16, recoilSpine: -0.09,
    recoilBarrel: 0.14,
  },
};
const _AIM_MAX_PITCH = 35 * Math.PI / 180;        // ±35° fallback vertical pitch clamp
const _AIM_MIXAMO_MAX_PITCH = 30 * Math.PI / 180; // ±30° Mixamo post-mixer pitch clamp
const _aimV = new THREE.Vector3(), _aimV2 = new THREE.Vector3(),
      _aimF = new THREE.Vector3(), _aimR = new THREE.Vector3(), _aimC = new THREE.Vector3(),
      _aimY = new THREE.Vector3(0, 1, 0);

function _charAimBones(c) {
  if (!c || !c.root) return null;
  if (c._aimBones !== undefined) return c._aimBones;
  const bs = {};
  c.root.traverse(o => {
    if (!o.isBone && o.type !== 'Bone') return;
    const n = o.name || '';
    if (/spine/i.test(n) && !/end|ik|twist/i.test(n)) (bs.spine = bs.spine || []).push(o);
    else if (/rightarm|upperarm_r/i.test(n)) bs.uaR = o;
    else if (/rightforearm|lowerarm_r|rightlowerarm/i.test(n)) bs.faR = o;
    else if (/leftarm|upperarm_l/i.test(n)) bs.uaL = o;
    else if (/leftforearm|lowerarm_l|leftlowerarm/i.test(n)) bs.faL = o;
    else if (/righthand|hand_r/i.test(n)) bs.hR = o;
    else if (/lefthand|hand_l/i.test(n)) bs.hL = o;
    else if (/^head$|^neck$/i.test(n)) bs.head = o;
  });
  c._aimBones = (bs.spine && bs.spine.length) ? bs : null;
  return c._aimBones;
}

function _charResolveWeaponSide(c, bs, fwdObj) {
  c.root.updateWorldMatrix(true, false);
  let right = null;
  _aimF.set(0, 0, 1);
  if (fwdObj) {
    fwdObj.updateWorldMatrix(true, false);
    fwdObj.getWorldQuaternion(_fixQ);
    _aimF.set(0, 0, 1).applyQuaternion(_fixQ); _aimF.y = 0;
    if (_aimF.lengthSq() > 1e-6) {
      _aimF.normalize();
      right = _aimR.crossVectors(_aimY.set(0, 1, 0), _aimF).normalize(); // up × fwd = pitch axis (+X; negative pitch swings arm forward +Z)
    }
  }
  if (!right) {
    c.root.getWorldQuaternion(_fixQ);
    right = _fixRight.set(1, 0, 0).applyQuaternion(_fixQ);
    right.y = 0; right.normalize();
    _aimF.crossVectors(right, _aimY.set(0, 1, 0)).normalize();
  }
  if (!right || right.lengthSq() < 0.5) return null;
  // weapon arm = the arm chain on the anatomical right (fwd × up = -right; RightHand on Grab3D & Mixamo)
  let w = { u: bs.uaR, f: bs.faR, h: bs.hR }, s = { u: bs.uaL, f: bs.faL, h: bs.hL };
  let wOnRight = true;
  if (bs.hR && bs.hL && bs.spine && bs.spine.length) {
    bs.spine[0].getWorldPosition(_aimC);
    bs.hR.getWorldPosition(_aimV); _aimV.sub(_aimC);
    bs.hL.getWorldPosition(_aimV2); _aimV2.sub(_aimC);
    const latR = -_aimV.dot(right), latL = -_aimV2.dot(right);
    if (latL > latR) {
      w = { u: bs.uaL, f: bs.faL, h: bs.hL };
      s = { u: bs.uaR, f: bs.faR, h: bs.hR };
      wOnRight = false;
    }
  }
  return { right, latSign: wOnRight ? -1 : 1, w, s };
}

function charGLBAimPose(c, dt, target, fwdObj, opts) {
  if (!c || !c.root) return;
  const h = Math.min(0.05, Math.max(0.0001, dt || 0.016));
  const tgt = (typeof target === 'number') ? Math.max(0, Math.min(1, target)) : (target ? 1 : 0);
  c._aimAmt = (c._aimAmt || 0) + (tgt - (c._aimAmt || 0)) * Math.min(1, h * 7.5);
  const kind = (opts && opts.kind) || c._aimKind || 'rifle';
  c._aimKind = kind;
  const mixamoActive = !!(opts && opts.mixamoActive) || charGLBIsMixamoActive(c);
  const maxPitch = mixamoActive ? _AIM_MIXAMO_MAX_PITCH : _AIM_MAX_PITCH;
  const rawPitch = (opts && typeof opts.pitch === 'number' && Number.isFinite(opts.pitch))
    ? Math.max(-maxPitch, Math.min(maxPitch, opts.pitch)) : 0;
  c._aimPitch = (c._aimPitch || 0) + (rawPitch - (c._aimPitch || 0)) * Math.min(1, h * 10);
  if (opts && typeof opts.recoil === 'number') {
    c._aimRecoil = Math.max(0, Math.min(1.5, opts.recoil));
  } else if (c._aimRecoil) {
    c._aimRecoil *= Math.exp(-13 * h);
    if (c._aimRecoil < 0.005) c._aimRecoil = 0;
  }
  const a = c._aimAmt;
  if (a < 0.02) return;
  const bs = _charAimBones(c);
  if (!bs) return;
  const side = _charResolveWeaponSide(c, bs, fwdObj);
  if (!side) return;
  const { right, latSign, w, s } = side;
  const prof = _AIM_PROFILES[kind] || _AIM_PROFILES.rifle;
  const pAim = (c._aimPitch || 0) * a;
  const rec = (c._aimRecoil || 0) * a;
  const spine = bs.spine;
  const nSp = Math.min(spine.length, 3);
  if (mixamoActive) {
    // Full-body Mixamo clip owns spine, shoulders, and arm stance. Apply gentle
    // vertical aim pitch + firing recoil kick to the upper chest BEFORE locking
    // the weapon to the grip hand so arms, hands, and rifle move together as one
    // rigid assembly without dipping or twisting the gun independently of the hands.
    const chestBone = spine[spine.length - 1];
    const chestPitch = -pAim * 0.65 + prof.recoilSpine * 0.65 * rec;
    if (chestBone && Math.abs(chestPitch) > 1e-4) {
      charGLBBoneRot(chestBone, right, chestPitch);
    }
    return;
  }
  const up = _aimY.set(0, 1, 0);
  const spPitchPer = (prof.spinePitch * a - pAim * 0.42 + prof.recoilSpine * rec) / nSp;
  const spYawPer = (prof.spineYaw * latSign * a) / nSp;
  for (let i = 0; i < nSp; i++) {
    charGLBBoneRot(spine[i], right, spPitchPer);
    if (spYawPer) charGLBBoneRot(spine[i], up, spYawPer);
  }
  if (w.u) {
    if (prof.wUpperRoll && _aimF.lengthSq() > 0.5) charGLBBoneRot(w.u, _aimF, prof.wUpperRoll * a);
    charGLBBoneRot(w.u, right, prof.wUpperPitch * a - pAim * 0.58 + prof.recoilArm * rec);
    if (prof.wUpperYaw) charGLBBoneRot(w.u, up, prof.wUpperYaw * latSign * a);
  }
  if (w.f) {
    charGLBBoneRot(w.f, right, prof.wForePitch * a + prof.recoilFore * rec);
    if (prof.wForeYaw) charGLBBoneRot(w.f, up, prof.wForeYaw * latSign * a);
  }
  if (w.h && rec > 0.01 && prof.recoilWrist) {
    charGLBBoneRot(w.h, right, prof.recoilWrist * rec);
  }
  if (s.u) {
    charGLBBoneRot(s.u, right, prof.sUpperPitch * a - pAim * 0.45 + prof.recoilArm * 0.45 * rec);
    if (prof.sUpperYaw) charGLBBoneRot(s.u, up, prof.sUpperYaw * latSign * a);
  }
  if (s.f) charGLBBoneRot(s.f, right, prof.sForePitch * a);
  if (bs.head) {
    charGLBBoneRot(bs.head, right, prof.headPitch * a - pAim * 0.25);
    if (prof.headYaw) charGLBBoneRot(bs.head, up, prof.headYaw * latSign * a);
    if (prof.headRoll && _aimF.lengthSq() > 0.5) charGLBBoneRot(bs.head, _aimF, -prof.headRoll * latSign * a);
  }
}

// Crisp procedural melee swing arc (torso windup + diagonal weapon-arm slash +
// follow-through) plus combat-ready bent-elbow guard for melee troops (enforcer, rebel).
// Runs post-mixer over live locomotion so legs keep stepping cleanly during swings.
function charGLBMeleeSwing(c, dt, swingT, swingDur, fwdObj, readyGuard) {
  if (!c || !c.root) return;
  const h = locoClampDt(dt || 0.016);
  const gTgt = readyGuard ? 1 : 0;
  c._meleeGuardW = (c._meleeGuardW || 0) + (gTgt - (c._meleeGuardW || 0)) * Math.min(1, h * 6.5);
  const swinging = swingT > 0 && swingDur > 0.01;
  if (!swinging && c._meleeGuardW < 0.02) return;
  const bs = _charAimBones(c);
  if (!bs) return;
  const side = _charResolveWeaponSide(c, bs, fwdObj);
  if (!side) return;
  const { right, latSign, w, s } = side;
  const up = _aimY.set(0, 1, 0);
  const spine = bs.spine;
  const nSp = Math.min(spine.length, 3);

  let spPitch = 0, spYaw = 0, wUP = 0, wUY = 0, wUR = 0, wFP = 0, sUP = 0, sUY = 0, sFP = 0;
  const gw = c._meleeGuardW;
  if (gw > 0.02) {
    spPitch += 0.14 * gw;
    spYaw   += 0.18 * gw;
    wUP     += -0.68 * gw;
    wUR     += 0.22 * gw;
    wFP     += -0.82 * gw;
    sUP     += -0.45 * gw;
    sUY     += 0.18 * gw;
    sFP     += -0.55 * gw;
  }

  if (swinging) {
    const u = Math.max(0, Math.min(1, 1 - swingT / swingDur));
    const smooth = (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    let wind = 0, slash = 0, recov = 1;
    if (u < 0.28) {
      wind = smooth(0, 0.28, u);
    } else if (u < 0.62) {
      const k = (u - 0.28) / 0.34;
      const pow = 1 - (1 - k) * (1 - k) * (1 - k); // fast snap strike
      wind = 1 - pow;
      slash = pow;
    } else {
      recov = 1 - smooth(0.62, 1.0, u);
      slash = recov;
    }
    spPitch += (-0.14 * wind + 0.32 * slash);
    spYaw   += ( 0.44 * wind - 0.56 * slash);
    wUP     += (-1.55 * wind - 0.55 * slash);
    wUY     += ( 0.52 * wind - 0.88 * slash);
    wUR     += ( 0.42 * wind - 0.18 * slash);
    wFP     += (-0.65 * wind + 0.48 * slash);
    sUP     += (-0.52 * wind + 0.28 * slash);
    sUY     += ( 0.25 * wind - 0.22 * slash);
  }

  for (let i = 0; i < nSp; i++) {
    if (spPitch) charGLBBoneRot(spine[i], right, spPitch / nSp);
    if (spYaw)   charGLBBoneRot(spine[i], up, (spYaw * latSign) / nSp);
  }
  if (w.u) {
    if (wUR && _aimF.lengthSq() > 0.5) charGLBBoneRot(w.u, _aimF, wUR);
    if (wUP) charGLBBoneRot(w.u, right, wUP);
    if (wUY) charGLBBoneRot(w.u, up, wUY * latSign);
  }
  if (w.f && wFP) charGLBBoneRot(w.f, right, wFP);
  if (s.u) {
    if (sUP) charGLBBoneRot(s.u, right, sUP);
    if (sUY) charGLBBoneRot(s.u, up, sUY * latSign);
  }
  if (s.f && sFP) charGLBBoneRot(s.f, right, sFP);
  if (bs.head && spYaw) charGLBBoneRot(bs.head, up, -spYaw * latSign * 0.7);
}

// Per-frame weapon orientation — the hand bone's animated twist would
// otherwise leave the gun barrel dipping wherever the wrist happens to be.
// Re-solve the weapon's local rotation each frame so its +Z (barrel) stays
// aligned with the character's facing + vertical aim pitch + firing recoil
// kick, while the bone owns position so the weapon rides the hand cleanly.
const _wpQ2 = new THREE.Quaternion();
const _mixamoWeaponPoseCache = new Map();
function _getMixamoWeaponLocalPose(c, par, kind, clipKey) {
  const modelKey = (c && c.modelKey) || '';
  const cacheKey = modelKey + ':' + clipKey + ':' + kind + ':' + (par.name || '');
  if (_mixamoWeaponPoseCache.has(cacheKey)) return _mixamoWeaponPoseCache.get(cacheKey);
  const url = modelKey && CHAR_GLB[modelKey];
  const g = url && _gltfCache.get(url);
  const clip = (g && g.scene && clipKey) ? _getMixamoClipForModel(clipKey, modelKey, g.scene) : null;
  const seat = _WEAPON_SEAT_OFFSETS[kind];
  if (!g || !g.scene || !clip || !seat) return null;
  // Evaluate the clip at t=0 on an isolated clone (identity world facing +Z)
  // so no mid-stride torso twist is baked into the fixed hand-local attachment.
  const sc = THREE.SkeletonUtils.clone(g.scene);
  const mx = new THREE.AnimationMixer(sc);
  mx.clipAction(clip).play();
  mx.setTime(0);
  sc.updateMatrixWorld(true);
  let parClone = null;
  sc.traverse(o => { if (!parClone && (o.isBone || o.type === 'Bone') && o.name === par.name) parClone = o; });
  if (!parClone) return null;
  const qInv = new THREE.Quaternion();
  parClone.getWorldQuaternion(qInv).invert();
  const pOff = new THREE.Vector3(seat[0], seat[1], seat[2]).applyQuaternion(qInv);
  const entry = { px: pOff.x, py: pOff.y, pz: pOff.z, quat: qInv };
  _mixamoWeaponPoseCache.set(cacheKey, entry);
  return entry;
}

function charGLBAimWeapon(c, weaponGroup, fwdObj, opts) {
  if (!c || !weaponGroup || !fwdObj || !weaponGroup.parent) return;
  const kind = (opts && opts.kind) || c._aimKind || 'rifle';
  const par = weaponGroup.parent;
  const palm = _PALM_OFFSETS[par.name];
  const seat = _WEAPON_SEAT_OFFSETS[kind];
  const mixamoActive = !!(opts && opts.mixamoActive) || charGLBIsMixamoActive(c);
  if (mixamoActive) {
    // Lock weapon strictly to the weapon hand bone's local attachment (fixed local
    // position + rotation) so Mixamo clips such as Walk With Rifle carry the gun
    // naturally with both hands instead of overriding world pitch every frame.
    const actClip = c.current && c.current.getClip && c.current.getClip();
    const clipKey = (actClip && actClip.userData && actClip.userData.mixamoKey) || c._wantState || '';
    const locked = _getMixamoWeaponLocalPose(c, par, kind, clipKey);
    if (locked && palm) {
      weaponGroup.position.set(
        locked.px * weaponGroup.scale.x,
        palm[1] + locked.py * weaponGroup.scale.y,
        locked.pz * weaponGroup.scale.z
      );
      weaponGroup.quaternion.copy(locked.quat);
      return;
    }
  }
  fwdObj.updateWorldMatrix(true, false);
  fwdObj.getWorldQuaternion(_wpQ);
  _wpZ.set(0, 0, 1).applyQuaternion(_wpQ); _wpZ.y = 0;
  if (_wpZ.lengthSq() < 1e-6) return;
  _wpZ.normalize();
  _wpY.set(0, 1, 0);
  _wpX.crossVectors(_wpY, _wpZ).normalize();
  const prof = _AIM_PROFILES[kind] || _AIM_PROFILES.rifle;
  const maxPitch = mixamoActive ? _AIM_MIXAMO_MAX_PITCH : _AIM_MAX_PITCH;
  const aimW = c._aimAmt || 0;
  const pitch = (opts && typeof opts.pitch === 'number' && Number.isFinite(opts.pitch))
    ? Math.max(-maxPitch, Math.min(maxPitch, opts.pitch)) * aimW
    : (c._aimPitch || 0) * aimW;
  const rec = (opts && typeof opts.recoil === 'number' ? opts.recoil : (c._aimRecoil || 0)) * aimW;
  const barrelRec = mixamoActive ? prof.recoilBarrel * 0.75 : prof.recoilBarrel;
  const elev = Math.max(-0.72, Math.min(0.72, pitch + rec * barrelRec));
  if (Math.abs(elev) > 1e-4) {
    const ce = Math.cos(elev), se = Math.sin(elev);
    _wpZ.multiplyScalar(ce);
    _wpZ.y = se;
    _wpZ.normalize();
    _wpY.crossVectors(_wpZ, _wpX).normalize();
  }
  _wpM.makeBasis(_wpX, _wpY, _wpZ);
  _wpQ2.setFromRotationMatrix(_wpM);
  par.updateWorldMatrix(true, false);
  par.getWorldQuaternion(_wpQ).invert();
  if (palm && seat) {
    _wpP.set(0, 0, 0)
      .addScaledVector(_wpX, seat[0])
      .addScaledVector(_wpY, seat[1])
      .addScaledVector(_wpZ, seat[2])
      .applyQuaternion(_wpQ);
    weaponGroup.position.set(
      _wpP.x * weaponGroup.scale.x,
      palm[1] + _wpP.y * weaponGroup.scale.y,
      _wpP.z * weaponGroup.scale.z
    );
  }
  _wpQ.multiply(_wpQ2);
  weaponGroup.quaternion.copy(_wpQ);
}

// Two-hand carry IK — the support arm (the side NOT holding the weapon)
// is solved onto the gun's grip/handguard each frame with an analytic
// two-bone IK. Runs after mixer.update + charGLBAimPose + charGLBAimWeapon
// so the off-hand stays locked on the gun across idle, walk, strafe, and
// vertical pitch with a natural bent, outward-flared elbow (maxD = 0.86).
// Automatically bypasses when a Mixamo clip is driving the arms.
// Bone-local +Y runs head->tail on these rigs, so each bone's world
// quat is rebuilt with +Y aimed along its segment.
const _ikS = new THREE.Vector3(), _ikT = new THREE.Vector3(),
      _ikE = new THREE.Vector3(), _ikW = new THREE.Vector3(),
      _ikD = new THREE.Vector3(), _ikX = new THREE.Vector3(),
      _ikZ = new THREE.Vector3(), _ikQ = new THREE.Quaternion(),
      _ikP = new THREE.Quaternion(), _ikC = new THREE.Quaternion(),
      _ikM = new THREE.Matrix4(), _ikR = new THREE.Vector3(),
      _ikPole = new THREE.Vector3(), _ikPerp = new THREE.Vector3(),
      _ikF = new THREE.Vector3(), _ikB = new THREE.Vector3(),
      _ikSide = new THREE.Vector3();
function charGLBSupportArm(c, weaponGroup, fwdObj, active, dt, kind) {
  if (!c || !c.root || !weaponGroup || !weaponGroup.parent) return;
  if (c._ikBones === undefined) {
    const hands = [];
    c.root.traverse(o => {
      if ((o.isBone || o.type === 'Bone') && /hand/i.test(o.name || '')) hands.push(o);
    });
    const wh = weaponGroup.parent;
    const sh = hands.find(b => b !== wh);
    const isBone = o => o && (o.isBone || o.type === 'Bone');
    let fa = sh && sh.parent, ua = fa && fa.parent;
    while (fa && !isBone(fa)) fa = fa.parent;
    while (ua && !isBone(ua)) ua = ua.parent;
    c._ikBones = (sh && fa && ua && fa !== ua) ? { sh, fa, ua } : null;
  }
  const B = c._ikBones;
  if (!B) return;
  const h = Math.min(0.05, Math.max(0.0001, dt || 0.016));
  const tgt = (active && !charGLBIsMixamoActive(c)) ? 1 : 0;
  c._ikW = (c._ikW || 0) + (tgt - (c._ikW || 0)) * Math.min(1, h * 8);
  const w = c._ikW;
  if (w < 0.02) return;
  c.root.updateWorldMatrix(true, true);
  // Per-weapon support grip target: pistol cups close near the firing grip,
  // rifle grips forward on the forend/handguard.
  const gripKind = kind || c._aimKind || 'rifle';
  const gripOff = _SUPPORT_GRIP_OFFSETS[gripKind] || _SUPPORT_GRIP_OFFSETS.rifle;
  _ikT.set(gripOff[0], gripOff[1], gripOff[2]);
  weaponGroup.localToWorld(_ikT);
  _ikB.set(0, 0, 1).applyQuaternion(weaponGroup.getWorldQuaternion(_ikQ));
  _ikT.addScaledVector(_ikB, gripKind === 'pistol' ? -0.015 : -0.02);
  B.ua.getWorldPosition(_ikS);
  B.fa.getWorldPosition(_ikE);
  B.sh.getWorldPosition(_ikW);
  const L1 = _ikE.distanceTo(_ikS), L2 = _ikW.distanceTo(_ikE);
  if (L1 < 1e-4 || L2 < 1e-4) return;
  // Keep a visible natural bend on rifles (0.92) while allowing a slightly
  // fuller two-handed extension on pistols (0.96) so the off-hand reaches the grip.
  const maxD = (L1 + L2) * (gripKind === 'pistol' ? 0.96 : 0.92);
  const minD = Math.max(0.04, Math.abs(L1 - L2) + 0.02);
  // Reach clamp: NEVER drop _ikW to 0 when target exceeds maxD. Slide back
  // along the weapon axis if the weapon origin is within maxD, otherwise
  // clamp the shoulder->target vector cleanly to maxD.
  _ikF.subVectors(_ikT, _ikS);
  const rawDist = _ikF.length();
  if (rawDist > maxD) {
    weaponGroup.getWorldPosition(_ikD);          // weapon origin O
    if (_ikD.distanceTo(_ikS) <= maxD) {
      _ikX.subVectors(_ikT, _ikD);               // O -> rawT
      let lo = 0, hi = 1;
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) * 0.5;
        _ikZ.copy(_ikD).addScaledVector(_ikX, mid);
        if (_ikZ.distanceTo(_ikS) <= maxD) lo = mid; else hi = mid;
      }
      _ikT.copy(_ikD).addScaledVector(_ikX, lo);
    } else if (rawDist > 1e-5) {
      _ikT.copy(_ikS).addScaledVector(_ikF, maxD / rawDist);
    }
  } else if (rawDist > 1e-5 && rawDist < minD) {
    _ikT.copy(_ikS).addScaledVector(_ikF, minD / rawDist);
  }
  _ikF.subVectors(_ikT, _ikS);
  const D = Math.min(maxD, _ikF.length());
  if (D < 1e-4) return;
  _ikF.normalize(); // S -> T axis
  // Pole: down + backward + strong outward lateral bias on the support-arm side
  // so the elbow flares naturally down-and-out rather than tucking flat against ribs.
  _ikPole.set(0, -1, 0);
  if (fwdObj) {
    fwdObj.updateWorldMatrix(true, false);
    fwdObj.getWorldQuaternion(_ikQ);
    _ikR.set(0, 0, 1).applyQuaternion(_ikQ); _ikR.y = 0;
    if (_ikR.lengthSq() > 1e-6) {
      _ikR.normalize();
      _ikSide.crossVectors(_aimY.set(0, 1, 0), _ikR).normalize(); // up × fwd = support-arm outward side (+X)
      _ikPole.set(
        -_ikR.x * 0.42 + _ikSide.x * 0.68,
        -0.82,
        -_ikR.z * 0.42 + _ikSide.z * 0.68
      ).normalize();
    }
  }
  // analytic elbow: a1 along S->T, hLen perpendicular toward the flared pole
  const a1 = (L1 * L1 - L2 * L2 + D * D) / (2 * D);
  const hLen = Math.sqrt(Math.max(0, L1 * L1 - a1 * a1));
  _ikPerp.copy(_ikPole).addScaledVector(_ikF, -_ikPole.dot(_ikF));
  if (_ikPerp.lengthSq() < 1e-6) _ikPerp.set(0, 0, 1).addScaledVector(_ikF, -_ikF.z);
  _ikPerp.normalize();
  _ikE.copy(_ikS).addScaledVector(_ikF, a1).addScaledVector(_ikPerp, hLen);
  const aimBone = (bone, from, to) => {
    _ikD.subVectors(to, from);
    if (_ikD.lengthSq() < 1e-8) return;
    _ikD.normalize();
    _ikX.crossVectors(_ikPole, _ikD);
    if (_ikX.lengthSq() < 1e-6) _ikX.set(1, 0, 0); else _ikX.normalize();
    _ikZ.crossVectors(_ikX, _ikD).normalize();
    _ikM.makeBasis(_ikX, _ikD, _ikZ);
    _ikQ.setFromRotationMatrix(_ikM);
    bone.parent.updateWorldMatrix(true, false);
    bone.parent.getWorldQuaternion(_ikP).invert().multiply(_ikQ);
    _ikC.copy(bone.quaternion).slerp(_ikP, w);
    bone.quaternion.copy(_ikC);
  };
  aimBone(B.ua, _ikS, _ikE);
  aimBone(B.fa, _ikE, _ikT);
  // CCD refinement — the analytic pass assumes ideal joint spacing, but
  // the wrist joint sits off the forearm axis, so iterate end->root
  // rotations that swing the wrist straight onto the target
  for (let it = 0; it < 2; it++) {
    c.root.updateWorldMatrix(true, true);
    B.sh.getWorldPosition(_ikW);
    if (_ikW.distanceTo(_ikT) < 0.008) break;
    for (const joint of [B.fa, B.ua]) {
      joint.getWorldPosition(_ikD);
      _ikX.subVectors(_ikW, _ikD);          // joint -> wrist (current)
      _ikZ.subVectors(_ikT, _ikD);          // joint -> target
      if (_ikX.lengthSq() < 1e-8 || _ikZ.lengthSq() < 1e-8) continue;
      _ikX.normalize(); _ikZ.normalize();
      _ikQ.setFromUnitVectors(_ikX, _ikZ);  // world-space delta rotation
      const par = joint.parent;
      par.updateWorldMatrix(true, false);
      par.getWorldQuaternion(_ikP);          // parent world quat P
      _ikC.copy(_ikP).invert();              // P^-1
      _ikC.multiply(_ikQ).multiply(_ikP);    // local delta = P^-1 * qd * P
      // blend the delta by w, then premultiply (rotate about joint head)
      _ikP.set(0, 0, 0, 1).slerp(_ikC, w);
      joint.quaternion.premultiply(_ikP);
      c.root.updateWorldMatrix(true, true);
      B.sh.getWorldPosition(_ikW);
      if (_ikW.distanceTo(_ikT) < 0.008) break;
    }
  }
}

// Find a bone by regex — 'RightHand'/'LeftFoot' style names on the
// Grab3D rigs (Mixamo convention).
function charGLBBone(root, re) {
  let found = null;
  root.traverse(o => {
    if (!found && (o.isBone || o.type === 'Bone') && re.test(o.name)) found = o;
  });
  return found;
}

// Move a weapon rig group onto the model's hand slot. The group's children
// keep their authored offsets; the slot origin is the grip point.
// Grab3D armatures carry a 0.01 bone scale — counter it so weapons render
// at authored metre size instead of ~1 cm (invisible).
// fwdObj (optional): an object whose local +Z is the character's facing —
// the weapon's +Z (barrel) is aligned to it so guns don't hang muzzle-down.
const _wpQ = new THREE.Quaternion(), _wpM = new THREE.Matrix4(),
      _wpX = new THREE.Vector3(), _wpY = new THREE.Vector3(), _wpZ = new THREE.Vector3(),
      _wpR = new THREE.Vector3(), _wpF = new THREE.Vector3(), _wpP = new THREE.Vector3(),
      _wpC = new THREE.Vector3(), _wpU = new THREE.Vector3(0, 1, 0);
// hand-slot candidates — when a facing object is available, pick the hand on
// the character's anatomical right (fwd × up = -X = RightHand on Grab3D & Mixamo)
const _HAND_SLOT_RE = /righthand|right_hand|handslot[._]?r|fist[._]?r|hand[._]?r|handr|lefthand|left_hand|handslot[._]?l|fist[._]?l|hand[._]?l|handl/i;
// Palm-center offsets in bone-local units, measured from the GLB skin
// weights (joint-local centroid of verts weighted >0.3 to each hand
// bone). Bone-local Y runs wrist->fingertips, so ~6.5 units (~6.5 cm
// after the rig's 0.01 bone scale) lands mid-palm — the gun's grip
// then sits inside the fist instead of floating at the wrist joint.
const _PALM_OFFSETS = {
  LeftHand:  [0.08, 6.4, 0.70],
  RightHand: [0.15, 6.5, 0.45],
};
// World/weapon-frame grip seat offsets (metres along left _wpX, up _wpY, barrel _wpZ)
// applied from palm center (0, palmY, 0) in charGLBAimWeapon so receiver/stock/slide
// sit cleanly outside the palm across rigs with different RightHand local twists.
const _WEAPON_SEAT_OFFSETS = {
  rifle:  [ 0.022, 0.095, 0.092],
  pistol: [ 0.012, 0.022, 0.012],
};
// Off-hand (support) IK grip points in weaponGroup-local metres:
// pistol cups close underneath the firing hand/grip; rifle cradles underneath the handguard.
const _SUPPORT_GRIP_OFFSETS = {
  pistol: [ 0.042, -0.090, -0.012],
  rifle:  [ 0.045, -0.075,  0.240],
};
function charGLBAttachWeapon(c, weaponGroup, boneRe, fwdObj) {
  if (!c || !weaponGroup) return false;
  let bone = null;
  if (fwdObj) {
    fwdObj.updateWorldMatrix(true, false);
    fwdObj.getWorldQuaternion(_wpQ);
    _wpF.set(0, 0, 1).applyQuaternion(_wpQ); _wpF.y = 0;
    if (_wpF.lengthSq() > 1e-6) {
      _wpF.normalize();
      _wpR.crossVectors(_wpF, _wpU).normalize(); // fwd × up = anatomical right (-X = RightHand)
      c.root.updateWorldMatrix(true, true);
      c.root.getWorldPosition(_wpC);
      let best = -Infinity;
      c.root.traverse(o => {
        if (!(o.isBone || o.type === 'Bone') || !_HAND_SLOT_RE.test(o.name || '')) return;
        o.getWorldPosition(_wpP);
        const lat = _wpP.sub(_wpC).dot(_wpR);
        if (lat > best) { best = lat; bone = o; }
      });
    }
  }
  if (!bone) bone = charGLBBone(c.root, boneRe ||
    /righthand|right_hand|handslot[._]?r|fist[._]?r|hand[._]?r|handr/i);
  if (!bone) return false;
  bone.add(weaponGroup);
  const palm = _PALM_OFFSETS[bone.name];
  if (palm) weaponGroup.position.set(palm[0], palm[1], palm[2]);
  else weaponGroup.position.set(0, 0, 0);
  weaponGroup.rotation.set(0, 0, 0);
  const bs = new THREE.Vector3();
  bone.getWorldScale(bs);
  weaponGroup.scale.set(bs.x ? 1 / bs.x : 1, bs.y ? 1 / bs.y : 1, bs.z ? 1 / bs.z : 1);
  if (fwdObj) {
    fwdObj.updateWorldMatrix(true, false);
    fwdObj.getWorldQuaternion(_wpQ);
    _wpZ.set(0, 0, 1).applyQuaternion(_wpQ); _wpZ.y = 0;
    if (_wpZ.lengthSq() > 1e-6) {
      _wpZ.normalize();
      _wpY.set(0, 1, 0);
      _wpX.crossVectors(_wpY, _wpZ).normalize(); // up × fwd = character right
      _wpM.makeBasis(_wpX, _wpY, _wpZ);
      const dq = new THREE.Quaternion().setFromRotationMatrix(_wpM);
      bone.getWorldQuaternion(_wpQ).invert().multiply(dq);
      weaponGroup.quaternion.copy(_wpQ);
    }
  }
  return true;
}

// ---------- first-person arms ----------
// Extract just the arm chains from rogue_hooded for the camera-space
// viewmodel — real Grab3D leather/skin instead of primitive capsules.
// Verts are filtered by skin weight (arm bones only, >=50% arm weight);
// the full skeleton is kept so skinIndex stays valid and no remap is
// needed. Returns {root, bones, bind} or null while the GLB parses.
const FP_ARM_BONE_RE = /^(Left|Right)(Shoulder|Arm|ForeArm|Hand)$/;
function charFPArmsSpawn() {
  const url = CHAR_GLB.rogue_hooded;
  const g = url && _gltfCache.get(url);
  if (!g) {
    if (!url) return Promise.resolve(null);
    // not parsed yet — wait for the load, then extract
    return charGLBLoad(url).then(() => charFPArmsSpawn());
  }
  // go through charGLBSpawn so the Grab3D 0.01-armature/cm-bone unit
  // mismatch gets the same normalization live NPCs get — a raw
  // SkeletonUtils.clone renders microscopic
  const spawned = charGLBSpawn('rogue_hooded', 1.8, {});
  if (!spawned) return Promise.resolve(null);
  const root = spawned.root;
  let skinned = null;
  root.traverse(o => { if (!skinned && o.isSkinnedMesh) skinned = o; });
  if (!skinned) return Promise.resolve(null);

  const geo = skinned.geometry;
  const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
  const pos = geo.attributes.position, nrm = geo.attributes.normal, uvA = geo.attributes.uv;
  const bones = skinned.skeleton.bones;
  const keep = new Set();
  bones.forEach((b, i) => { if (FP_ARM_BONE_RE.test(b.name)) keep.add(i); });

  const n = pos.count, map = new Int32Array(n).fill(-1);
  const P = [], N = [], U = [], SI = [], SW = [];
  for (let v = 0; v < n; v++) {
    const is = [si.getX(v), si.getY(v), si.getZ(v), si.getW(v)];
    const ws = [sw.getX(v), sw.getY(v), sw.getZ(v), sw.getW(v)];
    let kw = 0;
    for (let k = 0; k < 4; k++) if (keep.has(is[k])) kw += ws[k];
    if (kw < 0.5) continue;
    // cowl/garment verts ride the clavicle bones and sit in the central
    // upper-back band — they'd bake into the FP arms and drag into view
    // when the arms pose. Drop the whole central column above chest
    // height regardless of arm weight.
    const px = pos.getX(v), py = pos.getY(v), pz = pos.getZ(v);
    if (py > 1.15 && Math.abs(px) < 0.20) continue;
    map[v] = P.length / 3;
    P.push(pos.getX(v), pos.getY(v), pos.getZ(v));
    if (nrm) N.push(nrm.getX(v), nrm.getY(v), nrm.getZ(v));
    if (uvA) U.push(uvA.getX(v), uvA.getY(v));
    for (let k = 0; k < 4; k++) {
      SI.push(is[k]);
      SW.push(keep.has(is[k]) ? ws[k] / kw : 0);
    }
  }
  const ni = [];
  const idx = geo.index;
  if (idx) for (let i = 0; i < idx.count; i += 3) {
    const a = map[idx.getX(i)], b = map[idx.getX(i + 1)], c = map[idx.getX(i + 2)];
    if (a < 0 && b < 0 && c < 0) continue;
    const f = a >= 0 ? a : (b >= 0 ? b : c); // collapse partial tris — no holes
    ni.push(a >= 0 ? a : f, b >= 0 ? b : f, c >= 0 ? c : f);
  }

  const ng = new THREE.BufferGeometry();
  ng.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  if (N.length === P.length) ng.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  if (U.length) ng.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  ng.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4));
  ng.setAttribute('skinWeight', new THREE.Float32BufferAttribute(SW, 4));
  if (ni.length) ng.setIndex(ni);
  ng.computeBoundingSphere();
  skinned.geometry = ng;
  skinned.frustumCulled = false;
  if (skinned.parent && skinned.parent.isLOD && skinned.parent.parent) {
    const lod = skinned.parent;
    lod.parent.add(skinned);
    lod.parent.remove(lod);
  }
  // any other mesh in the clone (rogue is single-mesh, but be safe)
  root.traverse(o => {
    if ((o.isMesh || o.isSkinnedMesh) && o !== skinned) o.visible = false;
  });

  const out = { root, bones: {}, bind: {}, mesh: skinned };
  root.traverse(o => {
    if (o.isBone) {
      out.bind[o.name] = o.rotation.clone();
      if (FP_ARM_BONE_RE.test(o.name)) out.bones[o.name] = o;
    }
  });
  return Promise.resolve(out);
}
