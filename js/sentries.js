// ============================================================
// sentries.js — Combine surveillance drones + the wanted/"spotted"
// system. Patrol craft fly the road net scanning for rebel
// signatures and for a WANTED player (heat > 0 from harming
// Combine units). A sustained sighting "reports" the player:
// heat spikes, a blip drops on the radar, and response units may
// spawn — the GTA-star / Payday-alertness loop. Sentries are NOT
// TK-able or damageable; they are the regime's persistent eyes.
// ============================================================
//
// FILE MAP:
//   sentry records + radar blips · route following (climb-over
//   AABBs) · scan/LOS perception · patrol/track/cool states ·
//   sentryCrime heat + wanted levels · response-unit dispatch ·
//   init/update/reset

const sentries = [];
const radarBlips = [];   // {x,z,ttl,color} — drawn by drawMinimap

// drop a radar blip — refreshes an existing one nearby instead of
// stacking duplicates every scan tick
function addRadarBlip(x, z, ttl, color) {
  for (const b of radarBlips) {
    const dx = b.x - x, dz = b.z - z;
    if (dx * dx + dz * dz < 16 && b.color === color) {
      b.ttl = Math.max(b.ttl, ttl);
      b.x = x; b.z = z;
      return;
    }
  }
  radarBlips.push({ x, z, ttl, color });
}

let _heat = 0, _lastCrimeT = -99, _now = 0;
let _responseCd = 0;
let _spottedUntil = -99; // performance.now()/1000 timestamp

// ---------- wanted / heat ----------

function sentryCrime(n) {
  _heat = Math.min(100, _heat + n);
  _lastCrimeT = _now;
  // occupation alert rides the same funnel — every Combine crime
  // (provoke, kill, SPOTTED report) tightens the city's response
  if (typeof occupationOnCrime === 'function') occupationOnCrime(n);
}
function wantedLevel() {
  if (_heat <= 0.5) return 0;
  return Math.min(WANTED.maxLevel, 1 + Math.floor(_heat / 35));
}
function sentrySpotted() { return _now < _spottedUntil; }

// distance to the nearest authored road segment — the "are the laws
// still looking for you" metric. Far from roads = faster decay.
function distToRoad(x, z) {
  let best = Infinity;
  for (const p of SETTLEMENT.paths) {
    let x0, z0, x1, z1;
    if (p.x !== undefined) { x0 = x1 = p.x; z0 = p.z0; z1 = p.z1; }
    else { x0 = p.x0; z0 = p.z0; x1 = p.x1; z1 = p.z1; }
    const dx = x1 - x0, dz = z1 - z0;
    const L2 = dx * dx + dz * dz || 1;
    let t = ((x - x0) * dx + (z - z0) * dz) / L2;
    t = Math.max(0, Math.min(1, t));
    const px = x0 + dx * t, pz = z0 + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) best = d;
  }
  return best;
}

// nearest point on the road net — response units stage on streets
function nearestRoadPoint(x, z) {
  let best = Infinity, bx = x, bz = z;
  for (const p of SETTLEMENT.paths) {
    let x0, z0, x1, z1;
    if (p.x !== undefined) { x0 = x1 = p.x; z0 = p.z0; z1 = p.z1; }
    else { x0 = p.x0; z0 = p.z0; x1 = p.x1; z1 = p.z1; }
    const dx = x1 - x0, dz = z1 - z0;
    const L2 = dx * dx + dz * dz || 1;
    let t = ((x - x0) * dx + (z - z0) * dz) / L2;
    t = Math.max(0, Math.min(1, t));
    const px = x0 + dx * t, pz = z0 + dz * t;
    const d = (px - x) * (px - x) + (pz - z) * (pz - z);
    if (d < best) { best = d; bx = px; bz = pz; }
  }
  return [bx, bz];
}

// ---------- sentry construction ----------

