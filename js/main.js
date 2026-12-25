// ============================================================
// main.js — bootstrap + game loop. Init order matters:
// world (renderer/physics) → props → drones → player → tk →
// fx → ui. Classic scripts share globals (see config.js).
// ============================================================

function init() {
  // Master Planner bootstrap:
  //   1. Establish continuous global terrain & physics world
  //   2. Purge any stray legacy clutter
  //   3. Evaluate global zoning, density, circulation, planar road network & parcels BEFORE geometry
  //   4. Instantiate clean planar roads, sidewalks, parcel setback pads, architecture & fixtures
  initWorld();
  if (typeof purgeAllWorldMeshes === 'function') purgeAllWorldMeshes();
  if (typeof MASTER_PLANNER !== 'undefined') MASTER_PLANNER.evaluateGlobalPlan({ force: true });
  if (typeof buildMasterPlanCity === 'function') buildMasterPlanCity();
  if (typeof initSouthRiver === 'function') initSouthRiver();
  if (typeof initNorthLiaison === 'function') initNorthLiaison();
  if (typeof initEllis === 'function') initEllis();
  if (typeof initTkProgressionWorld === 'function') initTkProgressionWorld();
  initLighting();
  initEnvironment();
  if (typeof initEnemies === 'function') initEnemies();
  if (typeof initOutposts === 'function') initOutposts();
  if (typeof initEnforcerVehicles === 'function') initEnforcerVehicles();
  initPlayer();
  initTK();
  initInventory();
  initFX();
  initDamageNumbers();
  if (typeof initTraversal === 'function') initTraversal();
  if (typeof initMassPin === 'function') initMassPin();
  initUI();
  if (typeof initIntro === 'function') initIntro();
  initPostFX();
}

init();

// kick off continuous terrain chunk streaming around spawn
updateWorld(player.pos, 0);
updateLighting(0, 0, player.pos.x, player.pos.y, player.pos.z);

// menu backdrop: elevated architectural vista from Central Civic Plaza overlooking the primary crossroads & skyline
camera.position.set(SPAWN.x + 28, heightAt(SPAWN.x, SPAWN.z) + EYE_HEIGHT + 28, SPAWN.z + 28);
camera.rotation.order = 'YXZ';
camera.rotation.set(-0.34, 0.78, 0);

const clock = new THREE.Clock();
// frame profiler — press P in-game (or add ?prof) for the live on-screen breakdown.
// Hitch & 5-second summary telemetry ALWAYS streams to /__prof -> prof_log.jsonl
// during active play so every real playtest hitch can be inspected afterward.
const TK_PROF_SESSION = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
let TK_PROF = (typeof location !== 'undefined' && location.search.indexOf('prof') >= 0) ? {} : null;
const TK_PROF_REMOTE = !!TK_PROF; // only stream telemetry & 5s memory walks when ?prof is enabled
let TK_FRAME_MAX = 0;        // worst single-frame ms (gap or work) in current 1s window
let TK_FRAME_WORK_MAX = 0;   // worst inside-rAF work ms in current 1s window
let TK_HITCH_PEAK = null;    // worst single-frame hitch snapshot awaiting HUD display

let _hitStopT = 0;
function triggerHitStop(dur) {
  if (!Number.isFinite(dur) || dur <= 0) return;
  _hitStopT = Math.min(0.075, Math.max(_hitStopT, dur));
}

if (typeof window !== 'undefined' && typeof window.TIME_PAUSE !== 'boolean') {
  window.TIME_PAUSE = false;
}
function toggleTimePause(force) {
  const next = (typeof force === 'boolean') ? force : !window.TIME_PAUSE;
  window.TIME_PAUSE = !!next;
  if (typeof uiSyncTimePause === 'function') uiSyncTimePause();
  if (typeof audioUi === 'function') audioUi();
  if (typeof uiToast === 'function') {
    uiToast(
      window.TIME_PAUSE ? 'TIME PAUSED [T]' : 'TIME RESUMED',
      window.TIME_PAUSE ? 'world frozen · WASD + hover free to inspect' : 'simulation & physics resumed'
    );
  }
  return window.TIME_PAUSE;
}

// Rolling 5-second session summary accumulator (zero extra perf.now() calls)
const TK_SUM = {
  frames: 0,
  start: performance.now(),
  maxGap: 0,
  maxWork: 0,
  hitches: 0,
  bigHitches: 0,
  ms: {},
};

