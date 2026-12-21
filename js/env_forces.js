// ============================================================
// env_forces.js — radial TK forces: shockwave shove + tractor pull gravity
// wells, terrain damage
// ============================================================
//
// FILE MAP:
//   shockwaves (radial TK knockback + terrain damage) ·
//   tractor pull gravity wells · per-frame update/reset

const shockwaves = [];             // active radial TK waves
const SHOCK_POOL_SIZE = 4;
const SHOCK_MAX_R = 8;
const SHOCK_DUR = 0.55;

// TK tractor pull — "gravity well" attractor (pull mode)
const tractorWaves = [];           // active pull waves
const tractorMeshes = [];          // visual ring pool
const TRACTOR = { dur: 0.9, maxR: 11, accel: 46, pool: 2 };

// ============================================================
// TK shockwaves — radial knockback from the aim point
// ============================================================
function initShockwaves() {
  const geo = new THREE.RingGeometry(0.94, 1, 64);
  geo.rotateX(-Math.PI / 2);
  for (let i = 0; i < SHOCK_POOL_SIZE; i++) {
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      color: 0x9ff3ff, transparent: true, opacity: 0,
      depthWrite: false, side: THREE.DoubleSide,
    }));
    mesh.visible = false;
    mesh.frustumCulled = false;
    scene.add(mesh);
    shockwaves.push({ mesh, active: false, t: 0, dur: SHOCK_DUR, maxR: SHOCK_MAX_R, affected: new Set() });
  }
}

function pointInCollision(x, y, z) {
  let inside = false;
  forEachCollisionBox(x, x, z, z, (b) => {
    if (x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ && y > b.y0 && y < b.y1) {
      inside = true;
      return false;
    }
    return true;
  });
  if (!inside && typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER && MASTER_PLANNER.isInsideBuildingOBB) {
    const hitB = MASTER_PLANNER.isInsideBuildingOBB(x, z, 0.05);
    if (hitB) {
      const gy = typeof heightAt === 'function' ? heightAt(x, z) : 0;
      if (y >= gy - 0.5 && y <= gy + (hitB.y1 || 40) + 1.0) inside = true;
    }
  }
  return inside;
}

// Aim fallback for RMB when no TK target is under the crosshair:
// march the view ray to terrain or a building/gate surface.
function shockwaveAimPoint(maxDist) {
  camera.getWorldPosition(_swPos);
  camera.getWorldDirection(_swDir);
  let px = _swPos.x, py = _swPos.y, pz = _swPos.z;
  const step = 0.55;
  for (let d = step; d <= maxDist; d += step) {
    const x = _swPos.x + _swDir.x * d;
    const y = _swPos.y + _swDir.y * d;
    const z = _swPos.z + _swDir.z * d;
    if (pointInCollision(x, y, z)) return new THREE.Vector3(px, py, pz);
    if (y < heightAt(x, z) + 0.05) return new THREE.Vector3(x, y, z);
    px = x; py = y; pz = z;
  }
  return new THREE.Vector3(px, py, pz);
}

function damageTerrain(x, z, r, depth) {
  if (typeof addTerrainCrater !== 'function') return;
  if (terrainCrates.length >= 96) {
    const old = terrainCrates.shift();
    if (typeof deformTerrainChunks === 'function') deformTerrainChunks(old.x, old.z, old.r + 1);
  }
  addTerrainCrater(x, z, r, depth);
  if (typeof deformTerrainChunks === 'function') deformTerrainChunks(x, z, r + 1);
  fxImpact(x, heightAt(x, z) + 0.3, z, 8);
}

