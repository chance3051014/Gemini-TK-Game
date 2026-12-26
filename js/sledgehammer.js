// ============================================================
// sledgehammer.js — Slot [6] heavy weathered industrial sledgehammer.
// Dual purpose: backup melee weapon + pinpoint structural destruction
// test tool (Red Faction: Guerrilla feel).
//
// Controls (when Slot [6] is active):
//   LMB — Right-to-left diagonal power swing across crosshair
//   RMB — Overhead vertical slam straight down onto crosshair
//
// Architecture:
//   - Mounted directly inside `vmActionRoot` (layer 1, depth-cleared
//     viewmodel pass near=0.01, far=10) so it never clips camera.near.
//   - Exposes explicit shaft markers `gripRight` & `gripLeft` so
//     HandPoses locks BOTH hands directly onto the moving shaft
//     through idle, wind-up, strike, hit-stop, rebound, and recovery.
//   - Runs forward 3.4 m reach raycast across the active strike window,
//     interrupting the swing on contact with a 35 ms hit-stop, surface
//     snap, physical rebound opposite the hit normal, directional
//     camera punch, and a reusable radial dust ring at the hit point.
//   - Zero fake decorative pebbles; zero per-frame allocations.
// ============================================================
(function (global) {
  'use strict';

  const REACH = 2.15;
  const BASE_SCALE = 0.80;
  const GRIP_R_HIGH =  0.085; // high leverage near collar/caution band (idle & wind-up)
  const GRIP_R_LOW  = -0.155; // slid down near gripLeft (-0.255) for pendulum whip

  // Swing timing & physics specs (gravity-driven pendulum curves)
  const SWING_SPECS = {
    horizontal: {
      windDur: 0.24,
      apexDur: 0.060,
      strikeDur: 0.13,
      followDur: 0.18,
      smashDur: 0.26,
      hitstopIntact: 0.026,
      hitstopBreak: 0.048,
      reboundDur: 0.16,
      recoverDur: 0.30,
      cooldown: 0.09,
      impactSpeed: 24,
      impactMass: 190,
      propDv: 15,
      enemyDmg: 52,
      carDmg: 26,
      shakeIntact: 0.22,
      shakeBreak: 0.32,
      dust: 0.82,
    },
    overhead: {
      windDur: 0.29,
      apexDur: 0.070,
      strikeDur: 0.14,
      followDur: 0.20,
      smashDur: 0.30,
      hitstopIntact: 0.030,
      hitstopBreak: 0.055,
      reboundDur: 0.19,
      recoverDur: 0.34,
      cooldown: 0.13,
      impactSpeed: 34,
      impactMass: 320,
      propDv: 22,
      enemyDmg: 78,
      carDmg: 42,
      shakeIntact: 0.30,
      shakeBreak: 0.44,
      dust: 1.10,
    },
  };

  // Pre-allocated scratch math (zero per-frame allocations)
  const _rayOrigin = new THREE.Vector3();
  const _rayDir = new THREE.Vector3();
  const _baseDir = new THREE.Vector3();
  const _camRight = new THREE.Vector3();
  const _camUp = new THREE.Vector3();
  const _sweepDir = new THREE.Vector3();
  const _hitPt = new THREE.Vector3();
  const _hitNorm = new THREE.Vector3();
  const _tmpV = new THREE.Vector3();
  const _tmpV2 = new THREE.Vector3();
  const _tmpUp = new THREE.Vector3(0, 1, 0);
  const _yAxis = new THREE.Vector3(0, 1, 0);
  const _tmpQuat = new THREE.Quaternion();
  const _twistQuat = new THREE.Quaternion();

  // Keyframe pose structs in `vmActionRoot` space (pos xyz + Euler YXZ radians)
  // Framing: pulled forward (z = -0.60) & down-right at scale 0.80 so the entire
  // forged head and both hands gripping the shaft sit comfortably inside the frame.
  const POSE_IDLE = { px: 0.105, py: -0.105, pz: -0.60, rx: -0.22, ry: -0.24, rz: -0.58 };

  // LMB Horizontal/Diagonal (right-to-left across crosshair with forward lunge)
  // Oriented so the octagonal striking face (-Z) points dead-straight into the wall normal.
  const POSE_H_WIND   = { px:  0.34, py:  0.02, pz: -0.50, rx: -0.14, ry: -0.68, rz: -0.96 };
  const POSE_H_IMPACT = { px: -0.02, py: -0.09, pz: -0.92, rx: -0.18, ry:  0.06, rz:  0.72 };
  const POSE_H_FOLLOW = { px: -0.22, py: -0.16, pz: -0.78, rx: -0.24, ry:  0.48, rz:  1.16 };

  // RMB Overhead Heavy Slam (straight up -> down onto crosshair with forward lunge)
  const POSE_O_WIND   = { px:  0.08, py:  0.14, pz: -0.52, rx:  0.52, ry: -0.08, rz: -0.18 };
  const POSE_O_IMPACT = { px:  0.02, py: -0.14, pz: -0.96, rx: -1.04, ry:  0.02, rz: -0.08 };
  const POSE_O_FOLLOW = { px:  0.00, py: -0.24, pz: -0.82, rx: -1.26, ry:  0.04, rz: -0.08 };

  // Stowed offset (when holstering / switching slots)
  const POSE_STOW = { px: 0.24, py: -0.44, pz: -0.44, rx: -0.65, ry: -0.25, rz: -0.82 };

  const _curPose = { px: POSE_IDLE.px, py: POSE_IDLE.py, pz: POSE_IDLE.pz, rx: POSE_IDLE.rx, ry: POSE_IDLE.ry, rz: POSE_IDLE.rz };
  const _impactPose = { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0 };
  const _reboundPose = { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0 };
  const _fromPose = { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0 };
  const _pitchedTarget = { px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0 };

  // Reusable subtle camera lunge offset (read by player.js)
  const _camOff = { fwd: 0, dip: 0, pitch: 0, roll: 0 };

  // Explicit world/viewmodel-space grip marker positions (in vmActionRoot space)
  const _gripRightLocal = new THREE.Vector3();
  const _gripLeftLocal = new THREE.Vector3();
  const _shaftDirLocal = new THREE.Vector3();
  const _headDirLocal = new THREE.Vector3();

  // Model & state
  let _root = null;
  let _headGroup = null;
  let _gripRightMarker = null;
  let _gripLeftMarker = null;
  let _equipped = false;
  let _swingMode = 'horizontal';
  let _phase = 'idle'; // 'idle' | 'windup' | 'apex' | 'strike' | 'followthrough' | 'hitstop' | 'smashthrough' | 'rebound' | 'recover'
  let _phaseT = 0;
  let _hitDone = false;
  let _hitStrength = 1.0; // >0.7 hard bounce (brick/concrete/metal), <0.45 smash-through (shattered)
  let _hitstopDur = 0.030;
  let _nextAfterHitstop = 'rebound';
  let _prevSweepU = 0;
  let _gripRightY = GRIP_R_HIGH;
  let _gripRightFromY = GRIP_R_HIGH;
  let _axialTwist = 0;
  let _axialTwistFrom = 0;
  let _cooldown = 0;
  let _hitFlash = 0;
  let _inRange = false;
  let _lastUiRange = null;
  let _rangeAccum = 0;

  // Reusable radial dust ring pool (world space, zero per-frame allocations)
  const DUST_RING_POOL = 6;
  const _dustRings = [];
  let _dustRingGeo = null;
  let _dustRingTex = null;

  // Reusable pose snapshot returned by getPoseState()
  const _poseSnap = {
    equipped: false,
    equipW: 0,
    phase: 'idle',
    swingActive: false,
    swingMode: 'horizontal',
    swingU: 0,
    hitFlash: 0,
    inRange: false,
    gripRight: _gripRightLocal,
    gripLeft: _gripLeftLocal,
    shaftDir: _shaftDirLocal,
    headDir: _headDirLocal,
  };

  // Reusable raycast hit result object
  const _hitResult = {
    kind: 'none',
    dist: 0,
    rec: null,
    prop: null,
    enemy: null,
    car: null,
    point: _hitPt,
    normal: _hitNorm,
  };

  // ============================================================
  // Procedural PBR texture generation (256x256, Sobel normal maps)
  // Calibrated matte for HalfFloat HDR + ACES (zero glossy plastic).
  // ============================================================
  function _hash(x, y, s) {
    const n = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  function _smoothNoise(x, y, s) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = _hash(ix, iy, s), b = _hash(ix + 1, iy, s);
    const c = _hash(ix, iy + 1, s), d = _hash(ix + 1, iy + 1, s);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }

  function _fbm(x, y, s, oct) {
    let v = 0, amp = 0.5, f = 1;
    for (let i = 0; i < oct; i++) {
      v += _smoothNoise(x * f, y * f, s + i * 19.3) * amp;
      f *= 2.02; amp *= 0.5;
    }
    return v;
  }

  function _heightToNormalTex(heightData, sz, strength) {
    const c = document.createElement('canvas');
    c.width = c.height = sz;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(sz, sz);
    const d = img.data;
    const at = (x, y) => heightData[((y + sz) % sz) * sz + ((x + sz) % sz)];
    for (let y = 0; y < sz; y++) {
      for (let x = 0; x < sz; x++) {
        const tl = at(x - 1, y - 1), tc = at(x, y - 1), tr = at(x + 1, y - 1);
        const ml = at(x - 1, y), mr = at(x + 1, y);
        const bl = at(x - 1, y + 1), bc = at(x, y + 1), br = at(x + 1, y + 1);
        const dx = (tr + 2 * mr + br - tl - 2 * ml - bl) * strength;
        const dy = (bl + 2 * bc + br - tl - 2 * tc - tr) * strength;
        const dz = 1.0;
        const inv = 1.0 / Math.hypot(dx, dy, dz);
        const idx = (y * sz + x) * 4;
        d[idx]     = Math.max(0, Math.min(255, ((-dx * inv) * 0.5 + 0.5) * 255));
        d[idx + 1] = Math.max(0, Math.min(255, ((-dy * inv) * 0.5 + 0.5) * 255));
        d[idx + 2] = Math.max(0, Math.min(255, (( dz * inv) * 0.5 + 0.5) * 255));
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  }

  function _makeTexPair(sz, genFn, normalStrength) {
    const colC = document.createElement('canvas'); colC.width = colC.height = sz;
    const rghC = document.createElement('canvas'); rghC.width = rghC.height = sz;
    const colCtx = colC.getContext('2d');
    const rghCtx = rghC.getContext('2d');
    const colImg = colCtx.createImageData(sz, sz);
    const rghImg = rghCtx.createImageData(sz, sz);
    const hData = new Float32Array(sz * sz);
    genFn(sz, colImg.data, rghImg.data, hData);
    colCtx.putImageData(colImg, 0, 0);
    rghCtx.putImageData(rghImg, 0, 0);
    const map = new THREE.CanvasTexture(colC);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    if (THREE.sRGBEncoding !== undefined) map.encoding = THREE.sRGBEncoding;
    const roughnessMap = new THREE.CanvasTexture(rghC);
    roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
    const normalMap = _heightToNormalTex(hData, sz, normalStrength);
    return { map, normalMap, roughnessMap };
  }

  function _registerSyncMat(m, envScale) {
    if (!m || !m.isMeshStandardMaterial) return;
    if (!m.userData) m.userData = {};
    m.userData.pbrEnvScale = envScale;
    if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined' && MAT_PIPELINE_SYNC_MATS) {
      if (typeof MAT_PIPELINE_SYNC_MATS.add === 'function') MAT_PIPELINE_SYNC_MATS.add(m);
      else if (Array.isArray(MAT_PIPELINE_SYNC_MATS)) MAT_PIPELINE_SYNC_MATS.push(m);
      if (typeof MAT_PIPELINE_SYNC_VER !== 'undefined') MAT_PIPELINE_SYNC_VER++;
    }
  }

  function _buildMaterials() {
    // 1) Forged dark octagonal steel head (matte cast iron pitting + rust tint)
    const steelTex = _makeTexPair(256, (sz, col, rgh, h) => {
      for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
          const u = x / sz, v = y / sz;
          const pit = _fbm(u * 14, v * 14, 3.1, 4);
          const scratch = Math.pow(Math.max(0, _smoothNoise(u * 40, v * 6, 11.7) - 0.62) / 0.38, 2.0);
          const rust = Math.max(0, _fbm(u * 7, v * 7, 23.4, 3) - 0.56) * 2.1;
          const base = 46 + pit * 28 + scratch * 60;
          const i = (y * sz + x) * 4;
          col[i]     = Math.min(255, base + rust * 42);
          col[i + 1] = Math.min(255, base * 0.99 + rust * 14);
          col[i + 2] = Math.min(255, base * 1.03 - rust * 8);
          col[i + 3] = 255;
          const rVal = Math.max(0.38, Math.min(0.88, 0.72 - pit * 0.14 - scratch * 0.24 + rust * 0.16));
          rgh[i] = rgh[i + 1] = rgh[i + 2] = Math.round(rVal * 255);
          rgh[i + 3] = 255;
          h[y * sz + x] = pit * 0.75 + scratch * 0.25;
        }
      }
    }, 2.4);

    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: steelTex.map,
      normalMap: steelTex.normalMap,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughnessMap: steelTex.roughnessMap,
      roughness: 0.92,
      metalness: 0.74,
      envMapIntensity: 0.85,
    });

    // 2) Worn beveled striking face steel
    const faceTex = _makeTexPair(128, (sz, col, rgh, h) => {
      for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
          const u = x / sz - 0.5, v = y / sz - 0.5;
          const rad = Math.hypot(u, v);
          const dent = _fbm(u * 22 + 5, v * 22 + 5, 7.3, 4);
          const wear = Math.max(0, 1.0 - rad * 1.55);
          const base = 82 + dent * 28 + wear * 54;
          const i = (y * sz + x) * 4;
          col[i]     = Math.min(255, base);
          col[i + 1] = Math.min(255, base * 0.98);
          col[i + 2] = Math.min(255, base * 0.95);
          col[i + 3] = 255;
          const rVal = Math.max(0.32, Math.min(0.68, 0.54 - wear * 0.16 + (0.5 - dent) * 0.14));
          rgh[i] = rgh[i + 1] = rgh[i + 2] = Math.round(rVal * 255);
          rgh[i + 3] = 255;
          h[y * sz + x] = dent;
        }
      }
    }, 1.9);

    const faceMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: faceTex.map,
      normalMap: faceTex.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: faceTex.roughnessMap,
      roughness: 0.95,
      metalness: 0.80,
      envMapIntensity: 0.92,
    });

    // 3) Weathered hickory/fiberglass shaft
    const woodTex = _makeTexPair(256, (sz, col, rgh, h) => {
      for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
          const u = x / sz, v = y / sz;
          const warp = _fbm(u * 4, v * 2.5, 4.9, 3) * 0.45;
          const ring = Math.sin((u * 16 + warp * 8) * Math.PI * 2) * 0.5 + 0.5;
          const streak = _fbm(u * 32, v * 4, 15.2, 3);
          const dirt = Math.max(0, _fbm(u * 6, v * 6, 31.1, 3) - 0.45) * 0.8;
          const i = (y * sz + x) * 4;
          const g = 0.62 + ring * 0.24 + (streak - 0.5) * 0.16 - dirt * 0.34;
          col[i]     = Math.max(18, Math.min(255, Math.round(142 * g)));
          col[i + 1] = Math.max(14, Math.min(255, Math.round(104 * g)));
          col[i + 2] = Math.max(10, Math.min(255, Math.round(66 * g)));
          col[i + 3] = 255;
          const rVal = Math.max(0.68, Math.min(0.95, 0.80 + dirt * 0.12 - ring * 0.06));
          rgh[i] = rgh[i + 1] = rgh[i + 2] = Math.round(rVal * 255);
          rgh[i + 3] = 255;
          h[y * sz + x] = ring * 0.45 + streak * 0.55;
        }
      }
    }, 1.5);

    const woodMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: woodTex.map,
      normalMap: woodTex.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: woodTex.roughnessMap,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.42,
    });

    // 4) Matte ribbed black rubber grip wrap & overstrike collar
    const gripTex = _makeTexPair(128, (sz, col, rgh, h) => {
      for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
          const u = x / sz, v = y / sz;
          const rib = Math.sin(v * 20 * Math.PI * 2) * 0.5 + 0.5;
          const knurl = Math.abs(Math.sin((u + v) * 24 * Math.PI)) * 0.35;
          const dust = _fbm(u * 10, v * 10, 9.5, 3);
          const base = 24 + rib * 12 + dust * 14;
          const i = (y * sz + x) * 4;
          col[i] = base; col[i + 1] = base; col[i + 2] = base + 2; col[i + 3] = 255;
          const rVal = Math.max(0.78, Math.min(0.96, 0.88 - rib * 0.05 + dust * 0.06));
          rgh[i] = rgh[i + 1] = rgh[i + 2] = Math.round(rVal * 255);
          rgh[i + 3] = 255;
          h[y * sz + x] = rib * 0.72 + knurl * 0.28;
        }
      }
    }, 2.6);

    const gripMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: gripTex.map,
      normalMap: gripTex.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: gripTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.05,
      envMapIntensity: 0.30,
    });

    const bandMat = new THREE.MeshStandardMaterial({
      color: 0x9c7224,
      roughness: 0.86,
      metalness: 0.04,
      envMapIntensity: 0.34,
    });

    _registerSyncMat(steelMat, 0.85);
    _registerSyncMat(faceMat, 0.92);
    _registerSyncMat(woodMat, 0.42);
    _registerSyncMat(gripMat, 0.30);
    _registerSyncMat(bandMat, 0.34);

    return { steelMat, faceMat, woodMat, gripMat, bandMat };
  }

  function _tagVM(mesh) {
    mesh.layers.set(1);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  }

  // ============================================================
  // Build ~1.0 m weathered industrial sledgehammer mesh with
  // explicit `gripRight` & `gripLeft` marker points on the shaft.
  // ============================================================
  function buildModel() {
    if (_root) return _root;
    const mats = _buildMaterials();
    const root = new THREE.Group();
    root.name = 'sledgehammerRoot';
    root.rotation.order = 'YXZ';
    root.scale.set(BASE_SCALE, BASE_SCALE, BASE_SCALE);
    root.position.set(POSE_IDLE.px, POSE_IDLE.py, POSE_IDLE.pz);
    root.rotation.set(POSE_IDLE.rx, POSE_IDLE.ry, POSE_IDLE.rz);
    root.visible = false;

    // 1) Tapered hickory/fiberglass shaft (~0.90 m long, oval cross-section)
    const shaftGeo = new THREE.CylinderGeometry(0.0195, 0.0165, 0.90, 12, 1);
    const shaft = _tagVM(new THREE.Mesh(shaftGeo, mats.woodMat));
    shaft.name = 'sledgeShaft';
    shaft.scale.set(0.84, 1.0, 1.12);
    shaft.position.set(0, -0.10, 0);
    root.add(shaft);

    // 2) Matte ribbed black rubber grip wrap at bottom (~0.28 m)
    const gripGeo = new THREE.CylinderGeometry(0.0190, 0.0205, 0.28, 12, 1);
    const grip = _tagVM(new THREE.Mesh(gripGeo, mats.gripMat));
    grip.name = 'sledgeGrip';
    grip.scale.set(0.88, 1.0, 1.15);
    grip.position.set(0, -0.41, 0);
    root.add(grip);

    // Flared rubber butt cap
    const buttGeo = new THREE.CylinderGeometry(0.0215, 0.0245, 0.028, 12);
    const butt = _tagVM(new THREE.Mesh(buttGeo, mats.gripMat));
    butt.scale.set(0.90, 1.0, 1.16);
    butt.position.set(0, -0.555, 0);
    root.add(butt);

    // Faded industrial caution band near upper choke grip
    const bandGeo = new THREE.CylinderGeometry(0.0202, 0.0199, 0.024, 12);
    const band = _tagVM(new THREE.Mesh(bandGeo, mats.bandMat));
    band.scale.set(0.85, 1.0, 1.13);
    band.position.set(0, 0.145, 0);
    root.add(band);

    // 3) Protective dark overstrike collar right below the forged head
    const collarGeo = new THREE.CylinderGeometry(0.0265, 0.0215, 0.085, 10);
    const collar = _tagVM(new THREE.Mesh(collarGeo, mats.gripMat));
    collar.name = 'sledgeOverstrikeCollar';
    collar.scale.set(0.88, 1.0, 1.24);
    collar.position.set(0, 0.265, 0);
    root.add(collar);

    // 4) Forged octagonal steel head assembly (~0.21 m long, ~0.095 m tall)
    const headGrp = new THREE.Group();
    headGrp.name = 'sledgeHead';
    headGrp.position.set(0, 0.345, 0);
    root.add(headGrp);
    _headGroup = headGrp;

    const headLen = 0.160;
    const headR = 0.048;
    const bodyGeo = new THREE.CylinderGeometry(headR, headR, headLen, 8);
    bodyGeo.rotateX(Math.PI * 0.5);
    bodyGeo.rotateZ(Math.PI / 8);
    const headBody = _tagVM(new THREE.Mesh(bodyGeo, mats.steelMat));
    headBody.name = 'sledgeHeadCore';
    headGrp.add(headBody);

    const waistGeo = new THREE.CylinderGeometry(headR * 0.93, headR * 0.93, 0.068, 8);
    waistGeo.rotateX(Math.PI * 0.5);
    waistGeo.rotateZ(Math.PI / 8);
    headGrp.add(_tagVM(new THREE.Mesh(waistGeo, mats.steelMat)));

    const bevelGeo = new THREE.CylinderGeometry(headR * 0.84, headR * 0.99, 0.022, 8);
    bevelGeo.rotateX(Math.PI * 0.5);
    bevelGeo.rotateZ(Math.PI / 8);
    const faceGeo = new THREE.CylinderGeometry(headR * 0.78, headR * 0.84, 0.008, 8);
    faceGeo.rotateX(Math.PI * 0.5);
    faceGeo.rotateZ(Math.PI / 8);

    for (let dir = -1; dir <= 1; dir += 2) {
      const bv = _tagVM(new THREE.Mesh(bevelGeo, mats.steelMat));
      bv.position.z = dir * (headLen * 0.5 + 0.011);
      if (dir < 0) bv.rotation.y = Math.PI;
      headGrp.add(bv);

      const fc = _tagVM(new THREE.Mesh(faceGeo, mats.faceMat));
      fc.position.z = dir * (headLen * 0.5 + 0.026);
      if (dir < 0) fc.rotation.y = Math.PI;
      headGrp.add(fc);
    }

    const eyeGeo = new THREE.CylinderGeometry(0.017, 0.019, 0.012, 10);
    const eye = _tagVM(new THREE.Mesh(eyeGeo, mats.steelMat));
    eye.scale.set(0.84, 1.0, 1.24);
    eye.position.set(0, headR * 0.90 + 0.002, 0);
    headGrp.add(eye);

    const wedgeGeo = new THREE.BoxGeometry(0.010, 0.006, 0.032);
    const wedge = _tagVM(new THREE.Mesh(wedgeGeo, mats.woodMat));
    wedge.position.set(0, headR * 0.90 + 0.007, 0);
    headGrp.add(wedge);

    // 5) Explicit two-handed grip anchor markers on the shaft
    //    HandPoses locks right palm pocket -> gripRight, left palm pocket -> gripLeft.
    const gripRight = new THREE.Object3D();
    gripRight.name = 'sledgeGripRight';
    gripRight.position.set(0, 0.055, 0);
    root.add(gripRight);
    _gripRightMarker = gripRight;

    const gripLeft = new THREE.Object3D();
    gripLeft.name = 'sledgeGripLeft';
    gripLeft.position.set(0, -0.255, 0);
    root.add(gripLeft);
    _gripLeftMarker = gripLeft;

    _root = root;
    _initDustRings();
    return root;
  }

  // ============================================================
  // Subtle reusable radial dust ring at exact world hit point
  // ============================================================
  function _getDustRingTex() {
    if (_dustRingTex) return _dustRingTex;
    const sz = 128;
    const c = document.createElement('canvas');
    c.width = c.height = sz;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(sz / 2, sz / 2, sz * 0.16, sz / 2, sz / 2, sz * 0.50);
    g.addColorStop(0.00, 'rgba(218,210,196,0.0)');
    g.addColorStop(0.45, 'rgba(218,210,196,0.34)');
    g.addColorStop(0.72, 'rgba(206,198,184,0.52)');
    g.addColorStop(0.90, 'rgba(190,182,168,0.14)');
    g.addColorStop(1.00, 'rgba(180,172,160,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, sz, sz);
    const tex = new THREE.CanvasTexture(c);
    _dustRingTex = tex;
    return tex;
  }

  function _initDustRings() {
    if (_dustRings.length || typeof scene === 'undefined' || !scene) return;
    _dustRingGeo = new THREE.PlaneGeometry(1, 1);
    const tex = _getDustRingTex();
    for (let i = 0; i < DUST_RING_POOL; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(_dustRingGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 4;
      scene.add(mesh);
      _dustRings.push({ mesh, mat, active: false, age: 0, dur: 0.38, maxScale: 1.2 });
    }
  }

  function _spawnDustRing(pt, normal, isOverhead) {
    if (!_dustRings.length) _initDustRings();
    if (!_dustRings.length) return;
    let slot = _dustRings[0];
    for (let i = 0; i < _dustRings.length; i++) {
      if (!_dustRings[i].active) { slot = _dustRings[i]; break; }
      if (_dustRings[i].age > slot.age) slot = _dustRings[i];
    }
    slot.active = true;
    slot.age = 0;
    slot.dur = isOverhead ? 0.44 : 0.36;
    slot.maxScale = isOverhead ? 1.55 : 1.15;
    _tmpV.copy(normal || _tmpUp).normalize();
    slot.mesh.position.copy(pt).addScaledVector(_tmpV, 0.035);
    _tmpQuat.setFromUnitVectors(_tmpUp.set(0, 0, 1), _tmpV);
    _tmpUp.set(0, 1, 0);
    slot.mesh.quaternion.copy(_tmpQuat);
    slot.mesh.scale.set(0.18, 0.18, 1);
    slot.mat.opacity = 0.56;
    slot.mesh.visible = true;
  }

  function _updateDustRings(dt) {
    for (let i = 0; i < _dustRings.length; i++) {
      const r = _dustRings[i];
      if (!r.active) continue;
      r.age += dt;
      const u = r.age / r.dur;
      if (u >= 1) {
        r.active = false;
        r.mesh.visible = false;
        r.mat.opacity = 0;
      } else {
        const ease = 1 - Math.pow(1 - u, 2.2);
        const s = 0.18 + (r.maxScale - 0.18) * ease;
        r.mesh.scale.set(s, s, 1);
        r.mat.opacity = 0.54 * (1 - u) * (1 - u * 0.4);
      }
    }
  }

  // ============================================================
  // Procedural Web Audio synth (reuses audio.js AC & masterGain)
  // ============================================================
  function _getAudioNode() {
    if (typeof muted !== 'undefined' && muted) return null;
    if (typeof AC === 'undefined' || !AC) {
      if (typeof audioInit === 'function') audioInit();
    }
    if (typeof AC === 'undefined' || !AC || AC.state === 'suspended') return null;
    const dst = (typeof masterGain !== 'undefined' && masterGain) ? masterGain : AC.destination;
    return { ac: AC, dst };
  }

  let _noiseBuf = null;
  function _getNoiseBuffer(ac) {
    if (_noiseBuf && _noiseBuf.sampleRate === ac.sampleRate) return _noiseBuf;
    const len = Math.floor(ac.sampleRate * 0.45);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    _noiseBuf = buf;
    return buf;
  }

  function playSwingWhoosh(isOverhead) {
    const a = _getAudioNode();
    if (!a) return;
    const { ac, dst } = a;
    const t0 = ac.currentTime;
    const dur = isOverhead ? 0.28 : 0.21;

    const src = ac.createBufferSource();
    src.buffer = _getNoiseBuffer(ac);
    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = isOverhead ? 1.8 : 2.2;
    bp.frequency.setValueAtTime(isOverhead ? 420 : 380, t0);
    bp.frequency.exponentialRampToValueAtTime(isOverhead ? 120 : 155, t0 + dur);

    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(isOverhead ? 0.24 : 0.18, t0 + dur * 0.42);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(bp); bp.connect(g); g.connect(dst);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
    src.onended = () => { src.disconnect(); bp.disconnect(); g.disconnect(); };
  }

  function playConcreteThud(isOverhead) {
    const a = _getAudioNode();
    if (!a) return;
    const { ac, dst } = a;
    const t0 = ac.currentTime;
    const vol = isOverhead ? 0.68 : 0.50;

    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isOverhead ? 118 : 132, t0);
    osc.frequency.exponentialRampToValueAtTime(32, t0 + (isOverhead ? 0.26 : 0.19));

    const og = ac.createGain();
    og.gain.setValueAtTime(vol, t0);
    og.gain.exponentialRampToValueAtTime(0.0001, t0 + (isOverhead ? 0.28 : 0.21));
    osc.connect(og); og.connect(dst);
    osc.start(t0);
    osc.stop(t0 + 0.30);
    osc.onended = () => { osc.disconnect(); og.disconnect(); };

    const nSrc = ac.createBufferSource();
    nSrc.buffer = _getNoiseBuffer(ac);
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(isOverhead ? 1100 : 920, t0);
    lp.frequency.exponentialRampToValueAtTime(175, t0 + 0.11);

    const ng = ac.createGain();
    ng.gain.setValueAtTime(vol * 0.65, t0);
    ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);
    nSrc.connect(lp); lp.connect(ng); ng.connect(dst);
    nSrc.start(t0);
    nSrc.stop(t0 + 0.15);
    nSrc.onended = () => { nSrc.disconnect(); lp.disconnect(); ng.disconnect(); };
  }

  function playConcreteCrunch(isOverhead) {
    const a = _getAudioNode();
    if (!a) return;
    const { ac, dst } = a;
    const t0 = ac.currentTime;
    const vol = isOverhead ? 0.80 : 0.64;

    // Deep sub-bass structural break punch (95 Hz -> 26 Hz)
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isOverhead ? 92 : 98, t0);
    osc.frequency.exponentialRampToValueAtTime(26, t0 + (isOverhead ? 0.34 : 0.28));

    const og = ac.createGain();
    og.gain.setValueAtTime(vol, t0);
    og.gain.exponentialRampToValueAtTime(0.0001, t0 + (isOverhead ? 0.36 : 0.30));
    osc.connect(og); og.connect(dst);
    osc.start(t0);
    osc.stop(t0 + 0.38);
    osc.onended = () => { osc.disconnect(); og.disconnect(); };

    // Mid-low masonry crumble noise burst
    const nSrc = ac.createBufferSource();
    nSrc.buffer = _getNoiseBuffer(ac);
    const bp = ac.createBiquadFilter();
    bp.type = 'lowpass';
    bp.frequency.setValueAtTime(isOverhead ? 1450 : 1280, t0);
    bp.frequency.exponentialRampToValueAtTime(140, t0 + 0.28);

    const ng = ac.createGain();
    ng.gain.setValueAtTime(vol * 0.78, t0);
    ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.32);
    nSrc.connect(bp); bp.connect(ng); ng.connect(dst);
    nSrc.start(t0);
    nSrc.stop(t0 + 0.34);
    nSrc.onended = () => { nSrc.disconnect(); bp.disconnect(); ng.disconnect(); };
  }

  function playMetalClang(isOverhead) {
    const a = _getAudioNode();
    if (!a) return;
    const { ac, dst } = a;
    const t0 = ac.currentTime;
    const vol = isOverhead ? 0.38 : 0.28;
    const freqs = isOverhead ? [380, 684, 1142] : [432, 738, 1210];

    for (let i = 0; i < freqs.length; i++) {
      const osc = ac.createOscillator();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freqs[i], t0);
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.96, t0 + 0.30);
      const g = ac.createGain();
      const peak = vol / (i + 1.0);
      g.gain.setValueAtTime(peak, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + (0.28 - i * 0.04));
      osc.connect(g); g.connect(dst);
      osc.start(t0);
      osc.stop(t0 + 0.32);
      osc.onended = () => { osc.disconnect(); g.disconnect(); };
    }
  }

  // ============================================================
  // Pinpoint melee raycast & swept arc check (reach = 2.15 m)
  // ============================================================
  function _raycastDir(origin, dir, maxRange) {
    _rayOrigin.copy(origin);
    _rayDir.copy(dir);
    let bestD = maxRange;
    let found = false;
    _hitResult.kind = 'none';
    _hitResult.rec = null;
    _hitResult.prop = null;
    _hitResult.enemy = null;
    _hitResult.car = null;

    if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' &&
        STRUCTURAL_ASSEMBLIES &&
        typeof STRUCTURAL_ASSEMBLIES.raycastComponents === 'function') {
      const sh = STRUCTURAL_ASSEMBLIES.raycastComponents(_rayOrigin, _rayDir, bestD);
      if (sh && sh.dist <= bestD && sh.rec) {
        bestD = sh.dist;
        found = true;
        _hitResult.kind = 'struct';
        _hitResult.dist = sh.dist;
        _hitResult.rec = sh.rec;
        _hitResult.point.copy(sh.point);
        if (sh.normal) _hitResult.normal.copy(sh.normal);
        else _hitResult.normal.copy(_rayDir).negate();
      }
    }

    if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e || e.dead || !e.body) continue;
        const bp = e.body.position;
        const ex = bp.x - _rayOrigin.x;
        const ey = (bp.y + 0.15) - _rayOrigin.y;
        const ez = bp.z - _rayOrigin.z;
        const proj = ex * _rayDir.x + ey * _rayDir.y + ez * _rayDir.z;
        if (proj < 0.25 || proj > bestD) continue;
        const dx = ex - _rayDir.x * proj;
        const dy = (ey - _rayDir.y * proj) * 0.58;
        const dz = ez - _rayDir.z * proj;
        const rad = (e.radius || 0.55) * 1.18;
        if (dx * dx + dy * dy + dz * dz <= rad * rad) {
          bestD = proj;
          found = true;
          _hitResult.kind = 'enemy';
          _hitResult.dist = proj;
          _hitResult.enemy = e;
          _hitResult.point.copy(_rayOrigin).addScaledVector(_rayDir, proj);
          _hitResult.normal.copy(_rayDir).negate();
        }
      }
    }

    if (typeof cars !== 'undefined' && Array.isArray(cars)) {
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!car || car.dead || !car.body) continue;
        const bp = car.body.position;
        const cx = bp.x - _rayOrigin.x, cy = bp.y - _rayOrigin.y, cz = bp.z - _rayOrigin.z;
        const proj = cx * _rayDir.x + cy * _rayDir.y + cz * _rayDir.z;
        if (proj < 0.35 || proj > bestD) continue;
        const dx = cx - _rayDir.x * proj, dy = cy - _rayDir.y * proj, dz = cz - _rayDir.z * proj;
        const rad = 2.15;
        if (dx * dx + dy * dy + dz * dz <= rad * rad) {
          bestD = proj;
          found = true;
          _hitResult.kind = 'car';
          _hitResult.dist = proj;
          _hitResult.car = car;
          _hitResult.point.copy(_rayOrigin).addScaledVector(_rayDir, proj);
          _hitResult.normal.copy(_rayDir).negate();
        }
      }
    }

    if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
      for (let i = 0; i < propBodies.length; i++) {
        const p = propBodies[i];
        if (!p || p.dead || !p.body || p.body.mass <= 0) continue;
        const bp = p.body.position;
        const px = bp.x - _rayOrigin.x, py = bp.y - _rayOrigin.y, pz = bp.z - _rayOrigin.z;
        const proj = px * _rayDir.x + py * _rayDir.y + pz * _rayDir.z;
        if (proj < 0.25 || proj > bestD) continue;
        const dx = px - _rayDir.x * proj, dy = py - _rayDir.y * proj, dz = pz - _rayDir.z * proj;
        const rad = Math.max(0.45, (p.radius || 0.55) * 1.15);
        if (dx * dx + dy * dy + dz * dz <= rad * rad) {
          bestD = proj;
          found = true;
          _hitResult.kind = 'prop';
          _hitResult.dist = proj;
          _hitResult.prop = p;
          _hitResult.point.copy(_rayOrigin).addScaledVector(_rayDir, proj);
          _hitResult.normal.copy(_rayDir).negate();
        }
      }
    }

    if (!found && typeof surfaceHeightAt === 'function') {
      for (let t = 0.5; t <= bestD; t += 0.22) {
        const sx = _rayOrigin.x + _rayDir.x * t;
        const sy = _rayOrigin.y + _rayDir.y * t;
        const sz = _rayOrigin.z + _rayDir.z * t;
        const groundY = surfaceHeightAt(sx, sz);
        if (sy <= groundY + 0.04) {
          found = true;
          _hitResult.kind = 'ground';
          _hitResult.dist = t;
          _hitResult.point.set(sx, groundY + 0.02, sz);
          _hitResult.normal.set(0, 1, 0);
          break;
        }
      }
    }

    return found ? _hitResult : null;
  }

  function _raycastTarget(maxRange) {
    if (typeof camera === 'undefined' || !camera) return null;
    camera.getWorldPosition(_rayOrigin);
    camera.getWorldDirection(_baseDir);
    return _raycastDir(_rayOrigin, _baseDir, maxRange);
  }

  // Swept arc raycast during the active forward strike window (up to 3 rays, zero alloc).
  function _sweptArcRaycast(mode, prevU, curU) {
    if (typeof camera === 'undefined' || !camera) return null;
    camera.getWorldPosition(_rayOrigin);
    camera.getWorldDirection(_baseDir);
    _camRight.set(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
    _camUp.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

    const isOverhead = mode === 'overhead';
    const winStart = 0.54;
    const winEnd   = 0.66;
    const winSpan  = Math.max(0.01, winEnd - winStart);

    // Always test exact center crosshair ray first (or at arc sample ends).
    const u0 = Math.max(winStart, Math.min(winEnd, prevU));
    const u1 = Math.max(winStart, Math.min(winEnd, curU));
    const uMid = (u0 + u1) * 0.5;

    for (let s = 0; s < 3; s++) {
      const sampleU = s === 0 ? u1 : (s === 1 ? uMid : u0);
      const frac = Math.max(0, Math.min(1, (sampleU - winStart) / winSpan));
      const arcOff = (1 - frac) * 0.10; // sweeps +0.10 rad -> 0.0 rad toward crosshair
      if (isOverhead) {
        _sweepDir.copy(_baseDir).addScaledVector(_camUp, arcOff).normalize();
      } else {
        _sweepDir.copy(_baseDir).addScaledVector(_camRight, arcOff).normalize();
      }
      const hit = _raycastDir(_rayOrigin, _sweepDir, REACH);
      if (hit) return hit;
    }
    return null;
  }

  function _getPitchTilt() {
    if (typeof player === 'undefined' || !player || !Number.isFinite(player.pitch)) return 0;
    return Math.max(-0.85, Math.min(0.85, player.pitch));
  }

  function _applyPitchOffset(dst, src, pitchVal, weight) {
    dst.px = src.px;
    dst.py = src.py + pitchVal * 0.16 * weight;
    dst.pz = src.pz;
    dst.rx = src.rx + pitchVal * 0.32 * weight;
    dst.ry = src.ry;
    dst.rz = src.rz;
  }

  function _copyPose(dst, src) {
    dst.px = src.px; dst.py = src.py; dst.pz = src.pz;
    dst.rx = src.rx; dst.ry = src.ry; dst.rz = src.rz;
  }

  function _lerpPose(dst, a, b, t) {
    dst.px = a.px + (b.px - a.px) * t;
    dst.py = a.py + (b.py - a.py) * t;
    dst.pz = a.pz + (b.pz - a.pz) * t;
    dst.rx = a.rx + (b.rx - a.rx) * t;
    dst.ry = a.ry + (b.ry - a.ry) * t;
    dst.rz = a.rz + (b.rz - a.rz) * t;
  }

  function _applyImpactAndEnterPost(hit, mode) {
    const spec = SWING_SPECS[mode] || SWING_SPECS.horizontal;
    const isOverhead = mode === 'overhead';
    _hitDone = true;
    _hitFlash = 1.0;

    let didBreak = false;

    if (hit.kind === 'struct' && hit.rec) {
      const comp = hit.rec;
      const isProtected = !!(comp.storyProtected || (comp.assembly && comp.assembly.storyProtected));
      const wasBroken = comp.state === 'broken';
      let res = null;
      if (!isProtected && typeof STRUCTURAL_ASSEMBLIES.applyImpactToComponent === 'function') {
        res = STRUCTURAL_ASSEMBLIES.applyImpactToComponent(
          comp, spec.impactSpeed, spec.impactMass, hit.point, _rayDir,
          { isTkThrown: true, hitNormal: hit.normal, source: 'sledge', isOverhead }
        );
      }
      didBreak = !wasBroken && (comp.state === 'broken' || comp.state === 'dynamic' ||
        !!(res && (res.shattered || res.detached || res.localizedBreak)));
      if (typeof fxImpact === 'function') fxImpact(hit.point.x, hit.point.y, hit.point.z, spec.dust * (didBreak ? 30 : 22));
      _spawnDustRing(hit.point, hit.normal, isOverhead);
      if (typeof uiHitMarker === 'function') uiHitMarker(false);
      if (didBreak) playConcreteCrunch(isOverhead);
      else playConcreteThud(isOverhead);
    } else if (hit.kind === 'prop' && hit.prop && hit.prop.body) {
      const b = hit.prop.body;
      b.wakeUp();
      const dv = spec.propDv / Math.max(0.5, Math.pow((b.mass || 10) / 12, 0.55));
      b.velocity.x += _rayDir.x * dv;
      b.velocity.y += (_rayDir.y * dv) + (isOverhead ? -2.2 : 1.6);
      b.velocity.z += _rayDir.z * dv;
      b.angularVelocity.x += (Math.random() - 0.5) * 6.5;
      b.angularVelocity.y += (Math.random() - 0.5) * 6.5;
      b.angularVelocity.z += (Math.random() - 0.5) * 6.5;
      didBreak = (b.mass || 10) <= 55;
      const isMetal = /metal|iron|steel|barrel|can/i.test(hit.prop.type || '');
      if (isMetal) {
        if (typeof fxSparks === 'function') fxSparks(hit.point.x, hit.point.y, hit.point.z);
        playMetalClang(isOverhead);
      } else {
        if (typeof fxImpact === 'function') fxImpact(hit.point.x, hit.point.y, hit.point.z, spec.dust * (didBreak ? 22 : 15));
        _spawnDustRing(hit.point, hit.normal, isOverhead);
        if (didBreak) playConcreteCrunch(isOverhead);
        else playConcreteThud(isOverhead);
      }
      if (typeof uiHitMarker === 'function') uiHitMarker(false);
    } else if (hit.kind === 'enemy' && hit.enemy) {
      const e = hit.enemy;
      let killed = false;
      if (typeof damageEnemy === 'function') {
        damageEnemy(e, spec.enemyDmg, hit.point, _rayDir);
        killed = !!e.dead;
      }
      if (typeof enemyPush === 'function' && !e.dead) {
        const pushSp = isOverhead ? 9.5 : 13.5;
        enemyPush(e, _rayDir.x * pushSp, isOverhead ? 1.8 : 4.2, _rayDir.z * pushSp, 0, hit.point);
      }
      didBreak = killed;
      if (typeof fxImpact === 'function') fxImpact(hit.point.x, hit.point.y, hit.point.z, killed ? 24 : 16);
      _spawnDustRing(hit.point, hit.normal, isOverhead);
      if (typeof uiHitMarker === 'function') uiHitMarker(killed);
      if (killed) playConcreteCrunch(isOverhead);
      else playConcreteThud(isOverhead);
    } else if (hit.kind === 'car' && hit.car) {
      const car = hit.car;
      if (typeof damageCar === 'function') damageCar(car, spec.carDmg, hit.point);
      if (car.body) {
        car.body.wakeUp();
        const cdv = isOverhead ? 6.5 : 4.8;
        car.body.velocity.x += _rayDir.x * cdv;
        car.body.velocity.y += isOverhead ? -1.4 : 1.0;
        car.body.velocity.z += _rayDir.z * cdv;
      }
      didBreak = false;
      if (typeof fxSparks === 'function') fxSparks(hit.point.x, hit.point.y, hit.point.z);
      _spawnDustRing(hit.point, hit.normal, isOverhead);
      if (typeof uiHitMarker === 'function') uiHitMarker(false);
      playMetalClang(isOverhead);
    } else if (hit.kind === 'ground') {
      didBreak = false;
      if (typeof fxImpact === 'function') fxImpact(hit.point.x, hit.point.y, hit.point.z, spec.dust * 18);
      _spawnDustRing(hit.point, hit.normal, isOverhead);
      playConcreteThud(isOverhead);
    }

    const shakeAmt = didBreak ? spec.shakeBreak : spec.shakeIntact;
    const stopDur = didBreak ? spec.hitstopBreak : spec.hitstopIntact;

    // Directional camera punch along swing direction
    if (typeof shakeCamera === 'function') {
      const sideSign = isOverhead ? 0 : -1;
      const rightX = -_rayDir.z * sideSign;
      const rightZ =  _rayDir.x * sideSign;
      const fwdMul = didBreak ? (isOverhead ? 0.32 : 0.24) : (isOverhead ? 0.22 : 0.14);
      const sideMul = didBreak ? 0.24 : 0.15;
      shakeCamera(shakeAmt, _rayDir.x * fwdMul + rightX * sideMul, _rayDir.z * fwdMul + rightZ * sideMul);
    }
    if (typeof triggerHitStop === 'function') {
      triggerHitStop(stopDur);
    }

    // Split post-impact curve: Break-through smash vs. Intact crisp rebound
    _hitStrength = didBreak ? 0.35 : 1.0;
    _hitstopDur = stopDur;
    _copyPose(_impactPose, _curPose);
    const distBias = Math.max(-0.06, Math.min(0.05, (1.35 - hit.dist) * 0.04));
    _impactPose.pz -= 0.03 + distBias;

    if (didBreak) {
      _nextAfterHitstop = 'smashthrough';
    } else {
      _nextAfterHitstop = 'rebound';
      if (isOverhead) {
        _reboundPose.px = _impactPose.px + 0.03;
        _reboundPose.py = _impactPose.py + 0.20;
        _reboundPose.pz = _impactPose.pz + 0.22;
        _reboundPose.rx = _impactPose.rx + 0.72;
        _reboundPose.ry = _impactPose.ry - 0.04;
        _reboundPose.rz = _impactPose.rz - 0.10;
      } else {
        _reboundPose.px = _impactPose.px + 0.24;
        _reboundPose.py = _impactPose.py + 0.07;
        _reboundPose.pz = _impactPose.pz + 0.18;
        _reboundPose.rx = _impactPose.rx + 0.18;
        _reboundPose.ry = _impactPose.ry - 0.68;
        _reboundPose.rz = _impactPose.rz - 0.84;
      }
    }

    // Interrupt swing immediately into hitstop
    _phase = 'hitstop';
    _phaseT = 0;
  }

  // ============================================================
  // Lifecycle & state machine
  // ============================================================
  function equip(on) {
    _equipped = !!on;
    if (!_equipped) {
      _phase = 'idle';
      _phaseT = 0;
      _hitDone = false;
      _gripRightY = GRIP_R_HIGH;
      _axialTwist = 0;
      _inRange = false;
      if (_lastUiRange !== false && typeof uiSetSledgeRange === 'function') {
        _lastUiRange = false;
        uiSetSledgeRange(false);
      }
    }
  }

  function isEquipped() {
    return _equipped;
  }

  function startSwing(mode) {
    if (!_equipped || _phase !== 'idle' || _cooldown > 0) return false;
    _swingMode = (mode === 'overhead') ? 'overhead' : 'horizontal';
    _phase = 'windup';
    _phaseT = 0;
    _hitDone = false;
    _prevSweepU = 0;
    _gripRightFromY = _gripRightY;
    _axialTwistFrom = _axialTwist;
    _copyPose(_fromPose, _curPose);
    return true;
  }

  function _updateGripMarkers() {
    if (!_root || !_gripRightMarker || !_gripLeftMarker) return;
    // Dynamically slide gripRight along shaft (high leverage -> choked down near butt)
    _gripRightMarker.position.y = _gripRightY;
    // Update local matrix of _root relative to vmActionRoot (its direct parent)
    _root.updateMatrix();
    _gripRightMarker.updateMatrix();
    _gripLeftMarker.updateMatrix();

    _gripRightLocal.copy(_gripRightMarker.position).applyMatrix4(_root.matrix);
    _gripLeftLocal.copy(_gripLeftMarker.position).applyMatrix4(_root.matrix);

    // Shaft unit vector pointing from gripLeft -> gripRight -> head
    _shaftDirLocal.subVectors(_gripRightLocal, _gripLeftLocal).normalize();

    // Head striking face forward axis (local +Z of _root)
    _headDirLocal.set(0, 0, 1).applyQuaternion(_root.quaternion).normalize();
  }

  function update(dt, time, equipW) {
    const h = Math.min(Math.max(dt || 0.016, 0.001), 0.05);
    const ew = Math.max(0, Math.min(1, equipW || 0));
    const tSec = time || 0;

    _updateDustRings(h);

    if (_cooldown > 0) _cooldown = Math.max(0, _cooldown - h);
    if (_hitFlash > 0) _hitFlash = Math.max(0, _hitFlash - h * 7.5);

    if (_root) {
      _root.visible = ew > 0.03;
    }

    const spec = SWING_SPECS[_swingMode] || SWING_SPECS.horizontal;
    const isOverhead = _swingMode === 'overhead';
    const windPose   = isOverhead ? POSE_O_WIND   : POSE_H_WIND;
    const impactPose = isOverhead ? POSE_O_IMPACT : POSE_H_IMPACT;
    const followPose = isOverhead ? POSE_O_FOLLOW : POSE_H_FOLLOW;
    const pitchVal = _getPitchTilt();

    let swingU = 0;
    let tgtFwd = 0, tgtDip = 0, tgtPitch = 0, tgtRoll = 0;
    // Both LMB and RMB now keep octagonal striking face (-Z) aimed straight into the target normal.
    const targetTwistLmb = 0.0;

    if (_phase === 'idle') {
      const swayX = Math.sin(tSec * 1.15) * 0.005;
      const swayY = Math.sin(tSec * 1.85) * 0.007;
      const swayR = Math.cos(tSec * 1.35) * 0.012;
      _curPose.px = POSE_IDLE.px + swayX;
      _curPose.py = POSE_IDLE.py + swayY;
      _curPose.pz = POSE_IDLE.pz;
      _curPose.rx = POSE_IDLE.rx + swayR;
      _curPose.ry = POSE_IDLE.ry + swayX * 1.5;
      _curPose.rz = POSE_IDLE.rz + swayR * 0.6;
      _gripRightY += (GRIP_R_HIGH - _gripRightY) * Math.min(1, h * 14);
      _axialTwist += (0 - _axialTwist) * Math.min(1, h * 14);
    } else if (_phase === 'windup') {
      // Heavy upward lift fighting gravity (easeOutCubic slows near top)
      _phaseT += h;
      const u = Math.min(1, _phaseT / spec.windDur);
      const lift = 1 - Math.pow(1 - u, 3);
      _lerpPose(_curPose, _fromPose, windPose, lift);
      _gripRightY = _gripRightFromY + (GRIP_R_HIGH - _gripRightFromY) * lift;
      _axialTwist = _axialTwistFrom + (targetTwistLmb - _axialTwistFrom) * lift;
      swingU = u * 0.42;
      tgtFwd = -0.035 * lift;
      tgtDip = 0.010 * lift;
      tgtPitch = 0.010 * lift;
      tgtRoll = isOverhead ? 0 : -0.012 * lift;
      if (u >= 1) {
        _phase = 'apex';
        _phaseT = 0;
      }
    } else if (_phase === 'apex') {
      // Brief 50-70 ms near-stall at peak height where momentum turns over
      _phaseT += h;
      const u = Math.min(1, _phaseT / spec.apexDur);
      const stallDrift = Math.sin(u * Math.PI) * 0.008;
      _curPose.px = windPose.px;
      _curPose.py = windPose.py + stallDrift;
      _curPose.pz = windPose.pz;
      _curPose.rx = windPose.rx + stallDrift * 1.2;
      _curPose.ry = windPose.ry;
      _curPose.rz = windPose.rz;
      // Right hand begins releasing slightly as gravity takes over
      _gripRightY = GRIP_R_HIGH + (0.045 - GRIP_R_HIGH) * u;
      _axialTwist = targetTwistLmb;
      swingU = 0.42 + u * 0.08;
      tgtFwd = -0.035;
      tgtDip = 0.010;
      tgtPitch = 0.010;
      tgtRoll = isOverhead ? 0 : -0.012;
      if (u >= 1) {
        _phase = 'strike';
        _phaseT = 0;
        _prevSweepU = 0.50;
        playSwingWhoosh(isOverhead);
      }
    } else if (_phase === 'strike') {
      // Violent gravity whip into impact (easeInQuart)
      _phaseT += h;
      const u = Math.min(1, _phaseT / spec.strikeDur);
      const whip = u * u * u * u;
      _applyPitchOffset(_pitchedTarget, impactPose, pitchVal, 1.0);
      _lerpPose(_curPose, windPose, _pitchedTarget, whip);
      // Slide right hand rapidly down the shaft toward gripLeft for a real pendulum arc
      const slideU = Math.min(1, u * 1.12);
      _gripRightY = 0.045 + (GRIP_R_LOW - 0.045) * (slideU * slideU);
      _axialTwist = targetTwistLmb;

      const totalU = 0.50 + u * 0.14;
      swingU = totalU;
      tgtFwd = 0.13 * whip;
      tgtDip = -0.026 * whip;
      tgtPitch = (isOverhead ? -0.022 : -0.011) * whip;
      tgtRoll = isOverhead ? 0 : 0.016 * whip;

      // Swept arc contact check strictly gated to the gravity snap window (t: 0.54 -> 0.66)
      if (!_hitDone && totalU >= 0.54 && totalU <= 0.66) {
        const hit = _sweptArcRaycast(_swingMode, _prevSweepU, totalU);
        if (hit) {
          _applyImpactAndEnterPost(hit, _swingMode);
        }
      }
      _prevSweepU = totalU;

      if (_phase === 'strike' && u >= 1) {
        _phase = 'followthrough';
        _phaseT = 0;
      }
    } else if (_phase === 'followthrough') {
      _phaseT += h;
      const u = Math.min(1, _phaseT / spec.followDur);
      const ease = 1 - Math.pow(1 - u, 2.4);
      _applyPitchOffset(_pitchedTarget, impactPose, pitchVal, 1.0);
      _applyPitchOffset(_fromPose, followPose, pitchVal, 0.8);
      _lerpPose(_curPose, _pitchedTarget, _fromPose, ease);
      _gripRightY = GRIP_R_LOW;
      _axialTwist = targetTwistLmb;
      swingU = 0.64 + u * 0.16;
      tgtFwd = 0.10 * (1 - ease);
      tgtDip = -0.018 * (1 - ease);
      if (u >= 1) {
        _copyPose(_fromPose, _curPose);
        _gripRightFromY = _gripRightY;
        _axialTwistFrom = _axialTwist;
        _phase = 'recover';
        _phaseT = 0;
      }
    } else if (_phase === 'hitstop') {
      _phaseT += h;
      const u = Math.min(1, _phaseT / Math.max(0.01, _hitstopDur));
      const vib = Math.sin(tSec * 140) * 0.004 * _hitStrength;
      _curPose.px = _impactPose.px + vib;
      _curPose.py = _impactPose.py + vib;
      _curPose.pz = _impactPose.pz;
      _curPose.rx = _impactPose.rx;
      _curPose.ry = _impactPose.ry;
      _curPose.rz = _impactPose.rz;
      _gripRightY = GRIP_R_LOW;
      _axialTwist = targetTwistLmb;
      swingU = 0.64;
      tgtFwd = _nextAfterHitstop === 'smashthrough' ? 0.13 : 0.09;
      tgtDip = _nextAfterHitstop === 'smashthrough' ? -0.026 : -0.018;
      if (u >= 1) {
        _phase = _nextAfterHitstop;
        _phaseT = 0;
      }
    } else if (_phase === 'smashthrough') {
      _phaseT += h;
      const u = Math.min(1, _phaseT / spec.smashDur);
      // Weighty, slightly slowed crush-through with NO rubbery bounce
      const ease = 1 - Math.pow(1 - u, 1.85);
      _applyPitchOffset(_pitchedTarget, followPose, pitchVal, 0.85);
      _lerpPose(_curPose, _impactPose, _pitchedTarget, ease);
      _gripRightY = GRIP_R_LOW;
      _axialTwist = targetTwistLmb;
      swingU = 0.64 + u * 0.18;
      tgtFwd = 0.10 * (1 - u * 0.5);
      tgtDip = -0.020 * (1 - u * 0.5);
      tgtPitch = -0.012 * (1 - u * 0.5);
      tgtRoll = isOverhead ? 0 : 0.018 * (1 - u * 0.4);
      if (u >= 1) {
        _copyPose(_fromPose, _curPose);
        _gripRightFromY = _gripRightY;
        _axialTwistFrom = _axialTwist;
        _phase = 'recover';
        _phaseT = 0;
      }
    } else if (_phase === 'rebound') {
      _phaseT += h;
      const u = Math.min(1, _phaseT / spec.reboundDur);
      // Crisp bounce-back opposite surface normal from exact impact angle
      const ease = 1 - Math.pow(1 - u, 2.8);
      _lerpPose(_curPose, _impactPose, _reboundPose, ease);
      _gripRightY = GRIP_R_LOW;
      _axialTwist = targetTwistLmb;
      swingU = 0.64 + u * 0.16;
      if (u >= 1) {
        _copyPose(_fromPose, _curPose);
        _gripRightFromY = _gripRightY;
        _axialTwistFrom = _axialTwist;
        _phase = 'recover';
        _phaseT = 0;
      }
    } else if (_phase === 'recover') {
      _phaseT += h;
      const u = Math.min(1, _phaseT / spec.recoverDur);
      // Sluggish heavy lift back to idle + slide right hand smoothly back up the shaft
      const ease = u * u * (3 - 2 * u);
      _lerpPose(_curPose, _fromPose, POSE_IDLE, ease);
      _gripRightY = _gripRightFromY + (GRIP_R_HIGH - _gripRightFromY) * ease;
      _axialTwist = _axialTwistFrom * (1 - ease);
      swingU = 0.80 + u * 0.20;
      if (u >= 1) {
        _phase = 'idle';
        _phaseT = 0;
        _gripRightY = GRIP_R_HIGH;
        _axialTwist = 0;
        _cooldown = spec.cooldown;
        swingU = 0;
      }
    }

    // Smoothly damp subtle camera lunge offset (snaps back cleanly during recovery)
    const camRate = 1 - Math.exp(-18 * h);
    _camOff.fwd   += (tgtFwd   - _camOff.fwd)   * camRate;
    _camOff.dip   += (tgtDip   - _camOff.dip)   * camRate;
    _camOff.pitch += (tgtPitch - _camOff.pitch) * camRate;
    _camOff.roll  += (tgtRoll  - _camOff.roll)  * camRate;

    // Apply stow/draw blend + local shaft-axial twist (fixes LMB striking face orientation)
    if (_root) {
      const stow = 1 - ew;
      const sx = _curPose.px + (POSE_STOW.px - _curPose.px) * stow;
      const sy = _curPose.py + (POSE_STOW.py - _curPose.py) * stow;
      const sz = _curPose.pz + (POSE_STOW.pz - _curPose.pz) * stow;
      const srx = _curPose.rx + (POSE_STOW.rx - _curPose.rx) * stow;
      const sry = _curPose.ry + (POSE_STOW.ry - _curPose.ry) * stow;
      const srz = _curPose.rz + (POSE_STOW.rz - _curPose.rz) * stow;
      _root.position.set(sx, sy, sz);
      _root.rotation.set(srx, sry, srz);
      if (Math.abs(_axialTwist * ew) > 0.0005) {
        _twistQuat.setFromAxisAngle(_yAxis, _axialTwist * ew);
        _root.quaternion.multiply(_twistQuat);
      }
      _root.scale.set(BASE_SCALE, BASE_SCALE, BASE_SCALE);
      _updateGripMarkers();
    }

    // Throttled 16 Hz reach check for subtle crosshair range dot/tint shift
    if (_equipped && ew > 0.45) {
      _rangeAccum += h;
      if (_rangeAccum >= 0.062) {
        _rangeAccum = 0;
        const r = _raycastTarget(REACH);
        _inRange = !!(r && (r.kind === 'struct' || r.kind === 'prop' || r.kind === 'enemy' || r.kind === 'car'));
        if (_inRange !== _lastUiRange && typeof uiSetSledgeRange === 'function') {
          _lastUiRange = _inRange;
          uiSetSledgeRange(_inRange);
        }
      }
    } else if (_lastUiRange !== false && typeof uiSetSledgeRange === 'function') {
      _inRange = false;
      _lastUiRange = false;
      uiSetSledgeRange(false);
    }

    _poseSnap.equipped = _equipped;
    _poseSnap.equipW = ew;
    _poseSnap.phase = _phase;
    _poseSnap.swingActive = _phase !== 'idle';
    _poseSnap.swingMode = _swingMode;
    _poseSnap.swingU = swingU;
    _poseSnap.hitFlash = _hitFlash;
    _poseSnap.inRange = _inRange;
  }

  function getPoseState() {
    return _poseSnap;
  }

  function getCameraOffset() {
    return _camOff;
  }

  global.Sledgehammer = {
    buildModel,
    equip,
    isEquipped,
    startSwing,
    update,
    getPoseState,
    getCameraOffset,
    playSwingWhoosh,
    playConcreteThud,
    playConcreteCrunch,
    playMetalClang,
    REACH,
  };
})(typeof window !== 'undefined' ? window : globalThis);
