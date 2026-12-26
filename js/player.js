// ============================================================
// player.js — first-person controller: pointer-lock mouse look,
// WASD/sprint/jump movement, terrain + building + tree collision,
// wading limits, standing on props, fall/debris damage, camera
// bob & shake. Player position = feet; camera adds eye height.
// ============================================================
//
// FILE MAP:
//   player state + initPlayer · updatePlayer movement ·
//   resolveStatics (building/tree collision) · updateCamera +
//   shake · first-person viewmodel · damagePlayer/vitals/respawn

const player = {
  pos: new THREE.Vector3(SPAWN.x, 0, SPAWN.z),
  vel: new THREE.Vector3(),
  yaw: 0,
  pitch: 0,
  grounded: false,
  hp: PLAYER.hpMax,
  trac: new THREE.Vector3(), // external accel (TK tractor pull), fed by environment.js
  lastDamageT: -99,
  sinceDamageT: PLAYER.hpRegenDelay,
  bobT: 0,
  dead: false,
  god: false,      // debug/HUD toggle [U / ~] — blocks HP loss while preserving physics & AI
  hover: false,     // TK hover active — powered flight-lite, drains energy
  hoverFov: 0,      // smoothed FOV widen while hovering (speed-scaled)
  fovKick: 0,       // temporary FOV widen for speed feel
  crouched: false,  // stealth crouch toggle [C]
  crouchFrac: 0,    // smoothed 0..1 crouch blend for camera height
  respawnPos: new THREE.Vector3(SPAWN.x, 0, SPAWN.z),
};
const keys = {};
let camShake = 0;

function initPlayer() {
  player.pos.set(SPAWN.x, heightAt(SPAWN.x, SPAWN.z) + 0.1, SPAWN.z);
  player.yaw = 0; // face -z into the ruined city
  player.vel.set(0, 0, 0);
  initViewmodel();

  const canvas = renderer.domElement;
  canvas.addEventListener('click', () => {
    if (!player.dead && !document.pointerLockElement) canvas.requestPointerLock();
  });
  document.addEventListener('pointerlockchange', () => {
    uiSetLock(document.pointerLockElement === canvas);
  });
  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas || player.dead) return;
    if (typeof playerControlActive === 'function' && !playerControlActive()) return; // cutscene
    player.yaw -= e.movementX * MOUSE_SENS;
    player.pitch -= e.movementY * MOUSE_SENS;
    player.pitch = Math.max(-1.55, Math.min(1.55, player.pitch));
  });
  window.addEventListener('keydown', (e) => {
    keys[e.code] = true;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) tryHover();
    }
    if ((e.code === 'KeyU' || e.code === 'Backquote') && !e.repeat && !player.dead) {
      e.preventDefault();
      toggleGodMode();
    }
    if (!e.repeat && !player.dead && document.pointerLockElement === canvas &&
        (typeof playerControlActive !== 'function' || playerControlActive())) {
      if (e.code === 'KeyX') {
        if (typeof invCycleHotbar === 'function') invCycleHotbar(1);
        else fpCycleWeapon();
      } else if (e.code === 'KeyV') {
        if (fpWeapon && fpWeapon.desired === 'gun') fpGunBash();
        else fpEquipWeapon('gun');
      } else if (e.code === 'KeyC' && !player.hover) player.crouched = !player.crouched;
    }
  });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
}

function setGodMode(enabled) {
  player.god = !!enabled;
  if (typeof uiSyncGodMode === 'function') uiSyncGodMode();
  if (typeof audioUi === 'function') audioUi();
  if (typeof uiToast === 'function') {
    uiToast(
      player.god ? 'GOD MODE ON' : 'GOD MODE OFF',
      player.god ? 'damage immune · physics, knockback & AI active' : 'normal damage restored'
    );
  }
  return player.god;
}

function toggleGodMode() {
  return setGodMode(!player.god);
}

function distToPlayer(x, y, z) {
  const dx = x - player.pos.x, dy = y - (player.pos.y + 1), dz = z - player.pos.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// TK hover: Space while airborne toggles powered flight. Gravity is
// suspended — velocity eases toward the camera-relative wish direction
// (W/S follow pitch, so look up to climb / down to dive) capped by
// mastery-scaled hoverSpeedMax(). Idle holds altitude (HOVER_SINK = 0).
// Costs TK energy every second; empty energy or touchdown drops you.
function tryHover() {
  if (player.dead || player.grounded) return;
  // HOVER is a skill-tree node — the world doesn't know flight yet
  if (!skillUnlocked('hover')) { denySkill('hover'); return; }
  if (player.hover) { player.hover = false; return; }
  if ((typeof tk !== 'undefined' ? tk.energy : 0) <= 0) return;
  player.hover = true;
  // the grip catches you — bleed most of a hard fall's speed on engage
  player.vel.y = Math.max(player.vel.y * 0.35, -6);
  player.fovKick = 3;
  shakeCamera(0.08);
  if (typeof fxDashBurst === 'function') fxDashBurst(player.pos.x, player.pos.y, player.pos.z);
}

function updatePlayer(dt, time) {
  // intro cutscene — the player is walking with Dan; world simulates
  // around them but they can't move, look, or spend TK
  if (typeof playerControlActive === 'function' && !playerControlActive()) {
    player.vel.set(0, 0, 0);
    player.grounded = true;
    // camera + viewmodel belong to the cutscene's keyframes — don't let
    // updateCamera/updateViewmodel fight them or unhide the FP arms
    if (vmGroup) vmGroup.visible = false;
    if (bodyRig) bodyRig.visible = false;
    resolveStatics();
    updateVitals(dt, time);
    return;
  }
  if (player.dead) {
    // slow death cam drift
    camera.position.set(player.pos.x, player.pos.y + EYE_HEIGHT + 0.6, player.pos.z);
    camera.rotation.set(player.pitch * 0.4, player.yaw, 0.4);
    if (vmGroup) vmGroup.visible = false;
    if (bodyRig) bodyRig.visible = false;
    return;
  }

  // ---------- input → wish direction ----------
  let ix = 0, iz = 0;
  if (keys['KeyW'] || keys['ArrowUp']) iz -= 1;
  if (keys['KeyS'] || keys['ArrowDown']) iz += 1;
  if (keys['KeyA'] || keys['ArrowLeft']) ix -= 1;
  if (keys['KeyD'] || keys['ArrowRight']) ix += 1;
  const sprint = (keys['ShiftLeft'] || keys['ShiftRight']) && (ix !== 0 || iz !== 0);
  if (sprint || player.hover) player.crouched = false;
  const crouchRate = (typeof STEALTH !== 'undefined') ? STEALTH.crouchLerpRate : 11.0;
  const crouchTarget = (player.crouched && player.grounded && !player.hover) ? 1 : 0;
  player.crouchFrac = (player.crouchFrac || 0) + (crouchTarget - (player.crouchFrac || 0)) * Math.min(1, crouchRate * dt);
  const crouchMult = player.crouched ? ((typeof STEALTH !== 'undefined') ? STEALTH.crouchSpeedMult : 0.56) : 1;
  const speed = WALK_SPEED * (sprint ? SPRINT_MULT : crouchMult);

  // camera-relative move dir (yaw only)
  // F = (-sin yaw, -cos yaw), R = (cos yaw, -sin yaw); V = F*(-iz) + R*ix
  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  let wx = ix * cy + iz * sy;
  let wz = -ix * sy + iz * cy;
  const wl = Math.sqrt(wx * wx + wz * wz);
  if (wl > 0) { wx = wx / wl * speed; wz = wz / wl * speed; }

  // horizontal control — four regimes:
  //  grounded: normal accel toward wish velocity
  //  hover: powered flight — velocity eases toward the camera-space wish
  //    direction (pitch included) capped by mastery-scaled hover speed
  //  boosted air: steer velocity DIRECTION toward input, preserving speed —
  //    this is the mid-flight correction; momentum never bleeds off
  //  normal air: regular air control so ordinary jumps stay steerable
  const hSpeed = Math.hypot(player.vel.x, player.vel.z);
  if (player.grounded) {
    player.vel.x += (wx - player.vel.x) * Math.min(1, 14 * dt);
    player.vel.z += (wz - player.vel.z) * Math.min(1, 14 * dt);
  } else if (player.hover) {
    const cap = typeof hoverSpeedMax === 'function' ? hoverSpeedMax() : 20;
    let tx = 0, ty = HOVER_SINK, tz = 0;
    if (wl > 0) {
      // camera forward incl. pitch for W/S, yaw-only right vector for A/D —
      // look up to climb, level to cruise, down to dive
      const cp = Math.cos(player.pitch);
      const fX = -Math.sin(player.yaw) * cp, fY = Math.sin(player.pitch), fZ = -Math.cos(player.yaw) * cp;
      const rX = Math.cos(player.yaw), rZ = -Math.sin(player.yaw);
      const fwd = -iz; // W gives iz=-1 → +1
      let dx = fX * fwd + rX * ix, dy = fY * fwd, dz = fZ * fwd + rZ * ix;
      const dl = Math.hypot(dx, dy, dz);
      if (dl > 0.0001) { dx /= dl; dy /= dl; dz /= dl; }
      tx = dx * cap; ty = dy * cap; tz = dz * cap;
    }
    player.vel.x += (tx - player.vel.x) * Math.min(1, HOVER_ACCEL * dt);
    player.vel.y += (ty - player.vel.y) * Math.min(1, HOVER_VACCEL * dt);
    player.vel.z += (tz - player.vel.z) * Math.min(1, HOVER_ACCEL * dt);
    // channeling costs TK every second — empty energy drops the hover
    // hover = self-carry of PLAYER.mass — same drain family as held
    // objects, scaled by hoverMassScale (see config.js TK block)
    const drain = (TK.hoverDrainBase + PLAYER.mass * TK.drainPerMass * TK.hoverMassScale) * tkDrainMult() * hoverDrainMult();
    tk.energy -= drain * dt;
    tk.lastUseT = nowSec(); // counts as TK use — blocks regen while flying
    awardTkXp(drain * dt * 0.4);
    if (tk.energy <= 0) {
      tk.energy = 0;
      player.hover = false;
      uiToast('FOCUS LOST', 'hover released');
    }
  } else if (wl > 0 && hSpeed > speed * 1.15) {
    const steer = Math.min(1, (2.2 + hSpeed * 0.015) * dt);
    const ux = wx / speed, uz = wz / speed;          // unit wish dir
    const cx = player.vel.x / hSpeed, cz = player.vel.z / hSpeed;
    let dx = cx + (ux - cx) * steer, dz = cz + (uz - cz) * steer;
    const dl = Math.hypot(dx, dz);
    if (dl > 0.0001) {
      player.vel.x = dx / dl * hSpeed;
      player.vel.z = dz / dl * hSpeed;
    }
  } else {
    player.vel.x += (wx - player.vel.x) * Math.min(1, 4 * dt);
    player.vel.z += (wz - player.vel.z) * Math.min(1, 4 * dt);
  }

  // gravity & jump (+ external pulls like the TK tractor well) —
  // hover suspends gravity; its vertical ease above replaces it
  if (!player.hover) player.vel.y -= GRAVITY * dt;
  player.vel.x += player.trac.x * dt;
  player.vel.y += player.trac.y * dt;
  player.vel.z += player.trac.z * dt;
  if (player.grounded && keys['Space']) {
    player.crouched = false;
    player.vel.y = JUMP_VEL * 0.82;
    player.grounded = false;
    const _rfJ = (typeof weather !== 'undefined' && weather) ? (weather.rainF || 0) : 0;
    audioStep(_playerSurface(false), { speed: 6.5, crouch: false, sprint: false, rainF: _rfJ });
  }

  const wasGrounded = player.grounded;
  const impactVy = player.vel.y;

  // ---------- integrate with axis-separated water blocking ----------
  // deep water blocks horizontal entry while you're low, but once you're
  // actually in it (fell or dropped out of a hover) you can swim back out —
  // otherwise a hover ending over a lake would soft-lock you on the bed
  player.inDeepWater = (WATER_Y - heightAt(player.pos.x, player.pos.z)) > MAX_WADE_DEPTH &&
    player.pos.y < WATER_Y - 0.2;
  const tryMove = (nx, nz) => {
    const h = heightAt(nx, nz);
    if ((WATER_Y - h) <= MAX_WADE_DEPTH) return true;
    return player.inDeepWater || player.pos.y > WATER_Y + MAX_WADE_DEPTH;
  };
  let nx = player.pos.x + player.vel.x * dt;
  let nz = player.pos.z + player.vel.z * dt;
  if (!tryMove(nx, nz)) {
    if (tryMove(nx, player.pos.z)) { nz = player.pos.z; }
    else if (tryMove(player.pos.x, nz)) { nx = player.pos.x; }
    else { nx = player.pos.x; nz = player.pos.z; }
  }
  const prevY = player.pos.y;
  player.pos.x = nx; player.pos.z = nz;
  player.pos.y += player.vel.y * dt;

  // world bounds
  const lim = WORLD_HALF - 12;
  player.pos.x = Math.max(-lim, Math.min(lim, player.pos.x));
  player.pos.z = Math.max(-lim, Math.min(lim, player.pos.z));

  // ---------- ground: continuous terrain + planar roads/sidewalks/plazas + roofs + props ----------
  const terrainY = (typeof surfaceHeightAt === 'function')
    ? surfaceHeightAt(player.pos.x, player.pos.z)
    : heightAt(player.pos.x, player.pos.z);
  let ground = terrainY;
  const supportCapY = Math.max(player.pos.y, prevY) + STEP_UP;
  const mpActive = typeof WORLD_MASTER_PLAN !== 'undefined' && WORLD_MASTER_PLAN &&
    typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed;
  const roofMargin = PLAYER_RADIUS * 0.65;
  // static building / structure roofs (AABB colliders — rotated MP buildings handled via OBB below)
  if (typeof forEachCollisionBox === 'function') {
    forEachCollisionBox(
      player.pos.x - roofMargin, player.pos.x + roofMargin,
      player.pos.z - roofMargin, player.pos.z + roofMargin,
      (b) => {
        if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) return true;
        if (mpActive && b.mpId) return true;
        if ((b.maxX - b.minX) < 0.35 || (b.maxZ - b.minZ) < 0.35) return true;
        if (player.pos.x > b.minX - roofMargin && player.pos.x < b.maxX + roofMargin &&
            player.pos.z > b.minZ - roofMargin && player.pos.z < b.maxZ + roofMargin &&
            b.y1 <= supportCapY && b.y1 > ground) {
          ground = b.y1;
        }
        return true;
      }
    );
  }
  // Master Planner rotated-OBB building roofs
  if (mpActive && MASTER_PLANNER.spatial && typeof MASTER_PLANNER.spatial.queryPoint === 'function') {
    const mpRoofs = MASTER_PLANNER.spatial.queryPoint(player.pos.x, player.pos.z, ['building'], roofMargin);
    for (let i = 0; i < mpRoofs.length; i++) {
      const o = mpRoofs[i].obb;
      if (!o || !isFinite(o.y0 + o.y1)) continue;
      const dx = player.pos.x - o.x, dz = player.pos.z - o.z;
      const lx = dx * o.cos - dz * o.sin;
      const lz = dx * o.sin + dz * o.cos;
      if (Math.abs(lx) <= o.hx + roofMargin && Math.abs(lz) <= o.hz + roofMargin &&
          o.y1 <= supportCapY && o.y1 > ground) {
        ground = o.y1;
      }
    }
  }
  // props as platforms (approx top = center + support-ish)
  for (const rec of propBodies) {
    if (rec.dead) continue;
    const p = rec.body.position;
    const dx = p.x - player.pos.x, dz = p.z - player.pos.z;
    const rr = rec.radius + PLAYER_RADIUS * 0.6;
    if (dx * dx + dz * dz > rr * rr) continue;
    const top = p.y + Math.max(rec.support, rec.radius * 0.7);
    if (top <= supportCapY && top > ground) ground = top;
  }
  // dynamic/held building blocks as platforms (rubble you can stand on)
  if (typeof buildingBlockColliders === 'function') {
    for (const b of buildingBlockColliders(player.pos.x, player.pos.z)) {
      if (player.pos.x > b.minX - PLAYER_RADIUS && player.pos.x < b.maxX + PLAYER_RADIUS &&
          player.pos.z > b.minZ - PLAYER_RADIUS && player.pos.z < b.maxZ + PLAYER_RADIUS &&
          b.y1 <= supportCapY && b.y1 > ground) {
        ground = b.y1;
      }
    }
  }
  // camp hut floor — a raised platform you can stand on
  if (typeof hutFloorAt === 'function') {
    const ft = hutFloorAt(player.pos.x, player.pos.z, player.pos.y);
    if (ft > ground && ft <= supportCapY) ground = ft;
  }
  const onSupport = ground > terrainY + 0.08;
  if (player.pos.y <= ground) {
    player.pos.y = ground;
    player.hover = false; // touchdown ends the hover
    if (!wasGrounded && impactVy < -PLAYER.fallSafe) {
      // TK mastery toughens the landing — 5% less fall damage per level,
      // fully immune at level 21
      const fallResist = Math.max(0, 1 - 0.05 * ((typeof prog !== 'undefined' ? prog.level : 1) - 1));
      const dmg = (-impactVy - PLAYER.fallSafe) * PLAYER.fallDmgPer * fallResist;
      damagePlayer(dmg, 'fall');
      shakeCamera(0.35);
      audioLand(true);
      fpTriggerImpulse('land', 1.0);
    } else if (!wasGrounded) {
      audioLand(false);
      fpTriggerImpulse('land', 0.45);
    }
    player.vel.y = 0;
    player.grounded = true;
  } else {
    player.grounded = false;
  }

  // rhythmic walking / sprinting / crouching footsteps (surface & rain-aware)
  const moveSpd = Math.hypot(player.vel.x, player.vel.z);
  const minStepSpd = player.crouched ? 0.65 : 1.15;
  const timePaused = typeof window !== 'undefined' && !!window.TIME_PAUSE;
  if (!timePaused && player.grounded && moveSpd > minStepSpd) {
    player._stepAccum = (player._stepAccum || 0) + moveSpd * dt;
    const isSprinting = !player.crouched && (moveSpd > 9 || !!keys['ShiftLeft'] || !!keys['ShiftRight']);
    const stride = player.crouched ? 1.65 : (isSprinting ? 2.78 : 2.20);
    if (player._stepAccum >= stride) {
      player._stepAccum = 0;
      const rainF = (typeof weather !== 'undefined' && weather) ? (weather.rainF || 0) : 0;
      audioStep(_playerSurface(onSupport), {
        speed: moveSpd,
        sprint: isSprinting,
        crouch: !!player.crouched,
        rainF,
      });
    }
  } else {
    player._stepAccum = player.crouched ? 1.05 : 1.4; // crisp first step soon after moving again
  }

  // slope slide — too steep, start sliding downhill
  const g = heightGrad(player.pos.x, player.pos.z);
  const slope = Math.sqrt(g.x * g.x + g.z * g.z);
  if (player.grounded && slope > 1.15) {
    const inv = 1 / slope;
    player.vel.x += -g.x * inv * (slope - 1.05) * 30 * dt;
    player.vel.z += -g.z * inv * (slope - 1.05) * 30 * dt;
  }

  resolveStatics();
  updateCamera(dt, time);
  updateViewmodel(dt, time);
  updateVitals(dt, time);
}

function _playerSurface(onSupport) {
  const px = player.pos.x, py = player.pos.y, pz = player.pos.z;
  const sCfg = (typeof SOUTH_RIVER_CFG !== 'undefined' && SOUTH_RIVER_CFG) ? SOUTH_RIVER_CFG : null;
  const bz0 = sCfg ? sCfg.bridgeZ0 : 696;
  const bz1 = sCfg ? sCfg.bridgeZ1 : 750;
  const apprZ0 = sCfg ? sCfg.bridgeApproachZ0 : 680;
  const apprZ1 = sCfg ? sCfg.southApproachZ1 : 808;
  const carveZ0 = sCfg ? sCfg.carveMinZ : 684;
  // 1) Arched south river bridge deck (z = 696..750, |x| <= 8.6)
  if (pz >= bz0 - 0.5 && pz <= bz1 + 0.5 && Math.abs(px) <= 8.8 && py >= -0.25) {
    return 'bridge';
  }
  // 2) Shallow water / river shoreline
  if (py < WATER_Y + 0.3 || (pz >= carveZ0 && py < -1.42)) return 'water';
  if (onSupport) return 'sidewalk';
  // 3) Paved roads & sidewalks (city streets, 4-band transition roads, river-town Main St, bridge approaches)
  if (typeof isRoad === 'function' && isRoad(px, pz)) return 'asphalt';
  if (pz >= 210 && pz <= apprZ1) {
    // River-town Main Street + sidewalks
    if (typeof townMainStreetZ === 'function' && Math.abs(px) <= 148) {
      const dMain = Math.abs(pz - townMainStreetZ(px));
      if (dMain <= 5.4) return 'asphalt';
      if (dMain <= 8.2) return 'sidewalk';
    }
    // 4-band North-South connector from city spine (z=210) to Main Street & bridge approaches
    if (typeof townConnectorX === 'function' && pz <= bz0) {
      const dxConn = Math.abs(px - townConnectorX(pz));
      if (dxConn <= 6.8) return 'asphalt';
      if (dxConn <= 9.8) return 'sidewalk';
    }
    // Band 2–4 cross-roads (z = 264, 326, 424, 516) and side patrol loops (|x| = 84, z = 326..516)
    if (Math.abs(px) <= 112 && (Math.abs(pz - 264) <= 5.0 || Math.abs(pz - 326) <= 4.8 || Math.abs(pz - 424) <= 4.8 || Math.abs(pz - 516) <= 4.8)) {
      return 'asphalt';
    }
    if (pz >= 322 && pz <= 520 && Math.abs(Math.abs(px) - 84) <= 4.6) {
      return 'asphalt';
    }
    if (pz >= apprZ0 && pz <= apprZ1 && Math.abs(px) <= 6.2) return 'asphalt';
    if (pz >= apprZ0 && pz <= apprZ1 && Math.abs(px) <= 8.8) return 'sidewalk';
    return 'grass';
  }
  // 4) Brutalist city paved urban lots/plazas (z < 210)
  if (pz <= 210 && pz >= -195 && Math.abs(px) <= 190) return 'sidewalk';
  if (typeof SETTLEMENT !== 'undefined' && SETTLEMENT) {
    const dx = px - SETTLEMENT.x, dz = pz - SETTLEMENT.z;
    if (dx * dx + dz * dz < 145 * 145) return 'sidewalk';
  }
  return 'grass';
}

