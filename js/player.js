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
  bobT: 0,
  dead: false,
  god: false,      // dev toggle [G] — damagePlayer no-ops while set
  hover: false,     // TK hover active — powered flight-lite, drains energy
  hoverFov: 0,      // smoothed FOV widen while hovering (speed-scaled)
  fovKick: 0,       // temporary FOV widen for speed feel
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
    if (e.code === 'KeyG' && !e.repeat && !player.dead) {
      player.god = !player.god;
      if (typeof uiToast === 'function') uiToast(player.god ? 'GOD MODE' : 'GOD MODE OFF', player.god ? 'damage disabled' : '');
    }
  });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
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
  const sprint = keys['ShiftLeft'] || keys['ShiftRight'];
  const speed = WALK_SPEED * (sprint ? SPRINT_MULT : 1);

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
    player.vel.y = JUMP_VEL;
    player.grounded = false;
    audioStep(_playerSurface(false));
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
  player.pos.x = nx; player.pos.z = nz;
  player.pos.y += player.vel.y * dt;

  // world bounds
  const lim = WORLD_HALF - 12;
  player.pos.x = Math.max(-lim, Math.min(lim, player.pos.x));
  player.pos.z = Math.max(-lim, Math.min(lim, player.pos.z));

  // ---------- ground: continuous terrain + planar roads/sidewalks/plazas + props ----------
  const terrainY = (typeof surfaceHeightAt === 'function')
    ? surfaceHeightAt(player.pos.x, player.pos.z)
    : heightAt(player.pos.x, player.pos.z);
  let ground = terrainY;
  // props as platforms (approx top = center + support-ish)
  for (const rec of propBodies) {
    if (rec.dead) continue;
    const p = rec.body.position;
    const dx = p.x - player.pos.x, dz = p.z - player.pos.z;
    const rr = rec.radius + PLAYER_RADIUS * 0.6;
    if (dx * dx + dz * dz > rr * rr) continue;
    const top = p.y + Math.max(rec.support, rec.radius * 0.7);
    if (top <= player.pos.y + STEP_UP && top > ground) ground = top;
  }
  // dynamic/held building blocks as platforms (rubble you can stand on)
  if (typeof buildingBlockColliders === 'function') {
    for (const b of buildingBlockColliders(player.pos.x, player.pos.z)) {
      if (player.pos.x > b.minX - PLAYER_RADIUS && player.pos.x < b.maxX + PLAYER_RADIUS &&
          player.pos.z > b.minZ - PLAYER_RADIUS && player.pos.z < b.maxZ + PLAYER_RADIUS &&
          b.y1 <= player.pos.y + STEP_UP && b.y1 > ground) {
        ground = b.y1;
      }
    }
  }
  // camp hut floor — a raised platform you can stand on
  if (typeof hutFloorAt === 'function') {
    const ft = hutFloorAt(player.pos.x, player.pos.z, player.pos.y);
    if (ft > ground && ft <= player.pos.y + STEP_UP) ground = ft;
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

  // rhythmic walking / sprinting footsteps (surface-aware)
  const moveSpd = Math.hypot(player.vel.x, player.vel.z);
  if (player.grounded && moveSpd > 1.2) {
    player._stepAccum = (player._stepAccum || 0) + moveSpd * dt;
    const stride = moveSpd > 9 ? 2.85 : 2.25;
    if (player._stepAccum >= stride) {
      player._stepAccum = 0;
      audioStep(_playerSurface(onSupport));
    }
  } else {
    player._stepAccum = 1.4; // crisp first step soon after moving again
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
  if (player.pos.y < WATER_Y + 0.3) return 'water';
  if (onSupport) return 'stone';
  if (typeof SETTLEMENT !== 'undefined' && SETTLEMENT) {
    const dx = player.pos.x - SETTLEMENT.x, dz = player.pos.z - SETTLEMENT.z;
    if (dx * dx + dz * dz < 145 * 145) return 'stone';
  }
  if (typeof SPAWN !== 'undefined' && SPAWN) {
    const dx = player.pos.x - SPAWN.x, dz = player.pos.z - SPAWN.z;
    if (dx * dx + dz * dz < 110 * 110) return 'stone';
  }
  return 'grass';
}

// ---------- collisions vs buildings & trees ----------
function resolveStatics() {
  const px = player.pos.x, pz = player.pos.z;
  const py0 = player.pos.y + 0.25, py1 = player.pos.y + 1.75;

  const pushOut = (b) => {
    // closest point on rect to player center
    const cx = Math.max(b.minX, Math.min(px, b.maxX));
    const cz = Math.max(b.minZ, Math.min(pz, b.maxZ));
    const dx = px - cx, dz = pz - cz;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d >= PLAYER_RADIUS) return;
    if (d < 0.0001) { // center inside rect — push along smallest penetration
      const pl = px - b.minX, pr = b.maxX - px, pt = pz - b.minZ, pb = b.maxZ - pz;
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

  forEachCollisionBox(px - PLAYER_RADIUS, px + PLAYER_RADIUS, pz - PLAYER_RADIUS, pz + PLAYER_RADIUS, (b) => {
    if (!isFinite(b.minX + b.maxX + b.minZ + b.maxZ + b.y0 + b.y1)) return true;
    if (py1 < b.y0 || py0 > b.y1) return true;
    if (px < b.minX - PLAYER_RADIUS || px > b.maxX + PLAYER_RADIUS) return true;
    if (pz < b.minZ - PLAYER_RADIUS || pz > b.maxZ + PLAYER_RADIUS) return true;
    pushOut(b);
    return true;
  });

  // Master Planner rotated-OBB building collisions (handles orthogonal & 30-deg diagonal facades)
  if (typeof WORLD_MASTER_PLAN !== 'undefined' && WORLD_MASTER_PLAN &&
      typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.executed) {
    const hits = MASTER_PLANNER.spatial.queryPoint(player.pos.x, player.pos.z, ['building'], PLAYER_RADIUS + 0.05);
    for (let i = 0; i < hits.length; i++) {
      const o = hits[i].obb;
      if (py1 < o.y0 || py0 > o.y1) continue;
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
  const bob = Math.sin(player.bobT * 1.5) * 0.042 * Math.min(1, hSpeed / WALK_SPEED);

  camera.position.set(player.pos.x, player.pos.y + EYE_HEIGHT + bob, player.pos.z);
  camera.rotation.set(player.pitch, player.yaw, 0);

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

  // shake
  if (camShake > 0.001) {
    camShake *= Math.pow(0.001, dt); // fast decay
    camera.rotation.x += (Math.random() - 0.5) * camShake * 0.06;
    camera.rotation.y += (Math.random() - 0.5) * camShake * 0.06;
    camera.rotation.z += (Math.random() - 0.5) * camShake * 0.04;
  }
}

function shakeCamera(amount) { camShake = Math.min(1, camShake + amount); }

// ---------- first-person body ----------
// Arms/hands live in camera space (always bottom-of-view); legs live in a
// yaw-only rig at the player's feet so looking down reveals a real body.
// Both ride the existing head-bob walk cycle.
let vmGroup = null, vmArmL = null, vmArmR = null, vmGlowMat = null;
let bodyRig = null, legL = null, legR = null, neckRig = null;
let gloveMat = null;
// GLB FP arms — carved from rogue_hooded once its GLB is cached. The
// primitive pivots stay as fallback until then (and for bodyRig).
let fpArms = null, fpArmsTried = false;

// First-person hand: palm slab + four curled fingers + thumb, all in
// pivot-local space around (0,-0.01,-0.5). `side` mirrors the thumb.
function mkHand(side, skin) {
  const g = new THREE.Group();
  g.position.set(0, -0.01, -0.5);
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.03, 0.095), skin);
  palm.position.z = -0.02;
  g.add(palm);
  // knuckle strip — subtle darker ridge across the finger bases
  const knuckle = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.012, 0.02), gloveMat);
  knuckle.position.set(0, 0.017, -0.055);
  g.add(knuckle);
  const fingerGeo = new THREE.CapsuleGeometry(0.0105, 0.045, 3, 6);
  for (let i = 0; i < 4; i++) {
    const f = new THREE.Mesh(fingerGeo, skin);
    f.position.set(-0.027 + i * 0.018, 0.002, -0.082);
    f.rotation.x = -0.5 - (i === 1 || i === 2 ? 0.12 : 0); // gentle curl
    g.add(f);
  }
  const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.04, 3, 6), skin);
  thumb.position.set(-0.048 * side, -0.005, -0.045);
  thumb.rotation.set(-0.4, 0, 0.7 * side);
  g.add(thumb);
  return g;
}