const SENTRY_GEO = {};
function initSentries() {
  SENTRY_GEO.body = new THREE.OctahedronGeometry(0.7, 0);
  SENTRY_GEO.eye = new THREE.SphereGeometry(0.2, 10, 8);
  SENTRY_GEO.fin = new THREE.ConeGeometry(0.28, 0.9, 6);
  SENTRY_GEO.gun = new THREE.CylinderGeometry(0.05, 0.06, 0.85, 8);
  SENTRY_GEO.wing = new THREE.BoxGeometry(0.9, 0.06, 0.42);
  SENTRY_GEO.pod = new THREE.CylinderGeometry(0.11, 0.14, 0.5, 8);
  SENTRY_GEO.rotor = new THREE.CylinderGeometry(0.2, 0.2, 0.02, 12);
  SENTRY_GEO.mast = new THREE.CylinderGeometry(0.02, 0.02, 0.4, 6);
  SENTRY_GEO.tip = new THREE.SphereGeometry(0.06, 8, 6);
  SENTRY_GEO.glow = new THREE.SphereGeometry(0.09, 8, 6);

  // Combine gunmetal — brushed plate texture tinted dark, red accents
  const bodyMat = phSurfMat('metal_plate', { color: 0x5d6468, metalness: 0.6, roughness: 0.5 });
  const gunMat = new THREE.MeshStandardMaterial({ color: 0x1d2126, roughness: 0.4, metalness: 0.7 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff4433 });
  const finMat = new THREE.MeshStandardMaterial({ color: 0x8a2f22, roughness: 0.6, metalness: 0.3, flatShading: true });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xff8844, transparent: true, opacity: 0.85 });
  const tipMat = new THREE.MeshBasicMaterial({ color: 0xff2222 });

  SENTRIES.forEach((route, ri) => {
    const group = new THREE.Group();
    const body = new THREE.Mesh(SENTRY_GEO.body, bodyMat);
    body.scale.set(1.15, 0.8, 1.15);
    const eye = new THREE.Mesh(SENTRY_GEO.eye, eyeMat);
    eye.position.set(0, -0.1, 0.62);
    const fin = new THREE.Mesh(SENTRY_GEO.fin, finMat);
    fin.rotation.x = Math.PI / 2;
    fin.position.set(0, 0.55, -0.4);
    group.add(body, eye, fin);

    // twin cannon barrels under the nose — this is a gunship, not a mote
    for (const s of [-1, 1]) {
      const gun = new THREE.Mesh(SENTRY_GEO.gun, gunMat);
      gun.rotation.x = Math.PI / 2;
      gun.position.set(s * 0.3, -0.42, 0.8);
      group.add(gun);
    }

    // swept wings + side thruster pods
    const rotors = [];
    for (const s of [-1, 1]) {
      const wing = new THREE.Mesh(SENTRY_GEO.wing, bodyMat);
      wing.position.set(s * 0.95, 0.12, -0.35);
      wing.rotation.y = s * 0.35;
      wing.rotation.z = s * -0.08;
      const pod = new THREE.Mesh(SENTRY_GEO.pod, gunMat);
      pod.rotation.z = Math.PI / 2;
      pod.position.set(s * 1.15, -0.05, -0.3);
      const glow = new THREE.Mesh(SENTRY_GEO.glow, glowMat);
      glow.position.set(s * 1.32, -0.08, -0.3);
      group.add(wing, pod, glow);

      // rotor mast + disc on the spine
      const mast = new THREE.Mesh(SENTRY_GEO.mast, gunMat);
      mast.position.set(s * 0.38, 0.72, 0.1);
      const rotor = new THREE.Mesh(SENTRY_GEO.rotor, gunMat);
      rotor.position.set(s * 0.38, 0.94, 0.1);
      group.add(mast, rotor);
      rotors.push(rotor);
    }

    // tail antenna + red beacon
    const mast = new THREE.Mesh(SENTRY_GEO.mast, gunMat);
    mast.position.set(0, 0.6, -0.75);
    const tip = new THREE.Mesh(SENTRY_GEO.tip, tipMat);
    tip.position.set(0, 0.82, -0.75);
    const belly = new THREE.Mesh(SENTRY_GEO.glow, glowMat);
    belly.position.set(0, -0.5, 0.3);
    belly.scale.setScalar(0.7);
    group.add(mast, tip, belly);

    scene.add(group);

    const p0 = route.pts[0];
    const gy = heightAt(p0[0], p0[1]);
    const cbody = new CANNON.Body({ mass: 0 });
    cbody.type = CANNON.Body.KINEMATIC;
    cbody.allowSleep = false;
    cbody.addShape(new CANNON.Sphere(1.4));
    cbody.position.set(p0[0], gy + route.h, p0[1]);
    PHYS_WORLD.addBody(cbody);

    const s = {
      group, body: cbody, route, rotors,
      wp: 1, dir: 1,                    // waypoint index + travel direction
      state: 'patrol',                  // patrol | track | cool
      target: null, trackT: 0, coolT: 0, loseT: 0,
      scanT: ri * 0.07,                 // stagger scan ticks
      reported: false, held: false,     // held = TK has the craft
      hitMeshes: [],
    };
    sentries.push(s);
    group.traverse(o => {
      o.userData.sentry = s;
      if (o.isMesh) s.hitMeshes.push(o);
    });
  });
}

