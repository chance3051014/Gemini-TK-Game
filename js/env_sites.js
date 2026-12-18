// ============================================================
// env_sites.js — POI sites: blast gates, breakable windows, treasure caches,
// E-key interactions
// ============================================================

const siteRecords = [];            // windows, caches, gates
let siteTarget = null;

// ============================================================
// sites: gates, windows, caches
// ============================================================
function siteMesh(geoKey, geoMake, material, parent, x, y, z, sx, sy, sz) {
  const m = new THREE.Mesh(geo(geoKey, geoMake), material);
  m.scale.set(sx, sy, sz);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  parent.add(m);
  return m;
}

function fakeSiteBody(x, y, z, w, h, d) {
  const b = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(x, y, z) });
  b.addShape(new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2)));
  b.type = CANNON.Body.STATIC;
  return b;
}

function initEnvironmentSites() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  buildBuildingSites();
  buildGates();
  buildCaches();
}

function buildBuildingSites() {
  const glassMat = mat('envGlass', () => new THREE.MeshPhongMaterial({
    color: 0x9fd8ff, transparent: true, opacity: 0.42, shininess: 90,
  }));

  for (const b of BUILDINGS) {
    // city towers have destructible glass curtain-wall blocks — the old
    // floating window panes would z-fight/duplicate them
    if (b.style === 'pillar' || b.style === 'pod' || b.style === 'city') continue;
    const gy = rectMinHeight(b.x, b.z, b.w, b.d, b.ry) - BUILDING_BASE_BURY;
    const grp = new THREE.Group();
    grp.position.set(b.x, gy, b.z);
    grp.rotation.y = b.ry;
    scene.add(grp);
    grp.updateMatrixWorld(true);

    // breakable window panes on the front face
    const winCount = b.w > 10 ? 2 : 1;
    for (let i = 0; i < winCount; i++) {
      const lx = winCount === 1 ? 0 : (i === 0 ? -b.w * 0.24 : b.w * 0.24);
      const mesh = siteMesh('envPane', () => new THREE.BoxGeometry(1.7, 1.25, 0.1), glassMat,
        grp, lx, b.h * 0.58, b.d / 2 + 0.09, 1, 1, 1);
      const wp = new THREE.Vector3();
      mesh.getWorldPosition(wp);
      const rec = {
        kind: 'site', siteKind: 'window', tk: true, breakable: true,
        mesh, broken: false,
        dims: [1.7, 1.25, 0.2],
        body: fakeSiteBody(wp.x, wp.y, wp.z, 1.7, 1.25, 0.2),
        label: 'TK — shatter window',
      };
      mesh.userData.env = rec;
      siteRecords.push(rec);
    }


  }
}

function gateBox(g) {
  const c = Math.abs(Math.cos(g.ry)), s = Math.abs(Math.sin(g.ry));
  const w = 5.4, d = 1.4;
  const ex = (w / 2) * c + (d / 2) * s + 0.3;
  const ez = (w / 2) * s + (d / 2) * c + 0.3;
  const gy = heightAt(g.x, g.z);
  return { minX: g.x - ex, maxX: g.x + ex, minZ: g.z - ez, maxZ: g.z + ez, y0: gy - 1, y1: gy + 5 };
}

