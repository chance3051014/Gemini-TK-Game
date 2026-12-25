// ============================================================================
// outposts.js — Brutalist Quarantine Wall, Collapsible Gatehouse,
//               Reserve Depot & Interruptible Radio Outposts
//
// Builds:
//   1. Outpost A — Quarantine Wall & Guarded Gate (z = 315.0, x = -140..+140):
//        • Towering raw concrete wall (~9 m tall, dark plinth, buttresses,
//          top railing/barbed-wire silhouette, floodlight masts, stencil strip)
//        • Main steel sliding road barrier at x = 0 (portal frame story_protected)
//        • Collapsible elevated gatehouse (deck top y = 5.05) on 4 destructible
//          load-bearing pillars; breaking 2+ collapses it under Cannon.js physics
//        • 3 real entry routes:
//            (1) Stealth breach: east side gap x = 82..92 (open walkable 84.7..89.3)
//            (2) Physics breach: west cracked weak panel x = -28..-20
//            (3) Head-on combat: 3 guards (1 deck rifleman + 2 apron enforcers)
//   2. Outpost B — Reserve Depot (x = 58.0, z = 219.5; x = 46..70, z = 212.5..226.5):
//        • Fortified concrete yard + comms hut + 3 living reserve guards
//          acting as the TRUE reinforcement source (zero clones spawned)
//   3. Interruptible 5.0 s radio call + real travel reinforcements (~26-28 s)
//      + swarm suppression inside outpost zones + minimal brutalist HUD pill.
//
// Exposes window.OUTPOSTS, initOutposts, updateOutposts, resetOutposts,
// outpostFloorAt, outpostsSuppressSwarmAt.
// ============================================================================