// Always-on telemetry batch queue -> POST /__prof (prof_log.jsonl)
let _profQueue = [];
let _profLastFlush = performance.now();
function profFlush(useBeacon) {
  if (!_profQueue.length || typeof location === 'undefined') return;
  const lines = _profQueue.map(r => JSON.stringify(r)).join('\n');
  _profQueue = [];
  _profLastFlush = performance.now();
  try {
    if (useBeacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      navigator.sendBeacon('/__prof', new Blob([lines], { type: 'text/plain' }));
      return;
    }
    fetch('/__prof', { method: 'POST', body: lines, keepalive: !!useBeacon }).catch(() => {});
  } catch (_) {}
}
function profQueueSend(rec, urgent) {
  if (!TK_PROF_REMOTE) return;
  _profQueue.push(rec);
  const now = performance.now();
  if (urgent || _profQueue.length >= 8 || (now - _profLastFlush) >= 3500) {
    profFlush(false);
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => profFlush(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') profFlush(true);
  });
}

// Off-rAF async event tracker: records setTimeout / GLTFLoader / texture / warmup
// stalls that happen *between* animation frames and attaches them to the next hitch.
let _inFrame = false;
let _asyncEvents = [];
function profAsyncRecord(name, ms, detail) {
  if (ms < 3) return;
  const entry = { n: name, ms: +ms.toFixed(1) };
  if (detail) entry.d = String(detail).slice(0, 64);
  if (_inFrame) {
    _frameBuf['sub:' + name] = (_frameBuf['sub:' + name] || 0) + ms;
  } else {
    if (_asyncEvents.length < 12) _asyncEvents.push(entry);
  }
}

// Browser LongTask observer (Chrome/Edge) catches GC / decode / driver stalls >= 50ms
if (typeof PerformanceObserver !== 'undefined') {
  try {
    const _ltObs = new PerformanceObserver(list => {
      for (const e of list.getEntries()) {
        if (e.duration >= 50 && !_inFrame && _asyncEvents.length < 12) {
          const attr = (e.attribution && e.attribution[0] && e.attribution[0].name) || 'main';
          _asyncEvents.push({ n: 'longtask:' + attr, ms: +e.duration.toFixed(1) });
        }
      }
    });
    _ltObs.observe({ entryTypes: ['longtask'] });
  } catch (_) {}
}

let TK_MEM_LAST = null; // latest RAM/VRAM snapshot (updated every 5s & on huge hitches)

