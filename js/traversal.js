// ============================================================
// traversal.js — TK Ground Dash (double-tap W/A/S/D) and
// stealth sound cues for Ground Dash and active TK Hover.
// Standalone module: loads after player/tk/fx/audio in index.html.
// ============================================================

// Single clean unlock gate for future skill-tree / progression wiring.
// To gate Dash later, replace isDashUnlocked() body with e.g. skillUnlocked('dash').
const DASH_UNLOCKED_DEFAULT = true;

const TRAVERSAL_CFG = {
  // Double-tap ground dash
  doubleTapWindowMs: 240,    // crisp tap window (220-260 ms), ignores key repeat
  dashDistance: 7.0,         // horizontal burst distance (m)
  dashDuration: 0.20,        // burst duration (s)
  dashCarrySpeed: 12.2,      // carryover sprint momentum after burst (m/s)
  dashCooldown: 0.70,        // cooldown between dashes (s)
  dashEnergyCost: 8.0,       // TK energy cost per dash
  dashFovKick: 4.5,          // brief subtle FOV kick (deg)
  dashShake: 0.045,          // subtle camera punch
  dashSoundRadius: 12.0,     // stealth fxSoundRing + close-range enemy investigate (m)
  dashMaxStepDist: 0.35,     // collision substep size (< PLAYER_RADIUS 0.45 m)
  dashMaxOffCurbY: 0.65,     // allow light off-curb dashes; block mid-jump / high air
  dashMaxOffCurbVy: 4.5,     // reject dash when launching upward or falling hard
  dashTrailInterval: 0.045,  // seconds between faint dash trail puffs during burst

  // Active TK Hover periodic stealth sound cue
  hoverSoundRadius: 25.0,    // larger stealth fxSoundRing while hovering (m)
  hoverSoundInterval: 1.20,  // seconds between periodic hover noise pulses
  hoverSoundFirstDelay: 0.25 // initial pulse delay after hover engages (s)
};

const _DASH_DIR_KEYS = {
  KeyW: { ix: 0, iz: -1 },
  KeyS: { ix: 0, iz: 1 },
  KeyA: { ix: -1, iz: 0 },
  KeyD: { ix: 1, iz: 0 },
};

const _travState = {
  initialized: false,
  cooldownT: 0,
  dashing: false,
  dashElapsed: 0,
  dashDirX: 0,
  dashDirZ: -1,
  dashSpeed: 0,
  dashDistMoved: 0,
  dashTrailT: 0,
  dashBlocked: false,
  dashCount: 0,
  hoverWasActive: false,
  hoverPulseT: 0,
  hoverPulseCount: 0,
  lastTapAt: { KeyW: -9999, KeyA: -9999, KeyS: -9999, KeyD: -9999 },
  lastDashAtMs: -9999,
};

let _dashNoiseBuf = null;
let _dashNoiseAC = null;
let _lastDashWhooshT = -99;

