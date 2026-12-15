// ============================================================
// drones.js — neutral "survey motes": hovering robots that flee
// the player. Fully telekinesis-compatible — grab them, yeet them
// at things, watch them tumble and recover. No combat; they are
// moving target practice and environmental toys.
// ============================================================

const drones = [];
const DRONE_GEO = {};

// ---------- construction + spawn ----------
function initDrones() {
  const R = DRONE.radius;
  DRONE_GEO.body = new THREE.IcosahedronGeometry(R * 0.85, 0);
  DRONE_GEO.belly = new THREE.SphereGeometry(R * 0.55, 10, 8);
  DRONE_GEO.eye = new THREE.SphereGeometry(0.13, 10, 8);
  DRONE_GEO.eyeRing = new THREE.TorusGeometry(0.19, 0.022, 6, 14);
  DRONE_GEO.ring = new THREE.TorusGeometry(R * 1.15, 0.045, 6, 20);
  DRONE_GEO.pod = new THREE.CylinderGeometry(0.085, 0.11, 0.42, 8);
  DRONE_GEO.podGlow = new THREE.SphereGeometry(0.06, 8, 6);
  DRONE_GEO.rotor = new THREE.CylinderGeometry(0.17, 0.17, 0.018, 12);
  DRONE_GEO.mast = new THREE.CylinderGeometry(0.018, 0.018, 0.34, 6);
  DRONE_GEO.tip = new THREE.SphereGeometry(0.05, 8, 6);
  DRONE_GEO.fin = new THREE.ConeGeometry(0.08, 0.3, 6);

  // brushed-metal hull from the PolyHaven plate set, dark gunmetal trim
  const hullMat = phSurfMat('metal_plate', { color: 0x8d99a8, metalness: 0.55, roughness: 0.55 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x232a33, roughness: 0.6, metalness: 0.5 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x6ff2ff });
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x2a7f96, transparent: true, opacity: 0.8 });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0x54e8ff, transparent: true, opacity: 0.9 });
  const tipMat = new THREE.MeshBasicMaterial({ color: 0xffd27a });

  for (const d of DRONES) {
    const gy = heightAt(d.x, d.z);
    const home = new CANNON.Vec3(d.x, gy + d.h, d.z);

    const group = new THREE.Group();
    const body = new THREE.Mesh(DRONE_GEO.body, hullMat);
    body.castShadow = true;
    group.add(body);

    // belly sensor plate
    const belly = new THREE.Mesh(DRONE_GEO.belly, darkMat);
    belly.scale.set(1, 0.45, 1);
    belly.position.set(0, -R * 0.5, 0);
    group.add(belly);

    // forward eye lens + emitter ring
    const eye = new THREE.Mesh(DRONE_GEO.eye, eyeMat);
    eye.position.set(0, 0.04, R * 0.72);
    const eyeRing = new THREE.Mesh(DRONE_GEO.eyeRing, darkMat);
    eyeRing.position.copy(eye.position);
    group.add(eye, eyeRing);

    // equator ring (spins) + tail fin
    const ring = new THREE.Mesh(DRONE_GEO.ring, ringMat);
    ring.rotation.x = Math.PI / 2;
    const fin = new THREE.Mesh(DRONE_GEO.fin, darkMat);
    fin.position.set(0, R * 0.55, -R * 0.55);
    fin.rotation.x = -0.5;
    group.add(ring, fin);

    // twin thruster pods with glow nozzles
    const rotors = [];
    for (const s of [-1, 1]) {
      const pod = new THREE.Mesh(DRONE_GEO.pod, hullMat);
      pod.rotation.z = Math.PI / 2;
      pod.position.set(s * (R * 0.95), -R * 0.1, 0);
      const nozzle = new THREE.Mesh(DRONE_GEO.podGlow, glowMat);
      nozzle.position.set(s * (R * 0.95), -R * 0.34, 0);
      group.add(pod, nozzle);

      // rotor mast + disc on the upper hull
      const mast = new THREE.Mesh(DRONE_GEO.mast, darkMat);
      mast.position.set(s * R * 0.4, R * 0.62, -R * 0.15);
      const rotor = new THREE.Mesh(DRONE_GEO.rotor, darkMat);
      rotor.position.set(s * R * 0.4, R * 0.8, -R * 0.15);
      group.add(mast, rotor);
      rotors.push(rotor);
    }

    // antenna + beacon tip
    const mast = new THREE.Mesh(DRONE_GEO.mast, darkMat);
    mast.position.set(0, R * 0.72, -R * 0.3);
    const tip = new THREE.Mesh(DRONE_GEO.tip, tipMat);
    tip.position.set(0, R * 0.9, -R * 0.3);
    group.add(mast, tip);

    // Compact static non-spinning hull parts by material (cuts 16 -> 6 draw calls/drone)
    if (typeof mergeStaticGeos === 'function') {
      const moving = new Set([ring, ...rotors]);
      group.updateMatrixWorld(true);
      const buckets = new Map();
      const removeList = [];
      for (const ch of [...group.children]) {
        if (!ch.isMesh || moving.has(ch) || !ch.geometry) continue;
        const g = ch.geometry;
        const sig = Object.keys(g.attributes).sort().join(',');
        const k = ch.material.uuid + '|' + sig;
        let b = buckets.get(k);
        if (!b) { b = { mat: ch.material, cast: false, geos: [] }; buckets.set(k, b); }
        if (ch.castShadow) b.cast = true;
        b.geos.push((g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(ch.matrix));
        removeList.push(ch);
      }
      if (buckets.size && removeList.length > buckets.size) {
        const built = [];
        let ok = true;
        for (const b of buckets.values()) {
          const mg = mergeStaticGeos(b.geos);
          for (const g of b.geos) g.dispose();
          if (!mg) { ok = false; break; }
          const m = new THREE.Mesh(mg, b.mat);
          m.castShadow = b.cast;
          built.push(m);
        }
        if (ok) {
          for (const ch of removeList) group.remove(ch);
          for (const m of built) group.add(m);
        }
      }
    }

    scene.add(group);

    const cbody = new CANNON.Body({
      mass: 12,
      shape: new CANNON.Sphere(DRONE.radius),
      position: home.clone(),
    });
    cbody.type = CANNON.Body.KINEMATIC;
    cbody.allowSleep = false;
    PHYS_WORLD.addBody(cbody);

    const drone = {
      group, body: cbody, home, ring, rotors,
      hp: DRONE.hp, maxHp: DRONE.hp,
      mode: 'hover',        // hover | stun | held | dead
      stunT: 0, respawnT: 0,
      t: Math.random() * 10,
      wanderA: Math.random() * Math.PI * 2,
    };
    cbody.__drone = drone;
    group.traverse(o => { o.userData.drone = drone; });
    cbody.addEventListener('collide', (e) => onDroneCollide(drone, e));
    drones.push(drone);
  }
}