// Lightweight RAM + VRAM estimator: walks unique textures, geometries, instanced
// buffers, and render targets (shadow map, postFX RTs, backbuffer). Only runs every
// 5s (on summary flush) or on >=200ms hitches, so steady-state frame cost is 0.00ms.
const _TEX_SLOTS = [
  'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap',
  'alphaMap', 'bumpMap', 'lightMap', 'envMap', 'displacementMap',
  'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'specularMap', 'gradientMap',
];
function _texLabel(tex) {
  if (!tex) return 'unknown';
  const img = tex.image;
  const src = img && (img.currentSrc || img.src);
  if (typeof src === 'string' && src) {
    if (src.startsWith('data:')) return 'data:' + (tex.name || 'inline');
    const clean = src.split('?')[0];
    const parts = clean.split('/');
    return parts.slice(-2).join('/');
  }
  if (tex.name) return tex.name;
  if (img && img.tagName === 'CANVAS') return 'canvas';
  if (tex.isCubeTexture) return 'cubemap';
  if (tex.isDataTexture) return 'dataTex';
  return 'tex';
}
function _texBytes(tex) {
  if (!tex) return { bytes: 0, w: 0, h: 0 };
  if (tex.isCompressedTexture && Array.isArray(tex.mipmaps) && tex.mipmaps.length) {
    let sum = 0;
    for (let i = 0; i < tex.mipmaps.length; i++) {
      const m = tex.mipmaps[i];
      if (m && m.data && m.data.byteLength) sum += m.data.byteLength;
    }
    const m0 = tex.mipmaps[0];
    return { bytes: sum, w: m0 ? (m0.width || 0) : 0, h: m0 ? (m0.height || 0) : 0 };
  }
  let bpp = 4;
  if (tex.type === THREE.HalfFloatType) bpp = 8;
  else if (tex.type === THREE.FloatType) bpp = 16;
  else if (tex.format === THREE.RedFormat || tex.format === THREE.AlphaFormat || tex.format === THREE.LuminanceFormat) bpp = 1;
  const mip = (tex.generateMipmaps !== false && tex.minFilter !== THREE.LinearFilter && tex.minFilter !== THREE.NearestFilter) ? 1.3333 : 1;
  if (tex.isCubeTexture && Array.isArray(tex.image)) {
    let total = 0, w0 = 0, h0 = 0;
    for (let i = 0; i < tex.image.length; i++) {
      const im = tex.image[i];
      if (!im) continue;
      const w = im.width || im.naturalWidth || 0;
      const h = im.height || im.naturalHeight || 0;
      if (!w0 && w) { w0 = w; h0 = h; }
      total += w * h * bpp * mip;
    }
    return { bytes: total, w: w0, h: h0 };
  }
  const img = tex.image;
  if (!img) return { bytes: 0, w: 0, h: 0 };
  const w = img.width || img.naturalWidth || img.videoWidth || 0;
  const h = img.height || img.naturalHeight || img.videoHeight || 0;
  return { bytes: w * h * bpp * mip, w, h };
}
function sampleMemoryStats(detailed) {
  const out = {};
  if (typeof performance !== 'undefined' && performance.memory) {
    const pm = performance.memory;
    out.ram = {
      usedMB: +(pm.usedJSHeapSize / 1048576).toFixed(1),
      totalMB: +(pm.totalJSHeapSize / 1048576).toFixed(1),
      limitMB: +(pm.jsHeapSizeLimit / 1048576).toFixed(0),
    };
  }
  const seenTex = new Set();
  const seenGeo = new Set();
  const srcCounts = new Map();
  let texBytes = 0, texCount = 0, dupTexCount = 0, dupTexBytes = 0;
  let geoBytes = 0, geoCount = 0, instBytes = 0;
  const texList = [];
  const geoList = [];

  const visitTex = (tex) => {
    if (!tex || !tex.isTexture || seenTex.has(tex.uuid)) return;
    seenTex.add(tex.uuid);
    const info = _texBytes(tex);
    if (info.bytes <= 0) return;
    texCount++;
    texBytes += info.bytes;
    const lbl = _texLabel(tex);
    const src = tex.image && (tex.image.currentSrc || tex.image.src);
    if (typeof src === 'string' && src && !src.startsWith('data:')) {
      const prev = srcCounts.get(src) || 0;
      srcCounts.set(src, prev + 1);
      if (prev >= 1) {
        dupTexCount++;
        dupTexBytes += info.bytes;
      }
    }
    texList.push([lbl, info.bytes, info.w + 'x' + info.h]);
  };

  if (typeof scene !== 'undefined' && scene) {
    if (scene.background && scene.background.isTexture) visitTex(scene.background);
    if (scene.environment && scene.environment.isTexture) visitTex(scene.environment);
    scene.traverse(obj => {
      if (obj.geometry && obj.geometry.isBufferGeometry && !seenGeo.has(obj.geometry.uuid)) {
        seenGeo.add(obj.geometry.uuid);
        const g = obj.geometry;
        let b = 0;
        const attrs = g.attributes;
        if (attrs) {
          for (const k in attrs) {
            const a = attrs[k];
            if (a && a.array && a.array.byteLength) b += a.array.byteLength;
          }
        }
        if (g.index && g.index.array && g.index.array.byteLength) b += g.index.array.byteLength;
        geoCount++;
        geoBytes += b;
        if (detailed && b >= 65536) {
          geoList.push([obj.name || g.name || g.type || 'geo', b]);
        }
      }
      if (obj.isInstancedMesh) {
        if (obj.instanceMatrix && obj.instanceMatrix.array) instBytes += obj.instanceMatrix.array.byteLength;
        if (obj.instanceColor && obj.instanceColor.array) instBytes += obj.instanceColor.array.byteLength;
      }
      const mat = obj.material;
      if (mat) {
        const mats = Array.isArray(mat) ? mat : [mat];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (!m) continue;
          for (let s = 0; s < _TEX_SLOTS.length; s++) {
            const t = m[_TEX_SLOTS[s]];
            if (t && t.isTexture) visitTex(t);
          }
          if (m.uniforms) {
            for (const uk in m.uniforms) {
              const uv = m.uniforms[uk] && m.uniforms[uk].value;
              if (uv && uv.isTexture) visitTex(uv);
            }
          }
        }
      }
    });
  }
  // Also include cached textures not currently bound in scene (e.g. PH cache)
  if (typeof _phTexCache !== 'undefined' && _phTexCache) {
    if (_phTexCache instanceof Map) _phTexCache.forEach(visitTex);
    else for (const k in _phTexCache) visitTex(_phTexCache[k]);
  }

  // Render targets + shadow map + canvas backbuffer
  let rtBytes = 0, rtCount = 0;
  const addRT = (rt) => {
    if (!rt || !rt.width || !rt.height) return;
    rtCount++;
    const samples = Math.max(1, rt.samples || 1);
    const bpp = (rt.texture && rt.texture.type === THREE.HalfFloatType) ? 8 : 4;
    rtBytes += rt.width * rt.height * bpp * samples;
    if (rt.depthBuffer !== false) rtBytes += rt.width * rt.height * 4 * samples;
  };
  if (typeof _fx !== 'undefined' && _fx) {
    addRT(_fx.sceneRT);
    addRT(_fx.ssaoA);
    addRT(_fx.ssaoB);
    addRT(_fx.bloomA);
    addRT(_fx.bloomB);
  }
  if (typeof sunLight !== 'undefined' && sunLight && sunLight.shadow && sunLight.shadow.mapSize) {
    const sw = sunLight.shadow.mapSize.x || 0, sh = sunLight.shadow.mapSize.y || 0;
    if (sw && sh) { rtCount++; rtBytes += sw * sh * 4; }
  }
  if (typeof renderer !== 'undefined' && renderer && renderer.domElement) {
    const dw = renderer.domElement.width || 0, dh = renderer.domElement.height || 0;
    if (dw && dh) {
      // RGBA8 front+back color + 24/8 depth-stencil
      rtBytes += dw * dh * 12;
    }
  }

  geoBytes += instBytes;
  const rm = (typeof renderer !== 'undefined' && renderer && renderer.info) ? renderer.info.memory : null;
  texList.sort((a, b) => b[1] - a[1]);
  const topN = detailed ? 20 : 6;
  const vram = {
    totalMB: +((texBytes + geoBytes + rtBytes) / 1048576).toFixed(1),
    texMB: +(texBytes / 1048576).toFixed(1),
    geoMB: +(geoBytes / 1048576).toFixed(1),
    rtMB: +(rtBytes / 1048576).toFixed(1),
    texCount,
    geoCount,
    glTex: rm ? rm.textures : 0,
    glGeo: rm ? rm.geometries : 0,
    dupTex: dupTexCount,
    dupTexMB: +(dupTexBytes / 1048576).toFixed(1),
    topTex: texList.slice(0, topN).map(x => [x[0], +(x[1] / 1048576).toFixed(2), x[2]]),
  };
  if (detailed) {
    geoList.sort((a, b) => b[1] - a[1]);
    vram.topGeo = geoList.slice(0, 15).map(x => [x[0], +(x[1] / 1048576).toFixed(2)]);
    vram.instMB = +(instBytes / 1048576).toFixed(2);
  }
  out.vram = vram;
  TK_MEM_LAST = out;
  return out;
}