function initViewmodel() {
  scene.add(camera); // camera children (arms) must be in the scene graph
  const skin = new THREE.MeshStandardMaterial({ color: 0xc9a184, roughness: 0.8 });
  const sleeve = new THREE.MeshStandardMaterial({ color: 0x33414f, roughness: 0.95 });
  const pants = new THREE.MeshStandardMaterial({ color: 0x2c3240, roughness: 0.95 });
  const shoe = new THREE.MeshStandardMaterial({ color: 0x1c1f26, roughness: 0.9 });
  gloveMat = new THREE.MeshStandardMaterial({ color: 0x1d2733, roughness: 0.6, metalness: 0.25 });

  // ---- arms: forearms reach forward into view, hands converge low-center ----
  // Capsule axis is +y; rotation.x = -PI/2 lays it along -z (into the screen).
  vmGroup = new THREE.Group();
  const mkArm = (side) => {
    const pivot = new THREE.Group();
    pivot.position.set(0.4 * side, -0.33, -0.4);
    // ~7° inward yaw — forearms run nearly parallel, just angled toward center
    pivot.rotation.set(-0.12, 0.12 * side, 0.1 * side);
    const fore = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.42, 4, 8), sleeve);
    fore.position.set(0, -0.01, -0.26);
    fore.rotation.x = -Math.PI / 2;
    // glove cuff at the wrist — dark tech glove over the sleeve
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.075, 0.09, 10), gloveMat);
    cuff.rotation.x = Math.PI / 2;
    cuff.position.set(0, -0.01, -0.44);
    pivot.add(fore, cuff, mkHand(side, skin));
    if (side > 0) {
      // TK energy glow on the right hand — cyan push / violet pull
      const glow = new THREE.Mesh(
        new THREE.SphereGeometry(0.05, 8, 6),
        new THREE.MeshStandardMaterial({ color: 0x7df9ff, emissive: 0x1a7d99, emissiveIntensity: 0.15 })
      );
      glow.position.set(0, -0.05, -0.53);
      pivot.add(glow);
      vmGlowMat = glow.material;
    }
    vmGroup.add(pivot);
    return pivot;
  };
  vmArmL = mkArm(-1);
  vmArmR = mkArm(1);
  vmGroup.visible = false; // hidden until gameplay starts
  camera.add(vmGroup);
  fpArmsInit();

  // ---- legs: hip pivots in a yaw-only rig so pitch doesn't swing them ----
  bodyRig = new THREE.Group();
  bodyRig.visible = false;
  scene.add(bodyRig);
  // ---- abdomen: flat lower-torso block, top ~1.38 meets the head underside.
  // Slim + set back so looking down shows legs and ground around it;
  // +z is the body's backward axis (rig faces -z like the camera), so
  // shifting +0.1 — half its depth — tucks it further under the view ----
  const shirt = new THREE.MeshStandardMaterial({ color: 0x5d5348, roughness: 0.95 });
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.48, 0.2), shirt);
  torso.position.set(0, 1.14, 0.18);
  bodyRig.add(torso);

  // ---- head pivot: pitches with look direction so looking down dips the
  // head forward below the camera, clearing view of legs/ground ----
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

