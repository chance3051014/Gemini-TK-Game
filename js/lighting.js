// ============================================================
// lighting.js — day/night cycle, sky/fog grading, stars, and
// managed point lights (house lanterns, forge, street lamps).
//
// addLamp(parent, ...) parents the light so it dies with its owner:
// house lamps are rebuilt by resetSettlement (non-persistent),
// street lamps live on the scene and survive resets.
// ============================================================

const DAY_LENGTH = 480;   // seconds per full day/night cycle
let cycleT = DAY_LENGTH * 0.32; // start mid-morning
const LAMPS = [];         // {light, base, min, flicker, manual, persistent}
const LAMP_POOL_SIZE = 4; // fixed PointLight pool — constant NUM_POINT_LIGHTS prevents mid-game shader recompiles
const LAMP_POOL = [];
const _lampPos = new THREE.Vector3();
const _topLamps = new Array(LAMP_POOL_SIZE).fill(null);
const _topDist2 = new Float64Array(LAMP_POOL_SIZE);
const _topWx = new Float64Array(LAMP_POOL_SIZE);
const _topWy = new Float64Array(LAMP_POOL_SIZE);
const _topWz = new Float64Array(LAMP_POOL_SIZE);
let stars = null;
let clockEl = null;
const _lcA = new THREE.Color(), _lcB = new THREE.Color(), _lcC = new THREE.Color(), _lcD = new THREE.Color();
let _lastEnvI = -1, _lastEnvMatVer = -1, _lastSyncVer = -1;

// ---------- sky bodies + weather ----------
let sunDisc = null, moonDisc = null, skyDome = null, skyMat = null;
const _skySunDir = new THREE.Vector3(0.4, 0.6, 0.5);
const _shCamFwd = new THREE.Vector3();
const _shSunDir = new THREE.Vector3();
const _shRight = new THREE.Vector3();
const _shUp = new THREE.Vector3();
const _shWorldUp = new THREE.Vector3(0, 1, 0);
const _lcE = new THREE.Color(), _lcF = new THREE.Color();
const clouds = [];        // {sprite, ox, oz, y, speed, scale}
let rainGeo = null, rainMat = null, rainDrops = null, rainLines = null;
const weather = { mode: 'clear', over: 0, rainF: 0, timer: 50 };
const SKY_R = 2900;       // celestial sprite distance (camera far = 4200)