function environmentShockwave(point, maxR, skip, dmg) {
  if (!point) return;
  const w = shockwaves.find(w => !w.active) || shockwaves[0];
  w.active = true;
  w.t = 0;
  w.affected.clear();
  if (skip) w.affected.add(skip); // aimed target already paid its damage
  w.maxR = Math.min(maxR || SHOCK_MAX_R, SHOCK_MAX_R); // mastery-scaled, capped
  w.dmg = dmg || 0; // only the player's push hurts — boss slams stay knockback-only
  w.ox = point.x; w.oy = point.y; w.oz = point.z;
  w.mesh.position.set(point.x, point.y + 0.14, point.z);
  w.mesh.visible = true;
  if (point.y < heightAt(point.x, point.z) + 2.5) damageTerrain(point.x, point.z, 2.4, 0.3);
  fxSparks(point.x, point.y + 0.4, point.z);
  audioShove();
}

function waveRadius(w) {
  const k = Math.min(1, w.t / w.dur);
  return w.maxR * (1 - Math.pow(1 - k, 2.4));
}

function updateShockwaves(dt) {
  for (const w of shockwaves) {
    if (!w.active) continue;
    w.t += dt;
    const k = Math.min(1, w.t / w.dur);
    const r = waveRadius(w);
    w.mesh.scale.set(r, 1, r); // ring geometry is pre-rotated into XZ
    w.mesh.material.opacity = (1 - k) * 0.85;
    applyShockwave(w, r, dt);
    if (k >= 1) {
      w.active = false;
      w.mesh.visible = false;
    }
  }
}