function toggleProf() {
  if (TK_PROF) {
    TK_PROF = null;
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) PHYS_WORLD.doProfiling = false;
    if (typeof uiToast === 'function') uiToast('PERF HUD OFF');
  } else {
    TK_PROF = {};
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) PHYS_WORLD.doProfiling = true;
    sampleMemoryStats(false);
    if (typeof uiToast === 'function') uiToast('PERF HUD ON', 'per-system ms · RAM/VRAM · draw calls');
  }
}

if (TK_PROF && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) PHYS_WORLD.doProfiling = true;
let _profT = 0;
let _frameStart = 0;
let _prevFrameStart = 0;
let _prevFrameEnd = 0;
let _activeStreak = 0;
const _frameBuf = {};
function _resetFrameBuf() {
  for (const k in _frameBuf) _frameBuf[k] = 0;
}
function profMark(name) {
  const n = performance.now();
  const d = n - _profT;
  _frameBuf[name] = (_frameBuf[name] || 0) + d;
  if (TK_PROF) TK_PROF[name] = (TK_PROF[name] || 0) + d;
  _profT = n;
}
function profSubMark(name, dt) {
  _frameBuf[name] = (_frameBuf[name] || 0) + dt;
  if (TK_PROF) TK_PROF[name] = (TK_PROF[name] || 0) + dt;
}
function _countAwakeBodies() {
  if (typeof PHYS_WORLD === 'undefined' || !PHYS_WORLD || !PHYS_WORLD.bodies) return 0;
  let aw = 0;
  const DYN = CANNON.Body.DYNAMIC, SLP = CANNON.Body.SLEEPING;
  for (let i = 0; i < PHYS_WORLD.bodies.length; i++) {
    const b = PHYS_WORLD.bodies[i];
    if (b.type === DYN && b.sleepState !== SLP) aw++;
  }
  return aw;
}
function profEndFrame(active, time, dt) {
  const now = performance.now();
  const workMs = now - _frameStart;
  const gapMs = _prevFrameStart ? (_frameStart - _prevFrameStart) : workMs;
  const betweenMs = _prevFrameEnd ? Math.max(0, _frameStart - _prevFrameEnd) : 0;
  _inFrame = false;

  if (!active || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) {
    _activeStreak = 0;
    _asyncEvents.length = 0;
    _prevFrameStart = _frameStart;
    _prevFrameEnd = now;
    return;
  }
  _activeStreak++;

  // Skip the first 3 frames after unpausing / pointer-lock resume so menu pauses
  // never log fake multi-second hitches. Use workMs + betweenMs (not _frameStart - _prevFrameStart)
  // so a slow frame's own workMs is never double-counted onto the next normal frame.
  const ownMs = workMs + betweenMs;
  const validGap = _activeStreak >= 4 && ownMs < 15000;
  const effectiveMs = validGap ? ownMs : workMs;

  if (effectiveMs > TK_FRAME_MAX) TK_FRAME_MAX = effectiveMs;
  if (workMs > TK_FRAME_WORK_MAX) TK_FRAME_WORK_MAX = workMs;

  // Accumulate 5s summary stats
  TK_SUM.frames++;
  if (effectiveMs > TK_SUM.maxGap) TK_SUM.maxGap = effectiveMs;
  if (workMs > TK_SUM.maxWork) TK_SUM.maxWork = workMs;
  for (const k in _frameBuf) {
    if (k.indexOf('sub:') === 0) continue;
    TK_SUM.ms[k] = (TK_SUM.ms[k] || 0) + _frameBuf[k];
  }

  const thresh = TK_PROF ? 50 : 80;
  if (validGap && effectiveMs >= thresh) {
    TK_SUM.hitches++;
    if (effectiveMs >= 200) TK_SUM.bigHitches++;

    const top = [];
    for (const k in _frameBuf) {
      const v = _frameBuf[k];
      if (v >= 1) top.push([k, v]);
    }
    top.sort((a, b) => b[1] - a[1]);
    const ri = (typeof renderer !== 'undefined' && renderer && renderer.info) ? renderer.info.render : null;
    const rm = (typeof renderer !== 'undefined' && renderer && renderer.info) ? renderer.info.memory : null;
    const asyncSnap = _asyncEvents.length ? _asyncEvents.slice() : null;

    if (!TK_HITCH_PEAK || effectiveMs > TK_HITCH_PEAK.total) {
      TK_HITCH_PEAK = {
        total: effectiveMs,
        workMs,
        betweenMs,
        top: top.slice(0, 5),
        async: asyncSnap,
        dc: ri ? ri.calls : 0,
        tri: ri ? ri.triangles : 0,
      };
    }

    const rec = {
      type: 'hitch',
      sid: TK_PROF_SESSION,
      t: Date.now(),
      up: +time.toFixed(1),
      gfx: typeof gfxTierName === 'function' ? gfxTierName() : 'medium',
      ms: +effectiveMs.toFixed(1),
      work: +workMs.toFixed(1),
      gap: +gapMs.toFixed(1),
      between: +betweenMs.toFixed(1),
      top: top.slice(0, 6).map(p => [p[0], +p[1].toFixed(1)]),
      dc: ri ? ri.calls : 0,
      tri: ri ? ri.triangles : 0,
      awake: _countAwakeBodies(),
    };
    if (asyncSnap) rec.async = asyncSnap;
    if (rm) rec.mem = { g: rm.geometries, t: rm.textures };
    if (effectiveMs >= 200 && (TK_PROF || TK_PROF_REMOTE)) {
      const ms = sampleMemoryStats(false);
      if (ms.ram) rec.ram = ms.ram;
      if (ms.vram) rec.vram = { totalMB: ms.vram.totalMB, texMB: ms.vram.texMB, geoMB: ms.vram.geoMB, rtMB: ms.vram.rtMB, dupTex: ms.vram.dupTex };
    }
    if (typeof player !== 'undefined' && player && player.pos) {
      rec.pos = [+player.pos.x.toFixed(1), +player.pos.y.toFixed(1), +player.pos.z.toFixed(1)];
    }
    profQueueSend(rec, effectiveMs >= 150);
  }

  // Emit a compact 5-second rolling session summary when profiler/telemetry is active
  if ((TK_PROF || TK_PROF_REMOTE) && now - TK_SUM.start >= 5000 && TK_SUM.frames > 0) {
    const durS = (now - TK_SUM.start) / 1000;
    const ri = (typeof renderer !== 'undefined' && renderer && renderer.info) ? renderer.info.render : null;
    const rm = (typeof renderer !== 'undefined' && renderer && renderer.info) ? renderer.info.memory : null;
    const avgMs = {};
    for (const k in TK_SUM.ms) {
      const v = TK_SUM.ms[k] / TK_SUM.frames;
      if (v >= 0.1) avgMs[k] = +v.toFixed(2);
    }
    const memSnap = sampleMemoryStats(false);
    const sumRec = {
      type: 'summary',
      sid: TK_PROF_SESSION,
      t: Date.now(),
      up: +time.toFixed(1),
      gfx: typeof gfxTierName === 'function' ? gfxTierName() : 'medium',
      fps: Math.round(TK_SUM.frames / durS),
      maxGap: +TK_SUM.maxGap.toFixed(1),
      maxWork: +TK_SUM.maxWork.toFixed(1),
      hitches: TK_SUM.hitches,
      bigHitches: TK_SUM.bigHitches,
      ms: avgMs,
      dc: ri ? ri.calls : 0,
      tri: ri ? ri.triangles : 0,
      dpr: (typeof renderer !== 'undefined' && renderer && renderer.getPixelRatio) ? +renderer.getPixelRatio().toFixed(2) : 0,
      awake: _countAwakeBodies(),
    };
    if (rm) sumRec.mem = { g: rm.geometries, t: rm.textures };
    if (memSnap.ram) sumRec.ram = memSnap.ram;
    if (memSnap.vram) sumRec.vram = memSnap.vram;
    if (typeof player !== 'undefined' && player && player.pos) {
      sumRec.pos = [+player.pos.x.toFixed(1), +player.pos.y.toFixed(1), +player.pos.z.toFixed(1)];
    }
    profQueueSend(sumRec, false);
    TK_SUM.frames = 0;
    TK_SUM.start = now;
    TK_SUM.maxGap = 0;
    TK_SUM.maxWork = 0;
    TK_SUM.hitches = 0;
    TK_SUM.bigHitches = 0;
    for (const k in TK_SUM.ms) delete TK_SUM.ms[k];
  }

  _asyncEvents.length = 0;
  _prevFrameStart = _frameStart;
  _prevFrameEnd = now;
}