// radial-gradient sprite textures — sun glow, moon disc, cloud puff
function skyTexture(stops) {
  const S = 256, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  for (const [o, c] of stops) g.addColorStop(o, c);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(cv);
  return t;
}
function cloudTexture() {
  const S = 256, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  // multi-toned cumulus puff: cooler base + warm sunlit crown
  const puffs = [
    [0.34, 0.56, 0.22, 'rgba(182,194,210,0.48)'],
    [0.54, 0.58, 0.25, 'rgba(176,188,205,0.52)'],
    [0.68, 0.54, 0.20, 'rgba(186,198,214,0.44)'],
    [0.40, 0.44, 0.21, 'rgba(232,238,246,0.56)'],
    [0.56, 0.41, 0.24, 'rgba(246,249,254,0.62)'],
    [0.48, 0.36, 0.19, 'rgba(255,255,255,0.58)'],
    [0.26, 0.52, 0.16, 'rgba(218,226,238,0.36)'],
    [0.74, 0.49, 0.15, 'rgba(226,234,244,0.34)'],
  ];
  for (const [px, py, pr, col] of puffs) {
    const bx = S * px, by = S * py, br = S * pr;
    const g = ctx.createRadialGradient(bx, by, br * 0.08, bx, by, br);
    g.addColorStop(0, col);
    g.addColorStop(0.62, col.replace(/[\d.]+\)$/, '0.22)'));
    g.addColorStop(1, 'rgba(220,230,242,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
  }
  const t = new THREE.CanvasTexture(cv);
  t.encoding = THREE.sRGBEncoding;
  return t;
}
function makeSkySprite(tex, scale, additive) {
  const m = new THREE.SpriteMaterial({
    map: tex, transparent: true, depthWrite: false, fog: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  const s = new THREE.Sprite(m);
  s.scale.set(scale, scale, 1);
  s.visible = false;
  scene.add(s);
  return s;
}

// image-based ambient — a tiny gradient env (blue sky → warm horizon →
// dark ground) baked through PMREM once. Every MeshStandardMaterial picks
// it up via scene.environment, which is what gives surfaces their soft
// sky-fill and sky-glint specular — the "Source engine" ambient look.
function bakeEnvironment() {
  const envScene = new THREE.Scene();
  const geo = new THREE.SphereGeometry(60, 32, 16);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const top = new THREE.Color(0x6f9cc9), mid = new THREE.Color(0xc4d2e0), bot = new THREE.Color(0x4a4438);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 60;
    if (y > 0) c.copy(mid).lerp(top, Math.min(1, y * 1.5));
    else c.copy(mid).lerp(bot, Math.min(1, -y * 1.6));
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  envScene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  // faint warm "bounce" card low on the horizon — lifts the ambient's
  // ground half so shadows aren't dead black
  const bounce = new THREE.Mesh(new THREE.PlaneGeometry(80, 30),
    new THREE.MeshBasicMaterial({ color: 0x8a7a5c, side: THREE.DoubleSide }));
  bounce.position.set(0, -8, -30);
  bounce.rotation.x = -0.5;
  envScene.add(bounce);
  // subtle warm sun-horizon bounce card opposite ground bounce for key-side IBL warmth
  const sunBounce = new THREE.Mesh(new THREE.PlaneGeometry(55, 22),
    new THREE.MeshBasicMaterial({ color: 0xffdfb8, side: THREE.DoubleSide }));
  sunBounce.position.set(0, 14, 36);
  sunBounce.lookAt(0, 0, 0);
  envScene.add(sunBounce);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0.04).texture;
  pmrem.dispose();
}

function initLighting() {
  bakeEnvironment();
  // procedural atmospheric sky dome — rich zenith-to-horizon Rayleigh gradient,
  // subtle high-altitude cirrus bands, and directional sun-scatter halo
  skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenith:  { value: new THREE.Color(0x2d5e99) },
      uHorizon: { value: new THREE.Color(0xaec4db) },
      uGround:  { value: new THREE.Color(0x4f5a66) },
      uSunCol:  { value: new THREE.Color(0xffe6bd) },
      uSunDir:  { value: _skySunDir.clone() },
      uSunGlow: { value: 0.55 },
      uOver:    { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith, uHorizon, uGround, uSunCol, uSunDir;
      uniform float uSunGlow, uOver;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        float upT = pow(clamp(h, 0.0, 1.0), 0.52);
        vec3 col = h >= 0.0
          ? mix(uHorizon, uZenith, upT)
          : mix(uHorizon, uGround, clamp(-h * 4.5, 0.0, 1.0));
        // subtle warm horizon scattering band near sun azimuth
        float sunCos = max(dot(d, normalize(uSunDir)), 0.0);
        float halo = pow(sunCos, 9.0) * 0.34 + pow(sunCos, 72.0) * 0.42;
        col += uSunCol * halo * uSunGlow * (1.0 - uOver * 0.78) * smoothstep(-0.08, 0.15, h);
        // subtle wispy high-altitude stratus modulation so the upper dome feels alive
        float band = sin(d.x * 9.0 + d.z * 5.0) * sin(d.z * 7.0 - d.x * 4.0);
        float wisp = smoothstep(0.18, 0.85, band * 0.5 + 0.5) * smoothstep(0.06, 0.45, h) * smoothstep(0.95, 0.45, h);
        col = mix(col, mix(uHorizon, vec3(0.92, 0.95, 0.99), 0.35), wisp * (0.09 + uOver * 0.14));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  skyDome = new THREE.Mesh(new THREE.SphereGeometry(3750, 32, 20), skyMat);
  skyDome.frustumCulled = false;
  skyDome.renderOrder = -10;
  scene.add(skyDome);

  // starfield — faint points on the upper dome, opacity follows night
  const n = 700, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI * 0.48 + 0.04;
    const r = 3600;
    pos[i * 3] = Math.cos(a) * Math.cos(e) * r;
    pos[i * 3 + 1] = Math.sin(e) * r;
    pos[i * 3 + 2] = Math.sin(a) * Math.cos(e) * r;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  stars = new THREE.Points(g, new THREE.PointsMaterial({
    color: 0xcfd8ff, size: 2.2, sizeAttenuation: false,
    transparent: true, opacity: 0, depthWrite: false, fog: false,
  }));
  scene.add(stars);
  clockEl = document.getElementById('clock');

  // sun & moon — additive glow sprites riding the same celestial arc
  // as the key light so what you see matches the shadows
  sunDisc = makeSkySprite(skyTexture([
    [0, 'rgba(255,252,240,1)'], [0.15, 'rgba(255,244,214,0.95)'],
    [0.38, 'rgba(255,214,140,0.4)'], [1, 'rgba(255,196,110,0)'],
  ]), 340, true);
  moonDisc = makeSkySprite(skyTexture([
    [0, 'rgba(228,234,246,1)'], [0.55, 'rgba(210,218,238,0.85)'],
    [0.8, 'rgba(180,196,228,0.25)'], [1, 'rgba(170,190,230,0)'],
  ]), 130, false);

  // cloud layer — soft multi-toned cumulus cards drifting on the wind
  const ctex = cloudTexture();
  for (let i = 0; i < 22; i++) {
    const sc = 650 + Math.random() * 1050;
    const s = makeSkySprite(ctex, sc, false);
    s.scale.set(sc * 1.45, sc * 0.78, 1);
    s.material.opacity = 0;
    clouds.push({
      sprite: s, y: 310 + Math.random() * 290,
      ox: (Math.random() - 0.5) * 2400, oz: (Math.random() - 0.5) * 2400,
      speed: 2.2 + Math.random() * 3.8,
    });
  }

  // rain — short streak segments in a box that follows the player;
  // positions rewritten each frame only while it's actually raining
  const RN = 420;
  rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RN * 6), 3));
  rainMat = new THREE.LineBasicMaterial({
    color: 0xa8bdd4, transparent: true, opacity: 0, depthWrite: false,
  });
  rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  scene.add(rainLines);
  rainDrops = [];
  for (let i = 0; i < RN; i++)
    rainDrops.push({
      x: (Math.random() - 0.5) * 70, y: Math.random() * 46 - 4,
      z: (Math.random() - 0.5) * 70, v: 26 + Math.random() * 12,
    });

  // Fixed pool of real THREE.PointLights — always visible=true so Three.js
  // never changes NUM_POINT_LIGHTS or triggers a synchronous shader recompile.
  for (let i = 0; i < LAMP_POOL_SIZE; i++) {
    const pl = new THREE.PointLight(0xffb765, 0, 14, 2);
    pl.position.set(0, -100, 0);
    scene.add(pl);
    LAMP_POOL.push(pl);
  }
}