// ---------- GLB first-person arms ----------
// Camera-space armature carved from rogue_hooded, posed once into a
// reach-forward stance, then CPU-baked into two static meshes (one per
// arm, pivoted at the shoulder). GPU skinning on runtime clones proved
// unreliable in this build, so verts are skinned on the CPU with the
// same linear-blend formula the shader uses — the result is a plain
// Mesh that can't fail to render. Dynamics become simple pivot rotations.
const FP_SHOULDER = new THREE.Vector3(-0.17, -0.03, 0.06); // cam-space L shoulder joint
const FP_SCALE = 0.52;   // target shoulder->wrist bone distance, metres
const FP_ROOT_RY = Math.PI; // character bind faces +Z; flip to face -Z (into view)
// desired segment dirs in CAMERA space (x right, y up, z toward viewer):
//   *Shoulder = clavicle->shoulder joint, *Arm = upper arm->elbow,
//   *ForeArm = forearm->wrist. Right side mirrors x.
const FP_AIM = {
  LeftShoulder:  [-0.72, -0.15, -0.35],
  LeftArm:       [-0.02, -0.38, -0.40],
  LeftForeArm:   [-0.04,  0.05, -0.44],
  RightShoulder: [ 0.72, -0.15, -0.35],
  RightArm:      [ 0.02, -0.38, -0.40],
  RightForeArm:  [ 0.04,  0.05, -0.44],
};
const FP_HAND_OFF = { // small bind-relative wrist tweaks (euler, rad)
  LeftHand:  { x:  0.15, y: 0, z: 0 },
  RightHand: { x:  0.15, y: 0, z: 0 },
};
const _aim = {
  v1: new THREE.Vector3(), v2: new THREE.Vector3(), d: new THREE.Vector3(),
  dir: new THREE.Vector3(), q: new THREE.Quaternion(), cq: new THREE.Quaternion(),
  pwq: new THREE.Quaternion(), bwq: new THREE.Quaternion(),
};

