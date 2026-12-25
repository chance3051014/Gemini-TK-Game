// ============================================================
// settlement.js — RPG start area: spawn clearing, forest path,
// wooden town with enterable hollow houses.
// Houses are static (non-destructible for now): wall/floor meshes +
// cannon static bodies for dynamics + STATIC_AABBS for the player's
// analytic collider and kinematic entities. Doors swing inward on E.
// ============================================================
//
// FILE MAP (section markers are `// ---- name ----`):
//   procedural textures · forest · path · houses · street lamps ·
//   friendly NPCs · townsfolk rigs · rebel camp · quests ·
//   streetscape (lots/fences/furniture/strollers) · downtown
//   (markings/vehicles/storefronts) · urban greening · back alleys ·
//   per-frame · world reset

const houses = [];          // {group, bodies[], aabbs[], door}
const doors = [];           // flat list of door records for raycast/anim
const npcs = [];            // friendly townsfolk — chat bubbles on E
const pathMeshes = [];      // dirt paths (spawn→village, village→wilds)
const _sr = new THREE.Raycaster();
const _sv = new THREE.Vector3(), _sd = new THREE.Vector3();
let interactDoor = null;
let interactNpc = null;

const MAT_DOOR = () => mat('settleDoor', () => surfMat(0x5f7d4a, 'wood', 0.8, 0.04));
const MAT_FLOOR = () => mat('settleFloor', () => surfMat(0x8f6f47, 'wood', 0.9, 0.02));
const MAT_DIRT = () => mat('settleDirt', () => {
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true, map: terrainDetailTexture(), roughness: 0.94, metalness: 0.02,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  if (typeof materialPipelineUpgradePrimitive === 'function') {
    materialPipelineUpgradePrimitive(m, { kind: 'dirt', space: 'world', scale: 0.35, edgeSmooth: 0.14 });
  }
  return m;
});
// Weathered urban asphalt — routed through the triplanar/normal-map pipeline so
// roads carry crisp aggregate relief under raking sunlight & streetlamps.
const MAT_ROAD = () => mat('settleRoad', () => {
  const m = new THREE.MeshStandardMaterial({
    color: 0xffffff, vertexColors: true, map: surfaceTexture('rock'), roughness: 0.91, metalness: 0.03,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  if (typeof materialPipelineUpgradePrimitive === 'function') {
    materialPipelineUpgradePrimitive(m, { kind: 'rock', space: 'world', scale: 0.48, edgeSmooth: 0.12 });
  }
  return m;
});
// Raised 3D beveled concrete sidewalk slabs — triplanar stone grain + Sobel normals
// (no flat painted black joint lines; seams are real physical beveled slab recesses).
const MAT_WALK_SLAB = () => mat('settleWalkSlab', () =>
  surfMat(0x9a9ea2, 'stone', 0.88, 0.02, { space: 'world', scale: 0.56, edgeSmooth: 0.16 }));
// Recessed joint bedding tucked underneath the beveled slab gaps to deepen seam shadow.
const MAT_WALK_JOINT = () => mat('settleWalkJoint', () =>
  surfMat(0x464a50, 'stone', 0.96, 0.02, { space: 'world', scale: 0.72, edgeSmooth: 0.12 }));
const MAT_TRIM = () => mat('settleTrim', () => surfMat(0x4e3826, 'wood', 0.85, 0.05));
const MAT_GLASS = () => mat('settleGlass', () => new THREE.MeshStandardMaterial({ color: 0x2a3644, roughness: 0.3, metalness: 0.45 }));
const MAT_STONE_D = () => mat('settleStoneD', () => surfMat(0x7d786c, 'stone', 0.95, 0.02));
const MAT_CURB = () => mat('settleCurb', () =>
  surfMat(0x7d838a, 'stone', 0.86, 0.04, { space: 'world', scale: 0.66, edgeSmooth: 0.16 }));
const MAT_IRON = () => mat('settleIron', () => surfMat(0x3c4148, 'metal', 0.45, 0.8));
const MAT_EMBER = () => mat('settleEmber', () => new THREE.MeshStandardMaterial({ color: 0xff5a1e, emissive: 0xff4400, emissiveIntensity: 1.6, roughness: 1 }));
const MAT_COAL = () => mat('settleCoal', () => surfMat(0x1c1c20, 'rock', 0.9, 0.1));
const MAT_CRATE = () => mat('settleCrate', () => surfMat(0x9a7440, 'wood', 0.85, 0.03));

// Shared physical street elevations (m above terrain heightAt(x, z))
const ROAD_CROWN_Y = 0.042;
const ROAD_EDGE_Y  = 0.024;
const CURB_TOP_Y   = 0.190;
const WALK_TOP_Y   = 0.186;
const CURB_W       = 0.24;
const WALK_W       = 2.50; // exact 2.5m sidewalks

// Tracked road intersections & sidewalk rectangles so markings, furniture,
// strollers, and audits stay mathematically aligned to the 3D street grid.
const roadIntersections = [];
const sidewalkRects = [];
const storefrontRecords = [];
const streetFurnitureAnchors = [];

if (typeof window !== 'undefined') {
  window.INT_SPACES = window.INT_SPACES || [];
  window.EXT_MESHES = window.EXT_MESHES || [];
}
function registerExtMesh(mesh) {
  if (typeof window !== 'undefined' && window.EXT_MESHES && !window.EXT_MESHES.includes(mesh)) {
    window.EXT_MESHES.push(mesh);
  }
}
function registerIntSpace(space) {
  if (typeof window !== 'undefined' && window.INT_SPACES) {
    window.INT_SPACES.push(space);
  }
}

let _pathsBuilt = false;

function _mpAnchorProp(spec) {
  if (typeof MASTER_PLANNER === 'undefined') {
    const gy = heightAt(spec.x, spec.z) + (spec.surface === 'sidewalk' ? sidewalkLiftAt(spec.x, spec.z) : 0);
    return { ok: true, x: spec.x, y: gy, z: spec.z, ry: spec.ry || 0, surface: spec.surface || 'terrain' };
  }
  return MASTER_PLANNER.anchorProp(spec);
}

function sidewalkLiftAt(x, z) {
  if (typeof MASTER_PLANNER !== 'undefined' && MASTER_PLANNER.executed) {
    if (MASTER_PLANNER.isOnRoad(x, z, 0)) return 0;
    if (MASTER_PLANNER.isOnSidewalk(x, z, 0.05)) return WALK_TOP_Y;
  }
  for (let i = 0; i < sidewalkRects.length; i++) {
    const r = sidewalkRects[i];
    if (r.isDiag) {
      if (x < r.x0 || x > r.x1 || z < r.z0 || z > r.z1) continue;
      const dx = x - r.cx0, dz = z - r.cz0;
      const t = dx * r.ux + dz * r.uz;
      if (t >= -0.2 && t <= r.len + 0.2) {
        const perp = Math.abs(dx * r.nx + dz * r.nz);
        if (perp <= r.halfW) return WALK_TOP_Y;
      }
    } else {
      if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return WALK_TOP_Y;
    }
  }
  return 0;
}

// Unit 3D chamfered slab geometry in [-0.5, 0.5]^3 with beveled top edges
// (bx, bz = bevel inset fraction of unit width/length; bh = bevel drop fraction of unit height).
// Real physical 45-degree bevel faces catch sunlight and cast natural joint shadows.
function makeBeveledSlabGeo(bx = 0.03, bz = 0.03, bh = 0.12) {
  const ox = 0.5, oz = 0.5, ix = 0.5 - bx, iz = 0.5 - bz;
  const yt = 0.5, yb = 0.5 - bh, y0 = -0.5;
  const pos = [];
  const uvs = [];
  const pushQuad = (a, b, c, d) => {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
  };
  // Top flat face (+Y, CCW when viewed from +Y)
  pushQuad([-ix, yt,  iz], [ ix, yt,  iz], [ ix, yt, -iz], [-ix, yt, -iz]);
  // 4 top chamfer bevel faces
  pushQuad([-ox, yb,  oz], [ ox, yb,  oz], [ ix, yt,  iz], [-ix, yt,  iz]); // +Z bevel
  pushQuad([ ox, yb, -oz], [-ox, yb, -oz], [-ix, yt, -iz], [ ix, yt, -iz]); // -Z bevel
  pushQuad([ ox, yb,  oz], [ ox, yb, -oz], [ ix, yt, -iz], [ ix, yt,  iz]); // +X bevel
  pushQuad([-ox, yb, -oz], [-ox, yb,  oz], [-ix, yt,  iz], [-ix, yt, -iz]); // -X bevel
  // 4 vertical perimeter skirt walls (buried below grade so zero floating gaps)
  pushQuad([-ox, y0,  oz], [ ox, y0,  oz], [ ox, yb,  oz], [-ox, yb,  oz]); // +Z side
  pushQuad([ ox, y0, -oz], [-ox, y0, -oz], [-ox, yb, -oz], [ ox, yb, -oz]); // -Z side
  pushQuad([ ox, y0,  oz], [ ox, y0, -oz], [ ox, yb, -oz], [ ox, yb,  oz]); // +X side
  pushQuad([-ox, y0, -oz], [-ox, y0,  oz], [-ox, yb,  oz], [-ox, yb, -oz]); // -X side
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

// ---------- procedural surface textures (grayscale — material color tints) ----------
let _plankTex = null, _shingleTex = null;
function plankTexture() {
  if (_plankTex) return _plankTex;
  const S = 256, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(S, S);
  const BOARDS = 8;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    const board = Math.floor(v * BOARDS);
    const inBoard = (v * BOARDS) % 1;
    const isGap = inBoard < 0.07 || inBoard > 0.93;
    const grain = fbm(u * 3 + board * 13.7, v * 42 + board * 7.1, 3);
    const knot = fbm(u * 6 + board * 29.1, v * 6 - board * 3.3, 2);
    let val = 0.8 + hash2i(board, 17) * 0.28 + (grain - 0.5) * 0.22 + (knot - 0.5) * 0.12;
    if (isGap) val *= 0.5;
    const q = Math.max(0, Math.min(255, Math.round(val * 255)));
    const i = (y * S + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = q;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  _plankTex = tex;
  return tex;
}
function shingleTexture() {
  if (_shingleTex) return _shingleTex;
  const S = 256, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(S, S);
  const ROWS = 10, COLS = 14;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    const row = Math.floor(v * ROWS);
    const stagger = (row % 2) * 0.5;
    const cu = (u * COLS + stagger) % 1;          // staggered columns
    const col = Math.floor(u * COLS + stagger);
    const rowGap = (v * ROWS) % 1 < 0.14;          // shadow line under each course
    const colGap = cu < 0.07;                      // shingle side joints
    const grain = fbm(u * 8 + col * 7.7, v * 26 + row * 3.1, 3);
    let val = 0.58 + hash2i(col * 31 + row, 7) * 0.34 + (grain - 0.5) * 0.18;
    if (rowGap) val *= 0.5;
    if (colGap) val *= 0.72;
    const q = Math.max(0, Math.min(255, Math.round(val * 255)));
    const i = (y * S + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = q;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  _shingleTex = tex;
  return tex;
}

// ---------- forest ----------
// ~100 m diameter disc of permanent nature records (chunkKey 'poi'),
// with a corridor kept clear for the path. Re-run by resetNature().
function initForest() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  if (!SETTLEMENT.forest || !SETTLEMENT.paths.length) return;
  const rng = makeRng(777001);
  const F = SETTLEMENT.forest, P = SETTLEMENT.paths[0];
  const onPath = (x, z) =>
    Math.abs(x - P.x) < P.w * 0.5 + 1.8 && z > P.z0 - 5 && z < P.z1 + 5;
  const clearSpot = (x, z) => {
    if (onPath(x, z)) return false;
    if (heightAt(x, z) < WATER_Y + 0.5) return false;
    const g = heightGrad(x, z);
    if (g.x * g.x + g.z * g.z > 0.6) return false;
    return true;
  };
  const treePts = []; // {x,z,exclR} — all foliage must not intersect
  // sparse uniform scatter — far & few between, no dense corridor.
  let placed = 0, guard = 0;
  while (placed < 11 && guard++ < 14000) {
    const a = rng() * Math.PI * 2, r = F.r * Math.sqrt(rng());
    const x = F.x + Math.cos(a) * r, z = F.z + Math.sin(a) * r;
    if (!clearSpot(x, z)) continue;
    if (rng() > 0.6) continue;
    const s = 0.8 + rng() * 0.95;
    const hue = rng();
    // detail (weeping) trees: drooping branches + twigs reach ~2.5·s out,
    // leaf blobs add ~leafScale — use a conservative circular exclusion
    // matched to the widest horizontal foliage extent in writeNatureMatrix
    const exclR = 2.6 * s * (0.8 + hue * 0.5);
    let crowded = false;
    for (const t of treePts) {
      const need = exclR + t.exclR + 0.3; // 0.3 m air gap between canopies
      const dx = x - t.x, dz = z - t.z;
      if (dx * dx + dz * dz < need * need) { crowded = true; break; }
    }
    if (crowded) continue;
    if (makeNatureRecord('tree', 'poi', x, z, s, rng() * Math.PI * 2, hue, true)) {
      treePts.push({ x, z, exclR });
      placed++;
    }
  }
  for (let i = 0; i < 12; i++) {
    const a = rng() * Math.PI * 2, r = F.r * Math.sqrt(rng());
    const x = F.x + Math.cos(a) * r, z = F.z + Math.sin(a) * r;
    if (!clearSpot(x, z)) continue;
    if (rng() > 0.5) continue;
    makeNatureRecord('bush', 'poi', x, z, 0.6 + rng() * 0.9, rng() * Math.PI * 2, 0);
  }
  for (let i = 0; i < 8; i++) {
    const a = rng() * Math.PI * 2, r = F.r * Math.sqrt(rng());
    const x = F.x + Math.cos(a) * r, z = F.z + Math.sin(a) * r;
    if (!clearSpot(x, z)) continue;
    if (rng() > 0.5) continue;
    makeNatureRecord('rock', 'poi', x, z, 0.5 + rng() * 1.3, rng() * Math.PI * 2, 0);
  }
}

// ---------- 3D streets, non-overlapping intersections, curbs & beveled sidewalks ----------
// Road grid: arterials & spines clipped cleanly at every intersection so zero
// road or sidewalk planes ever overlap or Z-fight. Raised 3D beveled granite curbs
// and instanced beveled concrete sidewalk slabs replace flat painted joint lines.

function buildPath() {
  if (pathMeshes.length) {
    for (const m of pathMeshes) {
      scene.remove(m);
      if (m.geometry) m.geometry.dispose();
    }
    pathMeshes.length = 0;
  }
  _pathsBuilt = true;
  roadIntersections.length = 0;
  sidewalkRects.length = 0;
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;

  const usePlanner = typeof MASTER_PLANNER !== 'undefined';
  if (usePlanner) MASTER_PLANNER.evaluateGlobalPlan();

  const rawRoads = SETTLEMENT.paths.filter(p => p.road && !p.spur);
  const roadHW = (p) => (p.w + 2.4) * 0.5;
  const roadInfo = rawRoads.map(p => {
    const x0 = p.x0 !== undefined ? p.x0 : p.x;
    const x1 = p.x1 !== undefined ? p.x1 : p.x;
    const z0 = p.z0, z1 = p.z1;
    const isDiag = !!p.diagonal;
    const isNS = !isDiag && Math.abs(z1 - z0) >= Math.abs(x1 - x0);
    return {
      src: p, isNS, isDiag, hw: roadHW(p),
      x0: Math.min(x0, x1), x1: Math.max(x0, x1),
      z0: Math.min(z0, z1), z1: Math.max(z0, z1),
      rawX0: x0, rawZ0: z0, rawX1: x1, rawZ1: z1,
      cx: (x0 + x1) * 0.5, cz: (z0 + z1) * 0.5,
    };
  });

  // 1. Discover exact intersection boxes where N-S and E-W roads cross
  if (usePlanner) {
    for (const ix of MASTER_PLANNER.intersections) {
      roadIntersections.push({ cx: ix.cx, cz: ix.cz, hx: ix.hx, hz: ix.hz });
    }
  } else {
    const nsRoads = roadInfo.filter(r => r.isNS && !r.isDiag);
    const ewRoads = roadInfo.filter(r => !r.isNS && !r.isDiag);
    for (const ns of nsRoads) {
      for (const ew of ewRoads) {
        if (ns.cx >= ew.x0 - 1 && ns.cx <= ew.x1 + 1 &&
            ew.cz >= ns.z0 - 1 && ew.cz <= ns.z1 + 1) {
          const existing = roadIntersections.find(ix =>
            Math.abs(ix.cx - ns.cx) < 2 && Math.abs(ix.cz - ew.cz) < 2);
          if (existing) {
            existing.hx = Math.max(existing.hx, ns.hw);
            existing.hz = Math.max(existing.hz, ew.hw);
          } else {
            roadIntersections.push({ cx: ns.cx, cz: ew.cz, hx: ns.hw, hz: ew.hw });
          }
        }
      }
    }
  }

  // Helper: subtract 1D intervals [a,b] from a road span [s0,s1]
  const subtractIntervals = (s0, s1, cuts) => {
    let spans = [[s0, s1]];
    for (const [c0, c1] of cuts) {
      const next = [];
      for (const [a, b] of spans) {
        if (c1 <= a || c0 >= b) { next.push([a, b]); continue; }
        if (c0 > a + 0.25) next.push([a, c0]);
        if (c1 < b - 0.25) next.push([c1, b]);
      }
      spans = next;
    }
    return spans;
  };

  // Asphalt color palette (linear space for vertexColors under sRGBEncoding)
  const cAsphCenter = new THREE.Color(0x282b30).convertSRGBToLinear();
  const cAsphTrack  = new THREE.Color(0x202328).convertSRGBToLinear();
  const cAsphGutter = new THREE.Color(0x31343a).convertSRGBToLinear();
  const cSpurEdge   = new THREE.Color(0x3a3730).convertSRGBToLinear();

  // Collect non-breakable static road/intersection/spur geometries per 200 m cell
  // so 100+ individual road ribbons merge into ~10 frustum-culled draw calls.
  const roadBuckets = new Map();
  const _roadMat4 = new THREE.Matrix4(), _roadQuat = new THREE.Quaternion(),
        _roadPos = new THREE.Vector3(), _roadScale = new THREE.Vector3(1, 1, 1),
        _roadEuler = new THREE.Euler();
  const pushRoadGeo = (geo, mx, mz, yaw) => {
    const nonIdx = geo.index ? geo.toNonIndexed() : geo;
    if (nonIdx !== geo) geo.dispose();
    _roadEuler.set(0, yaw, 0);
    _roadQuat.setFromEuler(_roadEuler);
    _roadPos.set(mx, 0, mz);
    _roadMat4.compose(_roadPos, _roadQuat, _roadScale);
    nonIdx.applyMatrix4(_roadMat4);
    const key = Math.floor(mx / 200) + ',' + Math.floor(mz / 200);
    let arr = roadBuckets.get(key);
    if (!arr) { arr = []; roadBuckets.set(key, arr); }
    arr.push(nonIdx);
  };

  // Build one non-overlapping asphalt road strip (gutter-to-gutter, zero skirt bleed)
  const addRoadRibbon = (x0, z0, x1, z1, hw, isSpur) => {
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.35) return;
    const wid = hw * 2;
    const mx = (x0 + x1) * 0.5, mz = (z0 + z1) * 0.5;
    const yaw = Math.atan2(dx, dz);
    const ca = Math.cos(yaw), sa = Math.sin(yaw);
    const geo = new THREE.PlaneGeometry(wid, len, 8, Math.min(120, Math.max(4, Math.ceil(len / 2.6))));
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i), lz = pos.getZ(i);
      const wx = mx + lx * ca + lz * sa;
      const wz = mz - lx * sa + lz * ca;
      const u = Math.min(1, Math.abs(lx) / hw); // 0 center -> 1 gutter
      const crown = 1 - u * u;
      const yOff = isSpur
        ? (ROAD_EDGE_Y - 0.008) + 0.012 * crown
        : ROAD_EDGE_Y + (ROAD_CROWN_Y - ROAD_EDGE_Y) * crown;
      pos.setY(i, heightAt(wx, wz) + yOff);
      // Subtle dual wheel-track darkening & concrete-dust gutter edge
      const track = Math.exp(-Math.pow((u - 0.42) / 0.18, 2));
      const edgeT = Math.max(0, (u - 0.78) / 0.22);
      const cEdge = isSpur ? cSpurEdge : cAsphGutter;
      let r = cAsphCenter.r + (cAsphTrack.r - cAsphCenter.r) * track * 0.65;
      let g = cAsphCenter.g + (cAsphTrack.g - cAsphCenter.g) * track * 0.65;
      let b = cAsphCenter.b + (cAsphTrack.b - cAsphCenter.b) * track * 0.65;
      r += (cEdge.r - r) * edgeT;
      g += (cEdge.g - g) * edgeT;
      b += (cEdge.b - b) * edgeT;
      colors[i * 3] = r; colors[i * 3 + 1] = g; colors[i * 3 + 2] = b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    pushRoadGeo(geo, mx, mz, yaw);
  };

  // 2. Build clipped non-overlapping road segments + collect curb/sidewalk spans
  const curbJobs = [];
  const walkSlabJobs = [];
  const jointBedJobs = [];

  const pushWalkSpan = (x0, z0, x1, z1, sideSign, hw) => {
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.4) return;
    const ux = dx / len, uz = dz / len;
    // Perpendicular unit normal (rotated 90 degrees CCW: (-uz, ux))
    const nx = -uz, nz = ux;
    const curbOff = hw + CURB_W * 0.5;
    const walkOff = hw + CURB_W + WALK_W * 0.5;
    const yaw = Math.atan2(dx, dz);

    const isNS = Math.abs(dx) < 0.02;
    const isEW = Math.abs(dz) < 0.02;

    // Register sidewalk world bounds for furniture/lamp/stroller ground-seating
    if (isNS) {
      const a0 = Math.min(z0, z1), a1 = Math.max(z0, z1);
      const wx = x0 + sideSign * walkOff * nx;
      sidewalkRects.push({ x0: wx - WALK_W * 0.5 - 0.15, x1: wx + WALK_W * 0.5 + 0.15, z0: a0, z1: a1 });
    } else if (isEW) {
      const a0 = Math.min(x0, x1), a1 = Math.max(x0, x1);
      const wz = z0 + sideSign * walkOff * nz;
      sidewalkRects.push({ x0: a0, x1: a1, z0: wz - WALK_W * 0.5 - 0.15, z1: wz + WALK_W * 0.5 + 0.15 });
    } else {
      // 30-degree diagonal sidewalk bounds
      const cx0 = x0 + sideSign * walkOff * nx;
      const cz0 = z0 + sideSign * walkOff * nz;
      const cx1 = x1 + sideSign * walkOff * nx;
      const cz1 = z1 + sideSign * walkOff * nz;
      const pad = WALK_W * 0.5 + 0.25;
      sidewalkRects.push({
        x0: Math.min(cx0, cx1) - pad, x1: Math.max(cx0, cx1) + pad,
        z0: Math.min(cz0, cz1) - pad, z1: Math.max(cz0, cz1) + pad,
        isDiag: true, cx0, cz0, cx1, cz1, len, ux, uz, nx, nz, halfW: WALK_W * 0.5 + 0.15,
      });
    }

    // Beveled curb stones (~2.0 m segments with crisp 1.8 cm physical joints)
    const nCurb = Math.max(1, Math.round(len / 2.0));
    const curbStep = len / nCurb;
    const curbLen = Math.max(0.25, curbStep - 0.018);
    for (let i = 0; i < nCurb; i++) {
      const t = (i + 0.5) * curbStep;
      const cx = x0 + ux * t + sideSign * curbOff * nx;
      const cz = z0 + uz * t + sideSign * curbOff * nz;
      const gh = heightAt(cx, cz);
      const curbH = 0.25; // extends 0.06 m below grade -> top at gh + CURB_TOP_Y
      curbJobs.push({ x: cx, y: gh + CURB_TOP_Y - curbH * 0.5, z: cz, yaw, sx: CURB_W, sy: curbH, sz: curbLen });
    }

    // Beveled concrete sidewalk slabs (~2.4 m flags with physical 1.8 cm recessed seams)
    const nSlab = Math.max(1, Math.round(len / 2.4));
    const slabStep = len / nSlab;
    const slabLen = Math.max(0.3, slabStep - 0.018);
    const slabH = 0.24; // buried 0.054 m below grade -> top flush at gh + WALK_TOP_Y
    for (let i = 0; i < nSlab; i++) {
      const t = (i + 0.5) * slabStep;
      const sx = x0 + ux * t + sideSign * walkOff * nx;
      const sz = z0 + uz * t + sideSign * walkOff * nz;
      const gh = heightAt(sx, sz);
      // Subtle per-slab tonal variation so concrete reads poured, not wallpapered
      const shade = 0.95 + 0.10 * hash2i((sx * 2) | 0, (sz * 2) | 0);
      walkSlabJobs.push({ x: sx, y: gh + WALK_TOP_Y - slabH * 0.5, z: sz, yaw, sx: WALK_W - 0.02, sy: slabH, sz: slabLen, shade });
    }

    // Recessed joint bedding tucked beneath the slab gaps
    const bedSegs = Math.max(1, Math.ceil(len / 10));
    const bedStep = len / bedSegs;
    const bedH = 0.18;
    for (let i = 0; i < bedSegs; i++) {
      const t = (i + 0.5) * bedStep;
      const bx = x0 + ux * t + sideSign * walkOff * nx;
      const bz = z0 + uz * t + sideSign * walkOff * nz;
      const gh = heightAt(bx, bz);
      jointBedJobs.push({ x: bx, y: gh + WALK_TOP_Y - 0.028 - bedH * 0.5, z: bz, yaw, sx: WALK_W - 0.08, sy: bedH, sz: bedStep + 0.02 });
    }
  };

  if (usePlanner) {
    // Emit strictly non-intersecting road ribbons & clipped sidewalks from MASTER_PLANNER Stage 2
    for (const seg of MASTER_PLANNER.roadSegments) {
      addRoadRibbon(seg.x0, seg.z0, seg.x1, seg.z1, seg.hw, false);
    }
    for (const sw of MASTER_PLANNER.sidewalkSpans) {
      pushWalkSpan(sw.x0, sw.z0, sw.x1, sw.z1, sw.sideSign, sw.hw);
    }
  } else {
    for (const r of roadInfo) {
      if (r.isDiag) {
        // Thirty-degree diagonal road ribbon + 2.5m sidewalks & beveled curbs
        const dx = r.rawX1 - r.rawX0, dz = r.rawZ1 - r.rawZ0;
        const len = Math.hypot(dx, dz);
        if (len > 8) {
          const ux = dx / len, uz = dz / len;
          // Trim clearance at junction to match intersection deck
          const t0 = 7.5;
          const ax = r.rawX0 + ux * t0, az = r.rawZ0 + uz * t0;
          const bx = r.rawX1, bz = r.rawZ1;
          addRoadRibbon(ax, az, bx, bz, r.hw, false);
          for (const s of [1, -1]) pushWalkSpan(ax, az, bx, bz, s, r.hw);
        }
        continue;
      }
      const cuts = [];
      for (const ix of roadIntersections) {
        if (r.isNS && Math.abs(ix.cx - r.cx) < 2) {
          cuts.push([ix.cz - ix.hz, ix.cz + ix.hz]);
        } else if (!r.isNS && Math.abs(ix.cz - r.cz) < 2) {
          cuts.push([ix.cx - ix.hx, ix.cx + ix.hx]);
        }
      }
      const spans = r.isNS
        ? subtractIntervals(r.z0, r.z1, cuts)
        : subtractIntervals(r.x0, r.x1, cuts);
      for (const [a, b] of spans) {
        if (r.isNS) {
          addRoadRibbon(r.cx, a, r.cx, b, r.hw, false);
          for (const s of [1, -1]) pushWalkSpan(r.cx, a, r.cx, b, s, r.hw);
        } else {
          addRoadRibbon(a, r.cz, b, r.cz, r.hw, false);
          for (const s of [1, -1]) pushWalkSpan(a, r.cz, b, r.cz, s, r.hw);
        }
      }
    }
  }

  // 3. Dedicated non-overlapping intersection asphalt decks + 4 corner sidewalk aprons
  for (const ix of roadIntersections) {
    const wid = ix.hx * 2, dep = ix.hz * 2;
    const geo = new THREE.PlaneGeometry(wid, dep, 6, 6);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i), lz = pos.getZ(i);
      const wx = ix.cx + lx, wz = ix.cz + lz;
      const ux = Math.min(1, Math.abs(lx) / ix.hx);
      const uz = Math.min(1, Math.abs(lz) / ix.hz);
      const u = Math.max(ux, uz);
      const crown = 1 - u * u;
      pos.setY(i, heightAt(wx, wz) + ROAD_EDGE_Y + (ROAD_CROWN_Y - ROAD_EDGE_Y) * crown);
      const edgeT = Math.max(0, (u - 0.80) / 0.20);
      colors[i * 3]     = cAsphCenter.r + (cAsphGutter.r - cAsphCenter.r) * edgeT;
      colors[i * 3 + 1] = cAsphCenter.g + (cAsphGutter.g - cAsphCenter.g) * edgeT;
      colors[i * 3 + 2] = cAsphCenter.b + (cAsphGutter.b - cAsphCenter.b) * edgeT;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    pushRoadGeo(geo, ix.cx, ix.cz, 0);

    // 4 raised beveled corner sidewalk aprons + corner curb caps (zero Z-fighting)
    const apronSize = WALK_W - 0.02;
    const slabH = 0.24, curbH = 0.25;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const ax = ix.cx + sx * (ix.hx + CURB_W + WALK_W * 0.5);
      const az = ix.cz + sz * (ix.hz + CURB_W + WALK_W * 0.5);
      if (usePlanner && MASTER_PLANNER.isOnRoad(ax, az, 0.25)) continue;
      const gh = heightAt(ax, az);
      walkSlabJobs.push({
        x: ax, y: gh + WALK_TOP_Y - slabH * 0.5, z: az, yaw: 0,
        sx: apronSize, sy: slabH, sz: apronSize, shade: 0.98,
      });
      sidewalkRects.push({
        x0: ax - WALK_W * 0.5 - CURB_W, x1: ax + WALK_W * 0.5 + CURB_W,
        z0: az - WALK_W * 0.5 - CURB_W, z1: az + WALK_W * 0.5 + CURB_W,
      });
      // L-shaped corner curb wrap sealing the corner cleanly
      const cxN = ix.cx + sx * (ix.hx + CURB_W * 0.5);
      const czN = ix.cz + sz * (ix.hz + CURB_W * 0.5);
      curbJobs.push({
        x: cxN, y: heightAt(cxN, czN) + CURB_TOP_Y - curbH * 0.5, z: czN, yaw: 0,
        sx: CURB_W, sy: curbH, sz: CURB_W,
      });
      // Corner curb returns along both intersection edges
      const rx = ix.cx + sx * (ix.hx + CURB_W + WALK_W * 0.5);
      const rz = ix.cz + sz * (ix.hz + CURB_W * 0.5);
      curbJobs.push({
        x: rx, y: heightAt(rx, rz) + CURB_TOP_Y - curbH * 0.5, z: rz, yaw: Math.PI / 2,
        sx: CURB_W, sy: curbH, sz: WALK_W - 0.02,
      });
      const rx2 = ix.cx + sx * (ix.hx + CURB_W * 0.5);
      const rz2 = ix.cz + sz * (ix.hz + CURB_W + WALK_W * 0.5);
      curbJobs.push({
        x: rx2, y: heightAt(rx2, rz2) + CURB_TOP_Y - curbH * 0.5, z: rz2, yaw: 0,
        sx: CURB_W, sy: curbH, sz: WALK_W - 0.02,
      });
    }
  }

  // 4. City driveway spurs (non-overlapping with buildings or sidewalks)
  const spurHits = (self, x0, z0, x1, z1) => {
    const hw = 2.6, pad = 0.6;
    const ax = Math.min(x0, x1) - hw, bx = Math.max(x0, x1) + hw;
    const az = Math.min(z0, z1) - hw, bz = Math.max(z0, z1) + hw;
    for (const o of BUILDINGS) {
      if (o === self) continue;
      if (ax < o.x + o.w / 2 + pad && bx > o.x - o.w / 2 - pad &&
          az < o.z + o.d / 2 + pad && bz > o.z - o.d / 2 - pad) return true;
    }
    return false;
  };
  for (const b of BUILDINGS) {
    if (b.style !== 'city' || b.rear) continue;
    const cands = [];
    for (const p of rawRoads) {
      const ax = p.x0 !== undefined ? p.x0 : p.x, az = p.z0;
      const bx = p.x1 !== undefined ? p.x1 : p.x, bz = p.z1;
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((b.x - ax) * dx + (b.z - az) * dz) / l2));
      const cx = ax + dx * t, cz = az + dz * t;
      cands.push({ x: cx, z: cz, d: Math.hypot(b.x - cx, b.z - cz), p });
    }
    cands.sort((a, b2) => a.d - b2.d);
    for (const c of cands.slice(0, 2)) {
      const dx = c.x - b.x, dz = c.z - b.z;
      const dl = Math.hypot(dx, dz) || 1;
      const ux = dx / dl, uz = dz / dl;
      const tx = Math.abs(ux) > 1e-6 ? (b.w / 2) / Math.abs(ux) : 1e9;
      const tz = Math.abs(uz) > 1e-6 ? (b.d / 2) / Math.abs(uz) : 1e9;
      const t = Math.min(tx, tz);
      // Stop cleanly behind the raised sidewalk outer edge so spurs never clip sidewalks
      const reach = roadHW(c.p) + CURB_W + WALK_W + 0.15;
      const sx = b.x + ux * (t + 0.4), sz = b.z + uz * (t + 0.4);
      const ex = c.x - ux * reach, ez = c.z - uz * reach;
      if (Math.hypot(ex - sx, ez - sz) < 5.5) break;
      if (!spurHits(b, sx, sz, ex, ez)) {
        addRoadRibbon(sx, sz, ex, ez, 2.2, true);
        break;
      }
    }
  }

  // 4b. Emit merged static frustum-culled road chunks (~10 draw calls instead of 100+)
  const roadMat = MAT_ROAD();
  for (const geos of roadBuckets.values()) {
    const merged = mergeStaticGeos(geos);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    const m = new THREE.Mesh(merged, roadMat);
    m.name = 'EXT_road_ribbon';
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    m.userData.isMergedRoad = true;
    scene.add(m);
    pathMeshes.push(m);
    if (typeof registerExtMesh === 'function') registerExtMesh(m);
  }

  // Helper: bucket static non-breakable instanced curb/sidewalk/joint jobs into 160 m
  // frustum-culled spatial chunks with exact bounding spheres so off-screen districts
  // skip both main-pass and shadow-pass rendering completely.
  const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(),
        _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
  const stampChunkedInstances = (jobs, baseGeo, matRef, opts) => {
    if (!jobs.length) return;
    const CELL = 160;
    const cells = new Map();
    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i];
      const key = Math.floor(j.x / CELL) + ',' + Math.floor(j.z / CELL);
      let arr = cells.get(key);
      if (!arr) { arr = []; cells.set(key, arr); }
      arr.push(j);
    }
    for (const list of cells.values()) {
      const im = new THREE.InstancedMesh(baseGeo, matRef, list.length);
      im.name = 'EXT_' + (opts.name || 'chunked_walk');
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < list.length; i++) {
        const j = list[i];
        _e.set(0, j.yaw, 0); _q.setFromEuler(_e);
        _p.set(j.x, j.y, j.z); _s.set(j.sx, j.sy, j.sz);
        _m4.compose(_p, _q, _s);
        im.setMatrixAt(i, _m4);
        if (opts.colored) {
          const sh = j.shade || 1;
          _c.setRGB(sh, sh, sh * 0.99);
          im.setColorAt(i, _c);
        }
        const pad = Math.max(j.sx, j.sz) * 0.55;
        if (j.x - pad < minX) minX = j.x - pad;
        if (j.x + pad > maxX) maxX = j.x + pad;
        if (j.y - j.sy < minY) minY = j.y - j.sy;
        if (j.y + j.sy > maxY) maxY = j.y + j.sy;
        if (j.z - pad < minZ) minZ = j.z - pad;
        if (j.z + pad > maxZ) maxZ = j.z + pad;
      }
      im.instanceMatrix.needsUpdate = true;
      if (opts.colored && im.instanceColor) im.instanceColor.needsUpdate = true;
      im.castShadow = !!opts.castShadow;
      im.receiveShadow = true;
      const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
      const rad = Math.hypot(maxX - cx, maxY - cy, maxZ - cz) + 1.0;
      im.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), rad);
      im.frustumCulled = true;
      if (opts.tag) im.userData[opts.tag] = true;
      scene.add(im);
      pathMeshes.push(im);
      if (typeof registerExtMesh === 'function') registerExtMesh(im);
    }
  };

  // 5. Stamp frustum-culled chunked beveled curb stones
  if (curbJobs.length) {
    const curbGeo = makeBeveledSlabGeo(0.08, 0.015, 0.14);
    stampChunkedInstances(curbJobs, curbGeo, MAT_CURB(), { name: 'curb', castShadow: true, colored: false, tag: 'isStreetCurb' });
  }

  // 6. Stamp frustum-culled chunked recessed sidewalk joint bedding
  if (jointBedJobs.length) {
    const bedGeo = new THREE.BoxGeometry(1, 1, 1);
    stampChunkedInstances(jointBedJobs, bedGeo, MAT_WALK_JOINT(), { name: 'joint_bed', castShadow: false, colored: false, tag: 'isWalkJoint' });
  }

  // 7. Stamp frustum-culled chunked beveled concrete sidewalk slabs
  if (walkSlabJobs.length) {
    const slabGeo = makeBeveledSlabGeo(0.016, 0.016, 0.11);
    stampChunkedInstances(walkSlabJobs, slabGeo, MAT_WALK_SLAB(), { name: 'sidewalk_slab', castShadow: false, colored: true, tag: 'isSidewalkSlab' });
  }

  // 8. Curbside decorative planters — semantically anchored onto sidewalks via MASTER_PLANNER
  const planterSpots = [
    [191.5, 491.5], [208.5, 491.5], [191.5, 508.5], [208.5, 508.5],
    [208.5, 455], [208.5, 535], [191.5, 565], [191.5, 605],
    [140, 508.5], [256, 508.5],
  ];
  const pBoxGeo = new THREE.BoxGeometry(1.3, 0.55, 1.3);
  const shrubGeo = new THREE.SphereGeometry(0.56, 9, 7);
  const shrubMat = mat('planterShrub', () => surfMat(0x2a4b24, 'rock', 0.94, 0));
  for (const [rawPx, rawPz] of planterSpots) {
    const a = _mpAnchorProp({
      kind: 'planter', surface: 'sidewalk',
      x: rawPx, z: rawPz, hx: 0.68, hz: 0.68, hy: 0.55,
      allowSnap: true, allowNudge: true,
    });
    if (!a.ok) continue;
    const pg = new THREE.Group();
    pg.position.set(a.x, a.y, a.z);
    const curb = new THREE.Mesh(pBoxGeo, MAT_CURB());
    curb.position.y = 0.26;
    curb.castShadow = curb.receiveShadow = true;
    const shrub = new THREE.Mesh(shrubGeo, shrubMat);
    shrub.scale.set(1.05, 0.72, 1.05);
    shrub.position.y = 0.76;
    shrub.receiveShadow = true;
    shrub.userData.keepPh = true;
    shrub.castShadow = true;
    pg.add(curb, shrub);
    scene.add(pg);
    pathMeshes.push(curb, shrub, pg);
    if (typeof phDecorSwap === 'function') phDecorSwap(pg, 'planter_box_01', { size: 1.35 });
  }
}
// ---------- houses ----------
function buildHouse(cfg) {
  const { x: hx, z: hz, w, d, h } = cfg;
  const gy = heightAt(hx, hz);
  const t = 0.18, bot = 0.15, top = bot + h;
  const wh = top - bot;
  const wb = -0.35, wwc = (wb + top) / 2, wwh = top - wb; // walls bury 0.35 m below grade — no crawlspace gap
  // door face: 'front' (+z, default), 'back' (-z), 'left' (-x), 'right' (+x).
  // Houses beside the N-S path use left/right so their doors face it.
  const face = cfg.front || 'front';
  const zDoor = face === 'front' || face === 'back';
  const doorZ = face === 'front' ? d / 2 : face === 'back' ? -d / 2 : 0;
  const doorX = face === 'right' ? w / 2 : face === 'left' ? -w / 2 : 0;
  const doorU = zDoor ? w / 2 : d / 2; // wall half-length, for corner dressing
  // door-local → house-local: u runs along the wall, v outward from the face
  const dxy = (u, v) => zDoor
    ? [u, Math.sign(doorZ) * (d / 2 + v)]
    : [Math.sign(doorX) * (w / 2 + v), u];
  const house = { group: new THREE.Group(), bodies: [], aabbs: [], door: null };
  const g = house.group;
  g.position.set(hx, gy, hz);
  scene.add(g);
  // plank/shingle textures are grayscale — cfg.wall/roof tints still apply.
  // The smithy is stone-built — the only masonry house in the village.
  const wallCol = cfg.wall != null ? cfg.wall : 0x7a5636;
  const wallMat = cfg.smith
    ? mat('wallStone', () => surfMat(0x7d7668, 'stone', 0.96, 0.05))
    : mat('wallP' + wallCol, () => new THREE.MeshStandardMaterial({ color: wallCol, map: plankTexture(), roughness: 0.92 }));
  const roofCol = cfg.roof != null ? cfg.roof : 0x54402c;
  const roofMat = mat('roofS' + roofCol, () => new THREE.MeshStandardMaterial({ color: roofCol, map: shingleTexture(), roughness: 0.95 }));
  const gableMat = mat('gable' + wallCol, () => surfMat(wallCol, 'wood', 0.92, 0.02));

  // wall/floor segment: mesh in house-local coords, cannon body + AABB in world
  const solid = (lx, ly, lz, sw, sh, sd, m) => {
    const mesh = addBox(g, sw, sh, sd, lx, ly, lz, m);
    const wx = hx + lx, wy = gy + ly, wz = hz + lz;
    const body = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(wx, wy, wz) });
    body.addShape(new CANNON.Box(new CANNON.Vec3(sw / 2, sh / 2, sd / 2)));
    PHYS_WORLD.addBody(body);
    const aabb = {
      minX: wx - sw / 2, maxX: wx + sw / 2,
      minZ: wz - sd / 2, maxZ: wz + sd / 2,
      y0: wy - sh / 2, y1: wy + sh / 2, off: false,
    };
    STATIC_AABBS.push(aabb);
    house.bodies.push(body);
    house.aabbs.push(aabb);
    return { mesh, body, aabb };
  };

  // floor + walls — the doorway (1.45 m, player diameter is 0.9) lives on
  // cfg.front's face; every other wall is whole. ry stays 0 → AABBs exact.
  const DW = 1.45, DH = 2.15;
  solid(0, bot / 2, 0, w, bot, d, MAT_FLOOR());
  // stone footing — proud of the walls, hides the buried wall base
  addBox(g, w + 0.3, 0.55, d + 0.3, 0, -0.12, 0, MAT_STONE_D());
  if (zDoor) {
    const segW = w / 2 - DW / 2, segCx = (w / 2 + DW / 2) / 2;
    const zf = Math.sign(doorZ) * (d / 2 - t / 2), zb = -Math.sign(doorZ) * (d / 2 - t / 2);
    solid(-segCx, wwc, zf, segW, wwh, t, wallMat);                                     // door wall L
    solid( segCx, wwc, zf, segW, wwh, t, wallMat);                                     // door wall R
    solid(0, bot + DH + (wh - DH) / 2, zf, DW, wh - DH, t, wallMat);                   // lintel
    solid(0, wwc, zb, w, wwh, t, wallMat);                                             // opposite wall
    solid(-w / 2 + t / 2, wwc, 0, t, wwh, d, wallMat);                                 // left side
    solid( w / 2 - t / 2, wwc, 0, t, wwh, d, wallMat);                                 // right side
  } else {
    solid(0, wwc, -d / 2 + t / 2, w, wwh, t, wallMat);                                 // back
    solid(0, wwc,  d / 2 - t / 2, w, wwh, t, wallMat);                                 // front
    const segD = d / 2 - DW / 2, segCz = (d / 2 + DW / 2) / 2;
    const xf = Math.sign(doorX) * (w / 2 - t / 2), xb = -Math.sign(doorX) * (w / 2 - t / 2);
    solid(xf, wwc, -segCz, t, wwh, segD, wallMat);                                     // door wall (z−)
    solid(xf, wwc,  segCz, t, wwh, segD, wallMat);                                     // door wall (z+)
    solid(xf, bot + DH + (wh - DH) / 2, 0, t, wh - DH, DW, wallMat);                   // lintel
    solid(xb, wwc, 0, t, wwh, d, wallMat);                                             // opposite wall
  }

  // gable ends — extruded triangles closing the roof peak
  const rise = 1.5;
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-(d / 2 + 0.15), 0);
  gableShape.lineTo(d / 2 + 0.15, 0);
  gableShape.lineTo(0, rise + 0.12);
  gableShape.closePath();
  const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: 0.16, bevelEnabled: false });
  gableGeo.rotateY(Math.PI / 2); // thickness -> x, span -> z
  gableGeo.translate(-0.08, 0, 0); // center the 0.16 thickness on x = 0
  for (const sx of [-1, 1]) {
    const m = new THREE.Mesh(gableGeo, gableMat);
    m.position.set(sx * (w / 2 - 0.02), top, 0);
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  }

  // roof — two slabs meeting at a ridge along x
  const half = d / 2 + 0.5, slopeLen = Math.sqrt(half * half + rise * rise);
  const ang = Math.atan2(rise, half);
  for (const sz of [-1, 1]) {
    const m = addBox(g, w + 0.9, 0.14, slopeLen,
      0, top + rise / 2 - 0.04, sz * (d / 4 + 0.25), roofMat);
    m.rotation.x = sz * ang;
    const body = new CANNON.Body({
      mass: 0,
      position: new CANNON.Vec3(hx, gy + top + rise / 2 - 0.04, hz + sz * (d / 4 + 0.25)),
    });
    body.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), sz * ang);
    body.addShape(new CANNON.Box(new CANNON.Vec3((w + 0.9) / 2, 0.07, slopeLen / 2)));
    PHYS_WORLD.addBody(body);
    house.bodies.push(body);
    // conservative AABB covering the tilted slab
    const ex = (w + 0.9) / 2, ez = Math.abs(Math.cos(ang)) * slopeLen / 2 + Math.abs(Math.sin(ang)) * 0.07;
    const ey = Math.abs(Math.sin(ang)) * slopeLen / 2 + Math.abs(Math.cos(ang)) * 0.07;
    const cx = hx, cy = gy + top + rise / 2 - 0.04, cz = hz + sz * (d / 4 + 0.25);
    const aabb = { minX: cx - ex, maxX: cx + ex, minZ: cz - ez, maxZ: cz + ez, y0: cy - ey, y1: cy + ey, off: false };
    STATIC_AABBS.push(aabb);
    house.aabbs.push(aabb);
  }

  // door — hinged pivot on the jamb, swings inward. The leaf + dressing
  // are built along +x inside doorG; yaw lays the leaf onto the door face
  // and `swing` (±1.9 rad ≈ 109°) rotates it toward the interior. Signs
  // were verified per face so every door opens into the house.
  const DF = {
    front: { yaw: 0,             swing:  1.9 },
    back:  { yaw: 0,             swing: -1.9 },
    right: { yaw: -Math.PI / 2,  swing: -1.9 },
    left:  { yaw: -Math.PI / 2,  swing:  1.9 },
  }[face];
  const pivot = new THREE.Group();
  const [dhx, dhz] = dxy(-0.725, 0.03); // hinge: left jamb, just proud of the face
  pivot.position.set(dhx, bot + 1.05, dhz);
  const doorG = new THREE.Group();
  doorG.rotation.y = DF.yaw;
  pivot.add(doorG);
  const doorMesh = addBox(doorG, 1.46, 2.1, 0.09, 0.73, 0, 0, MAT_DOOR());
  // door dressing — Z-braces + iron knob, all swing with the panel
  addBox(doorG, 1.3, 0.12, 0.1, 0.73, 0.62, 0.02, MAT_TRIM());
  addBox(doorG, 1.3, 0.12, 0.1, 0.73, -0.62, 0.02, MAT_TRIM());
  addBox(doorG, 0.12, 1.9, 0.1, 0.16, 0, 0.02, MAT_TRIM());
  addBox(doorG, 0.12, 1.9, 0.1, 1.3, 0, 0.02, MAT_TRIM());
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), MAT_IRON());
  knob.position.set(1.28, 0, 0.09); knob.castShadow = true;
  doorG.add(knob);
  doorMesh.userData.door = null; // set below
  g.add(pivot);
  // door frame + stone step — laid onto whichever face the door uses
  if (zDoor) {
    const fz = Math.sign(doorZ) * (d / 2 + 0.05);
    addBox(g, 0.14, 2.35, 0.16, -0.8, bot + 1.17, fz, MAT_TRIM());
    addBox(g, 0.14, 2.35, 0.16,  0.8, bot + 1.17, fz, MAT_TRIM());
    addBox(g, 1.85, 0.16, 0.16, 0, bot + 2.4, fz, MAT_TRIM());
    addBox(g, 1.7, 0.14, 0.55, 0, 0.07, Math.sign(doorZ) * (d / 2 + 0.42), MAT_STONE_D());
  } else {
    const fx = Math.sign(doorX) * (w / 2 + 0.05);
    addBox(g, 0.16, 2.35, 0.14, fx, bot + 1.17, -0.8, MAT_TRIM());
    addBox(g, 0.16, 2.35, 0.14, fx, bot + 1.17,  0.8, MAT_TRIM());
    addBox(g, 0.16, 0.16, 1.85, fx, bot + 2.4, 0, MAT_TRIM());
    addBox(g, 0.55, 0.14, 1.7, Math.sign(doorX) * (w / 2 + 0.42), 0.07, 0, MAT_STONE_D());
  }
  // static collider covering the closed leaf
  const dwy = gy + bot + 1.05;
  let doorBody, doorAabb;
  if (zDoor) {
    const zs = Math.sign(doorZ);
    doorBody = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(hx, dwy, hz + zs * (d / 2 + 0.03)) });
    doorBody.addShape(new CANNON.Box(new CANNON.Vec3(0.73, 1.05, 0.05)));
    doorAabb = zs > 0
      ? { minX: hx - 0.74, maxX: hx + 0.74, minZ: hz + d / 2 - 0.06, maxZ: hz + d / 2 + 0.12, y0: gy + bot - 0.02, y1: gy + bot + 2.18, off: false }
      : { minX: hx - 0.74, maxX: hx + 0.74, minZ: hz - d / 2 - 0.12, maxZ: hz - d / 2 + 0.06, y0: gy + bot - 0.02, y1: gy + bot + 2.18, off: false };
  } else {
    const xs = Math.sign(doorX);
    doorBody = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(hx + xs * (w / 2 + 0.03), dwy, hz) });
    doorBody.addShape(new CANNON.Box(new CANNON.Vec3(0.05, 1.05, 0.73)));
    doorAabb = xs > 0
      ? { minX: hx + w / 2 - 0.06, maxX: hx + w / 2 + 0.12, minZ: hz - 0.74, maxZ: hz + 0.74, y0: gy + bot - 0.02, y1: gy + bot + 2.18, off: false }
      : { minX: hx - w / 2 - 0.12, maxX: hx - w / 2 + 0.06, minZ: hz - 0.74, maxZ: hz + 0.74, y0: gy + bot - 0.02, y1: gy + bot + 2.18, off: false };
  }
  PHYS_WORLD.addBody(doorBody);
  house.bodies.push(doorBody);
  STATIC_AABBS.push(doorAabb);
  house.aabbs.push(doorAabb);
  const door = { pivot, mesh: doorMesh, body: doorBody, aabb: doorAabb, open: 0, target: 0, solid: true, house, swing: DF.swing };
  doorMesh.userData.door = door;
  doors.push(door);
  house.door = door;

  // ---------- dressing: windows + per-house details (all decorative) ----------
  const winZ = (lx, y) => { // window on the +z face, with sill + shutters + mullion
    addBox(g, 0.92, 0.1, 0.22, lx, y - 0.52, d / 2 + 0.08, MAT_TRIM());   // sill
    addBox(g, 0.8, 0.95, 0.09, lx, y, d / 2 + 0.03, MAT_TRIM());
    addBox(g, 0.64, 0.79, 0.11, lx, y, d / 2 + 0.05, MAT_GLASS());
    addBox(g, 0.05, 0.79, 0.12, lx, y, d / 2 + 0.055, MAT_TRIM());
    addBox(g, 0.14, 0.8, 0.05, lx - 0.48, y, d / 2 + 0.04, MAT_TRIM());
    addBox(g, 0.14, 0.8, 0.05, lx + 0.48, y, d / 2 + 0.04, MAT_TRIM());
  };
  const winX = (sx, y, lz) => { // window on a ±x face
    addBox(g, 0.22, 0.1, 0.92, sx * (w / 2 + 0.08), y - 0.52, lz, MAT_TRIM());
    addBox(g, 0.09, 0.95, 0.8, sx * (w / 2 + 0.03), y, lz, MAT_TRIM());
    addBox(g, 0.11, 0.79, 0.64, sx * (w / 2 + 0.045), y, lz, MAT_GLASS());
    addBox(g, 0.12, 0.79, 0.05, sx * (w / 2 + 0.05), y, lz, MAT_TRIM());
  };
  const wx = Math.min(w / 2 - 1.0, 3.6); // front window offset from center
  winZ(-wx, 1.55); winZ(wx, 1.55);
  if (face !== 'right') winX(1, 1.55, -d * 0.12);
  if (face !== 'left')  winX(-1, 1.55, -d * 0.12);

  // ---------- architectural trim ----------
  // half-timbered frame: corner posts + top plates on back/side walls
  for (const sx of [-1, 1]) for (const sz of [-1, 1])
    addBox(g, 0.16, top + 0.2, 0.16, sx * (w / 2 - 0.09), (top - 0.2) / 2, sz * (d / 2 - 0.09), MAT_TRIM());
  addBox(g, w - 0.3, 0.16, 0.12, 0, 2.35, -d / 2 + 0.06, MAT_TRIM());                    // back plate
  for (const sx of [-1, 1])
    addBox(g, 0.12, 0.16, d - 0.3, sx * (w / 2 - 0.06), 2.35, 0, MAT_TRIM());            // side plates
  // ridge cap along the roof peak
  addBox(g, w + 1.0, 0.14, 0.36, 0, top + rise + 0.04, 0, MAT_TRIM());
  // gable braces — diagonal timbers on both gable faces
  const braceLen = Math.sqrt(Math.pow(d / 2 + 0.1, 2) + rise * rise);
  const braceAng = Math.atan2(rise, d / 2 + 0.1);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const b = addBox(g, 0.07, 0.13, braceLen,
      sx * (w / 2 + 0.09), top + rise / 2 + 0.04, sz * (d / 4 + 0.04), MAT_TRIM());
    b.rotation.x = sz * braceAng;
  }

  if (!cfg.smith) {
    // hanging lantern — interiors go dark under the roof; this is the lamp
    const lx = 0.5, ly = bot + h - 0.5, lz = -d * 0.1;
    addBox(g, 0.03, 0.25, 0.03, lx, ly + 0.32, lz, MAT_IRON());
    addBox(g, 0.17, 0.22, 0.17, lx, ly, lz, MAT_IRON());
    addBox(g, 0.1, 0.14, 0.1, lx, ly, lz, MAT_EMBER());
    addLamp(g, lx, ly - 0.02, lz, { color: 0xffb765, intensity: 1.5, distance: 9, min: 0.15 });
  }

  if (cfg.smith) {
    // ---------- blacksmith's workshop ----------
    // forge against the back wall: stone body, iron top, glowing coals
    const fx0 = -w * 0.22, fz0 = -d / 2 + 0.75;
    addBox(g, 1.7, 1.0, 0.9, fx0, 0.65, fz0, MAT_STONE_D());
    addBox(g, 1.5, 0.12, 0.7, fx0, 1.21, fz0, MAT_IRON());
    addBox(g, 0.5, 0.06, 0.4, fx0, 1.27, fz0 - 0.05, MAT_EMBER());
    addLamp(g, fx0, 1.6, fz0 + 0.7, { color: 0xff6a22, intensity: 2.6, distance: 13, min: 0.5, flicker: true });
    // forge chimney — full height, clears the ridge
    addBox(g, 0.55, h + 2.4, 0.55, -w * 0.36, (h + 2.4) / 2 + bot, -d / 2 + 0.45, MAT_STONE_D());
    addBox(g, 0.65, 0.14, 0.65, -w * 0.36, h + 2.5 + bot, -d / 2 + 0.45, MAT_STONE_D());
    // anvil on a stump
    addBox(g, 0.45, 0.45, 0.45, -0.6, 0.38, -d / 2 + 1.9, wallMat);
    addBox(g, 0.55, 0.22, 0.3, -0.6, 0.71, -d / 2 + 1.9, MAT_IRON());
    addBox(g, 0.16, 0.1, 0.32, -0.6, 0.87, -d / 2 + 1.9, MAT_IRON());
    // workbench along the right wall
    addBox(g, 1.9, 0.12, 0.85, w / 2 - 1.0, 1.05, -0.5, wallMat);
    for (const [lx, lz] of [[w / 2 - 1.8, -0.88], [w / 2 - 0.2, -0.88], [w / 2 - 1.8, -0.12], [w / 2 - 0.2, -0.12]])
      addBox(g, 0.09, 0.9, 0.09, lx, 0.6, lz, wallMat);
    // coal pile by the forge + quench trough
    for (let i = 0; i < 6; i++)
      addBox(g, 0.22, 0.16, 0.2, fx0 + 0.9 + (i % 3) * 0.26, 0.23 + Math.floor(i / 3) * 0.15, fz0 + 1.5, MAT_COAL());
    const trough = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 1.1, 10), MAT_IRON());
    trough.rotation.z = Math.PI / 2;
    trough.position.set(0.6, 0.55, -d / 2 + 1.7); trough.castShadow = true;
    g.add(trough);
    // hanging tools on the back wall
    for (let i = 0; i < 3; i++) {
      addBox(g, 0.05, 0.55, 0.03, -2.7 + i * 0.4, 2.35, -d / 2 + t + 0.06, MAT_IRON());
      if (i === 0) addBox(g, 0.16, 0.12, 0.05, -2.7, 2.62, -d / 2 + t + 0.06, MAT_IRON());
    }
    // exterior: sign post beside the door (follows cfg.front)
    const [spx, spz] = dxy(doorU + 0.6, 0.9);
    const [ssx, ssz] = dxy(doorU + 0.45, 0.9);
    addBox(g, 0.12, 1.6, 0.12, spx, 0.8, spz, wallMat);
    addBox(g, zDoor ? 0.95 : 0.08, 0.5, zDoor ? 0.08 : 0.95, ssx, 1.6, ssz, MAT_CRATE());
  } else if (cfg.deco === 'chimney') {
    // stone chimney through the back roof slope + firewood stack
    const chx = w * 0.22, chz = -d * 0.14;
    addBox(g, 0.5, 1.5, 0.5, chx, top + 0.85, chz, MAT_STONE_D());
    addBox(g, 0.62, 0.12, 0.62, chx, top + 1.62, chz, MAT_STONE_D());
    const fv = zDoor ? -0.5 : 0.55; // tucked to the wall on z-faces, clear of it on x-faces
    for (let i = 0; i < 4; i++) {
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 1.0, 7), wallMat);
      const [lx, lz] = dxy(-doorU - 0.7 + i * 0.02, fv);
      if (zDoor) log.rotation.z = Math.PI / 2; else log.rotation.x = Math.PI / 2;
      log.position.set(lx, 0.14 + (i % 2) * 0.15, lz);
      log.castShadow = true; g.add(log);
    }
  } else if (cfg.deco === 'crate') {
    // stacked crates + barrel by the door (follows cfg.front)
    const [c1x, c1z] = dxy( doorU + 0.5, 0.7);
    const [c2x, c2z] = dxy( doorU + 0.55, 0.65);
    const [c3x, c3z] = dxy(-doorU - 0.45, 0.9);
    const [brx, brz] = dxy(-doorU - 0.5, 0.8);
    addBox(g, 0.78, 0.78, 0.78, c1x, 0.39, c1z, MAT_CRATE());
    addBox(g, 0.55, 0.55, 0.55, c2x, 1.05, c2z, MAT_CRATE());
    addBox(g, 0.6, 0.6, 0.6, c3x, 0.3, c3z, wallMat);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.38, 0.9, 10), MAT_DOOR());
    barrel.position.set(brx, 0.45, brz); barrel.castShadow = true;
    g.add(barrel);
  } else if (cfg.deco === 'inn') {
    // ---------- The Gilded Hart — inn interior + exterior ----------
    // taproom counter along the back wall
    addBox(g, 3.0, 1.05, 0.75, -w * 0.22, 0.68, -d / 2 + 1.1, MAT_CRATE());
    addBox(g, 3.1, 0.08, 0.85, -w * 0.22, 1.24, -d / 2 + 1.1, MAT_TRIM());
    // mugs on the counter
    for (let i = 0; i < 4; i++)
      addBox(g, 0.09, 0.14, 0.09, -w * 0.22 - 1.1 + i * 0.75, 1.35, -d / 2 + 1.1, MAT_DOOR());
    // two round tables + benches
    for (const [tx, tz] of [[1.3, -0.6], [0.2, 0.9]]) {
      const top = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.07, 12), MAT_CRATE());
      top.position.set(tx, 0.78, tz); top.castShadow = true; g.add(top);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.74, 8), MAT_TRIM());
      leg.position.set(tx, 0.39, tz); leg.castShadow = true; g.add(leg);
      for (const s of [-1, 1])
        addBox(g, 0.5, 0.08, 0.28, tx + s * 0.85, 0.42, tz, MAT_TRIM());
    }
    // hearth on the back wall — firelight for the taproom
    addBox(g, 1.1, 1.3, 0.5, w * 0.3, 0.8, -d / 2 + 0.4, MAT_STONE_D());
    addBox(g, 0.7, 0.5, 0.3, w * 0.3, 0.45, -d / 2 + 0.55, MAT_COAL());
    addBox(g, 0.5, 0.3, 0.15, w * 0.3, 0.32, -d / 2 + 0.72, MAT_EMBER());
    addLamp(g, w * 0.3, 0.7, -d / 2 + 1.0, { color: 0xff8a3a, intensity: 1.8, distance: 8, min: 0.3, flicker: true });
    // kegs by the counter
    for (let i = 0; i < 2; i++) {
      const keg = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.85, 10), MAT_DOOR());
      keg.position.set(-w * 0.42 + i * 0.7, 0.55, -d / 2 + 1.6); keg.castShadow = true;
      g.add(keg);
    }
    // barrels out front
    for (let i = 0; i < 2; i++) {
      const [bx, bz] = dxy(-doorU - 0.4 + i * 0.75, 0.8);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.85, 10), MAT_DOOR());
      barrel.position.set(bx, 0.45, bz); barrel.castShadow = true;
      g.add(barrel);
    }
  } else if (cfg.deco === 'garden') {
    // window boxes with blooms under the front windows + a bush by the door
    for (const s of [-1, 1]) {
      addBox(g, 0.72, 0.15, 0.24, s * wx, 1.06, d / 2 + 0.1, wallMat);
      for (let i = 0; i < 3; i++) {
        const fl = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 5),
          mat('flower' + i, () => new THREE.MeshStandardMaterial({ color: [0xd94f4f, 0xe8c84a, 0xc77ad4][i], roughness: 0.8 })));
        fl.position.set(s * wx - 0.22 + i * 0.22, 1.17, d / 2 + 0.1);
        g.add(fl);
      }
    }
    const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(0.55, 0),
      new THREE.MeshStandardMaterial({ color: 0x3f6b2e, roughness: 1 }));
    bush.scale.y = 0.65;
    const [bushx, bushz] = dxy(-doorU - 1.0, 0.4);
    bush.position.set(bushx, 0.38, bushz); bush.castShadow = true;
    g.add(bush);
  }
  return house;
}