// parent: Object3D the virtual light hangs under (house group, lamp group, or scene).
// Returns a lightweight virtual descriptor ({visible, intensity, ...}) driven into LAMP_POOL.
function addLamp(parent, x, y, z, opts = {}) {
  const virtual = {
    parent,
    lx: x, ly: y, lz: z,
    color: opts.color || 0xffb765,
    distance: opts.distance || 10,
    decay: opts.decay != null ? opts.decay : 2,
    intensity: opts.manual ? (opts.intensity || 1.6) : 0,
    visible: true,
    position: { x, y, z },
  };
  LAMPS.push({
    light: virtual, base: opts.intensity || 1.6,
    min: opts.min != null ? opts.min : 0.12,   // never fully off — interiors stay readable by day
    flicker: !!opts.flicker,
    manual: !!opts.manual,
    persistent: parent === scene || !!opts.persistent,
  });
  return virtual;
}

const LIGHTING_STATE = {
  dayF: 0.85,
  nightF: 0.15,
  over: 0,
  rainF: 0,
};
let _stealthFixtureLights = null;
let _stealthFixtureScanCount = 0;
const _stealthFixtureMat = new THREE.Matrix4();
const _stealthFixturePos = new THREE.Vector3();
const _stealthLightOut = {
  ambient: 0.72,
  lampBoost: 0,
  dayF: 0.85,
  nightF: 0.15,
  over: 0,
  rainF: 0,
};

const _brokenLampHideMat = new THREE.Matrix4().makeScale(0, 0, 0);
const _bulbLocalVec = new THREE.Vector3();

function _restoreBrokenFixtureVisuals() {
  if (!_stealthFixtureLights) return;
  for (let i = 0; i < _stealthFixtureLights.length; i++) {
    const f = _stealthFixtureLights[i];
    if (!f || !f.broken) continue;
    f.broken = false;
    if (f.instMesh && f.origMatrix && f.instIndex >= 0) {
      f.instMesh.setMatrixAt(f.instIndex, f.origMatrix);
      f.instMesh.instanceMatrix.needsUpdate = true;
    }
    if (f.lensMeshes) {
      for (let j = 0; j < f.lensMeshes.length; j++) {
        if (f.lensMeshes[j]) f.lensMeshes[j].visible = true;
      }
    }
  }
}

function clearLamps() {
  for (let i = LAMPS.length - 1; i >= 0; i--)
    if (!LAMPS[i].persistent) LAMPS.splice(i, 1);
  _restoreBrokenFixtureVisuals();
  _stealthFixtureLights = null;
  _stealthFixtureScanCount = 0;
}

// Lazily gather world coordinates & emissive head references of static streetlamp poles
// & harsh floodlights already placed in the scene (read-only until shattered).
function _ensureStealthFixtureLights() {
  if (_stealthFixtureLights && _stealthFixtureScanCount >= 2) return _stealthFixtureLights;
  if (typeof scene === 'undefined' || !scene || typeof scene.traverse !== 'function') return [];
  let mpLuminaireIM = null;
  let townLensIM = null;
  const mpPoleMeshes = [];
  const townPoleMeshes = [];
  const floodPoles = [];
  scene.traverse((obj) => {
    if (!obj || !obj.name) return;
    if (obj.name === 'EXT_MP_LAMP_LUMINAIRES' && obj.isInstancedMesh) mpLuminaireIM = obj;
    else if (obj.name === 'TOWN_STREET_LAMP_LENSES' && obj.isInstancedMesh) townLensIM = obj;
    else if (obj.name === 'EXT_MP_LAMP_POLES' && obj.isInstancedMesh && obj.count > 0) mpPoleMeshes.push(obj);
    else if (obj.name === 'TOWN_STREET_LAMP_POLES' && obj.isInstancedMesh && obj.count > 0) townPoleMeshes.push(obj);
    else if (obj.name === 'THRESHOLD_FLOODLIGHT_POLE') floodPoles.push(obj);
  });

  const list = [];
  let nextId = 1;

  for (let m = 0; m < mpPoleMeshes.length; m++) {
    const obj = mpPoleMeshes[m];
    const rad = 15.0;
    const hasLum = !!(mpLuminaireIM && mpLuminaireIM.count === obj.count);
    for (let i = 0; i < obj.count; i++) {
      let origMatrix = null;
      if (hasLum) {
        mpLuminaireIM.getMatrixAt(i, _stealthFixtureMat);
        origMatrix = _stealthFixtureMat.clone();
        _stealthFixturePos.setFromMatrixPosition(_stealthFixtureMat);
        if (mpLuminaireIM.parent) _stealthFixturePos.applyMatrix4(mpLuminaireIM.matrixWorld);
      } else {
        obj.getMatrixAt(i, _stealthFixtureMat);
        _stealthFixturePos.setFromMatrixPosition(_stealthFixtureMat);
        if (obj.parent) _stealthFixturePos.applyMatrix4(obj.matrixWorld);
        _stealthFixturePos.y += 4.8;
      }
      list.push({
        id: nextId++,
        kind: 'mp_lamp',
        x: _stealthFixturePos.x,
        y: _stealthFixturePos.y,
        z: _stealthFixturePos.z,
        pos: _stealthFixturePos.clone(),
        r: rad,
        r2: rad * rad,
        hitR: 0.90,
        dims: [0.75, 0.50, 0.75],
        flood: false,
        broken: false,
        instMesh: hasLum ? mpLuminaireIM : null,
        instIndex: hasLum ? i : -1,
        origMatrix,
        lensMeshes: null,
      });
    }
  }

  for (let m = 0; m < townPoleMeshes.length; m++) {
    const obj = townPoleMeshes[m];
    const rad = 13.5;
    const hasLens = !!(townLensIM && townLensIM.count === obj.count);
    for (let i = 0; i < obj.count; i++) {
      let origMatrix = null;
      if (hasLens) {
        townLensIM.getMatrixAt(i, _stealthFixtureMat);
        origMatrix = _stealthFixtureMat.clone();
        // Town lamp lens geometry is offset to local (0, 5.18, 1.24)
        _bulbLocalVec.set(0, 5.18, 1.24).applyMatrix4(_stealthFixtureMat);
        if (townLensIM.parent) _bulbLocalVec.applyMatrix4(townLensIM.matrixWorld);
        _stealthFixturePos.copy(_bulbLocalVec);
      } else {
        obj.getMatrixAt(i, _stealthFixtureMat);
        _stealthFixturePos.setFromMatrixPosition(_stealthFixtureMat);
        if (obj.parent) _stealthFixturePos.applyMatrix4(obj.matrixWorld);
        _stealthFixturePos.y += 5.18;
      }
      list.push({
        id: nextId++,
        kind: 'town_lamp',
        x: _stealthFixturePos.x,
        y: _stealthFixturePos.y,
        z: _stealthFixturePos.z,
        pos: _stealthFixturePos.clone(),
        r: rad,
        r2: rad * rad,
        hitR: 0.88,
        dims: [0.68, 0.48, 0.68],
        flood: false,
        broken: false,
        instMesh: hasLens ? townLensIM : null,
        instIndex: hasLens ? i : -1,
        origMatrix,
        lensMeshes: null,
      });
    }
  }

  for (let m = 0; m < floodPoles.length; m++) {
    const obj = floodPoles[m];
    if (typeof obj.updateMatrixWorld === 'function') obj.updateMatrixWorld(true);
    const lensMeshes = [];
    let lx = 0, ly = 0, lz = 0;
    if (typeof obj.traverse === 'function') {
      obj.traverse((ch) => {
        if (!ch || !ch.isMesh) return;
        const mat = ch.material;
        const isLens = (mat && mat.emissive && (mat.emissiveIntensity > 0.2 || mat.emissive.getHex() !== 0)) ||
          (ch.geometry && ch.geometry.type === 'PlaneGeometry');
        if (isLens) {
          lensMeshes.push(ch);
          ch.getWorldPosition(_bulbLocalVec);
          lx += _bulbLocalVec.x; ly += _bulbLocalVec.y; lz += _bulbLocalVec.z;
        }
      });
    }
    if (lensMeshes.length > 0) {
      _stealthFixturePos.set(lx / lensMeshes.length, ly / lensMeshes.length, lz / lensMeshes.length);
    } else {
      obj.getWorldPosition(_stealthFixturePos);
      _stealthFixturePos.y += 6.4;
    }
    const rad = 18.0;
    list.push({
      id: nextId++,
      kind: 'floodlight',
      x: _stealthFixturePos.x,
      y: _stealthFixturePos.y,
      z: _stealthFixturePos.z,
      pos: _stealthFixturePos.clone(),
      r: rad,
      r2: rad * rad,
      hitR: 1.25,
      dims: [1.15, 0.65, 1.15],
      flood: true,
      broken: false,
      instMesh: null,
      instIndex: -1,
      origMatrix: null,
      lensMeshes,
    });
  }

  _stealthFixtureLights = list;
  // Once scene fixtures are populated, lock cache until clearLamps() / resetWorld()
  if (list.length > 0) _stealthFixtureScanCount = 2;
  else _stealthFixtureScanCount++;
  return list;
}