function applyShockwave(w, radius, dt) {
  const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
  const ox = w.ox, oy = w.oy, oz = w.oz;
  const inBand = (y) => y > oy - 1.4 && y < oy + 4.4;

  // player self-launch — strongest when the wave starts underfoot
  if (!player.dead && inBand(player.pos.y + 0.9)) {
    const dx = player.pos.x - ox, dz = player.pos.z - oz;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist <= radius && !w.affected.has('player')) {
      w.affected.add('player');
      const fall = Math.max(0, 1 - dist / w.maxR);
      const dirx = dist > 0.05 ? dx / dist : 0;
      const dirz = dist > 0.05 ? dz / dist : 0;
      player.vel.y = Math.max(player.vel.y, 7.4 + 9 * fall);
      player.vel.x += dirx * (1.5 + 5 * fall);
      player.vel.z += dirz * (1.5 + 5 * fall);
      player.grounded = false;
      shakeCamera(0.12);
    }
  }

  // dynamic props
  for (const rec of propBodies) {
    if (rec.dead || w.affected.has(rec) || rec.body.type === CANNON.Body.KINEMATIC) continue;
    const p = rec.body.position;
    if (!inBand(p.y)) continue;
    const dx = p.x - ox, dz = p.z - oz;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist > radius) continue;
    w.affected.add(rec);
    const fall = Math.max(0, 1 - dist / w.maxR);
    const dirx = dist > 0.05 ? dx / dist : 0;
    const dirz = dist > 0.05 ? dz / dist : 0;
    const power = (7 + 42 / (rec.mass + 10)) * fall;
    rec.body.wakeUp();
    rec.body.velocity.x += dirx * power;
    rec.body.velocity.y += power * 0.85 + 2 * fall;
    rec.body.velocity.z += dirz * power;
    rec.body.angularVelocity.x += (Math.random() - 0.5) * 5;
    rec.body.angularVelocity.z += (Math.random() - 0.5) * 5;
  }

  // instanced world-dressing micro-props — activate & blast loose on demand
  if (typeof microPropApplyRadialForce === 'function') {
    microPropApplyRadialForce(ox, oy, oz, radius, w.maxR, 'shockwave', 0, w);
  }
  if (typeof toppleClusterApplyRadialForce === 'function') {
    toppleClusterApplyRadialForce(ox, oy, oz, radius, w.maxR, 'shockwave', 0, w);
  }
  if (typeof fragileFixtureApplyRadialForce === 'function') {
    fragileFixtureApplyRadialForce(ox, oy, oz, radius, w.maxR, 'shockwave', 0, w);
  }

  // nature — shockwaves can uproot parked trees/rocks/bushes too
  for (const rec of natureRecords) {
    if (rec.dead || w.affected.has(rec) || rec.state === 'held') continue;
    if (rec._body && rec._body.type === CANNON.Body.KINEMATIC) continue;
    const np = rec._body ? rec._body.position : rec.pos;
    if (!inBand(np.y)) continue;
    const dx = np.x - ox, dz = np.z - oz;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist > radius) continue;
    w.affected.add(rec);
    const fall = Math.max(0, 1 - dist / w.maxR);
    const dirx = dist > 0.05 ? dx / dist : 0;
    const dirz = dist > 0.05 ? dz / dist : 0;
    const power = (8 + 50 / (rec.mass + 8)) * fall;
    ensureNatureBody(rec);
    const b = rec.body;
    b.type = CANNON.Body.DYNAMIC;
    b.allowSleep = true;
    rec.state = 'dynamic';
    rec.restT = 0;
    b.velocity.x += dirx * power;
    b.velocity.y += power * 0.9 + 2.5 * fall;
    b.velocity.z += dirz * power;
    b.angularVelocity.x += (Math.random() - 0.5) * 6;
    b.angularVelocity.z += (Math.random() - 0.5) * 6;
  }

  // drones get startled into stun and knocked away
  if (typeof drones !== 'undefined') {
    for (const d of drones) {
      if (d.mode === 'dead' || d.mode === 'held' || w.affected.has(d)) continue;
      const p = d.body.position;
      if (!inBand(p.y)) continue;
      const dx = p.x - ox, dz = p.z - oz;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > radius) continue;
      w.affected.add(d);
      const fall = Math.max(0, 1 - dist / w.maxR);
      const dirx = dist > 0.05 ? dx / dist : 0;
      const dirz = dist > 0.05 ? dz / dist : 0;
      stunDrone(d, 1.1);
      if (w.dmg && typeof damageDrone === 'function') damageDrone(d, w.dmg, p);
      const power = (8 + 30 / 20) * fall;
      d.body.velocity.x += dirx * power;
      d.body.velocity.y += power * 0.8 + 3 * fall;
      d.body.velocity.z += dirz * power;
    }
  }

  // ground enemies — TK shockwaves hurt them directly
  if (typeof enemies !== 'undefined' && typeof damageEnemy === 'function') {
    for (const e of enemies) {
      if (e.dead || w.affected.has(e)) continue;
      const p = e.body.position;
      if (!inBand(p.y)) continue;
      const dx = p.x - ox, dz = p.z - oz;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > radius) continue;
      w.affected.add(e);
      const fall = Math.max(0, 1 - dist / w.maxR);
      const dirx = dist > 0.05 ? dx / dist : 0;
      const dirz = dist > 0.05 ? dz / dist : 0;
      // Route through enemyPush so radial push triggers 'push' TK state + physics tumble
      const pushSpd = 9 + 14 * fall;
      if (typeof enemyPush === 'function') {
        enemyPush(e, dirx * pushSpd, 3.0 + 3.2 * fall, dirz * pushSpd, w.dmg || 0, p);
      } else {
        if (w.dmg && typeof damageEnemy === 'function') damageEnemy(e, w.dmg, p);
        e.kbx = (e.kbx || 0) + dirx * pushSpd;
        e.kbz = (e.kbz || 0) + dirz * pushSpd;
        e.kbT = 0.7;
      }
    }
  }

  // enforcer vehicles — shockwaves jolt and damage cruisers within radius
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (const c of cars) {
      if (!c || c.dead || c.held || w.affected.has(c) || !c.body) continue;
      const p = c.body.position;
      if (!inBand(p.y)) continue;
      const dx = p.x - ox, dz = p.z - oz;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > radius) continue;
      w.affected.add(c);
      const fall = Math.max(0, 1 - dist / w.maxR);
      const dirx = dist > 0.05 ? dx / dist : 0;
      const dirz = dist > 0.05 ? dz / dist : 0;
      const power = (6 + 9 * fall);
      c.body.velocity.x += dirx * power;
      c.body.velocity.y = Math.max(c.body.velocity.y || 0, 2.2 + 2.6 * fall);
      c.body.velocity.z += dirz * power;
      c.flying = true;
      c.flyT = 0;
      if (w.dmg && typeof damageCar === 'function') damageCar(c, w.dmg * (1.2 + fall), p);
    }
  }

  // building blocks — glass breaks from Lv 1; structural masonry unlocks at TK Lv 21+
  const structOpen = (typeof tkStructuralUnlocked !== 'function') || tkStructuralUnlocked();
  for (const rec of buildingRecords) {
    if (rec.dead) continue;
    for (const block of rec.blocks) {
      if (block.state !== 'static' || w.affected.has(block)) continue;
      if (!structOpen && block.mat !== 'glass') continue;
      const p = block.body ? block.body.position : block.pos;
      if (!inBand(p.y)) continue;
      const dx = p.x - ox, dz = p.z - oz;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > radius) continue;
      w.affected.add(block);
      const fall = Math.max(0, 1 - dist / w.maxR);
      const dirx = dist > 0.05 ? dx / dist : 0;
      const dirz = dist > 0.05 ? dz / dist : 0;
      pendingBuildingHits.push({ block, dx: dirx, dy: 0.35, dz: dirz, speed: 8 + 22 * fall });
    }
  }

  // modular physics-driven Master Planner structural assemblies (columns, slabs, exterior wall panels)
  if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
      STRUCTURAL_ASSEMBLIES.getAssemblies && STRUCTURAL_ASSEMBLIES.getAssemblies().length > 0) {
    STRUCTURAL_ASSEMBLIES.applyRadialForce(ox, oy, oz, radius, w.maxR, 'shockwave', stepDt, w);
  } else if (structOpen && typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE && VORONOI_FRACTURE.applyRadialForce) {
    VORONOI_FRACTURE.applyRadialForce(ox, oy, oz, radius, w.maxR, 'shockwave', stepDt, w);
  }
}