function buildTown() {
  for (const cfg of HOUSES) houses.push(buildHouse(cfg));
}

// ---------- street lamps ----------
// Two lamp posts flanking the village walk — fully TK-able (grab, hurl,
// shove). Dynamic bodies; the light only works while the lamp stands
// upright on the ground — held, tipped, or dangling = dark.
const tkLamps = [];
function buildStreetLamps() {
  // streetlights flanking the arterial + cross street — semantically anchored to sidewalks
  const lampSpots = [
    [191.5, 470], [208.5, 470], [191.5, 530], [208.5, 530],   // 4-lane arterial sidewalks
    [191.5, 440], [208.5, 440], [191.5, 560], [208.5, 560],   // arterial, far rows
    [140, 508.5], [256, 508.5],                               // 4-lane cross street
    // east wing — spine walks + cross-street extension, staggered
    // to stay clear of the curbside cars
    [514.7, 440], [525.3, 490], [514.7, 620], [525.3, 640],
    [420, 491.5], [600, 508.5],
  ];
  const baseGeo   = new THREE.CylinderGeometry(0.11, 0.16, 0.46, 8);
  const poleGeo   = new THREE.CylinderGeometry(0.05, 0.085, 2.95, 8);
  const collarGeo = new THREE.CylinderGeometry(0.11, 0.09, 0.12, 8);
  const capGeo    = new THREE.ConeGeometry(0.27, 0.22, 8);
  const lensGeo   = new THREE.CylinderGeometry(0.13, 0.11, 0.28, 8);
  for (const [rawX, rawZ] of lampSpots) {
    const a = _mpAnchorProp({
      kind: 'lamp', surface: 'sidewalk',
      x: rawX, z: rawZ, hx: 0.24, hz: 0.24, hy: 1.8,
      allowSnap: true, allowNudge: true,
    });
    if (!a.ok) continue;
    const x = a.x, z = a.z, gy = a.y;
    const g = new THREE.Group();
    g.position.set(x, gy + 1.8, z);
    scene.add(g);
    const vis = new THREE.Group();
    vis.position.y = -1.8;
    g.add(vis);
    const base = new THREE.Mesh(baseGeo, MAT_IRON());
    base.position.y = 0.23; base.castShadow = base.receiveShadow = true;
    const pole = new THREE.Mesh(poleGeo, MAT_IRON());
    pole.position.y = 1.92; pole.castShadow = pole.receiveShadow = true;
    const collar = new THREE.Mesh(collarGeo, MAT_IRON());
    collar.position.y = 3.38;
    const emberMat = MAT_EMBER().clone();
    const lens = new THREE.Mesh(lensGeo, emberMat);
    lens.position.y = 3.56;
    const cap = new THREE.Mesh(capGeo, MAT_IRON());
    cap.position.y = 3.79; cap.castShadow = true;
    vis.add(base, pole, collar, lens, cap);
    const lamp = {
      group: g, emberMat, light: null, held: false, broken: false,
      mass: 18, support: 1.8,
      home: new CANNON.Vec3(x, gy + 1.8, z),
      hitMeshes: [],
    };
    lamp.light = addLamp(vis, 0, 3.55, 0,
      { color: 0xffb765, intensity: 1.9, distance: 13, min: 0.08, flicker: true, persistent: true });
    const body = new CANNON.Body({ mass: lamp.mass, position: lamp.home.clone() });
    body.addShape(new CANNON.Box(new CANNON.Vec3(0.18, 1.8, 0.18)));
    body.allowSleep = true;
    if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(body);
    body.sleep();
    PHYS_WORLD.addBody(body);
    lamp.body = body;
    g.traverse(o => { if (o.isMesh) { o.userData.lamp = lamp; lamp.hitMeshes.push(o); } });
    tkLamps.push(lamp);
  }
}