(function (global) {
  'use strict';

  const OUTPOST_CFG = {
    outpostA: {
      id: 'outpost_a',
      name: 'Quarantine Gate',
      wallZ: 315.0,
      xMin: -140.0,
      xMax: 140.0,
      wallHeight: 9.0,
      wallDepth: 2.4,
      gateHalfW: 7.2,
      gateHeight: 4.6,
      deckX: 0.0,
      deckZ: 318.4,
      deckW: 13.0,
      deckD: 5.2,
      deckTopY: 5.05,
      deckSlabH: 0.65,
      pillarW: 0.78,
      pillarH: 4.45,
      stealthX0: 82.0,
      stealthX1: 92.0,
      stealthGapX0: 84.7,
      stealthGapX1: 89.3,
      weakX0: -28.0,
      weakX1: -20.0,
      weakH: 5.2,
      suppressRadius: 95.0,
      radioDuration: 5.0,
      radioRetryCd: 2.8,
      radioRange: 58.0,
      radioStaggerDmg: 18.0,
    },
    outpostB: {
      id: 'outpost_b',
      name: 'Reserve Depot',
      cx: 58.0,
      cz: 219.5,
      xMin: 46.0,
      xMax: 70.0,
      zMin: 212.5,
      zMax: 226.5,
      wallH: 2.8,
      wallT: 0.75,
      suppressRadius: 75.0,
      dispatchSpeed: 5.4,
    },
  };

  // ---------- Module Runtime State ----------
  let _root = null;
  let _mats = null;
  let _opAabbs = [];
  let _opBodies = [];
  let _rubbleChunks = [];
  let _looseProps = [];
  let _radioSpriteMat = null;
  let _statusEl = null;
  let _audioCtxRef = null;
  let _built = false;

  let _outpostA = null;
  let _outpostB = null;

  function _emptyState() {
    const a = OUTPOST_CFG.outpostA;
    const b = OUTPOST_CFG.outpostB;
    return {
      outpostA: {
        id: a.id,
        name: a.name,
        pos: { x: 0, z: a.wallZ },
        bounds: { xMin: a.xMin, xMax: a.xMax, zMin: a.wallZ - 2.0, zMax: a.wallZ + 10.0 },
        gate: { x: 0, z: a.wallZ, halfW: a.gateHalfW, height: a.gateHeight, open: false },
        gatehouse: { x: a.deckX, z: a.deckZ, w: a.deckW, d: a.deckD, deckTopY: a.deckTopY, collapsed: false, struct: null },
        stealthBreach: { x0: a.stealthX0, x1: a.stealthX1, gapX0: a.stealthGapX0, gapX1: a.stealthGapX1, z: a.wallZ },
        weakPanel: { x0: a.weakX0, x1: a.weakX1, cx: (a.weakX0 + a.weakX1) * 0.5, z: a.wallZ, h: a.weakH, broken: false, surf: null },
        guards: [],
        reinforcements: [],
        radioCaller: null,
        radioTimer: 0,
        radioStartHp: 0,
        radioNextBeep: 5.0,
        radioRetryCd: 0,
        radioCompleted: false,
        cleared: false,
        clearToasted: false,
        suppressRadius: a.suppressRadius,
      },
      outpostB: {
        id: b.id,
        name: b.name,
        pos: { x: b.cx, z: b.cz },
        bounds: { xMin: b.xMin, xMax: b.xMax, zMin: b.zMin, zMax: b.zMax },
        guards: [],
        cleared: false,
        clearToasted: false,
        suppressRadius: b.suppressRadius,
      },
    };
  }

  // Internal gate animation & tracking state
  let _gateLeaf = null;      // { mesh, body, aabb, initX, targetX, open, progress }
  let _gatehouseWasCollapsed = false;
  let _weakPanelWasBroken = false;
  let _baseY = 0;
  let _depotBaseY = 0;

  // ---------- Utility Helpers ----------
  function _surfaceY(x, z) {
    if (typeof surfaceHeightAt === 'function') {
      const y = surfaceHeightAt(x, z);
      if (Number.isFinite(y)) return y;
    }
    if (typeof southRiverSurfaceY === 'function') {
      const y = southRiverSurfaceY(x, z);
      if (Number.isFinite(y)) return y;
    }
    if (typeof heightAt === 'function') {
      const y = heightAt(x, z);
      if (Number.isFinite(y)) return y;
    }
    return 0;
  }

  function _rng(seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function _distXZ(ax, az, bx, bz) {
    return Math.hypot(ax - bx, az - bz);
  }

  function _physWorld() {
    if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) return PHYS_WORLD;
    return null;
  }

  function _addStaticBox(cx, cy, cz, w, h, d) {
    const aabb = {
      minX: cx - w * 0.5,
      maxX: cx + w * 0.5,
      minZ: cz - d * 0.5,
      maxZ: cz + d * 0.5,
      y0: cy - h * 0.5,
      y1: cy + h * 0.5,
      minY: cy - h * 0.5,
      maxY: cy + h * 0.5,
    };
    if (typeof STATIC_AABBS !== 'undefined' && Array.isArray(STATIC_AABBS)) {
      STATIC_AABBS.push(aabb);
      _opAabbs.push(aabb);
    }
    let body = null;
    const pw = _physWorld();
    if (pw && typeof CANNON !== 'undefined') {
      body = new CANNON.Body({ mass: 0 });
      body.addShape(new CANNON.Box(new CANNON.Vec3(w * 0.5, h * 0.5, d * 0.5)));
      body.position.set(cx, cy, cz);
      body._staticAabb = aabb;
      pw.addBody(body);
      _opBodies.push(body);
    }
    return { body, aabb };
  }

  function _disableBox(body, aabb) {
    const pw = _physWorld();
    if (body && pw) {
      try { pw.removeBody(body); } catch (_) {}
    }
    const b = aabb || (body && body._staticAabb);
    if (b) {
      if (!b._opSaved) {
        b._opSaved = { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ, y0: b.y0, y1: b.y1, minY: b.minY, maxY: b.maxY };
      }
      b.minX = 1e9; b.maxX = -1e9; b.minZ = 1e9; b.maxZ = -1e9;
      b.y0 = -1e9; b.y1 = -1e9; b.minY = -1e9; b.maxY = -1e9;
    }
  }

  // ---------- Cached Procedural Brutalist Textures & Materials ----------
  function _makeTex(w, h, drawFn, repX, repY, isColor) {
    if (typeof document === 'undefined' || !document.createElement) return null;
    if (typeof THREE === 'undefined' || typeof THREE.CanvasTexture !== 'function') return null;
    const c = document.createElement('canvas');
    if (!c) return null;
    c.width = w;
    c.height = h;
    const ctx = c.getContext && c.getContext('2d');
    if (!ctx || typeof ctx.fillRect !== 'function') return null;
    drawFn(ctx, w, h);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    if (repX || repY) tex.repeat.set(repX || 1, repY || 1);
    if (isColor && typeof THREE.sRGBEncoding !== 'undefined') tex.encoding = THREE.sRGBEncoding;
    tex.needsUpdate = true;
    return tex;
  }

  function _getMaterials() {
    if (_mats) return _mats;

    // 1. Raw poured brutalist concrete (formwork seams, tie holes, vertical rain streaks)
    const wallTex = _makeTex(256, 256, (ctx, w, h) => {
      const r = _rng(4011);
      ctx.fillStyle = '#6e7173';
      ctx.fillRect(0, 0, w, h);
      // Formwork horizontal lift seams & subtle tonal bands
      for (let i = 0; i < 4; i++) {
        const y0 = i * (h / 4);
        const shade = Math.round((r() - 0.5) * 14);
        ctx.fillStyle = `rgb(${110 + shade},${113 + shade},${115 + shade})`;
        ctx.fillRect(0, y0, w, h / 4);
        ctx.fillStyle = 'rgba(34,36,38,0.42)';
        ctx.fillRect(0, y0, w, 2);
      }
      // Fine aggregate speckle
      for (let i = 0; i < 900; i++) {
        const px = r() * w, py = r() * h;
        const a = 0.05 + r() * 0.11;
        ctx.fillStyle = r() > 0.5 ? `rgba(175,178,180,${a})` : `rgba(42,44,46,${a})`;
        ctx.fillRect(px, py, 2 + r() * 2, 1 + r() * 2);
      }
      // Vertical rain grime streaks
      for (let i = 0; i < 24; i++) {
        const sx = r() * w;
        const sw = 3 + r() * 11;
        const grad = ctx.createLinearGradient(0, 0, 0, h * (0.4 + r() * 0.6));
        grad.addColorStop(0, `rgba(38,40,42,${0.22 + r() * 0.18})`);
        grad.addColorStop(1, 'rgba(38,40,42,0.0)');
        ctx.fillStyle = grad;
        ctx.fillRect(sx, 0, sw, h);
      }
      // Formwork tie-holes
      ctx.fillStyle = 'rgba(26,28,30,0.68)';
      for (let iy = 0; iy < 4; iy++) {
        for (let ix = 0; ix < 4; ix++) {
          ctx.beginPath();
          ctx.arc(ix * 64 + 32, iy * 64 + 32, 3.0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }, 1, 1, true);

    // 2. Dark damp concrete plinth
    const plinthTex = _makeTex(256, 256, (ctx, w, h) => {
      const r = _rng(4079);
      ctx.fillStyle = '#3c3f42';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 600; i++) {
        const a = 0.06 + r() * 0.12;
        ctx.fillStyle = r() > 0.5 ? `rgba(82,85,88,${a})` : `rgba(22,24,26,${a})`;
        ctx.fillRect(r() * w, r() * h, 3 + r() * 5, 2 + r() * 4);
      }
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, 'rgba(20,22,24,0.12)');
      grad.addColorStop(1, 'rgba(18,20,22,0.48)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }, 1, 1, true);

    // 3. Stark brutalist stencil warning strip
    const stencilTex = _makeTex(512, 96, (ctx, w, h) => {
      ctx.fillStyle = '#5d6062';
      ctx.fillRect(0, 0, w, h);
      // Hazard chevron bars left & right
      ctx.fillStyle = '#b4943e';
      ctx.fillRect(0, 0, w, 14);
      ctx.fillRect(0, h - 14, w, 14);
      ctx.fillStyle = '#1d2022';
      for (let x = -24; x < w + 24; x += 28) {
        ctx.beginPath();
        ctx.moveTo(x, 0); ctx.lineTo(x + 14, 0); ctx.lineTo(x + 6, 14); ctx.lineTo(x - 8, 14);
        ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x, h - 14); ctx.lineTo(x + 14, h - 14); ctx.lineTo(x + 6, h); ctx.lineTo(x - 8, h);
        ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = '#e5e2d8';
      ctx.font = 'bold 21px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('QUARANTINE SECTOR 04 // AUTHORIZED ACCESS ONLY', w * 0.5, h * 0.5 + 1);
    }, 1, 1, true);
    if (stencilTex) {
      stencilTex.wrapS = THREE.ClampToEdgeWrapping;
      stencilTex.wrapT = THREE.ClampToEdgeWrapping;
    }

    // 4. Reserve depot placard
    const depotStencilTex = _makeTex(512, 96, (ctx, w, h) => {
      ctx.fillStyle = '#363a3e';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#9e843d';
      ctx.lineWidth = 4;
      ctx.strokeRect(4, 4, w - 8, h - 8);
      ctx.fillStyle = '#dcd8ce';
      ctx.font = 'bold 24px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('SECTOR 04 RESERVE // UNIT B', w * 0.5, h * 0.5 + 1);
    }, 1, 1, true);
    if (depotStencilTex) {
      depotStencilTex.wrapS = THREE.ClampToEdgeWrapping;
      depotStencilTex.wrapT = THREE.ClampToEdgeWrapping;
    }

    // 5. Fractured / cracked weak wall panel (diegetic physics breach signifier)
    const weakTex = _makeTex(256, 256, (ctx, w, h) => {
      const r = _rng(4219);
      ctx.fillStyle = '#626360';
      ctx.fillRect(0, 0, w, h);
      // Darker spalled blotches
      for (let i = 0; i < 420; i++) {
        const a = 0.08 + r() * 0.16;
        ctx.fillStyle = r() > 0.45 ? `rgba(48,46,43,${a})` : `rgba(148,144,136,${a})`;
        ctx.fillRect(r() * w, r() * h, 4 + r() * 10, 3 + r() * 8);
      }
      // Subtle rust bleed near fractures
      ctx.fillStyle = 'rgba(104,64,40,0.34)';
      ctx.fillRect(72, 68, 108, 118);
      // Pale concrete spall halo around main cracks
      const drawCrack = (pts, col, lw) => {
        ctx.strokeStyle = col;
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
      };
      const c1 = [[18, 22], [68, 72], [116, 108], [132, 162], [184, 210], [238, 240]];
      const c2 = [[198, 18], [164, 86], [116, 108], [88, 168], [46, 232]];
      const c3 = [[116, 108], [182, 126], [232, 152]];
      const c4 = [[68, 72], [44, 134], [22, 178]];
      for (const c of [c1, c2, c3, c4]) drawCrack(c, 'rgba(170,166,158,0.45)', 12);
      for (const c of [c1, c2, c3, c4]) drawCrack(c, '#1c1d1f', 5.5);
      for (const c of [c1, c2]) drawCrack(c, '#0e0f10', 2.8);
      // Exposed rebar streaks inside center spall
      ctx.strokeStyle = '#6c422c';
      ctx.lineWidth = 3;
      for (let rx = 104; rx <= 148; rx += 14) {
        ctx.beginPath(); ctx.moveTo(rx, 92); ctx.lineTo(rx, 148); ctx.stroke();
      }
    }, 1, 1, true);
    if (weakTex) {
      weakTex.wrapS = THREE.ClampToEdgeWrapping;
      weakTex.wrapT = THREE.ClampToEdgeWrapping;
    }

    // 6. Chain-link alpha texture for torn stealth breach fence
    const fenceTex = _makeTex(128, 128, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      ctx.strokeStyle = '#6a7074';
      ctx.lineWidth = 2.6;
      const step = 16;
      for (let i = -h; i < w + h; i += step) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + h, h); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(i + h, 0); ctx.lineTo(i, h); ctx.stroke();
      }
    }, 2, 2, false);

    // 7. Steel sliding gate ribbing texture
    const gateTex = _makeTex(256, 128, (ctx, w, h) => {
      ctx.fillStyle = '#33383e';
      ctx.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 16) {
        ctx.fillStyle = 'rgba(20,23,26,0.45)';
        ctx.fillRect(x, 0, 5, h);
        ctx.fillStyle = 'rgba(84,90,96,0.22)';
        ctx.fillRect(x + 6, 0, 3, h);
      }
      // Low muted hazard stripe band
      ctx.fillStyle = '#a48739';
      ctx.fillRect(0, h - 26, w, 18);
      ctx.fillStyle = '#1f2224';
      for (let x = -20; x < w + 20; x += 28) {
        ctx.beginPath();
        ctx.moveTo(x, h - 26); ctx.lineTo(x + 14, h - 26); ctx.lineTo(x + 6, h - 8); ctx.lineTo(x - 8, h - 8);
        ctx.closePath(); ctx.fill();
      }
    }, 2, 1, true);

    const std = (opts) => new THREE.MeshStandardMaterial(opts);
    _mats = {
      wall: std({ color: 0xffffff, map: wallTex || null, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.36 }),
      wallPlain: std({ color: 0x6e7173, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.36 }),
      plinth: std({ color: 0xffffff, map: plinthTex || null, roughness: 0.95, metalness: 0.0, envMapIntensity: 0.32 }),
      stencil: std({ color: 0xffffff, map: stencilTex || null, roughness: 0.88, metalness: 0.0, envMapIntensity: 0.34 }),
      depotStencil: std({ color: 0xffffff, map: depotStencilTex || null, roughness: 0.88, metalness: 0.0, envMapIntensity: 0.34 }),
      weakPanel: std({ color: 0xffffff, map: weakTex || null, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.36 }),
      steel: std({ color: 0x33383e, roughness: 0.72, metalness: 0.25, envMapIntensity: 0.45 }),
      gate: std({ color: 0xffffff, map: gateTex || null, roughness: 0.74, metalness: 0.28, envMapIntensity: 0.44 }),
      rebar: std({ color: 0x5c3d2e, roughness: 0.88, metalness: 0.15, envMapIntensity: 0.30 }),
      pillar: std({ color: 0x64676a, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.36 }),
      lampGlow: std({ color: 0xfff0cc, emissive: 0xffd28a, emissiveIntensity: 0.85, roughness: 0.4, metalness: 0.0 }),
      chainLink: std({
        color: 0x7a8286,
        map: fenceTex || null,
        transparent: true,
        alphaTest: fenceTex ? 0.35 : 0.0,
        opacity: fenceTex ? 1.0 : 0.55,
        side: THREE.DoubleSide,
        roughness: 0.78,
        metalness: 0.25,
      }),
      shrub: std({ color: 0x3b4a34, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.28 }),
      rubble: std({ color: 0x5f6160, roughness: 0.95, metalness: 0.0, envMapIntensity: 0.32 }),
      yardPad: std({ color: 0x525558, roughness: 0.96, metalness: 0.0, envMapIntensity: 0.28 }),
    };
    if (!wallTex) _mats.wall.color.setHex(0x6e7173);
    if (!plinthTex) _mats.plinth.color.setHex(0x3c3f42);
    if (!stencilTex) _mats.stencil.color.setHex(0x9a884c);
    if (!depotStencilTex) _mats.depotStencil.color.setHex(0x565a5e);
    if (!weakTex) _mats.weakPanel.color.setHex(0x585753);
    if (!gateTex) _mats.gate.color.setHex(0x33383e);
    return _mats;
  }

  function _getRadioSpriteMat() {
    if (_radioSpriteMat) return _radioSpriteMat;
    if (typeof document === 'undefined' || !document.createElement) return null;
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const g = c.getContext && c.getContext('2d');
    if (!g) return null;
    g.clearRect(0, 0, 64, 64);
    g.beginPath();
    g.moveTo(32, 6); g.lineTo(58, 32); g.lineTo(32, 58); g.lineTo(6, 32);
    g.closePath();
    g.fillStyle = 'rgba(28,16,8,0.92)';
    g.fill();
    g.lineWidth = 3.5;
    g.strokeStyle = '#ff9c38';
    g.stroke();
    // Minimal radio signal arcs
    g.strokeStyle = '#ffbe62';
    g.lineWidth = 3;
    g.beginPath(); g.arc(32, 34, 8, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
    g.beginPath(); g.arc(32, 34, 15, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
    g.fillStyle = '#ffbe62';
    g.beginPath(); g.arc(32, 36, 3.2, 0, Math.PI * 2); g.fill();
    const tex = new THREE.CanvasTexture(c);
    _radioSpriteMat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    return _radioSpriteMat;
  }

  // Subtle restrained Web Audio radio beep (zero error in headless/muted)
  function _playRadioBeep(isCancel) {
    try {
      if (typeof audioIsMuted === 'function' && audioIsMuted()) return;
      const AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return;
      if (!_audioCtxRef) _audioCtxRef = new AC();
      if (_audioCtxRef.state === 'suspended') return;
      const t = _audioCtxRef.currentTime;
      const osc = _audioCtxRef.createOscillator();
      const gain = _audioCtxRef.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(isCancel ? 420 : 1280, t);
      if (isCancel) osc.frequency.exponentialRampToValueAtTime(240, t + 0.08);
      gain.gain.setValueAtTime(0.032, t);
      gain.gain.exponentialRampToValueAtTime(0.0005, t + (isCancel ? 0.09 : 0.065));
      osc.connect(gain);
      gain.connect(_audioCtxRef.destination);
      osc.start(t);
      osc.stop(t + (isCancel ? 0.095 : 0.07));
    } catch (_) {}
  }

  // ---------- Minimal Brutalist HUD Pill (only near/inside outpost) ----------
  function _ensureStatusEl() {
    if (_statusEl) return _statusEl;
    if (typeof document === 'undefined' || !document.createElement || !document.body) return null;
    const existing = document.getElementById('outpostStatus');
    if (existing) { _statusEl = existing; return _statusEl; }
    const el = document.createElement('div');
    el.id = 'outpostStatus';
    el.style.cssText = [
      'position:fixed',
      'top:62px',
      'left:50%',
      'transform:translateX(-50%)',
      'z-index:18',
      'display:none',
      'padding:4px 12px',
      'background:rgba(16,18,20,0.82)',
      'border:1px solid rgba(196,158,76,0.68)',
      'color:#e6dfd0',
      'font:700 12px/1.2 ui-monospace,Consolas,monospace',
      'letter-spacing:0.16em',
      'text-transform:uppercase',
      'pointer-events:none',
      'user-select:none',
    ].join(';');
    document.body.appendChild(el);
    _statusEl = el;
    return _statusEl;
  }

  function _setStatusHud(text, accent) {
    const el = _ensureStatusEl();
    if (!el) return;
    if (!text) {
      el.style.display = 'none';
      return;
    }
    el.textContent = text;
    el.style.borderColor = accent || 'rgba(196,158,76,0.68)';
    el.style.display = 'block';
  }

  // ---------- Geometry Builders ----------
  function _addWallSpan(group, mats, x0, x1, y0, y1, z, depth, withDetails) {
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0.05 || h <= 0.05) return null;
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, depth), mats.wall);
    mesh.position.set(cx, cy, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    const col = _addStaticBox(cx, cy, z, w, h, depth);

    if (withDetails && y0 <= _baseY + 0.5) {
      // Heavy dark damp plinth
      const plinthH = 1.35;
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(w, plinthH, depth + 0.7), mats.plinth);
      plinth.position.set(cx, y0 + plinthH * 0.5, z);
      plinth.receiveShadow = true;
      group.add(plinth);
    }

    if (withDetails && y1 >= _baseY + 8.5) {
      // Coping cap
      const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.1, 0.4, depth + 0.45), mats.plinth);
      cap.position.set(cx, y1 + 0.15, z);
      cap.castShadow = true;
      cap.receiveShadow = true;
      group.add(cap);

      // Angled security railing / barbed-wire silhouette
      const wireY = y1 + 0.35;
      for (let s = 0; s < 3; s++) {
        const strand = new THREE.Mesh(new THREE.BoxGeometry(w, 0.04, 0.04), mats.steel);
        strand.position.set(cx, wireY + 0.32 + s * 0.28, z + 0.75 + s * 0.14);
        group.add(strand);
      }
      const postCount = Math.max(2, Math.floor(w / 10));
      for (let i = 0; i <= postCount; i++) {
        const px = x0 + (w * i) / postCount;
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.15, 0.08), mats.steel);
        post.position.set(px, wireY + 0.52, z + 0.82);
        post.rotation.x = 0.28;
        group.add(post);
      }
    }
    return col;
  }

  function _buildOutpostA(root, mats) {
    const cfg = OUTPOST_CFG.outpostA;
    const z = cfg.wallZ;
    const gy = _surfaceY(0, z);
    _baseY = gy;
    const group = new THREE.Group();
    group.name = 'OUTPOST_A_QUARANTINE_WALL';

    // Solid & overhead wall spans across x = -140..+140
    _addWallSpan(group, mats, cfg.xMin, cfg.weakX0, gy, gy + cfg.wallHeight, z, cfg.wallDepth, true);
    _addWallSpan(group, mats, cfg.weakX0, cfg.weakX1, gy + cfg.weakH, gy + cfg.wallHeight, z, cfg.wallDepth, true); // weak lintel
    _addWallSpan(group, mats, cfg.weakX1, -cfg.gateHalfW, gy, gy + cfg.wallHeight, z, cfg.wallDepth, true);
    _addWallSpan(group, mats, -cfg.gateHalfW, cfg.gateHalfW, gy + 5.2, gy + cfg.wallHeight, z, cfg.wallDepth, true); // main gate fascia
    _addWallSpan(group, mats, cfg.gateHalfW, cfg.stealthX0, gy, gy + cfg.wallHeight, z, cfg.wallDepth, true);
    _addWallSpan(group, mats, cfg.stealthX1, cfg.xMax, gy, gy + cfg.wallHeight, z, cfg.wallDepth, true);

    // Concrete buttresses batched via InstancedMesh along solid spans
    const buttressXs = [];
    for (let x = cfg.xMin + 6; x <= cfg.xMax - 6; x += 14) {
      if (x > -12 && x < 12) continue;
      if (x > cfg.weakX0 - 2.5 && x < cfg.weakX1 + 2.5) continue;
      if (x > cfg.stealthX0 - 2.5 && x < cfg.stealthX1 + 2.5) continue;
      buttressXs.push(x);
    }
    if (buttressXs.length > 0 && typeof THREE.InstancedMesh === 'function') {
      const bGeo = new THREE.BoxGeometry(1.4, 8.8, 3.6);
      const bIM = new THREE.InstancedMesh(bGeo, mats.plinth, buttressXs.length);
      bIM.castShadow = true;
      bIM.receiveShadow = true;
      const m = new THREE.Matrix4();
      for (let i = 0; i < buttressXs.length; i++) {
        m.makeTranslation(buttressXs[i], gy + 4.4, z + 0.15);
        bIM.setMatrixAt(i, m);
      }
      bIM.instanceMatrix.needsUpdate = true;
      group.add(bIM);
    }

    // Floodlight masts (zero shadow-casting PointLights to keep 75 FPS steady)
    const mastXs = [-104, -48, -14, 14, 48, 104];
    for (let i = 0; i < mastXs.length; i++) {
      const mx = mastXs[i];
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.2, 0.22), mats.steel);
      pole.position.set(mx, gy + cfg.wallHeight + 1.6, z + 0.45);
      group.add(pole);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.16, 1.35), mats.steel);
      arm.position.set(mx, gy + cfg.wallHeight + 3.1, z + 1.05);
      group.add(arm);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.26, 0.42), mats.steel);
      head.position.set(mx, gy + cfg.wallHeight + 2.95, z + 1.65);
      head.rotation.x = 0.45;
      group.add(head);
      const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.18), mats.lampGlow);
      lens.position.set(mx, gy + cfg.wallHeight + 2.83, z + 1.72);
      lens.rotation.x = Math.PI * 0.5 + 0.45;
      group.add(lens);
    }

    // Main gate reinforced portal piers & stark stencil warning strip
    for (const sx of [-1, 1]) {
      const pier = new THREE.Mesh(new THREE.BoxGeometry(1.5, 9.2, 3.4), mats.plinth);
      pier.position.set(sx * 7.9, gy + 4.6, z);
      pier.castShadow = true;
      pier.receiveShadow = true;
      group.add(pier);
    }
    const stripGeo = new THREE.PlaneGeometry(14.0, 2.2);
    const stripS = new THREE.Mesh(stripGeo, mats.stencil);
    stripS.position.set(0, gy + 7.05, z + cfg.wallDepth * 0.5 + 0.08);
    group.add(stripS);
    const stripN = new THREE.Mesh(stripGeo, mats.stencil);
    stripN.position.set(0, gy + 7.05, z - cfg.wallDepth * 0.5 - 0.08);
    stripN.rotation.y = Math.PI;
    group.add(stripN);

    // Register main gate portal frame as story_protected
    if (typeof DESTRUCTION_TIERS !== 'undefined' && DESTRUCTION_TIERS && DESTRUCTION_TIERS.registerStoryProtectedZone) {
      DESTRUCTION_TIERS.registerStoryProtectedZone({
        id: 'story_quarantine_gate_frame',
        parcelId: 'OUTPOST_A',
        label: 'Quarantine Gate Frame',
        x: 0,
        y: gy + 4.5,
        z,
        w: 16.4,
        h: 9.0,
        d: 3.0,
        yaw: 0,
      });
    }

    // Heavy steel sliding road barrier leaf (x = -7.1..+7.1)
    const gateW = cfg.gateHalfW * 2 - 0.2;
    const gateMesh = new THREE.Mesh(new THREE.BoxGeometry(gateW, cfg.gateHeight, 0.75), mats.gate);
    gateMesh.position.set(0, gy + cfg.gateHeight * 0.5, z);
    gateMesh.castShadow = true;
    gateMesh.receiveShadow = true;
    group.add(gateMesh);
    const gateCol = _addStaticBox(0, gy + cfg.gateHeight * 0.5, z, gateW, cfg.gateHeight, 0.85);
    _gateLeaf = {
      mesh: gateMesh,
      body: gateCol.body,
      aabb: gateCol.aabb,
      initX: 0,
      targetX: 13.5,
      open: false,
      progress: 0,
    };

    // ---- Collapsible Elevated Gatehouse (x = 0, z = 318.4, deck top y = 5.05) ----
    const deckSlabCy = gy + cfg.deckTopY - cfg.deckSlabH * 0.5;
    const roofGroup = new THREE.Group();
    roofGroup.name = 'OUTPOST_A_GATEHOUSE_DECK';
    roofGroup.position.set(cfg.deckX, deckSlabCy, cfg.deckZ);

    const slab = new THREE.Mesh(new THREE.BoxGeometry(cfg.deckW, cfg.deckSlabH, cfg.deckD), mats.wallPlain);
    slab.castShadow = true;
    slab.receiveShadow = true;
    roofGroup.add(slab);

    // Brutalist waist-high parapet walls (south, east, west; low lip north)
    const parY = cfg.deckSlabH * 0.5 + 0.52;
    const parS = new THREE.Mesh(new THREE.BoxGeometry(cfg.deckW, 1.04, 0.36), mats.plinth);
    parS.position.set(0, parY, cfg.deckD * 0.5 - 0.18);
    parS.castShadow = true;
    roofGroup.add(parS);
    const parW = new THREE.Mesh(new THREE.BoxGeometry(0.36, 1.04, cfg.deckD), mats.plinth);
    parW.position.set(-cfg.deckW * 0.5 + 0.18, parY, 0);
    roofGroup.add(parW);
    const parE = new THREE.Mesh(new THREE.BoxGeometry(0.36, 1.04, cfg.deckD), mats.plinth);
    parE.position.set(cfg.deckW * 0.5 - 0.18, parY, 0);
    roofGroup.add(parE);

    // Steel canopy posts + cantilevered guard roof
    for (const sx of [-5.8, 5.8]) {
      for (const sz of [-2.1, 2.1]) {
        const cp = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.45, 0.18), mats.steel);
        cp.position.set(sx, cfg.deckSlabH * 0.5 + 1.22, sz);
        roofGroup.add(cp);
      }
    }
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(cfg.deckW + 0.8, 0.24, cfg.deckD + 0.8), mats.steel);
    canopy.position.set(0, cfg.deckSlabH * 0.5 + 2.52, 0.15);
    canopy.castShadow = true;
    roofGroup.add(canopy);
    const deckLight = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.12, 0.28), mats.lampGlow);
    deckLight.position.set(0, cfg.deckSlabH * 0.5 + 2.34, 0.0);
    roofGroup.add(deckLight);
    group.add(roofGroup);

    const roofCol = _addStaticBox(cfg.deckX, deckSlabCy, cfg.deckZ, cfg.deckW, cfg.deckSlabH, cfg.deckD);

    // 4 distinct load-bearing support pillars tagged `destructible`
    const pillarSpecs = [
      { id: 'p_nw', x: cfg.deckX - 5.6, z: cfg.deckZ - 2.1 },
      { id: 'p_ne', x: cfg.deckX + 5.6, z: cfg.deckZ - 2.1 },
      { id: 'p_sw', x: cfg.deckX - 5.6, z: cfg.deckZ + 2.1 },
      { id: 'p_se', x: cfg.deckX + 5.6, z: cfg.deckZ + 2.1 },
    ];
    const supports = [];
    for (let i = 0; i < pillarSpecs.length; i++) {
      const ps = pillarSpecs[i];
      const py = gy + cfg.pillarH * 0.5;
      const pm = new THREE.Mesh(new THREE.BoxGeometry(cfg.pillarW, cfg.pillarH, cfg.pillarW), mats.pillar);
      pm.position.set(ps.x, py, ps.z);
      pm.castShadow = true;
      pm.receiveShadow = true;
      pm.userData.destructionTier = 'destructible';
      group.add(pm);
      const pc = _addStaticBox(ps.x, py, ps.z, cfg.pillarW, cfg.pillarH, cfg.pillarW);
      supports.push({
        id: 'outpost_a_' + ps.id,
        mesh: pm,
        worldPos: new THREE.Vector3(ps.x, py, ps.z),
        halfExtents: new THREE.Vector3(cfg.pillarW * 0.5, cfg.pillarH * 0.5, cfg.pillarW * 0.5),
        colliderBody: pc.body,
        aabb: pc.aabb,
        mass: 115,
        hp: 60,
      });
    }

    if (typeof DESTRUCTION_TIERS !== 'undefined' && DESTRUCTION_TIERS && DESTRUCTION_TIERS.registerSupportStructure) {
      const st = DESTRUCTION_TIERS.registerSupportStructure({
        id: 'outpost_a_gatehouse',
        parcelId: 'OUTPOST_A',
        label: 'Quarantine Gatehouse',
        collapseRatio: 0.5,
        roofGroup,
        roofPos: new THREE.Vector3(cfg.deckX, deckSlabCy, cfg.deckZ),
        roofHalfExtents: new THREE.Vector3(cfg.deckW * 0.5, 0.55, cfg.deckD * 0.5),
        roofMass: 1800,
        roofYaw: 0,
        roofColliderBody: roofCol.body,
        roofAabb: roofCol.aabb,
        supports,
      });
      _outpostA.gatehouse.struct = st;
    }

    // ---- Route 1: East Stealth Breach (x = 82..92, walkable open gap x = 84.7..89.3) ----
    _addWallSpan(group, mats, cfg.stealthX0, cfg.stealthGapX0, gy, gy + 4.2, z, cfg.wallDepth, false);
    _addWallSpan(group, mats, cfg.stealthGapX1, cfg.stealthX1, gy, gy + 3.6, z, cfg.wallDepth, false);
    // Exposed rebar stubs jutting from ragged concrete edges
    for (let i = 0; i < 4; i++) {
      const ry = gy + 1.2 + i * 0.8;
      const barW = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.06, 0.06), mats.rebar);
      barW.position.set(cfg.stealthGapX0 + 0.35, ry, z + (i % 2 ? 0.3 : -0.3));
      barW.rotation.z = (i % 2 ? -0.18 : 0.12);
      group.add(barW);
      const barE = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.06, 0.06), mats.rebar);
      barE.position.set(cfg.stealthGapX1 - 0.32, ry - 0.25, z + (i % 2 ? -0.25 : 0.35));
      barE.rotation.z = (i % 2 ? 0.15 : -0.22);
      group.add(barE);
    }
    // Peeled-back torn chain-link fence frame angled off to the east side of the gap
    const tornFence = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 2.8), mats.chainLink);
    tornFence.position.set(cfg.stealthGapX1 - 0.2, gy + 1.4, z + 1.85);
    tornFence.rotation.y = 0.72;
    tornFence.rotation.x = -0.12;
    group.add(tornFence);
    // Low crumbled rubble stones (non-blocking) & screening shrubs
    const rubbleSpots = [
      [85.2, 315.4, 0.45], [88.6, 314.8, 0.50], [86.8, 316.2, 0.32],
      [84.9, 313.8, 0.38], [89.0, 316.0, 0.36],
    ];
    for (const [rx, rz, rs] of rubbleSpots) {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(rs, 0), mats.rubble);
      rock.scale.set(1.2, 0.42, 1.0);
      rock.position.set(rx, gy + rs * 0.18, rz);
      rock.receiveShadow = true;
      group.add(rock);
    }
    const shrubSpots = [
      [82.5, 317.8, 1.25], [91.5, 317.6, 1.35], [83.0, 312.6, 1.15],
    ];
    for (const [sx, sz, sr] of shrubSpots) {
      const bush = new THREE.Mesh(new THREE.DodecahedronGeometry(sr, 0), mats.shrub);
      bush.scale.set(1.3, 0.68, 1.1);
      bush.position.set(sx, gy + sr * 0.42, sz);
      bush.castShadow = true;
      group.add(bush);
    }

    // ---- Route 2: West Physics Breach Weak Panel (x = -28..-20, h = 5.2) ----
    const weakW = cfg.weakX1 - cfg.weakX0;
    const weakCx = (cfg.weakX0 + cfg.weakX1) * 0.5;
    const weakCy = gy + cfg.weakH * 0.5;
    const weakMesh = new THREE.Mesh(new THREE.BoxGeometry(weakW, cfg.weakH, cfg.wallDepth - 0.18), mats.weakPanel);
    weakMesh.position.set(weakCx, weakCy, z);
    weakMesh.castShadow = true;
    weakMesh.receiveShadow = true;
    weakMesh.userData.destructionTier = 'destructible';
    group.add(weakMesh);
    const weakCol = _addStaticBox(weakCx, weakCy, z, weakW, cfg.weakH, cfg.wallDepth - 0.1);
    if (typeof DESTRUCTION_TIERS !== 'undefined' && DESTRUCTION_TIERS && DESTRUCTION_TIERS.registerBreakableSurface) {
      const surf = DESTRUCTION_TIERS.registerBreakableSurface({
        id: 'outpost_a_weak_panel',
        parcelId: 'OUTPOST_A',
        label: 'Cracked Wall Panel',
        kind: 'weak_wall',
        mesh: weakMesh,
        worldPos: new THREE.Vector3(weakCx, weakCy, z),
        halfExtents: new THREE.Vector3(weakW * 0.5, cfg.weakH * 0.5, cfg.wallDepth * 0.5),
        yaw: 0,
        colliderBody: weakCol.body,
        aabb: weakCol.aabb,
        hp: 85,
        mass: 260,
      });
      _outpostA.weakPanel.surf = surf;
    }

    // Jersey barrier cover in front of main gate
    for (const jx of [-10.5, 10.5]) {
      const jMesh = new THREE.Mesh(new THREE.BoxGeometry(3.6, 1.1, 0.85), mats.plinth);
      jMesh.position.set(jx, gy + 0.55, z + 8.5);
      jMesh.castShadow = true;
      jMesh.receiveShadow = true;
      group.add(jMesh);
      _addStaticBox(jx, gy + 0.55, z + 8.5, 3.6, 1.1, 0.85);
    }

    // Loose TK-able rubble/barrel props near the weak panel
    if (typeof createProp === 'function') {
      const propSpots = [
        ['block', -24.0, 321.5],
        ['barrel', -21.0, 322.8],
        ['block', -27.2, 322.2],
      ];
      for (const [ptype, px, pz] of propSpots) {
        try {
          const rec = createProp(ptype, px, pz);
          if (rec) _looseProps.push(rec);
        } catch (_) {}
      }
    }

    root.add(group);
  }

  function _buildOutpostB(root, mats) {
    const cfg = OUTPOST_CFG.outpostB;
    const gy = _surfaceY(cfg.cx, cfg.cz);
    _depotBaseY = gy;
    const group = new THREE.Group();
    group.name = 'OUTPOST_B_RESERVE_DEPOT';

    // Grounded concrete depot pad (24 x 14 m)
    const padW = cfg.xMax - cfg.xMin;
    const padD = cfg.zMax - cfg.zMin;
    const pad = new THREE.Mesh(new THREE.BoxGeometry(padW, 0.14, padD), mats.yardPad);
    pad.position.set(cfg.cx, gy + 0.04, cfg.cz);
    pad.receiveShadow = true;
    group.add(pad);

    // Perimeter fortified concrete walls (wide SW/W egress left open for reserve dispatch)
    const wh = cfg.wallH, wt = cfg.wallT, wy = gy + wh * 0.5;
    // North wall
    const nMesh = new THREE.Mesh(new THREE.BoxGeometry(padW, wh, wt), mats.wall);
    nMesh.position.set(cfg.cx, wy, cfg.zMin);
    nMesh.castShadow = true; nMesh.receiveShadow = true;
    group.add(nMesh);
    _addStaticBox(cfg.cx, wy, cfg.zMin, padW, wh, wt);

    // East wall
    const eMesh = new THREE.Mesh(new THREE.BoxGeometry(wt, wh, padD), mats.wall);
    eMesh.position.set(cfg.xMax, wy, cfg.cz);
    eMesh.castShadow = true; eMesh.receiveShadow = true;
    group.add(eMesh);
    _addStaticBox(cfg.xMax, wy, cfg.cz, wt, wh, padD);

    // South-east partial wall (x = 58..70)
    const seW = 12.0;
    const seMesh = new THREE.Mesh(new THREE.BoxGeometry(seW, wh, wt), mats.wall);
    seMesh.position.set(cfg.xMax - seW * 0.5, wy, cfg.zMax);
    seMesh.castShadow = true; seMesh.receiveShadow = true;
    group.add(seMesh);
    _addStaticBox(cfg.xMax - seW * 0.5, wy, cfg.zMax, seW, wh, wt);

    // Partial west flank (z = 212.5..217.5)
    const pwD = 5.0;
    const pwMesh = new THREE.Mesh(new THREE.BoxGeometry(wt, wh, pwD), mats.wall);
    pwMesh.position.set(cfg.xMin, wy, cfg.zMin + pwD * 0.5);
    pwMesh.castShadow = true; pwMesh.receiveShadow = true;
    group.add(pwMesh);
    _addStaticBox(cfg.xMin, wy, cfg.zMin + pwD * 0.5, wt, wh, pwD);

    // Dispatch bunker / comms hut at (64.5, 216.2)
    const hx = 64.5, hz = 216.2, hw = 7.4, hh = 3.8, hd = 5.0;
    const hut = new THREE.Mesh(new THREE.BoxGeometry(hw, hh, hd), mats.wall);
    hut.position.set(hx, gy + hh * 0.5, hz);
    hut.castShadow = true; hut.receiveShadow = true;
    group.add(hut);
    _addStaticBox(hx, gy + hh * 0.5, hz, hw, hh, hd);

    // Depot stencil placard facing south into the yard
    const placard = new THREE.Mesh(new THREE.PlaneGeometry(6.0, 1.1), mats.depotStencil);
    placard.position.set(hx, gy + 2.9, hz + hd * 0.5 + 0.06);
    group.add(placard);

    // Radio antenna mast atop comms hut
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.14, 7.2, 6), mats.steel);
    mast.position.set(hx + 2.2, gy + hh + 3.6, hz - 1.2);
    group.add(mast);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), mats.lampGlow);
    beacon.position.set(hx + 2.2, gy + hh + 7.25, hz - 1.2);
    group.add(beacon);

    // 2 low jersey barriers for tactical yard cover
    for (const [bx, bz] of [[52.5, 223.0], [56.5, 217.0]]) {
      const jb = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.05, 0.8), mats.plinth);
      jb.position.set(bx, gy + 0.525, bz);
      jb.castShadow = true; jb.receiveShadow = true;
      group.add(jb);
      _addStaticBox(bx, gy + 0.525, bz, 3.2, 1.05, 0.8);
    }

    if (typeof createProp === 'function') {
      for (const [px, pz] of [[50.0, 215.5], [51.6, 215.5]]) {
        try {
          const rec = createProp('crate', px, pz);
          if (rec) _looseProps.push(rec);
        } catch (_) {}
      }
    }

    root.add(group);
  }

  function _spawnOutpostGuards() {
    if (typeof spawnEnemy !== 'function') return;
    const cfgA = OUTPOST_CFG.outpostA;

    // Outpost A: 3 guards (1 elevated deck rifleman + 2 south apron enforcers)
    const aSpecs = [
      { x: 0.0, z: cfgA.deckZ, kind: 'rifleman', deck: true, pts: [{ x: -4.2, z: cfgA.deckZ }, { x: 4.2, z: cfgA.deckZ }] },
      { x: -9.5, z: 322.0, kind: 'enforcer', deck: false, pts: [{ x: -13.5, z: 322.0 }, { x: -4.5, z: 323.5 }] },
      { x: 9.5, z: 322.0, kind: 'enforcer', deck: false, pts: [{ x: 4.5, z: 323.5 }, { x: 13.5, z: 322.0 }] },
    ];
    for (let i = 0; i < aSpecs.length; i++) {
      const s = aSpecs[i];
      const e = spawnEnemy(s.x, s.z, s.kind);
      if (!e) continue;
      e.storyTag = 'outpost_a';
      e.noRespawn = true;
      e._outpostId = 'outpost_a';
      e._onGatehouseDeck = !!s.deck;
      e.hx = s.x;
      e.hz = s.z;
      e.patrolPts = s.pts.map(p => ({ x: p.x, z: p.z }));
      e.patrolIdx = 1 % e.patrolPts.length;
      if (s.deck && e.body) {
        const dy = _baseY + cfgA.deckTopY + (e.lift || 0.98);
        e.body.position.set(s.x, dy, s.z);
        if (e.mesh) e.mesh.position.set(s.x, dy - (e.lift || 0.98), s.z);
        e.facingYaw = 0; // face south overlooking the main road gate
        if (e.mesh) e.mesh.rotation.y = 0;
      }
      _outpostA.guards.push(e);
    }

    // Outpost B: 3 living reserve guards (TRUE reinforcement source)
    const bSpecs = [
      { x: 51.5, z: 219.5, kind: 'enforcer', pts: [{ x: 49.0, z: 219.0 }, { x: 54.0, z: 221.0 }] },
      { x: 57.5, z: 222.5, kind: 'rifleman', pts: [{ x: 54.5, z: 222.5 }, { x: 61.5, z: 223.0 }] },
      { x: 61.0, z: 219.5, kind: 'enforcer', pts: [{ x: 59.0, z: 218.5 }, { x: 64.5, z: 221.0 }] },
    ];
    for (let i = 0; i < bSpecs.length; i++) {
      const s = bSpecs[i];
      const e = spawnEnemy(s.x, s.z, s.kind);
      if (!e) continue;
      e.storyTag = 'outpost_b';
      e.noRespawn = true;
      e._outpostId = 'outpost_b';
      e._dispatched = false;
      e._dispatchArrived = false;
      e.hx = s.x;
      e.hz = s.z;
      e.patrolPts = s.pts.map(p => ({ x: p.x, z: p.z }));
      e.patrolIdx = 1 % e.patrolPts.length;
      _outpostB.guards.push(e);
    }
  }

  function _openGate() {
    if (!_gateLeaf || _gateLeaf.open) return;
    _gateLeaf.open = true;
    _outpostA.gate.open = true;
    _disableBox(_gateLeaf.body, _gateLeaf.aabb);
  }

  function _spawnWeakPanelRubble(cx, cy, cz) {
    const pw = _physWorld();
    const mats = _getMaterials();
    if (!_root || !mats) return;
    for (let i = 0; i < 6; i++) {
      const sx = 0.65 + (i % 3) * 0.25;
      const sy = 0.55 + (i % 2) * 0.25;
      const sz = 0.55 + ((i + 1) % 3) * 0.2;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mats.rubble);
      const px = cx + (i - 2.5) * 1.1;
      const py = cy + ((i % 2) ? 0.6 : -0.4);
      const pz = cz + ((i % 2) ? 0.45 : -0.45);
      mesh.position.set(px, py, pz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      _root.add(mesh);

      let body = null;
      if (pw && typeof CANNON !== 'undefined') {
        body = new CANNON.Body({ mass: 65 });
        body.addShape(new CANNON.Box(new CANNON.Vec3(sx * 0.5, sy * 0.5, sz * 0.5)));
        body.position.set(px, py, pz);
        body.velocity.set((i - 2.5) * 1.8, 1.5 + (i % 3) * 0.9, (i % 2 ? -1 : 1) * (3.2 + (i % 3)));
        body.angularVelocity.set((i % 2 ? 2.5 : -2.2), 1.4, (i % 3 - 1) * 2.0);
        body.linearDamping = 0.25;
        body.angularDamping = 0.35;
        pw.addBody(body);
      }
      _rubbleChunks.push({ mesh, body, age: 0 });
    }
    if (typeof audioRubbleCollapse === 'function') {
      const pd = typeof distToPlayer === 'function' ? distToPlayer(cx, cy, cz) : 12;
      audioRubbleCollapse(pd);
    }
    if (typeof fxDebris === 'function') fxDebris(cx, cy, cz, 0x6b6862, 20);
  }

  function _clearRadioSprite(e) {
    if (e && e._radioSprite) {
      e._radioSprite.visible = false;
    }
  }

  function _cancelRadioCall(playCue) {
    if (!_outpostA || !_outpostA.radioCaller) return;
    _clearRadioSprite(_outpostA.radioCaller);
    _outpostA.radioCaller = null;
    _outpostA.radioTimer = 0;
    _outpostA.radioRetryCd = OUTPOST_CFG.outpostA.radioRetryCd;
    if (playCue) _playRadioBeep(true);
  }

  function _dispatchRealReserves() {
    if (!_outpostA || !_outpostB) return 0;
    const laneXs = [-3.5, 0.0, 3.5];
    let sent = 0;
    for (let i = 0; i < _outpostB.guards.length && sent < 3; i++) {
      const g = _outpostB.guards[i];
      if (!g || g.dead || g._dispatched || g.held) continue;
      g._dispatched = true;
      g._dispatchArrived = false;
      g._dispatchIdx = 0;
      const laneX = laneXs[sent % laneXs.length];
      g._dispatchWaypoints = [
        { x: 46.0, z: 221.0 },
        { x: 4.0, z: 221.0 },
        { x: 0.0, z: 264.0 },
        { x: 0.0, z: 308.0 },
        { x: laneX, z: 320.0 },
      ];
      g.provoked = true;
      _outpostA.reinforcements.push(g);
      sent++;
    }
    if (sent > 0) {
      _playRadioBeep(false);
    }
    return sent;
  }

  function _hasConfirmedLosToPlayer(e) {
    if (!e || !e.body || !e.body.position) return false;
    if (typeof player === 'undefined' || !player || !player.pos) return false;
    const p = e.body.position;
    const pp = player.pos;
    const d = _distXZ(p.x, p.z, pp.x, pp.z);
    if (d > OUTPOST_CFG.outpostA.radioRange) return false;
    if (typeof losBlocked === 'function') {
      return !losBlocked(p.x, p.y + 0.55, p.z, pp.x, pp.y + 1.15, pp.z);
    }
    return true;
  }

  function _isRadioCallerValid(e) {
    if (!e || e.dead || e.held || e.pinned || e.routed) return false;
    if (e._flop || e.tumbleActive) return false;
    if ((e.kbT || 0) > 0.05 || (e.suppressT || 0) > 0.05) return false;
    if ((e.vy || 0) < -1.5) return false;
    if (e.hp < _outpostA.radioStartHp - OUTPOST_CFG.outpostA.radioStaggerDmg) return false;
    return true;
  }

  // ---------- Public API ----------
  function disposeOutposts() {
    if (_root && _root.parent) {
      _root.parent.remove(_root);
    }
    _root = null;

    const pw = _physWorld();
    if (pw) {
      for (let i = 0; i < _opBodies.length; i++) {
        try { pw.removeBody(_opBodies[i]); } catch (_) {}
      }
      for (let i = 0; i < _rubbleChunks.length; i++) {
        if (_rubbleChunks[i].body) {
          try { pw.removeBody(_rubbleChunks[i].body); } catch (_) {}
        }
      }
    }
    _opBodies.length = 0;
    _rubbleChunks.length = 0;

    if (typeof STATIC_AABBS !== 'undefined' && Array.isArray(STATIC_AABBS) && _opAabbs.length) {
      for (let i = 0; i < _opAabbs.length; i++) {
        const idx = STATIC_AABBS.indexOf(_opAabbs[i]);
        if (idx >= 0) STATIC_AABBS.splice(idx, 1);
      }
    }
    _opAabbs.length = 0;

    // Remove outpost guards cleanly if still present in global enemies array
    if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
      const owned = [];
      if (_outpostA) owned.push(..._outpostA.guards);
      if (_outpostB) owned.push(..._outpostB.guards);
      for (let i = 0; i < owned.length; i++) {
        const e = owned[i];
        if (!e) continue;
        _clearRadioSprite(e);
        if (e.mesh && e.mesh.parent) e.mesh.parent.remove(e.mesh);
        if (e.body && pw) {
          try { pw.removeBody(e.body); } catch (_) {}
        }
        const idx = enemies.indexOf(e);
        if (idx >= 0) enemies.splice(idx, 1);
      }
    }

    _looseProps.length = 0;
    _gateLeaf = null;
    _gatehouseWasCollapsed = false;
    _weakPanelWasBroken = false;
    _setStatusHud('');
    _built = false;
  }

  function initOutposts() {
    if (typeof THREE === 'undefined' || typeof scene === 'undefined' || !scene) return null;
    disposeOutposts();

    const fresh = _emptyState();
    _outpostA = fresh.outpostA;
    _outpostB = fresh.outpostB;

    const root = new THREE.Group();
    root.name = 'OUTPOSTS_ROOT';
    _root = root;
    const mats = _getMaterials();

    _buildOutpostA(root, mats);
    _buildOutpostB(root, mats);
    scene.add(root);
    _spawnOutpostGuards();

    _built = true;
    const apiOut = {
      outpostA: _outpostA,
      outpostB: _outpostB,
      suppressSwarmAt: outpostsSuppressSwarmAt,
    };
    global.OUTPOSTS = apiOut;
    if (typeof globalThis !== 'undefined') globalThis.OUTPOSTS = apiOut;
    return apiOut;
  }

  function resetOutposts() {
    return initOutposts();
  }

  function outpostFloorAt(x, z, feetY) {
    if (!_outpostA || _outpostA.gatehouse.collapsed) return -Infinity;
    const cfg = OUTPOST_CFG.outpostA;
    if (x < cfg.deckX - cfg.deckW * 0.5 || x > cfg.deckX + cfg.deckW * 0.5) return -Infinity;
    if (z < cfg.deckZ - cfg.deckD * 0.5 || z > cfg.deckZ + cfg.deckD * 0.5) return -Infinity;
    const topY = _baseY + cfg.deckTopY;
    if (feetY !== undefined && feetY < topY - 1.25) return -Infinity;
    return topY;
  }

  function outpostsSuppressSwarmAt(x, z) {
    if (!_outpostA || !_outpostB) return false;
    const dA = _distXZ(x, z, _outpostA.pos.x, _outpostA.pos.z);
    if (dA <= OUTPOST_CFG.outpostA.suppressRadius) return true;
    const dB = _distXZ(x, z, _outpostB.pos.x, _outpostB.pos.z);
    if (dB <= OUTPOST_CFG.outpostB.suppressRadius) return true;
    return false;
  }

  function updateOutposts(dt, time) {
    if (!_built || !_outpostA || !_outpostB) return;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0.016;
    const tSec = Number.isFinite(time) ? time : 0;
    const cfgA = OUTPOST_CFG.outpostA;
    const cfgB = OUTPOST_CFG.outpostB;

    // 1. Sliding gate leaf animation
    if (_gateLeaf && _gateLeaf.open && _gateLeaf.progress < 1.0) {
      _gateLeaf.progress = Math.min(1.0, _gateLeaf.progress + step / 1.4);
      const s = _gateLeaf.progress * _gateLeaf.progress * (3 - 2 * _gateLeaf.progress);
      _gateLeaf.mesh.position.x = _gateLeaf.initX + (_gateLeaf.targetX - _gateLeaf.initX) * s;
    }

    // 2. Collapsible Gatehouse deck reaction
    const ghSt = _outpostA.gatehouse.struct;
    if (ghSt && ghSt.collapsed && !_gatehouseWasCollapsed) {
      _gatehouseWasCollapsed = true;
      _outpostA.gatehouse.collapsed = true;
      const rp = ghSt.roofInitPos || { x: cfgA.deckX, z: cfgA.deckZ };
      for (let i = 0; i < _outpostA.guards.length; i++) {
        const g = _outpostA.guards[i];
        if (!g || !g._onGatehouseDeck) continue;
        g._onGatehouseDeck = false;
        if (_outpostA.radioCaller === g) _cancelRadioCall(true);
        if (!g.dead && g.body && g.body.position) {
          const tipX = (g.body.position.x >= rp.x) ? 1 : -1;
          const tipZ = (g.body.position.z >= rp.z) ? 1 : -1;
          if (typeof enemyPush === 'function') {
            enemyPush(g, tipX * 4.5, 2.4, tipZ * 4.5, 22, g.body.position);
          }
          if (typeof ragdollStart === 'function') {
            ragdollStart(g, tipX * 5.0, tipZ * 5.0, true);
          }
        }
      }
    }

    // Keep standing gatehouse rifleman clamped on intact deck so he never walks off prematurely
    if (!_outpostA.gatehouse.collapsed) {
      for (let i = 0; i < _outpostA.guards.length; i++) {
        const g = _outpostA.guards[i];
        if (!g || g.dead || !g._onGatehouseDeck || g.held || g.tumbleActive || !g.body) continue;
        const p = g.body.position;
        const minX = cfgA.deckX - 5.3, maxX = cfgA.deckX + 5.3;
        const minZ = cfgA.deckZ - 1.8, maxZ = cfgA.deckZ + 1.8;
        if (p.x < minX) p.x = minX;
        else if (p.x > maxX) p.x = maxX;
        if (p.z < minZ) p.z = minZ;
        else if (p.z > maxZ) p.z = maxZ;
      }
    }

    // 3. Cracked weak panel shatter burst & rubble chunk update
    const wpSurf = _outpostA.weakPanel.surf;
    if (wpSurf && !wpSurf.intact && !_weakPanelWasBroken) {
      _weakPanelWasBroken = true;
      _outpostA.weakPanel.broken = true;
      _spawnWeakPanelRubble((cfgA.weakX0 + cfgA.weakX1) * 0.5, _baseY + cfgA.weakH * 0.5, cfgA.wallZ);
    }
    const pw = _physWorld();
    for (let i = _rubbleChunks.length - 1; i >= 0; i--) {
      const ch = _rubbleChunks[i];
      ch.age += step;
      if (ch.body && ch.mesh) {
        ch.mesh.position.set(ch.body.position.x, ch.body.position.y, ch.body.position.z);
        ch.mesh.quaternion.set(ch.body.quaternion.x, ch.body.quaternion.y, ch.body.quaternion.z, ch.body.quaternion.w);
      }
      if (ch.age >= 4.0) {
        if (ch.body && pw) {
          try { pw.removeBody(ch.body); } catch (_) {}
          ch.body = null;
        }
        _rubbleChunks.splice(i, 1);
      }
    }

    // 4. Outpost A interruptible 5.0-second radio call
    if (!_outpostA.cleared && !_outpostA.radioCompleted) {
      if (_outpostA.radioRetryCd > 0) {
        _outpostA.radioRetryCd = Math.max(0, _outpostA.radioRetryCd - step);
      }
      if (_outpostA.radioCaller) {
        const caller = _outpostA.radioCaller;
        if (!_isRadioCallerValid(caller)) {
          _cancelRadioCall(true);
        } else {
          _outpostA.radioTimer -= step;
          if (_outpostA.radioTimer <= _outpostA.radioNextBeep - 1.0 && _outpostA.radioTimer > 0) {
            _outpostA.radioNextBeep -= 1.0;
            _playRadioBeep(false);
          }
          // Pulse overhead radio sprite
          const spMat = _getRadioSpriteMat();
          if (spMat && caller.mesh) {
            if (!caller._radioSprite) {
              const sp = new THREE.Sprite(spMat);
              sp.scale.set(0.56, 0.56, 1);
              sp.position.set(0, 2.86, 0);
              sp.renderOrder = 10;
              caller.mesh.add(sp);
              caller._radioSprite = sp;
            }
            caller._radioSprite.visible = true;
            const pulse = 0.48 + Math.sin(tSec * Math.PI * 12) * 0.12;
            caller._radioSprite.scale.set(pulse, pulse, 1);
          }
          if (_outpostA.radioTimer <= 0) {
            _clearRadioSprite(caller);
            _outpostA.radioCaller = null;
            _outpostA.radioTimer = 0;
            _outpostA.radioCompleted = true;
            _dispatchRealReserves();
          }
        }
      } else if (_outpostA.radioRetryCd <= 0) {
        for (let i = 0; i < _outpostA.guards.length; i++) {
          const g = _outpostA.guards[i];
          if (!g || g.dead || g.held || g.pinned || g.routed || g._flop || g.tumbleActive) continue;
          if ((g.kbT || 0) > 0.05 || (g.suppressT || 0) > 0.05) continue;
          if (g.aiState !== 'chase' && g.aiState !== 'attack') continue;
          if (_hasConfirmedLosToPlayer(g)) {
            _outpostA.radioCaller = g;
            _outpostA.radioTimer = cfgA.radioDuration;
            _outpostA.radioStartHp = g.hp;
            _outpostA.radioNextBeep = cfgA.radioDuration;
            _playRadioBeep(false);
            break;
          }
        }
      }
    }

    // 5. Real travel movement for dispatched Outpost B reserve guards
    let inboundActive = false;
    const hasPlayer = typeof player !== 'undefined' && player && player.pos;
    for (let i = 0; i < _outpostA.reinforcements.length; i++) {
      const r = _outpostA.reinforcements[i];
      if (!r || r.dead || r._dispatchArrived || !r.body || !r.body.position) continue;
      inboundActive = true;
      r.asleep = false;
      const p = r.body.position;

      // Intercepted en route by player or TK? Hand straight back to standard combat AI
      const engaged = (r.held || r.pinned || r.tumbleActive || r._flop) ||
        (hasPlayer && _distXZ(p.x, p.z, player.pos.x, player.pos.z) < 24.0 &&
         (typeof losBlocked !== 'function' || !losBlocked(p.x, p.y + 0.55, p.z, player.pos.x, player.pos.y + 1.15, player.pos.z)));
      if (engaged) {
        r._dispatchArrived = true;
        r.provoked = true;
        r.hx = p.x;
        r.hz = p.z;
        continue;
      }

      const wps = r._dispatchWaypoints;
      if (!wps || r._dispatchIdx >= wps.length) {
        r._dispatchArrived = true;
        r.provoked = true;
        continue;
      }
      const wp = wps[r._dispatchIdx];
      const dx = wp.x - p.x;
      const dz = wp.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d <= 1.2) {
        r._dispatchIdx++;
        if (r._dispatchIdx >= wps.length) {
          r._dispatchArrived = true;
          r.provoked = true;
          r.hx = wp.x;
          r.hz = wp.z;
        }
      } else {
        const mv = Math.min(d, cfgB.dispatchSpeed * step);
        const nx = p.x + (dx / d) * mv;
        const nz = p.z + (dz / d) * mv;
        const ny = _surfaceY(nx, nz) + (r.lift || 0.95);
        p.set(nx, ny, nz);
        r.hx = wp.x;
        r.hz = wp.z;
        r.patrolPts = [{ x: wp.x, z: wp.z }];
        r.facingYaw = Math.atan2(dx, dz);
        r.walkT = (r.walkT || 0) + step * 8.5;
        if (r.mesh) {
          r.mesh.position.set(nx, ny - (r.lift || 0.95), nz);
          r.mesh.rotation.y = r.facingYaw;
        }
        if (nz >= 306.0) _openGate();
      }
    }

    // 6. CLEAR detection (zero clones ever; opening gate rewards stealth/fast clears)
    if (!_outpostA.cleared) {
      let anyAliveA = false;
      for (let i = 0; i < _outpostA.guards.length; i++) {
        if (_outpostA.guards[i] && !_outpostA.guards[i].dead) { anyAliveA = true; break; }
      }
      if (!anyAliveA) {
        for (let i = 0; i < _outpostA.reinforcements.length; i++) {
          if (_outpostA.reinforcements[i] && !_outpostA.reinforcements[i].dead) { anyAliveA = true; break; }
        }
      }
      if (!anyAliveA && _outpostA.guards.length > 0) {
        _outpostA.cleared = true;
        _cancelRadioCall(false);
        _openGate();
        if (!_outpostA.clearToasted) {
          _outpostA.clearToasted = true;
          if (typeof uiToast === 'function') uiToast('CLEAR', 'quarantine gate secured');
        }
      }
    }

    if (!_outpostB.cleared) {
      let anyAliveB = false;
      for (let i = 0; i < _outpostB.guards.length; i++) {
        if (_outpostB.guards[i] && !_outpostB.guards[i].dead) { anyAliveB = true; break; }
      }
      if (!anyAliveB && _outpostB.guards.length > 0) {
        _outpostB.cleared = true;
        if (!_outpostB.clearToasted) {
          _outpostB.clearToasted = true;
          if (typeof uiToast === 'function') uiToast('CLEAR', 'reserve depot neutralized');
        }
      }
    }

    // 7. Minimal brutalist status pill (only when player is near/inside an outpost)
    if (hasPlayer) {
      const nearA = _distXZ(player.pos.x, player.pos.z, _outpostA.pos.x, _outpostA.pos.z) <= cfgA.suppressRadius;
      const nearB = _distXZ(player.pos.x, player.pos.z, _outpostB.pos.x, _outpostB.pos.z) <= cfgB.suppressRadius;
      if ((nearA || nearB) && _outpostA.radioCaller && _outpostA.radioTimer > 0) {
        _setStatusHud('RADIO ' + _outpostA.radioTimer.toFixed(1) + 's', 'rgba(232,142,56,0.88)');
      } else if ((nearA || nearB) && inboundActive) {
        _setStatusHud('INBOUND', 'rgba(214,88,68,0.85)');
      } else {
        _setStatusHud('');
      }
    } else {
      _setStatusHud('');
    }
  }

  // Export globals
  global.initOutposts = initOutposts;
  global.updateOutposts = updateOutposts;
  global.resetOutposts = resetOutposts;
  global.outpostFloorAt = outpostFloorAt;
  global.outpostsSuppressSwarmAt = outpostsSuppressSwarmAt;
  if (typeof globalThis !== 'undefined') {
    globalThis.initOutposts = initOutposts;
    globalThis.updateOutposts = updateOutposts;
    globalThis.resetOutposts = resetOutposts;
    globalThis.outpostFloorAt = outpostFloorAt;
    globalThis.outpostsSuppressSwarmAt = outpostsSuppressSwarmAt;
  }
})(typeof window !== 'undefined' ? window : globalThis);