// ============================================================
// TK tractor pull — pull-mode gravity well. Everything physical
// (player included) gets dragged toward the aim point for ~0.9 s.
// ============================================================
function initTractors() {
  const geo = new THREE.RingGeometry(0.88, 1, 48);
  geo.rotateX(-Math.PI / 2);
  for (let i = 0; i < TRACTOR.pool; i++) {
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      color: 0xb47dff, transparent: true, opacity: 0,
      depthWrite: false, side: THREE.DoubleSide,
    }));
    mesh.visible = false;
    mesh.frustumCulled = false;
    scene.add(mesh);
    tractorMeshes.push(mesh);
  }
}

function environmentTractor(point, maxR) {
  if (!point) return;
  if (tractorWaves.length >= TRACTOR.pool) {
    const old = tractorWaves.shift();
    old.mesh.visible = false;
    old.mesh.userData.busy = false;
  }
  const mesh = tractorMeshes.find(m => !m.userData.busy);
  if (!mesh) return;
  mesh.userData.busy = true;
  const R = Math.min(maxR || TRACTOR.maxR, TRACTOR.maxR); // mastery-scaled, capped
  mesh.position.set(point.x, point.y + 0.12, point.z);
  mesh.scale.set(R, 1, R);
  mesh.visible = true;
  tractorWaves.push({
    mesh, t: 0, dur: TRACTOR.dur, maxR: R,
    ox: point.x, oy: point.y, oz: point.z, affected: new Set(),
  });
  fxSparks(point.x, point.y + 0.4, point.z);
  audioShove();
}