// ---------- damage / death / stun ----------
function onDroneCollide(drone, e) {
  if (drone.mode === 'dead' || drone.mode === 'held') return;
  const contact = e.contact;
  if (!contact || !contact.getImpactVelocityAlongNormal) return;
  const impact = Math.abs(contact.getImpactVelocityAlongNormal());
  if (impact < 8) return;
  damageDrone(drone, (impact - 6) * 1.4, e.body && e.body.position);
}

function damageDrone(drone, dmg, atPos) {
  if (drone.mode === 'dead') return;
  drone.hp -= dmg;
  if (atPos) fxSparks(atPos.x, atPos.y, atPos.z);
  audioTick();
  if (drone.hp <= 0) killDrone(drone);
  else if (drone.mode === 'hover' && dmg > 8) stunDrone(drone, 1.4);
}

function killDrone(drone) {
  drone.mode = 'dead';
  drone.respawnT = DRONE.respawnTime;
  drone.body.type = CANNON.Body.STATIC;
  drone.body.position.set(0, -9999, 0);
  drone.body.velocity.set(0, 0, 0);
  drone.group.visible = false;
  fxExplosion(drone.home.x, drone.home.y, drone.home.z, true); // small poof variant
  audioBreak();
  awardTkXp(20);
}

function stunDrone(drone, t) {
  if (drone.mode === 'dead' || drone.mode === 'held') return;
  drone.mode = 'stun';
  drone.stunT = t;
  drone.body.type = CANNON.Body.DYNAMIC;
}