// Shatter / disable a streetlamp or floodlight bulb head (static scene fixture OR dynamic tkLamp).
// Immediately turns off its emissive head, excludes it from getLightingStealthInfo(),
// spawns spark/glass burst, and emits a small stealth distraction noise pulse.
function shatterLampBulb(target, opts) {
  if (!target || target.broken) return false;
  target.broken = true;
  let bx = target.x, by = target.y, bz = target.z;

  if (target.light) {
    // Dynamic tkLamp entry (js/settlement.js)
    target.light.visible = false;
    target.light.intensity = 0;
    if (target.emberMat) target.emberMat.emissiveIntensity = 0.0;
    if (target.body && target.body.position) {
      bx = target.body.position.x;
      by = target.body.position.y + 1.5;
      bz = target.body.position.z;
    }
  } else {
    // Static streetlamp / floodlight fixture entry
    if (target.instMesh && target.instIndex >= 0) {
      target.instMesh.setMatrixAt(target.instIndex, _brokenLampHideMat);
      if (typeof markInstanceRange === 'function') markInstanceRange(target.instMesh, target.instIndex);
      else target.instMesh.instanceMatrix.needsUpdate = true;
    }
    if (target.lensMeshes) {
      for (let i = 0; i < target.lensMeshes.length; i++) {
        if (target.lensMeshes[i]) target.lensMeshes[i].visible = false;
      }
    }
  }

  if (Number.isFinite(bx + by + bz)) {
    if (typeof fxSparks === 'function') fxSparks(bx, by, bz, target.flood ? 10 : 7);
    if (typeof fxDebris === 'function') fxDebris(bx, by, bz, 0xbfe6ff);
    if (typeof audioBreak === 'function') audioBreak();
    if ((!opts || opts.emitNoise !== false) && typeof stealthEmitNoise === 'function') {
      stealthEmitNoise(bx, by, bz, 6.2, 0.25, {
        body: target,
        radiusOverride: target.flood ? 15.0 : 12.5,
      });
    }
  }
  if (typeof awardTkXp === 'function') awardTkXp(2.5);
  if (typeof uiHitMarker === 'function') uiHitMarker();
  return true;
}