// ---------- collisions vs buildings & trees ----------
function resolveStatics() {
  const feetY = player.pos.y;
  const py0 = feetY + 0.25, py1 = feetY + 1.75;
  const mpActive = typeof WORLD_MASTER_PLAN !== 'undefined' && WORLD_MASTER_PLAN &&
    typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed;

  const pushOut = (b) => {
    const cpx = player.pos.x, cpz = player.pos.z;
    // closest point on rect to player center
    const cx = Math.max(b.minX, Math.min(cpx, b.maxX));
    const cz = Math.max(b.minZ, Math.min(cpz, b.maxZ));
    const dx = cpx - cx, dz = cpz - cz;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d >= PLAYER_RADIUS) return;
    if (d < 0.0001) { // center inside rect — push along smallest penetration
      const pl = cpx - b.minX, pr = b.maxX - cpx, pt = cpz - b.minZ, pb = b.maxZ - cpz;
      const m = Math.min(pl, pr, pt, pb);
      if (m === pl) player.pos.x = b.minX - PLAYER_RADIUS;
      else if (m === pr) player.pos.x = b.maxX + PLAYER_RADIUS;
      else if (m === pt) player.pos.z = b.minZ - PLAYER_RADIUS;
      else player.pos.z = b.maxZ + PLAYER_RADIUS;
    } else {
      player.pos.x = cx + dx / d * PLAYER_RADIUS;
      player.pos.z = cz + dz / d * PLAYER_RADIUS;
    }
  };

  forEachCollisionBox(
    player.pos.x - PLAYER_RADIUS, player.pos.x + PLAYER_RADIUS,
    player.pos.z - PLAYER_RADIUS, player.pos.z + PLAYER_RADIUS,
    (b) => {
      if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) return true;
      if (mpActive && b.mpId) return true; // exact rotated OBB resolved below
      // Only push horizontally when vertically overlapping side walls (feet below roof top)
      if (py1 < b.y0 || feetY >= b.y1 - STEP_UP) return true;
      const cpx = player.pos.x, cpz = player.pos.z;
      if (cpx < b.minX - PLAYER_RADIUS || cpx > b.maxX + PLAYER_RADIUS) return true;
      if (cpz < b.minZ - PLAYER_RADIUS || cpz > b.maxZ + PLAYER_RADIUS) return true;
      pushOut(b);
      return true;
    }
  );

  // Master Planner rotated-OBB building collisions (handles orthogonal & 30-deg diagonal facades)
  if (mpActive) {
    const hits = MASTER_PLANNER.spatial.queryPoint(player.pos.x, player.pos.z, ['building'], PLAYER_RADIUS + 0.05);
    for (let i = 0; i < hits.length; i++) {
      const o = hits[i].obb;
      // Allow standing & walking cleanly on roofs when feet are at/above roof surface
      if (py1 < o.y0 || feetY >= o.y1 - STEP_UP) continue;
      const dx = player.pos.x - o.x, dz = player.pos.z - o.z;
      const lx = dx * o.cos - dz * o.sin;
      const lz = dx * o.sin + dz * o.cos;
      const cx = Math.max(-o.hx, Math.min(lx, o.hx));
      const cz = Math.max(-o.hz, Math.min(lz, o.hz));
      const dlx = lx - cx, dlz = lz - cz;
      const d = Math.hypot(dlx, dlz);
      let nlx = lx, nlz = lz;
      if (d < 0.0001) {
        const pxPen = o.hx - Math.abs(lx);
        const pzPen = o.hz - Math.abs(lz);
        if (pxPen < pzPen) nlx = (lx >= 0 ? 1 : -1) * (o.hx + PLAYER_RADIUS);
        else nlz = (lz >= 0 ? 1 : -1) * (o.hz + PLAYER_RADIUS);
      } else if (d < PLAYER_RADIUS) {
        nlx = cx + (dlx / d) * PLAYER_RADIUS;
        nlz = cz + (dlz / d) * PLAYER_RADIUS;
      } else {
        continue;
      }
      player.pos.x = o.x + nlx * o.cos + nlz * o.sin;
      player.pos.z = o.z - nlx * o.sin + nlz * o.cos;
    }
  }

  const px = player.pos.x, pz = player.pos.z;

  // dynamic rubble + TK-held blocks (no static AABB — conservative world box)
  if (typeof buildingBlockColliders === 'function') {
    for (const b of buildingBlockColliders(px, pz)) {
      if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) continue;
      if (py1 < b.y0 || py0 > b.y1) continue;
      if (b.y1 <= player.pos.y + STEP_UP) continue; // steppable slab → ground handles it
      pushOut(b);
    }
  }

  // interactive nature colliders (trees/rocks/bushes) — trunks block,
  // moved/fallen objects use their live body position
  if (typeof natureColliders === 'function') {
    for (const t of natureColliders(px, pz, py0, py1)) {
      const ddx = px - t.x, ddz = pz - t.z;
      const d2 = ddx * ddx + ddz * ddz;
      if (d2 < t.r * t.r && d2 > 0.0001) {
        const dd = Math.sqrt(d2);
        player.pos.x = t.x + ddx / dd * t.r;
        player.pos.z = t.z + ddz / dd * t.r;
      }
    }
  }

  // camp hut walls — analytic OBB resolve, doorway stays open
  if (typeof huts !== 'undefined' && typeof hutResolveActor === 'function') {
    for (const hut of huts) {
      hutResolveActor(hut, player.pos, PLAYER_RADIUS, player.pos.y, player.pos.y + 1.75);
    }
  }
}

// ---------- camera ----------
function updateCamera(dt, time) {
  // head bob
  const hSpeed = Math.sqrt(player.vel.x * player.vel.x + player.vel.z * player.vel.z);
  if (player.grounded && hSpeed > 0.5) player.bobT += dt * hSpeed * 0.55;
  const cf = player.crouchFrac || 0;
  const crouchEye = (typeof STEALTH !== 'undefined') ? STEALTH.crouchEyeHeight : 1.05;
  const eyeH = EYE_HEIGHT + (crouchEye - EYE_HEIGHT) * cf;
  const bob = Math.sin(player.bobT * 1.5) * 0.042 * (1 - 0.45 * cf) * Math.min(1, hSpeed / WALK_SPEED);

  camera.position.set(player.pos.x, player.pos.y + eyeH + bob, player.pos.z);
  camera.rotation.set(player.pitch, player.yaw, 0);

  // Subtle forward lunge/dip camera motion during Slot [6] sledgehammer swings
  if (typeof Sledgehammer !== 'undefined' && typeof Sledgehammer.getCameraOffset === 'function') {
    const co = Sledgehammer.getCameraOffset();
    if (Math.abs(co.fwd) + Math.abs(co.dip) + Math.abs(co.pitch) + Math.abs(co.roll) > 0.0002) {
      camera.position.x -= Math.sin(player.yaw) * co.fwd;
      camera.position.z -= Math.cos(player.yaw) * co.fwd;
      camera.position.y += co.dip;
      camera.rotation.x += co.pitch;
      camera.rotation.z += co.roll;
    }
  }

  // hover FX — energy shimmer underfoot + speed motes streaming behind
  if (player.hover) {
    if (typeof fxTkMotes === 'function') fxTkMotes(player.pos.x, player.pos.y + 0.2, player.pos.z);
    if (hSpeed > 4 && typeof fxDashTrail === 'function') {
      fxDashTrail(player.pos.x, player.pos.y + 0.3, player.pos.z,
        -player.vel.x / hSpeed, -player.vel.z / hSpeed);
    }
  }
  // FOV — the engage kick decays; hover adds a speed-scaled widen on top
  if (player.fovKick > 0.05) {
    player.fovKick *= Math.pow(0.0005, dt);
  }
  const hoverFovT = player.hover ? Math.min(9, hSpeed * 0.1) : 0;
  player.hoverFov += (hoverFovT - player.hoverFov) * Math.min(1, 3 * dt);
  const fovT = 70 + player.fovKick + player.hoverFov; // 70 base — narrower than 75, city feels closer
  if (Math.abs(camera.fov - fovT) > 0.01) {
    camera.fov = fovT;
    camera.updateProjectionMatrix();
  }

  // trauma-based camera shake with optional directional kick
  if (camShake > 0.001 || Math.abs(_camKickP) > 0.0005 || Math.abs(_camKickR) > 0.0005) {
    const tr2 = camShake * camShake;
    camShake = Math.max(0, camShake - dt * 2.15);
    const kDamp = Math.exp(-14 * dt);
    _camKickP *= kDamp;
    _camKickR *= kDamp;
    camera.rotation.x += (Math.random() - 0.5) * tr2 * 0.085 + _camKickP;
    camera.rotation.y += (Math.random() - 0.5) * tr2 * 0.085;
    camera.rotation.z += (Math.random() - 0.5) * tr2 * 0.065 + _camKickR;
  }
}

let _camKickP = 0, _camKickR = 0;
function shakeCamera(amount, dirX, dirZ) {
  camShake = Math.min(1, camShake + (amount || 0));
  if (dirX !== undefined && dirZ !== undefined && typeof player !== 'undefined' && player) {
    const d = Math.hypot(dirX, dirZ);
    if (d > 0.01) {
      const nx = dirX / d, nz = dirZ / d;
      const fx = -Math.sin(player.yaw || 0), fz = -Math.cos(player.yaw || 0);
      const rx = Math.cos(player.yaw || 0), rz = -Math.sin(player.yaw || 0);
      const mag = Math.min(0.055, (amount || 0.1) * 0.22);
      _camKickP = Math.max(-0.07, Math.min(0.07, _camKickP - (nx * fx + nz * fz) * mag));
      _camKickR = Math.max(-0.07, Math.min(0.07, _camKickR + (nx * rx + nz * rz) * mag));
    }
  }
}

// ---------- first-person organic SkinnedMesh rebel hands & body ----------
// Continuous, watertight, organic procedural THREE.SkinnedMesh per hand
// (smoothly lofted forearm -> wrist -> sculpted palm -> interdigital webs ->
// 5 tapered, knuckled digits) bound to a 17-bone THREE.Skeleton with named
// wrist and finger bones. Proportions stay natural, lean, and snappy in
// first-person camera space without near-plane clipping.
let vmGroup = null, vmActionRoot = null, vmArmL = null, vmArmR = null, vmGlowMat = null;
let bodyRig = null, legL = null, legR = null, neckRig = null;
let gloveMat = null;
let fpHands = null;
let fpWeapon = null;
// Legacy alias kept null so no external check crashes while the skinned
// rebel hand rig owns the first-person viewmodel directly.
let fpArms = null;

// Natural first-person rebel hand proportions — leaner & more agile than
// armored troop rigs (troop FP_SCALE=0.52m, palmW=0.075m, forearmR=0.060m).
const REBEL_HAND_CFG = {
  forearmLen: 0.242,
  forearmRTop: 0.036,
  forearmRWrist: 0.024,
  palmW: 0.061,
  palmH: 0.0195,
  palmL: 0.069,
  baseFOV: 70,
  nearSafeZ: -0.145,
  // Resting camera-space anchor per hand (x signed by side)
  restPosL: [-0.212, -0.224, -0.174],
  restPosR: [ 0.212, -0.216, -0.170],
  restRotL: [-0.07,  0.22,  0.15],
  restRotR: [-0.05, -0.22, -0.15],
};

// Anatomical 4-finger specification (index -> pinky).
// u in right-hand canonical space: index is inner (-X), pinky is outer (+X).
const _REBEL_FINGER_SPECS = [
  { name: 'pinky',  u:  0.375, l1: 0.0215, l2: 0.0150, l3: 0.0128, r: 0.0063, zOff:  0.006, yOff: -0.0018, baseCurl: 0.42, splay:  0.12 },
  { name: 'ring',   u:  0.130, l1: 0.0270, l2: 0.0188, l3: 0.0145, r: 0.0072, zOff: -0.001, yOff:  0.0004, baseCurl: 0.34, splay:  0.05 },
  { name: 'middle', u: -0.125, l1: 0.0305, l2: 0.0208, l3: 0.0158, r: 0.0076, zOff: -0.004, yOff:  0.0018, baseCurl: 0.28, splay: -0.02 },
  { name: 'index',  u: -0.375, l1: 0.0272, l2: 0.0188, l3: 0.0148, r: 0.0073, zOff: -0.001, yOff:  0.0002, baseCurl: 0.22, splay: -0.09 },
];

// Reusable scratch objects (zero per-frame GC allocations)
const _fpTmpV = new THREE.Vector3();
const _fpTmpQ = new THREE.Quaternion();
const _fpTmpE = new THREE.Euler(0, 0, 0, 'YXZ');

function _makeRebelCanvasTex(size, drawFn, isColor) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) drawFn(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  if (isColor && typeof THREE.sRGBEncoding !== 'undefined') tex.encoding = THREE.sRGBEncoding;
  if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  }
  tex.needsUpdate = true;
  return tex;
}

// Unified MeshStandardMaterial for the continuous SkinnedMesh hands:
// vertex colors supply smooth anatomical transitions (olive sleeve -> cloth
// wrist wrap -> pebbled fingerless leather glove -> warm skin -> nails), while
// procedural albedo-detail, roughness, bump, and palm-sigil emissive maps add
// crisp micro-grain and telekinetic channeling glow with zero separate primitives.
function _buildRebelHandMaterials() {
  // UV v bands (canvas y=0 is top = v=1 fingertips; y=size is bottom = v=0 elbow):
  //   v 0.00..0.33 (y 0.67..1.00): rebel jacket cloth weave
  //   v 0.33..0.46 (y 0.54..0.67): diagonal gauze wrist wrap
  //   v 0.46..0.77 (y 0.23..0.54): pebbled fingerless leather glove (wrist/palm/lower proximal)
  //   v 0.77..1.00 (y 0.00..0.23): exposed warm skin fingers, knuckle creases & nails
  const detailTex = _makeRebelCanvasTex(256, (ctx, s) => {
    // Neutral light base so vertex colors read cleanly
    ctx.fillStyle = '#f2f0ee';
    ctx.fillRect(0, 0, s, s);

    // Jacket sleeve weave (bottom 33% of canvas)
    const ySleeve = Math.floor(s * 0.67);
    for (let y = ySleeve; y < s; y += 3) {
      ctx.fillStyle = (y % 6 === 0) ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, y, s, 1);
    }
    for (let x = 0; x < s; x += 4) {
      ctx.fillStyle = (x % 8 === 0) ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.08)';
      ctx.fillRect(x, ySleeve, 1, s - ySleeve);
    }

    // Diagonal cloth wrist wrap bands (y 54%..67%)
    const yWrap0 = Math.floor(s * 0.54), yWrap1 = ySleeve;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, yWrap0, s, yWrap1 - yWrap0); ctx.clip();
    ctx.strokeStyle = 'rgba(32,26,20,0.26)';
    ctx.lineWidth = 3;
    for (let i = -s; i < s * 2; i += 16) {
      ctx.beginPath(); ctx.moveTo(i, yWrap0); ctx.lineTo(i + 48, yWrap1); ctx.stroke();
    }
    ctx.restore();

    // Fingerless pebbled leather glove (y 23%..54%)
    const yGlove0 = Math.floor(s * 0.23), yGlove1 = yWrap0;
    for (let i = 0; i < 1400; i++) {
      const x = (i * 97 + Math.floor(i / 29) * 19) % s;
      const y = yGlove0 + ((i * 53 + Math.floor(i / 17) * 11) % (yGlove1 - yGlove0));
      ctx.fillStyle = (i % 3 === 0) ? 'rgba(255,244,232,0.10)' : 'rgba(0,0,0,0.18)';
      ctx.fillRect(x, y, 2, 2);
    }
    // Stitched glove trim along wrist band and fingerless cutout cuff
    ctx.strokeStyle = 'rgba(255,235,215,0.22)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, yGlove0 + 3); ctx.lineTo(s, yGlove0 + 3); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, yGlove1 - 3); ctx.lineTo(s, yGlove1 - 3); ctx.stroke();
    ctx.setLineDash([]);

    // Skin micro-grain & subtle knuckle creases on upper fingers (y 0%..23%)
    for (let y = 0; y < yGlove0; y += 2) {
      ctx.fillStyle = (y % 4 === 0) ? 'rgba(130,68,46,0.06)' : 'rgba(255,236,220,0.05)';
      ctx.fillRect(0, y, s, 1);
    }
    // Soft knuckle skin fold creases at PIP (v≈0.85 -> y≈0.15) and DIP (v≈0.93 -> y≈0.07)
    const yPip = Math.floor(s * 0.15), yDip = Math.floor(s * 0.075);
    ctx.fillStyle = 'rgba(95,48,34,0.16)';
    ctx.fillRect(0, yPip - 1, s, 2);
    ctx.fillRect(0, yPip + 3, s, 1);
    ctx.fillRect(0, yDip, s, 1);
  }, true);

  // Roughness map (linear): matte cloth (0.90), semi-matte leather (0.52), satin skin (0.68), smooth tips (0.45)
  const roughTex = _makeRebelCanvasTex(256, (ctx, s) => {
    const grad = ctx.createLinearGradient(0, 0, 0, s);
    grad.addColorStop(0.00, '#888888'); // distal tips / nails (~0.53)
    grad.addColorStop(0.06, '#aeaeae'); // fingers skin (~0.68)
    grad.addColorStop(0.22, '#b2b2b2'); // skin near glove cuff
    grad.addColorStop(0.24, '#848484'); // pebbled leather glove (~0.52)
    grad.addColorStop(0.53, '#8c8c8c'); // leather wrist strap
    grad.addColorStop(0.55, '#e8e8e8'); // matte cloth gauze wrap (~0.91)
    grad.addColorStop(0.67, '#e2e2e2'); // jacket cuff (~0.89)
    grad.addColorStop(1.00, '#e6e6e6'); // matte sleeve (~0.90)
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, s, s);
    // Add pebble micro-roughness contrast across the leather band
    const y0 = Math.floor(s * 0.24), y1 = Math.floor(s * 0.54);
    for (let i = 0; i < 900; i++) {
      const x = (i * 83) % s;
      const y = y0 + ((i * 47 + Math.floor(i / 19) * 7) % (y1 - y0));
      ctx.fillStyle = (i % 2 === 0) ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.12)';
      ctx.fillRect(x, y, 2, 2);
    }
  }, false);

  // Subtle bump height map (leather grain, cloth weave, knuckle ridges)
  const bumpTex = _makeRebelCanvasTex(256, (ctx, s) => {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, s, s);
    const y0 = Math.floor(s * 0.23), y1 = Math.floor(s * 0.54);
    for (let i = 0; i < 1200; i++) {
      const x = (i * 71) % s;
      const y = y0 + ((i * 37 + Math.floor(i / 23) * 9) % (y1 - y0));
      ctx.fillStyle = (i % 2 === 0) ? '#9e9e9e' : '#646464';
      ctx.fillRect(x, y, 2, 2);
    }
    // Cloth wrap diagonal ridges
    const yW0 = y1, yW1 = Math.floor(s * 0.67);
    ctx.strokeStyle = '#a4a4a4';
    ctx.lineWidth = 3;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, yW0, s, yW1 - yW0); ctx.clip();
    for (let i = -s; i < s * 2; i += 16) {
      ctx.beginPath(); ctx.moveTo(i, yW0); ctx.lineTo(i + 48, yW1); ctx.stroke();
    }
    ctx.restore();
    // Knuckle skin crease indentations
    ctx.fillStyle = '#5c5c5c';
    ctx.fillRect(0, Math.floor(s * 0.15), s, 2);
    ctx.fillRect(0, Math.floor(s * 0.075), s, 1);
  }, false);

  // Emissive mask: black everywhere except a subtle psionic palm focus ring
  // (palmar center u=0.75, v≈0.58 -> y≈0.42) and dorsal vein line (u=0.25, v≈0.55..0.64)
  const emissiveTex = _makeRebelCanvasTex(256, (ctx, s) => {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, s, s);
    // Palmar center emitter sigil (u = 0.75 -> x = 192, v = 0.58 -> y = 107)
    const px = s * 0.75, py = s * 0.42;
    const g = ctx.createRadialGradient(px, py, 2, px, py, 20);
    g.addColorStop(0.0, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.45, 'rgba(180,245,255,0.55)');
    g.addColorStop(1.0, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(px, py, 20, 0, Math.PI * 2); ctx.fill();
    // Subtle dorsal conduit line (u = 0.25 -> x = 64, v = 0.54..0.64 -> y = 92..118)
    const dg = ctx.createLinearGradient(0, s * 0.36, 0, s * 0.46);
    dg.addColorStop(0.0, 'rgba(0,0,0,0)');
    dg.addColorStop(0.5, 'rgba(210,250,255,0.72)');
    dg.addColorStop(1.0, 'rgba(0,0,0,0)');
    ctx.fillStyle = dg;
    ctx.fillRect(s * 0.25 - 3, s * 0.36, 6, s * 0.10);
  }, true);

  const hand = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: detailTex,
    roughnessMap: roughTex,
    bumpMap: bumpTex,
    bumpScale: 0.0022,
    emissive: new THREE.Color(0x1fb6d4),
    emissiveMap: emissiveTex,
    emissiveIntensity: 0.16,
    roughness: 1.0, // modulated by roughnessMap
    metalness: 0.06,
    side: THREE.FrontSide,
  });

  // Lower-body standalone skin material (used by head in bodyRig)
  const skin = new THREE.MeshStandardMaterial({
    color: 0xd4a182, roughness: 0.70, metalness: 0.0, side: THREE.FrontSide,
  });

  return {
    hand,
    glow: hand,    // aliases hand material so emissiveIntensity checks stay unified
    leather: hand, // gloveMat alias
    skin,
  };
}

// Smoothstep helper for organic skin weight and anatomical color blending
function _fpSmoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
}