// Aim `bone` so the segment bone->child points along dirWorld. The delta
// rotation is applied in world space, then converted back to the bone's
// local quaternion via its parent's world orientation.
function fpAimBone(bone, child, dirWorld) {
  bone.getWorldPosition(_aim.v1);
  child.getWorldPosition(_aim.v2);
  _aim.d.subVectors(_aim.v2, _aim.v1);
  if (_aim.d.lengthSq() < 1e-10) return;
  _aim.d.normalize();
  _aim.q.setFromUnitVectors(_aim.d, dirWorld);
  bone.parent.getWorldQuaternion(_aim.pwq).invert();
  bone.getWorldQuaternion(_aim.bwq).premultiply(_aim.q);
  bone.quaternion.copy(_aim.pwq.multiply(_aim.bwq));
}

// One-shot canonical pose: aim every arm segment at its FP_AIM direction
// (no dynamics). Runs once before the CPU bake.
function fpCanonicalPose() {
  const a = fpArms;
  camera.getWorldQuaternion(_aim.cq);
  camera.updateMatrixWorld(true);
  for (const side of ['Left', 'Right']) {
    for (const seg of ['Shoulder', 'Arm', 'ForeArm']) {
      const bone = a.bones[side + seg];
      const child = a.bones[side + (seg === 'Shoulder' ? 'Arm' : seg === 'Arm' ? 'ForeArm' : 'Hand')];
      const cam = FP_AIM[side + seg];
      if (!bone || !child || !cam) continue;
      _aim.dir.set(cam[0], cam[1], cam[2]).normalize().applyQuaternion(_aim.cq);
      fpAimBone(bone, child, _aim.dir);
    }
  }
  a.root.updateMatrixWorld(true);
  if (a.mesh.skeleton.update) a.mesh.skeleton.update();
}

const _bk = {
  bv: new THREE.Vector4(), tv: new THREE.Vector4(), ov: new THREE.Vector4(),
  wv: new THREE.Vector4(), acc: new Float64Array(16),
  M: new THREE.Matrix4(), T: new THREE.Matrix4(),
  bindM: new THREE.Matrix4(), bindInv: new THREE.Matrix4(),
  modelM: new THREE.Matrix4(), rootInv: new THREE.Matrix4(),
  nM1: new THREE.Matrix3(), nM2: new THREE.Matrix3(), nM3: new THREE.Matrix3(),
  nrm: new THREE.Vector3(), rootQ: new THREE.Quaternion(),
  wp: new THREE.Vector3(),
};