function loop() {
  requestAnimationFrame(loop);
  const rawDt = Math.min(clock.getDelta(), 0.05);
  const time = clock.elapsedTime;
  let dt = rawDt;

  _frameStart = _profT = performance.now();
  _inFrame = true;
  _resetFrameBuf();
  const active = uiStartedFlag() && !isPaused();
  const timePaused = typeof window !== 'undefined' && !!window.TIME_PAUSE;
  if (active && timePaused) {
    // Dev photo-mode / pose-inspection freeze: keep camera look & WASD + hover
    // navigation alive without draining TK energy, while halting physics, AI,
    // animation mixers, vehicles, projectiles, and damage/knockback.
    const savedTk = (typeof tk !== 'undefined' && tk) ? tk.energy : null;
    updatePlayer(rawDt, time);
    if (savedTk !== null && typeof tk !== 'undefined' && tk) tk.energy = savedTk;
    profMark('player');

    updateWorld(player.pos, 0);
    profMark('world');
    updateLighting(0, time, player.pos.x, player.pos.y, player.pos.z);
    updateProps(player.pos);
    if (typeof updatePhCulling === 'function') updatePhCulling(player.pos.x, player.pos.z, 0);
    profMark('lightProps');
    if (typeof audioUpdateAmbience === 'function') {
      audioUpdateAmbience(0, 0, 0, false, 0, { paused: true });
    }
  } else if (active) {
    if (_hitStopT > 0) {
      _hitStopT = Math.max(0, _hitStopT - rawDt);
      dt = rawDt * 0.06;
    }
    updatePlayer(dt, time);
    if (typeof updateTraversal === 'function') updateTraversal(dt, time);
    profMark('player');
    updateTK(dt, time);
    profMark('tk');

    // physics step (fixed 60Hz; drop to 1 substep on slow frames to prevent spiral-of-death)
    PHYS_WORLD.step(1 / 60, dt, dt > 0.026 ? 1 : 2);
    if (typeof stepPhysicsStability === 'function') stepPhysicsStability(dt);
    if (TK_PROF) { let aw = 0; for (const b of PHYS_WORLD.bodies) if (b.type === CANNON.Body.DYNAMIC && b.sleepState !== CANNON.Body.SLEEPING) aw++; TK_PROF.awake = (TK_PROF.awake || 0) + aw; }
    profMark('physics');
    updatePropPhysics(dt);
    if (typeof updateStructuralAssemblies === 'function') updateStructuralAssemblies(dt);
    if (typeof updateDestructionTiers === 'function') updateDestructionTiers(dt, time);
    if (typeof updateVoronoiFracture === 'function') updateVoronoiFracture(dt);
    if (typeof updateWorldDressing === 'function') updateWorldDressing(dt);
    updateInventory(dt);
    updateNaturePhysics(dt);
    updateDrones(dt, player.pos, time);
    updateSentries(dt, time);
    if (typeof updateOccupation === 'function') updateOccupation(dt);
    profMark('propsInv');
    updateEnemies(dt, time, player.pos);
    profMark('enemies');
    if (typeof updateAxes === 'function') updateAxes(dt);
    if (typeof carsUpdate === 'function' && typeof cars !== 'undefined' && cars.length) carsUpdate(dt, time);
    if (typeof updateMassPin === 'function') updateMassPin(dt, time);
    updateCamps(dt);
    if (typeof updateIceGiants === 'function') updateIceGiants(dt, time, player.pos);
    updateEnvironment(dt, time);
    profMark('env');
    updateSettlement(dt, time);
    updateStory();
    profMark('settle');

    updateWorld(player.pos, dt);
    profMark('world');
    updateLighting(dt, time, player.pos.x, player.pos.y, player.pos.z);
    updateProps(player.pos);
    if (typeof updateBrutalistUtilityPoles === 'function') updateBrutalistUtilityPoles(dt, time);
    if (typeof updatePhCulling === 'function') updatePhCulling(player.pos.x, player.pos.z, dt);
    profMark('lightProps');
    updateFX(rawDt);
    updateDamageNumbers(rawDt);
    if (typeof audioUpdateAmbience === 'function') {
      const heldMass = (typeof tk !== 'undefined' && tk.held && tk.held.rec) ? (tk.held.rec.mass || 20) : 0;
      const rainF = (typeof weather !== 'undefined' && weather) ? (weather.rainF || 0) : 0;
      const speaking = (typeof isIntroSpeaking === 'function' && isIntroSpeaking()) ||
                       (typeof isEastForestSpeaking === 'function' && isEastForestSpeaking()) ||
                       (typeof isNorthLiaisonSpeaking === 'function' && isNorthLiaisonSpeaking());
      audioUpdateAmbience(rawDt, rainF, Math.hypot(player.vel.x, player.vel.z), !!player.hover, heldMass, {
        z: player.pos.z,
        speaking,
        paused: false,
      });
    }
    profMark('fx');
  } else if (typeof audioUpdateAmbience === 'function') {
    const introLive = !timePaused && typeof INTRO !== 'undefined' && INTRO && INTRO.active;
    const efCutLive = !timePaused && typeof isEastForestCutsceneActive === 'function' && isEastForestCutsceneActive();
    const nlLive = !timePaused && typeof isNorthLiaisonActive === 'function' && isNorthLiaisonActive();
    if (introLive || efCutLive || nlLive) {
      const rainF = (typeof weather !== 'undefined' && weather) ? (weather.rainF || 0) : 0;
      const speaking = (typeof isIntroSpeaking === 'function' && isIntroSpeaking()) ||
                       (typeof isEastForestSpeaking === 'function' && isEastForestSpeaking()) ||
                       (typeof isNorthLiaisonSpeaking === 'function' && isNorthLiaisonSpeaking());
      audioUpdateAmbience(rawDt, rainF, introLive ? 2.08 : 0, false, 0, {
        z: player && player.pos ? player.pos.z : 730,
        speaking,
        paused: false,
      });
    } else {
      audioUpdateAmbience(0, 0, 0, false, 0, { paused: true });
    }
  }
  if (typeof pumpBuildingQueue === 'function') pumpBuildingQueue();
  // intro cutscene runs even before uiStarted resolves its first frames —
  // it owns the camera until it hands control back
  if (!timePaused && typeof updateSouthRiver === 'function') updateSouthRiver(dt, time);
  if (!timePaused && typeof updateEastForest === 'function') updateEastForest(dt, time);
  if (!timePaused && typeof updateNorthLiaison === 'function') updateNorthLiaison(dt, time);
  if (!timePaused && typeof updateEllis === 'function') updateEllis(dt, time);
  if (!timePaused && typeof updateOutposts === 'function') updateOutposts(dt, time);
  if (!timePaused && typeof updateIntro === 'function') updateIntro(dt, time);
  profMark('queue');
  flushInstanceUpdates();
  profMark('flush');
  uiUpdate(timePaused ? rawDt : dt);
  profMark('ui');
  if (typeof pumpTextureUploads === 'function') pumpTextureUploads(active ? 2 : 6);
  renderFrame();
  profMark('render');
  profEndFrame(active, time, dt);
}