// Fast sphere raycast against all unbroken streetlamp / floodlight bulb heads (<0.01 ms)
function lampBulbRaycast(origin, dir, maxDist) {
  if (!origin || !dir || !Number.isFinite(origin.x + origin.y + origin.z + dir.x + dir.y + dir.z + maxDist) || maxDist <= 0) {
    return null;
  }
  const fixtures = _ensureStealthFixtureLights();
  if (!fixtures || !fixtures.length) return null;
  let best = null;
  let bestDist = maxDist;
  for (let i = 0; i < fixtures.length; i++) {
    const f = fixtures[i];
    if (!f || f.broken) continue;
    const tx = f.x - origin.x, ty = f.y - origin.y, tz = f.z - origin.z;
    const proj = tx * dir.x + ty * dir.y + tz * dir.z;
    const hr = f.hitR || 0.90;
    if (proj + hr < 0 || proj - hr > bestDist) continue;
    const rx = origin.x + dir.x * proj - f.x;
    const ry = origin.y + dir.y * proj - f.y;
    const rz = origin.z + dir.z * proj - f.z;
    const perp2 = rx * rx + ry * ry + rz * rz;
    if (perp2 > hr * hr) continue;
    const d = Math.max(0.1, proj - Math.sqrt(Math.max(0, hr * hr - perp2)));
    if (d <= bestDist) {
      bestDist = d;
      best = f;
    }
  }
  if (!best) return null;
  const pt = new THREE.Vector3(
    origin.x + dir.x * bestDist,
    origin.y + dir.y * bestDist,
    origin.z + dir.z * bestDist
  );
  // Nudge LOS check point slightly toward camera so the lamp's own pole collider never blocks sight
  const losDist = Math.max(0.05, bestDist - 0.65);
  const losPoint = new THREE.Vector3(
    origin.x + dir.x * losDist,
    origin.y + dir.y * losDist,
    origin.z + dir.z * losDist
  );
  return {
    kind: 'lamp_bulb',
    rec: best,
    drone: null,
    prop: null,
    body: null,
    dist: bestDist,
    point: pt,
    losPoint,
  };
}

// Fast proximity check for thrown props / micro-props flying through streetlamp or floodlight heads
function checkPropHitLampBulbs(px, py, pz, radius, speed) {
  if (!Number.isFinite(px + py + pz) || speed < 2.8) return false;
  const pr = Math.max(0.25, radius || 0.35);
  let hitAny = false;
  const fixtures = _ensureStealthFixtureLights();
  for (let i = 0; i < fixtures.length; i++) {
    const f = fixtures[i];
    if (!f || f.broken) continue;
    const dy = py - f.y;
    const rr = (f.hitR || 0.90) + pr;
    if (Math.abs(dy) > rr) continue;
    const dx = px - f.x, dz = pz - f.z;
    if (dx * dx + dy * dy + dz * dz <= rr * rr) {
      if (shatterLampBulb(f, { emitNoise: true })) hitAny = true;
    }
  }
  if (typeof tkLamps !== 'undefined' && Array.isArray(tkLamps)) {
    for (let i = 0; i < tkLamps.length; i++) {
      const l = tkLamps[i];
      if (!l || l.broken || !l.body || !l.light || !l.light.visible) continue;
      const lp = l.body.position;
      const headY = lp.y + 1.5;
      const rr = 0.85 + pr;
      const dx = px - lp.x, dy = py - headY, dz = pz - lp.z;
      if (dx * dx + dy * dy + dz * dz <= rr * rr) {
        if (shatterLampBulb(l, { emitNoise: true })) hitAny = true;
      }
    }
  }
  return hitAny;
}

// Lightweight scalar light exposure query for stealth visibility (0 allocs, <0.01 ms).
function getLightingStealthInfo(px, py, pz) {
  const cfg = (typeof STEALTH !== 'undefined') ? STEALTH : null;
  const dayBase = cfg ? cfg.ambientDayBase : 0.72;
  const nightBase = cfg ? cfg.ambientNightBase : 0.22;
  const lampMax = cfg ? cfg.lampPoolMaxBoost : 0.58;
  const floodMax = cfg ? cfg.floodlightBoost : 0.72;

  const dayF = LIGHTING_STATE.dayF;
  const nightF = LIGHTING_STATE.nightF;
  const over = LIGHTING_STATE.over;
  const rainF = LIGHTING_STATE.rainF;

  // Ambient daylight factor dimmed gently by overcast/rain
  const skyDim = 1 - over * 0.16 - rainF * 0.14;
  const ambient = (nightBase + (dayBase - nightBase) * dayF) * skyDim;

  // Lamp & floodlight pool boost — scan active virtual LAMPS + cached scene fixtures
  let lampBoost = 0;
  for (let i = 0; i < LAMPS.length; i++) {
    const e = LAMPS[i];
    const v = e.light;
    if (!v || v.visible === false || v.intensity <= 0.08) continue;
    const p = v.parent;
    if (p && p !== scene && !p.parent) continue;
    let wx, wy, wz;
    if (!p || p === scene) {
      wx = v.lx; wy = v.ly; wz = v.lz;
    } else {
      _lampPos.set(v.lx, v.ly, v.lz).applyMatrix4(p.matrixWorld);
      wx = _lampPos.x; wy = _lampPos.y; wz = _lampPos.z;
    }
    const rad = Math.max(8, (v.distance || 12) * 1.1);
    const dx = wx - px, dz = wz - pz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= rad * rad) continue;
    const dy = wy - py;
    if (Math.abs(dy) > rad * 1.15) continue;
    const falloff = 1 - Math.sqrt(d2) / rad;
    const strength = Math.min(1, v.intensity / 2.0);
    const contrib = falloff * falloff * strength * lampMax;
    if (contrib > lampBoost) lampBoost = contrib;
  }

  const fixtures = _ensureStealthFixtureLights();
  // Streetlamps illuminate primarily at dusk/night (always slight glow at dusk);
  // security floodlights at checkpoints burn bright 24/7.
  const streetLampOn = Math.max(0.18, nightF * 0.95 + over * 0.22);
  for (let i = 0; i < fixtures.length; i++) {
    const f = fixtures[i];
    if (!f || f.broken) continue;
    const dx = f.x - px, dz = f.z - pz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= f.r2) continue;
    if (Math.abs(f.y - py) > 14) continue;
    const falloff = 1 - Math.sqrt(d2) / f.r;
    const contrib = falloff * falloff * (f.flood ? floodMax : (lampMax * streetLampOn));
    if (contrib > lampBoost) lampBoost = contrib;
  }

  _stealthLightOut.ambient = ambient;
  _stealthLightOut.lampBoost = lampBoost;
  _stealthLightOut.dayF = dayF;
  _stealthLightOut.nightF = nightF;
  _stealthLightOut.over = over;
  _stealthLightOut.rainF = rainF;
  return _stealthLightOut;
}