// acceleration vector toward the wave center, or null when out of range
const _ta = new THREE.Vector3();
function tractorAccel(w, px, py, pz) {
  const dx = w.ox - px, dy = w.oy - py, dz = w.oz - pz;
  const d2 = dx * dx + dy * dy + dz * dz;
  if (d2 > w.maxR * w.maxR || d2 < 0.25) return null;
  const d = Math.sqrt(d2);
  const k = w.t / w.dur;
  const env = Math.min(1, w.t / 0.12) * (1 - Math.max(0, (k - 0.55) / 0.45)); // ramp in, fade out
  const fall = 1 - d / w.maxR;
  const s = TRACTOR.accel * env * (0.35 + 0.65 * fall);
  _ta.set(dx / d * s, dy / d * s, dz / d * s);
  return _ta;
}

function applyTractor(w, dt) {
  const k = w.t / w.dur;

  // the player — pulled toward the point like everything else
  if (!player.dead) {
    const a = tractorAccel(w, player.pos.x, player.pos.y + 0.9, player.pos.z);
    if (a) player.trac.add(a);
  }

  // dynamic props — wake sleepers so the pull actually moves them
  for (const rec of propBodies) {
    if (rec.dead || rec.body.type === CANNON.Body.KINEMATIC) continue;
    const p = rec.body.position;
    const a = tractorAccel(w, p.x, p.y, p.z);
    if (!a) continue;
    rec.body.wakeUp();
    rec.body.velocity.x += a.x * dt;
    rec.body.velocity.y += a.y * dt;
    rec.body.velocity.z += a.z * dt;
  }

  // instanced world-dressing micro-props — activate & drag into gravity well on demand
  if (typeof microPropApplyRadialForce === 'function') {
    microPropApplyRadialForce(w.ox, w.oy, w.oz, w.maxR, w.maxR, 'tractor', dt, w);
  }
  if (typeof toppleClusterApplyRadialForce === 'function') {
    toppleClusterApplyRadialForce(w.ox, w.oy, w.oz, w.maxR, w.maxR, 'tractor', dt, w);
  }
  if (typeof fragileFixtureApplyRadialForce === 'function') {
    fragileFixtureApplyRadialForce(w.ox, w.oy, w.oz, w.maxR, w.maxR, 'tractor', dt, w);
  }

  // nature — parked trees/rocks/bushes get plowed loose toward the point
  for (const rec of natureRecords) {
    if (rec.dead || rec.state === 'held') continue;
    if (rec._body && rec._body.type === CANNON.Body.KINEMATIC) continue;
    const np = rec._body ? rec._body.position : rec.pos;
    const a = tractorAccel(w, np.x, np.y, np.z);
    if (!a) continue;
    if (!rec.bodyAdded) {
      ensureNatureBody(rec);
      rec.body.type = CANNON.Body.DYNAMIC;
      rec.body.allowSleep = true;
      rec.state = 'dynamic';
      rec.restT = 0;
    }
    const b = rec.body;
    b.velocity.x += a.x * dt;
    b.velocity.y += a.y * dt;
    b.velocity.z += a.z * dt;
  }

  // drones — hovering ones are startled loose, then dragged
  if (typeof drones !== 'undefined' && typeof stunDrone === 'function') {
    for (const d of drones) {
      if (d.mode === 'dead' || d.mode === 'held' || w.affected.has(d)) continue;
      const p = d.body.position;
      const a = tractorAccel(w, p.x, p.y, p.z);
      if (!a) continue;
      if (d.mode === 'hover') {
        w.affected.add(d);
        stunDrone(d, Math.max(0.2, w.dur - w.t));
      }
      d.body.velocity.x += a.x * dt;
      d.body.velocity.y += a.y * dt;
      d.body.velocity.z += a.z * dt;
    }
  }

  // enemies — steering channels get overridden toward the point
  if (typeof enemies !== 'undefined') {
    for (const e of enemies) {
      if (e.dead || e.held) continue;
      const p = e.body.position;
      const a = tractorAccel(w, p.x, p.y, p.z);
      if (!a) continue;
      const al = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) || 1;
      const spd = al * 0.35; // accel magnitude → sustained pull speed (~16 max)
      e.kbx = a.x / al * spd;
      e.kbz = a.z / al * spd;
      e.vy = a.y / al * spd;
      e.kbT = Math.max(e.kbT || 0, w.dur - w.t);
    }
  }

  // enforcer vehicles — pull cruisers toward the gravity well
  if (typeof cars !== 'undefined' && Array.isArray(cars)) {
    for (const c of cars) {
      if (!c || c.dead || c.held || !c.body) continue;
      const p = c.body.position;
      const a = tractorAccel(w, p.x, p.y, p.z);
      if (!a) continue;
      c.body.velocity.x += a.x * dt * 0.42;
      c.body.velocity.y += Math.max(0, a.y * dt * 0.35 + 1.4 * dt);
      c.body.velocity.z += a.z * dt * 0.42;
      c.flying = true;
    }
  }

  // building blocks — dynamic rubble is dragged; static blocks pop loose
  // inward (same activation path the shockwave uses, opposite direction)
  for (const rec of buildingRecords) {
    if (rec.dead) continue;
    for (const block of rec.blocks) {
      const p = block.body ? block.body.position : block.pos;
      if (block.state === 'static') {
        if (w.affected.has(block)) continue;
        const dx = w.ox - p.x, dy = w.oy - p.y, dz = w.oz - p.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > w.maxR * w.maxR || d2 < 0.25) continue;
        const d = Math.sqrt(d2);
        const fall = 1 - d / w.maxR;
        if (fall < 0.25) continue;
        w.affected.add(block);
        pendingBuildingHits.push({
          block,
          dx: dx / d, dy: dy / d, dz: dz / d,
          speed: 6 + 14 * fall * Math.min(1, k * 2),
        });
      } else if (block.state === 'dynamic') {
        const a = tractorAccel(w, p.x, p.y, p.z);
        if (!a) continue;
        block.body.wakeUp();
        block.body.velocity.x += a.x * dt;
        block.body.velocity.y += a.y * dt;
        block.body.velocity.z += a.z * dt;
      }
    }
  }

  // modular physics-driven Master Planner structural assemblies (columns, slabs, exterior wall panels)
  if (typeof STRUCTURAL_ASSEMBLIES !== 'undefined' && STRUCTURAL_ASSEMBLIES &&
      STRUCTURAL_ASSEMBLIES.getAssemblies && STRUCTURAL_ASSEMBLIES.getAssemblies().length > 0) {
    STRUCTURAL_ASSEMBLIES.applyRadialForce(w.ox, w.oy, w.oz, w.maxR, w.maxR, 'pull', dt, w);
  } else if (typeof VORONOI_FRACTURE !== 'undefined' && VORONOI_FRACTURE && VORONOI_FRACTURE.applyRadialForce) {
    VORONOI_FRACTURE.applyRadialForce(w.ox, w.oy, w.oz, w.maxR, w.maxR, 'pull', dt, w);
  }
}

function updateTractors(dt) {
  player.trac.set(0, 0, 0); // accumulates this frame's pull; consumed next updatePlayer
  for (let i = tractorWaves.length - 1; i >= 0; i--) {
    const w = tractorWaves[i];
    w.t += dt;
    const k = w.t / w.dur;
    if (k >= 1) {
      w.mesh.visible = false;
      w.mesh.userData.busy = false;
      tractorWaves.splice(i, 1);
      continue;
    }
    // ring implodes inward as the well "collapses"
    const r = w.maxR * (1 - 0.85 * k);
    w.mesh.scale.set(r, 1, r);
    w.mesh.material.opacity = 0.7 * (1 - k) * Math.min(1, w.t / 0.1 + 0.3);
    applyTractor(w, dt);
  }
}