// ui.js owns these flags — tiny accessors here
function uiStartedFlag() { return typeof uiStarted !== 'undefined' && uiStarted; }
function isPaused() {
  return document.pointerLockElement !== renderer.domElement;
}

// Restore the destructible world to its pristine state while keeping the
// character: position, vitals, TK mastery, and gathered resources all stay.
// Order matters — terrain first (heightAt feeds everything), then buildings
// (their collision grid gates nature/prop placement), then the rest.
function resetWorld() {
  if (typeof releaseAllHolds === 'function') releaseAllHolds();
  if (tk.held) releaseHeld(0);
  tk.target = null;
  if (typeof inventoryReset === 'function') inventoryReset();
  if (typeof resetTerrain === 'function') resetTerrain();
  if (typeof resetStructuralAssemblies === 'function') resetStructuralAssemblies();
  if (typeof disposeDestructionTiers === 'function') disposeDestructionTiers();
  if (typeof resetVoronoiFracture === 'function') resetVoronoiFracture();
  if (typeof disposeMasterPlanScene === 'function') disposeMasterPlanScene();
  if (typeof purgeAllWorldMeshes === 'function') purgeAllWorldMeshes();
  if (typeof MASTER_PLANNER !== 'undefined') MASTER_PLANNER.evaluateGlobalPlan({ force: true });
  if (typeof buildMasterPlanCity === 'function') buildMasterPlanCity();
  if (typeof initSouthRiver === 'function') initSouthRiver();
  if (typeof initNorthLiaison === 'function') initNorthLiaison();
  if (typeof initEllis === 'function') initEllis();
  if (typeof resetTkProgressionWorld === 'function') resetTkProgressionWorld();
  if (typeof resetEnemies === 'function') resetEnemies();
  if (typeof resetOutposts === 'function') resetOutposts();
  if (typeof resetEnforcerVehicles === 'function') resetEnforcerVehicles();
  if (typeof sentryStandDown === 'function') sentryStandDown();
  if (typeof occupationResetAlert === 'function') occupationResetAlert();
  if (typeof resetShockwaves === 'function') resetShockwaves();
  if (typeof resetFX === 'function') resetFX();
  if (typeof resetDamageNumbers === 'function') resetDamageNumbers();
  if (typeof resetTraversal === 'function') resetTraversal();
  if (typeof resetMassPin === 'function') resetMassPin();
  _hitStopT = 0;
  uiToast('WORLD RESET', 'master plan city restored');
}

requestAnimationFrame(loop);