function _travNowMs() {
  return (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? performance.now()
    : Date.now();
}

function _travNowSec() {
  return (typeof nowSec === 'function') ? nowSec() : _travNowMs() * 0.001;
}

function isDashUnlocked() {
  return (typeof window !== 'undefined' && typeof window.DASH_UNLOCKED_DEFAULT === 'boolean')
    ? window.DASH_UNLOCKED_DEFAULT
    : !!DASH_UNLOCKED_DEFAULT;
}

function isDashing() {
  return !!_travState.dashing;
}

function _clearDashTaps() {
  _travState.lastTapAt.KeyW = -9999;
  _travState.lastTapAt.KeyA = -9999;
  _travState.lastTapAt.KeyS = -9999;
  _travState.lastTapAt.KeyD = -9999;
}

function _travGroundAt(x, z) {
  if (typeof surfaceHeightAt === 'function') return surfaceHeightAt(x, z);
  if (typeof heightAt === 'function') return heightAt(x, z);
  return 0;
}

function _travControlOk() {
  if (typeof player === 'undefined' || !player || player.dead) return false;
  if (typeof playerControlActive === 'function' && !playerControlActive()) return false;
  return true;
}

function _canGroundDash() {
  if (!isDashUnlocked()) return false;
  if (!_travControlOk()) return false;
  if (player.hover) return false; // never interrupt active TK Hover
  if (_travState.dashing) return false;
  if (_travState.cooldownT > 0) return false;
  if (typeof tk !== 'undefined' && tk && Number.isFinite(tk.energy)) {
    if (tk.energy < TRAVERSAL_CFG.dashEnergyCost) return false;
  }
  if (player.grounded) return true;
  // Light off-curb tolerance: allow dash while briefly stepping off a curb, not mid-jump
  const gY = _travGroundAt(player.pos.x, player.pos.z);
  const above = player.pos.y - gY;
  return Number.isFinite(above) &&
    above <= TRAVERSAL_CFG.dashMaxOffCurbY &&
    Math.abs(player.vel.y || 0) <= TRAVERSAL_CFG.dashMaxOffCurbVy;
}

function _emitTraversalSound(x, y, z, radius, impactSpeed, mass) {
  if (!Number.isFinite(x + y + z + radius) || radius <= 0) return { radius: 0, alerted: 0 };
  if (typeof stealthEmitNoise === 'function') {
    // stealthEmitNoise emits both fxSoundRing + radar blip + enemy investigate alert
    return stealthEmitNoise(x, y, z, impactSpeed, mass, { radiusOverride: radius });
  }
  if (typeof fxSoundRing === 'function') {
    fxSoundRing(x, y, z, radius);
  }
  return { radius, alerted: 0 };
}

function _playDashWhoosh() {
  if (typeof AC === 'undefined' || !AC || typeof masterGain === 'undefined' || !masterGain) return;
  if (typeof muted !== 'undefined' && muted) return;
  if (AC.state !== 'running') return;
  if (typeof _activeVoices !== 'undefined' && typeof MAX_AUDIO_VOICES !== 'undefined' && _activeVoices >= MAX_AUDIO_VOICES) {
    return;
  }
  const t = AC.currentTime;
  if (t - _lastDashWhooshT < 0.08) return;
  _lastDashWhooshT = t;

  try {
    if (!_dashNoiseBuf || _dashNoiseAC !== AC) {
      if (typeof _makeNoiseBuffer === 'function') {
        _dashNoiseBuf = _makeNoiseBuffer(0.35, true);
      } else {
        const len = Math.max(1, Math.floor(AC.sampleRate * 0.35));
        const buf = AC.createBuffer(1, len, AC.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        _dashNoiseBuf = buf;
      }
      _dashNoiseAC = AC;
    }

    // Soft filtered air whoosh
    const src = AC.createBufferSource();
    src.buffer = _dashNoiseBuf;

    const filter = AC.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(1.5, t);
    filter.frequency.setValueAtTime(920, t);
    filter.frequency.exponentialRampToValueAtTime(260, t + 0.22);

    const g = AC.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.16, t + 0.025);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);

    src.connect(filter);
    filter.connect(g);
    g.connect(masterGain);

    // Subtle low air push
    const osc = AC.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(66, t + 0.14);

    const og = AC.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.linearRampToValueAtTime(0.075, t + 0.015);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);

    osc.connect(og);
    og.connect(masterGain);

    if (typeof _activeVoices !== 'undefined') _activeVoices++;
    src.onended = () => {
      if (typeof _activeVoices !== 'undefined' && _activeVoices > 0) _activeVoices--;
      try { src.disconnect(); filter.disconnect(); g.disconnect(); } catch (e) {}
    };
    osc.onended = () => {
      try { osc.disconnect(); og.disconnect(); } catch (e) {}
    };

    src.start(t);
    src.stop(t + 0.25);
    osc.start(t);
    osc.stop(t + 0.17);
  } catch (e) {
    // Ignore transient WebAudio graph errors in muted/locked contexts
  }
}