// TK hooks — body kinematic/dynamic is handled by tk.js's generic path
function lampGrab(l) { l.held = true; if (l.body) l.body.wakeUp(); }
function lampRelease(l) { l.held = false; }
function lampHitMeshes() {
  const arr = tkLamps.flatMap(l => l.hitMeshes);
  if (typeof brutalistPoleHitMeshes === 'function') arr.push(...brutalistPoleHitMeshes());
  return arr;
}

function updateLamps(dt, time) {
  const pulse = 1.2 + 0.4 * Math.sin((time || 0) * 9);
  const px = (typeof player !== 'undefined' && player && player.pos) ? player.pos.x : 0;
  const pz = (typeof player !== 'undefined' && player && player.pos) ? player.pos.z : 0;
  for (const l of tkLamps) {
    const b = l.body;
    if (!l.held && b.sleepState === CANNON.Body.SLEEPING) {
      if (l.broken) {
        l.light.visible = false;
        l.light.intensity = 0;
        l.emberMat.emissiveIntensity = 0.0;
      } else if (l.light.visible) {
        const dx = b.position.x - px, dz = b.position.z - pz;
        if (dx * dx + dz * dz < 65 * 65) l.emberMat.emissiveIntensity = pulse;
      }
      continue;
    }
    // analytic ground — cannon has no terrain collider
    const gy = typeof surfaceHeightAt === 'function'
      ? surfaceHeightAt(b.position.x, b.position.z)
      : (heightAt(b.position.x, b.position.z) + sidewalkLiftAt(b.position.x, b.position.z));
    if (b.type === CANNON.Body.DYNAMIC && typeof settleDynamicBodyOnGround === 'function') {
      settleDynamicBodyOnGround(b, gy, dt);
    } else {
      const floorY = gy + 1.8;
      if (b.position.y < floorY) b.position.y = floorY;
    }
    l.group.position.set(b.position.x, b.position.y, b.position.z);
    l.group.quaternion.copy(b.quaternion);
    // light works only standing upright on the ground and unbroken
    const q = b.quaternion;
    const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
    const clear = b.position.y - 1.8 - gy;
    const on = !l.broken && !l.held && upY > 0.55 && clear < 0.7;
    l.light.visible = on;
    if (!on) l.light.intensity = 0;
    l.emberMat.emissiveIntensity = on ? pulse : (l.broken ? 0.0 : 0.02);
  }
}

function resetLamps() {
  for (const l of tkLamps) {
    l.held = false;
    l.broken = false;
    const b = l.body;
    b.type = CANNON.Body.DYNAMIC;
    b.position.copy(l.home);
    b.quaternion.set(0, 0, 0, 1);
    b.velocity.set(0, 0, 0);
    b.angularVelocity.set(0, 0, 0);
    b.sleep();
    l.group.position.set(l.home.x, l.home.y, l.home.z);
    l.group.quaternion.identity();
    l.light.visible = true;
    l.emberMat.emissiveIntensity = 1.2;
  }
}

// ---------- friendly NPCs ----------
// 3 townsfolk idle inside the houses, 1 quest-giver waits outside on the
// plaza path. Bubbles are canvas sprites with dynamic text.
function drawBubble(sprite, text) {
  const c = sprite.userData.bubble.canvas, ctx = sprite.userData.bubble.ctx;
  const w = 440;
  // word-wrap at the largest size that fits the box width; single
  // unbreakable words shrink the font instead of overflowing
  const maxW = w - 56;
  let size = 30, lines = null;
  for (; size >= 15; size -= 2) {
    ctx.font = `bold ${size}px system-ui, sans-serif`;
    const words = text.split(' ');
    let ls = [], cur = '';
    for (const word of words) {
      const test = cur ? cur + ' ' + word : word;
      if (!cur || ctx.measureText(test).width <= maxW) cur = test;
      else { ls.push(cur); cur = word; }
    }
    if (cur) ls.push(cur);
    lines = ls;
    if (ls.every(l => ctx.measureText(l).width <= maxW)) break;
  }
  // safety cap — absurdly long strings still truncate, but generously
  if (lines.length > 7) {
    const keep = lines.slice(0, 6);
    let rest = lines.slice(6).join(' ');
    while (rest.length && ctx.measureText(rest + ' …').width > maxW) rest = rest.slice(0, -1);
    keep.push(rest.trimEnd() + ' …');
    lines = keep;
  }
  // canvas grows to fit the wrapped text — no more "…" cutoffs on
  // ordinary dialog. Resizing clears the context, so state is set after.
  const lh = size * 1.22;
  const h = Math.min(340, Math.max(110, Math.ceil(34 + lines.length * lh)));
  if (c.height !== h) c.height = h;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(12,18,24,0.88)';
  ctx.strokeStyle = 'rgba(130,210,245,0.42)';
  ctx.lineWidth = 3;
  const r = 16;
  ctx.beginPath();
  ctx.moveTo(r, 4); ctx.lineTo(w - r, 4); ctx.quadraticCurveTo(w - 4, 4, w - 4, r);
  ctx.lineTo(w - 4, h - r); ctx.quadraticCurveTo(w - 4, h - 4, w - r, h - 4);
  ctx.lineTo(r, h - 4); ctx.quadraticCurveTo(4, h - 4, 4, h - r);
  ctx.lineTo(4, r); ctx.quadraticCurveTo(4, 4, r, 4);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  // tail
  ctx.beginPath();
  ctx.moveTo(w / 2 - 14, h - 4); ctx.lineTo(w / 2, h + 14); ctx.lineTo(w / 2 + 14, h - 4);
  ctx.closePath(); ctx.fill();
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  ctx.fillStyle = '#edf6fc';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const y0 = h / 2 - (lines.length - 1) * lh / 2 + 1;
  lines.forEach((l, i) => ctx.fillText(l, w / 2, y0 + i * lh));
  // sleek proportional world scale so single-word greetings don't look oversized
  const bw = lines.length === 1 && text.length <= 10 ? 1.35 : 1.78;
  sprite.scale.set(bw, bw * h / w, 1);
  sprite.position.y = 2.02 + sprite.scale.y * 0.5;
  sprite.userData.bubble.tex.needsUpdate = true;
}

function makeBubble() {
  const c = document.createElement('canvas');
  c.width = 440; c.height = 140;
  const tex = new THREE.CanvasTexture(c);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(1.55, 0.5, 1);
  sprite.renderOrder = 50;
  sprite.visible = false;
  sprite.userData.bubble = { canvas: c, ctx: c.getContext('2d'), tex };
  return sprite;
}

function bubbleText(npc, text, dur) {
  drawBubble(npc.bubble, text);
  npc.bubbleT = dur;
  npc.bubble.visible = true;
}