function buildGates() {
  const postMat = mat('envPost', () => surfMat(0x5d6b7a, 'metal', 0.55, 0.5));
  const panelMat = mat('envPanel', () => surfMat(0x7c8b99, 'metal', 0.5, 0.55));
  const warnMat = mat('envWarn', () => new THREE.MeshBasicMaterial({ color: 0x66e0ff }));
  const metalMat = mat('envMetal', () => surfMat(0x4c5866, 'metal', 0.45, 0.65));
  const darkMat = mat('envDark', () => surfMat(0x2c333c, 'metal', 0.7, 0.4));

  for (const g of ENV_GATES) {
    const gy = heightAt(g.x, g.z);
    if (gy < WATER_Y + 0.5 || insideAnyBuilding(g.x, g.z, 3)) continue;
    const grp = new THREE.Group();
    grp.position.set(g.x, gy, g.z);
    grp.rotation.y = g.ry;
    scene.add(grp);

    siteMesh('unitBox', () => new THREE.BoxGeometry(1, 1, 1), postMat, grp, -2.9, 2.1, 0, 0.7, 4.2, 1.0);
    siteMesh('unitBox', () => new THREE.BoxGeometry(1, 1, 1), postMat, grp,  2.9, 2.1, 0, 0.7, 4.2, 1.0);
    siteMesh('unitBox', () => new THREE.BoxGeometry(1, 1, 1), postMat, grp, 0, 4.55, 0, 6.6, 0.7, 1.1);
    siteMesh('unitBox', () => new THREE.BoxGeometry(1, 1, 1), warnMat, grp, 0, 4.1, 0.58, 4.8, 0.16, 0.05);

    const panelGeo = () => new THREE.BoxGeometry(2.35, 3.6, 0.18);
    const panelL = siteMesh('envGatePanel', panelGeo, panelMat, grp, -1.18, 1.9, 0, 1, 1, 1);
    const panelR = siteMesh('envGatePanel', panelGeo, panelMat, grp,  1.18, 1.9, 0, 1, 1, 1);

    // control pedestal beside the gate
    const sw = new THREE.Group();
    sw.position.set(g.x + 4.4 * Math.cos(g.ry) + 1.2 * Math.sin(g.ry), gy, g.z - 4.4 * Math.sin(g.ry) + 1.2 * Math.cos(g.ry));
    sw.rotation.y = g.ry;
    scene.add(sw);
    const base = siteMesh('unitBox', () => new THREE.BoxGeometry(1, 1, 1), metalMat, sw, 0, 0.45, 0, 0.7, 0.9, 0.7);
    const lever = siteMesh('envLever', () => {
      const g = new THREE.BoxGeometry(0.12, 0.85, 0.12);
      g.translate(0, -0.3, 0);
      return g;
    }, darkMat, sw, 0, 1.35, 0, 1, 1, 1);

    const physBody = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(g.x, gy + 2.2, g.z) });
    physBody.addShape(new CANNON.Box(new CANNON.Vec3(2.7, 2.25, 0.7)));
    PHYS_WORLD.addBody(physBody);
    const rec = {
      kind: 'site', siteKind: 'gate', tk: false, breakable: false,
      object: grp, panels: [panelL, panelR], lever, switchBase: base,
      interactMeshes: [panelL, panelR, base, lever],
      state: 'closed', target: 0, t: 0,
      box: gateBox(g), physBody, physAdded: true,
      body: fakeSiteBody(g.x, gy + 2, g.z, 5.4, 4.5, 1.4),
      label: 'E — open blast gate',
    };
    for (const m of rec.interactMeshes) m.userData.env = rec;
    siteRecords.push(rec);
  }
}

function buildCaches() {
  const bodyMat = mat('envCache', () => surfMat(0x39536b, 'metal', 0.5, 0.5));
  const lidMat = mat('envCacheLid', () => new THREE.MeshStandardMaterial({ color: 0x59d98c, roughness: 0.6 }));
  const glowMat = mat('envCacheGlow', () => new THREE.MeshBasicMaterial({ color: 0x7df9ff }));
  const rng = makeRng(24681357);
  const spots = [];
  for (const c of PROP_CLUSTERS) spots.push({ x: c.x + (rng() - 0.5) * c.spread * 2.4, z: c.z + (rng() - 0.5) * c.spread * 2.4 });
  spots.push({ x: -160, z: -55 }, { x: 610, z: -700 }, { x: -480, z: -250 });

  for (const s of spots) {
    const gy = heightAt(s.x, s.z);
    if (gy < WATER_Y + 0.5 || insideAnyBuilding(s.x, s.z, 1)) continue;
    const grp = new THREE.Group();
    grp.position.set(s.x, gy, s.z);
    scene.add(grp);
    const body = siteMesh('unitBox', () => new THREE.BoxGeometry(1, 1, 1), bodyMat, grp, 0, 0.45, 0, 0.95, 0.9, 0.95);
    const lid = siteMesh('envCacheLid', () => {
      const g = new THREE.BoxGeometry(1, 1, 1);
      g.translate(0, 0, 0.28); // hinge at back edge
      return g;
    }, lidMat, grp, 0, 1.0, -0.28, 1.0, 0.18, 0.55);
    siteMesh('unitBox', () => new THREE.BoxGeometry(1, 1, 1), glowMat, grp, 0, 0.62, 0.49, 0.34, 0.16, 0.06);
    const wp = new THREE.Vector3(s.x, gy + 0.8, s.z);
    const rec = {
      kind: 'site', siteKind: 'cache', tk: false, breakable: false,
      object: grp, meshes: [body, lid], lid, opened: false,
      interactMeshes: [body, lid],
      body: fakeSiteBody(s.x, gy + 0.8, s.z, 1, 1.4, 1),
      label: 'E — open cache',
    };
    body.userData.env = rec;
    lid.userData.env = rec;
    siteRecords.push(rec);
  }
}