// TK hooks (called from tk.js)
function droneGrab(drone) {
  drone.mode = 'held';
  drone.body.wakeUp();
}
function droneRelease(drone, speed) {
  if (drone.mode !== 'held') return;
  if (speed > 7) stunDrone(drone, DRONE.stunTime);
  else {
    drone.mode = 'hover';
    drone.body.type = CANNON.Body.KINEMATIC;
  }
}
function droneAlive(drone) { return drone.mode !== 'dead'; }

// barrel explosions hurt drones too
function onExplosion(x, y, z, R) {
  for (const d of drones) {
    if (d.mode === 'dead') continue;
    const dx = d.body.position.x - x, dy = d.body.position.y - y, dz = d.body.position.z - z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist < R) {
      damageDrone(d, 45 * (1 - dist / R), d.body.position);
      if (d.mode !== 'dead' && d.mode !== 'held') {
        // singed — pop upward and wobble
        d.body.velocity.set((dx / (dist + 0.01)) * 8, 7, (dz / (dist + 0.01)) * 8);
        stunDrone(d, 1.2);
      }
    }
  }
}

// ---------- hover AI + per-frame ----------
function updateDrones(dt, playerPos, time) {
  for (const d of drones) {
    const b = d.body;
    d.t += dt;
    // NaN recovery — a poisoned body (bad collision push, bad throw)
    // would otherwise stay broken forever and can't be raycast-grabbed
    if (d.mode !== 'dead' && !isFinite(b.position.x + b.position.y + b.position.z + b.velocity.x + b.velocity.y + b.velocity.z)) {
      b.position.copy(d.home);
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      d.group.position.copy(d.home);
    }

    // respawn
    if (d.mode === 'dead') {
      d.respawnT -= dt;
      if (d.respawnT <= 0) {
        d.mode = 'hover';
        d.hp = d.maxHp;
        b.type = CANNON.Body.KINEMATIC;
        b.position.copy(d.home);
        b.velocity.set(0, 0, 0);
        d.group.visible = true;
        fxSparks(d.home.x, d.home.y, d.home.z);
      }
      continue;
    }

    // never let a drone sink into the terrain (cannon has no heightfield)
    const groundClear = heightAt(b.position.x, b.position.z) + DRONE.radius * 0.7;
    if (b.position.y < groundClear) b.position.y = groundClear;

    // sync visual + distance/shadow culling
    const ddx = b.position.x - playerPos.x, ddz = b.position.z - playerPos.z;
    const dd2 = ddx * ddx + ddz * ddz;
    const maxVis = (typeof gfxPreset === 'function') ? gfxPreset().enemyStream : 140;
    const vis = (d.mode === 'held') || dd2 < maxVis * maxVis;
    if (d.group.visible !== vis) d.group.visible = vis;
    d.group.position.copy(b.position);
    d.group.quaternion.copy(b.quaternion);
    if (vis) {
      d.ring.rotation.z += dt * 2.5;                     // equator ring spin
      for (const r of d.rotors) r.rotation.y += dt * 30; // rotor discs
      const wantSh = dd2 < 48 * 48;
      if (d._sh !== wantSh) {
        d._sh = wantSh;
        for (const ch of d.group.children) if (ch.isMesh && ch.material && ch.material.isMeshStandardMaterial) ch.castShadow = wantSh;
      }
    }

    if (d.mode === 'held') continue; // TK drives the body

    if (d.mode === 'stun') {
      d.stunT -= dt;
      // bounce off the ground + crash damage
      const gh = heightAt(b.position.x, b.position.z) + DRONE.radius;
      if (b.position.y <= gh + 0.01 && b.velocity.y < 0) {
        const impact = -b.velocity.y;
        b.position.y = gh;
        b.velocity.y = impact > 2 ? impact * 0.35 : 0;
        b.velocity.x *= 0.7; b.velocity.z *= 0.7;
        if (impact > 5 && !d.crashChecked) {
          damageDrone(d, impact * 0.9, b.position);
          d.crashChecked = true;
        }
      }
      if (b.position.y > gh + 0.5) d.crashChecked = false;
      if (d.stunT <= 0) {
        d.mode = 'hover';
        b.type = CANNON.Body.KINEMATIC;
        b.velocity.set(0, 4, 0); // lift off
      }
      continue;
    }

    // ---- hover AI ----
    const p = b.position;
    const gh = heightAt(p.x, p.z);
    const minY = gh + DRONE.hoverMin, maxY = gh + DRONE.hoverMax;

    // flee player
    const pdx = p.x - playerPos.x, pdz = p.z - playerPos.z;
    const pd = Math.sqrt(pdx * pdx + pdz * pdz);
    let tx = d.home.x + Math.cos(d.wanderA + d.t * 0.3) * 6;
    let tz = d.home.z + Math.sin(d.wanderA + d.t * 0.3) * 6;
    let ty = d.home.y + Math.sin(d.t * 1.3) * 1.2;
    if (pd < DRONE.fleeRange) {
      tx = p.x + (pdx / (pd + 0.01)) * 18;
      tz = p.z + (pdz / (pd + 0.01)) * 18;
      ty = p.y + 4;
    }
    ty = Math.max(minY, Math.min(maxY, ty));

    // don't fly through buildings — climb over instead
    const ax = p.x + (tx - p.x) * 0.15, az = p.z + (tz - p.z) * 0.15;
    forEachCollisionBox(ax, ax, az, az, (bld) => {
      if (ax > bld.minX && ax < bld.maxX && az > bld.minZ && az < bld.maxZ &&
          ty > bld.y0 && ty < bld.y1) { ty = bld.y1 + 2; return false; }
      return true;
    });

    // steer velocity toward target, capped
    let vx = (tx - p.x) * 1.6, vy = (ty - p.y) * 1.6, vz = (tz - p.z) * 1.6;
    const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const max = DRONE.speed;
    if (sp > max) { vx = vx / sp * max; vy = vy / sp * max; vz = vz / sp * max; }
    b.velocity.set(vx, vy, vz);
    // face travel direction
    if (sp > 0.5) {
      const targetYaw = Math.atan2(vx, vz);
      let dyaw = targetYaw - d.group.rotation.y;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      d.group.rotation.y += dyaw * Math.min(1, dt * 6);
    }
    // keep inside world
    if (Math.abs(p.x) > WORLD_HALF - 20) b.velocity.x -= Math.sign(p.x) * 10 * dt * 10;
    if (Math.abs(p.z) > WORLD_HALF - 20) b.velocity.z -= Math.sign(p.z) * 10 * dt * 10;
  }
}

// ---------- lifecycle / hit-testing ----------
// restore every drone to its hover home, full hp, kinematic
function resetDrones() {
  for (const d of drones) {
    d.mode = 'hover';
    d.hp = d.maxHp;
    d.stunT = 0; d.respawnT = 0;
    d.crashChecked = false;
    const b = d.body;
    b.type = CANNON.Body.KINEMATIC;
    b.position.copy(d.home);
    b.velocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
    b.quaternion.set(0, 0, 0, 1);
    d.group.visible = true;
    d.group.position.copy(d.home);
  }
}

// raycast helper for TK — meshes carry userData.drone.
// All visible parts are aimable: the hull alone is a ~1m sphere while the
// rotors/pods/ring make the drone read ~2.5m wide — hull-only raycasts
// made off-center aim whiff entirely.
function droneHitMeshes() {
  const out = [];
  for (const d of drones) {
    if (d.mode === 'dead') continue;
    for (const m of d.group.children) if (m.isMesh) out.push(m);
  }
  return out;
}
