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

function charGLBLoad(url) {
  if (_gltfCache.has(url)) return Promise.resolve(_gltfCache.get(url));
  if (_gltfPending.has(url)) return _gltfPending.get(url);
  if (_gltfFailed.has(url)) return Promise.reject(new Error('GLB previously failed: ' + url));
  if (!_gltfLoader) {
    _gltfFailed.add(url);
    console.warn('[chars] GLTFLoader unavailable — characters stay primitive');
    return Promise.reject(new Error('GLTFLoader unavailable'));
  }
  const p = new Promise((res, rej) => {
    const fetchUrl = url.includes('?') ? url : url + '?v=4';
    _gltfLoader.load(fetchUrl, g => { _gltfCache.set(url, g); res(g); }, undefined,
      ev => rej(ev instanceof Error ? ev : new Error('GLB load failed: ' + url)));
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
  const mixer = new THREE.AnimationMixer(root);
  const actions = {};
  for (const clip of g.animations || []) actions[clip.name.toLowerCase()] = mixer.clipAction(clip);
  // unified humanoid walk — everyone walks like Dan (the soldier_camo
  // stride). Only same-rig models can take the clip directly: the
  // rogue_hooded rebels share the Grab3D skeleton. Cross-rig retargeting
  // is disabled — different bind conventions produced broken limb poses.
  const walkClip = charWalkOverride(key, root);
  if (walkClip) actions['walk'] = mixer.clipAction(walkClip);
  return { root, mixer, actions, current: null, height: h * s,
           alias: CHAR_CLIP_ALIAS[key] || null };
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
  idle:   ['idle', 'unarmed_idle', 'idle_fight'],
  walk:   ['walk', 'walking_a', 'walking_b', 'walking_c', 'walk_carry', 'rifle_walk', 'pistol_walk'],
  run:    ['run', 'running_a', 'running_b', 'run_carry', 'sprint', 'rifle_run'],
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
const CHAR_ANIM_ONCE = new Set(['attack', 'shoot', 'hit', 'death']);

// Models with no melee clip alias locomotion-gap states onto 'walk'.
// The Grab3D rigs carry retargeted idle/rifle_fire/hit_reaction/death
// clips (tools/retarget_char.py); only 'attack' still needs an alias.
const CHAR_CLIP_ALIAS = {
  scifi_soldier: { attack: 'walk' },
  soldier_camo:  { attack: 'walk' },
  rogue_hooded:  { attack: 'walk' },
};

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

function charGLBSetAnim(c, want, fade) {
  if (!c) return null;
  const alias = c.alias && c.alias[want];
  const pref = CHAR_ANIM_PREFS[alias || want] || [alias || want];
  let act = null;
  for (const p of pref) {
    if (c.actions[p]) { act = c.actions[p]; break; }
    for (const k in c.actions) {
      if (k.indexOf(p) === 0) { act = c.actions[k]; break; }
    }
    if (act) break;
  }
  if (!act) return null;
  // aliased states always loop — the alias target is a locomotion clip, not
  // a one-shot, even when the requested state (hit/shoot) is normally once
  const once = CHAR_ANIM_ONCE.has(want) && !alias;
  const ts = alias ? (want === 'idle' ? 0.06 : want === 'shoot' || want === 'attack' ? 0.4 : 0.7) : 1;
  // State-tuned crossfade durations: snappy for combat reactions, silky for locomotion
  const fDur = fade != null ? fade
    : (want === 'hit' || want === 'shoot' || want === 'attack') ? 0.10
    : (want === 'death') ? 0.14
    : 0.28;
  const prevState = c._wantState;
  const prev = c.current;
  c._wantState = want;
  if (prev === act) {
    if (once && !act.isRunning()) act.reset().play();
    if (!c._speedDriven) act.timeScale = ts;
    return act;
  }
  act.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
  act.clampWhenFinished = once;
  act.timeScale = ts;
  // Phase-matched walk <-> run crossfade prevents mid-stride foot popping
  const isLocoSwap = (prevState === 'walk' && want === 'run') || (prevState === 'run' && want === 'walk');
  if (prev) prev.fadeOut(fDur);
  act.reset();
  if (isLocoSwap && prev) {
    const prevClip = prev.getClip && prev.getClip();
    const nextClip = act.getClip && act.getClip();
    if (prevClip && nextClip && prevClip.duration > 0.01 && nextClip.duration > 0.01) {
      const norm = (((prev.time % prevClip.duration) + prevClip.duration) % prevClip.duration) / prevClip.duration;
      act.time = norm * nextClip.duration;
    }
  }
  act.fadeIn(fDur).play();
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
  if (want === 'walk' || want === 'run') {
    const h = locoClampDt(dt);
    const fd = Number.isFinite(fwdDot) ? fwdDot : 1;
    const rd = Number.isFinite(rightDot) ? rightDot : 0;
    const isBack = fd < -0.15;
    const isStrafe = !isBack && Math.abs(fd) < 0.35 && Math.abs(rd) > 0.40;
    const refSpd = (want === 'run' && !isBack) ? LOCO_CFG.runRefSpd : LOCO_CFG.walkRefSpd;
    const minTs = (want === 'run' && !isBack) ? 0.78 : 0.48;
    const maxTs = isBack ? 0.98 : isStrafe ? 0.85 : (want === 'run' ? 1.35 : 1.22);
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
    if (/spine2|chest|upperchest/i.test(n) && !b.chest) b.chest = o;
    else if (/spine/i.test(n) && !/end|ik|twist/i.test(n) && !b.spine) b.spine = o;
    else if (/^neck/i.test(n) && !b.neck) b.neck = o;
    else if (/^head$/i.test(n) && !b.head) b.head = o;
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

// Subtle organic idle chest breathing — call AFTER mixer.update
function charGLBBreathe(c, time, phase) {
  const b = _charMotionBones(c);
  if (!b) return;
  const t = (time || 0) * 1.9 + (phase || 0);
  const br = Math.sin(t) * 0.022;
  if (b.chest) b.chest.rotation.x += br;
  else if (b.spine) b.spine.rotation.x += br * 0.8;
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
// clean procedural stance profiles (pistol = extended two-handed combat
// stance; rifle = shouldered forward-leaning ADS) plus clamped vertical
// pitch tracking (±35°) and snappy decaying firing recoil.
const _AIM_PROFILES = {
  pistol: {
    spinePitch: 0.16, spineYaw: 0.08,
    wUpperPitch: -1.52, wUpperYaw: -0.18,
    wForePitch: -0.18,  wForeYaw: -0.06,
    sUpperPitch: -1.36, sUpperYaw: 0.24,
    sForePitch: -0.22,
    headPitch: -0.14, headYaw: -0.07, headRoll: 0.02,
    recoilArm: -0.26, recoilFore: -0.18, recoilSpine: -0.05,
    recoilBarrel: 0.20,
  },
  rifle: {
    spinePitch: 0.36, spineYaw: 0.24,
    wUpperPitch: -1.32, wUpperYaw: -0.12,
    wForePitch: -0.82,  wForeYaw: -0.18,
    sUpperPitch: -1.25, sUpperYaw: 0.22,
    sForePitch: -0.45,
    headPitch: -0.30, headYaw: -0.20, headRoll: 0.14,
    recoilArm: -0.18, recoilFore: -0.12, recoilSpine: -0.09,
    recoilBarrel: 0.13,
  },
};
const _AIM_MAX_PITCH = 35 * Math.PI / 180; // ±35° vertical pitch clamp
const _aimV = new THREE.Vector3(), _aimV2 = new THREE.Vector3(),
      _aimF = new THREE.Vector3(), _aimR = new THREE.Vector3(), _aimC = new THREE.Vector3(),
      _aimY = new THREE.Vector3(0, 1, 0);
function charGLBAimPose(c, dt, target, fwdObj, opts) {
  if (!c || !c.root) return;
  const h = Math.min(0.05, Math.max(0.0001, dt || 0.016));
  const tgt = (typeof target === 'number') ? Math.max(0, Math.min(1, target)) : (target ? 1 : 0);
  c._aimAmt = (c._aimAmt || 0) + (tgt - (c._aimAmt || 0)) * Math.min(1, h * 7);
  const kind = (opts && opts.kind) || c._aimKind || 'rifle';
  c._aimKind = kind;
  const rawPitch = (opts && typeof opts.pitch === 'number' && Number.isFinite(opts.pitch))
    ? Math.max(-_AIM_MAX_PITCH, Math.min(_AIM_MAX_PITCH, opts.pitch)) : 0;
  c._aimPitch = (c._aimPitch || 0) + (rawPitch - (c._aimPitch || 0)) * Math.min(1, h * 10);
  if (opts && typeof opts.recoil === 'number') {
    c._aimRecoil = Math.max(0, Math.min(1.5, opts.recoil));
  } else if (c._aimRecoil) {
    c._aimRecoil *= Math.exp(-11 * h);
    if (c._aimRecoil < 0.005) c._aimRecoil = 0;
  }
  const a = c._aimAmt;
  if (a < 0.02) return;
  if (c._aimBones === undefined) {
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
  }
  const bs = c._aimBones;
  if (!bs) return;
  c.root.updateWorldMatrix(true, false);
  // character weapon-side axis from the rig's facing — bone names on the Grab3D
  // rigs are mirrored ("LeftHand" sits on the anatomical right/weapon side), so
  // hand world position along `right = up × fwd` identifies the weapon arm.
  let right = null;
  _aimF.set(0, 0, 1);
  if (fwdObj) {
    fwdObj.updateWorldMatrix(true, false);
    fwdObj.getWorldQuaternion(_fixQ);
    _aimF.set(0, 0, 1).applyQuaternion(_fixQ); _aimF.y = 0;
    if (_aimF.lengthSq() > 1e-6) {
      _aimF.normalize();
      right = _aimR.crossVectors(_aimY.set(0, 1, 0), _aimF).normalize();
    }
  }
  if (!right) {
    c.root.getWorldQuaternion(_fixQ);
    right = _fixRight.set(1, 0, 0).applyQuaternion(_fixQ);
    right.y = 0; right.normalize();
    _aimF.crossVectors(right, _aimY.set(0, 1, 0)).normalize();
  }
  if (!right || right.lengthSq() < 0.5) return;
  // weapon arm = the arm chain on the anatomical right (weapon side)
  let w = { u: bs.uaR, f: bs.faR }, s = { u: bs.uaL, f: bs.faL };
  if (bs.hR && bs.hL && bs.spine && bs.spine.length) {
    bs.spine[0].getWorldPosition(_aimC);
    bs.hR.getWorldPosition(_aimV); _aimV.sub(_aimC);
    bs.hL.getWorldPosition(_aimV2); _aimV2.sub(_aimC);
    const latR = _aimV.dot(right), latL = _aimV2.dot(right);
    if (latL > latR) { w = { u: bs.uaL, f: bs.faL }; s = { u: bs.uaR, f: bs.faR }; }
  }
  const prof = _AIM_PROFILES[kind] || _AIM_PROFILES.rifle;
  const pAim = (c._aimPitch || 0) * a;
  const rec = (c._aimRecoil || 0) * a;
  const up = _aimY.set(0, 1, 0);
  const spine = bs.spine;
  const nSp = Math.min(spine.length, 3);
  const spPitchPer = (prof.spinePitch * a - pAim * 0.42 + prof.recoilSpine * rec) / nSp;
  const spYawPer = (prof.spineYaw * a) / nSp;
  for (let i = 0; i < nSp; i++) {
    charGLBBoneRot(spine[i], right, spPitchPer);
    if (spYawPer) charGLBBoneRot(spine[i], up, spYawPer);
  }
  if (w.u) {
    charGLBBoneRot(w.u, right, prof.wUpperPitch * a - pAim * 0.58 + prof.recoilArm * rec);
    if (prof.wUpperYaw) charGLBBoneRot(w.u, up, prof.wUpperYaw * a);
  }
  if (w.f) {
    charGLBBoneRot(w.f, right, prof.wForePitch * a + prof.recoilFore * rec);
    if (prof.wForeYaw) charGLBBoneRot(w.f, up, prof.wForeYaw * a);
  }
  if (s.u) {
    charGLBBoneRot(s.u, right, prof.sUpperPitch * a - pAim * 0.45 + prof.recoilArm * 0.45 * rec);
    if (prof.sUpperYaw) charGLBBoneRot(s.u, up, prof.sUpperYaw * a);
  }
  if (s.f) charGLBBoneRot(s.f, right, prof.sForePitch * a);
  if (bs.head) {
    charGLBBoneRot(bs.head, right, prof.headPitch * a - pAim * 0.25);
    if (prof.headYaw) charGLBBoneRot(bs.head, up, prof.headYaw * a);
    if (prof.headRoll && _aimF.lengthSq() > 0.5) charGLBBoneRot(bs.head, _aimF, -prof.headRoll * a);
  }
}

// Per-frame weapon orientation — the hand bone's animated twist would
// otherwise leave the gun barrel dipping wherever the wrist happens to be.
// Re-solve the weapon's local rotation each frame so its +Z (barrel) stays
// aligned with the character's facing + vertical aim pitch + firing recoil
// kick, while the bone owns position so the weapon rides the hand cleanly.
const _wpQ2 = new THREE.Quaternion();
function charGLBAimWeapon(c, weaponGroup, fwdObj, opts) {
  if (!c || !weaponGroup || !fwdObj || !weaponGroup.parent) return;
  fwdObj.updateWorldMatrix(true, false);
  fwdObj.getWorldQuaternion(_wpQ);
  _wpZ.set(0, 0, 1).applyQuaternion(_wpQ); _wpZ.y = 0;
  if (_wpZ.lengthSq() < 1e-6) return;
  _wpZ.normalize();
  _wpY.set(0, 1, 0);
  _wpX.crossVectors(_wpY, _wpZ).normalize();
  const kind = (opts && opts.kind) || c._aimKind || 'rifle';
  const prof = _AIM_PROFILES[kind] || _AIM_PROFILES.rifle;
  const aimW = c._aimAmt || 0;
  const pitch = (opts && typeof opts.pitch === 'number' && Number.isFinite(opts.pitch))
    ? Math.max(-_AIM_MAX_PITCH, Math.min(_AIM_MAX_PITCH, opts.pitch)) * aimW
    : (c._aimPitch || 0) * aimW;
  const rec = (opts && typeof opts.recoil === 'number' ? opts.recoil : (c._aimRecoil || 0)) * aimW;
  const elev = Math.max(-0.72, Math.min(0.72, pitch + rec * prof.recoilBarrel));
  if (Math.abs(elev) > 1e-4) {
    const ce = Math.cos(elev), se = Math.sin(elev);
    _wpZ.multiplyScalar(ce);
    _wpZ.y = se;
    _wpZ.normalize();
    _wpY.crossVectors(_wpZ, _wpX).normalize();
  }
  _wpM.makeBasis(_wpX, _wpY, _wpZ);
  _wpQ2.setFromRotationMatrix(_wpM);
  const par = weaponGroup.parent;
  par.updateWorldMatrix(true, false);
  par.getWorldQuaternion(_wpQ).invert().multiply(_wpQ2);
  weaponGroup.quaternion.copy(_wpQ);
}

// Two-hand carry IK — the support arm (the side NOT holding the weapon)
// is solved onto the gun's grip/handguard each frame with an analytic
// two-bone IK. Runs after mixer.update + charGLBAimPose + charGLBAimWeapon
// so the off-hand stays locked on the gun across idle, walk, strafe, and
// vertical pitch without dropping out.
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
  const tgt = active ? 1 : 0;
  c._ikW = (c._ikW || 0) + (tgt - (c._ikW || 0)) * Math.min(1, h * 8);
  const w = c._ikW;
  if (w < 0.02) return;
  c.root.updateWorldMatrix(true, true);
  // Per-weapon support grip target: pistol cups the firing grip, rifle grips
  // forward on the forend/handguard. Wrist pulled slightly back along barrel
  // so the palm seats naturally on the gun.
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
  const maxD = (L1 + L2) * 0.99;
  const minD = Math.max(0.04, Math.abs(L1 - L2) + 0.02);
  // Reach clamp: NEVER drop _ikW to 0 when the target exceeds arm reach.
  // First slide back along the weapon's own axis toward its origin if the
  // origin is reachable; if even the origin exceeds reach, clamp the
  // shoulder->target vector cleanly to maxD (0.99 * (L1 + L2)).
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
  // pole: down + slightly back + slightly outward on the support-arm side
  // so the off-hand elbow drops naturally without clipping into the torso
  _ikPole.set(0, -1, 0);
  if (fwdObj) {
    fwdObj.updateWorldMatrix(true, false);
    fwdObj.getWorldQuaternion(_ikQ);
    _ikR.set(0, 0, 1).applyQuaternion(_ikQ); _ikR.y = 0;
    if (_ikR.lengthSq() > 1e-6) {
      _ikR.normalize();
      _ikSide.crossVectors(_ikR, _aimY.set(0, 1, 0)).normalize(); // support-arm outward side
      _ikPole.set(
        -_ikR.x * 0.55 + _ikSide.x * 0.35,
        -1.0,
        -_ikR.z * 0.55 + _ikSide.z * 0.35
      ).normalize();
    }
  }
  // analytic elbow: a1 along S->T, h perpendicular toward the pole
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
// hand-slot candidates — Grab3D rigs mirror the L/R names ("RightHand"
// sits on the anatomical left), so when a facing object is available the
// hand on the true right is picked by world position, not by name
const _HAND_SLOT_RE = /righthand|right_hand|handslot[._]?r|fist[._]?r|hand[._]?r|handr|lefthand|left_hand|handslot[._]?l|fist[._]?l|hand[._]?l|handl/i;
// Palm-center offsets in bone-local units, measured from the GLB skin
// weights (joint-local centroid of verts weighted >0.3 to each hand
// bone). Bone-local Y runs wrist->fingertips, so ~7.5 units (~7.5 cm
// after the rig's 0.01 bone scale) lands mid-palm — the gun's grip
// then sits inside the fist instead of floating at the wrist joint.
// NOTE: Grab3D rigs mirror L/R names — 'LeftHand' is the anatomical
// right (weapon) hand on soldier_camo/scifi_soldier/rogue_hooded.
const _PALM_OFFSETS = {
  LeftHand:  [0.08, 6.4, 0.70],
  RightHand: [0.15, 6.5, 1.00],
};
// Off-hand (support) IK grip points in weaponGroup-local metres:
// pistol cups the firing grip; rifle grips forward on the forend/handguard.
const _SUPPORT_GRIP_OFFSETS = {
  pistol: [-0.020, -0.055, -0.005],
  rifle:  [ 0.000, -0.018,  0.220],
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
      _wpR.crossVectors(_wpU, _wpF).normalize(); // up × fwd = weapon-hand side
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