// ---------- townsfolk rigs ----------
// Primitive humanoids (legs, torso, arms, head) carry the rig pivots
// the idle/walk code writes to — the visible body is a Quaternius GLB
// (charGLBSpawn) layered on top; primitives hide once it lands.
// buildHumanoid returns {group, rig, gltf, gltfWant} — buildNpc wraps
// it with the speech bubble + interact record; strollers reuse it bare.
function buildHumanoid(spot) {
  const gy = spot.gy != null ? spot.gy : (heightAt(spot.x, spot.z) + sidewalkLiftAt(spot.x, spot.z));
  const g = new THREE.Group();
  g.position.set(spot.x, gy, spot.z);
  if (spot.ry != null) g.rotation.y = spot.ry; // face a direction (local +z is facing)

  // cloth gets the painted-uniform texture (GMod look); skin/hair stay flat
  const shirt  = charMat({ base: spot.shirt });
  const shirtD = charMat({ base: new THREE.Color(spot.shirt).multiplyScalar(0.72).getHex() });
  const skin   = new THREE.MeshStandardMaterial({ color: spot.skin || 0xc9a184, roughness: 0.85 });
  const pants  = charMat({ base: spot.pants || 0x39404e }, { roughness: 0.95 });
  const hatMat = spot.hat != null ? charMat({ base: spot.hat }, { roughness: 1 }) : null;
  const hairMat = new THREE.MeshStandardMaterial({ color: spot.hair || 0x2e2018, roughness: 1 });

  const cap = (r, len, mat) => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 10), mat);
    m.castShadow = true;
    return m;
  };
  const joint = (x, y, z = 0) => { const j = new THREE.Group(); j.position.set(x, y, z); return j; };

  // ---- legs: hip pivot → thigh → knee pivot → shin → foot.
  // Longer than the torso now — hips sit high (~0.95).
  function makeLeg(side) {
    const hip = joint(side * 0.105, 1.04);
    const thigh = cap(0.085, 0.38, pants); thigh.position.y = -0.27; hip.add(thigh);
    const knee = joint(0, -0.55);
    hip.add(knee);
    const shin = cap(0.07, 0.36, pants); shin.position.y = -0.24; knee.add(shin);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.06, 0.22), pants);
    foot.position.set(0, -0.47, 0.05); foot.castShadow = true; knee.add(foot);
    g.add(hip);
    return { hip, knee };
  }
  const legL = makeLeg(-1), legR = makeLeg(1);

  // ---- torso: pivot at the hips; chest is SHORT — head+neck ride on top
  const torso = joint(0, 0.9);
  g.add(torso);
  const pelvis = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.1, 4, 10), pants);
  pelvis.position.y = 0.02; pelvis.scale.set(1.2, 0.75, 0.9); pelvis.castShadow = true; torso.add(pelvis);
  const chest = cap(0.24, 0.32, shirt); chest.position.y = 0.38; torso.add(chest);
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.03, 6, 12), shirtD);
  collar.rotation.x = Math.PI / 2; collar.position.y = 0.62; torso.add(collar);

  // ---- neck + head — neck cylinder actually connects skull to chest
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.062, 0.1, 8), skin);
  neck.position.y = 0.64; neck.castShadow = true; torso.add(neck);
  const headG = joint(0, 0.8);
  torso.add(headG);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 12), skin);
  head.scale.set(0.95, 1.1, 0.98); head.castShadow = true;
  headG.add(head);
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x1a1512, roughness: 0.4 });
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.02, 6, 5), eyeMat);
    eye.position.set(s * 0.045, 0.02, 0.115);
    headG.add(eye);
  }
  if (hatMat) {
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.2, 0.05, 12), hatMat);
    brim.position.y = 0.135; headG.add(brim);
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.12, 0.11, 10), hatMat);
    crown.position.y = 0.185; headG.add(crown);
  } else {
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.128, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), hairMat);
    hair.position.y = 0.03; hair.scale.set(0.95, 1.05, 0.98); headG.add(hair);
  }

  // ---- arms: shoulder pivot → upper arm → elbow pivot → forearm → hand.
  // Shorter than the legs now — fingertips reach mid-thigh.
  function makeArm(side) {
    const shoulder = joint(side * 0.27, 0.56);
    torso.add(shoulder);
    const upper = cap(0.055, 0.22, shirt); upper.position.y = -0.16; shoulder.add(upper);
    const elbow = joint(0, -0.34);
    shoulder.add(elbow);
    const fore = cap(0.048, 0.2, shirtD); fore.position.y = -0.15; elbow.add(fore);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), skin);
    hand.position.y = -0.31; elbow.add(hand);
    shoulder.rotation.z = side * 0.15;  // slight A-pose, arms out
    elbow.rotation.x = -0.22;           // relaxed bend — forearm forward
    return { shoulder, elbow };
  }
  const armL = makeArm(-1), armR = makeArm(1);

  // GLB townsfolk — a Quaternius skinned mesh replaces the primitive body
  // when the model is cached. Primitives stay invisible: they carry the rig
  // pivots the idle code writes to, and still answer the E-ray raycast.
  // Models stream in async — until the cache fills the record keeps
  // gltfWant and tryAttachHumanoidGLB retries each frame.
  const civSeed = (spot.x || 0) * 7.13 + (spot.z || 0) * 3.71 + (spot.ry || 0);
  const gltfWant = typeof charGLBSpawn === 'function'
    ? (spot.gltf || (typeof charCivKeyUnique === 'function'
        ? charCivKeyUnique(civSeed)
        : charCivKey(civSeed)))
    : null;
  const gltfH = spot.gltfH || 1.78;
  // pool picks (no explicit spot.gltf) share the casual_man body — vary
  // them with a deterministic per-spot near-white tint instead of a body swap
  const gltfOpts = spot.gltfTint != null ? { tint: spot.gltfTint }
    : (!spot.gltf && gltfWant && typeof charCivTint === 'function'
        ? { tint: charCivTint(civSeed) } : undefined);
  let glb = null;
  if (gltfWant) {
    glb = charGLBSpawn(gltfWant, gltfH, gltfOpts);
    if (glb) {
      g.traverse(o => { if (o.isMesh) o.visible = false; });
      g.add(glb.root);
    } else glb = null;
  }

  scene.add(g);
  return {
    group: g, gy, gltf: glb, gltfWant, gltfH, gltfOpts,
    rig: {
      torso, headG,
      legL: legL.hip, legR: legR.hip, kneeL: legL.knee, kneeR: legR.knee,
      armL: armL.shoulder, armR: armR.shoulder, elbowL: armL.elbow, elbowR: armR.elbow,
    },
  };
}

// Late GLB attach — buildHumanoid records outlive the async model cache;
// this swaps the invisible primitive body for the skinned mesh once it lands.
function tryAttachHumanoidGLB(h) {
  if (!h || h.gltf || !h.gltfWant || typeof charGLBSpawn !== 'function') return;
  const glb = charGLBSpawn(h.gltfWant, h.gltfH || 1.78, h.gltfOpts);
  if (!glb) return;
  h.group.traverse(o => { if (o.isMesh) o.visible = false; });
  h.group.add(glb.root);
  h.gltf = glb;
}

function buildNpc(spot) {
  const h = buildHumanoid(spot);
  const g = h.group;

  const bubble = makeBubble();
  bubble.position.y = 2.1;
  bubble.raycast = () => {}; // never intercept the E-ray — it's huge and mostly invisible
  g.add(bubble);

  const npc = {
    group: g, body: h.rig.torso, bubble, bubbleT: 0, seed: Math.random() * 10,
    gx: spot.x, gz: spot.z, gy: h.gy, rig: h.rig, gltf: h.gltf, gltfWant: h.gltfWant,
    greeter: !!spot.greeter, heyShown: false,
    smith: !!spot.smith, inn: !!spot.inn,
  };
  npcs.push(npc);
  return npc;
}

function buildNpcs() {
  // outdoor quest-giver waiting at the village's south entrance on the
  // spawn path — the player meets them before the town center and long
  // before the hostile packs holding the north trail. The cast is
  // deliberately lean: greeter + the Combine handler are the only
  // talkable townsfolk (Dan exists only in the intro).
  // Ellis waits on the west arterial sidewalk facing the road — x202 put
  // him in the traffic lane (road spans x196.3-203.7)
  buildNpc({ x: 195.2, z: 530, ry: Math.PI / 2, shirt: 0x7a4a3a, pants: 0x4a3f35, hair: 0x3a2a1c, greeter: true, gltf: 'casual_man', gltfTint: 0xe6d4c0 });
  buildRebelCamp(); // the List's west-ridge cell — Ellis's one-time intel points here
}

// ---------- rebel camp — the List's west-ridge cell ----------
// Static dressing (tents, sandbags, banner, fire) — structures get
// static colliders; the fire flickers in updateSettlement. Coordinates
// match GREETER_INTEL in story.js.
const REBEL_CAMP = { x: -150, z: 415 };
const rebelFires = [];

function buildRebelCamp() {
  const cx = REBEL_CAMP.x, cz = REBEL_CAMP.z;
  const canvasMat = mat('rebelCanvas', () => surfMat(0x8a7a5c, 'cloth', 0.95, 0));
  const canvasDk   = mat('rebelCanvasDk', () => surfMat(0x6e6046, 'cloth', 0.95, 0));
  const bagMat     = mat('rebelBag', () => surfMat(0x6b6250, 'stone', 0.9, 0));
  const woodMat    = mat('rebelWood', () => surfMat(0x4a3b28, 'wood', 0.85, 0));
  const redMat     = mat('rebelRed', () => new THREE.MeshStandardMaterial({
    color: 0x8c1f1f, roughness: 0.9, side: THREE.DoubleSide }));
  const stoneMat   = mat('rebelStone', () => surfMat(0x5a5f66, 'stone', 0.9, 0));
  const coalMat    = mat('rebelCoal', () => new THREE.MeshStandardMaterial({
    color: 0x1c1a18, roughness: 1, emissive: 0xff3300, emissiveIntensity: 0.35 }));
  const fireMat    = mat('rebelFire', () => new THREE.MeshBasicMaterial({
    color: 0xff9944, transparent: true, opacity: 0.85 }));

  const gy = heightAt(cx, cz);
  if (gy < WATER_Y + 0.5) return;
  const camp = new THREE.Group();
  camp.position.set(cx, gy, cz);
  scene.add(camp);
  const statics = []; // world-space static colliders

  // ---- ridge tents: canvas body + triangular-prism roof, doorway
  // facing the fire. Two flanking, one across — a loose horseshoe.
  const tentSpots = [
    { lx: -4.5, lz: -3.5, ry: 0.5 },
    { lx:  4.5, lz: -3.5, ry: -0.5 },
    { lx:  0.0, lz: -7.5, ry: 0.0 },
  ];
  for (const t of tentSpots) {
    const tg = new THREE.Group();
    tg.position.set(t.lx, 0, t.lz);
    tg.rotation.y = t.ry;
    camp.add(tg);
    addBox(tg, 2.6, 1.05, 3.4, 0, 0.55, 0, canvasMat);
    addBox(tg, 0.9, 1.15, 0.08, 0, 0.6, 1.72, canvasDk); // dark doorway flap
    const roof = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.55, 3.7, 3, 1), canvasDk);
    roof.rotation.x = Math.PI / 2;          // axis → Z
    roof.rotation.z = Math.PI / 2;          // triangle apex up
    roof.position.y = 1.7;
    roof.scale.set(1, 1, 0.42);             // flatten triangle → A-frame profile
    roof.castShadow = roof.receiveShadow = true;
    tg.add(roof);
    statics.push({ x: cx + t.lx, z: cz + t.lz, w: 3.0, h: 2.6, d: 3.8 });
  }

  // ---- sandbag segments ringing the camp's open (east) side
  for (const seg of [{ a: -0.5, b: 0.9 }, { a: 1.7, b: 2.7 }, { a: -1.9, b: -1.0 }]) {
    const n = 9;
    for (let i = 0; i < n; i++) {
      const a = seg.a + (seg.b - seg.a) * (i / (n - 1));
      const r = 8.5;
      const bx = cx + Math.cos(a) * r, bz = cz + Math.sin(a) * r;
      const bag = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.5, 3, 6), bagMat);
      bag.position.set(bx - cx, heightAt(bx, bz) - gy + 0.22, bz - cz);
      bag.rotation.set(Math.PI / 2, 0, a + Math.PI / 2);
      bag.castShadow = bag.receiveShadow = true;
      camp.add(bag);
    }
    const mid = (seg.a + seg.b) / 2;
    const mx = cx + Math.cos(mid) * 8.5, mz = cz + Math.sin(mid) * 8.5;
    statics.push({ x: mx, z: mz, w: 6.4, h: 1.1, d: 1.2 });
  }

  // ---- banner pole + red cloth — the List's sigil
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 4.4, 6), woodMat);
  pole.position.set(6.5, 2.2, -1.0);
  pole.castShadow = true;
  camp.add(pole);
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.9, 6, 1), redMat);
  cloth.position.set(6.5 + 0.78, 3.7, -1.0);
  camp.add(cloth);
  statics.push({ x: cx + 6.5, z: cz - 1.0, w: 0.4, h: 4.4, d: 0.4 });

  // ---- campfire (visual twin of camp.js's — own record for flicker)
  const fg = new THREE.Group();
  camp.add(fg);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const st = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), stoneMat);
    st.position.set(Math.cos(a) * 0.75, 0.12, Math.sin(a) * 0.75);
    st.castShadow = true;
    fg.add(st);
  }
  const coals = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.55, 0.14, 8), coalMat);
  coals.position.y = 0.1;
  fg.add(coals);
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.9, 7), fireMat);
  flame.position.y = 0.6;
  fg.add(flame);
  for (let i = 0; i < 3; i++) {
    const log = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.8, 6), woodMat);
    log.rotation.z = Math.PI / 2.3;
    log.rotation.y = (i / 3) * Math.PI;
    log.position.y = 0.28;
    fg.add(log);
  }
  const light = (typeof addLamp === 'function')
    ? addLamp(fg, 0, 1.0, 0, { color: 0xff8844, intensity: 14, distance: 13, decay: 1.6, manual: true, persistent: true })
    : { intensity: 14, visible: true };
  rebelFires.push({ flame, light, t: Math.random() * 10 });

  // ---- PolyHaven camp clutter — supply crates, fuel, tools. Local
  // coords inside `camp` (origin at camp center, y=0 is the ground).
  if (typeof phDecorPlace === 'function') {
    phDecorPlace(camp, 'ammo_box',         -2.2, 0,  4.6, 0.4,  { size: 0.55 });
    phDecorPlace(camp, 'wooden_crate_01',  -1.1, 0,  4.9, -0.2, { size: 0.95 });
    phDecorPlace(camp, 'wooden_crate_01',  -1.15, 0.95, 4.85, 0.9, { size: 0.8 });
    phDecorPlace(camp, 'metal_jerrycan',    2.6, 0,  4.4, 1.2,  { size: 0.42 });
    phDecorPlace(camp, 'propane_tank',      3.4, 0,  5.2, 0,    { size: 0.55 });
    phDecorPlace(camp, 'metal_toolbox',     0.4, 0,  5.6, -0.7, { size: 0.55 });
    phDecorPlace(camp, 'tool_cart',        -3.4, 0,  2.2, 2.4,  { size: 0.9 });
    phDecorPlace(camp, 'compost_bags',      5.8, 0,  3.4, 0.3,  { size: 1.3 });
    phDecorPlace(camp, 'bark_debris_01',   -6.5, 0,  5.5, 1.1,  { size: 1.4 });
    phDecorPlace(camp, 'old_gas_mask',     -2.3, 0.62, 4.55, 0.4, { size: 0.35 });
  }

  // ---- static colliders (mass-0 boxes; analytic ground handles Y)
  for (const s of statics) {
    const body = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(s.x, gy + s.h / 2 - 0.4, s.z) });
    body.addShape(new CANNON.Box(new CANNON.Vec3(s.w / 2, s.h / 2, s.d / 2)));
    body.type = CANNON.Body.STATIC;
    PHYS_WORLD.addBody(body);
  }
}

// ---------- quests ----------
// The old "Protect the Town" side quest is retired — the greeter is
// story dialogue now (see greeterTalk in story.js). The quest panel
// shows story quests only.
function questRefresh() {
  const el = document.getElementById('questList');
  if (!el) return;
  el.innerHTML = typeof storyQuestsHTML === 'function' ? storyQuestsHTML() : '';
}

// PolyHaven dressing models — preloaded at settlement init so the
// gltf fetches overlap world streaming instead of landing mid-play.
const PH_PRELOAD = [
  'metal_trash_can', 'fire_hydrant', 'planter_box_01',
  'ammo_box', 'wooden_crate_01', 'metal_jerrycan', 'propane_tank',
  'metal_toolbox', 'tool_cart', 'compost_bags', 'bark_debris_01',
  'old_gas_mask', 'modular_chainlink_fence',
];

function initSettlement() {
  if (!(typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE)) {
    if (typeof phGltfPreload === 'function') for (const s of PH_PRELOAD) phGltfPreload(s);
    initForest();
    if (!_pathsBuilt) buildPath();
    buildTown();
    buildNpcs(); // persistent — not rebuilt by resetSettlement
    buildStreetLamps(); // persistent — lights survive clearLamps
    buildStreetscape(); // persistent — lots, fences, sidewalk furniture, strollers
    buildDowntown();    // persistent — road paint, curbside cars, storefronts, trees, clutter
    buildAlleys();      // persistent — fire escapes, rear alleys, block green
    mergeSettlementStatics();
  } else {
    buildCitySidewalkStrollers();
  }
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyE' || e.repeat) return;
    if (document.pointerLockElement !== renderer.domElement) return;
    if (typeof playerControlActive === 'function' && !playerControlActive()) return; // intro cutscene
    // loot wins the keypress — only doors/NPCs get E when nothing collectable is aimed at
    if (typeof tryInventoryCollect === 'function' && tryInventoryCollect()) return;
    if (typeof eastForestInteract === 'function' && eastForestInteract()) { audioUi(); return; }
    if (typeof northLiaisonInteract === 'function' && northLiaisonInteract()) { audioUi(); return; }
    if (typeof ellisInteract === 'function' && ellisInteract()) { audioUi(); return; }
    if (interactDoor) { interactDoor.target = interactDoor.open > 0.5 ? 0 : 1; audioUi(); }
    else if (interactNpc) {
      const n = interactNpc;
      if (n.greeter) {
        if (typeof greeterTalk === 'function') greeterTalk(n); // Ellis — story dialogue
        else bubbleText(n, 'The Combine owns this valley now.', 3);
      } else if (n.handler && typeof storyTalk === 'function') {
        storyTalk(n); // the Combine handler runs the story arc's dialog
      }
      audioUi();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyQ' || e.repeat) return;
    if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
    const p = document.getElementById('questPanel');
    if (!p) return;
    p.classList.toggle('hidden');
    if (!p.classList.contains('hidden')) questRefresh();
  });
}

// ---------- streetscape: parking lots, fences, sidewalk furniture ----------
// Realistic placement rules: lots only where a curb cut reaches a road,
// fences only on lot perimeters (never across sidewalks), benches/trash
// cans/hydrants on sidewalk strips only, strollers walk the sidewalk lane.
const MAT_ASPHALT = () => mat('settleAsphalt', () => surfMat(0x3b3e43, 'rock', 0.94, 0.02, { space: 'world' }));
const MAT_STRIPE  = () => mat('settleStripe',  () => new THREE.MeshStandardMaterial({
  color: 0xc5c4b2, roughness: 0.88, metalness: 0.02,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
}));
const MAT_WOOD_D  = () => mat('settleWoodD',   () => surfMat(0x5d4a33, 'wood', 0.9, 0));
const MAT_WOOD_L  = () => mat('settleWoodL',   () => surfMat(0x8a6f4d, 'wood', 0.85, 0));
const MAT_METAL_D = () => mat('settleMetalD',  () => surfMat(0x3a4048, 'metal', 0.5, 0.7));
const MAT_RED     = () => mat('settleRed',     () => surfMat(0xa83232, 'paint', 0.48, 0.24));
const MAT_CAR_GLASS = () => mat('settleCarGlass', () => new THREE.MeshStandardMaterial({ color: 0x1c2733, roughness: 0.25, metalness: 0.4 }));

function buildStreetscape() {
  chainlinkJobs.clear(); // persistent builder — but stay idempotent
  // ---- parking lots — two small commercial lots flanking the arterial
  // north of the cross street. Each sits in the gap between the z=440
  // and z=470 building rows, fronting the arterial sidewalk via a
  // concrete apron (the "curb cut"). Static dressing + parked cars get
  // mass-0 colliders so the player can't walk through them.
  const lots = [
    { x0: 160, x1: 189.8, z0: 449, z1: 461, ry: 0,   cars: 2 }, // west lot — flush behind arterial west sidewalk
    { x0: 210.2, x1: 228, z0: 449, z1: 461, ry: 0,   cars: 1 }, // east lot — flush behind arterial east sidewalk
    { x0: 210.2, x1: 232, z0: 510.2, z1: 534, ry: 0, cars: 2 }, // SE corner lot — flush behind 4-lane sidewalks
  ];
  for (const L of lots) {
    const cx = (L.x0 + L.x1) / 2, cz = (L.z0 + L.z1) / 2;
    const w = L.x1 - L.x0, d = L.z1 - L.z0;
    const gy = heightAt(cx, cz);
    const g = new THREE.Group();
    g.position.set(cx, gy + 0.02, cz);
    scene.add(g);
    // asphalt pad — draped to terrain like the road meshes so it never
    // floats on slopes or buries at the edges
    const pad = new THREE.Mesh(drapedPlane(w, d, 10, 5, cx, cz, gy + 0.02, 0.035), MAT_ASPHALT());
    pad.rotation.x = -Math.PI / 2;
    pad.receiveShadow = true;
    g.add(pad);
    // curb-cut apron to the arterial sidewalk — local coords inside g
    const apronW = 4, apronD = 6;
    const westSide = L.x0 < 200;
    const apronLX = (westSide ? 1 : -1) * (w / 2 + apronW / 2 - 0.5);
    const apron = new THREE.Mesh(drapedPlane(apronW, apronD, 4, 6,
      cx + apronLX, cz, gy + 0.02, 0.05), MAT_ASPHALT());
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(apronLX, 0.015, 0);
    apron.receiveShadow = true;
    g.add(apron);
    // stall stripes along both long edges + wheel stops
    const stripeGeo = new THREE.BoxGeometry(0.12, 0.02, 4.6);
    const nStall = Math.floor((d - 2) / 2.8);
    for (let i = 0; i < nStall; i++) {
      const sz = -d / 2 + 1.6 + i * ((d - 3.2) / Math.max(1, nStall - 1));
      for (const s of [-1, 1]) {
        const st = new THREE.Mesh(stripeGeo, MAT_STRIPE());
        st.position.set(s * (w / 2 - 1.1), heightAt(cx + s * (w / 2 - 1.1), cz + sz) - (gy + 0.02) + 0.03, sz);
        g.add(st);
      }
    }
    // perimeter fence — posts + two rails, open on the apron side
    const fenceSides = westSide
      ? [{ x0: -w / 2, z0: -d / 2, x1: w / 2, z1: -d / 2 },   // north edge
         { x0: w / 2, z0: -d / 2, x1: w / 2, z1: d / 2 },     // street side? east edge = far side
         { x0: -w / 2, z0: d / 2, x1: w / 2, z1: d / 2 }]     // south edge
      : [{ x0: -w / 2, z0: -d / 2, x1: w / 2, z1: -d / 2 },
         { x0: -w / 2, z0: -d / 2, x1: -w / 2, z1: d / 2 },
         { x0: -w / 2, z0: d / 2, x1: w / 2, z1: d / 2 }];
    for (const f of fenceSides) fenceRun(g, f.x0, f.z0, f.x1, f.z1, cx, gy + 0.02, cz);
    // lot light pole — tall arm over the pad, dark (no lamp; lots are unlit)
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 5.6, 6), MAT_METAL_D());
    pole.position.set(0, 2.8, 0);
    pole.castShadow = true;
    g.add(pole);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.08, 0.08), MAT_METAL_D());
    arm.position.set(westSide ? 0.7 : -0.7, 5.55, 0);
    g.add(arm);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.22), MAT_METAL_D());
    head.position.set(westSide ? 1.35 : -1.35, 5.5, 0);
    g.add(head);
    // parked cars in stalls
    // muted real-world paints — saturated primaries read as toy cars
    // against the graded environment
    const carCols = [0x8f959c, 0x3c4147, 0x6e5a4c, 0x4e5a66, 0xa8abae, 0x5f7057];
    for (let i = 0; i < L.cars; i++) {
      const sz = -d / 2 + 2.4 + i * ((d - 4.8) / Math.max(1, L.cars - 1));
      const side = i % 2 === 0 ? -1 : 1;
      const lx = side * (w / 2 - 1.9);
      const carY = heightAt(cx + lx, cz + sz) - (gy + 0.02); // wheels on terrain
      buildParkedCar(g, lx, sz, side > 0 ? -Math.PI / 2 : Math.PI / 2, carCols[(i + (westSide ? 0 : 2)) % carCols.length], carY);
    }
    // one static collider covering pad+cars footprint (cheap, keeps TK
    // physics honest without 20 tiny bodies)
    const body = new CANNON.Body({ mass: 0, position: new CANNON.Vec3(cx, gy + 1, cz) });
    body.addShape(new CANNON.Box(new CANNON.Vec3(w / 2 + apronW / 2, 1, d / 2 + apronD / 2)));
    body.type = CANNON.Body.STATIC;
    PHYS_WORLD.addBody(body);
  }

  // ---- sidewalk furniture — semantically anchored to 4-lane 2.5m sidewalks
  const benchSpots = [
    // arterial sidewalks (x≈191.5 west / 208.5 east), facing the road
    { x: 191.5, z: 470,  ry: Math.PI / 2 }, { x: 208.5, z: 486,  ry: -Math.PI / 2 },
    { x: 191.5, z: 545,  ry: Math.PI / 2 }, { x: 208.5, z: 570,  ry: -Math.PI / 2 },
    { x: 191.5, z: 615,  ry: Math.PI / 2 }, { x: 208.5, z: 635,  ry: -Math.PI / 2 },
    // cross-street sidewalks (z≈491.5 north / 508.5 south)
    { x: 120,   z: 491.5, ry: 0 },          { x: 255,   z: 491.5, ry: 0 },
    { x: 150,   z: 508.5, ry: Math.PI },    { x: 225,   z: 508.5, ry: Math.PI },
  ];
  benchSpots.forEach((b, i) => {
    const placed = buildBench(b.x, b.z, b.ry);
    // can stands beside the bench's outer end along the sidewalk tangent
    if (placed && i % 2 === 0) {
      buildTrashCan(placed.x + Math.cos(b.ry) * 1.45, placed.z - Math.sin(b.ry) * 1.45);
    }
  });
  // hydrants at the four 4-lane junction corners, anchored on the sidewalks
  for (const [hx, hz] of [[189.2, 491.5], [210.8, 491.5], [189.2, 508.5], [210.8, 508.5]])
    buildHydrant(hx, hz);

  // ---- ambient strollers — two townsfolk pacing the 4-lane 2.5m sidewalks
  strollers.push(buildStroller({ x: 191.5, z: 560, path: [[191.5, 560], [191.5, 640]], shirt: 0x5a6e8a, pants: 0x2e3440, hair: 0x1c1712, speed: 1.1 }));
  strollers.push(buildStroller({ x: 255,   z: 491.5, path: [[255, 491.5], [120, 491.5]], shirt: 0x7a5a4a, pants: 0x3a3630, hair: 0x4a3826, speed: 0.9 }));
  buildChainlinkFences();
}