// Build ONE continuous, watertight, organic procedural THREE.SkinnedMesh +
// 17-bone named THREE.Skeleton for one rebel hand (`side` = -1 left, +1 right).
// Never uses negative scale: left hand mirrors X explicitly and flips triangle
// winding so BOTH hands have 100% outward CCW winding under THREE.FrontSide.
function _buildRebelSkinnedArm(side, mats) {
  const cfg = REBEL_HAND_CFG;
  const sfx = side < 0 ? 'L' : 'R';
  const fLen = cfg.forearmLen;
  const palmW = cfg.palmW, palmH = cfg.palmH, palmL = cfg.palmL;

  // ---------- 1. Create Named THREE.Bone Hierarchy (17 bones per hand) ----------
  const bones = [];
  const boneMap = {};
  function mkBone(name, parent, lx, ly, lz, rotX, rotY, rotZ) {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(lx, ly, lz);
    if (rotX || rotY || rotZ) b.rotation.set(rotX || 0, rotY || 0, rotZ || 0);
    b.userData.bindPos = [lx, ly, lz];
    b.userData.bindRot = [rotX || 0, rotY || 0, rotZ || 0];
    if (parent) parent.add(b);
    const idx = bones.length;
    bones.push(b);
    boneMap[name] = b;
    return { bone: b, idx };
  }

  const B_FOREARM = mkBone('forearm_' + sfx, null, 0, 0, 0);
  const B_WRIST   = mkBone('wrist_' + sfx, B_FOREARM.bone, 0, -0.002, -fLen);

  // Thumb anatomical axis in right-hand canonical space (mirrored by `side` on X)
  const thumbOriginCanon = new THREE.Vector3(-palmW * 0.43, -palmH * 0.22, -palmL * 0.24);
  const thumbDirCanon = new THREE.Vector3(-0.58, -0.22, -0.785).normalize();
  const tMetaLen = 0.022, tProxLen = 0.0235, tDistLen = 0.0205;

  // Compute exact bind orientation for thumb_cmc so its local -Z aligns with
  // thumbDir (in final `side`-mirrored space) and its local +Y points dorsally
  const tFwdWorld = new THREE.Vector3(thumbDirCanon.x * side, thumbDirCanon.y, thumbDirCanon.z).normalize();
  const tUpWorld = new THREE.Vector3(0, 1, 0);
  tUpWorld.addScaledVector(tFwdWorld, -tUpWorld.dot(tFwdWorld)).normalize();
  const tRightWorld = new THREE.Vector3().crossVectors(tFwdWorld, tUpWorld).normalize();
  // Basis columns: X = tRightWorld, Y = tUpWorld, Z = -tFwdWorld (since local -Z = forward)
  const tBasisMat = new THREE.Matrix4().makeBasis(tRightWorld, tUpWorld, tFwdWorld.clone().negate());
  const tBindEuler = new THREE.Euler().setFromRotationMatrix(tBasisMat, 'XYZ');

  const B_THUMB_CMC = mkBone(
    'thumb_cmc_' + sfx, B_WRIST.bone,
    thumbOriginCanon.x * side, thumbOriginCanon.y, thumbOriginCanon.z,
    tBindEuler.x, tBindEuler.y, tBindEuler.z
  );
  const B_THUMB_MCP = mkBone('thumb_mcp_' + sfx, B_THUMB_CMC.bone, 0, 0, -tMetaLen);
  const B_THUMB_IP  = mkBone('thumb_ip_'  + sfx, B_THUMB_MCP.bone, 0, 0, -tProxLen);

  // Four finger bone chains (pinky, ring, middle, index -> stored in index..pinky order too)
  const fingerBoneRecsByCanon = [];
  for (let i = 0; i < _REBEL_FINGER_SPECS.length; i++) {
    const sp = _REBEL_FINGER_SPECS[i];
    const fx = sp.u * palmW * side;
    const fy = sp.yOff;
    const fz = -palmL + sp.zOff;
    const mcp = mkBone(sp.name + '_mcp_' + sfx, B_WRIST.bone, fx, fy, fz);
    const pip = mkBone(sp.name + '_pip_' + sfx, mcp.bone, 0, 0, -sp.l1);
    const dip = mkBone(sp.name + '_dip_' + sfx, pip.bone, 0, 0, -sp.l2);
    fingerBoneRecsByCanon.push({ spec: sp, mcp, pip, dip });
  }

  // ---------- 2. Build Continuous Lofted Organic Geometry ----------
  // Arrays for BufferGeometry
  const positions = [];
  const uvs = [];
  const colors = [];
  const skinIndices = [];
  const skinWeights = [];
  const indices = [];

  // Palette (linear-friendly sRGB hex converted to linear via THREE.Color)
  const C_SLEEVE     = new THREE.Color(0x3a413b);
  const C_CUFF       = new THREE.Color(0x485047);
  const C_WRAP       = new THREE.Color(0x887d6b);
  const C_LEATHER    = new THREE.Color(0x282320);
  const C_LEATHER_HI = new THREE.Color(0x3f3732);
  const C_SKIN       = new THREE.Color(0xd6a283);
  const C_SKIN_PALM  = new THREE.Color(0xe0b498);
  const C_SKIN_KNUCK = new THREE.Color(0xc58569);
  const C_NAIL       = new THREE.Color(0xe8cbb6);
  const _col = new THREE.Color();

  function addVert(cx, cy, cz, u, v, col, b0, w0, b1, w1, b2, w2, b3, w3) {
    // Mirror X explicitly for left hand (side=-1), never via negative scale
    const wx = cx * side;
    const idx = positions.length / 3;
    positions.push(wx, cy, cz);
    uvs.push(u, v);
    colors.push(col.r, col.g, col.b);
    // Normalize 4-bone skin weights strictly to sum === 1.0
    let s0 = w0 || 0, s1 = w1 || 0, s2 = w2 || 0, s3 = w3 || 0;
    const sum = s0 + s1 + s2 + s3;
    if (sum > 1e-6) { s0 /= sum; s1 /= sum; s2 /= sum; s3 /= sum; }
    else { s0 = 1; s1 = s2 = s3 = 0; }
    skinIndices.push(b0 || 0, b1 || 0, b2 || 0, b3 || 0);
    skinWeights.push(s0, s1, s2, s3);
    return idx;
  }

  // Outward CCW triangle emitter: flips winding when side < 0 (X-mirror)
  function addTri(a, b, c) {
    if (side > 0) indices.push(a, b, c);
    else indices.push(a, c, b);
  }
  function addQuad(a, b, c, d) {
    addTri(a, c, d);
    addTri(a, d, b);
  }

  // ---- 2A. Forearm -> Wrist -> Sculpted Palm Loft (N_RING = 28) ----
  // 28 radial verts split cleanly into 4 exact 10-vert finger loops at the distal
  // knuckle ridge AND an exact 8-vert radial port for the opposable thumb!
  const N_RING = 28;
  // Longitudinal stations from elbow (z=0) to distal knuckle bridge (z=-fLen-palmL)
  const stations = [
    // Forearm sleeve (proximal edge extended back toward shoulder past nearSafeZ)
    { z:  0.085,         rx: 0.0395, ry: 0.0355, yOff:  0.000, v: 0.00, zone: 'sleeve' },
    { z: -fLen * 0.28,   rx: 0.0345, ry: 0.0310, yOff:  0.000, v: 0.13, zone: 'sleeve' },
    { z: -fLen * 0.56,   rx: 0.0318, ry: 0.0282, yOff: -0.001, v: 0.27, zone: 'sleeve' },
    { z: -fLen * 0.64,   rx: 0.0348, ry: 0.0312, yOff: -0.001, v: 0.31, zone: 'cuff'   }, // rolled sleeve cuff ridge
    { z: -fLen * 0.68,   rx: 0.0282, ry: 0.0246, yOff: -0.001, v: 0.34, zone: 'wrap'   }, // step down into cloth wrap
    // Cloth forearm wrap
    { z: -fLen * 0.80,   rx: 0.0268, ry: 0.0222, yOff: -0.002, v: 0.40, zone: 'wrap'   },
    { z: -fLen * 0.90,   rx: 0.0262, ry: 0.0195, yOff: -0.002, v: 0.45, zone: 'strap'  }, // glove wrist cuff
    // Wrist joint crease (smooth forearm <-> wrist skin weight transition)
    { z: -fLen,          rx: 0.0258, ry: 0.0176, yOff: -0.002, v: 0.49, zone: 'glove'  },
    // Palm: widening metacarpal body with sculpted dorsal arch & palmar hollow
    { z: -fLen - palmL * 0.16, rx: 0.0282, ry: 0.0148, yOff: -0.002, v: 0.53, zone: 'palm', pT: 0.16 }, // rThumbA = 8
    { z: -fLen - palmL * 0.34, rx: 0.0312, ry: 0.0132, yOff: -0.001, v: 0.57, zone: 'palm', pT: 0.34 }, // rThumbMid = 9
    { z: -fLen - palmL * 0.52, rx: 0.0318, ry: 0.0124, yOff:  0.000, v: 0.61, zone: 'palm', pT: 0.52 }, // rThumbB = 10
    { z: -fLen - palmL * 0.74, rx: 0.0316, ry: 0.0114, yOff:  0.000, v: 0.65, zone: 'palm', pT: 0.74 },
    { z: -fLen - palmL * 0.90, rx: 0.0310, ry: 0.0106, yOff:  0.000, v: 0.69, zone: 'knuckle', pT: 0.90 },
    { z: -fLen - palmL * 1.00, rx: 0.0302, ry: 0.0098, yOff:  0.000, v: 0.73, zone: 'knuckle', pT: 1.00 },
  ];
  const R_THUMB_A = 8; // 2x2 radial thumb port spans rings 8..10, cols 13..15

  // Finger X centers & boundary midpoints in right-hand canonical space
  const fX = _REBEL_FINGER_SPECS.map(s => s.u * palmW);
  const fZ = _REBEL_FINGER_SPECS.map(s => -fLen - palmL + s.zOff);
  const webX = [
    (fX[0] + fX[1]) * 0.5, // pinky-ring web
    (fX[1] + fX[2]) * 0.5, // ring-middle web
    (fX[2] + fX[3]) * 0.5, // middle-index web
  ];

  // Helper: map radial index j (0..27) at distal palm into smooth metacarpal X/Y/Z
  function knuckleProfile(j) {
    // Dorsal j=0..14 runs outer pinky (+X) -> inner index (-X)
    // Palmar j=14..28 runs inner index (-X) -> outer pinky (+X)
    const isDorsal = j <= 14;
    const t = isDorsal ? j : (28 - j); // 0 (pinky outer) .. 14 (index inner)
    const sgnY = (j === 0 || j === 14) ? 0 : (isDorsal ? 1 : -1);
    let x, y, zOff = 0, knuckleBump = 0;

    // Distribute vertices precisely around each finger socket so root loops have zero skew
    if (t <= 4) {
      // Pinky socket: t=0 (outer) -> t=4 (web0)
      const q = t / 4;
      const xOuter = fX[0] + _REBEL_FINGER_SPECS[0].r * 1.18;
      x = xOuter + (webX[0] - xOuter) * q;
      const arch = Math.sin(q * Math.PI);
      y = sgnY * (0.0022 + arch * 0.0068) + _REBEL_FINGER_SPECS[0].yOff;
      zOff = _REBEL_FINGER_SPECS[0].zOff * arch + 0.004 * (1 - arch);
      knuckleBump = isDorsal ? arch : 0;
    } else if (t <= 7) {
      // Ring socket: t=4 (web0) -> t=7 (web1)
      const q = (t - 4) / 3;
      x = webX[0] + (webX[1] - webX[0]) * q;
      const arch = Math.sin(q * Math.PI);
      y = sgnY * (0.0024 + arch * 0.0078) + _REBEL_FINGER_SPECS[1].yOff;
      zOff = _REBEL_FINGER_SPECS[1].zOff * arch + 0.003 * (1 - arch);
      knuckleBump = isDorsal ? arch : 0;
    } else if (t <= 10) {
      // Middle socket: t=7 (web1) -> t=10 (web2)
      const q = (t - 7) / 3;
      x = webX[1] + (webX[2] - webX[1]) * q;
      const arch = Math.sin(q * Math.PI);
      y = sgnY * (0.0024 + arch * 0.0082) + _REBEL_FINGER_SPECS[2].yOff;
      zOff = _REBEL_FINGER_SPECS[2].zOff * arch + 0.003 * (1 - arch);
      knuckleBump = isDorsal ? arch : 0;
    } else {
      // Index socket: t=10 (web2) -> t=14 (inner)
      const q = (t - 10) / 4;
      const xInner = fX[3] - _REBEL_FINGER_SPECS[3].r * 1.18;
      x = webX[2] + (xInner - webX[2]) * q;
      const arch = Math.sin(q * Math.PI);
      y = sgnY * (0.0022 + arch * 0.0076) + _REBEL_FINGER_SPECS[3].yOff;
      zOff = _REBEL_FINGER_SPECS[3].zOff * arch + 0.003 * (1 - arch);
      knuckleBump = isDorsal ? arch : 0;
    }
    // Slight knuckle prominence on dorsal ridge
    y += knuckleBump * 0.0018;
    return { x, y, zOff, knuckleBump };
  }

  // Nearest finger MCP bone index for smooth knuckle skin-weight anticipation
  function nearestFingerMcpIdx(j) {
    const t = j <= 14 ? j : (28 - j);
    if (t < 4) return fingerBoneRecsByCanon[0].mcp.idx;
    if (t < 7) return fingerBoneRecsByCanon[1].mcp.idx;
    if (t < 10) return fingerBoneRecsByCanon[2].mcp.idx;
    return fingerBoneRecsByCanon[3].mcp.idx;
  }

  const loftRings = [];
  for (let r = 0; r < stations.length; r++) {
    const st = stations[r];
    const ring = [];
    const pT = st.pT || 0;
    // Blend cross-section smoothly into sculpted 4-knuckle profile across distal palm
    const kBlend = _fpSmoothstep(0.55, 1.0, pT);

    // Wrist joint skin weight: 0 = 100% forearm, 1 = 100% wrist
    const wristW = _fpSmoothstep(-fLen + 0.036, -fLen - 0.018, st.z);

    for (let j = 0; j < N_RING; j++) {
      const u = j / N_RING;
      const th = u * Math.PI * 2;
      const ct = Math.cos(th), stSin = Math.sin(th);

      // Base organic superellipse cross-section (flatter on palm, fuller on forearm)
      const flatPow = pT > 0 ? (0.86 - pT * 0.14) : 0.96;
      const sx = Math.sign(ct) * Math.pow(Math.abs(ct), flatPow);
      const sy = Math.sign(stSin) * Math.pow(Math.abs(stSin), flatPow);

      let cx = sx * st.rx;
      let cy = sy * st.ry + st.yOff;
      let cz = st.z;

      // Subtle ulnar styloid bone prominence at outer wrist
      if (Math.abs(st.z + fLen) < 0.025) {
        const ulnar = Math.exp(-Math.pow((th - 0.35), 2) / 0.18) * (1 - Math.abs(st.z + fLen) / 0.025);
        cx += ulnar * 0.0020;
        cy += ulnar * 0.0014;
      }

      // Organic palm sculpting: dorsal metacarpal arch, palmar hollow, thenar/hypothenar pads
      if (pT > 0) {
        const dorsalMask = Math.max(0, stSin);
        const palmarMask = Math.max(0, -stSin);
        // Gentle dorsal arch across center of hand back
        cy += dorsalMask * (1 - ct * ct) * 0.0022 * Math.sin(pT * Math.PI);
        // Subtle palmar center hollow
        cy += palmarMask * Math.pow(Math.max(0, 1 - Math.abs(ct) * 1.4), 2) * 0.0022 * Math.sin(pT * Math.PI);
        // Muscular thenar eminence pad near thumb base (inner-palmar)
        const thenarG = Math.exp(-Math.pow(pT - 0.34, 2) / 0.06) * Math.max(0, -ct) * Math.max(0, -stSin + 0.45);
        cx -= thenarG * 0.0048;
        cy -= thenarG * 0.0042;
        // Hypothenar heel pad along outer pinky edge
        const hypoG = Math.exp(-Math.pow(pT - 0.30, 2) / 0.08) * Math.max(0, ct) * palmarMask;
        cx += hypoG * 0.0022;
        cy -= hypoG * 0.0026;
      }

      // Blend smoothly into exact 4-knuckle bridge at distal palm
      let kBump = 0;
      if (kBlend > 0.001) {
        const kp = knuckleProfile(j);
        cx = cx + (kp.x - cx) * kBlend;
        cy = cy + (kp.y - cy) * kBlend;
        cz = cz + kp.zOff * kBlend;
        kBump = kp.knuckleBump * kBlend;
      }

      // Vertex color shading by anatomical zone
      if (st.zone === 'sleeve') {
        _col.copy(C_SLEEVE);
      } else if (st.zone === 'cuff') {
        _col.copy(C_CUFF);
      } else if (st.zone === 'wrap') {
        _col.copy(C_WRAP);
      } else if (st.zone === 'strap' || st.zone === 'glove' || st.zone === 'palm') {
        _col.copy(C_LEATHER);
        // Subtle worn leather highlight across dorsal metacarpals & heel
        if (stSin > 0.25) _col.lerp(C_LEATHER_HI, 0.22 * stSin);
      } else {
        // Distal knuckle ridge: subtle worn leather highlight over knuckles
        _col.copy(C_LEATHER).lerp(C_LEATHER_HI, 0.35 + kBump * 0.45);
      }

      // Skinning weights for forearm / wrist / subtle knuckle & thenar anticipation
      let b0 = B_FOREARM.idx, w0 = 1 - wristW;
      let b1 = B_WRIST.idx,   w1 = wristW;
      let b2 = 0, w2 = 0, b3 = 0, w3 = 0;

      // Blend thenar vertices smoothly with thumb_cmc so thumb opposition deforms palm naturally
      if (r >= R_THUMB_A && r <= R_THUMB_A + 2 && j >= 12 && j <= 16) {
        const isPortEdge = (j >= 13 && j <= 15);
        const tw = isPortEdge ? 0.38 : 0.16;
        b0 = B_WRIST.idx; w0 = 1 - tw;
        b1 = B_THUMB_CMC.idx; w1 = tw;
      } else if (r === stations.length - 1) {
        // Distal knuckle bridge shares smooth 35% weight with its finger MCP bone
        const mcpIdx = nearestFingerMcpIdx(j);
        b0 = B_WRIST.idx; w0 = 0.65;
        b1 = mcpIdx;      w1 = 0.35;
      } else if (r === stations.length - 2) {
        const mcpIdx = nearestFingerMcpIdx(j);
        b0 = B_WRIST.idx; w0 = 0.88;
        b1 = mcpIdx;      w1 = 0.12;
      }

      ring.push(addVert(cx, cy, cz, u, st.v, _col, b0, w0, b1, w1, b2, w2, b3, w3));
    }
    loftRings.push(ring);
  }

  // Close proximal forearm end cap (watertight CCW manifold; positioned at
  // z=0.087 well behind nearSafeZ so it never pokes into view when raised).
  const capCenter = addVert(0, 0, 0.087, 0.5, 0.0, C_SLEEVE, B_FOREARM.idx, 1, 0, 0, 0, 0, 0, 0);
  for (let j = 0; j < N_RING; j++) {
    const jn = (j + 1) % N_RING;
    // Outward normal at proximal end points +Z (consistent CCW manifold winding)
    addTri(capCenter, loftRings[0][j], loftRings[0][jn]);
  }

  // Stitch forearm/wrist/palm quads — omitting ONLY the 2x2 radial thumb port
  // (r = R_THUMB_A..R_THUMB_A+1, j = 13..14) where the continuous thumb grows out!
  for (let r = 0; r < loftRings.length - 1; r++) {
    const r0 = loftRings[r], r1 = loftRings[r + 1];
    for (let j = 0; j < N_RING; j++) {
      if ((r === R_THUMB_A || r === R_THUMB_A + 1) && (j === 13 || j === 14)) continue;
      const jn = (j + 1) % N_RING;
      addQuad(r0[j], r0[jn], r1[j], r1[jn]);
    }
  }

  // ---- 2B. Interdigital Web Vertices (W0, W1, W2) + 4 Continuous Articulated Fingers ----
  const lastRing = loftRings[loftRings.length - 1];
  const webPairs = [
    { d: 4,  p: 24, fA: 0, fB: 1 }, // W0 between pinky & ring
    { d: 7,  p: 21, fA: 1, fB: 2 }, // W1 between ring & middle
    { d: 10, p: 18, fA: 2, fB: 3 }, // W2 between middle & index
  ];
  const webVerts = [];
  for (let w = 0; w < webPairs.length; w++) {
    const wp = webPairs[w];
    const dIdx = lastRing[wp.d], pIdx = lastRing[wp.p];
    // Canonical X = storedX * side
    const mx = ((positions[dIdx * 3] + positions[pIdx * 3]) * 0.5) * side;
    const my = (positions[dIdx * 3 + 1] + positions[pIdx * 3 + 1]) * 0.5 - 0.0008;
    const mz = (positions[dIdx * 3 + 2] + positions[pIdx * 3 + 2]) * 0.5 + 0.0032; // recessed organic web crotch
    const mA = fingerBoneRecsByCanon[wp.fA].mcp.idx;
    const mB = fingerBoneRecsByCanon[wp.fB].mcp.idx;
    _col.copy(C_LEATHER).lerp(C_SKIN, 0.25);
    webVerts.push(addVert(mx, my, mz, 0.5, 0.74, _col, B_WRIST.idx, 0.60, mA, 0.20, mB, 0.20, 0, 0));
  }

  // Exact 10-vertex manifold root loops directly shared with lastRing & webVerts
  const fingerRootLoops = [
    // Pinky (index 0)
    [lastRing[0], lastRing[1], lastRing[2], lastRing[3], lastRing[4], webVerts[0], lastRing[24], lastRing[25], lastRing[26], lastRing[27]],
    // Ring (index 1)
    [webVerts[0], lastRing[4], lastRing[5], lastRing[6], lastRing[7], webVerts[1], lastRing[21], lastRing[22], lastRing[23], lastRing[24]],
    // Middle (index 2)
    [webVerts[1], lastRing[7], lastRing[8], lastRing[9], lastRing[10], webVerts[2], lastRing[18], lastRing[19], lastRing[20], lastRing[21]],
    // Index (index 3)
    [webVerts[2], lastRing[10], lastRing[11], lastRing[12], lastRing[13], lastRing[14], lastRing[15], lastRing[16], lastRing[17], lastRing[18]],
  ];

  // Loft each finger smoothly from its shared 10-vertex knuckle/web loop to a rounded fingertip dome
  for (let fi = 0; fi < 4; fi++) {
    const fRec = fingerBoneRecsByCanon[fi];
    const sp = fRec.spec;
    const totalLen = sp.l1 + sp.l2 + sp.l3;
    const baseX = sp.u * palmW;
    const baseY = sp.yOff;
    const baseZ = -fLen - palmL + sp.zOff;
    const mcpIdx = fRec.mcp.idx, pipIdx = fRec.pip.idx, dipIdx = fRec.dip.idx;

    // Normalized longitudinal finger stations (t = 0 at MCP root -> 1 at tip pole)
    const tPip = sp.l1 / totalLen;
    const tDip = (sp.l1 + sp.l2) / totalLen;
    const fSlices = [
      { t: 0.12, rx: 1.00, ry: 0.94, knuckle: 0.00 }, // gloved lower proximal
      { t: 0.25, rx: 0.95, ry: 0.88, knuckle: 0.00 }, // fingerless glove cutout cuff
      { t: 0.30, rx: 0.90, ry: 0.84, knuckle: 0.00 }, // exposed skin proximal
      { t: tPip - 0.08, rx: 0.87, ry: 0.81, knuckle: 0.02 },
      { t: tPip,        rx: 0.91, ry: 0.86, knuckle: 0.14 }, // PIP knuckle swell
      { t: tPip + 0.08, rx: 0.84, ry: 0.78, knuckle: 0.02 },
      { t: (tPip + tDip) * 0.5, rx: 0.80, ry: 0.73, knuckle: 0.00 },
      { t: tDip - 0.05, rx: 0.78, ry: 0.71, knuckle: 0.02 },
      { t: tDip,        rx: 0.80, ry: 0.74, knuckle: 0.10 }, // DIP knuckle swell
      { t: tDip + 0.07, rx: 0.72, ry: 0.65, knuckle: 0.00 },
      { t: 0.93,        rx: 0.60, ry: 0.52, knuckle: 0.00, nail: true }, // fingernail bed
      { t: 0.985,       rx: 0.34, ry: 0.28, knuckle: 0.00 }, // rounded dome shoulder
    ];

    let prevLoop = fingerRootLoops[fi];
    for (let si = 0; si < fSlices.length; si++) {
      const sl = fSlices[si];
      const distZ = sl.t * totalLen;
      const z = baseZ - distZ;
      const vUV = 0.74 + sl.t * 0.25;
      const curLoop = [];

      // Smooth organic skin weights across wrist -> MCP -> PIP -> DIP
      let b0 = mcpIdx, w0 = 1, b1 = 0, w1 = 0;
      if (sl.t < 0.16) {
        const wW = (1 - _fpSmoothstep(0.0, 0.16, sl.t)) * 0.40;
        b0 = mcpIdx; w0 = 1 - wW; b1 = B_WRIST.idx; w1 = wW;
      } else if (Math.abs(sl.t - tPip) < 0.11) {
        const wP = _fpSmoothstep(tPip - 0.11, tPip + 0.11, sl.t);
        b0 = mcpIdx; w0 = 1 - wP; b1 = pipIdx; w1 = wP;
      } else if (sl.t >= tPip + 0.11 && sl.t < tDip - 0.09) {
        b0 = pipIdx; w0 = 1;
      } else if (Math.abs(sl.t - tDip) <= 0.09) {
        const wD = _fpSmoothstep(tDip - 0.09, tDip + 0.09, sl.t);
        b0 = pipIdx; w0 = 1 - wD; b1 = dipIdx; w1 = wD;
      } else if (sl.t > tDip + 0.09) {
        b0 = dipIdx; w0 = 1;
      }

      for (let k = 0; k < 10; k++) {
        const ak = (k / 10) * Math.PI * 2;
        const ca = Math.cos(ak), sa = Math.sin(ak);
        // Slightly flatter palmar pad underneath, subtle dorsal knuckle hump on top
        const dorsal = Math.max(0, sa);
        const palmar = Math.max(0, -sa);
        let rx = sp.r * sl.rx;
        let ry = sp.r * sl.ry;
        // Slight lip at fingerless glove cuff (t ≈ 0.25)
        if (sl.t <= 0.26) { rx *= 1.05; ry *= 1.05; }
        let vx = baseX + ca * rx;
        let vy = baseY + sa * ry + dorsal * sp.r * sl.knuckle * 0.55 + palmar * sp.r * 0.08;
        // Subtle flattened fingernail plate on dorsal distal tip
        if (sl.nail && dorsal > 0.65) vy -= sp.r * 0.06 * (dorsal - 0.65);

        // Smooth glove-to-skin & knuckle blush & fingernail vertex coloring
        if (sl.t <= 0.255) {
          _col.copy(C_LEATHER).lerp(C_LEATHER_HI, 0.22 * dorsal);
        } else {
          _col.copy(C_SKIN);
          if (palmar > 0.2) _col.lerp(C_SKIN_PALM, 0.35 * palmar);
          if (sl.knuckle > 0.05 && dorsal > 0.3) _col.lerp(C_SKIN_KNUCK, 0.48 * dorsal);
          if (sl.nail && dorsal > 0.68) _col.lerp(C_NAIL, 0.78);
        }

        curLoop.push(addVert(vx, vy, z, k / 10, vUV, _col, b0, w0, b1, w1, 0, 0, 0, 0));
      }

      for (let k = 0; k < 10; k++) {
        const kn = (k + 1) % 10;
        addQuad(prevLoop[k], prevLoop[kn], curLoop[k], curLoop[kn]);
      }
      prevLoop = curLoop;
    }

    // Close rounded fingertip dome with a single smooth pole vertex
    const tipPole = addVert(baseX, baseY - sp.r * 0.04, baseZ - totalLen - sp.r * 0.14, 0.5, 0.998, C_SKIN, dipIdx, 1, 0, 0, 0, 0, 0, 0);
    for (let k = 0; k < 10; k++) {
      const kn = (k + 1) % 10;
      addTri(prevLoop[k], tipPole, prevLoop[kn]);
    }
  }

  // ---- 2C. Continuous Opposable Thumb Loft from the 8-Vertex Radial Palm Port ----
  const thumbPortLoop = [
    loftRings[R_THUMB_A + 2][13], // k=0: dorsal-distal
    loftRings[R_THUMB_A + 1][13], // k=1: dorsal-mid
    loftRings[R_THUMB_A    ][13], // k=2: dorsal-proximal
    loftRings[R_THUMB_A    ][14], // k=3: mid-proximal
    loftRings[R_THUMB_A    ][15], // k=4: palmar-proximal
    loftRings[R_THUMB_A + 1][15], // k=5: palmar-mid
    loftRings[R_THUMB_A + 2][15], // k=6: palmar-distal
    loftRings[R_THUMB_A + 2][14], // k=7: mid-distal
  ];

  // Canonical right-hand orthonormal frame along thumbDirCanon
  const tUpCanon = new THREE.Vector3(0, 1, 0);
  tUpCanon.addScaledVector(thumbDirCanon, -tUpCanon.dot(thumbDirCanon)).normalize();
  const tSideCanon = new THREE.Vector3().crossVectors(tUpCanon, thumbDirCanon).normalize(); // points proximal (+Z)
  const tOriginWorldCanon = new THREE.Vector3(
    thumbOriginCanon.x,
    thumbOriginCanon.y - 0.002,
    -fLen + thumbOriginCanon.z
  );
  const tTotalLen = tMetaLen + tProxLen + tDistLen;
  const tRBase = 0.0092;
  const tSlices = [
    { d: 0.011, ru: 1.08, rs: 1.18, kn: 0.00, glove: true },  // muscular thenar cuff
    { d: 0.022, ru: 0.96, rs: 1.02, kn: 0.08, glove: true },  // thumb MCP (gloved)
    { d: 0.030, ru: 0.92, rs: 0.96, kn: 0.00, glove: true },  // thumb fingerless cutout edge
    { d: 0.033, ru: 0.87, rs: 0.91, kn: 0.00, glove: false }, // exposed skin proximal
    { d: 0.045, ru: 0.90, rs: 0.94, kn: 0.14, glove: false }, // thumb IP knuckle swell
    { d: 0.054, ru: 0.80, rs: 0.86, kn: 0.00, glove: false }, // broad thumb pad
    { d: 0.062, ru: 0.66, rs: 0.72, kn: 0.00, glove: false, nail: true }, // thumbnail bed
    { d: 0.066, ru: 0.36, rs: 0.40, kn: 0.00, glove: false }, // rounded dome shoulder
  ];

  let prevTLoop = thumbPortLoop;
  for (let si = 0; si < tSlices.length; si++) {
    const sl = tSlices[si];
    const tFrac = sl.d / tTotalLen;
    const vUV = 0.70 + tFrac * 0.29;
    const curTLoop = [];

    // Smooth skin weights across wrist -> thumb_cmc -> thumb_mcp -> thumb_ip
    let b0 = B_THUMB_CMC.idx, w0 = 1, b1 = 0, w1 = 0;
    if (sl.d < 0.016) {
      const wW = (1 - _fpSmoothstep(0.0, 0.016, sl.d)) * 0.45;
      b0 = B_THUMB_CMC.idx; w0 = 1 - wW; b1 = B_WRIST.idx; w1 = wW;
    } else if (Math.abs(sl.d - tMetaLen) < 0.009) {
      const wM = _fpSmoothstep(tMetaLen - 0.009, tMetaLen + 0.009, sl.d);
      b0 = B_THUMB_CMC.idx; w0 = 1 - wM; b1 = B_THUMB_MCP.idx; w1 = wM;
    } else if (sl.d >= tMetaLen + 0.009 && sl.d < tMetaLen + tProxLen - 0.008) {
      b0 = B_THUMB_MCP.idx; w0 = 1;
    } else if (Math.abs(sl.d - (tMetaLen + tProxLen)) <= 0.008) {
      const wI = _fpSmoothstep(tMetaLen + tProxLen - 0.008, tMetaLen + tProxLen + 0.008, sl.d);
      b0 = B_THUMB_MCP.idx; w0 = 1 - wI; b1 = B_THUMB_IP.idx; w1 = wI;
    } else {
      b0 = B_THUMB_IP.idx; w0 = 1;
    }

    const cx = tOriginWorldCanon.x + thumbDirCanon.x * sl.d;
    const cy = tOriginWorldCanon.y + thumbDirCanon.y * sl.d;
    const cz = tOriginWorldCanon.z + thumbDirCanon.z * sl.d;

    for (let k = 0; k < 8; k++) {
      // Exact zero-twist angular alignment matching thumbPortLoop (k=1 is +tUp, k=3 is +tSide)
      const bk = ((k - 1) / 8) * Math.PI * 2;
      const cu = Math.cos(bk), cs = Math.sin(bk);
      const dorsal = Math.max(0, cu);
      const palmar = Math.max(0, -cu);
      const rUp = tRBase * sl.ru * (1 + dorsal * sl.kn * 0.45);
      const rSi = tRBase * sl.rs;
      const vx = cx + tUpCanon.x * (cu * rUp) + tSideCanon.x * (cs * rSi);
      const vy = cy + tUpCanon.y * (cu * rUp) + tSideCanon.y * (cs * rSi);
      const vz = cz + tUpCanon.z * (cu * rUp) + tSideCanon.z * (cs * rSi);

      if (sl.glove) {
        _col.copy(C_LEATHER).lerp(C_LEATHER_HI, 0.25 * dorsal);
      } else {
        _col.copy(C_SKIN);
        if (palmar > 0.2) _col.lerp(C_SKIN_PALM, 0.35 * palmar);
        if (sl.kn > 0.05 && dorsal > 0.3) _col.lerp(C_SKIN_KNUCK, 0.45 * dorsal);
        if (sl.nail && dorsal > 0.65) _col.lerp(C_NAIL, 0.78);
      }
      curTLoop.push(addVert(vx, vy, vz, k / 8, vUV, _col, b0, w0, b1, w1, 0, 0, 0, 0));
    }

    for (let k = 0; k < 8; k++) {
      const kn = (k + 1) % 8;
      addQuad(prevTLoop[k], prevTLoop[kn], curTLoop[k], curTLoop[kn]);
    }
    prevTLoop = curTLoop;
  }

  // Close thumb fingertip dome cleanly
  const tTipDist = tTotalLen + 0.0022;
  const tPole = addVert(
    tOriginWorldCanon.x + thumbDirCanon.x * tTipDist,
    tOriginWorldCanon.y + thumbDirCanon.y * tTipDist,
    tOriginWorldCanon.z + thumbDirCanon.z * tTipDist,
    0.5, 0.998, C_SKIN, B_THUMB_IP.idx, 1, 0, 0, 0, 0, 0, 0
  );
  for (let k = 0; k < 8; k++) {
    const kn = (k + 1) % 8;
    addTri(prevTLoop[k], tPole, prevTLoop[kn]);
  }

  // ---------- 3. Assemble SkinnedMesh & Bind Skeleton ----------
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',   new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv',         new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color',      new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('skinIndex',  new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const skinnedMesh = new THREE.SkinnedMesh(geo, mats.hand);
  skinnedMesh.name = 'rebelHandMesh_' + sfx;
  skinnedMesh.frustumCulled = false;
  skinnedMesh.castShadow = false;
  skinnedMesh.receiveShadow = true;

  // Add root bone as child of SkinnedMesh and bind in canonical bind pose
  skinnedMesh.add(B_FOREARM.bone);
  const skeleton = new THREE.Skeleton(bones);
  skinnedMesh.updateMatrixWorld(true);
  skinnedMesh.bind(skeleton);

  // Camera-space arm mount (positions/rotates SkinnedMesh + its child Skeleton cleanly)
  const shoulder = new THREE.Group();
  shoulder.name = side < 0 ? 'rebelArmL' : 'rebelArmR';
  shoulder.add(skinnedMesh);

  // Palm world marker rides directly on the named wrist bone (accurate during animation)
  const palmMarker = new THREE.Object3D();
  palmMarker.name = 'palmMarker_' + sfx;
  palmMarker.position.set(0, -0.012, -palmL * 0.62);
  B_WRIST.bone.add(palmMarker);

  // Expose finger bone tuples in ergonomic index -> middle -> ring -> pinky order
  const fingers = [
    fingerBoneRecsByCanon[3], // index
    fingerBoneRecsByCanon[2], // middle
    fingerBoneRecsByCanon[1], // ring
    fingerBoneRecsByCanon[0], // pinky
  ].map(rec => ({
    name: rec.spec.name,
    mcp: rec.mcp.bone,
    pip: rec.pip.bone,
    dip: rec.dip.bone,
    spec: rec.spec,
  }));

  const thumb = {
    cmc: B_THUMB_CMC.bone,
    mcp: B_THUMB_MCP.bone,
    ip:  B_THUMB_IP.bone,
    // Legacy aliases pointing directly to the named THREE.Bones
    root: B_THUMB_CMC.bone,
    prox: B_THUMB_MCP.bone,
    dist: B_THUMB_IP.bone,
  };

  return {
    side,
    shoulder,
    skinnedMesh,
    skeleton,
    bones: boneMap,
    forearmBone: B_FOREARM.bone,
    wristBone: B_WRIST.bone,
    wrist: B_WRIST.bone, // alias for clean bone inspection
    palmMarker,
    fingers,
    thumb,
    pose: {
      px: side < 0 ? cfg.restPosL[0] : cfg.restPosR[0],
      py: side < 0 ? cfg.restPosL[1] : cfg.restPosR[1],
      pz: side < 0 ? cfg.restPosL[2] : cfg.restPosR[2],
      rx: side < 0 ? cfg.restRotL[0] : cfg.restRotR[0],
      ry: side < 0 ? cfg.restRotL[1] : cfg.restRotR[1],
      rz: side < 0 ? cfg.restRotL[2] : cfg.restRotR[2],
      forearmRoll: 0,
      wristX: 0.08,
      wristY: 0,
      wristZ: 0,
      curl: 0.28,
      splay: 0.14,
      thumbCurl: 0.26,
      thumbSpread: 0.34,
    },
    _lastValidPos: new THREE.Vector3(
      side < 0 ? cfg.restPosL[0] : cfg.restPosR[0],
      side < 0 ? cfg.restPosL[1] : cfg.restPosR[1],
      side < 0 ? cfg.restPosL[2] : cfg.restPosR[2]
    ),
  };
}