// ============================================================
// site interaction + per-frame update
// ============================================================
function siteInteractMeshes() {
  const out = [];
  for (const r of siteRecords) {
    if (r.siteKind === 'window' || r.broken) continue;
    if (r.interactMeshes) out.push(...r.interactMeshes);
    else if (r.meshes) out.push(...r.meshes);
  }
  return out;
}
function siteHitMeshes() {
  return siteRecords.filter(r => r.tk && !r.broken).map(r => r.mesh);
}

function updateEnvironmentSites(dt) {
  if (!siteRecords.length) return;
  // blast gate animation
  for (const r of siteRecords) {
    if (r.siteKind !== 'gate') continue;
    const want = r.state === 'open' ? 1 : 0;
    if (Math.abs(r.t - want) > 0.001) {
      r.t += Math.sign(want - r.t) * Math.min(Math.abs(want - r.t), dt * 1.8);
      const slide = r.t * 2.45;
      r.panels[0].position.x = -1.18 - slide;
      r.panels[1].position.x = 1.18 + slide;
      if (want === 1 && r.t >= 1) audioLand(false);
      if (want === 0 && r.t <= 0) audioLand(false);
    }
    // physics blocker follows the panels (player collision uses environmentAABBS)
    const shouldBlock = r.t < 0.7;
    if (shouldBlock && !r.physAdded) {
      PHYS_WORLD.addBody(r.physBody);
      r.physAdded = true;
    } else if (!shouldBlock && r.physAdded) {
      PHYS_WORLD.removeBody(r.physBody);
      r.physAdded = false;
    }
  }
  updateSiteTarget();
}

function updateSiteTarget() {
  siteTarget = null;
  if (player.dead) { uiSetInteract(null); return; }
  camera.getWorldPosition(_ev);
  camera.getWorldDirection(_ev2);
  envRay.set(_ev, _ev2);
  const hits = envRay.intersectObjects(siteInteractMeshes(), false);
  for (const h of hits) {
    const rec = h.object.userData.env;
    if (!rec || rec.broken) continue;
    if (h.distance > 5.2) break;
    siteTarget = rec;
    break;
  }
  if (!siteTarget) { uiSetInteract(null); return; }
  let label = siteTarget.label;
  if (siteTarget.siteKind === 'gate') label = siteTarget.state === 'open' ? 'E — close blast gate' : 'E — open blast gate';
  else if (siteTarget.siteKind === 'cache' && siteTarget.opened) label = 'cache — empty';
  uiSetInteract(label);
}

function tryUseSite() {
  if (!siteTarget || player.dead) return;
  if (document.pointerLockElement !== renderer.domElement) return;
  useSite(siteTarget);
}

function useSite(rec) {
  if (!rec || rec.broken) return;
  const p = rec.body ? rec.body.position : (rec.object ? rec.object.position : null);
  if (rec.siteKind === 'cache') {
    if (rec.opened) { uiSetInteract('cache — empty'); return; }
    rec.opened = true;
    rec.lid.rotation.x = -1.25;
    addResource('tech', 2);
    if (typeof tk !== 'undefined') tk.energy = Math.min(tkEnergyMax(), tk.energy + 18);
    awardTkXp(25);
    if (p) fxSparks(p.x, p.y + 0.6, p.z);
    audioUi();
    uiToast('CACHE SECURED', '+2 tech · +18 TK energy');
    uiSetInteract('cache — empty');
    return;
  }
  if (rec.siteKind === 'gate') {
    rec.state = rec.state === 'open' ? 'closed' : 'open';
    rec.lever.rotation.x = rec.state === 'open' ? -0.7 : 0.7;
    audioUi();
    uiSetInteract(rec.state === 'open' ? 'E — close blast gate' : 'E — open blast gate');
  }
}

function breakSite(rec) {
  if (rec.broken || rec.siteKind !== 'window') return;
  rec.broken = true;
  rec.mesh.visible = false;
  const p = rec.body.position;
  fxDebris(p.x, p.y, p.z, 0x9fd8ff);
  audioBreak();
  addResource('tech', 1);
  awardTkXp(8);
}

// collision AABBs contributed by sites (closed gates)
function environmentAABBS() {
  const out = [];
  for (const r of siteRecords) {
    if (r.siteKind === 'gate' && r.t < 0.75) out.push(r.box);
  }
  return out;
}