// PlaneGeometry(w,d) pre-displaced so its surface hugs heightAt() —
// local +z becomes world +y after the caller's rotation.x=-PI/2.
// (cx,cz) is the mesh's world center; groupY its parent group's Y.
function drapedPlane(w, d, sx, sz, cx, cz, groupY, lift) {
  const geo = new THREE.PlaneGeometry(w, d, sx, sz);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i), ly = pos.getY(i);
    // after rotation.x=-PI/2 the plane's +y axis maps to world -z
    pos.setZ(i, heightAt(cx + lx, cz - ly) - groupY + lift);
  }
  geo.computeVertexNormals();
  return geo;
}

// chainlink lot fencing — PolyHaven modular_chainlink_fence kit parts
// (1.91 m panel + 2.52 m post) instanced along each run once the gltf
// lands. Jobs collect per parent group; buildChainlinkFences() stamps
// them as InstancedMeshes (~2 draw calls per lot instead of ~150).
const chainlinkJobs = new Map(); // parent -> { panels:[], posts:[] }
const CHAINLINK_PANEL_W = 1.91;
function fenceRun(parent, x0, z0, x1, z1, ox, oy, oz) {
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < 0.5) return;
  const n = Math.max(1, Math.round(len / CHAINLINK_PANEL_W));
  const spacing = len / n;
  // panel's wide axis is local X — rotate so it lies along the run
  const panelRy = Math.atan2(-dz, dx);
  const sx = spacing / CHAINLINK_PANEL_W; // slight weave stretch per bay
  let job = chainlinkJobs.get(parent);
  if (!job) { job = { panels: [], posts: [] }; chainlinkJobs.set(parent, job); }
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const lx = x0 + dx * t, lz = z0 + dz * t;
    job.panels.push({
      x: lx, z: lz,
      y: heightAt(ox + lx, oz + lz) - oy,
      ry: panelRy, sx,
    });
  }
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const lx = x0 + dx * t, lz = z0 + dz * t;
    job.posts.push({
      x: lx, z: lz,
      y: heightAt(ox + lx, oz + lz) - oy,
    });
  }
}

function buildChainlinkFences() {
  if (typeof phInstancedParts !== 'function' || !chainlinkJobs.size) return;
  for (const [parent, job] of chainlinkJobs) {
    phInstancedParts(parent, 'modular_chainlink_fence', [
      { node: 'modular_chainlink_fence_post',       items: job.posts },
      { node: 'modular_chainlink_fence_double', items: job.panels },
    ]);
  }
  chainlinkJobs.clear();
}

// parked car — Kenney Car Kit GLB when cached (see js/vehicles.js),
// primitive box sedan as fallback while the ~200 KB models download.
// `color` only paints the fallback; GLBs carry their own palette.
// `model` forces a specific vehicle; otherwise picked by position.
function buildParkedCar(parent, x, z, ry, color, y = 0, model) {
  const name = model || (typeof carPick === 'function' ? carPick(x, z) : 'sedan');
  const car = typeof carGLBSpawn === 'function' ? carGLBSpawn(name) : null;
  if (car) {
    car.position.set(x, y, z);
    car.rotation.y = ry;
    parent.add(car);
    if (typeof registerCarTK === 'function') registerCarTK(parent, car, name);
    return car;
  }
  const g = buildParkedCarPrim(parent, x, z, ry, color, y);
  const rec = typeof registerCarTK === 'function' ? registerCarTK(parent, g, name) : null;
  if (typeof carRequestUpgrade === 'function') carRequestUpgrade(parent, x, z, ry, y, name, g, rec);
  return g;
}

// simple sedan — body + glass cabin + 4 wheels. Decorative; the lot's
// single collider covers it.
function buildParkedCarPrim(parent, x, z, ry, color, y = 0) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = ry;
  const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.55 });
  const bodyM = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.5, 4.3), paint);
  bodyM.position.y = 0.55; bodyM.castShadow = true;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.45, 2.1), MAT_CAR_GLASS());
  cabin.position.set(0, 1.0, -0.25); cabin.castShadow = true;
  g.add(bodyM, cabin);
  const wg = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 10);
  wg.rotateZ(Math.PI / 2);
  const wm = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.9 });
  for (const [wx, wz] of [[-0.85, 1.35], [0.85, 1.35], [-0.85, -1.35], [0.85, -1.35]]) {
    const w = new THREE.Mesh(wg, wm);
    w.position.set(wx, 0.32, wz);
    g.add(w);
  }
  parent.add(g);
  return g;
}

function buildBench(rawX, rawZ, ry, surface = 'sidewalk') {
  const a = _mpAnchorProp({
    kind: 'bench', surface,
    x: rawX, z: rawZ, ry,
    hx: 0.88, hz: 0.34, hy: 0.50,
    allowSnap: surface === 'sidewalk', allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  streetFurnitureAnchors.push({ kind: 'bench', x, z, gy, ry });
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  g.rotation.y = ry;
  scene.add(g);
  // two cast-iron side frames + 3 seat slats + 2 back slats, facing +z
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.42, 0.55), MAT_METAL_D());
    leg.position.set(s * 0.75, 0.21, 0);
    g.add(leg);
    const backLeg = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.75, 0.07), MAT_METAL_D());
    backLeg.position.set(s * 0.75, 0.62, -0.24);
    backLeg.rotation.x = -0.25;
    g.add(backLeg);
  }
  for (let i = 0; i < 3; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.045, 0.12), MAT_WOOD_L());
    slat.position.set(0, 0.44, -0.18 + i * 0.17);
    slat.castShadow = true;
    g.add(slat);
  }
  for (let i = 0; i < 2; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.11, 0.04), MAT_WOOD_L());
    slat.position.set(0, 0.72 + i * 0.2, -0.3 - i * 0.05);
    slat.rotation.x = -0.18;
    slat.castShadow = true;
    g.add(slat);
  }
  return a;
}

function buildTrashCan(rawX, rawZ) {
  const a = _mpAnchorProp({
    kind: 'trashcan', surface: 'sidewalk',
    x: rawX, z: rawZ, hx: 0.30, hz: 0.30, hy: 0.45,
    allowSnap: true, allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  streetFurnitureAnchors.push({ kind: 'trashcan', x, z, gy, ry: 0 });
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  scene.add(g);
  const can = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.22, 0.72, 10), MAT_METAL_D());
  can.position.y = 0.4; can.castShadow = true;
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.06, 10), MAT_METAL_D());
  lid.position.y = 0.78;
  g.add(can, lid);
  if (typeof phDecorSwap === 'function') phDecorSwap(g, 'metal_trash_can', { size: 0.95 });
  return a;
}

function buildHydrant(rawX, rawZ) {
  const a = _mpAnchorProp({
    kind: 'hydrant', surface: 'sidewalk',
    x: rawX, z: rawZ, hx: 0.22, hz: 0.22, hy: 0.40,
    allowSnap: true, allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  streetFurnitureAnchors.push({ kind: 'hydrant', x, z, gy, ry: 0 });
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  scene.add(g);
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 0.62, 8), MAT_RED());
  body.position.y = 0.36; body.castShadow = true;
  const top = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), MAT_RED());
  top.position.y = 0.68;
  const side = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.3, 6), MAT_RED());
  side.rotation.z = Math.PI / 2;
  side.position.y = 0.45;
  g.add(body, top, side);
  if (typeof phDecorSwap === 'function') phDecorSwap(g, 'fire_hydrant', { size: 0.8 });
  return a;
}

// ---------- downtown dressing: markings, vehicles, storefronts, greenery ----------
const MAT_MARKING  = () => mat('settleMarking', () => new THREE.MeshStandardMaterial({
  color: 0xd6d3bc, roughness: 0.88, metalness: 0.02,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
}));
const MAT_MANHOLE  = () => mat('settleManhole', () => surfMat(0x2b2e33, 'metal', 0.62, 0.45));
const MAT_LEAF     = () => mat('settleLeaf',    () => surfMat(0x2f5128, 'foliage', 0.92, 0));
const MAT_LEAF2    = () => mat('settleLeaf2',   () => surfMat(0x3f6330, 'foliage', 0.91, 0));
const MAT_LEAF3    = () => mat('settleLeaf3',   () => surfMat(0x254220, 'foliage', 0.93, 0));
const MAT_TRUNK    = () => mat('settleTrunk',   () => surfMat(0x4b3928, 'bark', 0.91, 0));
const MAT_DUMPSTER = () => mat('settleDumpster',() => surfMat(0x39544c, 'paint', 0.52, 0.30));
const MAT_BAG      = () => mat('settleBag',     () => surfMat(0x1d2025, 'cloth', 0.88, 0.02));

// player-blocking AABB (axis-aligned — keep rotated props' footprints square)
// + optional mass-0 cannon body so TK debris bounces off big items
function clutterSolid(x, z, hw, hd, h, body = false) {
  const gy = heightAt(x, z);
  STATIC_AABBS.push({ minX: x - hw, maxX: x + hw, minZ: z - hd, maxZ: z + hd, y0: gy - 0.2, y1: gy + h, off: false });
  if (body) {
    const b = new CANNON.Body({ mass: 0 });
    b.addShape(new CANNON.Box(new CANNON.Vec3(hw, h / 2, hd)));
    b.position.set(x, gy + h / 2, z);
    PHYS_WORLD.addBody(b);
  }
}