// CPU linear-blend skinning: verts -> root-local space, split L/R,
// rebuilt as two static meshes on shoulder pivots. Same math as the
// shader: skinned = bindInv * sum(w * boneMat_i) * bindM * pos, then
// modelM -> world, rootInv -> root space.
function fpBakeArms() {
  const a = fpArms, m = a.mesh, g = m.geometry;
  const posA = g.attributes.position, nrmA = g.attributes.normal, uvA = g.attributes.uv;
  const siA = g.attributes.skinIndex, swA = g.attributes.skinWeight;
  const bones = m.skeleton.bones, binv = m.skeleton.boneInverses;
  const n = posA.count, B = _bk;
  B.bindM.copy(m.bindMatrix); B.bindInv.copy(m.bindMatrixInverse);
  B.modelM.copy(m.matrixWorld); B.rootInv.copy(a.root.matrixWorld).invert();
  B.nM1.getNormalMatrix(B.bindM); B.nM3.getNormalMatrix(B.bindInv);
  B.rootQ.setFromRotationMatrix(a.root.matrixWorld).invert();
  const boneMats = bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, binv[i]));
  const nM2 = new THREE.Matrix3();

  const vd = new Array(n);
  for (let v = 0; v < n; v++) {
    const is = [siA.getX(v), siA.getY(v), siA.getZ(v), siA.getW(v)];
    const ws = [swA.getX(v), swA.getY(v), swA.getZ(v), swA.getW(v)];
    B.acc.fill(0);
    let lw = 0, rw = 0, dom = 0, domW = -1;
    for (let k = 0; k < 4; k++) {
      const w = ws[k]; if (w <= 0) continue;
      const bi = is[k], be = boneMats[bi].elements;
      for (let e = 0; e < 16; e++) B.acc[e] += w * be[e];
      const nm = bones[bi].name;
      if (nm.charCodeAt(0) === 76) lw += w; else rw += w; // 'L' vs 'R'
      if (w > domW) { domW = w; dom = bi; }
    }
    B.M.fromArray(B.acc);
    // pos: bindInv * accM * bindM * pos -> object -> world -> root space
    B.bv.set(posA.getX(v), posA.getY(v), posA.getZ(v), 1).applyMatrix4(B.bindM);
    B.tv.copy(B.bv).applyMatrix4(B.M);
    B.ov.copy(B.tv).applyMatrix4(B.bindInv);
    B.wv.copy(B.ov).applyMatrix4(B.modelM);
    B.wp.copy(B.wv).applyMatrix4(B.rootInv);
    // normal: dominant bone's matrix, through the same bind chain
    B.nrm.set(nrmA ? nrmA.getX(v) : 0, nrmA ? nrmA.getY(v) : 0, nrmA ? nrmA.getZ(v) : 1);
    B.nrm.applyMatrix3(B.nM1);
    nM2.getNormalMatrix(B.M);
    B.nrm.applyMatrix3(nM2);
    B.nrm.applyMatrix3(B.nM3).applyQuaternion(B.rootQ).normalize();
    vd[v] = {
      p: B.wp.clone(), n: B.nrm.clone(),
      u: uvA ? uvA.getX(v) : 0, w: uvA ? uvA.getY(v) : 0,
      side: lw >= rw ? 0 : 1,
    };
  }

  // shoulder pivots in root space
  const piv = [new THREE.Vector3(), new THREE.Vector3()];
  for (const [i, nm] of [[0, 'LeftArm'], [1, 'RightArm']]) {
    const b = a.bones[nm];
    if (b) { b.getWorldPosition(B.wp); B.wp.applyMatrix4(B.rootInv); piv[i].copy(B.wp); }
  }
  const hand = [null, null];
  for (const [i, nm] of [[0, 'LeftHand'], [1, 'RightHand']]) {
    const b = a.bones[nm];
    if (b) { b.getWorldPosition(B.wp); B.wp.applyMatrix4(B.rootInv); hand[i] = B.wp.clone(); }
  }

  const sides = [
    { pos: [], nrm: [], uv: [], idx: [], map: new Map() },
    { pos: [], nrm: [], uv: [], idx: [], map: new Map() },
  ];
  const emit = (vi, s, pv) => {
    let id = s.map.get(vi);
    if (id === undefined) {
      const d = vd[vi];
      id = s.pos.length / 3;
      s.map.set(vi, id);
      s.pos.push(d.p.x - pv.x, d.p.y - pv.y, d.p.z - pv.z);
      s.nrm.push(d.n.x, d.n.y, d.n.z);
      s.uv.push(d.u, d.w);
    }
    return id;
  };
  const idx = g.index;
  for (let i = 0; i < idx.count; i += 3) {
    const t = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
    const rs = vd[t[0]].side + vd[t[1]].side + vd[t[2]].side;
    const si = rs >= 2 ? 1 : 0;
    const s = sides[si], pv = piv[si];
    s.idx.push(emit(t[0], s, pv), emit(t[1], s, pv), emit(t[2], s, pv));
  }

  const mat = m.material;
  for (let i = 0; i < 2; i++) {
    const s = sides[i];
    if (!s.idx.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(s.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(s.nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(s.uv, 2));
    geo.setIndex(s.idx);
    geo.computeBoundingSphere();
    const pivG = new THREE.Group();
    pivG.position.copy(piv[i]);
    const bm = new THREE.Mesh(geo, mat);
    bm.frustumCulled = false;
    pivG.add(bm);
    a.root.add(pivG);
    a[i ? 'pivR' : 'pivL'] = pivG;
    if (hand[i]) {
      const hm = new THREE.Object3D();
      hm.position.copy(hand[i]).sub(piv[i]);
      pivG.add(hm);
      a[i ? 'handR' : 'handL'] = hm;
    }
  }
  m.visible = false;
}

function fpArmsInit() {
  if (fpArmsTried || typeof charFPArmsSpawn !== 'function') return;
  fpArmsTried = true;
  charFPArmsSpawn().then(a => {
    if (!a) return;
    const _v = new THREE.Vector3();
    a.root.updateMatrixWorld(true);
    const sh = a.bones.LeftArm || a.bones.LeftShoulder;
    const ha = a.bones.LeftHand;
    let len = 0;
    if (sh && ha) {
      sh.getWorldPosition(_v); const p1 = _v.clone();
      ha.getWorldPosition(_v); len = p1.distanceTo(_v);
    }
    // root already carries charGLBSpawn's normalization — scale
    // relative to it so shoulder->wrist lands at FP_SCALE metres
    if (len > 0.01) a.root.scale.multiplyScalar(FP_SCALE / len);
    a.root.rotation.y = FP_ROOT_RY;
    a.root.updateMatrixWorld(true);
    // solve root position so the left shoulder joint lands at FP_SHOULDER
    if (sh) {
      sh.getWorldPosition(_v); // offset from camera (root still at origin)
      a.root.position.set(
        FP_SHOULDER.x - _v.x, FP_SHOULDER.y - _v.y, FP_SHOULDER.z - _v.z);
    }
    // wrist local offsets — hands aren't aimed (leaf bones)
    for (const nm of ['LeftHand', 'RightHand']) {
      const h = a.bones[nm];
      if (!h) continue;
      const bind = a.bind[nm], P = FP_HAND_OFF[nm] || {};
      h.rotation.set(bind.x + (P.x || 0), bind.y + (P.y || 0), bind.z + (P.z || 0));
    }
    camera.add(a.root);
    a.root.visible = false;
    a.basePos = a.root.position.clone();
    fpArms = a;
    // GLB arms replace the primitive pivots
    vmArmL.visible = vmArmR.visible = false;
    // pose canonically, then bake to static meshes
    fpCanonicalPose();
    fpBakeArms();
    // TK glow rides the right hand marker (same material, still animated)
    if (vmGlowMat && a.handR) {
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), vmGlowMat);
      glow.position.set(0, 0, 0);
      a.handR.add(glow);
    }
  });
}

