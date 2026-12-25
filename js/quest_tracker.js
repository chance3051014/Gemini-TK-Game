// ============================================================
// quest_tracker.js — Minimal Act 1 objective tracker & GTA-style
// minimap + toggleable [M] overhead 2D Canvas map.
//
// Strict clean-screen design:
//   - Single compact plain-text corner objective line (bottom-left,
//     matching PSION's brutalist UI with faint dark scrim & subtle fade).
//   - Zero floating in-world 3D waypoint pins, arrows, beacons, or
//     screen-edge diamonds.
//   - Live landmark coordinates read straight from existing modules
//     (east_forest.js, north_liaison.js, ellis.js) with zero duplicated
//     hardcoded positions.
//   - Low-cost 250 ms state polling; no per-frame DOM thrashing.
//   - Hookable into drawMinimap (js/world.js) AND toggleable overhead
//     [M] 2D Canvas map with river/lake/bridge/roads, discovered
//     landmark pins, active amber pulsing pin, and player heading arrow.
// ============================================================

(function (global) {
  'use strict';

  const POLL_MS = 250;
  const DISCOVER_RADII = {
    ellis: 28,
    hatTree: 26,
    northLiaison: 32,
    camp: 22,
    neighbor: 28,
  };

  // Exact Act 1 objective strings (plus clean post-Act 1 / Act 2 hook)
  const OBJ_TEXT = {
    checkNeighbor: 'Check on the older neighbor near River Town',
    hatTree: 'Follow the east dirt trail to the Hat Tree overlook',
    returnHat: 'Return the hat to the older neighbor',
    northLiaison: 'Report to the North Liaison office west of Band 3',
    neighborAgain: 'Speak with the older neighbor again',
    eastForestCamp: 'Investigate the pines in the East Forest',
    exploreCity: 'Explore the city',
  };

  // Cached tracker state (updated every 250 ms, read cheaply by radar/map)
  const _state = {
    initialized: false,
    pollTimer: null,
    activeId: '',
    activeText: '',
    activeTarget: null,   // { x, z, label, landmarkId } | null
    landmarks: [],        // [{ id, label, x, z, discovered }]
    discovered: {
      neighbor: true,
      ellis: false,
      hatTree: false,
      northLiaison: false,
      camp: false,
    },
    act2Hook: null,       // optional fn() => { id, text, target?: { x, z, label } } | null
    mapOpen: false,
    mapRaf: 0,
    fadeTimer: 0,
  };

  // DOM & cached map canvas refs
  let _dom = {
    hudLine: null,
    hudText: null,
    overlay: null,
    canvas: null,
    ctx: null,
    mapObjText: null,
    mapObjDist: null,
    baseCanvas: null,
    baseKey: '',
    bounds: null,
  };

  // ---------- Safe Live Module Readers ----------
  function _storyFlags() {
    if (typeof window !== 'undefined' && window.STORY_FLAGS && typeof window.STORY_FLAGS === 'object') {
      return window.STORY_FLAGS;
    }
    if (typeof globalThis !== 'undefined' && globalThis.STORY_FLAGS && typeof globalThis.STORY_FLAGS === 'object') {
      return globalThis.STORY_FLAGS;
    }
    return {};
  }

  function _progFlags() {
    try {
      if (typeof prog !== 'undefined' && prog && prog.story && prog.story.flags && typeof prog.story.flags === 'object') {
        return prog.story.flags;
      }
    } catch (_) {}
    if (typeof window !== 'undefined' && window.prog && window.prog.story && window.prog.story.flags) {
      return window.prog.story.flags;
    }
    return {};
  }

  function _isMentorUnlocked() {
    try {
      if (typeof isMentorUnlocked === 'function') return Boolean(isMentorUnlocked());
    } catch (_) {}
    const sf = _storyFlags();
    return Boolean(sf.visitedNorthLiaison || sf.heardForestRumor);
  }

  function _efState() {
    try {
      if (typeof getEastForestState === 'function') return getEastForestState() || null;
    } catch (_) {}
    return null;
  }

  function _nlState() {
    try {
      if (typeof getNorthLiaisonState === 'function') return getNorthLiaisonState() || null;
    } catch (_) {}
    return null;
  }

  function _elState() {
    try {
      if (typeof getEllisState === 'function') return getEllisState() || null;
    } catch (_) {}
    return null;
  }

  function _playerPos() {
    try {
      if (typeof player !== 'undefined' && player && player.pos &&
          Number.isFinite(player.pos.x) && Number.isFinite(player.pos.z)) {
        return player.pos;
      }
    } catch (_) {}
    return null;
  }

  function _playerYaw() {
    try {
      if (typeof player !== 'undefined' && player && Number.isFinite(player.yaw)) {
        return player.yaw;
      }
    } catch (_) {}
    return 0;
  }

  function _validPos(p) {
    return p && Number.isFinite(p.x) && Number.isFinite(p.z) ? { x: p.x, z: p.z } : null;
  }

  function _pickNeighborPos(ef, preferEast) {
    const cfg = (typeof EAST_FOREST_CFG !== 'undefined') ? EAST_FOREST_CFG : null;
    if (ef && _validPos(ef.neighborCurrentPos)) return _validPos(ef.neighborCurrentPos);
    if (preferEast) {
      if (ef && _validPos(ef.neighborEastPos)) return _validPos(ef.neighborEastPos);
      if (cfg && _validPos(cfg.neighborEastPos)) return _validPos(cfg.neighborEastPos);
    }
    if (ef && _validPos(ef.neighborPos)) return _validPos(ef.neighborPos);
    if (cfg && _validPos(cfg.neighborPos)) return _validPos(cfg.neighborPos);
    return null;
  }

  function _pickHatTreePos(ef) {
    const cfg = (typeof EAST_FOREST_CFG !== 'undefined') ? EAST_FOREST_CFG : null;
    if (ef && _validPos(ef.hatTreePos)) return _validPos(ef.hatTreePos);
    if (cfg && _validPos(cfg.hatTreePos)) return _validPos(cfg.hatTreePos);
    return null;
  }

  function _pickCampPos(ef) {
    const cfg = (typeof EAST_FOREST_CFG !== 'undefined') ? EAST_FOREST_CFG : null;
    if (ef && _validPos(ef.campPos)) return _validPos(ef.campPos);
    if (cfg && _validPos(cfg.campPos)) return _validPos(cfg.campPos);
    return null;
  }

  function _pickNorthLiaisonPos(nl) {
    const cfg = (typeof NORTH_LIAISON_CFG !== 'undefined') ? NORTH_LIAISON_CFG : null;
    if (nl && _validPos(nl.recruiterPos)) return _validPos(nl.recruiterPos);
    if (nl && _validPos(nl.officePos)) return _validPos(nl.officePos);
    if (cfg && _validPos(cfg.recruiterPos)) return _validPos(cfg.recruiterPos);
    if (cfg && _validPos(cfg.officePos)) return _validPos(cfg.officePos);
    return null;
  }

  function _pickEllisPos(el) {
    const cfg = (typeof ELLIS_CFG !== 'undefined') ? ELLIS_CFG : null;
    if (el && _validPos(el.pos)) return _validPos(el.pos);
    if (cfg && _validPos(cfg.pos)) return _validPos(cfg.pos);
    return null;
  }

  // ---------- Story Evaluation (Single Source of Truth) ----------
  function evaluateQuestState() {
    const sf = _storyFlags();
    const pf = _progFlags();
    const ef = _efState();
    const nl = _nlState();
    const el = _elState();
    const pp = _playerPos();

    const neighborCalloutDone = Boolean(
      (ef && (ef.neighborCalloutDone || ef.hasNeighborHat || ef.neighborHatReturned)) ||
      pf.neighborCalloutDone || pf.hasNeighborHat || pf.neighborHatReturned
    );
    const hasNeighborHat = Boolean((ef && ef.hasNeighborHat) || pf.hasNeighborHat);
    const neighborHatReturned = Boolean((ef && ef.neighborHatReturned) || pf.neighborHatReturned);
    const visitedNorthLiaison = Boolean(
      sf.visitedNorthLiaison || (nl && (nl.visitedNorthLiaison || nl.completed)) ||
      pf.visitedNorthLiaison || pf.northLiaisonDone
    );
    const heardForestRumor = Boolean(
      sf.heardForestRumor || (ef && ef.heardForestRumor) || pf.heardForestRumor
    );
    const mentorRevealed = Boolean((ef && ef.mentorRevealed) || pf.mentorRevealed);
    const mentorUnlocked = _isMentorUnlocked();
    const metEllis = Boolean(sf.metEllis || (el && el.metEllis) || pf.metEllis);

    const neighborPos = _pickNeighborPos(ef, visitedNorthLiaison && !mentorRevealed);
    const hatTreePos = _pickHatTreePos(ef);
    const campPos = _pickCampPos(ef);
    const liaisonPos = _pickNorthLiaisonPos(nl);
    const ellisPos = _pickEllisPos(el);

    // Update soft landmark discovery when visited or walked near
    const near = (pos, r) => pp && pos && Math.hypot(pp.x - pos.x, pp.z - pos.z) <= r;
    if (neighborPos) _state.discovered.neighbor = true;
    if (metEllis || near(ellisPos, DISCOVER_RADII.ellis)) _state.discovered.ellis = true;
    if (neighborCalloutDone || hasNeighborHat || neighborHatReturned || near(hatTreePos, DISCOVER_RADII.hatTree)) {
      _state.discovered.hatTree = true;
    }
    if (visitedNorthLiaison || neighborHatReturned || near(liaisonPos, DISCOVER_RADII.northLiaison)) {
      _state.discovered.northLiaison = true;
    }
    if (mentorRevealed || (mentorUnlocked && heardForestRumor) || near(campPos, DISCOVER_RADII.camp)) {
      _state.discovered.camp = true;
    }

    // Build landmark pin list from live coordinates
    const landmarks = [];
    if (neighborPos) landmarks.push({ id: 'neighbor', label: 'NEIGHBOR', x: neighborPos.x, z: neighborPos.z, discovered: _state.discovered.neighbor });
    if (ellisPos) landmarks.push({ id: 'ellis', label: 'ELLIS', x: ellisPos.x, z: ellisPos.z, discovered: _state.discovered.ellis });
    if (hatTreePos) landmarks.push({ id: 'hatTree', label: 'HAT TREE', x: hatTreePos.x, z: hatTreePos.z, discovered: _state.discovered.hatTree });
    if (liaisonPos) landmarks.push({ id: 'northLiaison', label: 'NORTH LIAISON', x: liaisonPos.x, z: liaisonPos.z, discovered: _state.discovered.northLiaison });
    if (campPos) landmarks.push({ id: 'camp', label: 'PINE CAMP', x: campPos.x, z: campPos.z, discovered: _state.discovered.camp });
    _state.landmarks = landmarks;

    // Sequential Act 1 beat resolution
    let id = 'exploreCity';
    let text = OBJ_TEXT.exploreCity;
    let target = null;

    if (!neighborHatReturned) {
      if (!hasNeighborHat && !neighborCalloutDone) {
        id = 'checkNeighbor';
        text = OBJ_TEXT.checkNeighbor;
        target = neighborPos ? { x: neighborPos.x, z: neighborPos.z, label: 'NEIGHBOR', landmarkId: 'neighbor' } : null;
      } else if (!hasNeighborHat) {
        id = 'hatTree';
        text = OBJ_TEXT.hatTree;
        target = hatTreePos ? { x: hatTreePos.x, z: hatTreePos.z, label: 'HAT TREE', landmarkId: 'hatTree' } : null;
      } else {
        id = 'returnHat';
        text = OBJ_TEXT.returnHat;
        target = neighborPos ? { x: neighborPos.x, z: neighborPos.z, label: 'NEIGHBOR', landmarkId: 'neighbor' } : null;
      }
    } else if (!visitedNorthLiaison) {
      id = 'northLiaison';
      text = OBJ_TEXT.northLiaison;
      target = liaisonPos ? { x: liaisonPos.x, z: liaisonPos.z, label: 'NORTH LIAISON', landmarkId: 'northLiaison' } : null;
    } else if (!heardForestRumor && !mentorRevealed) {
      id = 'neighborAgain';
      text = OBJ_TEXT.neighborAgain;
      target = neighborPos ? { x: neighborPos.x, z: neighborPos.z, label: 'NEIGHBOR', landmarkId: 'neighbor' } : null;
    } else if (mentorUnlocked && !mentorRevealed) {
      id = 'eastForestCamp';
      text = OBJ_TEXT.eastForestCamp;
      target = campPos ? { x: campPos.x, z: campPos.z, label: 'PINE CAMP', landmarkId: 'camp' } : null;
    } else if (typeof _state.act2Hook === 'function') {
      // Clean Act 2 extension point (e.g. Dan's Far-East meet-up)
      try {
        const custom = _state.act2Hook();
        if (custom && typeof custom.text === 'string' && custom.text.trim()) {
          id = custom.id || 'act2';
          text = custom.text;
          target = _validPos(custom.target)
            ? { x: custom.target.x, z: custom.target.z, label: custom.target.label || '', landmarkId: custom.target.landmarkId || '' }
            : null;
        }
      } catch (_) {}
    }

    const changed = (id !== _state.activeId || text !== _state.activeText);
    _state.activeId = id;
    _state.activeText = text;
    _state.activeTarget = target;

    if (changed) _updateHudLine(text);
    return { id, text, target, landmarks };
  }

  // ---------- Minimal Brutalist HUD Corner Line + Map DOM ----------
  function _injectStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById('questTrackerStyle')) return;
    const style = document.createElement('style');
    style.id = 'questTrackerStyle';
    style.textContent = [
      '#questObjLine {',
      '  position: absolute; left: 20px; bottom: 206px;',
      '  max-width: 390px; padding: 3px 9px;',
      '  font-family: ui-monospace, "SFMono-Regular", Consolas, monospace;',
      '  font-size: 11px; letter-spacing: 0.45px; line-height: 1.35;',
      '  color: #e6ecf2; background: rgba(6, 10, 16, 0.56);',
      '  border-left: 2px solid rgba(255, 190, 59, 0.78);',
      '  border-radius: 2px; pointer-events: none;',
      '  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.92);',
      '  transition: opacity 0.28s ease;',
      '  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;',
      '}',
      '#questObjLine.is-fading { opacity: 0.18; }',
      '#questObjLine.is-quiet { border-left-color: rgba(160, 184, 204, 0.48); color: rgba(214, 226, 236, 0.86); }',
      '#questMapOverlay {',
      '  position: fixed; inset: 0; z-index: 14;',
      '  display: none; align-items: center; justify-content: center;',
      '  background: rgba(5, 9, 14, 0.78); backdrop-filter: blur(2px);',
      '}',
      '#questMapOverlay.open { display: flex; }',
      '#questMapFrame {',
      '  position: relative; display: flex; flex-direction: column;',
      '  background: #0b1117; border: 1px solid rgba(140, 180, 210, 0.34);',
      '  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.72);',
      '  max-width: 92vw; max-height: 92vh;',
      '}',
      '#questMapCanvas { display: block; width: min(82vw, 760px); height: min(72vh, 560px); }',
      '#questMapBar {',
      '  display: flex; align-items: center; justify-content: space-between; gap: 16px;',
      '  padding: 9px 14px; background: #090e14;',
      '  border-top: 1px solid rgba(140, 180, 210, 0.22);',
      '  font-family: ui-monospace, "SFMono-Regular", Consolas, monospace;',
      '  font-size: 11.5px; letter-spacing: 0.6px; color: #e6eef5;',
      '}',
      '#questMapObjLeft { display: flex; align-items: center; gap: 9px; min-width: 0; }',
      '#questMapObjDot { width: 7px; height: 7px; border-radius: 50%; background: #ffbe3b; flex: 0 0 auto; }',
      '#questMapObjDot.quiet { background: rgba(160, 184, 204, 0.55); }',
      '#questMapObjText { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
      '#questMapMeta { display: flex; align-items: center; gap: 14px; flex: 0 0 auto; color: #9eb4c8; font-size: 10.5px; }',
      '#questMapClose { background: none; border: 1px solid rgba(140, 180, 210, 0.28); color: #b8cad9;',
      '  font: inherit; font-size: 10px; letter-spacing: 1px; padding: 2px 7px; cursor: pointer; }',
      '#questMapClose:hover { color: #eef6fc; border-color: rgba(200, 224, 240, 0.65); }',
    ].join('\n');
    document.head.appendChild(style);
  }

  function _buildDom() {
    if (typeof document === 'undefined' || !document.body) return;
    _injectStyles();

    const hud = document.getElementById('hud') || document.body;
    if (!_dom.hudLine) {
      const line = document.createElement('div');
      line.id = 'questObjLine';
      const txt = document.createElement('span');
      txt.id = 'questObjText';
      line.appendChild(txt);
      hud.appendChild(line);
      _dom.hudLine = line;
      _dom.hudText = txt;
    }

    if (!_dom.overlay) {
      const ov = document.createElement('div');
      ov.id = 'questMapOverlay';
      ov.addEventListener('click', (e) => { if (e.target === ov) closeQuestMap(); });

      const frame = document.createElement('div');
      frame.id = 'questMapFrame';

      const cv = document.createElement('canvas');
      cv.id = 'questMapCanvas';
      cv.width = 760;
      cv.height = 560;
      frame.appendChild(cv);

      const bar = document.createElement('div');
      bar.id = 'questMapBar';

      const left = document.createElement('div');
      left.id = 'questMapObjLeft';
      const dot = document.createElement('span');
      dot.id = 'questMapObjDot';
      const objText = document.createElement('span');
      objText.id = 'questMapObjText';
      left.appendChild(dot);
      left.appendChild(objText);

      const meta = document.createElement('div');
      meta.id = 'questMapMeta';
      const dist = document.createElement('span');
      dist.id = 'questMapObjDist';
      const closeBtn = document.createElement('button');
      closeBtn.id = 'questMapClose';
      closeBtn.type = 'button';
      closeBtn.textContent = '[M / ESC] CLOSE';
      closeBtn.addEventListener('click', () => closeQuestMap());
      meta.appendChild(dist);
      meta.appendChild(closeBtn);

      bar.appendChild(left);
      bar.appendChild(meta);
      frame.appendChild(bar);
      ov.appendChild(frame);
      document.body.appendChild(ov);

      _dom.overlay = ov;
      _dom.canvas = cv;
      _dom.ctx = cv.getContext ? cv.getContext('2d') : null;
      _dom.mapObjDot = dot;
      _dom.mapObjText = objText;
      _dom.mapObjDist = dist;
    }
  }

  function _updateHudLine(text) {
    if (!_dom.hudLine || !_dom.hudText) return;
    const isQuiet = !_state.activeTarget;
    if (_dom.hudText.textContent === '') {
      _dom.hudText.textContent = text;
      _dom.hudLine.classList.toggle('is-quiet', isQuiet);
      return;
    }
    _dom.hudLine.classList.add('is-fading');
    if (_state.fadeTimer && typeof clearTimeout === 'function') clearTimeout(_state.fadeTimer);
    if (typeof setTimeout === 'function') {
      _state.fadeTimer = setTimeout(() => {
        if (_dom.hudText) _dom.hudText.textContent = _state.activeText;
        if (_dom.hudLine) {
          _dom.hudLine.classList.toggle('is-quiet', !_state.activeTarget);
          _dom.hudLine.classList.remove('is-fading');
        }
      }, 150);
    } else {
      _dom.hudText.textContent = text;
      _dom.hudLine.classList.toggle('is-quiet', isQuiet);
      _dom.hudLine.classList.remove('is-fading');
    }
  }

  // ---------- Existing Radar Minimap Hook (js/world.js drawMinimap) ----------
  function questDrawMinimapOverlay(ctx, S, pmx, pmz, k) {
    if (!ctx || typeof WORLD_SIZE === 'undefined' || typeof MINIMAP_RES === 'undefined') return;
    const half = S * 0.5;
    const rim = half - 8;

    // Subtle faint pins for already-discovered landmarks (skip active target to avoid stacking)
    const activeId = _state.activeTarget ? _state.activeTarget.landmarkId : '';
    for (let i = 0; i < _state.landmarks.length; i++) {
      const lm = _state.landmarks[i];
      if (!lm.discovered || lm.id === activeId) continue;
      const mx = (lm.x / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const mz = (lm.z / WORLD_SIZE + 0.5) * MINIMAP_RES;
      const sx = half + (mx - pmx) * k;
      const sy = half + (mz - pmz) * k;
      const dx = sx - half, dy = sy - half;
      if (dx * dx + dy * dy > rim * rim) continue;
      ctx.fillStyle = 'rgba(182, 202, 218, 0.58)';
      ctx.beginPath();
      ctx.arc(sx, sy, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active objective GTA-style pin + subtle pulsing outer ring (clamped to radar rim when far)
    const tgt = _state.activeTarget;
    if (!tgt) return;
    const mx = (tgt.x / WORLD_SIZE + 0.5) * MINIMAP_RES;
    const mz = (tgt.z / WORLD_SIZE + 0.5) * MINIMAP_RES;
    let sx = half + (mx - pmx) * k;
    let sy = half + (mz - pmz) * k;
    const vx = sx - half, vy = sy - half;
    const d = Math.hypot(vx, vy);
    const clamped = d > rim;
    if (clamped && d > 0.001) {
      sx = half + (vx / d) * rim;
      sy = half + (vy / d) * rim;
    }

    const phase = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.0022) % 1;
    const ringR = (clamped ? 4.5 : 5.5) + phase * (clamped ? 7.0 : 10.5);
    const ringAlpha = (1 - phase) * 0.62;

    ctx.save();
    ctx.strokeStyle = 'rgba(255, 190, 59, ' + ringAlpha.toFixed(3) + ')';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#0d131a';
    ctx.beginPath();
    ctx.arc(sx, sy, clamped ? 4.6 : 5.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffbe3b';
    ctx.beginPath();
    ctx.arc(sx, sy, clamped ? 3.2 : 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ---------- Overhead 2D Canvas Map Bounds & Cached Terrain Layer ----------
  function _computeMapBounds() {
    // Dynamic framing derived live from world/NPC positions so relocated landmarks
    // (such as far-west North Liaison) are always framed cleanly with zero hardcoding.
    let x0 = -170, x1 = 290, z0 = 140, z1 = 850;
    const expand = (p, padX, padZ) => {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return;
      if (p.x - padX < x0) x0 = p.x - padX;
      if (p.x + padX > x1) x1 = p.x + padX;
      if (p.z - padZ < z0) z0 = p.z - padZ;
      if (p.z + padZ > z1) z1 = p.z + padZ;
    };

    const sr = (typeof SOUTH_RIVER_CFG !== 'undefined') ? SOUTH_RIVER_CFG : null;
    if (sr) {
      expand({ x: sr.mainStreetX0, z: sr.bridgeZ0 }, 36, 40);
      expand({ x: sr.mainStreetX1, z: sr.bridgeZ1 }, 140, 100);
      if (Number.isFinite(sr.lakeCenterX) && Number.isFinite(sr.lakeRx)) {
        expand({ x: sr.lakeCenterX + sr.lakeRx, z: sr.lakeCenterZ + sr.lakeRz }, 22, 22);
      }
    }
    for (let i = 0; i < _state.landmarks.length; i++) {
      expand(_state.landmarks[i], 55, 55);
    }
    if (_state.activeTarget) expand(_state.activeTarget, 65, 65);
    expand(_playerPos(), 45, 45);
    return { x0, x1, z0, z1 };
  }

  function _worldToCanvas(x, z, b, W, H) {
    const pad = 28;
    const uw = W - pad * 2, uh = H - pad * 2;
    const spanX = Math.max(1, b.x1 - b.x0);
    const spanZ = Math.max(1, b.z1 - b.z0);
    const scale = Math.min(uw / spanX, uh / spanZ);
    const ox = (W - spanX * scale) * 0.5;
    const oz = (H - spanZ * scale) * 0.5;
    return {
      x: ox + (x - b.x0) * scale,
      y: oz + (z - b.z0) * scale,
      scale,
    };
  }

  function _buildBaseMap(W, H, b) {
    if (typeof document === 'undefined') return null;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;

    // 1. Matte dark cartographic ground
    ctx.fillStyle = '#0f161d';
    ctx.fillRect(0, 0, W, H);

    // 2. Subtle East Forest canopy wash derived from East Forest config
    const efCfg = (typeof EAST_FOREST_CFG !== 'undefined') ? EAST_FOREST_CFG : null;
    if (efCfg && efCfg.campPos && efCfg.hatTreePos) {
      const fx0 = Math.min(efCfg.hatTreePos.x, efCfg.campPos.x) - 42;
      const fx1 = Math.max(efCfg.hatTreePos.x, efCfg.campPos.x) + 64;
      const fz0 = Math.min(efCfg.hatTreePos.z, efCfg.campPos.z) - 64;
      const fz1 = Math.max(efCfg.hatTreePos.z, efCfg.campPos.z) + 18;
      const p0 = _worldToCanvas(fx0, fz0, b, W, H);
      const p1 = _worldToCanvas(fx1, fz1, b, W, H);
      ctx.fillStyle = 'rgba(34, 54, 38, 0.42)';
      ctx.beginPath();
      ctx.ellipse((p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5, (p1.x - p0.x) * 0.52, (p1.y - p0.y) * 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. Real sampled river / East Lake silhouette from southRiverCarve()
    const sr = (typeof SOUTH_RIVER_CFG !== 'undefined') ? SOUTH_RIVER_CFG : null;
    const hasCarve = (typeof southRiverCarve === 'function');
    if (hasCarve) {
      const step = 3;
      ctx.fillStyle = '#193b52';
      const pRef = _worldToCanvas(b.x0, b.z0, b, W, H);
      const sc = pRef.scale;
      for (let py = 0; py < H; py += step) {
        for (let px = 0; px < W; px += step) {
          const wx = b.x0 + (px - pRef.x) / sc;
          const wz = b.z0 + (py - pRef.y) / sc;
          const c = southRiverCarve(wx, wz);
          if (c < -0.55) {
            ctx.fillStyle = c < -2.6 ? '#143248' : '#1f4964';
            ctx.fillRect(px, py, step, step);
          }
        }
      }
    }

    // 4. Faint brutalist city band grid & subtle 100 m reference grid
    ctx.strokeStyle = 'rgba(130, 158, 182, 0.08)';
    ctx.lineWidth = 1;
    const gx0 = Math.ceil(b.x0 / 100) * 100;
    const gz0 = Math.ceil(b.z0 / 100) * 100;
    for (let x = gx0; x <= b.x1; x += 100) {
      const p0 = _worldToCanvas(x, b.z0, b, W, H);
      const p1 = _worldToCanvas(x, b.z1, b, W, H);
      ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
    }
    for (let z = gz0; z <= b.z1; z += 100) {
      const p0 = _worldToCanvas(b.x0, z, b, W, H);
      const p1 = _worldToCanvas(b.x1, z, b, W, H);
      ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
    }

    // 5. Building footprints from live global BUILDINGS array
    if (typeof BUILDINGS !== 'undefined' && Array.isArray(BUILDINGS)) {
      ctx.fillStyle = 'rgba(128, 148, 166, 0.24)';
      for (let i = 0; i < BUILDINGS.length; i++) {
        const bd = BUILDINGS[i];
        if (!bd || !Number.isFinite(bd.x) || !Number.isFinite(bd.z)) continue;
        if (bd.x < b.x0 - 20 || bd.x > b.x1 + 20 || bd.z < b.z0 - 20 || bd.z > b.z1 + 20) continue;
        const w = Math.max(2, (bd.w || bd.width || 10));
        const d = Math.max(2, (bd.d || bd.depth || 10));
        const p = _worldToCanvas(bd.x - w * 0.5, bd.z - d * 0.5, b, W, H);
        ctx.fillRect(p.x, p.y, Math.max(1.5, w * p.scale), Math.max(1.5, d * p.scale));
      }
    }

    // 6. Live roads, secondary lanes & bridge deck
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (typeof SOUTH_RIVER_TOWN_ROADS !== 'undefined' && Array.isArray(SOUTH_RIVER_TOWN_ROADS)) {
      for (let i = 0; i < SOUTH_RIVER_TOWN_ROADS.length; i++) {
        const r = SOUTH_RIVER_TOWN_ROADS[i];
        if (!r || !Array.isArray(r.pts) || r.pts.length < 2) continue;
        const p0 = _worldToCanvas(r.pts[0][0], r.pts[0][1], b, W, H);
        ctx.strokeStyle = 'rgba(154, 170, 184, 0.52)';
        ctx.lineWidth = Math.max(2, (r.w || 6) * p0.scale);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        for (let j = 1; j < r.pts.length; j++) {
          const pj = _worldToCanvas(r.pts[j][0], r.pts[j][1], b, W, H);
          ctx.lineTo(pj.x, pj.y);
        }
        ctx.stroke();
      }
    } else if (sr) {
      // Fallback straight/curved lines directly from SOUTH_RIVER_CFG helpers
      if (typeof townMainStreetZ === 'function') {
        ctx.strokeStyle = 'rgba(154, 170, 184, 0.52)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        for (let x = sr.mainStreetX0; x <= sr.mainStreetX1; x += 12) {
          const p = _worldToCanvas(x, townMainStreetZ(x), b, W, H);
          if (x === sr.mainStreetX0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
      if (typeof townConnectorX === 'function') {
        ctx.strokeStyle = 'rgba(154, 170, 184, 0.48)';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        for (let z = 210; z <= 662; z += 16) {
          const p = _worldToCanvas(townConnectorX(z), z, b, W, H);
          if (z === 210) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
    }

    // Bridge deck span + gateway stem
    if (sr) {
      const bTop = _worldToCanvas(-(sr.bridgeTotalHW || 8), sr.bridgeZ0, b, W, H);
      const bBot = _worldToCanvas((sr.bridgeTotalHW || 8), sr.bridgeZ1, b, W, H);
      ctx.fillStyle = 'rgba(196, 208, 220, 0.72)';
      ctx.fillRect(bTop.x, bTop.y, Math.max(4, bBot.x - bTop.x), Math.max(6, bBot.y - bTop.y));
      // South approach continuation
      const a0 = _worldToCanvas(0, sr.bridgeZ1, b, W, H);
      const a1 = _worldToCanvas(0, Math.min(b.z1 - 10, sr.southApproachZ1 || (sr.bridgeZ1 + 52)), b, W, H);
      ctx.strokeStyle = 'rgba(154, 170, 184, 0.42)';
      ctx.lineWidth = Math.max(3, 10 * a0.scale);
      ctx.beginPath(); ctx.moveTo(a0.x, a0.y); ctx.lineTo(a1.x, a1.y); ctx.stroke();
      // Gateway stem linking bridge to Main Street
      const g0 = _worldToCanvas(0, 664, b, W, H);
      const g1 = _worldToCanvas(0, sr.bridgeZ0, b, W, H);
      ctx.strokeStyle = 'rgba(176, 190, 204, 0.58)';
      ctx.lineWidth = Math.max(3, 11 * g0.scale);
      ctx.beginPath(); ctx.moveTo(g0.x, g0.y); ctx.lineTo(g1.x, g1.y); ctx.stroke();
    }

    // 7. Curved East Forest dirt trail from live EAST_FOREST_CFG.trailPts
    if (efCfg && Array.isArray(efCfg.trailPts) && efCfg.trailPts.length >= 2) {
      ctx.save();
      ctx.strokeStyle = 'rgba(168, 146, 108, 0.62)';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = 0; i < efCfg.trailPts.length; i++) {
        const pt = efCfg.trailPts[i];
        const p = _worldToCanvas(pt.x, pt.z, b, W, H);
        if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 8. Subtle compass north mark + minimalist district captions
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.fillStyle = 'rgba(168, 190, 208, 0.42)';
    ctx.textAlign = 'center';
    const cityPt = _worldToCanvas(0, 178, b, W, H);
    if (cityPt.y > 18) ctx.fillText('CITY CORE', cityPt.x, cityPt.y);
    const townPt = _worldToCanvas(-55, 650, b, W, H);
    ctx.fillText('RIVER TOWN', townPt.x, townPt.y);
    if (sr && Number.isFinite(sr.lakeCenterX)) {
      const lkPt = _worldToCanvas(sr.lakeCenterX, sr.lakeCenterZ, b, W, H);
      ctx.fillStyle = 'rgba(130, 180, 210, 0.45)';
      ctx.fillText('EAST LAKE', lkPt.x, lkPt.y);
    }

    ctx.fillStyle = 'rgba(198, 218, 234, 0.65)';
    ctx.font = '700 11px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.fillText('N', W - 26, 24);
    ctx.strokeStyle = 'rgba(198, 218, 234, 0.48)';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(W - 26, 28); ctx.lineTo(W - 26, 40); ctx.stroke();

    return cv;
  }

  function _drawMapFrame() {
    if (!_state.mapOpen || !_dom.ctx || !_dom.canvas) return;
    const ctx = _dom.ctx;
    const W = _dom.canvas.width;
    const H = _dom.canvas.height;

    const bounds = _computeMapBounds();
    const key = [Math.round(bounds.x0), Math.round(bounds.x1), Math.round(bounds.z0), Math.round(bounds.z1), W, H].join('|');
    if (!_dom.baseCanvas || _dom.baseKey !== key) {
      _dom.bounds = bounds;
      _dom.baseKey = key;
      _dom.baseCanvas = _buildBaseMap(W, H, bounds);
    }

    ctx.clearRect(0, 0, W, H);
    if (_dom.baseCanvas) ctx.drawImage(_dom.baseCanvas, 0, 0);

    const activeId = _state.activeTarget ? _state.activeTarget.landmarkId : '';
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.textAlign = 'center';

    // Faint small pins for already-discovered landmarks
    for (let i = 0; i < _state.landmarks.length; i++) {
      const lm = _state.landmarks[i];
      if (!lm.discovered || lm.id === activeId) continue;
      const p = _worldToCanvas(lm.x, lm.z, _dom.bounds, W, H);
      ctx.fillStyle = 'rgba(12, 18, 24, 0.85)';
      ctx.beginPath(); ctx.arc(p.x, p.y, 4.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(176, 196, 212, 0.68)';
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.7, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(182, 200, 214, 0.62)';
      ctx.fillText(lm.label, p.x, p.y - 8);
    }

    // Bright active objective pin with subtle pulsing outer ring (GTA-style)
    const tgt = _state.activeTarget;
    if (tgt) {
      const p = _worldToCanvas(tgt.x, tgt.z, _dom.bounds, W, H);
      const t = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.0018) % 1;
      const pulseR = 7 + t * 18;
      const pulseAlpha = (1 - t) * 0.68;

      ctx.save();
      ctx.strokeStyle = 'rgba(255, 190, 59, ' + pulseAlpha.toFixed(3) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, pulseR, 0, Math.PI * 2); ctx.stroke();

      ctx.fillStyle = 'rgba(255, 190, 59, 0.22)';
      ctx.beginPath(); ctx.arc(p.x, p.y, 9.5, 0, Math.PI * 2); ctx.fill();

      ctx.fillStyle = '#0c1218';
      ctx.beginPath(); ctx.arc(p.x, p.y, 6.2, 0, Math.PI * 2); ctx.fill();

      ctx.fillStyle = '#ffbe3b';
      ctx.beginPath(); ctx.arc(p.x, p.y, 4.3, 0, Math.PI * 2); ctx.fill();

      if (tgt.label) {
        ctx.fillStyle = '#ffd57a';
        ctx.font = '700 10px ui-monospace, SFMono-Regular, Consolas, monospace';
        ctx.fillText(tgt.label, p.x, p.y - 12);
      }
      ctx.restore();
    }

    // Live player arrow rotated by -yaw (north = up = -z)
    const pp = _playerPos();
    if (pp) {
      const p = _worldToCanvas(pp.x, pp.z, _dom.bounds, W, H);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(-_playerYaw());
      ctx.fillStyle = '#0b1117';
      ctx.beginPath();
      ctx.moveTo(0, -10); ctx.lineTo(7, 8); ctx.lineTo(0, 4.5); ctx.lineTo(-7, 8);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#7df9ff';
      ctx.beginPath();
      ctx.moveTo(0, -8); ctx.lineTo(5.2, 6); ctx.lineTo(0, 3); ctx.lineTo(-5.2, 6);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }

    // Sync bottom objective bar text + live distance
    if (_dom.mapObjText) _dom.mapObjText.textContent = _state.activeText;
    if (_dom.mapObjDot) _dom.mapObjDot.classList.toggle('quiet', !tgt);
    if (_dom.mapObjDist) {
      _dom.mapObjDist.textContent = (tgt && pp)
        ? Math.round(Math.hypot(tgt.x - pp.x, tgt.z - pp.z)) + ' m'
        : '';
    }

    if (typeof requestAnimationFrame === 'function') {
      _state.mapRaf = requestAnimationFrame(_drawMapFrame);
    }
  }

  function _canToggleMapOpen() {
    // Do not interrupt title overlay, death, intro, NPC shop, TAB menu, or active cutscenes
    if (typeof INTRO !== 'undefined' && INTRO && INTRO.active) return false;
    if (typeof player !== 'undefined' && player && player.dead) return false;
    if (typeof uiStarted !== 'undefined' && !uiStarted) return false;
    if (typeof uiModalOpen !== 'undefined' && uiModalOpen) return false;
    if (typeof isEastForestCutsceneActive === 'function' && isEastForestCutsceneActive()) return false;
    if (typeof isNorthLiaisonActive === 'function' && isNorthLiaisonActive()) return false;
    const hud = (typeof document !== 'undefined') ? document.getElementById('hud') : null;
    if (hud && (hud.classList.contains('title-open') || hud.classList.contains('cutscene'))) return false;
    return true;
  }

  function openQuestMap() {
    if (_state.mapOpen) return true;
    if (!_canToggleMapOpen()) return false;
    if (!_dom.overlay) _buildDom();
    evaluateQuestState();
    _state.mapOpen = true;
    if (typeof uiModalOpen !== 'undefined') {
      try { uiModalOpen = true; } catch (_) {}
    }
    if (typeof document !== 'undefined' && document.pointerLockElement && document.exitPointerLock) {
      try { document.exitPointerLock(); } catch (_) {}
    }
    if (typeof refs !== 'undefined' && refs && refs.pause && refs.pause.style) {
      refs.pause.style.display = 'none';
    }
    if (_dom.overlay) _dom.overlay.classList.add('open');
    if (typeof audioUi === 'function') try { audioUi(); } catch (_) {}
    _drawMapFrame();
    return true;
  }

  function closeQuestMap() {
    if (!_state.mapOpen) return false;
    _state.mapOpen = false;
    if (_state.mapRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(_state.mapRaf);
      _state.mapRaf = 0;
    }
    if (_dom.overlay) _dom.overlay.classList.remove('open');
    if (typeof uiModalOpen !== 'undefined') {
      try { uiModalOpen = false; } catch (_) {}
    }
    if (typeof renderer !== 'undefined' && renderer && renderer.domElement && renderer.domElement.requestPointerLock) {
      try {
        const res = renderer.domElement.requestPointerLock();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_) {}
    }
    if (typeof audioUi === 'function') try { audioUi(); } catch (_) {}
    return true;
  }

  function toggleQuestMap() {
    return _state.mapOpen ? closeQuestMap() : openQuestMap();
  }

  function _onKeyDown(e) {
    if (!e || e.repeat) return;
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'KeyM') {
      if (_state.mapOpen || _canToggleMapOpen()) {
        e.preventDefault();
        e.stopPropagation();
        toggleQuestMap();
      }
    } else if (e.code === 'Escape' && _state.mapOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeQuestMap();
    }
  }

  // ---------- Init / Cleanup / Public API ----------
  function initQuestTracker() {
    if (_state.initialized) return getQuestTrackerState();
    _state.initialized = true;
    _buildDom();
    evaluateQuestState();
    if (typeof setInterval === 'function' && !_state.pollTimer) {
      _state.pollTimer = setInterval(evaluateQuestState, POLL_MS);
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('keydown', _onKeyDown, true);
    }
    return getQuestTrackerState();
  }

  function disposeQuestTracker() {
    if (_state.pollTimer && typeof clearInterval === 'function') {
      clearInterval(_state.pollTimer);
      _state.pollTimer = null;
    }
    if (_state.mapRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(_state.mapRaf);
      _state.mapRaf = 0;
    }
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('keydown', _onKeyDown, true);
    }
    _state.mapOpen = false;
    _state.initialized = false;
  }

  function setQuestObjectiveHook(fn) {
    _state.act2Hook = (typeof fn === 'function') ? fn : null;
    return evaluateQuestState();
  }

  function getQuestTrackerState() {
    return {
      initialized: _state.initialized,
      activeId: _state.activeId,
      activeText: _state.activeText,
      activeTarget: _state.activeTarget ? { ..._state.activeTarget } : null,
      landmarks: _state.landmarks.map(l => ({ ...l })),
      mapOpen: _state.mapOpen,
    };
  }

  // Exports for classic <script> architecture
  global.OBJ_TEXT = OBJ_TEXT;
  global.initQuestTracker = initQuestTracker;
  global.disposeQuestTracker = disposeQuestTracker;
  global.evaluateQuestState = evaluateQuestState;
  global.questDrawMinimapOverlay = questDrawMinimapOverlay;
  global.openQuestMap = openQuestMap;
  global.closeQuestMap = closeQuestMap;
  global.toggleQuestMap = toggleQuestMap;
  global.setQuestObjectiveHook = setQuestObjectiveHook;
  global.getQuestTrackerState = getQuestTrackerState;
  if (typeof globalThis !== 'undefined') {
    globalThis.initQuestTracker = initQuestTracker;
    globalThis.disposeQuestTracker = disposeQuestTracker;
    globalThis.evaluateQuestState = evaluateQuestState;
    globalThis.questDrawMinimapOverlay = questDrawMinimapOverlay;
    globalThis.openQuestMap = openQuestMap;
    globalThis.closeQuestMap = closeQuestMap;
    globalThis.toggleQuestMap = toggleQuestMap;
    globalThis.setQuestObjectiveHook = setQuestObjectiveHook;
    globalThis.getQuestTrackerState = getQuestTrackerState;
  }

  // Auto-init cleanly once DOM is ready in browser
  if (typeof document !== 'undefined' && document.body && document.readyState !== 'loading') {
    initQuestTracker();
  } else if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('DOMContentLoaded', initQuestTracker, { once: true });
  }
})(typeof window !== 'undefined' ? window : globalThis);