function tryGroundDash(dirCode) {
  const dir = _DASH_DIR_KEYS[dirCode];
  if (!dir) return false;
  if (!_canGroundDash()) return false;

  // Camera-relative XZ direction matching js/player.js (yaw only)
  // F = (-sin yaw, -cos yaw), R = (cos yaw, -sin yaw)
  const yaw = player.yaw || 0;
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  let dx = dir.ix * cy + dir.iz * sy;
  let dz = -dir.ix * sy + dir.iz * cy;
  const dl = Math.hypot(dx, dz);
  if (dl < 1e-4) return false;
  dx /= dl;
  dz /= dl;

  // Resource spend + TK regen delay
  if (typeof tk !== 'undefined' && tk && Number.isFinite(tk.energy)) {
    tk.energy = Math.max(0, tk.energy - TRAVERSAL_CFG.dashEnergyCost);
    tk.lastUseT = _travNowSec();
  }

  const dur = Math.max(0.05, TRAVERSAL_CFG.dashDuration);
  _travState.dashing = true;
  _travState.dashElapsed = 0;
  _travState.dashDirX = dx;
  _travState.dashDirZ = dz;
  _travState.dashSpeed = TRAVERSAL_CFG.dashDistance / dur;
  _travState.dashDistMoved = 0;
  _travState.dashTrailT = 0;
  _travState.dashBlocked = false;
  _travState.cooldownT = TRAVERSAL_CFG.dashCooldown;
  _travState.dashCount++;
  _travState.lastDashAtMs = _travNowMs();

  player.crouched = false;
  player.fovKick = Math.max(player.fovKick || 0, TRAVERSAL_CFG.dashFovKick);
  if (typeof shakeCamera === 'function') shakeCamera(TRAVERSAL_CFG.dashShake, dx, dz);

  // Faint dust puff / air ripple + subtle trail
  if (typeof fxReleasePuff === 'function') {
    fxReleasePuff(player.pos.x, player.pos.y + 0.14, player.pos.z);
  }
  if (typeof fxDashTrail === 'function') {
    fxDashTrail(player.pos.x, player.pos.y + 0.25, player.pos.z, dx, dz);
  }

  _playDashWhoosh();

  // Small stealth sound ring so only very close guards investigate
  _emitTraversalSound(
    player.pos.x,
    player.pos.y,
    player.pos.z,
    TRAVERSAL_CFG.dashSoundRadius,
    10,
    8
  );
  return true;
}

function _onTraversalKeyDown(e) {
  if (!e || e.repeat) return;
  const code = e.code;
  if (!_DASH_DIR_KEYS[code]) return;
  if (typeof document !== 'undefined' && typeof renderer !== 'undefined' && renderer && renderer.domElement) {
    if (document.pointerLockElement !== renderer.domElement) return;
  }
  if (!_travControlOk()) return;

  const now = _travNowMs();
  const prev = _travState.lastTapAt[code];
  if (prev > 0 && (now - prev) <= TRAVERSAL_CFG.doubleTapWindowMs) {
    _clearDashTaps();
    tryGroundDash(code);
  } else {
    _clearDashTaps();
    _travState.lastTapAt[code] = now;
  }
}

function _onTraversalBlur() {
  _clearDashTaps();
}

function initTraversal() {
  if (_travState.initialized) return;
  _travState.initialized = true;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', _onTraversalKeyDown);
    window.addEventListener('blur', _onTraversalBlur);
  }
}

function resetTraversal() {
  _travState.cooldownT = 0;
  _travState.dashing = false;
  _travState.dashElapsed = 0;
  _travState.dashDistMoved = 0;
  _travState.dashTrailT = 0;
  _travState.dashBlocked = false;
  _travState.hoverWasActive = false;
  _travState.hoverPulseT = 0;
  _clearDashTaps();
}

function _finishDash(applyCarry) {
  const dx = _travState.dashDirX;
  const dz = _travState.dashDirZ;
  _travState.dashing = false;
  _travState.dashElapsed = 0;
  if (typeof player !== 'undefined' && player) {
    if (applyCarry && !_travState.dashBlocked) {
      player.vel.x = dx * TRAVERSAL_CFG.dashCarrySpeed;
      player.vel.z = dz * TRAVERSAL_CFG.dashCarrySpeed;
    } else if (_travState.dashBlocked) {
      player.vel.x = 0;
      player.vel.z = 0;
    }
  }
}