// 2nd-order critically-damped spring state for expressive first-person TK hands
const _fpSpr = {
  kick: 0, kickV: 0,    // forward/pitch punch on throw/shove/grab
  dip: 0, dipV: 0,      // vertical suspension dip on landing
  swayX: 0, swayY: 0,   // inertial camera-look lag
  lastYaw: null, lastPitch: null,
};
function fpTriggerImpulse(kind, strength) {
  const s = Math.max(0.2, Math.min(1.5, strength || 1));
  if (kind === 'throw' || kind === 'shove') {
    _fpSpr.kickV += (kind === 'throw' ? 7.2 : 6.0) * s;
  } else if (kind === 'grab') {
    _fpSpr.kickV -= 3.6 * s;
  } else if (kind === 'land') {
    _fpSpr.dipV += 3.8 * s;
  }
}

function fpPoseArms(dt, swing, sprintK, idleSway, time) {
  const a = fpArms;
  const h = Math.min(dt || 0.016, 0.05);
  // Spring integration: kick (omega=16) and landing dip (omega=14)
  _fpSpr.kickV += (-256 * _fpSpr.kick - 32 * _fpSpr.kickV) * h;
  _fpSpr.kick = Math.max(-0.35, Math.min(0.65, _fpSpr.kick + _fpSpr.kickV * h));
  _fpSpr.dipV += (-196 * _fpSpr.dip - 28 * _fpSpr.dipV) * h;
  _fpSpr.dip = Math.max(-0.08, Math.min(0.22, _fpSpr.dip + _fpSpr.dipV * h));

  // Inertial mouse-look sway (hands lag behind quick camera turns then settle)
  if (_fpSpr.lastYaw === null) { _fpSpr.lastYaw = player.yaw; _fpSpr.lastPitch = player.pitch; }
  let dYaw = player.yaw - _fpSpr.lastYaw;
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;
  const dPitch = player.pitch - _fpSpr.lastPitch;
  _fpSpr.lastYaw = player.yaw; _fpSpr.lastPitch = player.pitch;
  const lagK = Math.min(1, h * 11);
  _fpSpr.swayX += (Math.max(-0.06, Math.min(0.06, -dYaw * 0.35)) - _fpSpr.swayX) * lagK;
  _fpSpr.swayY += (Math.max(-0.045, Math.min(0.045, -dPitch * 0.28)) - _fpSpr.swayY) * lagK;

  const held = !!(typeof tk !== 'undefined' && tk.held);
  const pullMode = !!(typeof tk !== 'undefined' && tk.pullMode);
  const heldMass = (held && tk.held.rec) ? (tk.held.rec.mass || 20) : 0;
  const massTension = held ? Math.min(1, Math.log10(1 + heldMass) / 3.2) : 0;
  const tremor = massTension * 0.0045 * Math.sin((time || 0) * 34);

  a.tkK = (a.tkK || 0) + ((held ? 1 : 0) - (a.tkK || 0)) * Math.min(1, h * 7.5);
  a.sprK = (a.sprK || 0) + (sprintK - (a.sprK || 0)) * Math.min(1, h * 8);
  const tkK = a.tkK, dip = a.sprK;
  const leftSupport = tkK * (pullMode || massTension > 0.45 ? 0.38 : 0.14);

  if (a.pivL) {
    a.pivL.rotation.set(
      -swing * 0.055 - idleSway - leftSupport + dip * 0.28 + _fpSpr.dip * 0.55 - _fpSpr.kick * 0.25,
      swing * 0.032 + _fpSpr.swayX * 1.4,
      -0.04 - _fpSpr.swayX * 0.6
    );
  }
  if (a.pivR) {
    a.pivR.rotation.set(
      swing * 0.055 + idleSway - tkK * (0.68 + massTension * 0.12) + dip * 0.28 + _fpSpr.dip * 0.55 - _fpSpr.kick * 0.85,
      -swing * 0.032 + _fpSpr.swayX * 1.4,
      0.04 - _fpSpr.swayX * 0.6 + tremor * 3
    );
  }
  a.root.position.set(
    a.basePos.x + _fpSpr.swayX * 0.35 + tremor,
    a.basePos.y - dip * 0.038 + swing * 0.011 - _fpSpr.dip * 0.24 + _fpSpr.swayY * 0.35,
    a.basePos.z - _fpSpr.kick * 0.14
  );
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

  // arms — counter-sway with the stride, lower while sprinting
  if (fpArms) {
    fpPoseArms(dt, swing, sprintK, idleSway, time);
    // GLB arms own the viewmodel now — the primitive pivots are fallback
    // only and must never render alongside them
    vmArmL.visible = vmArmR.visible = false;
  } else {
    vmArmL.position.y = -0.33 + swing * 0.014 - idleSway - sprintK * 0.035;
    vmArmR.position.y = -0.335 - swing * 0.014 + idleSway - sprintK * 0.035;
    vmArmL.rotation.z = -0.1 + swing * 0.03;
    vmArmR.rotation.z = 0.1 - swing * 0.03;
  }

  // neck — nod forward as you look down (head dips below the camera),
  // slight tilt back looking up
  const lookDown = Math.max(0, Math.min(1, -player.pitch / 1.3));
  const lookUp = Math.max(0, Math.min(1, player.pitch / 1.3));
  const neckTarget = -lookDown * 0.75 + lookUp * 0.18;
  neckRig.rotation.x += (neckTarget - neckRig.rotation.x) * Math.min(1, dt * 10);

  // TK glow — brighter while channeling, violet in pull mode
  if (vmGlowMat) {
    const target = tk.held ? 1.7 : 0.15;
    vmGlowMat.emissiveIntensity += (target - vmGlowMat.emissiveIntensity) * Math.min(1, dt * 8);
    vmGlowMat.emissive.setHex(tk.pullMode ? 0x8a4dff : 0x1fb6d4);
    vmGlowMat.color.setHex(tk.pullMode ? 0xb98aff : 0x7df9ff);
    // right arm raises toward channel height while holding a TK object
    // (positive rotation.x pitches the forward-reaching arm upward)
    if (!fpArms) {
      const targetX = -0.12 + (tk.held ? 0.4 : 0);
      vmArmR.rotation.x += (targetX - vmArmR.rotation.x) * Math.min(1, dt * 6);
    }
  }

  const show = !player.dead;
  // vmGroup holds only the two primitive arm pivots — once the GLB arms
  // land they stay retired for good
  vmGroup.visible = show && !fpArms;
  bodyRig.visible = show;
  if (fpArms) fpArms.root.visible = show;
}