// ---------- TK ----------
// Sentries are grabbable like survey motes: TK seizes the kinematic
// body, drives it while held, and hands it back on release — patrol
// and perception resume from wherever it was let go.
function sentryHitMeshes() {
  const out = [];
  for (const s of sentries) if (!s.held) out.push(...s.hitMeshes);
  return out;
}
function sentryGrab(s) { s.held = true; }
function sentryRelease(s) { s.held = false; }

// ---------- perception ----------

// 3D segment vs building AABB — returns true if the sight-line is blocked
function losBlocked(x0, y0, z0, x1, y1, z1) {
  if (typeof forEachCollisionBox !== 'function') return false;
  const minX = Math.min(x0, x1), maxX = Math.max(x0, x1);
  const minZ = Math.min(z0, z1), maxZ = Math.max(z0, z1);
  let blocked = false;
  forEachCollisionBox(minX, maxX, minZ, maxZ, (b) => {
    // slab test segment vs box [minX..maxX]×[y0..y1]×[minZ..maxZ]
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    let t0 = 0, t1 = 1, ok = true;
    const axes = [
      [x0, dx, b.minX, b.maxX],
      [y0, dy, b.y0, b.y1],
      [z0, dz, b.minZ, b.maxZ],
    ];
    for (const [o, d, lo, hi] of axes) {
      if (Math.abs(d) < 1e-8) { if (o < lo || o > hi) { ok = false; break; } continue; }
      let ta = (lo - o) / d, tb = (hi - o) / d;
      if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) { ok = false; break; }
    }
    if (ok && t0 < 1 && t1 > 0) { blocked = true; return false; }
    return true;
  });
  return blocked;
}

function sentryCanSee(s, tx, ty, tz, rangeMul) {
  const p = s.body.position;
  const rm = rangeMul || 1;
  const dx = tx - p.x, dy = ty - p.y, dz = tz - p.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d > SENTRY.scanRange * rm * SENTRY.loseMult) return false;
  if (Math.abs(dy) > SENTRY.scanVert + d * 0.4) return false;
  return !losBlocked(p.x, p.y, p.z, tx, ty, tz);
}

function nearestRebel(x, z, maxD) {
  let best = null, bd = maxD * maxD;
  for (const e of enemies) {
    if (e.dead || e.faction !== 'rebel') continue;
    const p = e.body.position;
    const dx = p.x - x, dz = p.z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bd) { bd = d2; best = e; }
  }
  return best;
}

// ---------- update ----------