// Keep mkHand alias as a lightweight factory for any legacy callers
function mkHand(side) {
  const mats = fpHands ? fpHands.mats : _buildRebelHandMaterials();
  return _buildRebelSkinnedArm(side, mats).shoulder;
}

// ---------- procedural PBR first-person weapons (gun & club) ----------
// Multi-part silhouettes with procedural CanvasTexture PBR maps (albedo,
// roughness, bump) on MeshStandardMaterial, parented directly to the
// first-person right hand wrist bone via weaponGripPivot_R.
function _fpWeaponPrng(seed) {
  let s = (seed >>> 0) || 1337;
  return function () {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function _makeWeaponCanvasTex(size, drawFn, isColor, repX, repY) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) drawFn(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (repX || repY) tex.repeat.set(repX || 1, repY || 1);
  if (isColor) {
    if ('colorSpace' in tex && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    else if (typeof THREE.sRGBEncoding !== 'undefined') tex.encoding = THREE.sRGBEncoding;
  }
  if (typeof renderer !== 'undefined' && renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy) {
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  }
  tex.needsUpdate = true;
  return tex;
}

function _buildFpWeaponMaterials() {
  // 1) Brushed Gunmetal — slide, upper receiver, sights, barrel shroud
  const gunmetalMap = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(101);
    const g = ctx.createLinearGradient(0, 0, 0, s);
    g.addColorStop(0.0, '#3e4650');
    g.addColorStop(0.48, '#2d333c');
    g.addColorStop(1.0, '#232830');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    // Horizontal brushed machining streaks
    for (let y = 0; y < s; y++) {
      const a = 0.03 + rnd() * 0.08;
      ctx.fillStyle = rnd() > 0.45 ? `rgba(210,224,240,${a.toFixed(3)})` : `rgba(10,12,16,${(a * 1.3).toFixed(3)})`;
      ctx.fillRect(0, y, s, 1);
    }
    // Subtle machined edge wear & oil sheen streaks
    for (let i = 0; i < 60; i++) {
      const x = rnd() * s, y = rnd() * s, w = 24 + rnd() * 90;
      ctx.fillStyle = rnd() > 0.35 ? 'rgba(180,196,214,0.08)' : 'rgba(20,28,38,0.12)';
      ctx.fillRect(x, y, w, 1 + (rnd() > 0.7 ? 1 : 0));
    }
    // Chamfer highlight bands near top/bottom seams
    ctx.fillStyle = 'rgba(215,228,242,0.16)';
    ctx.fillRect(0, 4, s, 2);
    ctx.fillRect(0, s - 6, s, 2);
  }, true);

  const gunmetalRough = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(102);
    ctx.fillStyle = '#626262'; // ~0.38 base brushed roughness
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y++) {
      const v = 76 + Math.floor(rnd() * 44);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, y, s, 1);
    }
    // Burnished low-roughness wear edges & fine scratches
    ctx.fillStyle = '#383838';
    ctx.fillRect(0, 2, s, 5);
    ctx.fillRect(0, s - 7, s, 5);
    for (let i = 0; i < 48; i++) {
      const v = rnd() > 0.5 ? 48 : 132;
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(rnd() * s, rnd() * s, 16 + rnd() * 64, 1);
    }
  }, false);

  const gunmetalBump = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(103);
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y++) {
      const v = 112 + Math.floor(rnd() * 34);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, y, s, 1);
    }
    // Subtle machining grooves
    for (let i = 0; i < 36; i++) {
      ctx.fillStyle = rnd() > 0.5 ? '#9c9c9c' : '#646464';
      ctx.fillRect(rnd() * s, rnd() * s, 22 + rnd() * 70, 1);
    }
  }, false);

  const gunmetal = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: gunmetalMap,
    roughnessMap: gunmetalRough,
    bumpMap: gunmetalBump,
    bumpScale: 0.0024,
    metalness: 0.88,
    roughness: 1.0,
    side: THREE.FrontSide,
  });

  // 2) Stippled Tactical Polymer — lower receiver, contoured pistol grip, magwell
  const polymerMap = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(201);
    ctx.fillStyle = '#1f2328';
    ctx.fillRect(0, 0, s, s);
    // Diamond checkering micro-pattern
    for (let y = 0; y < s; y += 8) {
      for (let x = 0; x < s; x += 8) {
        const ox = (y & 8) ? 4 : 0;
        ctx.fillStyle = 'rgba(255,255,255,0.07)';
        ctx.fillRect((x + ox) % s, y, 3, 3);
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.fillRect((x + ox + 3) % s, y + 3, 3, 3);
      }
    }
    for (let i = 0; i < 900; i++) {
      const v = 22 + Math.floor(rnd() * 26);
      ctx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.35)`;
      ctx.fillRect(rnd() * s, rnd() * s, 2, 2);
    }
  }, true, 2, 2);

  const polymerRough = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(202);
    ctx.fillStyle = '#d4d4d4'; // matte polymer ~0.83
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 8) {
      for (let x = 0; x < s; x += 8) {
        const ox = (y & 8) ? 4 : 0;
        ctx.fillStyle = '#a8a8a8'; // slightly burnished stipple peaks
        ctx.fillRect((x + ox) % s, y, 3, 3);
        ctx.fillStyle = '#ececec'; // deep matte valleys
        ctx.fillRect((x + ox + 3) % s, y + 3, 3, 3);
      }
    }
    for (let i = 0; i < 400; i++) {
      const v = 165 + Math.floor(rnd() * 70);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(rnd() * s, rnd() * s, 3, 3);
    }
  }, false, 2, 2);

  const polymerBump = _makeWeaponCanvasTex(256, (ctx, s) => {
    ctx.fillStyle = '#707070';
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 8) {
      for (let x = 0; x < s; x += 8) {
        const ox = (y & 8) ? 4 : 0;
        ctx.fillStyle = '#b8b8b8';
        ctx.fillRect((x + ox) % s, y, 3, 3);
        ctx.fillStyle = '#424242';
        ctx.fillRect((x + ox + 3) % s, y + 3, 3, 3);
      }
    }
  }, false, 2, 2);

  const polymer = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: polymerMap,
    roughnessMap: polymerRough,
    bumpMap: polymerBump,
    bumpScale: 0.0032,
    metalness: 0.08,
    roughness: 1.0,
    side: THREE.FrontSide,
  });

  // 3) Scratched Forged Steel — exposed barrel, serrations, club bands, impact flanges & pommel
  const steelMap = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(301);
    ctx.fillStyle = '#68707a';
    ctx.fillRect(0, 0, s, s);
    // Forged dark patina blotches
    for (let i = 0; i < 120; i++) {
      const x = rnd() * s, y = rnd() * s, r = 6 + rnd() * 20;
      ctx.fillStyle = rnd() > 0.45 ? 'rgba(30,34,40,0.18)' : 'rgba(165,176,188,0.14)';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    // Crisp directional battle scratches & gouges
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 95; i++) {
      const x0 = rnd() * s, y0 = rnd() * s;
      const ang = (rnd() - 0.5) * 1.4;
      const len = 14 + rnd() * 58;
      ctx.strokeStyle = rnd() > 0.3 ? 'rgba(218,228,238,0.42)' : 'rgba(26,30,36,0.45)';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + Math.cos(ang) * len, y0 + Math.sin(ang) * len);
      ctx.stroke();
    }
  }, true);

  const steelRough = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(302);
    ctx.fillStyle = '#7e7e7e'; // ~0.49 forged steel base
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 90; i++) {
      const v = 90 + Math.floor(rnd() * 68);
      ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
      ctx.beginPath(); ctx.arc(rnd() * s, rnd() * s, 8 + rnd() * 18, 0, Math.PI * 2); ctx.fill();
    }
    // Bright low-roughness exposed metal scratches (~0.18)
    ctx.strokeStyle = '#2e2e2e';
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 85; i++) {
      const x0 = rnd() * s, y0 = rnd() * s, ang = (rnd() - 0.5) * 1.4, len = 14 + rnd() * 55;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + Math.cos(ang) * len, y0 + Math.sin(ang) * len); ctx.stroke();
    }
  }, false);

  const steelBump = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(303);
    ctx.fillStyle = '#828282';
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 160; i++) {
      ctx.fillStyle = rnd() > 0.5 ? '#989898' : '#686868';
      ctx.fillRect(rnd() * s, rnd() * s, 3, 3);
    }
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 90; i++) {
      const x0 = rnd() * s, y0 = rnd() * s, ang = (rnd() - 0.5) * 1.4, len = 12 + rnd() * 52;
      ctx.strokeStyle = rnd() > 0.35 ? '#4a4a4a' : '#b2b2b2';
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + Math.cos(ang) * len, y0 + Math.sin(ang) * len); ctx.stroke();
    }
  }, false);

  const scratchedSteel = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: steelMap,
    roughnessMap: steelRough,
    bumpMap: steelBump,
    bumpScale: 0.0036,
    metalness: 0.86,
    roughness: 1.0,
    side: THREE.FrontSide,
  });

  // 4) Weathered Hardwood — tapered war-club shaft & flared striking head
  const woodMap = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(401);
    const g = ctx.createLinearGradient(0, 0, s, 0);
    g.addColorStop(0.0, '#4a311e');
    g.addColorStop(0.35, '#5d3e26');
    g.addColorStop(0.7, '#432b19');
    g.addColorStop(1.0, '#543822');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    // Flowing longitudinal wood grain fibers
    for (let x = 0; x < s; x += 2) {
      const shade = rnd();
      ctx.strokeStyle = shade > 0.5 ? 'rgba(28,16,8,0.26)' : 'rgba(145,105,68,0.18)';
      ctx.lineWidth = 1 + rnd() * 1.5;
      ctx.beginPath();
      const phase = rnd() * Math.PI * 2;
      for (let y = 0; y <= s; y += 16) {
        const dx = Math.sin(y * 0.045 + phase) * 3.5;
        if (y === 0) ctx.moveTo(x + dx, y);
        else ctx.lineTo(x + dx, y);
      }
      ctx.stroke();
    }
    // Knot & battle impact scuffs
    for (let i = 0; i < 5; i++) {
      const kx = 24 + rnd() * (s - 48), ky = 24 + rnd() * (s - 48);
      ctx.fillStyle = 'rgba(24,13,6,0.42)';
      ctx.beginPath(); ctx.ellipse(kx, ky, 5 + rnd() * 5, 11 + rnd() * 9, 0.15, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = 'rgba(176,142,106,0.22)';
      ctx.fillRect(rnd() * s, rnd() * s, 8 + rnd() * 20, 2);
    }
  }, true);

  const woodRough = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(402);
    ctx.fillStyle = '#c4c4c4'; // ~0.77 weathered wood
    ctx.fillRect(0, 0, s, s);
    for (let x = 0; x < s; x += 3) {
      const v = 164 + Math.floor(rnd() * 68);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(x, 0, 2, s);
    }
    // Slight burnished sheen along grip & impact facets
    for (let i = 0; i < 32; i++) {
      ctx.fillStyle = '#909090';
      ctx.fillRect(rnd() * s, rnd() * s, 10 + rnd() * 24, 3);
    }
  }, false);

  const woodBump = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(403);
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, s, s);
    for (let x = 0; x < s; x += 2) {
      const v = 102 + Math.floor(rnd() * 54);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(x, 0, 2, s);
    }
    // Impact dents across wood grain
    for (let i = 0; i < 28; i++) {
      ctx.fillStyle = '#505050';
      ctx.fillRect(rnd() * s, rnd() * s, 12 + rnd() * 22, 2);
    }
  }, false);

  const wood = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: woodMap,
    roughnessMap: woodRough,
    bumpMap: woodBump,
    bumpScale: 0.0038,
    metalness: 0.04,
    roughness: 1.0,
    side: THREE.FrontSide,
  });

  // 5) Ribbed Cloth/Leather Handle Wrap — club grip
  const wrapMap = _makeWeaponCanvasTex(256, (ctx, s) => {
    const rnd = _fpWeaponPrng(501);
    ctx.fillStyle = '#2a241f';
    ctx.fillRect(0, 0, s, s);
    ctx.lineWidth = 10;
    for (let i = -s; i < s * 2; i += 24) {
      ctx.strokeStyle = 'rgba(66,55,46,0.65)';
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 64, s); ctx.stroke();
      ctx.strokeStyle = 'rgba(12,10,8,0.75)';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(i + 7, 0); ctx.lineTo(i + 71, s); ctx.stroke();
      ctx.lineWidth = 10;
    }
    for (let i = 0; i < 600; i++) {
      ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,235,215,0.06)' : 'rgba(0,0,0,0.12)';
      ctx.fillRect(rnd() * s, rnd() * s, 2, 2);
    }
  }, true);

  const wrapRough = _makeWeaponCanvasTex(256, (ctx, s) => {
    ctx.fillStyle = '#dedede';
    ctx.fillRect(0, 0, s, s);
    ctx.strokeStyle = '#b4b4b4';
    ctx.lineWidth = 9;
    for (let i = -s; i < s * 2; i += 24) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 64, s); ctx.stroke();
    }
  }, false);

  const wrapBump = _makeWeaponCanvasTex(256, (ctx, s) => {
    ctx.fillStyle = '#707070';
    ctx.fillRect(0, 0, s, s);
    for (let i = -s; i < s * 2; i += 24) {
      ctx.strokeStyle = '#b6b6b6';
      ctx.lineWidth = 9;
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 64, s); ctx.stroke();
      ctx.strokeStyle = '#383838';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(i + 7, 0); ctx.lineTo(i + 71, s); ctx.stroke();
    }
  }, false);

  const gripTape = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: wrapMap,
    roughnessMap: wrapRough,
    bumpMap: wrapBump,
    bumpScale: 0.0042,
    metalness: 0.04,
    roughness: 1.0,
    side: THREE.FrontSide,
  });

  const boreDark = new THREE.MeshStandardMaterial({
    color: 0x0a0b0d,
    roughness: 0.92,
    metalness: 0.25,
    side: THREE.FrontSide,
  });

  const tritium = new THREE.MeshStandardMaterial({
    color: 0x244034,
    emissive: new THREE.Color(0x44ffaa),
    emissiveIntensity: 1.65,
    roughness: 0.25,
    metalness: 0.1,
    side: THREE.FrontSide,
  });

  const muzzleFlash = new THREE.MeshBasicMaterial({
    color: 0xffd27a,
    transparent: true,
    opacity: 0.94,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    side: THREE.FrontSide,
  });

  const muzzleCore = new THREE.MeshBasicMaterial({
    color: 0xfff8de,
    transparent: true,
    opacity: 0.98,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    side: THREE.FrontSide,
  });

  return {
    gunmetal,
    polymer,
    scratchedSteel,
    wood,
    gripTape,
    boreDark,
    tritium,
    muzzleFlash,
    muzzleCore,
  };
}

function _tagWeaponPart(obj, weaponKind) {
  obj.userData.isWeaponPart = true;
  obj.userData.weaponKind = weaponKind;
  if (obj.isMesh) {
    obj.castShadow = false;
    obj.receiveShadow = true;
    obj.frustumCulled = false;
  }
  return obj;
}

// Multi-part tactical semi-auto sidearm (18+ distinct meshes, reciprocating slide,
// glowing 3-dot tritium sights, animated trigger, 3D FrontSide muzzle flash + light).
// Local frame: (0,0,0) = center of palm grip; -Z = muzzle forward; +Y = top of slide.
function _buildFpGunModel(mats) {
  const root = _tagWeaponPart(new THREE.Group(), 'gun');
  root.name = 'fpWeaponGun';

  const addBox = (parent, name, w, h, d, mat, x, y, z, rx, ry, rz) => {
    const m = _tagWeaponPart(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat), 'gun');
    m.name = name;
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx || 0, ry || 0, rz || 0);
    parent.add(m);
    return m;
  };
  const addCyl = (parent, name, rt, rb, h, seg, mat, x, y, z, rx, ry, rz) => {
    const m = _tagWeaponPart(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat), 'gun');
    m.name = name;
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx || 0, ry || 0, rz || 0);
    parent.add(m);
    return m;
  };

  // ---- Contoured stippled polymer grip & magwell ----
  addBox(root, 'gun_grip_core', 0.030, 0.106, 0.044, mats.polymer, 0, -0.008, 0.008, 0.21, 0, 0);
  // Textured side grip panels (raised ergonomic contour)
  addBox(root, 'gun_grip_panel_l', 0.005, 0.084, 0.035, mats.polymer, -0.0155, -0.010, 0.008, 0.21, 0, 0);
  addBox(root, 'gun_grip_panel_r', 0.005, 0.084, 0.035, mats.polymer,  0.0155, -0.010, 0.008, 0.21, 0, 0);
  // Flared magwell & magazine bumper baseplate
  addBox(root, 'gun_magwell', 0.035, 0.012, 0.049, mats.polymer, 0, -0.058, 0.018, 0.21, 0, 0);
  addBox(root, 'gun_mag_base', 0.031, 0.012, 0.047, mats.gunmetal, 0, -0.068, 0.020, 0.21, 0, 0);
  // Beavertail rear tang & sculpted hammer spur
  addBox(root, 'gun_beavertail', 0.026, 0.012, 0.026, mats.polymer, 0, 0.041, 0.026, -0.15, 0, 0);
  addBox(root, 'gun_hammer', 0.010, 0.016, 0.014, mats.scratchedSteel, 0, 0.056, 0.024, -0.45, 0, 0);

  // ---- Lower polymer receiver frame, under-rail & trigger guard ----
  addBox(root, 'gun_frame', 0.031, 0.022, 0.184, mats.polymer, 0, 0.044, -0.072);
  addBox(root, 'gun_dust_rail', 0.024, 0.009, 0.072, mats.gunmetal, 0, 0.030, -0.122);
  for (let i = 0; i < 3; i++) {
    addBox(root, 'gun_rail_lug_' + i, 0.026, 0.005, 0.010, mats.scratchedSteel, 0, 0.025, -0.098 - i * 0.022);
  }
  addBox(root, 'gun_guard_bottom', 0.016, 0.007, 0.058, mats.polymer, 0, 0.005, -0.044);
  addBox(root, 'gun_guard_front', 0.016, 0.034, 0.007, mats.polymer, 0, 0.022, -0.072, -0.14, 0, 0);

  // Animated trigger pivot
  const triggerPivot = _tagWeaponPart(new THREE.Group(), 'gun');
  triggerPivot.name = 'gunTriggerPivot';
  triggerPivot.position.set(0, 0.035, -0.042);
  root.add(triggerPivot);
  addBox(triggerPivot, 'gun_trigger_shoe', 0.006, 0.024, 0.007, mats.scratchedSteel, 0, -0.012, -0.003, -0.28, 0, 0);

  // Exposed steel barrel + recoil guide rod (stays stationary while slide blows back!)
  addCyl(root, 'gun_barrel', 0.0095, 0.0095, 0.178, 12, mats.scratchedSteel, 0, 0.064, -0.088, Math.PI * 0.5, 0, 0);
  addCyl(root, 'gun_barrel_crown', 0.0112, 0.0102, 0.016, 12, mats.scratchedSteel, 0, 0.064, -0.172, Math.PI * 0.5, 0, 0);
  addCyl(root, 'gun_bore', 0.0056, 0.0056, 0.006, 10, mats.boreDark, 0, 0.064, -0.179, Math.PI * 0.5, 0, 0);
  addCyl(root, 'gun_guide_rod', 0.0046, 0.0046, 0.064, 8, mats.scratchedSteel, 0, 0.047, -0.138, Math.PI * 0.5, 0, 0);

  // ---- Reciprocating Brushed Gunmetal Slide Group ----
  const slideGroup = _tagWeaponPart(new THREE.Group(), 'gun');
  slideGroup.name = 'gunSlide';
  slideGroup.position.set(0, 0.066, -0.072);
  root.add(slideGroup);

  // Main slide sides & beveled top shroud
  addBox(slideGroup, 'gun_slide_body', 0.033, 0.028, 0.188, mats.gunmetal, 0, 0, 0);
  addBox(slideGroup, 'gun_slide_crown', 0.025, 0.008, 0.186, mats.gunmetal, 0, 0.016, 0);
  // Ejection port dark recess on right flank
  addBox(slideGroup, 'gun_ejection_port', 0.004, 0.014, 0.044, mats.boreDark, 0.0155, 0.004, -0.004);
  // Rear & front cocking serrations on both flanks
  for (let i = 0; i < 4; i++) {
    const sz = 0.050 + i * 0.0095;
    addBox(slideGroup, 'gun_serr_rl_' + i, 0.0025, 0.020, 0.0038, mats.scratchedSteel, -0.0168, -0.001, sz, 0.18, 0, 0);
    addBox(slideGroup, 'gun_serr_rr_' + i, 0.0025, 0.020, 0.0038, mats.scratchedSteel,  0.0168, -0.001, sz, 0.18, 0, 0);
  }
  for (let i = 0; i < 3; i++) {
    const sz = -0.056 - i * 0.0095;
    addBox(slideGroup, 'gun_serr_fl_' + i, 0.0025, 0.018, 0.0035, mats.scratchedSteel, -0.0168, -0.001, sz, 0.18, 0, 0);
    addBox(slideGroup, 'gun_serr_fr_' + i, 0.0025, 0.018, 0.0035, mats.scratchedSteel,  0.0168, -0.001, sz, 0.18, 0, 0);
  }
  // Iron sights + 3-dot tritium night pips
  addBox(slideGroup, 'gun_sight_front', 0.0046, 0.009, 0.011, mats.gunmetal, 0, 0.023, -0.083);
  addBox(slideGroup, 'gun_tritium_f',   0.0032, 0.0032, 0.0025, mats.tritium, 0, 0.0245, -0.077);
  addBox(slideGroup, 'gun_sight_rear_l', 0.0068, 0.0085, 0.011, mats.gunmetal, -0.0076, 0.023, 0.082);
  addBox(slideGroup, 'gun_sight_rear_r', 0.0068, 0.0085, 0.011, mats.gunmetal,  0.0076, 0.023, 0.082);
  addBox(slideGroup, 'gun_tritium_rl',   0.0028, 0.0028, 0.0025, mats.tritium, -0.0076, 0.024, 0.088);
  addBox(slideGroup, 'gun_tritium_rr',   0.0028, 0.0028, 0.0025, mats.tritium,  0.0076, 0.024, 0.088);

  // ---- 3D Muzzle Flash Star Burst (100% THREE.FrontSide) + Dynamic PointLight ----
  const muzzleMarker = _tagWeaponPart(new THREE.Object3D(), 'gun');
  muzzleMarker.name = 'gunMuzzleMarker';
  muzzleMarker.position.set(0, 0.064, -0.184);
  root.add(muzzleMarker);

  const flashGroup = _tagWeaponPart(new THREE.Group(), 'gun');
  flashGroup.name = 'gunMuzzleFlash';
  flashGroup.position.set(0, 0.064, -0.194);
  flashGroup.visible = false;
  root.add(flashGroup);

  const core = _tagWeaponPart(new THREE.Mesh(new THREE.OctahedronGeometry(0.026, 0), mats.muzzleCore), 'gun');
  core.name = 'gun_flash_core';
  flashGroup.add(core);

  // Forward jet cone (-Z)
  const fwdJet = _tagWeaponPart(new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.115, 6), mats.muzzleFlash), 'gun');
  fwdJet.name = 'gun_flash_jet';
  fwdJet.rotation.x = -Math.PI * 0.5;
  fwdJet.position.set(0, 0, -0.052);
  flashGroup.add(fwdJet);

  // 4 radial star burst spikes
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
    const sp = _tagWeaponPart(new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.078, 5), mats.muzzleFlash), 'gun');
    sp.name = 'gun_flash_spike_' + i;
    sp.position.set(Math.cos(a) * 0.036, Math.sin(a) * 0.036, -0.012);
    sp.rotation.z = a - Math.PI * 0.5;
    flashGroup.add(sp);
  }

  const muzzleLight = new THREE.PointLight(0xffb855, 0, 7.5);
  muzzleLight.position.set(0, 0.064, -0.22);
  root.add(muzzleLight);

  root.visible = false;
  return {
    root,
    slide: slideGroup,
    slideRestZ: slideGroup.position.z,
    trigger: triggerPivot,
    muzzleMarker,
    muzzleFlash: flashGroup,
    muzzleLight,
  };
}

// Multi-part reinforced street-rebel war club (14+ distinct meshes: tapered lathe
// hardwood shaft, ribbed grip tape wrap, forged steel pommel & collar, twin steel
// reinforcement bands, 4 bolted impact flanges & crown plate).
// Local frame: (0,0,0) = center of palm grip; +Y = shaft up toward striking head.
function _buildFpClubModel(mats) {
  const root = _tagWeaponPart(new THREE.Group(), 'club');
  root.name = 'fpWeaponClub';

  const addCyl = (parent, name, rt, rb, h, seg, mat, x, y, z, rx, ry, rz) => {
    const m = _tagWeaponPart(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat), 'club');
    m.name = name;
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx || 0, ry || 0, rz || 0);
    parent.add(m);
    return m;
  };
  const addBox = (parent, name, w, h, d, mat, x, y, z, rx, ry, rz) => {
    const m = _tagWeaponPart(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat), 'club');
    m.name = name;
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx || 0, ry || 0, rz || 0);
    parent.add(m);
    return m;
  };

  // Forged steel pommel end-cap + flared base
  addCyl(root, 'club_pommel_cap', 0.022, 0.017, 0.022, 12, mats.scratchedSteel, 0, -0.095, 0);
  addCyl(root, 'club_pommel_bevel', 0.017, 0.012, 0.012, 10, mats.gunmetal, 0, -0.110, 0);

  // Ribbed wrapped handle grip (sits right inside the clenched palm at y = 0)
  addCyl(root, 'club_grip_wrap', 0.0185, 0.0195, 0.145, 12, mats.gripTape, 0, -0.012, 0);
  // Subtle leather/tape cord grip ridges
  for (let i = 0; i < 3; i++) {
    addCyl(root, 'club_grip_rib_' + i, 0.0202, 0.0202, 0.008, 12, mats.polymer, 0, -0.056 + i * 0.044, 0);
  }

  // Stepped steel transition collar above hand
  addCyl(root, 'club_collar', 0.022, 0.020, 0.024, 12, mats.scratchedSteel, 0, 0.072, 0);

  // Tapered weathered hardwood shaft & flared striking head (smooth LatheGeometry, FrontSide)
  const lathePts = [
    new THREE.Vector2(0.017, 0.078),
    new THREE.Vector2(0.018, 0.125),
    new THREE.Vector2(0.021, 0.185),
    new THREE.Vector2(0.027, 0.250),
    new THREE.Vector2(0.034, 0.315),
    new THREE.Vector2(0.038, 0.365),
    new THREE.Vector2(0.036, 0.398),
    new THREE.Vector2(0.024, 0.416),
    new THREE.Vector2(0.002, 0.422),
  ];
  const shaftGeo = new THREE.LatheGeometry(lathePts, 14);
  shaftGeo.computeVertexNormals();
  const shaftMesh = _tagWeaponPart(new THREE.Mesh(shaftGeo, mats.wood), 'club');
  shaftMesh.name = 'club_wood_shaft';
  root.add(shaftMesh);

  // Twin forged scratched-steel reinforcement bands around the heavy head
  addCyl(root, 'club_band_lower', 0.0338, 0.0308, 0.024, 14, mats.scratchedSteel, 0, 0.286, 0);
  addCyl(root, 'club_band_upper', 0.0398, 0.0392, 0.026, 14, mats.scratchedSteel, 0, 0.372, 0);

  // 4 axial bolted steel impact flanges + iron stud rivets around the striking head
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const cx = Math.cos(a), cz = Math.sin(a);
    const fl = addBox(root, 'club_flange_' + i, 0.010, 0.118, 0.016, mats.scratchedSteel, cx * 0.038, 0.332, cz * 0.038, 0, -a, 0);
    fl.rotation.y = -a + Math.PI * 0.5;
    // Heavy steel impact stud on upper band
    addCyl(root, 'club_stud_' + i, 0.0055, 0.0075, 0.012, 6, mats.gunmetal,
      cx * 0.042, 0.372, cz * 0.042,
      cz * Math.PI * 0.5, 0, -cx * Math.PI * 0.5);
  }

  // Forged steel crown plate capping the tip
  addCyl(root, 'club_crown_plate', 0.026, 0.034, 0.014, 12, mats.scratchedSteel, 0, 0.414, 0);

  const tipMarker = _tagWeaponPart(new THREE.Object3D(), 'club');
  tipMarker.name = 'clubTipMarker';
  tipMarker.position.set(0, 0.37, 0);
  root.add(tipMarker);

  root.visible = false;
  return { root, tipMarker };
}

function initViewmodel() {
  scene.add(camera); // camera children (arms) must be in the scene graph
  const useHP = typeof HandPoses !== 'undefined' && HandPoses && HandPoses.buildMaterials && HandPoses.buildArmRig;
  const mats = useHP ? HandPoses.buildMaterials() : _buildRebelHandMaterials();
  gloveMat = mats.leather;
  vmGlowMat = mats.glow;

  // ---- Camera-attached first-person articulated hand rig (rebuilt via HandPoses) ----
  vmGroup = new THREE.Group();
  vmGroup.name = 'rebelHandsMount';
  vmActionRoot = new THREE.Group();
  vmActionRoot.name = 'rebelHandsActionRoot';
  vmGroup.add(vmActionRoot);

  const armL = useHP ? HandPoses.buildArmRig(-1, mats) : _buildRebelSkinnedArm(-1, mats);
  const armR = useHP ? HandPoses.buildArmRig( 1, mats) : _buildRebelSkinnedArm( 1, mats);
  vmActionRoot.add(armL.shoulder, armR.shoulder);
  vmArmL = armL.shoulder;
  vmArmR = armR.shoulder;

  // ---- Parent multi-part PBR weapons directly to right hand wrist bone grip pivot ----
  const weaponMats = _buildFpWeaponMaterials();
  const weaponGripPivot = new THREE.Group();
  weaponGripPivot.name = 'weaponGripPivot_R';
  weaponGripPivot.userData.isWeaponPart = true;
  // Seated directly in the right hand palm pocket; +90deg Z rotation aligns
  // weapon +Y with thumb (-X_wrist), +X with hand back (+Y_wrist), -Z forward.
  weaponGripPivot.position.set(-0.004, -0.022, -REBEL_HAND_CFG.palmL * 0.54);
  weaponGripPivot.rotation.set(0, 0, Math.PI * 0.5);
  armR.wristBone.add(weaponGripPivot);

  const gunModel = _buildFpGunModel(weaponMats);
  const clubModel = _buildFpClubModel(weaponMats);
  weaponGripPivot.add(gunModel.root, clubModel.root);

  // Mount Slot [6] Sledgehammer directly in vmActionRoot (same space as armL/armR)
  // so HandPoses can lock BOTH hands onto its moving gripRight / gripLeft shaft markers.
  const sledgeModel = (typeof Sledgehammer !== 'undefined' && typeof Sledgehammer.buildModel === 'function')
    ? Sledgehammer.buildModel()
    : null;
  if (sledgeModel) vmActionRoot.add(sledgeModel);

  fpWeapon = {
    pivot: weaponGripPivot,
    sledgePivot: sledgeModel,
    sledge: sledgeModel,
    mats: weaponMats,
    gun: gunModel,
    club: clubModel,
    desired: 'none',       // 'none' | 'gun' | 'sledge' | 'club'
    active: 'none',        // currently mounted visible weapon
    lastEquipped: 'gun',
    equipW: 0,             // 0 = holstered, 1 = fully raised
    transition: 'idle',    // 'idle' | 'holstering' | 'drawing'
    transT: 0,
    transDur: 0.24,
    // Automatic TK tucking / holstering
    tkTuck: 0,             // 0 = untucked, 1 = fully tucked for TK
    tkTuckHoldT: 0,        // post-TK grace timer before automatic re-draw
    // Gun fire recoil, slide blowback & muzzle flash
    fireCd: 0,
    fireRec: 0,
    fireRecV: 0,
    firePitch: 0,
    firePitchV: 0,
    fireRoll: 0,
    slideT: 0,
    slideDur: 0.115,
    slideActive: false,
    muzzleT: 0,
    muzzleDur: 0.065,
    triggerPull: 0,
    // Club melee wind-up / strike / follow-through arc (retired from hotbar)
    swingActive: false,
    swingT: 0,
    swingDur: 0.44,
    swingHitDone: false,
    swingDir: 1,           // alternates +1 / -1 subtle combo arc
    swingPhase: 'idle',    // 'idle' | 'windup' | 'strike' | 'followthrough'
    // Sidearm close-range bash ([V] while holding Slot [5])
    bashActive: false,
    bashT: 0,
    bashDur: 0.32,
    bashCd: 0,
    bashHitDone: false,
    bashPulse: 0,
  };

  fpHands = {
    mount: vmGroup,
    actionRoot: vmActionRoot,
    left: armL,
    right: armR,
    mats,
    weaponPivot: weaponGripPivot,
    weapon: fpWeapon,
    // Action animation state machine (interruptible, snappy envelopes)
    action: {
      name: 'idle',    // 'idle' | 'grab' | 'push' | 'pull' | 'throw' | 'heavy_grab' | 'heavy_throw'
      t: 0,
      dur: 0.01,
      strength: 1,
      active: false,
    },
    // Persistent smoothed blend weights
    blend: {
      holdR: 0,
      holdL: 0,
      heavyHold: 0,
      heavyReady: 0,
      pullMode: 0,
      sprint: 0,
      hover: 0,
      air: 0,
      glowPulse: 0,
      weaponPose: 0,
    },
  };

  vmGroup.visible = false; // hidden until gameplay starts
  // Place all viewmodel renderables on layer 1 so postfx.js draws them in a dedicated
  // depth-cleared pass (near=0.01, far=10) with zero camera.near or wall clipping.
  vmGroup.traverse((o) => {
    if (o.isMesh || o.isSprite || o.isPoints || o.isLine) {
      o.layers.set(1);
      o.frustumCulled = false;
    }
  });
  camera.add(vmGroup);
  // Apply canonical resting skeleton pose immediately so frame 0 is clean
  if (!useHP) {
    _fpApplyArmRig(armL, 0, 0);
    _fpApplyArmRig(armR, 0, 0);
  }

  // ---- lower body & head: yaw-only rig so looking down reveals real legs ----
  const skin = mats.skin;
  const pants = new THREE.MeshStandardMaterial({ color: 0x2c3240, roughness: 0.95 });
  const shoe = new THREE.MeshStandardMaterial({ color: 0x1c1f26, roughness: 0.9 });
  bodyRig = new THREE.Group();
  bodyRig.visible = false;
  scene.add(bodyRig);
  const shirt = new THREE.MeshStandardMaterial({ color: 0x5d5348, roughness: 0.95 });
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.48, 0.2), shirt);
  torso.position.set(0, 1.14, 0.18);
  bodyRig.add(torso);

  neckRig = new THREE.Group();
  neckRig.position.set(0, 1.44, 0.03);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 12, 10), skin);
  head.position.set(0, 0.11, 0);
  head.scale.set(0.92, 1.05, 0.98);
  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.128, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.45),
    new THREE.MeshStandardMaterial({ color: 0x3a2f24, roughness: 0.95 })
  );
  hair.position.copy(head.position);
  hair.rotation.x = -0.15;
  neckRig.add(head, hair);
  bodyRig.add(neckRig);

  const mkLeg = (side) => {
    const pivot = new THREE.Group();
    pivot.position.set(0.11 * side, 0.98, 0);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.6, 4, 8), pants);
    leg.position.y = -0.42;
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.09, 0.27), shoe);
    foot.position.set(0, -0.8, 0.05);
    pivot.add(leg, foot);
    bodyRig.add(pivot);
    return pivot;
  };
  legL = mkLeg(-1);
  legR = mkLeg(1);
}

// 2nd-order snappy spring state for rebel first-person kinematics
const _fpSpr = {
  kick: 0, kickV: 0,    // longitudinal recoil punch
  pitch: 0, pitchV: 0,  // rotational snap pitch
  dip: 0, dipV: 0,      // vertical landing/heave suspension
  swayX: 0, swayY: 0, swayRoll: 0,
  lastYaw: null, lastPitch: null,
};

// Snappy action durations (seconds) — responsive rebel cadence
const _FP_ACTION_DUR = {
  grab: 0.24,
  push: 0.31,
  pull: 0.30,
  throw: 0.33,
  heavy_grab: 0.42,
  heavy_throw: 0.50,
  gravel_flick: 0.22,
  gravel_reload: 1.10,
  debris_ball_release: 0.42,
};

// Trigger a responsive first-person rebel hand animation or physical impulse.
// Preserves legacy names ('grab', 'throw', 'shove', 'land') and adds dedicated
// 'push', 'pull', 'heavy_grab', and 'heavy_throw' choreography.
function fpTriggerImpulse(kind, strength) {
  const s = Math.max(0.25, Math.min(1.6, strength || 1));
  if (kind === 'land') {
    _fpSpr.dipV += 4.6 * s;
    return;
  }
  const actName = (kind === 'shove') ? 'push' : kind;
  if (fpHands && _FP_ACTION_DUR[actName]) {
    const a = fpHands.action;
    a.name = actName;
    a.t = 0;
    a.dur = _FP_ACTION_DUR[actName];
    a.strength = s;
    a.active = true;
    fpHands.blend.glowPulse = Math.min(1.6, Math.max(fpHands.blend.glowPulse, 0.92 * s));
    // Automatically tuck/holster any equipped weapon during TK abilities
    if (fpWeapon && fpWeapon.desired !== 'none') {
      fpWeapon.tkTuckHoldT = Math.max(fpWeapon.tkTuckHoldT, 0.22);
      // Cancel an in-progress melee swing cleanly if TK interrupts
      fpWeapon.swingActive = false;
      fpWeapon.swingPhase = 'idle';
    }
  }
  // Coupled 2nd-order spring impulses for crisp weight and recoil
  if (actName === 'push') {
    _fpSpr.kickV += 8.4 * s;
    _fpSpr.pitchV += 4.2 * s;
  } else if (actName === 'pull') {
    _fpSpr.kickV -= 6.8 * s;
    _fpSpr.pitchV -= 2.8 * s;
  } else if (actName === 'throw') {
    _fpSpr.kickV += 9.2 * s;
    _fpSpr.pitchV -= 5.2 * s;
  } else if (actName === 'grab') {
    _fpSpr.kickV -= 4.8 * s;
    _fpSpr.pitchV += 2.6 * s;
  } else if (actName === 'heavy_grab') {
    _fpSpr.kickV -= 6.2 * s;
    _fpSpr.dipV += 3.2 * s;
    _fpSpr.pitchV += 3.8 * s;
  } else if (actName === 'heavy_throw') {
    _fpSpr.kickV += 12.0 * s;
    _fpSpr.dipV -= 2.4 * s;
    _fpSpr.pitchV += 6.0 * s;
  } else if (actName === 'gravel_flick') {
    _fpSpr.kickV += 5.4 * s;
    _fpSpr.pitchV -= 3.2 * s;
  } else if (actName === 'gravel_reload') {
    _fpSpr.dipV += 2.2 * s;
    _fpSpr.pitchV -= 1.8 * s;
  } else if (actName === 'debris_ball_release') {
    _fpSpr.kickV += 4.2 * s;
    _fpSpr.pitchV -= 2.4 * s;
  }
}

// ---------- weapon controller API (equip/holster, fire gun, swing club) ----------
const _wpRayOrigin = new THREE.Vector3();
const _wpRayDir = new THREE.Vector3();
const _wpHitPt = new THREE.Vector3();

function fpEquipWeapon(kind) {
  if (!fpWeapon) return false;
  const k = (kind === 'gun' || kind === 'sledge') ? kind : 'none';
  if (k !== 'none' && typeof invUnequipGravel === 'function') invUnequipGravel();
  if (k !== 'none' && typeof invUnequipShield === 'function') invUnequipShield();
  if (k !== 'none' && typeof invUnequipDebrisBall === 'function') invUnequipDebrisBall();
  if (fpWeapon.desired === k && fpWeapon.active === k && fpWeapon.transition === 'idle') {
    if (typeof Sledgehammer !== 'undefined') Sledgehammer.equip(k === 'sledge');
    if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
    return false;
  }
  fpWeapon.desired = k;
  if (k !== 'none') fpWeapon.lastEquipped = k;
  fpWeapon.swingActive = false;
  fpWeapon.swingPhase = 'idle';
  fpWeapon.bashActive = false;
  fpWeapon.bashPulse = 0;

  if (fpWeapon.active === 'none' && k !== 'none') {
    fpWeapon.active = k;
    fpWeapon.transition = 'drawing';
    fpWeapon.transT = 0;
    fpWeapon.transDur = k === 'sledge' ? 0.28 : 0.25;
  } else if (fpWeapon.active === k && k !== 'none') {
    fpWeapon.transition = 'drawing';
    fpWeapon.transT = fpWeapon.equipW * 0.22;
    fpWeapon.transDur = 0.22;
  } else {
    fpWeapon.transition = 'holstering';
    fpWeapon.transT = (1 - fpWeapon.equipW) * 0.20;
    fpWeapon.transDur = 0.20;
  }

  if (typeof Sledgehammer !== 'undefined') Sledgehammer.equip(k === 'sledge');
  if (typeof audioWeaponEquip === 'function') audioWeaponEquip(k === 'sledge' ? 'club' : k);
  if (typeof uiToast === 'function') {
    if (k === 'gun') uiToast('SIDEARM EQUIPPED', 'LMB fire · V bash · 5/X holster · TK auto-tucks');
    else if (k === 'sledge') uiToast('SLEDGEHAMMER EQUIPPED', 'LMB swing · RMB overhead slam · 6/X holster');
    else uiToast('WEAPON HOLSTERED', 'telekinesis hands ready');
  }
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  return true;
}

function fpCycleWeapon() {
  if (!fpWeapon) return 'none';
  const next = fpWeapon.desired === 'gun' ? 'sledge' : (fpWeapon.desired === 'sledge' ? 'none' : 'gun');
  fpEquipWeapon(next);
  return next;
}

function fpWeaponCanFireOnLMB() {
  if (!fpWeapon || fpWeapon.desired === 'none') return false;
  if (fpWeapon.tkTuck > 0.55) return false;
  return true;
}

function fpTriggerWeaponAttack(mode) {
  if (!fpWeapon || player.dead) return false;
  if (fpWeapon.desired === 'none') {
    fpEquipWeapon(fpWeapon.lastEquipped || 'gun');
    return false;
  }
  if (fpWeapon.active !== fpWeapon.desired || fpWeapon.equipW < 0.65 || fpWeapon.tkTuck > 0.35) return false;
  if (fpWeapon.active === 'gun') return fpFireGun();
  if (fpWeapon.active === 'sledge' && typeof Sledgehammer !== 'undefined') return Sledgehammer.startSwing(mode || 'horizontal');
  if (fpWeapon.active === 'club') return fpSwingClub();
  return false;
}

function _fpGunHitscan() {
  if (typeof camera === 'undefined' || !camera) return null;
  camera.getWorldPosition(_wpRayOrigin);
  camera.getWorldDirection(_wpRayDir);
  const maxRange = 95;
  let bestD = maxRange;
  let bestHit = null;

  // 1) Check living enemy troops (analytic capsule/sphere test for crisp accuracy)
  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || !e.body) continue;
      const bp = e.body.position;
      const ex = bp.x - _wpRayOrigin.x;
      const ey = (bp.y + 0.15) - _wpRayOrigin.y;
      const ez = bp.z - _wpRayOrigin.z;
      const proj = ex * _wpRayDir.x + ey * _wpRayDir.y + ez * _wpRayDir.z;
      if (proj < 0.3 || proj > bestD) continue;
      const dx = ex - _wpRayDir.x * proj;
      const dy = (ey - _wpRayDir.y * proj) * 0.58; // tall humanoid capsule profile
      const dz = ez - _wpRayDir.z * proj;
      const rad = (e.radius || 0.55) * 1.15;
      if (dx * dx + dy * dy + dz * dz <= rad * rad) {
        bestD = proj;
        bestHit = { kind: 'enemy', enemy: e, dist: proj };
      }
    }
  }

  // 2) Check enforcer vehicles
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car || car.dead || !car.body) continue;
      const bp = car.body.position;
      const cx = bp.x - _wpRayOrigin.x, cy = bp.y - _wpRayOrigin.y, cz = bp.z - _wpRayOrigin.z;
      const proj = cx * _wpRayDir.x + cy * _wpRayDir.y + cz * _wpRayDir.z;
      if (proj < 0.5 || proj > bestD) continue;
      const dx = cx - _wpRayDir.x * proj, dy = cy - _wpRayDir.y * proj, dz = cz - _wpRayDir.z * proj;
      const rad = 2.05;
      if (dx * dx + dy * dy + dz * dz <= rad * rad) {
        bestD = proj;
        bestHit = { kind: 'car', car, dist: proj };
      }
    }
  }

  // 3) Check dynamic props
  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    for (let i = 0; i < propBodies.length; i++) {
      const rec = propBodies[i];
      if (!rec || rec.dead || !rec.body) continue;
      const bp = rec.body.position;
      const px = bp.x - _wpRayOrigin.x, py = bp.y - _wpRayOrigin.y, pz = bp.z - _wpRayOrigin.z;
      const proj = px * _wpRayDir.x + py * _wpRayDir.y + pz * _wpRayDir.z;
      if (proj < 0.3 || proj > bestD) continue;
      const dx = px - _wpRayDir.x * proj, dy = py - _wpRayDir.y * proj, dz = pz - _wpRayDir.z * proj;
      const rad = Math.max(0.35, rec.radius || 0.45);
      if (dx * dx + dy * dy + dz * dz <= rad * rad) {
        bestD = proj;
        bestHit = { kind: 'prop', rec, dist: proj };
      }
    }
  }

  if (!bestHit) return null;
  _wpHitPt.copy(_wpRayOrigin).addScaledVector(_wpRayDir, bestHit.dist);

  // Occlusion check against terrain and intact buildings so sidearm cannot fire through walls
  if (typeof losClear === 'function' && !losClear(_wpRayOrigin, _wpHitPt)) {
    // March to approximate wall/terrain impact point for spark feedback
    const steps = Math.max(4, Math.min(28, Math.ceil(bestHit.dist / 2.0)));
    for (let s = 1; s <= steps; s++) {
      const td = (s / steps) * bestHit.dist;
      const sx = _wpRayOrigin.x + _wpRayDir.x * td;
      const sy = _wpRayOrigin.y + _wpRayDir.y * td;
      const sz = _wpRayOrigin.z + _wpRayDir.z * td;
      const hitGround = typeof heightAt === 'function' && sy <= heightAt(sx, sz) + 0.15;
      const hitWall = typeof enemyInsideBuilding === 'function' && enemyInsideBuilding(sx, sz, 0.08, sy);
      if (hitGround || hitWall) {
        if (typeof fxSparks === 'function') fxSparks(sx, sy, sz);
        break;
      }
    }
    return null;
  }

  bestHit.point = _wpHitPt.clone();

  if (bestHit.kind === 'enemy') {
    const wasDead = bestHit.enemy.dead;
    if (typeof damageEnemy === 'function') damageEnemy(bestHit.enemy, 26, bestHit.point);
    if (bestHit.enemy.body && bestHit.enemy.body.velocity) {
      bestHit.enemy.body.velocity.x += _wpRayDir.x * 3.8;
      bestHit.enemy.body.velocity.y += 1.1;
      bestHit.enemy.body.velocity.z += _wpRayDir.z * 3.8;
    }
    if (typeof fxSparks === 'function') fxSparks(bestHit.point.x, bestHit.point.y, bestHit.point.z);
    if (!wasDead && typeof uiHitMarker === 'function') uiHitMarker(!!bestHit.enemy.dead);
    if (!wasDead && !bestHit.enemy.dead && typeof triggerHitStop === 'function') triggerHitStop(0.022);
  } else if (bestHit.kind === 'car') {
    if (typeof damageCar === 'function') damageCar(bestHit.car, 18, bestHit.point);
    if (typeof fxSparks === 'function') fxSparks(bestHit.point.x, bestHit.point.y, bestHit.point.z);
    if (typeof uiHitMarker === 'function') uiHitMarker(!!bestHit.car.dead);
  } else if (bestHit.kind === 'prop') {
    const b = bestHit.rec.body;
    if (b && b.velocity) {
      if (typeof b.wakeUp === 'function') b.wakeUp();
      const imp = Math.min(16, 120 / Math.max(6, b.mass || 12));
      b.velocity.x += _wpRayDir.x * imp;
      b.velocity.y += _wpRayDir.y * imp + 1.4;
      b.velocity.z += _wpRayDir.z * imp;
    }
    if (typeof fxImpact === 'function') fxImpact(bestHit.point.x, bestHit.point.y, bestHit.point.z, 10);
  }
  return bestHit;
}

function fpFireGun() {
  if (!fpWeapon || fpWeapon.active !== 'gun' || fpWeapon.fireCd > 0) return false;
  fpWeapon.fireCd = 0.17;
  // Crisp rearward kick, upward muzzle flip, and subtle roll jitter
  fpWeapon.fireRecV += 28.0;
  fpWeapon.firePitchV += 17.5;
  fpWeapon.fireRoll = (Math.random() - 0.5) * 0.14;
  fpWeapon.triggerPull = 1.0;

  // Reciprocating slide blowback envelope
  fpWeapon.slideActive = true;
  fpWeapon.slideT = 0;

  // Muzzle flash star burst + dynamic point light
  fpWeapon.muzzleT = fpWeapon.muzzleDur;
  const mf = fpWeapon.gun.muzzleFlash;
  if (mf) {
    mf.visible = true;
    mf.rotation.z = Math.random() * Math.PI * 2;
    const sc = 0.95 + Math.random() * 0.35;
    mf.scale.set(sc, sc, sc);
  }
  if (fpWeapon.gun.muzzleLight) fpWeapon.gun.muzzleLight.intensity = 4.6;

  // Subtle coupled stance recoil & camera kick
  _fpSpr.kickV -= 5.2;
  _fpSpr.pitchV += 3.2;
  shakeCamera(0.085);

  if (typeof audioShoot === 'function') audioShoot();
  if (typeof fxMuzzle === 'function' && fpWeapon.gun.muzzleMarker) {
    fpWeapon.gun.muzzleMarker.getWorldPosition(_fpTmpV);
    fxMuzzle(_fpTmpV.x, _fpTmpV.y, _fpTmpV.z, 0xffcc66);
  }

  _fpGunHitscan();
  return true;
}

function _fpClubMeleeHitCheck() {
  if (typeof camera === 'undefined' || !camera) return null;
  camera.getWorldPosition(_wpRayOrigin);
  camera.getWorldDirection(_wpRayDir);
  const reach = 3.35;
  let hits = 0;

  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || !e.body) continue;
      const bp = e.body.position;
      const dx = bp.x - _wpRayOrigin.x;
      const dy = (bp.y + 0.1) - _wpRayOrigin.y;
      const dz = bp.z - _wpRayOrigin.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > reach || d < 0.01) continue;
      const dot = (dx * _wpRayDir.x + dy * _wpRayDir.y + dz * _wpRayDir.z) / d;
      if (dot < 0.42) continue;
      _wpHitPt.set(bp.x, bp.y + 0.2, bp.z);
      if (typeof enemyPush === 'function') {
        enemyPush(e, _wpRayDir.x * 11.5, 4.2, _wpRayDir.z * 11.5, 34, _wpHitPt);
      } else if (typeof damageEnemy === 'function') {
        damageEnemy(e, 34, _wpHitPt);
      }
      if (typeof fxImpact === 'function') fxImpact(_wpHitPt.x, _wpHitPt.y, _wpHitPt.z, 15);
      if (typeof uiHitMarker === 'function') uiHitMarker(!!e.dead);
      if (typeof triggerHitStop === 'function') triggerHitStop(0.045);
      shakeCamera(0.14);
      hits++;
    }
  }

  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car || car.dead || !car.body) continue;
      const bp = car.body.position;
      const dx = bp.x - _wpRayOrigin.x, dy = bp.y - _wpRayOrigin.y, dz = bp.z - _wpRayOrigin.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > reach + 1.4 || d < 0.01) continue;
      const dot = (dx * _wpRayDir.x + dy * _wpRayDir.y + dz * _wpRayDir.z) / d;
      if (dot < 0.40) continue;
      _wpHitPt.set(bp.x, bp.y + 0.4, bp.z);
      if (typeof damageCar === 'function') damageCar(car, 22, _wpHitPt);
      if (typeof fxSparks === 'function') fxSparks(_wpHitPt.x, _wpHitPt.y, _wpHitPt.z);
      if (typeof uiHitMarker === 'function') uiHitMarker(!!car.dead);
      if (typeof triggerHitStop === 'function') triggerHitStop(0.038);
      shakeCamera(0.12);
      hits++;
    }
  }

  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    for (let i = 0; i < propBodies.length; i++) {
      const rec = propBodies[i];
      if (!rec || rec.dead || !rec.body) continue;
      const bp = rec.body.position;
      const dx = bp.x - _wpRayOrigin.x, dy = bp.y - _wpRayOrigin.y, dz = bp.z - _wpRayOrigin.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > reach + (rec.radius || 0.4) || d < 0.01) continue;
      const dot = (dx * _wpRayDir.x + dy * _wpRayDir.y + dz * _wpRayDir.z) / d;
      if (dot < 0.45) continue;
      const b = rec.body;
      if (typeof b.wakeUp === 'function') b.wakeUp();
      const imp = Math.min(18, 180 / Math.max(8, b.mass || 12));
      b.velocity.x += _wpRayDir.x * imp;
      b.velocity.y += Math.max(2.6, _wpRayDir.y * imp + 2.4);
      b.velocity.z += _wpRayDir.z * imp;
      if (typeof fxImpact === 'function') fxImpact(bp.x, bp.y, bp.z, 13);
      hits++;
    }
  }

  if (hits > 0) {
    shakeCamera(0.16);
    if (typeof audioClubHit === 'function') audioClubHit(true);
    else if (typeof audioBreak === 'function') audioBreak();
  }
  return hits;
}

function fpSwingClub() {
  if (!fpWeapon || fpWeapon.active !== 'club' || fpWeapon.swingActive) return false;
  fpWeapon.swingActive = true;
  fpWeapon.swingT = 0;
  fpWeapon.swingDur = 0.44;
  fpWeapon.swingHitDone = false;
  fpWeapon.swingDir = -fpWeapon.swingDir; // alternate slight diagonal angle
  fpWeapon.swingPhase = 'windup';
  if (typeof audioClubSwing === 'function') audioClubSwing();
  return true;
}

function _fpGunBashHitCheck() {
  if (typeof camera === 'undefined' || !camera) return 0;
  camera.getWorldPosition(_wpRayOrigin);
  camera.getWorldDirection(_wpRayDir);
  const reach = 2.65;
  let hits = 0;

  if (typeof enemies !== 'undefined' && Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || !e.body) continue;
      const bp = e.body.position;
      const dx = bp.x - _wpRayOrigin.x;
      const dy = (bp.y + 0.1) - _wpRayOrigin.y;
      const dz = bp.z - _wpRayOrigin.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > reach || d < 0.01) continue;
      const dot = (dx * _wpRayDir.x + dy * _wpRayDir.y + dz * _wpRayDir.z) / d;
      if (dot < 0.45) continue;
      _wpHitPt.set(bp.x, bp.y + 0.2, bp.z);
      if (typeof enemyPush === 'function') {
        enemyPush(e, _wpRayDir.x * 9.5, 2.8, _wpRayDir.z * 9.5, 24, _wpHitPt);
      } else if (typeof damageEnemy === 'function') {
        damageEnemy(e, 24, _wpHitPt);
      }
      e.attackCd = Math.max(e.attackCd || 0, 0.85);
      if (typeof fxImpact === 'function') fxImpact(_wpHitPt.x, _wpHitPt.y, _wpHitPt.z, 12);
      if (typeof uiHitMarker === 'function') uiHitMarker(!!e.dead);
      if (typeof triggerHitStop === 'function') triggerHitStop(0.032);
      hits++;
    }
  }

  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car || car.dead || !car.body) continue;
      const bp = car.body.position;
      const dx = bp.x - _wpRayOrigin.x, dy = bp.y - _wpRayOrigin.y, dz = bp.z - _wpRayOrigin.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > reach + 1.2 || d < 0.01) continue;
      const dot = (dx * _wpRayDir.x + dy * _wpRayDir.y + dz * _wpRayDir.z) / d;
      if (dot < 0.42) continue;
      _wpHitPt.set(bp.x, bp.y + 0.35, bp.z);
      if (typeof damageCar === 'function') damageCar(car, 12, _wpHitPt);
      if (typeof fxSparks === 'function') fxSparks(_wpHitPt.x, _wpHitPt.y, _wpHitPt.z);
      if (typeof uiHitMarker === 'function') uiHitMarker(!!car.dead);
      hits++;
    }
  }

  if (typeof propBodies !== 'undefined' && Array.isArray(propBodies)) {
    for (let i = 0; i < propBodies.length; i++) {
      const rec = propBodies[i];
      if (!rec || rec.dead || !rec.body) continue;
      const bp = rec.body.position;
      const dx = bp.x - _wpRayOrigin.x, dy = bp.y - _wpRayOrigin.y, dz = bp.z - _wpRayOrigin.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > reach + (rec.radius || 0.4) || d < 0.01) continue;
      const dot = (dx * _wpRayDir.x + dy * _wpRayDir.y + dz * _wpRayDir.z) / d;
      if (dot < 0.45) continue;
      const b = rec.body;
      if (typeof b.wakeUp === 'function') b.wakeUp();
      const imp = Math.min(14, 130 / Math.max(8, b.mass || 12));
      b.velocity.x += _wpRayDir.x * imp;
      b.velocity.y += Math.max(1.8, _wpRayDir.y * imp + 1.6);
      b.velocity.z += _wpRayDir.z * imp;
      if (typeof fxImpact === 'function') fxImpact(bp.x, bp.y, bp.z, 10);
      hits++;
    }
  }

  if (hits > 0) {
    shakeCamera(0.13);
    if (typeof audioClubHit === 'function') audioClubHit(false);
    else if (typeof audioBreak === 'function') audioBreak();
  }
  return hits;
}

function fpGunBash() {
  if (!fpWeapon || player.dead) return false;
  if (fpWeapon.active !== 'gun' || fpWeapon.equipW < 0.55 || fpWeapon.tkTuck > 0.35) return false;
  if (fpWeapon.bashCd > 0 || fpWeapon.bashActive) return false;
  fpWeapon.bashActive = true;
  fpWeapon.bashT = 0;
  fpWeapon.bashCd = 0.55;
  fpWeapon.bashHitDone = false;
  fpWeapon.bashPulse = 0;
  if (player.grounded && typeof camera !== 'undefined' && camera) {
    camera.getWorldDirection(_wpRayDir);
    const fl = Math.hypot(_wpRayDir.x, _wpRayDir.z);
    if (fl > 1e-4) {
      player.vel.x += (_wpRayDir.x / fl) * 4.2;
      player.vel.z += (_wpRayDir.z / fl) * 4.2;
    }
  }
  _fpSpr.kickV += 5.5;
  if (typeof audioClubSwing === 'function') audioClubSwing();
  return true;
}

// Smooth pulse helper: 0 -> 1 -> 0 with configurable peak position uPeak in (0, 1)
function _fpBell(u, uPeak) {
  if (u <= 0 || u >= 1) return 0;
  if (u < uPeak) {
    const k = u / uPeak;
    return k * k * (3 - 2 * k);
  }
  const k = (1 - u) / (1 - uPeak);
  return k * k * (3 - 2 * k);
}

// Evaluate additive action pose deltas for one arm (`side` = -1 left, +1 right)
const _fpActDelta = {
  px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0,
  forearmRoll: 0,
  wristX: 0, wristY: 0, wristZ: 0,
  curl: 0, splay: 0, thumbCurl: 0, thumbSpread: 0,
};

function _fpEvalActionDelta(act, side) {
  const d = _fpActDelta;
  d.px = d.py = d.pz = d.rx = d.ry = d.rz = 0;
  d.forearmRoll = 0;
  d.wristX = d.wristY = d.wristZ = 0;
  d.curl = d.splay = d.thumbCurl = d.thumbSpread = 0;
  if (!act.active || act.dur <= 0) return d;

  const u = Math.max(0, Math.min(1, act.t / act.dur));
  const s = act.strength;
  const isR = side > 0;

  if (act.name === 'grab') {
    // Snappy open-hand reach (0..0.34) -> taut claw lock pullback (0.34..1)
    const reach = u < 0.34 ? _fpBell(u / 0.34, 0.48) : 0;
    const snatch = _fpBell(u, 0.46);
    if (isR) {
      d.px = -0.030 * snatch * s;
      d.py =  0.038 * snatch * s;
      d.pz = (-0.056 * reach + 0.040 * snatch) * s;
      d.rx =  0.26 * snatch * s;
      d.ry =  0.14 * snatch * s;
      d.rz = -0.18 * snatch * s;
      d.forearmRoll = -0.14 * snatch * s;
      d.wristX = 0.32 * snatch * s;
      d.curl = (-0.26 * reach + 0.68 * snatch) * s;
      d.splay = (0.38 * reach - 0.18 * snatch) * s;
      d.thumbCurl = 0.54 * snatch * s;
    } else {
      // Responsive counter-balance lift on left hand
      d.py = 0.016 * snatch * s;
      d.pz = -0.015 * snatch * s;
      d.rx = 0.09 * snatch * s;
      d.wristX = 0.10 * snatch * s;
      d.curl = 0.18 * snatch * s;
    }
  } else if (act.name === 'push') {
    // Tight pullback coil -> explosive flat-palm thrust + full finger splay
    const coil = _fpBell(Math.min(1, u / 0.30), 0.55) * (u < 0.30 ? 1 : 0);
    const thrust = _fpBell(u, 0.27);
    const w = isR ? 1.0 : 0.48;
    d.px = -side * (0.042 * thrust - 0.012 * coil) * s * w;
    d.py = (0.055 * thrust - 0.018 * coil) * s * w;
    d.pz = (0.042 * coil - 0.155 * thrust) * s * w;
    d.rx = (0.32 * thrust - 0.14 * coil) * s * w;
    d.ry = -side * 0.18 * thrust * s * w;
    d.rz = -side * 0.22 * thrust * s * w;
    d.forearmRoll = -side * 0.12 * thrust * s * w;
    // Wrist cocks sharply dorsal so the heel of the palm strikes dead-ahead
    d.wristX = (0.74 * thrust + 0.34 * coil) * s * w;
    d.curl = (0.36 * coil - 0.54 * thrust) * s * w;
    d.splay = 0.88 * thrust * s * w;
    d.thumbCurl = -0.26 * thrust * s * w;
    d.thumbSpread = 0.48 * thrust * s * w;
  } else if (act.name === 'pull') {
    // Reach open forward -> sharp inward fist-yank toward chest
    const reach = _fpBell(Math.min(1, u / 0.36), 0.45) * (u < 0.36 ? 1 : 0);
    const yank = _fpBell(u, 0.42);
    const w = isR ? 1.0 : 0.62;
    d.px = -side * 0.032 * yank * s * w;
    d.py = 0.032 * yank * s * w;
    d.pz = (-0.095 * reach + 0.072 * yank) * s * w;
    d.rx = 0.26 * yank * s * w;
    d.rz = side * 0.28 * yank * s * w;
    d.forearmRoll = side * 0.24 * yank * s * w;
    d.wristX = (0.28 * reach - 0.34 * yank) * s * w;
    d.curl = (-0.28 * reach + 0.74 * yank) * s * w;
    d.splay = (0.45 * reach - 0.22 * yank) * s * w;
    d.thumbCurl = 0.56 * yank * s * w;
  } else if (act.name === 'throw') {
    // Whip wind-up -> crisp forward diagonal flick + fingers snap open
    const wind = _fpBell(Math.min(1, u / 0.26), 0.5) * (u < 0.26 ? 1 : 0);
    const whip = _fpBell(u, 0.29);
    const follow = _fpBell(u, 0.52);
    if (isR) {
      d.px = (0.034 * wind - 0.056 * whip) * s;
      d.py = (0.042 * wind + 0.038 * whip - 0.032 * follow) * s;
      d.pz = (0.045 * wind - 0.165 * whip) * s;
      d.rx = (0.24 * wind + 0.34 * whip - 0.16 * follow) * s;
      d.ry = (-0.18 * wind + 0.26 * whip) * s;
      d.rz = (0.20 * wind - 0.46 * whip) * s;
      d.forearmRoll = (0.16 * wind - 0.28 * whip) * s;
      // Wrist cocks on wind-up, then whips downward/forward on release
      d.wristX = (0.34 * wind - 0.60 * whip) * s;
      d.wristZ = -0.24 * whip * s;
      d.curl = (0.54 * wind - 0.46 * whip) * s;
      d.splay = 0.72 * whip * s;
      d.thumbCurl = (0.36 * wind - 0.24 * whip) * s;
      d.thumbSpread = 0.34 * whip * s;
    } else {
      // Subtle counter-twist on left arm for athletic whip feel
      d.px = -0.018 * whip * s;
      d.pz = 0.028 * whip * s;
      d.rx = -0.10 * whip * s;
      d.rz = 0.12 * whip * s;
      d.wristX = -0.08 * whip * s;
    }
  } else if (act.name === 'heavy_grab') {
    // Two-handed seismic clamp: both arms reach wide then wrench inward & heave back
    const reach = _fpBell(Math.min(1, u / 0.34), 0.45) * (u < 0.34 ? 1 : 0);
    const clamp = _fpBell(u, 0.46);
    d.px = side * (0.042 * reach - 0.052 * clamp) * s;
    d.py = (0.048 * reach - 0.032 * clamp) * s;
    d.pz = (-0.095 * reach + 0.058 * clamp) * s;
    d.rx = (0.32 * reach + 0.22 * clamp) * s;
    d.ry = -side * (-0.14 * reach + 0.32 * clamp) * s;
    d.rz = side * (0.24 * reach - 0.42 * clamp) * s;
    d.forearmRoll = -side * 0.22 * clamp * s;
    d.wristX = (0.42 * reach + 0.24 * clamp) * s;
    d.wristY = -side * 0.18 * clamp * s;
    d.curl = (-0.30 * reach + 0.80 * clamp) * s;
    d.splay = (0.54 * reach - 0.22 * clamp) * s;
    d.thumbCurl = 0.66 * clamp * s;
  } else if (act.name === 'heavy_throw') {
    // Heavy two-handed coil -> explosive twin-palm catapult heave -> wide splay & recoil
    const coil = _fpBell(Math.min(1, u / 0.28), 0.55) * (u < 0.28 ? 1 : 0);
    const heave = _fpBell(u, 0.33);
    const follow = _fpBell(u, 0.60);
    d.px = side * (0.045 * coil - 0.038 * heave + 0.048 * follow) * s;
    d.py = (-0.052 * coil + 0.088 * heave - 0.025 * follow) * s;
    d.pz = (0.078 * coil - 0.205 * heave) * s;
    d.rx = (-0.22 * coil + 0.54 * heave - 0.12 * follow) * s;
    d.ry = -side * (0.22 * coil - 0.16 * heave - 0.22 * follow) * s;
    d.rz = side * (-0.34 * coil + 0.28 * heave + 0.24 * follow) * s;
    d.forearmRoll = side * (-0.20 * coil + 0.26 * heave) * s;
    // Wrists draw tight on coil, snap flat-forward on heave, then flick through
    d.wristX = (-0.26 * coil + 0.66 * heave - 0.38 * follow) * s;
    d.wristZ = -side * 0.22 * heave * s;
    d.curl = (0.66 * coil - 0.58 * heave) * s;
    d.splay = (-0.18 * coil + 0.98 * heave) * s;
    d.thumbCurl = (0.50 * coil - 0.36 * heave) * s;
    d.thumbSpread = 0.56 * heave * s;
  } else if (act.name === 'gravel_flick') {
    // Crisp, agile pebble-snap flick on the right hand
    const snap = _fpBell(u, 0.30);
    if (isR) {
      d.px = -0.026 * snap * s;
      d.py =  0.030 * snap * s;
      d.pz = -0.095 * snap * s;
      d.rx =  0.22 * snap * s;
      d.ry =  0.14 * snap * s;
      d.rz = -0.26 * snap * s;
      d.forearmRoll = -0.18 * snap * s;
      d.wristX = -0.44 * snap * s;
      d.curl = -0.34 * snap * s;
      d.splay = 0.56 * snap * s;
      d.thumbCurl = -0.20 * snap * s;
      d.thumbSpread = 0.28 * snap * s;
    } else {
      d.pz = 0.014 * snap * s;
    }
  } else if (act.name === 'gravel_reload') {
    // Lower TK hand palm-down to gather rising gravel chips, cup palm as chips swirl in, then lift ready
    const lower = u < 0.68 ? _fpBell(u / 0.68, 0.45) : 0;
    const gather = _fpBell(u, 0.54);
    const lift = u > 0.58 ? _fpBell((u - 0.58) / 0.42, 0.42) : 0;
    if (isR) {
      d.px = (-0.018 * gather - 0.028 * lift) * s;
      d.py = (-0.115 * lower + 0.056 * lift) * s;
      d.pz = (-0.068 * lower + 0.022 * lift) * s;
      d.rx = (-0.42 * lower + 0.28 * lift) * s;
      d.ry = (0.12 * gather) * s;
      d.rz = (0.34 * lower - 0.16 * lift) * s;
      d.forearmRoll = (0.38 * lower - 0.24 * lift) * s;
      d.wristX = (0.48 * lower - 0.18 * lift) * s;
      d.curl = (-0.28 * lower + 0.62 * lift) * s;
      d.splay = (0.64 * lower - 0.20 * lift) * s;
      d.thumbCurl = (-0.16 * lower + 0.44 * lift) * s;
      d.thumbSpread = 0.34 * lower * s;
    } else {
      // Subtle grounding dip on left hand while gathering
      d.py = -0.024 * gather * s;
      d.rx = -0.08 * gather * s;
    }
  } else if (act.name === 'debris_ball_release') {
    // Calm, deliberate forward pointing flick toward the reticle from the raised index-finger hold
    const poise = u < 0.24 ? _fpBell(u / 0.24, 0.50) : 0;
    const flick = _fpBell(u, 0.36);
    const settle = _fpBell(u, 0.70);
    if (isR) {
      d.px = (-0.036 * flick - 0.012 * settle) * s;
      d.py = (0.092 * poise + 0.028 * flick - 0.048 * settle) * s;
      d.pz = (-0.045 * poise - 0.135 * flick - 0.030 * settle) * s;
      d.rx = (0.28 * poise - 0.42 * flick - 0.16 * settle) * s;
      d.ry = (0.14 * flick) * s;
      d.rz = (-0.18 * flick) * s;
      d.forearmRoll = (-0.14 * flick) * s;
      d.wristX = (0.18 * poise - 0.56 * flick) * s;
      d.wristZ = (-0.08 * flick) * s;
    } else {
      d.pz = 0.016 * flick * s;
    }
  }
  return d;
}

// Commit validated procedural bone rotations onto the named Skeleton bones
// (never writes NaN/Infinity/non-positive scale).
function _fpApplyArmRig(arm, tremor, time, pointW) {
  const p = arm.pose;
  const s = arm.side;
  const t = Number.isFinite(time) ? time : 0;
  const safe = (v, fb) => (Number.isFinite(v) ? v : fb);

  const px = safe(p.px, arm._lastValidPos.x);
  const py = safe(p.py, arm._lastValidPos.y);
  // Keep arm root cleanly behind camera near-plane clip boundary
  const pz = Math.min(REBEL_HAND_CFG.nearSafeZ, safe(p.pz, arm._lastValidPos.z));
  arm._lastValidPos.set(px, py, pz);

  arm.shoulder.position.set(px, py, pz);
  arm.shoulder.rotation.set(
    safe(p.rx, 0),
    safe(p.ry, 0),
    safe(p.rz, 0)
  );
  arm.shoulder.scale.set(1, 1, 1);

  // Subtle organic forearm pronation/supination on the root forearm bone
  arm.forearmBone.rotation.set(
    0,
    0,
    safe(p.forearmRoll, 0) + Math.sin(t * 1.45 + s * 0.9) * 0.018
  );

  // Named wrist bone (wrist_L / wrist_R): flexion/extension + radial/ulnar deviation + breathing sway
  const wristBreathX = Math.sin(t * 1.85 + s * 0.6) * 0.026;
  const wristBreathZ = Math.cos(t * 1.35 + s * 1.1) * 0.018;
  arm.wristBone.rotation.set(
    safe(p.wristX, 0) + wristBreathX,
    safe(p.wristY, 0),
    safe(p.wristZ, 0) + wristBreathZ
  );

  // Named finger bones (index/middle/ring/pinky MCP, PIP, DIP): natural cascade + living micro-ripple
  const curl = Math.max(-0.26, Math.min(1.18, safe(p.curl, 0.28)));
  const splay = Math.max(-0.12, Math.min(1.18, safe(p.splay, 0.14)));
  const wpGunW = (s > 0 && fpWeapon && fpWeapon.active === 'gun')
    ? Math.max(0, Math.min(1, fpWeapon.equipW * (1 - fpWeapon.tkTuck))) : 0;
  const ptW = (s > 0 && Number.isFinite(pointW)) ? Math.max(0, Math.min(1, pointW)) : 0;
  for (let i = 0; i < arm.fingers.length; i++) {
    const f = arm.fingers[i];
    const sp = f.spec;
    // Slight organic finger cascade (pinky curls slightly deeper than index) + living idle breath
    const cascade = (i - 1.2) * 0.085;
    const microIdle = Math.sin(t * 2.05 + i * 0.62 + s * 0.7) * 0.028;
    let c = Math.max(-0.24, Math.min(1.26, curl + cascade + microIdle + tremor * (i % 2 ? 1 : -1) * 4));
    // Index finger extends slightly onto pistol trigger and pulls back cleanly on shot
    if (i === 0 && wpGunW > 0.01) {
      const trigCurl = 0.34 + (fpWeapon.triggerPull || 0) * 0.44;
      c = c * (1 - wpGunW) + trigCurl * wpGunW;
    }
    // Single raised index finger pose for Slot [3] Debris Ball charge & calm pointing release
    if (ptW > 0.005) {
      const ptTarget = (i === 0) ? -0.14 : (1.06 + (i - 1) * 0.05);
      c = c * (1 - ptW) + ptTarget * ptW;
    }
    // Negative X rotation curls finger bones cleanly toward palm (-Y)
    f.mcp.rotation.x = -c * 0.88;
    f.mcp.rotation.y = -s * (sp.splay * (0.62 + splay * 1.48)) * (1 - ptW * 0.78);
    f.mcp.rotation.z = 0;
    f.pip.rotation.x = -Math.max(-0.14, c * 1.08);
    f.dip.rotation.x = -Math.max(-0.08, c * 0.76);
  }

  // Named opposable thumb bones (thumb_cmc, thumb_mcp, thumb_ip)
  // Apply opposition & spread relative to thumb_cmc's bind orientation
  let tCurl = Math.max(-0.22, Math.min(1.12, safe(p.thumbCurl, 0.26)));
  let tSpread = Math.max(0.05, Math.min(1.15, safe(p.thumbSpread, 0.34)));
  if (ptW > 0.005) {
    tCurl = tCurl * (1 - ptW) + 0.74 * ptW;
    tSpread = tSpread * (1 - ptW) + 0.22 * ptW;
  }
  const tMicro = Math.sin(t * 1.65 + s * 1.4) * 0.022;
  const br = arm.thumb.cmc.userData.bindRot;
  arm.thumb.cmc.rotation.set(
    br[0] - (tCurl - 0.26) * 0.24 + tMicro,
    br[1] + s * ((tSpread - 0.34) * 0.36 - (tCurl - 0.26) * 0.22),
    br[2] + s * ((tCurl - 0.26) * 0.26)
  );
  arm.thumb.mcp.rotation.set(-(tCurl + tMicro) * 0.62, 0, 0);
  arm.thumb.ip.rotation.set(-(tCurl + tMicro) * 0.78, 0, 0);
}

// Frame-rate independent exponential damping
function _fpDamp(cur, tgt, lambda, dt) {
  return cur + (tgt - cur) * (1 - Math.exp(-lambda * dt));
}

// Returns world position of the left (-1) or right (+1) rebel palm marker
function getFpPalmWorldPos(side, out) {
  const dst = out || new THREE.Vector3();
  if (!fpHands) {
    camera.getWorldPosition(dst);
    return dst;
  }
  const arm = side < 0 ? fpHands.left : fpHands.right;
  arm.palmMarker.getWorldPosition(dst);
  return dst;
}

// Pre-allocated scratch payload passed to HandPoses.update() (zero per-frame GC)
const _hpState = {
  left: null, right: null, time: 0,
  activeSlot: 0, gravelVariant: 'scatter', shieldState: 'idle',
  debrisBallRatio: 0, massPinPulse: 0,
  tkHolding: false, grabState: 'idle', heldMassRatio: 0, tkCharge01: 0,
  weaponPoseW: 0, weaponActive: 'none',
  gunTriggerPull: 0, gunFireRec: 0, gunFirePitch: 0, gunBashPulse: 0,
  swing: 0, idleSway: 0, sprint: 0, hover: 0,
  actionActive: false, actionName: 'idle', actionU: 0, actionStrength: 1,
};

function fpUpdateRebelHands(dt, swing, sprintK, idleSway, time) {
  if (!fpHands) return;
  const h = Math.min(Math.max(dt || 0.016, 0.001), 0.05);
  const act = fpHands.action;
  const bl = fpHands.blend;
  const cfg = REBEL_HAND_CFG;

  // Advance one-shot action envelope
  if (act.active) {
    act.t += h;
    if (act.t >= act.dur) {
      act.active = false;
      act.name = 'idle';
      act.t = 0;
    }
  }

  // Snappy 2nd-order springs (higher stiffness than troop rigs -> agile feel)
  _fpSpr.kickV += (-484 * _fpSpr.kick - 34.3 * _fpSpr.kickV) * h;
  _fpSpr.kick = Math.max(-0.42, Math.min(0.75, _fpSpr.kick + _fpSpr.kickV * h));
  _fpSpr.pitchV += (-400 * _fpSpr.pitch - 30.4 * _fpSpr.pitchV) * h;
  _fpSpr.pitch = Math.max(-0.45, Math.min(0.55, _fpSpr.pitch + _fpSpr.pitchV * h));
  _fpSpr.dipV += (-324 * _fpSpr.dip - 29.5 * _fpSpr.dipV) * h;
  _fpSpr.dip = Math.max(-0.12, Math.min(0.24, _fpSpr.dip + _fpSpr.dipV * h));

  // Inertial mouse-look sway (fast snappy tracking, minimal mushiness)
  if (_fpSpr.lastYaw === null) { _fpSpr.lastYaw = player.yaw; _fpSpr.lastPitch = player.pitch; }
  let dYaw = player.yaw - _fpSpr.lastYaw;
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;
  const dPitch = player.pitch - _fpSpr.lastPitch;
  _fpSpr.lastYaw = player.yaw; _fpSpr.lastPitch = player.pitch;
  const swayRate = 16;
  _fpSpr.swayX = _fpDamp(_fpSpr.swayX, Math.max(-0.045, Math.min(0.045, -dYaw * 0.30)), swayRate, h);
  _fpSpr.swayY = _fpDamp(_fpSpr.swayY, Math.max(-0.036, Math.min(0.036, -dPitch * 0.24)), swayRate, h);
  _fpSpr.swayRoll = _fpDamp(_fpSpr.swayRoll, Math.max(-0.09, Math.min(0.09, -dYaw * 0.55)), 14, h);

  // Inspect live TK state (read-only — never mutates TK physics or tether bindings)
  const hasTk = typeof tk !== 'undefined' && !!tk;
  const held = hasTk ? tk.held : null;
  const pullMode = !!(hasTk && tk.pullMode);
  const heavyMode = !!(hasTk && tk.heavyGrab);
  const heldMass = (held && (held.mass || (held.rec && held.rec.mass))) ? (held.mass || held.rec.mass) : 0;
  const isHeavyHold = !!(held && (
    held.kind === 'struct_root' ||
    held.kind === 'heavy_group' ||
    held.heavyPull ||
    (held.cluster && held.cluster.blocks && held.cluster.blocks.length > 1) ||
    heldMass >= 250
  ));
  const isTetherArmed = !!(hasTk && tk.tetherSrc && !held);
  const massTension = held ? Math.min(1, Math.log10(1 + Math.max(0, heldMass)) / 3.1) : 0;
  const dbCharging = typeof isDebrisBallCharging === 'function' && isDebrisBallCharging();
  const dbState = (dbCharging && typeof getDebrisBallState === 'function') ? getDebrisBallState() : null;
  const dbFrac = dbState ? Math.max(0, Math.min(1, dbState.chargeFrac || 0)) : 0;

  // Smooth continuous blend weights
  bl.holdR = _fpDamp(bl.holdR, (held || isTetherArmed) ? 1 : 0, 15, h);
  bl.holdL = _fpDamp(bl.holdL, isHeavyHold ? 1 : (held && (pullMode || massTension > 0.42)) ? 0.55 : (isTetherArmed ? 0.25 : 0), 13, h);
  bl.heavyHold = _fpDamp(bl.heavyHold, isHeavyHold ? 1 : 0, 11, h);
  bl.heavyReady = _fpDamp(bl.heavyReady, (heavyMode && !held) ? 1 : 0, 11, h);
  bl.debrisBall = _fpDamp(bl.debrisBall || 0, dbCharging ? 1 : 0, 14, h);
  bl.pullMode = _fpDamp(bl.pullMode, pullMode ? 1 : 0, 12, h);
  bl.sprint = _fpDamp(bl.sprint, (held || dbCharging ? 0.25 : 1) * sprintK, 12, h);
  bl.hover = _fpDamp(bl.hover, player.hover ? 1 : 0, 8, h);
  bl.air = _fpDamp(bl.air, (!player.grounded && !player.hover) ? 1 : 0, 9, h);
  bl.glowPulse = Math.max(0, bl.glowPulse - h * 3.4);

  // Subtle multi-harmonic exertion tremor proportional to held weight / ball charge
  const tSec = time || 0;
  const dbTremor = bl.debrisBall > 0.02
    ? (0.0010 + dbFrac * 0.0028) * (Math.sin(tSec * 27) + 0.45 * Math.sin(tSec * 43))
    : 0;
  const tremorBase = isHeavyHold
    ? (0.0042 + massTension * 0.0030) * (Math.sin(tSec * 33) + 0.5 * Math.sin(tSec * 51))
    : (held ? massTension * 0.0024 * Math.sin(tSec * 29) : dbTremor);
  const breath = Math.sin(tSec * 2.1) * 0.0034;

  // FOV-compensated camera attachment framing (keeps hands consistent during hover/fovKick)
  const fovDeg = (typeof camera !== 'undefined' && camera && Number.isFinite(camera.fov)) ? camera.fov : cfg.baseFOV;
  const fovRatio = Math.tan(THREE.MathUtils.degToRad(cfg.baseFOV * 0.5)) /
                   Math.max(0.15, Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5)));
  const fovZShift = (1 - Math.max(0.84, Math.min(1.08, fovRatio))) * 0.14;

  // Mount-level camera inertia + bob + landing suspension
  const bobX = Math.cos(player.bobT * 1.0) * 0.0065 * Math.abs(swing);
  const bobY = Math.abs(swing) * 0.0085;
  fpHands.mount.position.set(
    _fpSpr.swayX * 0.55 + bobX,
    _fpSpr.swayY * 0.50 + breath - bobY - _fpSpr.dip * 0.16 - bl.sprint * 0.022 + bl.air * 0.012,
    fovZShift
  );
  fpHands.mount.rotation.set(
    _fpSpr.swayY * 0.45 - _fpSpr.dip * 0.18 + bl.air * 0.04,
    _fpSpr.swayX * 0.55,
    _fpSpr.swayRoll * 0.75 + swing * 0.016
  );

  // Action root carries global stance recoil
  fpHands.actionRoot.position.set(
    tremorBase * 0.65,
    -_fpSpr.dip * 0.04 + bl.hover * Math.sin(tSec * 3.4) * 0.006,
    -_fpSpr.kick * 0.042
  );
  fpHands.actionRoot.rotation.set(
    _fpSpr.pitch * 0.09,
    0,
    0
  );

  // ---- Update weapon controller state machine (equip/holster, TK auto-tuck, recoil, slide, melee arc) ----
  const wp = fpWeapon;
  let wpPoseW = 0;
  let wpArmDelta = null;
  if (wp) {
    if (wp.fireCd > 0) wp.fireCd = Math.max(0, wp.fireCd - h);
    if (wp.bashCd > 0) wp.bashCd = Math.max(0, wp.bashCd - h);
    if (wp.triggerPull > 0) wp.triggerPull = Math.max(0, wp.triggerPull - h * 9.5);

    // 1) Equip / holster transition state machine
    if (wp.transition === 'holstering') {
      wp.transT += h;
      const u = Math.min(1, wp.transT / Math.max(0.01, wp.transDur));
      wp.equipW = Math.max(0, 1 - u * u * (3 - 2 * u));
      if (u >= 1) {
        if (wp.desired !== 'none') {
          wp.active = wp.desired;
          wp.transition = 'drawing';
          wp.transT = 0;
          wp.transDur = 0.25;
        } else {
          wp.active = 'none';
          wp.transition = 'idle';
          wp.equipW = 0;
        }
      }
    } else if (wp.transition === 'drawing') {
      wp.transT += h;
      const u = Math.min(1, wp.transT / Math.max(0.01, wp.transDur));
      // Smooth ease-out with subtle tactile settle
      wp.equipW = u * u * (3 - 2 * u);
      if (u >= 1) {
        wp.equipW = 1;
        wp.transition = 'idle';
      }
    } else {
      wp.equipW = wp.active !== 'none' ? 1 : 0;
    }

    // 2) Automatic weapon tucking/holstering during any TK ability or sustained hold
    const tkBusy = !!(act.active || held || isTetherArmed || heavyMode || dbCharging);
    if (tkBusy && wp.desired !== 'none') {
      wp.tkTuckHoldT = Math.max(wp.tkTuckHoldT, 0.22);
    } else if (wp.tkTuckHoldT > 0) {
      wp.tkTuckHoldT = Math.max(0, wp.tkTuckHoldT - h);
    }
    const tuckTarget = (tkBusy || wp.tkTuckHoldT > 0) ? 1 : 0;
    wp.tkTuck = _fpDamp(wp.tkTuck, tuckTarget, tuckTarget > 0.5 ? 26 : 11, h);
    if (wp.tkTuck < 0.002) wp.tkTuck = 0;
    if (wp.tkTuck > 0.998) wp.tkTuck = 1;

    // 3) Gun 2nd-order recoil spring + reciprocating slide blowback + muzzle flash decay
    wp.fireRecV += (-520 * wp.fireRec - 34 * wp.fireRecV) * h;
    wp.fireRec = Math.max(-0.08, Math.min(1.4, wp.fireRec + wp.fireRecV * h));
    wp.firePitchV += (-420 * wp.firePitch - 30 * wp.firePitchV) * h;
    wp.firePitch = Math.max(-0.12, Math.min(1.4, wp.firePitch + wp.firePitchV * h));
    wp.fireRoll = _fpDamp(wp.fireRoll, 0, 18, h);

    let slideOffsetZ = 0;
    if (wp.slideActive) {
      wp.slideT += h;
      const su = Math.min(1, wp.slideT / wp.slideDur);
      if (su < 0.26) {
        // Fast explosive blowback rearward
        const k = su / 0.26;
        slideOffsetZ = 0.036 * (1 - (1 - k) * (1 - k));
      } else {
        // Crisp recoil-spring slam forward into battery
        const k = (su - 0.26) / 0.74;
        slideOffsetZ = 0.036 * Math.pow(1 - k, 1.65);
      }
      if (su >= 1) {
        wp.slideActive = false;
        wp.slideT = 0;
        slideOffsetZ = 0;
      }
    }
    if (wp.gun && wp.gun.slide) {
      wp.gun.slide.position.z = wp.gun.slideRestZ + slideOffsetZ;
    }
    if (wp.gun && wp.gun.trigger) {
      wp.gun.trigger.rotation.x = wp.triggerPull * 0.38;
    }

    // Muzzle flash burst & light decay (keep scale strictly positive)
    if (wp.muzzleT > 0) {
      wp.muzzleT = Math.max(0, wp.muzzleT - h);
      const frac = wp.muzzleT / wp.muzzleDur;
      if (wp.gun.muzzleFlash) {
        wp.gun.muzzleFlash.visible = frac > 0.02;
        const sc = Math.max(0.08, 0.45 + frac * 0.85);
        wp.gun.muzzleFlash.scale.set(sc, sc, sc);
      }
      if (wp.gun.muzzleLight) wp.gun.muzzleLight.intensity = 4.6 * frac * frac;
    } else {
      if (wp.gun && wp.gun.muzzleFlash) wp.gun.muzzleFlash.visible = false;
      if (wp.gun && wp.gun.muzzleLight) wp.gun.muzzleLight.intensity = 0;
    }

    // 4) Club 3-phase melee swing arc: wind-up -> strike slash -> follow-through & settle
    let swWind = 0, swSlash = 0, swFollow = 0;
    if (wp.swingActive) {
      wp.swingT += h;
      const u = Math.min(1, wp.swingT / wp.swingDur);
      if (u < 0.30) {
        wp.swingPhase = 'windup';
        const k = u / 0.30;
        swWind = k * k * (3 - 2 * k);
      } else if (u < 0.58) {
        wp.swingPhase = 'strike';
        const k = (u - 0.30) / 0.28;
        const sCurve = k * k * (3 - 2 * k);
        swWind = 1 - sCurve;
        swSlash = sCurve;
        if (!wp.swingHitDone && u >= 0.40) {
          wp.swingHitDone = true;
          _fpClubMeleeHitCheck();
        }
      } else {
        wp.swingPhase = 'followthrough';
        const k = (u - 0.58) / 0.42;
        const ease = 1 - k * k * (3 - 2 * k);
        swSlash = ease;
        swFollow = Math.sin(k * Math.PI);
      }
      if (u >= 1) {
        wp.swingActive = false;
        wp.swingT = 0;
        wp.swingPhase = 'idle';
      }
    }

    // 4b) Sidearm close-range bash envelope ([V] while holding gun)
    let bashP = 0;
    if (wp.bashActive) {
      wp.bashT += h;
      const bu = Math.min(1, wp.bashT / Math.max(0.05, wp.bashDur));
      bashP = _fpBell(bu, 0.36);
      if (!wp.bashHitDone && bu >= 0.32) {
        wp.bashHitDone = true;
        _fpGunBashHitCheck();
      }
      if (bu >= 1) {
        wp.bashActive = false;
        wp.bashT = 0;
        bashP = 0;
      }
    }
    wp.bashPulse = bashP;

    // 5) Compute effective weapon pose blend & apply local weaponGripPivot transform
    wpPoseW = wp.equipW * (1 - wp.tkTuck);
    bl.weaponPose = wpPoseW;

    const showVis = wp.active !== 'none' && wpPoseW > 0.08;
    if (wp.gun && wp.gun.root) wp.gun.root.visible = showVis && wp.active === 'gun';
    if (wp.club && wp.club.root) wp.club.root.visible = false;
    if (typeof Sledgehammer !== 'undefined' && typeof Sledgehammer.update === 'function') {
      Sledgehammer.update(h, tSec, (showVis && wp.active === 'sledge') ? wpPoseW : 0);
    }

    const stowAmt = 1 - wpPoseW;
    const gunRecZ = wp.active === 'gun' ? wp.fireRec * 0.028 : 0;
    const gunRecX = wp.active === 'gun' ? wp.firePitch * 0.24 : 0;
    const gunRecRoll = wp.active === 'gun' ? wp.fireRoll : 0;
    const bashPitch = wp.active === 'gun' ? (-bashP * 0.48) : 0;
    const bashYaw = wp.active === 'gun' ? (bashP * 0.55) : 0;
    const bashRoll = wp.active === 'gun' ? (bashP * 0.38) : 0;

    // Weapon grip pivot rides directly on wrist_R; scale stays strictly positive
    const pvScale = Math.max(0.05, 0.22 + wpPoseW * 0.78);
    wp.pivot.position.set(
      -0.004 + stowAmt * 0.018 - bashP * 0.032,
      -0.022 - stowAmt * 0.032 + bashP * 0.014,
      -cfg.palmL * 0.54 + gunRecZ + stowAmt * 0.045 - bashP * 0.065
    );
    wp.pivot.rotation.set(
      gunRecX + bashPitch - stowAmt * 0.65,
      bashYaw,
      Math.PI * 0.5 + gunRecRoll + bashRoll
    );
    wp.pivot.scale.set(pvScale, pvScale, pvScale);

    // Prepare right-arm & finger pose targets when holding gun or club
    if (wpPoseW > 0.001 && wp.active !== 'none') {
      const stowDip = (1 - wp.equipW);
      if (wp.active === 'gun') {
        wpArmDelta = {
          px: -0.056 + bl.sprint * 0.018 - bashP * 0.088,
          py:  0.058 - stowDip * 0.16 - bl.sprint * 0.028 + wp.firePitch * 0.018 + bashP * 0.026,
          pz: -0.032 + wp.fireRec * 0.036 + stowDip * 0.04 - bashP * 0.115,
          rx:  0.14 - stowDip * 0.55 - bl.sprint * 0.18 + wp.firePitch * 0.20 - bashP * 0.18,
          ry:  0.16 + bl.sprint * 0.26 + bashP * 0.44,
          rz: -1.16 + bl.sprint * 0.16 - bashP * 0.34,
          forearmRoll: -0.22 - bashP * 0.30,
          wristX: 0.04 + wp.firePitch * 0.18 - stowDip * 0.35 - bashP * 0.34,
          wristY: -0.06 + bashP * 0.26,
          wristZ: -0.05 - bashP * 0.18,
          curl: 0.88 + bashP * 0.08,
          splay: -0.06,
          thumbCurl: 0.56 + bashP * 0.16,
          thumbSpread: 0.22,
        };
      } else if (wp.active === 'club') {
        const sd = wp.swingDir || 1;
        wpArmDelta = {
          px: -0.020 + swWind * 0.095 - swSlash * 0.165 - swFollow * 0.045,
          py:  0.034 - stowDip * 0.17 + swWind * 0.125 - swSlash * 0.055 - swFollow * 0.050 - bl.sprint * 0.022,
          pz: -0.020 + swWind * 0.045 - swSlash * 0.120 + stowDip * 0.04,
          rx:  0.10 - stowDip * 0.55 + swWind * 0.44 - swSlash * 0.32 - swFollow * 0.18 - bl.sprint * 0.14,
          ry:  0.08 - swWind * 0.34 + swSlash * 0.64 * (0.85 + 0.15 * sd) + swFollow * 0.22,
          rz: -1.04 + swWind * 0.42 - swSlash * 0.62 - swFollow * 0.20,
          forearmRoll: -0.18 + swWind * 0.36 - swSlash * 0.58,
          wristX: 0.12 + swWind * 0.48 - swSlash * 0.72 - swFollow * 0.18 - stowDip * 0.35,
          wristY: -0.05 - swWind * 0.18 + swSlash * 0.36,
          wristZ: 0.08 + swWind * 0.22 - swSlash * 0.44,
          curl: 0.96,
          splay: -0.08,
          thumbCurl: 0.78,
          thumbSpread: 0.16,
        };
      }
    }
  }

  // Delegate articulated per-finger pose blending to HandPoses when loaded
  if (typeof HandPoses !== 'undefined' && HandPoses && typeof HandPoses.update === 'function') {
    const tks = (typeof window !== 'undefined' && window.TK_STATE) ? window.TK_STATE : null;
    _hpState.left = fpHands.left;
    _hpState.right = fpHands.right;
    _hpState.time = Number.isFinite(time) ? time : 0;
    _hpState.activeSlot = tks ? tks.activeSlot : 0;
    _hpState.gravelVariant = tks ? tks.gravelVariant : 'scatter';
    _hpState.shieldState = tks ? tks.shieldState : 'idle';
    _hpState.debrisBallRatio = tks ? tks.debrisBallRatio : dbFrac;
    _hpState.massPinPulse = tks ? tks.massPinPulse : 0;
    _hpState.tkHolding = tks ? tks.tkHolding : !!held;
    _hpState.grabState = tks ? tks.grabState : 'idle';
    _hpState.heldMassRatio = massTension;
    _hpState.tkCharge01 = tks ? tks.tkCharge01 : 0;
    _hpState.weaponPoseW = wpPoseW;
    _hpState.weaponActive = wp ? wp.active : 'none';
    _hpState.gunTriggerPull = wp ? (wp.triggerPull || 0) : 0;
    _hpState.gunFireRec = wp ? (wp.fireRec || 0) : 0;
    _hpState.gunFirePitch = wp ? (wp.firePitch || 0) : 0;
    _hpState.gunBashPulse = wp ? (wp.bashPulse || 0) : 0;
    _hpState.sledge = (typeof Sledgehammer !== 'undefined' && typeof Sledgehammer.getPoseState === 'function')
      ? Sledgehammer.getPoseState() : null;
    _hpState.swing = swing || 0;
    _hpState.idleSway = idleSway || 0;
    _hpState.sprint = bl.sprint || 0;
    _hpState.hover = bl.hover || 0;
    _hpState.actionActive = !!act.active;
    _hpState.actionName = act.active ? act.name : 'idle';
    _hpState.actionU = (act.active && act.dur > 0) ? (act.t / act.dur) : 0;
    _hpState.actionStrength = act.strength || 1;
    HandPoses.update(h, _hpState);

    const hm = fpHands.mats;
    const heavyGlow = Math.max(bl.heavyHold, bl.heavyReady * 0.55, bl.debrisBall * (0.55 + dbFrac * 0.65),
      _hpState.tkCharge01 * 0.9, _hpState.massPinPulse * 0.9);
    const targetEmissive = 0.04 + bl.holdR * 0.55 + heavyGlow * 0.50 + bl.glowPulse * 0.65;
    if (hm && hm.hand) {
      hm.hand.emissiveIntensity = _fpDamp(hm.hand.emissiveIntensity, targetEmissive, 14, h);
      if (bl.debrisBall > 0.35) hm.hand.emissive.setHex(dbState && dbState.mod === 'heavy' ? 0x6cd8ff : 0xf2b562);
      else if (pullMode) hm.hand.emissive.setHex(0x8a4dff);
      else hm.hand.emissive.setHex(0x1fb6d4);
    }
    return;
  }

  // Drive both organic SkinnedMesh skeletons (legacy fallback)
  const arms = [fpHands.left, fpHands.right];

  for (let i = 0; i < 2; i++) {
    const arm = arms[i];
    const s = arm.side;
    const isR = s > 0;
    const restP = isR ? cfg.restPosR : cfg.restPosL;
    const restR = isR ? cfg.restRotR : cfg.restRotL;
    const holdW = isR ? bl.holdR : bl.holdL;
    const hHold = bl.heavyHold;
    const hReady = bl.heavyReady;

    // Base resting targets + locomotion + idle sway
    let tx = restP[0];
    let ty = restP[1] + (isR ? -swing : swing) * 0.010 + (isR ? idleSway : -idleSway) * 0.65;
    let tz = restP[2] - bl.sprint * 0.018;
    let trx = restR[0] + (isR ? swing : -swing) * 0.045 - bl.sprint * 0.14;
    let tryY = restR[1] - s * bl.sprint * 0.08;
    let trz = restR[2] - s * swing * 0.035;
    let tForeRoll = 0;
    let twx = 0.08;
    let twy = 0;
    let twz = 0;
    let tCurl = 0.28 + bl.sprint * 0.24;
    let tSplay = 0.14 - bl.sprint * 0.06;
    let tThumbCurl = 0.26 + bl.sprint * 0.18;
    let tThumbSpread = 0.34;

    // Right hand weapon stance + grip + firing recoil + melee swing arc (automatically yields during TK tuck)
    if (isR && wpArmDelta && wpPoseW > 0.001) {
      const kw = wpPoseW;
      tx += wpArmDelta.px * kw;
      ty += wpArmDelta.py * kw;
      tz += wpArmDelta.pz * kw;
      trx += wpArmDelta.rx * kw;
      tryY += wpArmDelta.ry * kw;
      trz += wpArmDelta.rz * kw;
      tForeRoll += wpArmDelta.forearmRoll * kw;
      twx = twx * (1 - kw) + wpArmDelta.wristX * kw;
      twy = twy * (1 - kw) + wpArmDelta.wristY * kw;
      twz = twz * (1 - kw) + wpArmDelta.wristZ * kw;
      tCurl = tCurl * (1 - kw) + wpArmDelta.curl * kw;
      tSplay = tSplay * (1 - kw) + wpArmDelta.splay * kw;
      tThumbCurl = tThumbCurl * (1 - kw) + wpArmDelta.thumbCurl * kw;
      tThumbSpread = tThumbSpread * (1 - kw) + wpArmDelta.thumbSpread * kw;
    } else if (!isR && wpPoseW > 0.001 && wp && wp.active === 'gun') {
      // Subtle counter-balance drop on left hand when aiming one-handed sidearm
      ty -= 0.022 * wpPoseW;
      tz += 0.014 * wpPoseW;
    }

    // Hover pose: palms spread slightly outward/downward as psionic thrusters
    if (bl.hover > 0.001) {
      tx += s * 0.028 * bl.hover;
      ty -= 0.014 * bl.hover;
      tz -= 0.020 * bl.hover;
      trx -= 0.14 * bl.hover;
      trz += s * 0.24 * bl.hover;
      twx += 0.26 * bl.hover;
      tCurl -= 0.16 * bl.hover;
      tSplay += 0.34 * bl.hover;
    }

    // Heavy Grab mode armed stance (R toggle) — both hands raised & poised
    if (hReady > 0.001) {
      tx -= s * 0.024 * hReady;
      ty += 0.048 * hReady;
      tz -= 0.036 * hReady;
      trx += 0.24 * hReady;
      tryY += s * 0.12 * hReady;
      trz -= s * 0.18 * hReady;
      twx += 0.18 * hReady;
      tCurl += 0.22 * hReady;
      tSplay += 0.18 * hReady;
    }

    // Standard single-hand hold (right primary, left subtle support on medium mass / pull)
    const stdHold = holdW * (1 - hHold);
    if (stdHold > 0.001) {
      const k = stdHold;
      if (isR) {
        tx -= 0.048 * k;
        ty += 0.072 * k;
        tz -= 0.058 * k;
        trx += (0.34 + massTension * 0.09) * k;
        tryY += 0.14 * k;
        trz -= (0.20 + bl.pullMode * 0.16) * k;
        tForeRoll -= 0.12 * k;
        twx += (0.28 - bl.pullMode * 0.12) * k;
        tCurl += (0.36 + massTension * 0.22) * k;
        tSplay += (0.14 - massTension * 0.08) * k;
        tThumbCurl += 0.32 * k;
      } else {
        tx += 0.030 * k;
        ty += 0.046 * k;
        tz -= 0.036 * k;
        trx += 0.22 * k;
        tryY -= 0.12 * k;
        trz += 0.18 * k;
        twx += 0.16 * k;
        tCurl += 0.28 * k;
        tThumbCurl += 0.22 * k;
      }
    }

    // Heavy two-handed hold (struct_root / heavy_group / cluster / massive >= 250kg)
    if (hHold > 0.001) {
      const k = hHold;
      const steerLean = _fpSpr.swayX * 1.4;
      tx -= s * 0.038 * k;
      ty += (0.082 + s * steerLean * 0.35) * k;
      tz -= 0.068 * k;
      trx += (0.40 + massTension * 0.08) * k;
      tryY += s * 0.24 * k;
      trz -= s * (0.34 + massTension * 0.08) * k;
      tForeRoll -= s * 0.18 * k;
      twx += 0.32 * k;
      twy -= s * 0.14 * k;
      tCurl += (0.54 + massTension * 0.14) * k;
      tSplay += 0.06 * k;
      tThumbCurl += 0.48 * k;
      tThumbSpread += 0.12 * k;
    }

    // Slot [3] Accumulating Debris Ball charge pose: calm raised right hand holding the ball aloft on one extended index finger
    if (bl.debrisBall > 0.001) {
      const k = bl.debrisBall;
      if (isR) {
        tx -= (0.044 + dbFrac * 0.012) * k;
        ty += (0.118 + dbFrac * 0.026) * k;
        tz -= (0.064 + dbFrac * 0.018) * k;
        trx += (0.56 + dbFrac * 0.14) * k;
        tryY += (0.12) * k;
        trz -= (0.28) * k;
        tForeRoll -= 0.16 * k;
        twx += (0.24 + dbFrac * 0.10) * k;
        twz -= 0.08 * k;
      } else {
        // Calm counter-poise on left hand
        tx += 0.014 * k;
        ty -= 0.018 * k;
        tz += 0.012 * k;
        tCurl += 0.18 * k;
      }
    }

    // Add one-shot action choreography (grab, push, pull, throw, heavy_grab, heavy_throw, debris_ball_release)
    const ad = _fpEvalActionDelta(act, s);
    tx += ad.px; ty += ad.py; tz += ad.pz;
    trx += ad.rx; tryY += ad.ry; trz += ad.rz;
    tForeRoll += ad.forearmRoll;
    twx += ad.wristX; twy += ad.wristY; twz += ad.wristZ;
    tCurl += ad.curl; tSplay += ad.splay;
    tThumbCurl += ad.thumbCurl; tThumbSpread += ad.thumbSpread;

    // Add exertion tremor while gripping heavy weight or sustaining massive Debris Ball charge
    const tremorW = Math.max(holdW, isR ? bl.debrisBall * (0.4 + dbFrac * 0.6) : 0);
    if (tremorW > 0.05) {
      tx += tremorBase * s * tremorW;
      ty += tremorBase * 0.7 * tremorW;
      trz += tremorBase * 5.0 * s * tremorW;
    }

    // Snappy frame-rate independent damping
    const fastSwing = isR && wp && wp.swingActive;
    const posRate = (act.active || fastSwing) ? 32 : 20;
    const rotRate = (act.active || fastSwing) ? 30 : 19;
    const digRate = act.active ? 34 : 22;

    const p = arm.pose;
    p.px = _fpDamp(p.px, tx, posRate, h);
    p.py = _fpDamp(p.py, ty, posRate, h);
    p.pz = _fpDamp(p.pz, tz, posRate, h);
    p.rx = _fpDamp(p.rx, trx, rotRate, h);
    p.ry = _fpDamp(p.ry, tryY, rotRate, h);
    p.rz = _fpDamp(p.rz, trz, rotRate, h);
    p.forearmRoll = _fpDamp(p.forearmRoll, tForeRoll, rotRate, h);
    p.wristX = _fpDamp(p.wristX, twx, digRate, h);
    p.wristY = _fpDamp(p.wristY, twy, digRate, h);
    p.wristZ = _fpDamp(p.wristZ, twz, digRate, h);
    p.curl = _fpDamp(p.curl, tCurl, digRate, h);
    p.splay = _fpDamp(p.splay, tSplay, digRate, h);
    p.thumbCurl = _fpDamp(p.thumbCurl, tThumbCurl, digRate, h);
    p.thumbSpread = _fpDamp(p.thumbSpread, tThumbSpread, digRate, h);

    const releasePtW = (isR && act.active && act.name === 'debris_ball_release')
      ? Math.max(0, 1 - (act.t / Math.max(0.01, act.dur)) * 1.12)
      : 0;
    const pointW = isR ? Math.min(1, Math.max(bl.debrisBall, releasePtW)) : 0;
    _fpApplyArmRig(arm, tremorBase * tremorW, tSec, pointW);
  }

  // Drive psionic palm-sigil & dorsal-vein emissive pulse directly on the SkinnedMesh material
  const mats = fpHands.mats;
  const heavyGlow = Math.max(bl.heavyHold, bl.heavyReady * 0.55, bl.debrisBall * (0.55 + dbFrac * 0.65),
    (act.active && (act.name === 'heavy_grab' || act.name === 'heavy_throw' || act.name === 'debris_ball_release')) ? 1 : 0);
  const targetEmissive = 0.14 + bl.holdR * 1.15 + heavyGlow * 0.85 + bl.glowPulse * 1.35;
  mats.hand.emissiveIntensity = _fpDamp(mats.hand.emissiveIntensity, targetEmissive, 14, h);

  if (bl.debrisBall > 0.35) {
    mats.hand.emissive.setHex(dbState && dbState.mod === 'heavy' ? 0x6cd8ff : 0xf2b562);
  } else if (heavyGlow > 0.45 && !pullMode) {
    mats.hand.emissive.setHex(0x4be8f8);
  } else if (pullMode) {
    mats.hand.emissive.setHex(0x8a4dff);
  } else {
    mats.hand.emissive.setHex(0x1fb6d4);
  }
}

function updateViewmodel(dt, time) {
  const hSpeed = Math.sqrt(player.vel.x * player.vel.x + player.vel.z * player.vel.z);
  // swing amplitude saturates early — calm at walk speed, full only sprinting
  const swingK = Math.min(1, hSpeed / (WALK_SPEED * 0.45));
  const swing = (player.grounded && hSpeed > 0.4)
    ? Math.sin(player.bobT * 2) * swingK : 0;
  const idleSway = Math.sin((time || 0) * 1.7) * 0.008;
  const sprintK = (keys['ShiftLeft'] || keys['ShiftRight']) ? 1 : 0;

  // legs — opposite-phase stride, slight tuck when airborne
  const airTuck = player.grounded ? 0 : Math.min(0.7, 0.35 - player.vel.y * 0.05);
  legL.rotation.x = swing * 0.5 + airTuck;
  legR.rotation.x = -swing * 0.5 + airTuck * 0.7;
  bodyRig.position.set(player.pos.x, player.pos.y, player.pos.z);
  bodyRig.rotation.y = player.yaw;

  // articulated first-person rebel hands attached to camera
  fpUpdateRebelHands(dt, swing, sprintK, idleSway, time);

  // neck — nod forward as you look down (head dips below the camera),
  // slight tilt back looking up
  const lookDown = Math.max(0, Math.min(1, -player.pitch / 1.3));
  const lookUp = Math.max(0, Math.min(1, player.pitch / 1.3));
  const neckTarget = -lookDown * 0.75 + lookUp * 0.18;
  neckRig.rotation.x += (neckTarget - neckRig.rotation.x) * Math.min(1, dt * 10);

  const show = !player.dead;
  if (vmGroup) vmGroup.visible = show;
  if (bodyRig) bodyRig.visible = show;
}

// ---------- vitals ----------
const _dmgDir = new THREE.Vector3();
const _camInv = new THREE.Quaternion();
// fx/fz = attacker world XZ (optional) — drives the HUD direction arc
function damagePlayer(dmg, src, fx, fz) {
  if (player.dead || dmg <= 0) return;
  if (fx !== undefined && typeof camera !== 'undefined' && camera) {
    const dx = fx - player.pos.x, dz = fz - player.pos.z;
    if (dx * dx + dz * dz > 0.04) {
      _dmgDir.set(dx, 0, dz).normalize().applyQuaternion(_camInv.copy(camera.quaternion).invert());
      player.hurtAng = Math.atan2(_dmgDir.x, -_dmgDir.z); // 0 = ahead, + = right
      player.hurtT = performance.now() / 1000;
    }
  }
  if (player.god) return;
  player.hp -= dmg;
  player.lastDamageT = performance.now() / 1000;
  player.sinceDamageT = 0;
  uiDamageFlash();
  if (player.hp <= 0) {
    player.hp = 0;
    player.dead = true;
    if (document.pointerLockElement) document.exitPointerLock();
    uiDeath();
  }
}
function updateVitals(dt, time) {
  if (player.dead) return;
  const delay = (typeof PLAYER !== 'undefined' && PLAYER.hpRegenDelay != null) ? PLAYER.hpRegenDelay : 3.0;
  if (!Number.isFinite(player.sinceDamageT)) player.sinceDamageT = delay;
  if (Number.isFinite(dt) && dt > 0) player.sinceDamageT += dt;
  const maxHp = typeof playerMaxHp === 'function' ? playerMaxHp() : PLAYER.hpMax;
  if (player.sinceDamageT >= delay && player.hp < maxHp) {
    const regenRate = (typeof PLAYER !== 'undefined' && PLAYER.hpRegenPct)
      ? (maxHp * PLAYER.hpRegenPct)
      : (PLAYER.hpRegen || 15);
    player.hp = Math.min(maxHp, player.hp + regenRate * dt);
  }
  // fast debris can bonk you — but a prop you just threw gets a short
  // grace window so it can't clip your own capsule and bounce backwards
  for (const rec of propBodies) {
    const b = rec.body;
    if (b.__tkThrowT && performance.now() / 1000 - b.__tkThrowT < 0.45) continue;
    const v2 = b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z;
    if (v2 < 90) continue;
    const p = b.position;
    const dx = p.x - player.pos.x, dz = p.z - player.pos.z;
    const rr = rec.radius + 0.7;
    if (dx * dx + dz * dz < rr * rr && Math.abs(p.y - player.pos.y - 0.8) < 1.6) {
      damagePlayer(6 + rec.body.mass * 0.15, 'debris', p.x, p.z);
      shakeCamera(0.3);
      if (player.vel) {
        const pushK = Math.min(0.45, Math.max(0.15, (rec.body.mass || 12) / 90));
        player.vel.x += b.velocity.x * pushK;
        player.vel.y = Math.max(player.vel.y || 0, 2.2);
        player.vel.z += b.velocity.z * pushK;
      }
      b.velocity.x *= -0.3; b.velocity.z *= -0.3; // glancing bounce-off
      break;
    }
  }
  // fast nature debris (thrown rocks/trees/bushes) can bonk too
  if (typeof natureRecords !== 'undefined') {
    for (const rec of natureRecords) {
      if (rec.dead || !rec.bodyAdded || rec.body.type !== CANNON.Body.DYNAMIC) continue;
      const b = rec.body;
      const v2 = b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z;
      if (v2 < 90) continue;
      const p = b.position;
      const dx = p.x - player.pos.x, dz = p.z - player.pos.z;
      const rr = (rec.kind === 'tree' ? 1.2 * rec.scale : rec.radius) + 0.7;
      if (dx * dx + dz * dz < rr * rr && Math.abs(p.y - player.pos.y - 0.8) < 2.2) {
        damagePlayer(5 + rec.mass * 0.08, 'debris', p.x, p.z);
        shakeCamera(0.25);
        if (player.vel) {
          const pushK = Math.min(0.45, Math.max(0.15, (rec.mass || 20) / 100));
          player.vel.x += b.velocity.x * pushK;
          player.vel.y = Math.max(player.vel.y || 0, 2.2);
          player.vel.z += b.velocity.z * pushK;
        }
        b.velocity.x *= -0.25; b.velocity.z *= -0.25;
        break;
      }
    }
  }
}

function respawnPlayer() {
  player.dead = false;
  player.hp = typeof playerMaxHp === 'function' ? playerMaxHp() : PLAYER.hpMax;
  player.pos.copy(player.respawnPos);
  // respawnPos.y can sit deliberately above terrain (spawn pad) —
  // never respawn *under* it
  player.pos.y = Math.max(player.respawnPos.y, heightAt(player.pos.x, player.pos.z) + 0.1);
  player.vel.set(0, 0, 0);
  player.hover = false;
  player.hoverFov = 0;
  player.fovKick = 0;
  player.lastDamageT = -99;
  player.sinceDamageT = (typeof PLAYER !== 'undefined' && PLAYER.hpRegenDelay != null) ? PLAYER.hpRegenDelay : 3.0;
  // drop anything we were holding so it doesn't stay kinematic forever
  const heldEnemy = tk.held && tk.held.kind === 'enemy' ? tk.held.rec : null;
  if (tk.held) releaseHeld(0.2);
  if (heldEnemy && typeof enemySendHome === 'function') enemySendHome(heldEnemy);
  // recall any enemy camping the respawn point — not just held ones, or an
  // attacker that killed you here just re-engages the instant you respawn
  if (typeof enemies !== 'undefined') {
    for (const e of enemies) {
      if (e.dead || typeof enemySendHome !== 'function') continue;
      const dx = e.body.position.x - player.respawnPos.x;
      const dz = e.body.position.z - player.respawnPos.z;
      if (e.held || dx * dx + dz * dz < 625) enemySendHome(e); // 25 m radius
    }
  }
  tk.energy = tkEnergyStart();
  // dying shakes the pursuit — occupation alert and Combine heat stand down
  if (typeof occupationResetAlert === 'function') occupationResetAlert();
  if (typeof sentryStandDown === 'function') sentryStandDown();
  uiRespawned();
}