function updateTraversal(dt, time) {
  if (!Number.isFinite(dt) || dt <= 0) return;

  if (_travState.cooldownT > 0) {
    _travState.cooldownT = Math.max(0, _travState.cooldownT - dt);
  }

  if (typeof player === 'undefined' || !player || player.dead) {
    if (_travState.dashing) _finishDash(false);
    _travState.hoverWasActive = false;
    _travState.hoverPulseT = 0;
    return;
  }

  // ---- Active ground dash substepped motion (collision-safe) ----
  if (_travState.dashing) {
    if (player.hover) {
      // Hover always takes priority — never override or fight TK flight
      _finishDash(false);
    } else {
      const remTime = Math.max(0, TRAVERSAL_CFG.dashDuration - _travState.dashElapsed);
      const stepDt = Math.min(dt, remTime);
      const totalStep = _travState.dashSpeed * stepDt;
      const maxSub = Math.max(0.1, TRAVERSAL_CFG.dashMaxStepDist);
      const subSteps = Math.max(1, Math.ceil(totalStep / maxSub));
      const subDist = totalStep / subSteps;
      const dx = _travState.dashDirX;
      const dz = _travState.dashDirZ;
      const stepUp = (typeof STEP_UP === 'number') ? STEP_UP : 0.55;

      for (let i = 0; i < subSteps; i++) {
        const px = player.pos.x;
        const pz = player.pos.z;
        player.pos.x += dx * subDist;
        player.pos.z += dz * subDist;

        if (typeof resolveStatics === 'function') resolveStatics();

        // Keep feet above terrain/curbs along the burst without teleporting onto roofs
        const gY = _travGroundAt(player.pos.x, player.pos.z);
        if (Number.isFinite(gY) && gY > player.pos.y && gY <= player.pos.y + stepUp) {
          player.pos.y = gY;
          if (player.vel.y < 0) player.vel.y = 0;
        }

        const forwardMoved = (player.pos.x - px) * dx + (player.pos.z - pz) * dz;
        _travState.dashDistMoved += Math.max(0, forwardMoved);
        if (subDist > 0.01 && forwardMoved < subDist * 0.15) {
          _travState.dashBlocked = true;
          break;
        }
      }

      // Faint trailing air motes along the burst
      _travState.dashTrailT += dt;
      if (_travState.dashTrailT >= TRAVERSAL_CFG.dashTrailInterval) {
        _travState.dashTrailT = 0;
        if (typeof fxDashTrail === 'function') {
          fxDashTrail(player.pos.x, player.pos.y + 0.25, player.pos.z, dx, dz);
        }
      }

      // Keep velocity aligned during burst so grounded bob/camera feels cohesive
      player.vel.x = dx * TRAVERSAL_CFG.dashCarrySpeed;
      player.vel.z = dz * TRAVERSAL_CFG.dashCarrySpeed;

      _travState.dashElapsed += stepDt;
      if (_travState.dashBlocked || _travState.dashElapsed >= TRAVERSAL_CFG.dashDuration - 1e-4) {
        _finishDash(true);
      }
    }
  }

  // ---- Active TK Hover periodic stealth sound cue ----
  if (player.hover && _travControlOk()) {
    if (!_travState.hoverWasActive) {
      _travState.hoverWasActive = true;
      _travState.hoverPulseT = Math.max(0, TRAVERSAL_CFG.hoverSoundInterval - TRAVERSAL_CFG.hoverSoundFirstDelay);
    }
    _travState.hoverPulseT += dt;
    if (_travState.hoverPulseT >= TRAVERSAL_CFG.hoverSoundInterval) {
      _travState.hoverPulseT -= TRAVERSAL_CFG.hoverSoundInterval;
      _travState.hoverPulseCount++;
      const gY = _travGroundAt(player.pos.x, player.pos.z);
      const ringY = Number.isFinite(gY) ? gY : player.pos.y;
      _emitTraversalSound(
        player.pos.x,
        ringY,
        player.pos.z,
        TRAVERSAL_CFG.hoverSoundRadius,
        10,
        10
      );
    }
  } else {
    _travState.hoverWasActive = false;
    _travState.hoverPulseT = 0;
  }
}

function getTraversalState() {
  return {
    unlocked: isDashUnlocked(),
    dashing: _travState.dashing,
    cooldownT: _travState.cooldownT,
    dashDistMoved: _travState.dashDistMoved,
    dashBlocked: _travState.dashBlocked,
    dashCount: _travState.dashCount,
    hoverPulseCount: _travState.hoverPulseCount,
    hoverPulseT: _travState.hoverPulseT,
  };
}

if (typeof window !== 'undefined') {
  window.DASH_UNLOCKED_DEFAULT = DASH_UNLOCKED_DEFAULT;
  window.TRAVERSAL_CFG = TRAVERSAL_CFG;
  window.isDashUnlocked = isDashUnlocked;
  window.isDashing = isDashing;
  window.tryGroundDash = tryGroundDash;
  window.initTraversal = initTraversal;
  window.updateTraversal = updateTraversal;
  window.resetTraversal = resetTraversal;
  window.getTraversalState = getTraversalState;
}