function updateLighting(dt, time, px, py, pz) {
  cycleT += dt;
  const dayTime = (cycleT / DAY_LENGTH) % 1;   // 0=midnight .25=sunrise .5=noon .75=sunset
  const a = (dayTime - 0.25) * Math.PI * 2;
  const el = Math.sin(a);                       // sun elevation -1..1
  const dayF = Math.min(1, Math.max(0, (el + 0.06) / 0.3));
  const nightF = 1 - dayF;
  const duskF = Math.max(0, 1 - Math.abs(el) * 5) * (el > -0.15 ? 1 : 0);
  LIGHTING_STATE.dayF = dayF;
  LIGHTING_STATE.nightF = nightF;
  LIGHTING_STATE.over = weather.over;
  LIGHTING_STATE.rainF = weather.rainF;

  // ---- weather state machine — picks a mode every ~1-2 min and eases
  // the overcast/rain blends so transitions never pop
  weather.timer -= dt;
  if (weather.timer <= 0) {
    weather.timer = 70 + Math.random() * 90;
    const r = Math.random();
    weather.mode = r < 0.5 ? 'clear' : r < 0.78 ? 'overcast' : 'rain';
  }
  const wOverT = weather.mode === 'clear' ? 0 : 1;
  const wRainT = weather.mode === 'rain' ? 1 : 0;
  const wK = Math.min(1, dt * 0.35);
  weather.over += (wOverT - weather.over) * wK;
  weather.rainF += (wRainT - weather.rainF) * Math.min(1, dt * 0.3);
  const over = weather.over, rainF = weather.rainF;
  const dim = 1 - over * 0.45 - rainF * 0.35;    // cloud cover steals light

  // key light — sun by day, moon by night (texel-snapped, forward-biased shadow frustum)
  const isDay = el > 0;
  const alt = isDay ? el : -el * 0.75;
  const az = isDay ? a : a + Math.PI;
  _shSunDir.set(Math.cos(az) * 230, 40 + alt * 280, Math.sin(az) * 170).normalize();
  const sr = (sunLight.shadow && sunLight.shadow.camera) ? sunLight.shadow.camera.right : 56;
  const mapW = (sunLight.shadow && sunLight.shadow.mapSize && sunLight.shadow.mapSize.x) ? sunLight.shadow.mapSize.x : 1024;
  let tx = px, ty = py, tz = pz;
  if (typeof camera !== 'undefined' && camera && typeof camera.getWorldDirection === 'function') {
    camera.getWorldDirection(_shCamFwd);
    _shCamFwd.y = 0;
    if (_shCamFwd.lengthSq() > 1e-4) {
      _shCamFwd.normalize();
      tx += _shCamFwd.x * (0.42 * sr);
      tz += _shCamFwd.z * (0.42 * sr);
    }
  }
  _shRight.crossVectors(_shWorldUp, _shSunDir);
  if (_shRight.lengthSq() < 1e-6) _shRight.set(1, 0, 0);
  else _shRight.normalize();
  _shUp.crossVectors(_shSunDir, _shRight).normalize();
  const texel = (2 * sr) / Math.max(1, mapW);
  const sR = Math.round((tx * _shRight.x + ty * _shRight.y + tz * _shRight.z) / texel) * texel;
  const sU = Math.round((tx * _shUp.x + ty * _shUp.y + tz * _shUp.z) / texel) * texel;
  const sD = tx * _shSunDir.x + ty * _shSunDir.y + tz * _shSunDir.z;
  sunTarget.position.set(
    _shRight.x * sR + _shUp.x * sU + _shSunDir.x * sD,
    _shRight.y * sR + _shUp.y * sU + _shSunDir.y * sD,
    _shRight.z * sR + _shUp.z * sU + _shSunDir.z * sD
  );
  sunLight.position.set(
    sunTarget.position.x + _shSunDir.x * 140,
    sunTarget.position.y + _shSunDir.y * 140,
    sunTarget.position.z + _shSunDir.z * 140
  );
  if (isDay) {
    sunLight.intensity = 2.25 * Math.min(1, el * 3) * dim;
    sunLight.color.setHex(0xfff1dc).lerp(_lcA.setHex(0xffa95c), duskF); // warm near horizon
  } else {
    sunLight.intensity = Math.max(0.50, 0.56 * (1 - over * 0.25));
    sunLight.color.setHex(0x9cb8e2);
  }

  // sky ambient — balanced fill with moonlit blue-slate night floor so shadows stay legible
  hemiLight.intensity = (0.30 + 0.04 * dayF) * (1 + over * 0.28);
  hemiLight.color.setHex(0x6b88b8).lerp(_lcB.setHex(0x7ca8dc), dayF).lerp(_lcC.setHex(0xe59c5c), duskF * 0.6);
  hemiLight.groundColor.setHex(0x283244).lerp(_lcA.setHex(0x463a2a), dayF);

  // Live ground-bounce color for seamless terrain-to-prop-base harmony
  if (typeof MAT_PIPELINE_SHARED_UNIFORMS !== 'undefined' && MAT_PIPELINE_SHARED_UNIFORMS.uGroundBounceColor) {
    MAT_PIPELINE_SHARED_UNIFORMS.uGroundBounceColor.value.copy(hemiLight.groundColor);
  }

  // IBL grade — keep reflections crisp on glass while keeping a 0.24 readable night texture floor
  const envI = Math.max(0.24, (0.24 + 0.49 * dayF) * (1 - over * 0.42 - rainF * 0.35));
  const matVer = typeof _matCount !== 'undefined' ? _matCount : 0;
  const syncVer = typeof MAT_PIPELINE_SYNC_VER !== 'undefined' ? MAT_PIPELINE_SYNC_VER : 0;
  if (Math.abs(envI - _lastEnvI) > 0.005 || matVer !== _lastEnvMatVer || syncVer !== _lastSyncVer) {
    _lastEnvI = envI;
    _lastEnvMatVer = matVer;
    _lastSyncVer = syncVer;
    if (typeof MAT !== 'undefined') {
      for (const k in MAT) {
        const m = MAT[k];
        if (!m || !m.isMeshStandardMaterial) continue;
        if (m.userData && (m.userData.isCharacter || m.userData.assetClass === 'character')) continue;
        const scale = (m.userData && m.userData.pbrEnvScale != null) ? m.userData.pbrEnvScale : 1.0;
        const targetI = (k === 'buildingGlass' || k === 'settleGlass')
          ? Math.min(1.5, envI * 1.55)
          : envI * scale;
        if (m.envMapIntensity !== targetI) m.envMapIntensity = targetI;
      }
    }
    if (typeof MAT_PIPELINE_SYNC_MATS !== 'undefined') {
      MAT_PIPELINE_SYNC_MATS.forEach(m => {
        if (!m || !m.isMeshStandardMaterial) return;
        if (m.userData && (m.userData.isCharacter || m.userData.assetClass === 'character')) return;
        const scale = (m.userData && m.userData.pbrEnvScale != null) ? m.userData.pbrEnvScale : 1.0;
        const targetI = Math.min(1.5, envI * scale);
        if (m.envMapIntensity !== targetI) m.envMapIntensity = targetI;
      });
    }
  }

  // background + atmospheric sky dome + fog grade
  const zenith = _lcE.setHex(0x050914).lerp(_lcB.setHex(0x24548e), dayF).lerp(_lcC.setHex(0x42385c), duskF * 0.65);
  zenith.lerp(_lcD.setHex(0x4d5662), Math.min(1, over * 0.72 + rainF * 0.42));
  const horizon = _lcA.setHex(0x0c1322).lerp(_lcB.setHex(0x9cb8d4), dayF).lerp(_lcC.setHex(0xdf8442), duskF * 0.75);
  horizon.lerp(_lcD.setHex(0x636c77), Math.min(1, over * 0.72 + rainF * 0.42));
  scene.background.copy(horizon);
  scene.fog.color.copy(horizon);
  if ('density' in scene.fog) {
    scene.fog.density = 0.00105 + over * 0.00115 + rainF * 0.0020;
  } else {
    scene.fog.near = 55 - rainF * 25;
    scene.fog.far = 1180 - over * 320 - rainF * 620;
  }
  stars.material.opacity = nightF * 0.9 * (1 - over);

  // ---- sky bodies — sun rides the day arc, moon the night arc; both
  // fade under cloud cover. Sprites sit on a sphere around the player.
  const sunEl = Math.max(-1, Math.min(1, el));
  const sunCE = Math.sqrt(Math.max(0, 1 - sunEl * sunEl));
  const sdx = Math.cos(a) * sunCE, sdy = sunEl, sdz = Math.sin(a) * sunCE;
  sunDisc.position.set(px + sdx * SKY_R, py + 30 + sdy * SKY_R, pz + sdz * SKY_R);
  const sunUp = sunEl > -0.04 ? Math.min(1, (sunEl + 0.04) * 6) : 0;
  sunDisc.material.opacity = sunUp * (1 - over * 0.85) * (1 - rainF * 0.6);
  sunDisc.visible = sunDisc.material.opacity > 0.02;

  if (skyDome && skyMat) {
    skyDome.position.set(px, py, pz);
    skyMat.uniforms.uZenith.value.copy(zenith);
    skyMat.uniforms.uHorizon.value.copy(horizon);
    skyMat.uniforms.uGround.value.setHex(0x090c12).lerp(_lcF.setHex(0x4d565e), dayF);
    skyMat.uniforms.uSunCol.value.setHex(0xffe6bf).lerp(_lcF.setHex(0xff9b4a), duskF);
    skyMat.uniforms.uSunDir.value.set(sdx, sdy, sdz).normalize();
    skyMat.uniforms.uSunGlow.value = Math.max(0, sunUp * (0.45 + duskF * 0.55));
    skyMat.uniforms.uOver.value = Math.min(1, over * 0.8 + rainF * 0.5);
  }

  const moonAlt = Math.max(-1, Math.min(1, -el * 0.75)); // mirrors the moon key-light arc
  const moonCE = Math.sqrt(Math.max(0, 1 - moonAlt * moonAlt));
  const moonAz = a + Math.PI;
  moonDisc.position.set(px + Math.cos(moonAz) * moonCE * SKY_R, py + 30 + moonAlt * SKY_R, pz + Math.sin(moonAz) * moonCE * SKY_R);
  const moonUp = moonAlt > -0.04 ? Math.min(1, (moonAlt + 0.04) * 6) : 0;
  moonDisc.material.opacity = moonUp * nightF * (1 - over * 0.55);
  moonDisc.visible = moonDisc.material.opacity > 0.02;

  // clouds drift downwind; coverage & tint follow weather + time of day
  const cloudOp = Math.min(1, 0.28 + over * 0.52 + rainF * 0.25);
  const cloudTint = _lcF.setHex(0x28334a).lerp(_lcB.setHex(0xf4f7fb), dayF).lerp(_lcC.setHex(0xf2b588), duskF * 0.55);
  cloudTint.lerp(_lcD.setHex(0x7c8490), Math.min(1, over * 0.65 + rainF * 0.45));
  for (const c of clouds) {
    c.ox += c.speed * dt;
    if (c.ox > 1300) c.ox -= 2600;
    if (c.ox < -1300) c.ox -= 2600;
    c.sprite.position.set(px + c.ox, c.y, pz + c.oz);
    c.sprite.material.opacity = cloudOp;
    c.sprite.material.color.copy(cloudTint);
    c.sprite.visible = cloudOp > 0.04;
  }

  // rain streaks — wrap inside a 70×46×70 box around the player
  if (rainF > 0.03) {
    const pos = rainGeo.attributes.position.array;
    for (let i = 0; i < rainDrops.length; i++) {
      const d = rainDrops[i];
      d.y -= d.v * dt;
      d.x += dt * 3; // wind slant
      if (d.y < -6) { d.y += 46; d.x = (Math.random() - 0.5) * 70; d.z = (Math.random() - 0.5) * 70; }
      if (d.x > 35) d.x -= 70;
      const o = i * 6;
      pos[o]     = px + d.x;       pos[o + 1] = py + 14 + d.y;     pos[o + 2] = pz + d.z;
      pos[o + 3] = px + d.x - 0.4; pos[o + 4] = py + 14 + d.y + 0.7; pos[o + 5] = pz + d.z - 0.3;
    }
    rainGeo.attributes.position.needsUpdate = true;
    rainGeo.setDrawRange(0, rainDrops.length * 2);
  }
  rainMat.opacity = rainF * 0.5;
  rainLines.visible = rainF > 0.03;

  // lamps — update virtual intensities, then assign the 4 closest active lamps
  // within 54m to the persistent PointLight pool (zero shader recompiles, zero allocs)
  let topN = 0;
  const maxLampD2 = 54 * 54;
  for (let i = 0; i < LAMPS.length; i++) {
    const e = LAMPS[i];
    const v = e.light;
    if (!e.manual) {
      let k = e.min + (1 - e.min) * nightF;
      if (e.flicker) k *= 0.8 + 0.2 * (Math.sin(time * 11) * 0.5 + Math.sin(time * 23.7) * 0.35 + Math.sin(time * 5.3) * 0.15);
      v.intensity = e.base * k;
    }
    if (v.visible === false || v.intensity <= 0.01) continue;
    const p = v.parent;
    if (p && p !== scene && !p.parent) continue;
    let wx, wy, wz;
    if (!p || p === scene) {
      wx = v.lx; wy = v.ly; wz = v.lz;
    } else {
      _lampPos.set(v.lx, v.ly, v.lz).applyMatrix4(p.matrixWorld);
      wx = _lampPos.x; wy = _lampPos.y; wz = _lampPos.z;
    }
    const dx = wx - px, dy = wy - py, dz = wz - pz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > maxLampD2) continue;
    // Insertion into top-LAMP_POOL_SIZE sorted by distance²
    if (topN < LAMP_POOL_SIZE || d2 < _topDist2[topN - 1]) {
      let ins = topN < LAMP_POOL_SIZE ? topN++ : LAMP_POOL_SIZE - 1;
      while (ins > 0 && d2 < _topDist2[ins - 1]) {
        _topLamps[ins] = _topLamps[ins - 1];
        _topDist2[ins] = _topDist2[ins - 1];
        _topWx[ins] = _topWx[ins - 1];
        _topWy[ins] = _topWy[ins - 1];
        _topWz[ins] = _topWz[ins - 1];
        ins--;
      }
      _topLamps[ins] = v;
      _topDist2[ins] = d2;
      _topWx[ins] = wx;
      _topWy[ins] = wy;
      _topWz[ins] = wz;
    }
  }
  for (let i = 0; i < LAMP_POOL.length; i++) {
    const pl = LAMP_POOL[i];
    if (i < topN) {
      const v = _topLamps[i];
      pl.position.set(_topWx[i], _topWy[i], _topWz[i]);
      pl.color.setHex(v.color);
      pl.distance = v.distance;
      pl.decay = v.decay;
      pl.intensity = v.intensity;
    } else {
      pl.intensity = 0;
    }
  }

  // windows glow warm at night; forge embers pulse constantly
  const wg = MAT_GLASS();
  wg.emissive.setHex(0xffb45e);
  wg.emissiveIntensity = nightF * 0.85;
  const bg = (typeof MAT !== 'undefined') ? MAT['buildingGlass'] : null;
  if (bg && bg.emissive) {
    bg.emissive.setHex(0xffba66);
    bg.emissiveIntensity = Math.max(duskF * 0.35, nightF * 0.55);
  }
  MAT_EMBER().emissiveIntensity = 1.3 + 0.5 * Math.sin(time * 9) + 0.3 * Math.sin(time * 27.7);

  // mood exposure — moody blue-slate night lift while keeping sunlit concrete rich
  renderer.toneMappingExposure = (0.92 + (0.74 - 0.92) * dayF) - over * 0.05 - rainF * 0.07;

  if (clockEl) {
    const hh = Math.floor(dayTime * 24), mm = Math.floor((dayTime * 24 - hh) * 60);
    const wTag = weather.mode === 'rain' ? ' · RAIN' : weather.mode === 'overcast' ? ' · CLOUDY' : '';
    clockEl.textContent = `DAY ${1 + Math.floor(cycleT / DAY_LENGTH)} · ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}${wTag}`;
  }
}