function updateSentries(dt, time) {
  _now = time;

  // ---- heat decay: time + distance from the road net ----
  if (_heat > 0 && _now - _lastCrimeT > WANTED.graceT) {
    const near = distToRoad(player.pos.x, player.pos.z) < WANTED.farDist;
    _heat = Math.max(0, _heat - (near ? WANTED.decayNear : WANTED.decayFar) * dt);
  }
  _responseCd = Math.max(0, _responseCd - dt);

  // ---- stand-down: wanted display and occupation alert both cold —
  // provoked Combine units calm after a beat (re-damaging one re-provokes
  // it, so an active fight never breaks off mid-swing)
  if (_heat <= 0.5 && (typeof occupationLevel !== 'function' || occupationLevel() === 0)) {
    const calmT = performance.now() / 1000;
    for (const e of enemies) {
      if (e.dead || e.faction !== 'combine' || !e.provoked) continue;
      if (calmT - (e.provokedT || 0) < 8) continue;
      e.provoked = false;
    }
  }

  // ---- response units: escalation level 2+ keeps dispatching pairs.
  // escalationLevel() = max(wanted heat, occupation alert) — a city
  // tearing itself apart calls in the same kit a wanted player does
  const escLv = typeof escalationLevel === 'function' ? escalationLevel() : wantedLevel();
  // wanted path keeps its heat gate; a mobilized city responds on alert alone
  const occLv = typeof occupationLevel === 'function' ? occupationLevel() : 0;
  const heatOk = _heat >= WANTED.responseHeat || occLv >= 2;
  if (escLv >= 2 && heatOk && _responseCd <= 0 &&
      typeof spawnEnemy === 'function') {
    let alive = 0;
    for (const e of enemies) if (!e.dead && e.storyTag === 'response') alive++;
    if (alive < WANTED.responseMax) {
      const [rx, rz] = nearestRoadPoint(player.pos.x, player.pos.z);
      const a = Math.random() * Math.PI * 2;
      const kinds = escLv >= 3 ? ['enforcer', 'rifleman'] : ['cop', 'rifleman'];
      let spawned = 0;
      for (const k of kinds) {
        const e = spawnEnemy(rx + Math.cos(a) * (6 + spawned * 4), rz + Math.sin(a) * (6 + spawned * 4), k);
        if (e) { e.provoked = true; e.provokedT = performance.now() / 1000; e.storyTag = 'response'; e.noRespawn = true; spawned++; }
      }
      if (spawned) {
        _responseCd = WANTED.responseCd;
        _heat = Math.max(_heat, WANTED.responseHeat); // dispatching keeps the heat alive
        uiToast('REINFORCEMENTS', 'Combine units moving to your position');
      }
    }
  }

  // ---- blip TTL ----
  for (let i = radarBlips.length - 1; i >= 0; i--) {
    radarBlips[i].ttl -= dt;
    if (radarBlips[i].ttl <= 0) radarBlips.splice(i, 1);
  }

  // ---- sentry flight + perception ----
  for (const s of sentries) {
    const b = s.body;
    const route = s.route;

    // TK-held — the grip owns the body; just keep the visuals glued on
    // and the rotors spinning, no waypoint drive or scanning
    if (s.held) {
      s.group.position.copy(b.position);
      s.group.quaternion.copy(b.quaternion);
      for (const r of s.rotors) r.rotation.y += dt * 26;
      continue;
    }

    // waypoint advance (ping-pong along the route)
    const wp = route.pts[s.wp];
    const dx = wp[0] - b.position.x, dz = wp[1] - b.position.z;
    const dh = Math.hypot(dx, dz);
    if (dh < 5) {
      s.wp += s.dir;
      if (s.wp >= route.pts.length) { s.wp = route.pts.length - 2; s.dir = -1; }
      if (s.wp < 0) { s.wp = 1; s.dir = 1; }
    } else {
      let ty = heightAt(wp[0], wp[1]) + route.h;
      let vx = dx / dh * route.speed, vz = dz / dh * route.speed;
      // don't fly through buildings — climb over the roof like the
      // survey motes do (otherwise the kinematic body grinds on the
      // AABB and friction kills its velocity every step)
      const ax = b.position.x + vx * 0.4, az = b.position.z + vz * 0.4;
      forEachCollisionBox(ax, ax, az, az, (bld) => {
        if (ax > bld.minX && ax < bld.maxX && az > bld.minZ && az < bld.maxZ &&
            ty > bld.y0 && ty < bld.y1) { ty = bld.y1 + 2.5; return false; }
        return true;
      });
      let vy = (ty - b.position.y) * 1.4;
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const cap = route.speed * 1.4;
      if (sp > cap) { vx *= cap / sp; vy *= cap / sp; vz *= cap / sp; }
      b.velocity.set(vx, vy, vz); // kinematic body — cannon integrates it
      // face travel direction
      const yaw = Math.atan2(vx, vz);
      let dyaw = yaw - s.group.rotation.y;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      s.group.rotation.y += dyaw * Math.min(1, dt * 4);
    }
    s.group.position.copy(b.position);
    for (const r of s.rotors) r.rotation.y += dt * 26; // rotor discs

    // ---- perception tick ----
    s.scanT -= dt;
    if (s.scanT > 0) continue;
    s.scanT = SENTRY.scanDt;

    if (s.state === 'cool') {
      s.coolT -= SENTRY.scanDt;
      if (s.coolT <= 0) { s.state = 'patrol'; s.reported = false; }
      continue;
    }

    // acquire: wanted player first, then rebels
    let tgt = null, kind = null;
    const ppos = player.pos;
    const pdy = (ppos.y + 1.2) - b.position.y;
    // stealth — foliage shrinks the drone's effective scan range against
    // the player and slows the classify lock (rebels unaffected: they're
    // signatures, not people hiding in the brush)
    const pConceal = (!player.dead && typeof natureConceal === 'function')
      ? natureConceal(ppos.x, ppos.z) : 0;
    const pVis = 1 - 0.65 * pConceal;
    if (wantedLevel() > 0 && !player.dead &&
        Math.hypot(ppos.x - b.position.x, ppos.z - b.position.z) < SENTRY.scanRange * SENTRY.loseMult * pVis &&
        sentryCanSee(s, ppos.x, ppos.y + 1.2, ppos.z, pVis)) {
      tgt = { x: ppos.x, y: ppos.y + 1.2, z: ppos.z }; kind = 'player';
    } else {
      const r = nearestRebel(b.position.x, b.position.z, SENTRY.scanRange * SENTRY.loseMult);
      if (r) {
        const rp = r.body.position;
        if (sentryCanSee(s, rp.x, rp.y, rp.z)) { tgt = { x: rp.x, y: rp.y, z: rp.z, e: r }; kind = 'rebel'; }
      }
    }

    if (!tgt) {
      // sighting broken — decay track, drop to patrol after loseSightT
      s.loseT += SENTRY.scanDt;
      if (s.state === 'track') {
        s.trackT = Math.max(0, s.trackT - SENTRY.scanDt * 2);
        if (s.loseT > SENTRY.loseSightT) { s.state = 'patrol'; s.target = null; s.trackT = 0; }
      } else if (s.state === 'patrol') {
        s.target = null;
      }
      continue;
    }

    s.loseT = 0;
    s.target = tgt;
    if (s.state === 'patrol') {
      s.state = 'track'; s.trackT = 0;
      if (kind === 'player' && typeof audioDroneScan === 'function') audioDroneScan(false);
    }

    if (kind === 'player') {
      // eyes on a wanted player — the "SPOTTED" window refreshes; it
      // expires a few seconds after sight is lost (time) or the drone
      // drifts out of range (distance)
      _spottedUntil = _now + 4;
      addRadarBlip(tgt.x, tgt.z, SENTRY.pingTtl, '#ff4433');
      s.trackT += SENTRY.scanDt;
      if (s.trackT >= SENTRY.trackNeed * (1 + pConceal) && !s.reported) {
        s.reported = true;
        sentryCrime(SENTRY.reportHeat);
        s.state = 'cool'; s.coolT = SENTRY.coolT; s.target = null;
        if (typeof audioDroneScan === 'function') audioDroneScan(true);
        uiToast('SPOTTED', 'position transmitted to the Combine');
      }
    } else {
      // rebel signature — mark it on the radar; quicker to flag than
      // a person, but no heat consequence for the player
      s.trackT += SENTRY.scanDt;
      if (s.trackT >= SENTRY.trackNeedRebel) {
        addRadarBlip(tgt.x, tgt.z, SENTRY.rebelTtl, '#ff9933');
        s.trackT = SENTRY.trackNeedRebel - 1; // re-dip so it re-marks ~1s later
        const nowS = Math.floor(_now);
        if (nowS - (s._lastRebelToast || -99) > 12) {
          s._lastRebelToast = nowS;
          uiToast('SIGNATURE MARKED', 'rebel position logged');
        }
      }
    }
  }
}

// death/stand-down — clear heat + spotting without moving the units
// (resetSentries teleports everyone back to route start; too harsh for respawn)
function sentryStandDown() {
  _heat = 0; _lastCrimeT = -99; _responseCd = 0; _spottedUntil = -99;
  for (const s of sentries) { s.reported = false; s.state = 'patrol'; s.target = null; s.trackT = 0; s.loseT = 0; }
}

function resetSentries() {
  _heat = 0; _lastCrimeT = -99; _responseCd = 0; _spottedUntil = -99;
  radarBlips.length = 0;
  for (const s of sentries) {
    s.state = 'patrol'; s.target = null; s.trackT = 0; s.loseT = 0;
    s.reported = false; s.coolT = 0; s.scanT = 0; s.held = false;
    s.wp = 1; s.dir = 1;
    const p0 = s.route.pts[0];
    s.body.position.set(p0[0], heightAt(p0[0], p0[1]) + s.route.h, p0[1]);
    s.body.velocity.set(0, 0, 0);
    s.group.position.copy(s.body.position);
    s.group.rotation.y = 0;
  }
}