// canvas sign texture — colored board, border, centered caps text
function signTexture(text, bg, fg, w = 512, h = 160) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = fg; ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, w - 16, h - 16);
  ctx.fillStyle = fg;
  const maxW = Math.max(24, w - 36);
  ctx.font = `bold ${Math.floor(Math.min(h * 0.50, w * 0.34))}px Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 2, maxW);
  const t = new THREE.CanvasTexture(cv);
  t.anisotropy = 4;
  return t;
}
// striped canvas for awnings — bands run along local x
function awningTexture(c1, c2) {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 64;
  const ctx = cv.getContext('2d');
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 ? c1 : c2;
    ctx.fillRect(i * 32, 0, 32, 64);
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

function buildRoadMarkings() {
  const g = new THREE.Group();
  g.name = 'EXT_road_markings';
  if (typeof registerExtMesh === 'function') registerExtMesh(g);
  scene.add(g);
  const markY = ROAD_CROWN_Y + 0.012;
  // Helper: check if a point falls inside any road intersection (plus crosswalk clearance)
  const inIntersectionZone = (x, z, pad) => {
    for (const ix of roadIntersections) {
      if (Math.abs(x - ix.cx) <= ix.hx + pad && Math.abs(z - ix.cz) <= ix.hz + pad) return true;
    }
    return false;
  };

  // Road markings on every authored road (skipping spurs & intersection crosswalk zones)
  const dashGeo = new THREE.BoxGeometry(0.14, 0.014, 2.4);
  const markMat = MAT_MARKING();
  const doubleYellowMat = mat('settleDoubleYellow', () => new THREE.MeshStandardMaterial({
    color: 0xdca832, roughness: 0.88, metalness: 0.02, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }));

  for (const p of SETTLEMENT.paths) {
    if (!p.road || p.spur) continue;
    const ax = p.x0 !== undefined ? p.x0 : p.x, az = p.z0;
    const bx = p.x1 !== undefined ? p.x1 : p.x, bz = p.z1;
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    if (len < 8) continue;
    const nx = dx / len, nz = dz / len;
    // Perpendicular unit vector (-nz, nx)
    const px = -nz, pz = nx;
    const yaw = Math.atan2(dx, dz);
    const is4Lane = (p.lanes === 4 || p.arterial);

    for (let d = 4; d < len - 2; d += 5) {
      const mx = ax + nx * d, mz = az + nz * d;
      if (inIntersectionZone(mx, mz, 4.4)) continue;

      if (is4Lane) {
        // Four-lane avenue: double yellow centerline + dual white lane dividers
        for (const s of [-0.15, 0.15]) {
          const sx = mx + px * s, sz = mz + pz * s;
          const m = new THREE.Mesh(dashGeo, doubleYellowMat);
          m.position.set(sx, heightAt(sx, sz) + markY, sz);
          m.rotation.y = yaw;
          m.receiveShadow = true;
          g.add(m);
        }
        // Lane dividers at ±0.48 * half-width
        const laneOff = (p.w * 0.5) * 0.50;
        for (const s of [-laneOff, laneOff]) {
          const lx = mx + px * s, lz = mz + pz * s;
          const m = new THREE.Mesh(dashGeo, markMat);
          m.position.set(lx, heightAt(lx, lz) + markY, lz);
          m.rotation.y = yaw;
          m.receiveShadow = true;
          g.add(m);
        }
      } else {
        // Two-lane corridor: single centerline dashes
        const m = new THREE.Mesh(dashGeo, markMat);
        m.position.set(mx, heightAt(mx, mz) + markY, mz);
        m.rotation.y = yaw;
        m.receiveShadow = true;
        g.add(m);
      }
    }
  }

  // Continental crosswalks + stop-bars aligned cleanly outside each urban intersection deck
  const barZ = new THREE.BoxGeometry(0.55, 0.014, 2.8);
  const barX = new THREE.BoxGeometry(2.8, 0.014, 0.55);
  const stopX = new THREE.BoxGeometry(2.6, 0.014, 0.28);
  const stopZ = new THREE.BoxGeometry(0.28, 0.014, 2.6);
  for (const ix of roadIntersections) {
    // Place crosswalks at the key urban crossings (downtown + east wing)
    if (ix.cz < 400 || ix.cz > 680) continue;
    const xSpan = Math.max(1.8, ix.hx - 1.6);
    const zSpan = Math.max(1.8, ix.hz - 1.6);
    // North & south crosswalks across the N-S road
    for (const s of [-1, 1]) {
      const cz = ix.cz + s * (ix.hz + 2.0);
      for (let ox = -xSpan; ox <= xSpan + 0.05; ox += 1.05) {
        const x = ix.cx + ox;
        const m = new THREE.Mesh(barZ, markMat);
        m.position.set(x, heightAt(x, cz) + markY, cz);
        m.receiveShadow = true;
        g.add(m);
      }
      // Right-hand lane stop-bar before crosswalk
      const sbX = ix.cx + (s > 0 ? ix.hx * 0.42 : -ix.hx * 0.42);
      const sbZ = ix.cz + s * (ix.hz + 3.85);
      const sb = new THREE.Mesh(stopX, markMat);
      sb.position.set(sbX, heightAt(sbX, sbZ) + markY, sbZ);
      sb.receiveShadow = true;
      g.add(sb);
    }
    // West & east crosswalks across the E-W road
    for (const s of [-1, 1]) {
      const cx = ix.cx + s * (ix.hx + 2.0);
      for (let oz = -zSpan; oz <= zSpan + 0.05; oz += 1.05) {
        const z = ix.cz + oz;
        const m = new THREE.Mesh(barX, markMat);
        m.position.set(cx, heightAt(cx, z) + markY, z);
        m.receiveShadow = true;
        g.add(m);
      }
      const sbX = ix.cx + s * (ix.hx + 3.85);
      const sbZ = ix.cz + (s > 0 ? -ix.hz * 0.42 : ix.hz * 0.42);
      const sb = new THREE.Mesh(stopZ, markMat);
      sb.position.set(sbX, heightAt(sbX, sbZ) + markY, sbZ);
      sb.receiveShadow = true;
      g.add(sb);
    }
  }

  // Manhole covers — dark iron discs seated flush on the asphalt crown
  const mhGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.022, 12);
  for (const [mx, mz] of [[200, 535], [200, 585], [200, 630], [150, 500], [252, 500],
                          [520, 430], [520, 645], [580, 500], [360, 500]]) {
    const m = new THREE.Mesh(mhGeo, MAT_MANHOLE());
    m.position.set(mx, heightAt(mx, mz) + ROAD_CROWN_Y + 0.006, mz);
    m.receiveShadow = true;
    g.add(m);
  }
}

function buildCurbsideVehicles() {
  // right-hand traffic: west curb faces north (ry=π), east curb faces
  // south (ry=0) — anchored strictly on road asphalt via MASTER_PLANNER
  const cols = [0x9aa0a6, 0x454b52, 0x6e5a4c, 0x4e5a66, 0xb5b8bc, 0x5f7057];
  const placeCar = (rawX, rawZ, ry, color) => {
    const a = _mpAnchorProp({
      kind: 'car', surface: 'road',
      x: rawX, z: rawZ, ry,
      hx: 0.95, hz: 2.3, hy: 0.85,
      allowSnap: false, allowNudge: true,
    });
    if (!a.ok) return;
    buildParkedCar(scene, a.x, a.z, ry, color, a.y);
    const isEW = Math.abs(Math.sin(ry)) > 0.7;
    clutterSolid(a.x, a.z, isEW ? 2.3 : 0.95, isEW ? 0.95 : 2.3, 1.7, true);
  };
  const placeTruck = (rawX, rawZ, ry = 0) => {
    const a = _mpAnchorProp({
      kind: 'truck', surface: 'road',
      x: rawX, z: rawZ, ry,
      hx: 1.35, hz: 3.4, hy: 1.5,
      allowSnap: false, allowNudge: true,
    });
    if (!a.ok) return;
    buildDeliveryTruck(a.x, a.z, ry);
    const isEW = Math.abs(Math.sin(ry)) > 0.7;
    clutterSolid(a.x, a.z, isEW ? 3.5 : 1.4, isEW ? 1.4 : 3.5, 3.0, true);
  };

  const west = [[194.6, 430], [194.6, 478], [194.6, 640]];
  const east = [[205.4, 525], [205.4, 650]];
  let ci = 0;
  for (const [x, z] of west) placeCar(x, z, Math.PI, cols[ci++ % cols.length]);
  for (const [x, z] of east) placeCar(x, z, 0, cols[ci++ % cols.length]);
  // delivery truck — box body over cab, east curb mid-block
  placeTruck(205.1, 470, 0);

  // ---- east wing — curbside parking on the spine and cross-street extension
  const wingNS = [
    [516.6, 430, 0], [516.6, 545, 0],
    [523.4, 470, Math.PI], [523.4, 572, Math.PI],
  ];
  for (const [x, z, ry] of wingNS) placeCar(x, z, ry, cols[ci++ % cols.length]);
  const wingEW = [
    [400, 494.6, -Math.PI / 2], [440, 505.4, Math.PI / 2],
  ];
  for (const [x, z, ry] of wingEW) placeCar(x, z, ry, cols[ci++ % cols.length]);
  // delivery truck at the east end of the extension
  placeTruck(628, 505.1, Math.PI / 2);
}

// delivery truck — Kenney `delivery` GLB when cached, primitive
// box-truck fallback while it downloads.
function buildDeliveryTruck(x, z, ry = 0) {
  const gy = heightAt(x, z);
  const car = typeof carGLBSpawn === 'function' ? carGLBSpawn('delivery') : null;
  if (car) {
    car.position.set(x, gy + 0.02, z);
    car.rotation.y = ry;
    scene.add(car);
    return car;
  }
  const g = buildDeliveryTruckPrim(x, z, gy, ry);
  if (typeof carRequestUpgrade === 'function') carRequestUpgrade(scene, x, z, ry, gy + 0.02, 'delivery', g);
  return g;
}

function buildDeliveryTruckPrim(x, z, gy, ry = 0) {
  const tg = new THREE.Group();
  tg.position.set(x, gy + 0.02, z);
  tg.rotation.y = ry;
  scene.add(tg);
  const white = new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.5, metalness: 0.3 });
  const navy  = new THREE.MeshStandardMaterial({ color: 0x2e4a6e, roughness: 0.6, metalness: 0.3 });
  const cargo = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.5, 4.4), white);
  cargo.position.set(0, 1.85, -0.9); cargo.castShadow = true;
  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.7, 1.6), navy);
  cab.position.set(0, 1.15, 1.9); cab.castShadow = true;
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.42, 0.4, 4.42), navy);
  stripe.position.set(0, 2.2, -0.9);
  tg.add(cargo, cab, stripe);
  const twg = new THREE.CylinderGeometry(0.4, 0.4, 0.3, 10);
  twg.rotateZ(Math.PI / 2);
  const twm = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.9 });
  for (const [wx, wz] of [[-1.05, 2.3], [1.05, 2.3], [-1.05, -1.4], [1.05, -1.4]]) {
    const w = new THREE.Mesh(twg, twm);
    w.position.set(wx, 0.4, wz);
    tg.add(w);
  }
  return tg;
}

// ---------- building-anchored commercial storefronts (zero wall clipping) ----------
// Snaps fascia signs, striped awnings (with valance + iron brackets), and blade signs
// strictly to a building's street-facing exterior wall plane along its outward normal,
// aligned with buildingGroundFloorH(b) and clamped inside the corner pilasters.
function attachBuildingStorefront(b, face, cfg, isCornerSecondary = false) {
  if (!b || !face) return null;
  const nx = face.axis === 'x' ? face.sign : 0;
  const nz = face.axis === 'z' ? face.sign : 0;
  const ry = face.axis === 'z'
    ? (face.sign > 0 ? 0 : Math.PI)
    : (face.sign > 0 ? Math.PI / 2 : -Math.PI / 2);

  // Exact building base Y matching env_buildings.js
  const baseY = (typeof rectMinHeight === 'function'
    ? rectMinHeight(b.x, b.z, b.w, b.d, b.ry || 0)
    : heightAt(b.x, b.z)) - (typeof BUILDING_BASE_BURY !== 'undefined' ? BUILDING_BASE_BURY : 0.35);
  const groundH = (typeof buildingGroundFloorH === 'function')
    ? buildingGroundFloorH(b)
    : Math.min(Math.max(3.6, b.h * 0.28), 4.3);

  // Anchor group sits ON the exact exterior wall plane (local +z = outward normal)
  const wx = face.axis === 'x' ? face.faceCoord : b.x;
  const wz = face.axis === 'z' ? face.faceCoord : b.z;
  const g = new THREE.Group();
  g.position.set(wx, baseY, wz);
  g.rotation.y = ry;
  scene.add(g);

  // Corner pilasters are 0.84 m wide (+0.05 m proud) at both ends of the facade.
  const clearSpan = Math.max(2.6, face.span - 1.9);
  const wantBlade = false;
  const maxSignW = Math.max(2.2, clearSpan - 0.45);
  const signW = Math.min(cfg.w || 7.2, maxSignW);
  const signH = Math.min(0.92, Math.max(0.76, cfg.h || 0.86));
  // Fascia rests cleanly just above the ground-floor belt course (groundH) on the spandrel band,
  // with zBack = +0.10 m clearing any +0.09 m upper sill lip and brackets tying to +0.01 m.
  const signY = groundH + 0.05 + signH * 0.5;
  const frameD = 0.14;
  const frameBackZ = 0.10;
  const frameCenterZ = frameBackZ + frameD * 0.5;

  // Iron standoff brackets flush at +0.01 m (never penetrates wall!)
  const brkGeo = new THREE.BoxGeometry(0.10, 0.10, frameBackZ);
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const brk = new THREE.Mesh(brkGeo, MAT_IRON());
      brk.position.set(sx * Math.max(0.6, signW * 0.38), signY + sy * (signH * 0.32), 0.01 + frameBackZ * 0.5);
      g.add(brk);
    }
  }

  // Architectural dark iron entrance lintel / structural frame (zero commercial lettering)
  const frame = new THREE.Mesh(new THREE.BoxGeometry(signW + 0.22, signH + 0.18, frameD), MAT_IRON());
  frame.position.set(0, signY, frameCenterZ);
  frame.castShadow = true;
  frame.receiveShadow = true;
  g.add(frame);

  // Commercial signage strictly removed across all sectors (austere utilitarian brutalist aesthetic)
  // Zero commercial lettering, zero striped awnings, zero commercial blade signs.
  const awnW = Math.min(cfg.w || 6.8, clearSpan - 0.4);
  const awnBackZ = 0.04;
  const frontZ = 0.45;
  const bladeU = null;

  const faceKey = face.axis === 'x' ? (face.sign > 0 ? 'px' : 'nx') : (face.sign > 0 ? 'pz' : 'nz');
  storefrontRecords.push({
    building: b, faceKey, axis: face.axis, sign: face.sign,
    faceCoord: face.faceCoord, nx, nz, ry,
    wallSpan: face.span, clearSpan,
    signW, signMinZ: 0.01, signMaxZ: frameBackZ + frameD + 0.008,
    awnW, awnMinZ: awnBackZ, awnMaxZ: frontZ + 0.02,
    hasBlade: wantBlade, bladeU,
    text: cfg.text, isCornerSecondary,
  });
  return g;
}

// Automatically attach curated & district storefronts to street-facing facades (and corner faces)
// of real city buildings, ensuring 100% street orientation and zero wall clipping.
function buildBuildingStorefronts() {
  storefrontRecords.length = 0;
  if (typeof BUILDINGS === 'undefined' || typeof buildingStreetFaces !== 'function') return;

  // Curated hero downtown shops mapped to the closest street-facing building near each landmark point
  const curated = [
    { near: [140, 470], text: 'PAWN',        bg: '#23262c', fg: '#d8c46a', awnC1: '#8a2f2f', awnC2: '#e8e2d0', blade: true, w: 7.4 },
    { near: [172, 470], text: 'HOTEL',       bg: '#1f2a38', fg: '#c8d4e2', awnC1: '#2e4a6e', awnC2: '#c8d4e2', blade: true, w: 7.8 },
    { near: [238, 470], text: 'METRO DINER', bg: '#3a2f22', fg: '#f0d9a0', awnC1: '#7a5a2e', awnC2: '#f0d9a0', blade: false, w: 8.4 },
    { near: [135, 524], text: 'NOODLE BAR',  bg: '#402a20', fg: '#f0c890', awnC1: '#a03a28', awnC2: '#f0c890', blade: true, w: 7.4 },
    { near: [240, 524], text: 'APEX',        bg: '#20242c', fg: '#e8e2d0', awnC1: '#4a525c', awnC2: '#d8dce0', blade: false, w: 8.6 },
    { near: [292, 524], text: 'CAFE',        bg: '#2e3a2c', fg: '#d8e0c8', awnC1: '#4a5a3a', awnC2: '#d8e0c8', blade: true, w: 7.0 },
  ];

  // Additional tasteful commercial shop themes for arterial & east-wing corner/street fronts
  const extraCatalog = [
    { text: 'HARDWARE',  bg: '#2c3138', fg: '#e6c57a', awnC1: '#6e3b2e', awnC2: '#e2dcd0', blade: true },
    { text: 'BAKERY',    bg: '#4a3426', fg: '#f4e4c8', awnC1: '#8c5a34', awnC2: '#f0e6d4', blade: false },
    { text: 'PHARMACY',  bg: '#1f3b36', fg: '#d8ece6', awnC1: '#2e6456', awnC2: '#e6ecea', blade: true },
    { text: 'BOOKS',     bg: '#342638', fg: '#e8d8c4', awnC1: '#5a3a52', awnC2: '#e8e0d4', blade: false },
    { text: 'REPAIR',    bg: '#262b30', fg: '#d8a84a', awnC1: '#3a4a5a', awnC2: '#d8dce2', blade: true },
    { text: 'MARKET',    bg: '#2d3e28', fg: '#e8e2c4', awnC1: '#3e6238', awnC2: '#ece6d4', blade: false },
    { text: 'OPTICAL',   bg: '#222d3c', fg: '#dce6f2', awnC1: '#2f4b6e', awnC2: '#e4e8ee', blade: false },
    { text: 'TAILOR',    bg: '#3a2228', fg: '#f0dec4', awnC1: '#6c2e38', awnC2: '#ece2d4', blade: true },
  ];

  const used = new Set();
  const cityBldgs = BUILDINGS.filter(b => b.style === 'city' && !b.rear);

  // 1. Bind curated downtown landmarks to their actual nearest street-facing building
  for (const item of curated) {
    let best = null, bestD = 26;
    for (const b of cityBldgs) {
      if (used.has(b)) continue;
      const sf = buildingStreetFaces(b);
      if (!sf.primary) continue;
      const d = Math.hypot(b.x - item.near[0], b.z - item.near[1]);
      if (d < bestD) { bestD = d; best = { b, sf }; }
    }
    if (!best) continue;
    used.add(best.b);
    attachBuildingStorefront(best.b, best.sf.primary, item, false);
    if (best.sf.secondary) {
      attachBuildingStorefront(best.b, best.sf.secondary, {
        ...item, blade: false, w: Math.min(item.w || 6.4, 6.2),
      }, true);
    }
  }

  // 2. Dress key commercial arterial & east-wing street-facing buildings (cap total for light perf)
  let catIdx = 0;
  for (const b of cityBldgs) {
    if (used.has(b)) continue;
    if (storefrontRecords.length >= 22) break;
    const sf = buildingStreetFaces(b);
    if (!sf.primary) continue;
    // Only give storefronts to prominent commercial frontage (near arterial x=200, cross z=500, or spine x=520)
    const nearCommercial = sf.primary.dist <= 22 && (
      Math.abs(b.x - 200) < 34 || Math.abs(b.z - 500) < 34 || Math.abs(b.x - 520) < 34
    );
    if (!nearCommercial) continue;
    // Deterministic cadence so blocks have natural storefront rhythm without cluttering every facade
    const hVal = Math.abs((b.x * 31 + b.z * 17) | 0) % 3;
    if (!sf.secondary && hVal === 0) continue;
    used.add(b);
    const theme = extraCatalog[catIdx++ % extraCatalog.length];
    attachBuildingStorefront(b, sf.primary, { ...theme, w: 6.8 }, false);
    if (sf.secondary) {
      attachBuildingStorefront(b, sf.secondary, { ...theme, blade: false, w: 5.8 }, true);
    }
  }
}

function buildKiosk(rawX, rawZ, ry) {
  const a = _mpAnchorProp({
    kind: 'kiosk', surface: 'sidewalk',
    x: rawX, z: rawZ, ry,
    hx: 1.15, hz: 1.05, hy: 1.35,
    allowSnap: true, allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  g.rotation.y = ry;
  scene.add(g);
  const cladMat = mat('settleKioskClad', () => surfMat(0x2e3b48, 'metal', 0.62, 0.28));
  const trimMat = mat('settleKioskTrim', () => surfMat(0x1f262e, 'metal', 0.5, 0.45));
  // plinth + clad body + corner pilasters
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.18, 2.06), MAT_CURB());
  plinth.position.y = 0.09; plinth.receiveShadow = true;
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.12, 2.25, 1.92), cladMat);
  body.position.y = 1.22; body.castShadow = body.receiveShadow = true;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const col = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.34, 0.14), trimMat);
    col.position.set(sx * 1.04, 1.25, sz * 0.94);
    g.add(col);
  }
  // timber service counter + recessed glazed window + colorful magazine rack
  const counter = new THREE.Mesh(new THREE.BoxGeometry(2.24, 0.11, 0.46), MAT_WOOD_L());
  counter.position.set(0, 1.04, 1.04); counter.castShadow = true;
  const winFrame = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.84, 0.10), trimMat);
  winFrame.position.set(0, 1.54, 0.95);
  const win = new THREE.Mesh(new THREE.BoxGeometry(1.64, 0.72, 0.05), MAT_CAR_GLASS());
  win.position.set(0, 1.54, 0.99);
  const magCols = [0xc94238, 0x3b6ca8, 0xd8a836, 0x3f8c5a, 0xd46a3a];
  for (let i = 0; i < 5; i++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.30, 0.06),
      mat('settleKioskMag_' + i, () => new THREE.MeshStandardMaterial({ color: magCols[i], roughness: 0.75 })));
    m.position.set(-0.68 + i * 0.34, 0.74, 0.99);
    m.rotation.x = -0.22;
    g.add(m);
  }
  // flat utilitarian roof slab — zero commercial awnings or headers
  const roof = new THREE.Mesh(new THREE.BoxGeometry(2.54, 0.16, 2.34), trimMat);
  roof.position.y = 2.46; roof.castShadow = true;
  g.add(plinth, body, counter, winFrame, win, roof);
  clutterSolid(x, z, 1.3, 1.3, 2.6, true);
  return a;
}

function buildBusShelter(rawX, rawZ, ry) {
  const a = _mpAnchorProp({
    kind: 'bus_shelter', surface: 'sidewalk',
    x: rawX, z: rawZ, ry,
    hx: 1.55, hz: 0.75, hy: 1.35,
    allowSnap: true, allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  g.rotation.y = ry;
  scene.add(g);
  // glass back + two slim poles + flat roof; open toward local +z
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x9fb6c8, roughness: 0.15, metalness: 0.3, transparent: true, opacity: 0.35 });
  const back = new THREE.Mesh(new THREE.BoxGeometry(3.0, 2.0, 0.08), glassMat);
  back.position.set(0, 1.35, -0.65);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.09, 1.5), MAT_METAL_D());
  roof.position.y = 2.55; roof.castShadow = true;
  for (const s of [-1, 1]) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.55, 6), MAT_METAL_D());
    pole.position.set(s * 1.5, 1.28, -0.6);
    g.add(pole);
  }
  const seat = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.08, 0.4), MAT_IRON());
  seat.position.set(0, 0.55, -0.35);
  const totem = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.6, 6), MAT_METAL_D());
  totem.position.set(1.35, 1.3, 0.55);
  g.add(back, roof, seat, totem);
  // player-blocking only for the glass back — the front stays walk-in.
  // Local back is -z; after ry the panel's wide axis lands on world Z.
  const c = Math.cos(ry), s = Math.sin(ry);
  const bx = x - 0.65 * s, bz = z - 0.65 * c;
  STATIC_AABBS.push({ minX: bx - 0.15, maxX: bx + 0.15, minZ: bz - 1.55, maxZ: bz + 1.55, y0: gy, y1: gy + 2.4, off: false });
  return a;
}

// Unified bulbous street trees — spawned through env_nature.js's single
// compound collider + decoupled alpha-tested billboard spawner so city
// bulbous trees share identical telekinesis physics with wilderness cluster trees.
const streetTreeSpots = [];

function _spawnStreetTreeSpot(spot) {
  if (typeof spawnTree !== 'function') return null;
  if (typeof naturePools !== 'undefined' && !naturePools.treeTrunk) return null;
  return spawnTree('street', spot.x, spot.z, spot.s, spot.rot, spot.hue, { treeType: 'bulbous' });
}

function buildStreetTree(rawX, rawZ, s = 1, surface = 'any') {
  const a = _mpAnchorProp({
    kind: 'street_tree', surface,
    x: rawX, z: rawZ,
    hx: 0.65 * s, hz: 0.65 * s, hy: 2.5 * s,
    allowSnap: surface === 'sidewalk', allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z;
  const rot = Math.abs((x * 13.7 + z * 7.3) % 6.283185);
  const hue = Math.abs(Math.sin(x * 0.13 + z * 0.17)) * 0.45 + 0.15;
  const spot = { x, z, s, rot, hue };
  streetTreeSpots.push(spot);
  return _spawnStreetTreeSpot(spot);
}

function initStreetTrees() {
  for (const spot of streetTreeSpots) _spawnStreetTreeSpot(spot);
}

function buildDumpster(rawX, rawZ, ry = 0) {
  const a = _mpAnchorProp({
    kind: 'dumpster', surface: 'alley',
    x: rawX, z: rawZ, ry,
    hx: 1.05, hz: 0.62, hy: 0.75,
    allowSnap: false, allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  streetFurnitureAnchors.push({ kind: 'dumpster', x, z, gy, ry });
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  g.rotation.y = ry;
  scene.add(g);
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.25, 1.1), MAT_DUMPSTER());
  body.position.y = 0.68; body.castShadow = true;
  const lid = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.08, 1.12), MAT_DUMPSTER());
  lid.position.set(0, 1.38, -0.28); lid.rotation.x = -0.28;
  const rib = new THREE.Mesh(new THREE.BoxGeometry(2.02, 0.5, 0.06), MAT_METAL_D());
  rib.position.set(0, 0.8, 0.56);
  g.add(body, lid, rib);
  // AABB stays axis-aligned — dumpsters are placed square to walls anyway
  clutterSolid(x, z, 1.05, 0.62, 1.45, true);
  return a;
}

function buildTrashBag(rawX, rawZ, s = 1) {
  if (typeof MASTER_PLANNER !== 'undefined') {
    if (MASTER_PLANNER.isInsideBuildingOBB(rawX, rawZ, 0.3) || MASTER_PLANNER.isOnRoad(rawX, rawZ, 0.3)) return null;
  }
  const gy = heightAt(rawX, rawZ) + sidewalkLiftAt(rawX, rawZ);
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.34 * s, 8, 6), MAT_BAG());
  m.position.set(rawX, gy + 0.2 * s, rawZ);
  m.scale.y = 0.62;
  m.rotation.y = Math.random() * 6;
  scene.add(m);
  return m;
}

function buildPallet(rawX, rawZ, n = 1) {
  const a = _mpAnchorProp({
    kind: 'pallet', surface: 'alley',
    x: rawX, z: rawZ,
    hx: 0.65, hz: 0.55, hy: 0.25 * n,
    allowSnap: false, allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  for (let i = 0; i < n; i++) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.14, 1.0), MAT_WOOD_D());
    p.position.set(x + (i % 2) * 0.1, gy + 0.07 + i * 0.15, z + (i % 2) * 0.08);
    p.rotation.y = i * 0.12;
    p.castShadow = true;
    scene.add(p);
  }
  clutterSolid(x, z, 0.65, 0.55, 0.5 * n);
  return a;
}

function buildNewsBox(rawX, rawZ, color) {
  const a = _mpAnchorProp({
    kind: 'newsbox', surface: 'sidewalk',
    x: rawX, z: rawZ,
    hx: 0.28, hz: 0.28, hy: 0.62,
    allowSnap: true, allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  streetFurnitureAnchors.push({ kind: 'newsbox', x, z, gy, ry: 0 });
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  scene.add(g);
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.55, 0.4),
    mat('settleNews_' + color, () => new THREE.MeshStandardMaterial({ color, roughness: 0.6 })));
  box.position.y = 0.85; box.castShadow = true;
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.85, 6), MAT_METAL_D());
  post.position.y = 0.42;
  const cap = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.08, 0.44), MAT_METAL_D());
  cap.position.y = 1.16;
  g.add(box, post, cap);
  clutterSolid(x, z, 0.28, 0.28, 1.2);
  return a;
}

function buildPlanter(rawX, rawZ, surface = 'any') {
  const a = _mpAnchorProp({
    kind: 'planter', surface,
    x: rawX, z: rawZ,
    hx: 0.70, hz: 0.32, hy: 0.50,
    allowSnap: surface === 'sidewalk', allowNudge: true,
  });
  if (!a.ok) return null;
  const x = a.x, z = a.z, gy = a.y;
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  scene.add(g);
  const box = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.5, 0.58), MAT_CURB());
  box.position.y = 0.25; box.castShadow = box.receiveShadow = true;
  for (const [hx, hr, hm] of [[-0.34, 0.34, MAT_SHRUB()], [0, 0.40, MAT_LEAF()], [0.34, 0.33, MAT_LEAF2()]]) {
    const h = new THREE.Mesh(_shrubGeo, hm);
    h.position.set(hx, 0.68, 0);
    h.scale.set(hr / 0.46, (hr * 0.78) / 0.46, hr / 0.46);
    h.receiveShadow = true;
    g.add(h);
  }
  g.add(box);
  clutterSolid(x, z, 0.7, 0.32, 0.9);
  return a;
}

// ---------- urban greening: tree pits, frontage lawns, pocket plaza ----------
// Grass in the city should read as *landscaped*, not leftover terrain:
// every street tree gets a curbed soil pit, building faces get curbed
// lawn beds with shrub borders and flowers, and one block becomes a
// proper pocket park with paths, lawns, and a fountain.
const MAT_PAVER  = () => mat('settlePaver',  () => surfMat(0x8f8a80, 'stone', 0.90, 0, { space: 'world' }));
const MAT_SOIL   = () => mat('settleSoil',   () => surfMat(0x3a2c1e, 'dirt', 0.93, 0, { space: 'world' }));
const MAT_SHRUB  = () => mat('settleShrub',  () => surfMat(0x284722, 'foliage', 0.92, 0));
const MAT_WATER  = () => mat('settleWater',  () => new THREE.MeshStandardMaterial({ color: 0x4a7a9a, roughness: 0.15, metalness: 0.35 }));
const FLOWER_COLS = [0xd94f4f, 0xe8c84a, 0xe6e2da, 0xc46ac0];

// terrain-hugging decal (paver paths, plaza walks) — same drape trick
// as the parking-lot pads
function groundDecal(w, d, cx, cz, material, lift = 0.045) {
  const gy = heightAt(cx, cz);
  const m = new THREE.Mesh(
    drapedPlane(w, d, Math.max(2, Math.ceil(w / 3)), Math.max(2, Math.ceil(d / 3)), cx, cz, gy, lift),
    material);
  m.rotation.x = -Math.PI / 2;
  m.position.set(cx, gy, cz);
  m.receiveShadow = true;
  scene.add(m);
  return m;
}

// low stone curb edging along a segment — segmented so it follows terrain
function curbRun(x0, z0, x1, z1) {
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < 0.4) return;
  const yaw = Math.atan2(dx, dz);
  const n = Math.max(1, Math.ceil(len / 4));
  for (let i = 0; i < n; i++) {
    const t0 = i / n, t1 = (i + 1) / n;
    const ax = x0 + dx * t0, az = z0 + dz * t0;
    const bx = x0 + dx * t1, bz = z0 + dz * t1;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    const seg = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.15, Math.hypot(bx - ax, bz - az) + 0.06), MAT_STONE_D());
    seg.position.set(mx, heightAt(mx, mz) + 0.075, mz);
    seg.rotation.y = yaw;
    seg.castShadow = seg.receiveShadow = true;
    scene.add(seg);
  }
}
function curbRect(x0, z0, x1, z1) {
  curbRun(x0, z0, x1, z0); curbRun(x1, z0, x1, z1);
  curbRun(x1, z1, x0, z1); curbRun(x0, z1, x0, z0);
}

// curbed soil pit around a street-tree trunk — the classic urban
// "tree lawn" detail that makes street trees look planted, not wild
function buildTreePit(x, z) {
  if (typeof MASTER_PLANNER !== 'undefined') {
    if (MASTER_PLANNER.isOnRoad(x, z, 0.95) || MASTER_PLANNER.isInsideBuildingOBB(x, z, 0.95)) return;
  }
  const gy = heightAt(x, z);
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  scene.add(g);
  const H = 1.9, curbH = 0.13;
  for (const [cx, cz, w, d] of [[0, -H / 2, H + 0.16, 0.14], [0, H / 2, H + 0.16, 0.14],
                               [-H / 2, 0, 0.14, H], [H / 2, 0, 0.14, H]]) {
    const c = new THREE.Mesh(new THREE.BoxGeometry(w, curbH, d), MAT_STONE_D());
    c.position.set(cx, curbH / 2, cz);
    c.castShadow = c.receiveShadow = true;
    g.add(c);
  }
  const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.82, 0.06, 14), MAT_SOIL());
  soil.position.y = 0.04;
  soil.receiveShadow = true;
  g.add(soil);
  // the pit blocks walking through the bed (low curbs only mark the edge)
  STATIC_AABBS.push({ minX: x - 0.95, maxX: x + 0.95, minZ: z - 0.95, maxZ: z + 0.95, y0: gy - 0.1, y1: gy + 0.16, off: false });
}

const _shrubGeo = new THREE.SphereGeometry(0.46, 8, 6);
function shrubBlob(x, z, s = 1, matRef = null) {
  const gy = heightAt(x, z);
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  g.rotation.y = Math.random() * 6.283;
  const mA = matRef || (Math.random() < 0.5 ? MAT_LEAF() : MAT_SHRUB());
  const mB = matRef || MAT_LEAF2();
  const lobes = [
    [ 0.00, 0.28,  0.00, 1.05, 0.72, mA],
    [ 0.28, 0.22,  0.16, 0.76, 0.66, mB],
    [-0.24, 0.24, -0.14, 0.72, 0.68, mA],
  ];
  for (const [lx, ly, lz, lr, lsy, lm] of lobes) {
    const m = new THREE.Mesh(_shrubGeo, lm);
    m.position.set(lx * s, ly * s, lz * s);
    m.scale.set(lr * s, lr * lsy * s, lr * s);
    m.receiveShadow = true;
    g.add(m);
  }
  scene.add(g);
}

const _flowerGeo = new THREE.IcosahedronGeometry(0.07, 0);
function flowerDot(x, z) {
  const ci = (Math.random() * FLOWER_COLS.length) | 0;
  const m = new THREE.Mesh(_flowerGeo,
    mat('settleFlower_' + ci, () => new THREE.MeshStandardMaterial({ color: FLOWER_COLS[ci], roughness: 0.8 })));
  m.position.set(x, heightAt(x, z) + 0.08, z);
  scene.add(m);
}

// curbed frontage lawn in front of a city facade. zEdge = wall face z;
// dirZ = +1 beds extend toward +z (north row), -1 toward -z (south row).
// Shrubs line the building edge, flowers the street edge, one small
// tree anchors the middle — a maintained lawn, not bare dirt.
function buildFrontageBed(x0, x1, zEdge, dirZ, treeX = null) {
  const depth = 8, zIn = zEdge + dirZ * 0.6, zOut = zEdge + dirZ * depth;
  const bz0 = Math.min(zIn, zOut) - 0.2, bz1 = Math.max(zIn, zOut) + 0.2;
  curbRect(x0 - 0.3, bz0, x1 + 0.3, bz1);
  // shrub border along the facade
  for (let x = x0 + 0.9; x <= x1 - 0.6; x += 1.7)
    shrubBlob(x + (Math.random() - 0.5) * 0.3, zEdge + dirZ * 1.0, 0.8 + Math.random() * 0.4);
  // flowers scattered through the lawn
  for (let i = 0; i < 12; i++)
    flowerDot(x0 + 0.8 + Math.random() * (x1 - x0 - 1.6), zIn + dirZ * (1.5 + Math.random() * (depth - 3)));
  // one street tree mid-lawn (the bed is its tree pit)
  if (treeX != null) buildStreetTree(treeX, (zIn + zOut) / 2, 0.8);
  // shrubs block walking through the border; the lawn itself stays open
  const zA = zEdge + dirZ * 0.2, zB = zEdge + dirZ * 1.7;
  STATIC_AABBS.push({
    minX: x0, maxX: x1,
    minZ: Math.min(zA, zB) - 0.1, maxZ: Math.max(zA, zB) + 0.1,
    y0: heightAt((x0 + x1) / 2, zEdge) - 0.2, y1: heightAt((x0 + x1) / 2, zEdge) + 1.4, off: false,
  });
}

// pocket park — a real block of designed green: paver walks, curbed
// lawns, a fountain centerpiece, trees, benches, planters
function buildPocketPlaza(cx, cz) {
  // path grid: perimeter walk + cross paths; lawns are the leftover grass
  const walks = [
    [cx - 8, cz - 5, cx + 8, cz - 3.6],   // north walk
    [cx - 8, cz + 3.6, cx + 8, cz + 5],   // south walk
    [cx - 8, cz - 5, cx - 6.6, cz + 5],   // west walk
    [cx + 6.6, cz - 5, cx + 8, cz + 5],   // east walk
    [cx - 8, cz - 0.7, cx + 8, cz + 0.7], // cross path (E-W)
    [cx - 0.7, cz - 5, cx + 0.7, cz + 5], // cross path (N-S)
  ];
  for (const [x0, z0, x1, z1] of walks)
    groundDecal(x1 - x0, z1 - z0, (x0 + x1) / 2, (z0 + z1) / 2, MAT_PAVER());
  // curbs edging every walk on both long sides
  for (const [x0, z0, x1, z1] of walks) {
    if (z1 - z0 >= x1 - x0) { // tall strip — edges on x
      curbRun(x0, z0, x0, z1); curbRun(x1, z0, x1, z1);
    } else {                  // wide strip — edges on z
      curbRun(x0, z0, x1, z0); curbRun(x0, z1, x1, z1);
    }
  }
  // lawns — the four grass panels between paths get shrub borders +
  // flower drifts so they read as planted, not forgotten
  const lawns = [
    [cx - 6.6, cz - 3.6, cx - 0.7, cz - 0.7],
    [cx + 0.7, cz - 3.6, cx + 6.6, cz - 0.7],
    [cx - 6.6, cz + 0.7, cx - 0.7, cz + 3.6],
    [cx + 0.7, cz + 0.7, cx + 6.6, cz + 3.6],
  ];
  for (const [x0, z0, x1, z1] of lawns) {
    for (let x = x0 + 0.8; x <= x1 - 0.5; x += 1.8)
      shrubBlob(x + (Math.random() - 0.5) * 0.4, z0 + 0.7 + Math.random() * (z1 - z0 - 1.4), 0.7 + Math.random() * 0.35);
    for (let i = 0; i < 7; i++)
      flowerDot(x0 + 0.6 + Math.random() * (x1 - x0 - 1.2), z0 + 0.6 + Math.random() * (z1 - z0 - 1.2));
  }
  // fountain centerpiece on the path crossing
  const fy = heightAt(cx, cz);
  const fg = new THREE.Group();
  fg.position.set(cx, fy, cz);
  scene.add(fg);
  const basin = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.55, 0.6, 14), MAT_STONE_D());
  basin.position.y = 0.3; basin.castShadow = basin.receiveShadow = true;
  const water = new THREE.Mesh(new THREE.CylinderGeometry(1.28, 1.28, 0.08, 14), MAT_WATER());
  water.position.y = 0.56;
  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 1.15, 8), MAT_STONE_D());
  column.position.y = 1.15;
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.34, 0.22, 10), MAT_STONE_D());
  bowl.position.y = 1.78;
  fg.add(basin, water, column, bowl);
  clutterSolid(cx, cz, 1.6, 1.6, 1.9, true);
  // trees + benches + planters tucked into the lawns
  buildStreetTree(cx - 4.6, cz - 2.4, 0.85, 'terrain');
  buildStreetTree(cx + 4.4, cz + 2.3, 0.85, 'terrain');
  buildBench(cx - 2.6, cz + 3.1, 2.44, 'terrain');  // south lawns, facing the fountain
  buildBench(cx + 2.6, cz + 3.1, -2.44, 'terrain');
  buildPlanter(cx - 5.6, cz - 3.2, 'terrain');
  buildPlanter(cx + 5.6, cz + 3.2, 'terrain');
}

function buildUrbanGreening() {
  // tree pits for the existing street trees (aligned outside 4-lane sidewalk edges)
  const pitTrees = [
    [106, 489.5], [146, 489.5], [176, 489.5], [230, 489.5], [266, 489.5], [292, 489.5],
    [128, 510.5], [158, 510.5], [178, 510.5], [234, 510.5], [262, 510.5], [288, 510.5],
    [189.2, 430], [210.8, 488],
  ];
  for (const [x, z] of pitTrees) buildTreePit(x, z);

  // frontage lawns on every city facade facing the cross street.
  // North row faces +z (wall z≈476), south row faces -z (wall z≈517).
  const northBeds = [[132, 148, 140], [166, 178, 172], [231, 245, 238], [267, 277, 272]];
  for (const [x0, x1, tx] of northBeds) buildFrontageBed(x0, x1, 476.8, +1, tx);
  const southBeds = [[105, 115], [128, 142], [162, 174], [234, 246], [267, 277], [288, 296]];
  for (const [x0, x1] of southBeds) buildFrontageBed(x0, x1, 516.8, -1, (x0 + x1) / 2);

  // extra canopy on the deep north frontage strip
  const stripTrees = [[122, 488.5, 0.95], [158, 488.5, 1.0], [188, 488.5, 0.9],
                      [216, 488.5, 0.95], [258, 488.5, 1.0], [284, 488.5, 0.9]];
  for (const [x, z, s] of stripTrees) {
    const before = streetTreeSpots.length;
    buildStreetTree(x, z, s, 'terrain');
    if (streetTreeSpots.length > before) {
      const sp = streetTreeSpots[streetTreeSpots.length - 1];
      buildTreePit(sp.x, sp.z);
    }
  }

  // scattered shrub clumps in the alleys and corridor verges so no
  // grass area reads as empty
  const clumps = [
    [157, 486], [190, 486], [212, 486], [256, 486], [122, 486], [284, 486],
    [121, 511], [152, 511], [172, 511], [250, 511], [282, 511], [100, 511],
  ];
  for (const [x, z] of clumps) {
    shrubBlob(x, z, 0.9 + Math.random() * 0.5);
    if (Math.random() < 0.6) shrubBlob(x + 1.1, z + 0.5, 0.7 + Math.random() * 0.4);
    for (let i = 0; i < 3; i++) flowerDot(x - 0.8 + Math.random() * 2.4, z - 0.8 + Math.random() * 1.8);
  }

  // the pocket park — south side, beside the landmark tower's block
  buildPocketPlaza(222, 513);
}

// ---------- back-of-house alleys: fire escapes, pipes, wires, clutter ----------
// The deep bands between building rows and the x-gaps are where a city
// shows its workings: rusted fire escapes, drainpipes, AC units,
// strung wire, steam vents, and puddles that darken when it rains.
const MAT_ESCAPE = () => mat('settleEscape', () => surfMat(0x4a3f36, 'metal', 0.62, 0.55));
const MAT_RUST   = () => mat('settleRust',   () => surfMat(0x5c3a28, 'metal', 0.8, 0.4));
const MAT_PUDDLE = () => {
  const m = new THREE.MeshStandardMaterial({ color: 0x232c38, roughness: 0.08, metalness: 0.55, transparent: true, opacity: 0 });
  return m;
};
let puddleMat = null;
const steamVents = [];

// parametric fire escape on a wall. Local frame: wall at z=0, escape
// projects +z, width along x; yaw rotates that frame to the world.
// baseY lifts the whole rig (street-face escapes start above awnings).
function buildFireEscape(x, z, yaw, floors = 3, baseY = 0) {
  const gy = heightAt(x, z);
  const g = new THREE.Group();
  g.position.set(x, gy + baseY, z);
  g.rotation.y = yaw;
  scene.add(g);
  const W = 2.6, D = 0.85, FH = 3.0;
  const iron = MAT_ESCAPE();
  for (let f = 0; f < floors; f++) {
    const y = f * FH + 0.15;
    // grated landing deck
    const deck = new THREE.Mesh(new THREE.BoxGeometry(W, 0.07, D), iron);
    deck.position.set(0, y, D / 2 + 0.15);
    deck.castShadow = true;
    g.add(deck);
    // railing on the open edges — outer face + both ends
    for (const rx of [-W / 2 + 0.06, W / 2 - 0.06]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.0, 0.05), iron);
      post.position.set(rx, y + 0.55, D + 0.15);
      g.add(post);
    }
    for (const ry of [0.55, 1.0]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(W, 0.05, 0.05), iron);
      rail.position.set(0, y + ry, D + 0.15);
      g.add(rail);
    }
    // ship-stair flight to the next landing — steep, alternating run
    if (f < floors - 1) {
      const steps = 8, rise = FH / steps, run = W / steps;
      const dir = f % 2 === 0 ? 1 : -1;
      const xStart = -dir * (W / 2 - 0.1);
      for (let i = 0; i < steps; i++) {
        const st = new THREE.Mesh(new THREE.BoxGeometry(run + 0.05, 0.05, 0.8), iron);
        st.position.set(xStart + dir * (i + 0.5) * run, y + rise * (i + 1), 0.62);
        st.castShadow = true;
        g.add(st);
      }
      const len = Math.hypot(W, FH);
      const slope = Math.atan2(FH, W) * dir;
      for (const sz of [0.28, 0.96]) {
        const str = new THREE.Mesh(new THREE.BoxGeometry(len, 0.22, 0.05), iron);
        str.position.set(0, y + FH / 2 - 0.05, sz);
        str.rotation.z = slope;
        g.add(str);
      }
      const hr = new THREE.Mesh(new THREE.BoxGeometry(len, 0.05, 0.05), iron);
      hr.position.set(0, y + FH / 2 + 0.95, 1.0);
      hr.rotation.z = slope;
      g.add(hr);
      for (const t of [0.2, 0.55, 0.9]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.95, 0.05), iron);
        post.position.set(-dir * (W / 2 - 0.2) + dir * t * W, y + FH * t + 0.5, 1.0);
        g.add(post);
      }
    }
    // diagonal struts tying the landing back to the wall
    for (const s of [-1, 1]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 1.35), iron);
      strut.position.set(s * (W / 2 - 0.2), y - 0.6, 0.55);
      strut.rotation.x = -0.62;
      g.add(strut);
    }
  }
  if (baseY === 0) {
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.9, 2.1, 0.06), MAT_METAL_D());
    door.position.set(W * 0.28, 1.05, 0.04);
    g.add(door);
  }
}

// sagging wire strung between two points — cheap catenary approximation
function buildWire(x0, y0, z0, x1, y1, z1, sag = 0.8) {
  const pts = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    pts.push(new THREE.Vector3(
      x0 + (x1 - x0) * t,
      y0 + (y1 - y0) * t - sag * 4 * t * (1 - t),
      z0 + (z1 - z0) * t));
  }
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color: 0x14161a }));
  line.frustumCulled = false;
  scene.add(line);
}

// drainpipe / conduit down a wall face
function buildPipe(x, z, yaw, h = 7) {
  const gy = heightAt(x, z);
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  g.rotation.y = yaw;
  scene.add(g);
  const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, h, 6), MAT_RUST());
  pipe.position.set(0, h / 2, 0.12);
  g.add(pipe);
  const elbow = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.3, 6), MAT_RUST());
  elbow.rotation.x = Math.PI / 2.4;
  elbow.position.set(0, 0.35, 0.3);
  g.add(elbow);
}

// wall AC unit — box + fan disc, tilted slightly outward
function buildACUnit(x, z, yaw, y = 4.5) {
  const gy = heightAt(x, z);
  const g = new THREE.Group();
  g.position.set(x, gy + y, z);
  g.rotation.y = yaw;
  scene.add(g);
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.55, 0.4), MAT_METAL_D());
  box.position.set(0, 0, 0.25);
  box.castShadow = true;
  const fan = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.05, 10), MAT_COAL());
  fan.rotation.x = Math.PI / 2;
  fan.position.set(0, 0, 0.46);
  g.add(box, fan);
}

// wheatposted poster on a wall — tiny canvas placard
function buildPoster(x, z, yaw, text, bg, fg) {
  const gy = heightAt(x, z);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 1.0),
    new THREE.MeshStandardMaterial({ map: signTexture(text, bg, fg, 192, 256), roughness: 0.9, side: THREE.DoubleSide }));
  m.position.set(x, gy + 1.6 + Math.random() * 0.5, z);
  m.rotation.y = yaw;
  m.rotation.z = (Math.random() - 0.5) * 0.12;
  scene.add(m);
}

// steam vent — cylinder base + pulsing smoke sprite (animated in updateSettlement)
function buildSteamVent(x, z) {
  const gy = heightAt(x, z);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.5, 8), MAT_METAL_D());
  base.position.set(x, gy + 0.25, z);
  base.castShadow = true;
  scene.add(base);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({
    map: skyTexture([[0, 'rgba(205,210,216,0.4)'], [0.6, 'rgba(205,210,216,0.16)'], [1, 'rgba(205,210,216,0)']]),
    transparent: true, depthWrite: false, opacity: 0,
  }));
  spr.position.set(x, gy + 0.9, z);
  spr.scale.set(1.2, 1.2, 1);
  scene.add(spr);
  steamVents.push({ sprite: spr, gy, t: Math.random() * 6 });
}

// rain puddle — dark mirror disc, opacity driven by weather.rainF
function buildPuddle(x, z, r = 0.9) {
  if (!puddleMat) puddleMat = MAT_PUDDLE();
  const m = new THREE.Mesh(new THREE.CircleGeometry(r, 12), puddleMat);
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, heightAt(x, z) + 0.035, z);
  m.scale.y = 0.7;
  scene.add(m);
}

// raised community-garden box — wood frame + soil + crop rows
function buildGardenBed(x, z, w = 3.2) {
  const gy = heightAt(x, z);
  const g = new THREE.Group();
  g.position.set(x, gy, z);
  scene.add(g);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(w, 0.4, 1.1), MAT_WOOD_D());
  frame.position.y = 0.2; frame.castShadow = true;
  const soil = new THREE.Mesh(new THREE.BoxGeometry(w - 0.3, 0.1, 0.9), MAT_SOIL());
  soil.position.y = 0.42;
  g.add(frame, soil);
  // crop rows — little green tufts (keyed so mergeSettlementStatics batches all garden beds)
  const cropMat = mat('settleCrop', () => new THREE.MeshStandardMaterial({ color: 0x4a7a34, roughness: 1 }));
  for (let i = 0; i < 8; i++) {
    const c = new THREE.Mesh(new THREE.IcosahedronGeometry(0.11, 0), cropMat);
    c.position.set(-w / 2 + 0.4 + i * (w - 0.8) / 7, 0.55, (i % 2 ? 0.18 : -0.18));
    g.add(c);
  }
  clutterSolid(x, z, w / 2, 0.65, 0.6);
}

// Snap rear/side alley wall-mounted props (fire escapes, pipes, AC units, posters)
// strictly to the nearest matching exterior wall plane (+0.02 m proud, clamped inside
// horizontal wall span) so nothing ever clips into masonry or floats in thin air.
function snapAlleyMount(x, z, yaw, halfW = 0.4) {
  if (typeof BUILDINGS === 'undefined') return { x, z, ok: true };
  const nx = Math.round(Math.sin(yaw)), nz = Math.round(Math.cos(yaw));
  const isX = Math.abs(nx) > Math.abs(nz);
  let best = null, bestDist = 3.5;
  for (const b of BUILDINGS) {
    if (b.style !== 'city') continue;
    if (isX) {
      const sign = nx > 0 ? 1 : -1;
      const faceX = b.x + sign * b.w * 0.5;
      const d = Math.abs(x - faceX);
      if (d > bestDist) continue;
      if (z < b.z - b.d * 0.5 - 1.5 || z > b.z + b.d * 0.5 + 1.5) continue;
      bestDist = d;
      const pad = Math.min(b.d * 0.42, halfW + 0.95);
      const cz = Math.max(b.z - b.d * 0.5 + pad, Math.min(b.z + b.d * 0.5 - pad, z));
      best = { x: faceX + sign * 0.025, z: cz, ok: true };
    } else {
      const sign = nz > 0 ? 1 : -1;
      const faceZ = b.z + sign * b.d * 0.5;
      const d = Math.abs(z - faceZ);
      if (d > bestDist) continue;
      if (x < b.x - b.w * 0.5 - 1.5 || x > b.x + b.w * 0.5 + 1.5) continue;
      bestDist = d;
      const pad = Math.min(b.w * 0.42, halfW + 0.95);
      const cx = Math.max(b.x - b.w * 0.5 + pad, Math.min(b.x + b.w * 0.5 - pad, x));
      best = { x: cx, z: faceZ + sign * 0.025, ok: true };
    }
  }
  return best || { x, z, ok: false };
}

function buildAlleys() {
  puddleMat = MAT_PUDDLE();

  // ---- fire escapes — strictly on rear alley walls & side-gap walls (never clipping
  // street-facing commercial storefronts!), snapped flush to exterior wall planes.
  const escapes = [
    // band A (z446-464): north-row backs face -z, far-north fronts face +z
    [172, 464.3, Math.PI], [272, 464.3, Math.PI],
    [150, 446.3, 0], [278, 446.3, 0],
    // band C (z531-550): south-row backs face +z, far-south fronts face -z
    [135, 531.3, 0], [292, 531.3, 0],
    [150, 550.3, Math.PI], [238, 550.3, Math.PI],
    // x-gap alleys — side walls
    [159.8, 470, -Math.PI / 2], [179.0, 470, Math.PI / 2],
    [233.3, 524, -Math.PI / 2],
  ];
  for (const [x, z, yaw, fl, by] of escapes) {
    const s = snapAlleyMount(x, z, yaw, 2.0);
    if (s.ok) buildFireEscape(s.x, s.z, yaw, fl || 3, by || 0);
  }

  // ---- rear alley paving — one service strip down each interior band.
  // Band A is split around the two parking lots (x160-192 / x210-228)
  // so the decal never crosses the lot asphalt.
  for (const [x0, x1] of [[100, 158], [194, 208], [230, 306]])
    groundDecal(x1 - x0, 6, (x0 + x1) / 2, 455, MAT_PAVER(), 0.05);
  groundDecal(212, 6, 200, 540.5, MAT_PAVER(), 0.05); // band C

  // ---- alley clutter + wall dressing, both bands. Bins and crates
  // hug the walls or sit on the paving — never loose in the grass.
  const rustBins = [
    [128, 462], [152, 462], [245, 462], [285, 462],   // band A, north-row backs
    [132, 447.5], [188, 447.5], [250, 447.5], [292, 447.5], // far-north fronts
    [120, 532.5], [160, 532.5], [250, 532.5], [290, 532.5], // band C, south-row backs
    [140, 549.5], [227.5, 549], [270, 549.5],          // far-south fronts
  ];
  for (const [x, z] of rustBins) buildDumpster(x, z, (Math.random() - 0.5) * 0.4);
  const crates = [
    [136, 456], [248, 456], [105, 541], [275, 541], [152, 457], [262, 542],
  ];
  for (const [x, z] of crates) buildPallet(x, z, 1 + ((Math.random() * 2) | 0));
  // pipes + AC units + posters snapped cleanly onto the facing alley walls
  const pipeSpots = [
    [120, 446.2, 0], [235, 446.2, 0], [172, 463.8, Math.PI], [268, 463.8, Math.PI],
    [130, 530.8, 0], [270, 530.8, 0], [150, 549.3, Math.PI], [240, 549.3, Math.PI],
  ];
  for (const [x, z, yaw] of pipeSpots) {
    const s = snapAlleyMount(x, z, yaw, 0.25);
    if (s.ok) buildPipe(s.x, s.z, yaw, 6 + Math.random() * 4);
  }
  const acSpots = [
    [125, 446.3, 0, 5], [238, 446.3, 0, 7], [140, 463.7, Math.PI, 6], [275, 463.7, Math.PI, 4.5],
    [112, 530.7, 0, 6], [270, 530.7, 0, 5], [155, 549.3, Math.PI, 7], [275, 549.3, Math.PI, 5],
  ];
  for (const [x, z, yaw, y] of acSpots) {
    const s = snapAlleyMount(x, z, yaw, 0.5);
    if (s.ok) buildACUnit(s.x, s.z, yaw, y);
  }
  const posterSpots = [
    [122, 446.25, 0, 'SECTOR 4', '#22262c', '#d8dce2'], [240, 446.25, 0, 'NOTICE', '#1e2228', '#c8d0da'],
    [170, 463.75, Math.PI, 'RESTRICTED', '#2b1b1b', '#e2d8d8'], [275, 463.75, Math.PI, 'CURFEW 20:00', '#1c2024', '#e2c84a'],
    [128, 530.75, 0, 'DIRECTIVE', '#262d26', '#d8e2d8'], [270, 530.75, 0, 'MONITORED', '#202428', '#d0d8e0'],
    [155, 549.25, Math.PI, 'RESTRICTED', '#2b1b1b', '#e2d8d8'], [242, 549.25, Math.PI, 'SURVEILLANCE', '#22262c', '#e2d8d8'],
  ];
  for (const [x, z, yaw, t, bg, fg] of posterSpots) {
    const s = snapAlleyMount(x, z, yaw, 0.45);
    if (s.ok) buildPoster(s.x, s.z, yaw, t, bg, fg);
  }
  // wires strung wall-to-wall across both bands + a few side gaps
  buildWire(140, 7.5, 455, 200, 6.8, 455, 1.1);
  buildWire(200, 7.0, 455, 268, 8.2, 455, 1.3);
  buildWire(150, 7.8, 540.5, 215, 7.0, 540.5, 1.0);
  buildWire(215, 7.2, 540.5, 285, 8.0, 540.5, 1.2);
  buildWire(181, 7.0, 472, 228, 7.0, 472, 0.9);   // across the arterial corridor
  buildWire(154.9, 7.0, 472, 159.6, 6.5, 472, 0.4);   // across the west side gap (now ~5m)
  buildWire(256, 7.0, 522, 256, 7.0, 534, 0.5);   // down the east side alley
  // steam vents + rain puddles
  buildSteamVent(148, 457); buildSteamVent(262, 458); buildSteamVent(170, 542); buildSteamVent(278, 541);
  for (const [x, z, r] of [[132, 454, 1.1], [190, 456, 0.8], [250, 457, 1.2], [118, 542, 0.9],
                          [205, 541, 1.0], [268, 543, 0.8], [152, 528, 0.7], [225, 529, 0.9]])
    buildPuddle(x, z, r);

  // ---- block interior — the cross street (z497-503) cuts band B, so
  // the real grass is the north strip (z486-493.7) and band C's center.
  // Trees + a community garden row live there, never on the pavement.
  for (const [x, z, s] of [[140, 490, 0.9], [230, 490, 0.95], [228, 546, 1.0]]) {
    buildStreetTree(x, z, s);
    buildTreePit(x, z);
  }
  buildGardenBed(174, 490); buildGardenBed(178.5, 490); buildGardenBed(183, 490);
  // path spurs — plaza → arterial sidewalk, plaza → cross-street walk
  groundDecal(7.5, 1.5, 209.5, 513, MAT_PAVER(), 0.05);
  groundDecal(2.2, 3.4, 222, 505.8, MAT_PAVER(), 0.05);
  buildBench(190, 494.8, Math.PI);      // north sidewalk, facing the garden
  buildBench(246, 505.2, Math.PI);      // south sidewalk, clear of the stroller lane
}

function buildDowntown() {
  buildRoadMarkings();
  buildCurbsideVehicles();

  // ---- building-anchored storefronts on street-facing fronts & corner lots only ----
  buildBuildingStorefronts();

  // corner kiosk + bus shelter — anchored cleanly on the 4-lane sidewalks
  buildKiosk(189.2, 491.5, Math.PI / 2);
  buildBusShelter(208.5, 525, -Math.PI / 2);

  // ---- street trees on the sidewalk verges — strictly off road asphalt & buildings
  const treeSpots = [
    [106, 489.5], [146, 489.5], [176, 489.5], [230, 489.5], [266, 489.5], [292, 489.5],
    [128, 510.5], [158, 510.5], [178, 510.5], [234, 510.5], [262, 510.5], [288, 510.5],
    [189.2, 430, 0.9], [210.8, 488, 0.9],
  ];
  for (const t of treeSpots) buildStreetTree(t[0], t[1], t[2] || 1, 'terrain');

  // ---- alley/service clutter — validated through MASTER_PLANNER OBB collision checks
  buildDumpster(157, 478.5); buildDumpster(256, 478.5);
  buildDumpster(121, 515.5); buildDumpster(251, 515.5);
  buildDumpster(157, 455);   buildDumpster(231, 455);
  for (const [bx, bz] of [[160, 480], [259, 480], [118, 514], [228, 521], [160, 457], [234, 457],
                          [189, 489], [191.5, 510.5], [148, 491.5], [262, 508.5]])
    buildTrashBag(bx, bz, 0.8 + Math.random() * 0.5);
  buildPallet(190.5, 511.5, 2); buildPallet(250, 480, 1); buildPallet(150, 512, 1);
  // news boxes hug the 4-lane corner sidewalks
  buildNewsBox(191.5, 491.5, 0x8a2f2f); buildNewsBox(208.5, 508.5, 0x2e4a6e);
  buildNewsBox(120, 491.5, 0x3a5a3a);   buildNewsBox(285, 508.5, 0x6e3a3a);
  buildPlanter(152, 480, 'terrain'); buildPlanter(258, 515.3, 'terrain'); buildPlanter(299, 515, 'terrain');

  // ---- service corridor mouths — clear of building footprints
  buildDumpster(173, 536.9); buildDumpster(227, 564.7); buildPallet(173, 592.5, 1);

  // ---- more street life — strollers aligned to 4-lane sidewalks
  strollers.push(buildStroller({ x: 130, z: 508.5, path: [[130, 508.5], [275, 508.5]], gltf: 'soldier_camo', gltfH: 1.88, gltfTint: 0x9db8d8, shirt: 0x3a4048, pants: 0x2a2e34, speed: 1.0 }));
  strollers.push(buildStroller({ x: 208.5, z: 512, path: [[208.5, 512], [208.5, 562]], shirt: 0x6e5a3a, pants: 0x33302a, hair: 0x3a2c1c, speed: 0.85 }));
  strollers.push(buildStroller({ x: 189.8, z: 491.5, stand: true, face: Math.PI * 0.75, shirt: 0x5a4a6a, pants: 0x2e3038, hair: 0x2e2018 }));
  strollers.push(buildStroller({ x: 208.5, z: 523.5, stand: true, face: -Math.PI / 2, shirt: 0x3a5a4a, pants: 0x30343c, hair: 0x4a3826, hat: 0x2c3038 }));

  // ---- east wing sidewalks — pedestrians on the spine and 4-lane cross-street extension
  strollers.push(buildStroller({ x: 420, z: 491.5, path: [[420, 491.5], [630, 491.5]], shirt: 0x5a4a3a, pants: 0x30343c, hair: 0x2e2018, speed: 0.95 }));
  strollers.push(buildStroller({ x: 600, z: 508.5, path: [[600, 508.5], [350, 508.5]], shirt: 0x3a5a4a, pants: 0x2c3038, hair: 0x4a3826, speed: 1.05 }));
  strollers.push(buildStroller({ x: 514.8, z: 450, path: [[514.8, 450], [514.8, 655]], shirt: 0x6e5a3a, pants: 0x33302a, hair: 0x1a140f, speed: 0.9 }));
  // junction pickets — Combine troopers holding the crossing, not townsfolk
  strollers.push(buildStroller({ x: 512.5, z: 491.5, stand: true, face: Math.PI * 0.25, gltf: 'scifi_soldier', gltfH: 1.9, shirt: 0x3a4048, pants: 0x2a2e34, hair: 0x1a140f }));
  strollers.push(buildStroller({ x: 527.5, z: 508.5, stand: true, face: -Math.PI * 0.75, gltf: 'scifi_soldier', gltfH: 1.9, shirt: 0x3a4048, pants: 0x2a2e34, hair: 0x1a140f }));

  // ---- Combine patrols — occupation troops walking beats around the
  // strongpoints and the wing spine. Pure scenery like strollers.
  const patrol = (o) => buildStroller(Object.assign({
    gltf: 'scifi_soldier', gltfH: 1.9,
    shirt: 0x3a4048, pants: 0x2a2e34, hair: 0x1a140f,
  }, o));
  patrol({ x: 338, z: 358, path: [[338, 358], [362, 358]], speed: 1.0 });        // comms array south face
  patrol({ x: 584, z: 853, path: [[584, 853], [614, 853]], speed: 0.95 });      // fuel depot north face
  patrol({ x: 674, z: 517, path: [[674, 517], [698, 517]], speed: 1.05 });      // roadblock south walk
  patrol({ x: 44,  z: 626, path: [[44, 626], [70, 626]], speed: 0.9 });         // barracks south edge
  patrol({ x: 526.5, z: 420, path: [[526.5, 490], [526.5, 420]], speed: 1.1,    // spine MP beat
    gltf: 'soldier_camo', gltfTint: 0x9db8d8 });

  // street trees on the wing verges — validated via MASTER_PLANNER
  const wingTrees = [
    [350, 488.5], [430, 488.5], [580, 488.5], [630, 488.5],
    [390, 511.5], [540, 511.5], [610, 511.5],
    [509, 440], [531, 480], [509, 620], [531, 655],
  ];
  for (const [x, z] of wingTrees) {
    if (insideAnyBuilding(x, z, 1.5)) continue;
    const before = streetTreeSpots.length;
    buildStreetTree(x, z, 0.95 + ((x + z) % 3) * 0.08, 'terrain');
    if (streetTreeSpots.length > before) {
      const sp = streetTreeSpots[streetTreeSpots.length - 1];
      buildTreePit(sp.x, sp.z);
    }
  }

  buildUrbanGreening(); // persistent — tree pits, frontage lawns, pocket plaza
}

// ambient sidewalk stroller — ping-pongs a path segment, faces travel
// direction, gentle walk bob. Pure scenery; not in npcs[] so no E-prompt.
const strollers = [];
let _cityStrollersBuilt = false;
function buildCitySidewalkStrollers() {
  if (_cityStrollersBuilt || strollers.length > 0) return;
  _cityStrollersBuilt = true;
  const routes = [
    // Central Civic Spine (x=0, raised sidewalks at x = ±8.9)
    { path: [[-8.9,  80], [-8.9,  16]], t0: 0.25, speed: 1.05, shirt: 0x5a6e8a, pants: 0x2e3440, hair: 0x1c1712 },
    { path: [[ 8.9,  16], [ 8.9,  80]], t0: 0.55, speed: 0.95, shirt: 0x7a5a4a, pants: 0x3a3630, hair: 0x4a3826 },
    { path: [[ 8.9, 102], [ 8.9, 166]], t0: 0.35, speed: 1.00, shirt: 0x4e6656, pants: 0x2c3038, hair: 0x2e2018 },
    { path: [[-8.9, -16], [-8.9, -80]], t0: 0.40, speed: 1.10, shirt: 0x6b5a3e, pants: 0x33302a, hair: 0x3a2c1c },
    { path: [[ 8.9, -80], [ 8.9, -16]], t0: 0.70, speed: 0.92, shirt: 0x5a4a6a, pants: 0x2e3038, hair: 0x1a140f },
    // Grand Crosstown Ave (z=0, raised sidewalks at z = ±8.9)
    { path: [[-80, -8.9], [-16, -8.9]], t0: 0.20, speed: 1.02, shirt: 0x3e5a6b, pants: 0x2e3440, hair: 0x2e2018 },
    { path: [[-16,  8.9], [-80,  8.9]], t0: 0.60, speed: 0.96, shirt: 0x6b3e46, pants: 0x30343c, hair: 0x4a3826 },
    { path: [[ 16, -8.9], [ 80, -8.9]], t0: 0.30, speed: 1.08, shirt: 0x5a6b3e, pants: 0x2c3038, hair: 0x1c1712 },
    { path: [[ 16,  8.9], [ 80,  8.9]], t0: 0.50, speed: 0.94, shirt: 0x6e5a3a, pants: 0x33302a, hair: 0x3a2c1c },
    // ±90 Collector Avenues (raised sidewalks at ±83.75 and ±96.25)
    { path: [[-83.75,  16], [-83.75,  76]], t0: 0.45, speed: 0.98, shirt: 0x586274, pants: 0x2e3038, hair: 0x2e2018 },
    { path: [[ 96.25,  16], [ 96.25,  76]], t0: 0.65, speed: 1.04, shirt: 0x765848, pants: 0x34322e, hair: 0x4a3826 },
    { path: [[-76, -83.75], [-16, -83.75]], t0: 0.35, speed: 0.96, shirt: 0x4a5e4e, pants: 0x2c3038, hair: 0x1a140f },
    { path: [[ 76,  96.25], [ 16,  96.25]], t0: 0.55, speed: 1.00, shirt: 0x62505e, pants: 0x30343c, hair: 0x3a2c1c },
  ];
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i];
    const p0 = r.path[0], p1 = r.path[1];
    const sx = p0[0] + (p1[0] - p0[0]) * r.t0;
    const sz = p0[1] + (p1[1] - p0[1]) * r.t0;
    const ry = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]);
    strollers.push(buildStroller({
      x: sx, z: sz, ry, t0: r.t0, path: r.path,
      gltf: 'casual_man', gltfH: 1.78,
      gltfTint: (typeof charCivTint === 'function') ? charCivTint(i * 11.3 + sx * 0.7 + sz * 0.3) : undefined,
      shirt: r.shirt, pants: r.pants, hair: r.hair, speed: r.speed,
    }));
  }
}
function buildStroller(spot) {
  const h = buildHumanoid(spot);
  const ph = Math.random() * Math.PI * 2;
  if (spot.stand) {
    h.group.rotation.y = spot.face != null ? spot.face : 0;
    const loco = (typeof locoCreateState === 'function')
      ? locoCreateState(h.group.position.x, h.group.position.z, ph) : null;
    return { ...h, stand: true, phase: ph, loco };
  }
  const t0 = (typeof spot.t0 === 'number') ? spot.t0 : 0;
  const p0 = spot.path && spot.path[0];
  const p1 = spot.path && spot.path[1];
  const sx = (p0 && p1) ? (p0[0] + (p1[0] - p0[0]) * t0) : (p0 ? p0[0] : h.group.position.x);
  const sz = (p0 && p1) ? (p0[1] + (p1[1] - p0[1]) * t0) : (p0 ? p0[1] : h.group.position.z);
  h.group.position.set(sx, heightAt(sx, sz) + sidewalkLiftAt(sx, sz), sz);
  if (p0 && p1) h.group.rotation.y = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]);
  const loco = (typeof locoCreateState === 'function') ? locoCreateState(sx, sz, ph) : null;
  return {
    ...h, path: spot.path, seg: 0, t: t0, dir: 1, speed: spot.speed || 1,
    phase: ph, loco,
  };
}
function updateStrollers(dt) {
  const h = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, Math.max(0.0001, dt || 1 / 60));
  const timeSec = performance.now() * 0.001;
  const maxVis = (typeof gfxPreset === 'function') ? gfxPreset().enemyStream : 140;
  const maxVis2 = maxVis * maxVis;
  const pPos = (typeof player !== 'undefined' && player) ? player.pos : null;
  for (const s of strollers) {
    if (!s.gltf) tryAttachHumanoidGLB(s);
    const sPos = s.group.position;
    const d2 = pPos ? ((sPos.x - pPos.x) * (sPos.x - pPos.x) + (sPos.z - pPos.z) * (sPos.z - pPos.z)) : 0;
    const vis = d2 <= maxVis2;
    if (s.group.visible !== vis) s.group.visible = vis;
    if (!s.loco && typeof locoCreateState === 'function') {
      s.loco = locoCreateState(sPos.x, sPos.z, s.phase);
    }
    // standing townsfolk — calm idle life only, no leg jitter
    if (s.stand) {
      if (!vis) continue;
      if (s.loco && typeof locoStep === 'function') {
        locoStep(s.loco, sPos.x, sPos.z, h, { grounded: true, forceIdle: true, noRun: true });
      }
      if (!s.gltf) {
        if (s.loco && typeof locoApplyRig === 'function') {
          locoApplyRig(s.loco, s.rig, h, { legSign: -1, bobScale: 0 });
        } else {
          const t = timeSec * 1.6 + s.phase * 2.3;
          s.rig.armL.rotation.x = Math.sin(t) * 0.035;
          s.rig.armR.rotation.x = -Math.sin(t) * 0.035;
        }
      } else {
        charGLBSetAnim(s.gltf, 'idle');
        if (d2 > 45 * 45) {
          s._aAcc = Math.min(0.10, (s._aAcc || 0) + h);
          s._aSkip = ((s._aSkip || 0) + 1) & 1;
          if (s._aSkip === 0) { s.gltf.mixer.update(s._aAcc); s._aAcc = 0; }
        } else {
          s.gltf.mixer.update(Math.min(0.08, h + (s._aAcc || 0))); s._aAcc = 0;
          if (typeof charGLBBreathe === 'function') charGLBBreathe(s.gltf, timeSec, s.phase);
          if (pPos && d2 < 18 * 18 && typeof charGLBLookAt === 'function') charGLBLookAt(s.gltf, h, pPos, s.group, 0.78);
        }
      }
      continue;
    }
    const a = s.path[s.seg], b = s.path[(s.seg + 1) % s.path.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    s.t += (s.speed * h) / Math.max(0.01, len);
    if (s.t >= 1) { s.t -= 1; s.seg = (s.seg + 1) % s.path.length; }
    const sa = s.path[s.seg], sb = s.path[(s.seg + 1) % s.path.length];
    const sdx = sb[0] - sa[0], sdz = sb[1] - sa[1];
    const wx = sa[0] + sdx * s.t, wz = sa[1] + sdz * s.t;

    // Advance velocity-driven stride state from actual horizontal displacement
    if (s.loco && typeof locoStep === 'function') {
      locoStep(s.loco, wx, wz, h, { grounded: true, noRun: true });
    }
    const bobY = s.loco ? s.loco.bobY : 0;
    s.group.position.set(wx, heightAt(wx, wz) + sidewalkLiftAt(wx, wz) + bobY, wz);
    if (!vis) continue;

    const heading = Math.atan2(sdx, sdz);
    s.group.rotation.y = (typeof locoLerpYaw === 'function')
      ? locoLerpYaw(s.group.rotation.y, heading, h, 7.0)
      : heading;
    if (!s.gltf) {
      if (s.loco && typeof locoApplyRig === 'function') {
        locoApplyRig(s.loco, s.rig, h, { legSign: -1, bobScale: 0.85 });
      }
    } else {
      const want = s.loco ? s.loco.state : 'walk';
      const gSpd = s.loco ? s.loco.smoothSpd : (s.speed || 1.2);
      charGLBSetAnim(s.gltf, want);
      if (typeof charGLBSetSpeed === 'function') charGLBSetSpeed(s.gltf, want, gSpd, h);
      if (d2 > 45 * 45) {
        s._aAcc = Math.min(0.10, (s._aAcc || 0) + h);
        s._aSkip = ((s._aSkip || 0) + 1) & 1;
        if (s._aSkip === 0) { s.gltf.mixer.update(s._aAcc); s._aAcc = 0; }
      } else {
        s.gltf.mixer.update(Math.min(0.08, h + (s._aAcc || 0))); s._aAcc = 0;
        if (want === 'idle' && typeof charGLBBreathe === 'function') charGLBBreathe(s.gltf, timeSec, s.phase);
        if (pPos && d2 < 16 * 16 && typeof charGLBLookAt === 'function') charGLBLookAt(s.gltf, h, pPos, s.group, 0.55);
      }
    }
  }
}

// ---------- per-frame ----------
function updateSettlement(dt, time) {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) {
    if (!_cityStrollersBuilt) buildCitySidewalkStrollers();
    updateStrollers(dt);
    return;
  }
  if (typeof vehiclesUpdate === 'function') vehiclesUpdate(dt);
  updateLamps(dt, time);
  updateStrollers(dt);
  // alley life — steam vents breathe, puddles darken with the rain
  for (const v of steamVents) {
    v.t += dt;
    const p = (Math.sin(v.t * 1.7) + 1) / 2;         // 0..1 slow pulse
    v.sprite.scale.set(1.1 + p * 1.4, 1.1 + p * 1.4, 1);
    v.sprite.position.y += dt * 0.35;                 // rises, wraps below
    if (v.sprite.position.y > v.gy + 3.2) v.sprite.position.y = v.gy + 0.9;
    v.sprite.material.opacity = 0.34 * (1 - p * 0.7);
  }
  if (puddleMat) puddleMat.opacity = 0.1 + (typeof weather !== 'undefined' ? weather.rainF : 0) * 0.6;
  // rebel camp fires — same flicker recipe as the old campfire
  for (const f of rebelFires) {
    f.t += dt;
    const fl = 0.85 + Math.sin(f.t * 11) * 0.1 + Math.sin(f.t * 23.7) * 0.06;
    f.flame.scale.set(fl, 0.9 + Math.sin(f.t * 17) * 0.15, fl);
    f.light.intensity = 12 + Math.sin(f.t * 13) * 3 + Math.sin(f.t * 29) * 1.5;
  }
  // door swing animation + collider toggle
  for (const d of doors) {
    if (d.open === d.target) continue;
    d.open += (d.target - d.open) * Math.min(1, dt * 7);
    if (Math.abs(d.open - d.target) < 0.015) d.open = d.target;
    d.pivot.rotation.y = d.open * (d.swing || 1.9); // ~109° inward swing
    const solid = d.open < 0.45;
    if (solid !== d.solid) {
      d.solid = solid;
      d.aabb.off = !solid;
      d.body.collisionResponse = solid;
    }
  }

  // townsfolk idle: clamped dt, smooth joint lerping, natural gaze tracking, smooth turn
  const animH = (typeof locoClampDt === 'function') ? locoClampDt(dt) : Math.min(0.05, Math.max(0.0001, dt || 1 / 60));
  const npcMaxD = (typeof gfxPreset === 'function') ? gfxPreset().enemyStream : 140;
  const npcMaxD2 = npcMaxD * npcMaxD;
  for (const n of npcs) {
    if (!n.gltf) tryAttachHumanoidGLB(n);
    const ndx = player.pos.x - n.gx, ndz = player.pos.z - n.gz;
    const nd2 = ndx * ndx + ndz * ndz;
    const nVis = nd2 <= npcMaxD2;
    if (n.group.visible !== nVis) n.group.visible = nVis;
    if (nVis) {
      if (!n.loco && typeof locoCreateState === 'function') {
        n.loco = locoCreateState(n.gx, n.gz, n.seed);
      }
      if (n.loco && typeof locoStep === 'function') {
        locoStep(n.loco, n.gx, n.gz, animH, { grounded: true, forceIdle: true, noRun: true });
      }
      n.group.position.y = n.gy + Math.sin((time || 0) * 1.6 + n.seed) * 0.008;
      if (n.rig && !n.gltf) {
        if (n.loco && typeof locoApplyRig === 'function') {
          locoApplyRig(n.loco, n.rig, animH, { legSign: -1, bobScale: 0 });
        } else {
          const t = (time || 0) * 1.6 + n.seed * 2.3;
          n.rig.armL.rotation.x = Math.sin(t) * 0.035;
          n.rig.armR.rotation.x = -Math.sin(t) * 0.035;
        }
      }
      if (n.gltf) {
        charGLBSetAnim(n.gltf, 'idle');
        n.gltf.mixer.update(animH);
        if (typeof charGLBBreathe === 'function') charGLBBreathe(n.gltf, time || 0, n.seed);
        if (nd2 < 20 * 20 && typeof charGLBLookAt === 'function') {
          charGLBLookAt(n.gltf, animH, player.pos, n.group, 0.88);
        }
      }
    }
    if (n.bubbleT > 0) {
      n.bubbleT -= dt;
      n.bubble.visible = n.bubbleT > 0;
    }
    // scheduled follow-up (e.g. the smith's trade window) opens once his
    // line has finished — only if the player is still close enough to hear it
    if (n.pendingDialog && n.bubbleT <= 0) {
      n.pendingDialog = null;
      const pdx = player.pos.x - n.gx, pdz = player.pos.z - n.gz;
      if (pdx * pdx + pdz * pdz < 36 && typeof openNpcDialog === 'function')
        openNpcDialog(n);
    }
    const dx = player.pos.x - n.gx, dz = player.pos.z - n.gz;
    const d2 = dx * dx + dz * dz;
    if (d2 < 81) { // ~9 m — smoothly turn to face you
      const tgtYaw = Math.atan2(dx, dz);
      n.group.rotation.y = (typeof locoLerpYaw === 'function')
        ? locoLerpYaw(n.group.rotation.y, tgtYaw, animH, 6.5)
        : tgtYaw;
    }
    // greeter calls out once when the player is near
    if (n.greeter && !n.heyShown && d2 < 100) {
      n.heyShown = true;
      drawBubble(n.bubble, 'Hey!');
      n.bubbleT = 9999;
      n.bubble.visible = true;
    }
  }

  // interact prompt — nearest door or NPC under the crosshair within reach
  interactDoor = null; interactNpc = null;
  if (!player.dead && document.pointerLockElement === renderer.domElement) {
    camera.getWorldPosition(_sv);
    camera.getWorldDirection(_sd);
    _sr.set(_sv, _sd);
    _sr.far = 3.4;
    let bestD = null, bestN = null;
    for (const d of doors) {
      const hits = _sr.intersectObject(d.mesh, false);
      if (hits.length && (!bestD || hits[0].distance < bestD.distance)) {
        bestD = { door: d, distance: hits[0].distance };
      }
    }
    for (const n of npcs) {
      const hits = _sr.intersectObject(n.group, true); // whole rig — body is a pivot Group now
      if (hits.length && (!bestN || hits[0].distance < bestN.distance)) {
        bestN = { npc: n, distance: hits[0].distance };
      }
    }
    if (bestD && (!bestN || bestD.distance <= bestN.distance)) interactDoor = bestD.door;
    else if (bestN) interactNpc = bestN.npc;
  }
  const nlPrompt = typeof northLiaisonInteractPrompt === 'function' ? northLiaisonInteractPrompt() : null;
  const elPrompt = typeof ellisInteractPrompt === 'function' ? ellisInteractPrompt() : null;
  const efPrompt = typeof eastForestInteractPrompt === 'function' ? eastForestInteractPrompt() : null;
  uiSetInteract(interactDoor
    ? (interactDoor.open > 0.5 ? 'E — close door' : 'E — open door')
    : interactNpc ? 'E — talk' : (nlPrompt || elPrompt || efPrompt));
}

// ---------- world reset ----------
// ---------- static-merge pass ----------
// Downtown dressing is ~3k individual meshes — one draw call apiece and
// the dominant renderer cost. The persistent builders (street lamps,
// streetscape, downtown, alleys) never rebuild and their meshes never
// move, so bake them into per-cell × per-material merged meshes: the
// city drops to a few dozen draw calls. Anything animated, TK-able,
// interactive, or rebuilt by resetSettlement is excluded by ancestor.
function mergeSettlementStatics() {
  if (typeof scene === 'undefined' || !scene) return;
  scene.updateMatrixWorld(true);
  const excl = new Set();
  const excludeRoot = r => { if (r && r.traverse) r.traverse(o => excl.add(o)); };
  for (const h of houses) excludeRoot(h.group);
  for (const m of pathMeshes) excludeRoot(m);
  for (const n of npcs) excludeRoot(n.group);
  for (const s of strollers) excludeRoot(s.group);
  for (const d of doors) { excl.add(d.mesh); if (d.pivot) excludeRoot(d.pivot); }
  for (const l of tkLamps) for (const m of l.hitMeshes) excl.add(m);
  for (const f of rebelFires) if (f.flame) excl.add(f.flame);
  // parked cars — primitive placeholders carry settle-glass cabins that
  // must stay live until the GLB swap removes the whole group
  if (typeof cars !== 'undefined') for (const c of cars) excludeRoot(c.group);
  // GLB-swap hosts — their primitives must stay live meshes so the
  // async swap can hide them; baking them into the merge leaves ghosts
  if (typeof PH_MERGE_HOSTS !== 'undefined') for (const h of PH_MERGE_HOSTS) excludeRoot(h);

  const candidates = [];
  scene.traverse(o => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.visible) return;
    if (excl.has(o)) return;
    const m = o.material;
    if (Array.isArray(m) || !m || !m.userData || typeof m.userData.matKey !== 'string') return;
    if (m.userData.matKey.indexOf('settle') !== 0) return;
    const e = o.matrixWorld.elements;
    if (!isFinite(e[12]) || !isFinite(e[13]) || !isFinite(e[14])) return;
    candidates.push(o);
  });

  const buckets = new Map(); // cell|material|attrSig -> {mat, geos, cast, recv}
  for (const o of candidates) {
    const m = o.material, g = o.geometry;
    if (!g || g.morphAttributes && Object.keys(g.morphAttributes).length) continue;
    const sig = Object.keys(g.attributes).sort().join(',');
    const e = o.matrixWorld.elements;
    const key = Math.floor(e[12] / 200) + ',' + Math.floor(e[14] / 200) + '|' + m.uuid + '|' + sig;
    let b = buckets.get(key);
    if (!b) { b = { mat: m, geos: [], cast: false, recv: false }; buckets.set(key, b); }
    b.geos.push((g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(o.matrixWorld));
    b.cast = b.cast || o.castShadow;
    b.recv = b.recv || o.receiveShadow;
    o.parent.remove(o);
  }

  for (const b of buckets.values()) {
    const merged = mergeStaticGeos(b.geos);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = b.recv;
    mesh.matrixAutoUpdate = false;
    mesh.userData.mergedSettle = true;
    scene.add(mesh);
    for (const g of b.geos) g.dispose();
  }
}

// PH decor props land asynchronously (phDecorSwap) as compacted
// per-material meshes — hundreds of individual draws once the town is
// dressed. Once swaps settle, bake them into per-cell × per-material
// merged meshes like mergeSettlementStatics, but whitelisted to
// phCompacted groups only: enemies, vehicles, env sites and anything
// else unkeyed stays untouched. Debounced — every new swap reschedules.
let _unkeyedMergeTimer = 0;
function scheduleUnkeyedMerge() {
  clearTimeout(_unkeyedMergeTimer);
  _unkeyedMergeTimer = setTimeout(mergeUnkeyedStatics, 2500);
}
function mergeUnkeyedStatics() {
  if (typeof scene === 'undefined' || !scene) return;
  const _t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
  const candidates = [];
  scene.traverse(o => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.visible) return;
    if (o.userData && o.userData.unkeyedMerged) return;
    if (o.userData && Object.keys(o.userData).length) return; // env/prop/interact records stay live
    // whitelist: must sit under a phCompacted group (PH decor swap result)
    let p = o, ok = false;
    while (p) { if (p.userData && p.userData.phCompacted) { ok = true; break; } p = p.parent; }
    if (!ok) return;
    o.updateWorldMatrix(true, false);
    const e = o.matrixWorld.elements;
    if (!isFinite(e[12]) || !isFinite(e[13]) || !isFinite(e[14])) return;
    candidates.push(o);
  });
  if (!candidates.length) return;
  const buckets = new Map(); // cell|material|attrSig -> {mat, geos, cast, recv}
  for (const o of candidates) {
    const m = o.material, g = o.geometry;
    if (Array.isArray(m) || !m || !g || (g.morphAttributes && Object.keys(g.morphAttributes).length)) continue;
    const sig = Object.keys(g.attributes).sort().join(',');
    const e = o.matrixWorld.elements;
    const key = Math.floor(e[12] / 100) + ',' + Math.floor(e[14] / 100) + '|' + m.uuid + '|' + sig + '|' + (o.castShadow ? '1' : '0');
    let b = buckets.get(key);
    if (!b) { b = { mat: m, geos: [], cast: !!o.castShadow, recv: false }; buckets.set(key, b); }
    b.geos.push((g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(o.matrixWorld));
    b.recv = b.recv || o.receiveShadow;
    // compacted-group meshes own unique baked geometries — dispose or they
    // leak GPU buffers. Fallback (uncompacted) clones share the GLTF cache's
    // geometries and must NOT be disposed.
    if (o.parent.userData && o.parent.userData.phCompacted) o.geometry.dispose();
    o.parent.remove(o);
  }
  for (const b of buckets.values()) {
    const merged = mergeStaticGeos(b.geos);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = b.recv;
    mesh.matrixAutoUpdate = false;
    mesh.userData.unkeyedMerged = true;
    scene.add(mesh);
    for (const g of b.geos) g.dispose();
  }
  if (_t0 && typeof profAsyncRecord === 'function') {
    profAsyncRecord('mergeUnkeyedStatics', performance.now() - _t0, candidates.length + '->' + buckets.size);
  }
}

// Concat same-signature non-indexed geometries into one BufferGeometry.
function mergeStaticGeos(geos) {
  if (!geos.length) return null;
  const names = Object.keys(geos[0].attributes);
  for (const g of geos)
    for (const n of names)
      if (!g.attributes[n] || g.attributes[n].itemSize !== geos[0].attributes[n].itemSize) return null;
  let total = 0;
  for (const g of geos) total += g.attributes.position.count;
  const out = new THREE.BufferGeometry();
  for (const n of names) {
    const size = geos[0].attributes[n].itemSize;
    const arr = new Float32Array(total * size);
    let off = 0;
    for (const g of geos) { const a = g.attributes[n]; arr.set(a.array, off); off += a.array.length; }
    out.setAttribute(n, new THREE.BufferAttribute(arr, size));
  }
  out.computeBoundingSphere();
  return out;
}

function resetSettlement() {
  for (const h of houses) {
    for (const b of h.bodies) PHYS_WORLD.removeBody(b);
    for (const a of h.aabbs) {
      const i = STATIC_AABBS.indexOf(a);
      if (i >= 0) { STATIC_AABBS.splice(i, 1); noteStaticCollisionDirty(); }
    }
    scene.remove(h.group);
  }
  houses.length = 0;
  doors.length = 0;
  interactDoor = null;
  interactNpc = null;
  for (const n of npcs) { n.bubbleT = 0; n.bubble.visible = false; }
  uiSetInteract(null);
  for (const m of pathMeshes) { scene.remove(m); if (m.geometry) m.geometry.dispose(); }
  pathMeshes.length = 0;
  // scene-level merged decor bakes must die with the rebuilt town
  const deadMerged = [];
  scene.traverse(o => { if (o.userData && o.userData.unkeyedMerged) deadMerged.push(o); });
  for (const m of deadMerged) { scene.remove(m); if (m.geometry) m.geometry.dispose(); }
  if (typeof clearLamps === 'function') clearLamps(); // house/forge lamps die with their groups
  if (typeof resetCars === 'function') resetCars(); // parked-car TK bodies die with the town
  _pathsBuilt = false;
  if (typeof MASTER_PLANNER !== 'undefined') MASTER_PLANNER.resetPropLayer();
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  buildPath();
  buildTown(); // forest is restored by resetNature()'s initForest hook
}