// ---------- vitals ----------
const _dmgDir = new THREE.Vector3();
const _camInv = new THREE.Quaternion();
// fx/fz = attacker world XZ (optional) — drives the HUD direction arc
function damagePlayer(dmg, src, fx, fz) {
  if (player.dead || player.god || dmg <= 0) return;
  player.hp -= dmg;
  player.lastDamageT = performance.now() / 1000;
  if (fx !== undefined && typeof camera !== 'undefined' && camera) {
    const dx = fx - player.pos.x, dz = fz - player.pos.z;
    if (dx * dx + dz * dz > 0.04) {
      _dmgDir.set(dx, 0, dz).normalize().applyQuaternion(_camInv.copy(camera.quaternion).invert());
      player.hurtAng = Math.atan2(_dmgDir.x, -_dmgDir.z); // 0 = ahead, + = right
      player.hurtT = player.lastDamageT;
    }
  }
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
  const now = performance.now() / 1000;
  if (now - player.lastDamageT > PLAYER.hpRegenDelay && player.hp < PLAYER.hpMax) {
    player.hp = Math.min(PLAYER.hpMax, player.hp + PLAYER.hpRegen * dt);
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
        b.velocity.x *= -0.25; b.velocity.z *= -0.25;
        break;
      }
    }
  }
}

function respawnPlayer() {
  player.dead = false;
  player.hp = PLAYER.hpMax;
  player.pos.copy(player.respawnPos);
  // respawnPos.y can sit deliberately above terrain (spawn pad) —
  // never respawn *under* it
  player.pos.y = Math.max(player.respawnPos.y, heightAt(player.pos.x, player.pos.z) + 0.1);
  player.vel.set(0, 0, 0);
  player.hover = false;
  player.hoverFov = 0;
  player.fovKick = 0;
  player.lastDamageT = -99;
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
