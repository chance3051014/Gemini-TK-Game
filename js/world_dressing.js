// ============================================================
// world_dressing.js — Modular post-layout World Dressing &
// Micro-Prop pass. Scans the generated city's sidewalk edges,
// curbs, building perimeters, road edges, and street furniture
// without modifying core city layout, building placement, or
// lighting/shadows.
//
// Performance (GTX 1050 Ti target):
//   • Identical micro-props are batched into 9 THREE.InstancedMeshes
//   • ZERO Cannon.js physics bodies are created on world load
//   • Fast 16 m spatial hash grid powers <0.05 ms TK raycasting
//   • On-demand TK activation scales the targeted instance to 0 and
//     spawns a single-collider Cannon.js body + mesh at its exact
//     world transform so it can be grabbed, pinned, shoved, or hurled.
// ============================================================

const MICRO_PROP_CELL = 16;
const MAX_ACTIVE_MICRO_PROPS = 64;

const microPropPools = {};        // type -> { mesh, geometry, material, spec, items:[] }
const microPropRecords = [];      // all interactive (tk:true) instanced micro-prop records
const microPropGrid = new Map();  // cellKey -> [microPropRec]
const activeMicroProps = [];      // on-demand spawned dynamic { mesh, body, ... }
const _mpDynMatCache = new Map(); // 'type:hex' -> MeshStandardMaterial
let _mpSeq = 0;
let _mpInitialized = false;

// Zero-allocation scratch helpers
const _mpMat4 = new THREE.Matrix4();
const _mpZeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
const _mpPos = new THREE.Vector3();
const _mpQuat = new THREE.Quaternion();
const _mpScale = new THREE.Vector3(1, 1, 1);
const _mpEuler = new THREE.Euler();
const _mpUp = new THREE.Vector3(0, 1, 0);
const _mpNorm = new THREE.Vector3();
const _mpTiltQ = new THREE.Quaternion();
const _mpColor = new THREE.Color();
const _mpProxyBody = {
  position: new THREE.Vector3(),
  quaternion: new THREE.Quaternion(),
};

// Micro-prop definitions: physical bounds, mass, TK interactivity, shadow flags
const MICRO_PROP_SPECS = {
  utility_box: {
    tk: true, shape: 'box', dims: [0.56, 0.78, 0.24], mass: 8.5,
    castShadow: true, receiveShadow: true, cap: 260, wallMounted: true,
    palette: [0x6e767e, 0x5c6670, 0x7a8078, 0x626a6e],
  },
  wall_vent: {
    tk: true, shape: 'box', dims: [0.72, 0.48, 0.18], mass: 6.0,
    castShadow: true, receiveShadow: true, cap: 260, wallMounted: true,
    palette: [0x7e848a, 0x6c7278, 0x8a9096],
  },
  weed_tuft: {
    tk: false, shape: 'box', dims: [0.42, 0.32, 0.42], mass: 0.2,
    castShadow: false, receiveShadow: true, cap: 520,
    palette: [0x587236, 0x4b652e, 0x677c3c, 0x5f7438],
  },
  grime_patch: {
    tk: false, shape: 'box', dims: [1.1, 0.02, 1.1], mass: 0.1,
    castShadow: false, receiveShadow: true, cap: 420,
    palette: [0x2a2926, 0x222325, 0x322e28, 0x26282a],
  },
  newspaper: {
    tk: true, shape: 'box', dims: [0.46, 0.04, 0.34], mass: 0.35,
    castShadow: false, receiveShadow: true, cap: 240,
    palette: [0xdcd6c8, 0xd4cec0, 0xe2dcd0],
  },
  soda_can: {
    tk: true, shape: 'cylinder', dims: [0.10, 0.17, 0.10], mass: 0.28,
    castShadow: false, receiveShadow: true, cap: 260,
    palette: [0xb83834, 0x2d62a4, 0x3b844e, 0xc89632, 0xb8bec6],
  },
  small_debris: {
    tk: true, shape: 'box', dims: [0.26, 0.12, 0.18], mass: 1.5,
    castShadow: false, receiveShadow: true, cap: 280,
    palette: [0x8b4c39, 0x7e7a72, 0x9b7e5c, 0x666460],
  },
  storm_drain: {
    tk: true, shape: 'box', dims: [0.78, 0.04, 0.44], mass: 10.5,
    castShadow: false, receiveShadow: true, cap: 200,
    palette: [0x3d4248, 0x34383e, 0x454a50],
  },
  manhole_cover: {
    tk: true, shape: 'cylinder', dims: [0.76, 0.036, 0.76], mass: 11.5,
    castShadow: false, receiveShadow: true, cap: 140,
    palette: [0x3b4046, 0x32363c, 0x44484e],
  },
};

// ============================================================
// Procedural Geometry Builders (lean, zero-404, centered origin)
// ============================================================

function _mpMergeGeos(list) {
  const parts = list.map(g => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  for (const p of parts) totalVerts += p.attributes.position.count;
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  let vOff = 0;
  for (const p of parts) {
    if (!p.attributes.normal) p.computeVertexNormals();
    const n = p.attributes.position.count;
    pos.set(p.attributes.position.array, vOff * 3);
    norm.set(p.attributes.normal.array, vOff * 3);
    if (p.attributes.uv) uv.set(p.attributes.uv.array, vOff * 2);
    vOff += n;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  for (const p of parts) p.dispose();
  return out;
}

function microPropGeometry(type) {
  switch (type) {
    case 'utility_box': {
      // Main cabinet + slightly raised front panel + top steel conduit pipe
      const body = new THREE.BoxGeometry(0.56, 0.74, 0.22);
      const door = new THREE.BoxGeometry(0.48, 0.64, 0.03);
      door.translate(0, 0, 0.115);
      const conduit = new THREE.CylinderGeometry(0.024, 0.024, 0.36, 6);
      conduit.translate(-0.14, 0.52, -0.02);
      const out = _mpMergeGeos([body, door, conduit]);
      out.translate(0, -0.04, 0);
      return out;
    }
    case 'wall_vent': {
      // Outer flange frame + recessed louvered duct box
      const frame = new THREE.BoxGeometry(0.72, 0.48, 0.06);
      frame.translate(0, 0, -0.06);
      const hood = new THREE.BoxGeometry(0.64, 0.40, 0.14);
      hood.translate(0, 0, 0.02);
      return _mpMergeGeos([frame, hood]);
    }
    case 'weed_tuft': {
      // 3-plane 60-degree star anchored at bottom y = -0.01 (tucks cleanly into cracks)
      const planes = [];
      for (let i = 0; i < 3; i++) {
        const p = new THREE.PlaneGeometry(0.42, 0.32);
        p.translate(0, 0.15, 0);
        p.rotateY((i * Math.PI) / 3);
        planes.push(p);
      }
      return _mpMergeGeos(planes);
    }
    case 'grime_patch': {
      const g = new THREE.PlaneGeometry(1.0, 1.0);
      g.rotateX(-Math.PI / 2);
      return g;
    }
    case 'newspaper': {
      // Folded broadsheet with subtle ridge crease & lifted corner
      const g = new THREE.PlaneGeometry(0.46, 0.34, 3, 2);
      g.rotateX(-Math.PI / 2);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), z = pos.getZ(i);
        const crease = Math.exp(-Math.pow(x / 0.06, 2)) * 0.018;
        const curl = (x > 0.15 && z > 0.08) ? 0.022 : 0;
        pos.setY(i, crease + curl - 0.008);
      }
      g.computeVertexNormals();
      return g;
    }
    case 'soda_can': {
      const g = new THREE.CylinderGeometry(0.048, 0.049, 0.165, 8);
      return g;
    }
    case 'small_debris': {
      const g = new THREE.BoxGeometry(0.26, 0.12, 0.18, 2, 1, 1);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const j = Math.sin(x * 37 + y * 53 + z * 29) * 0.014;
        pos.setXYZ(i, x + j, y + j * 0.4, z - j * 0.7);
      }
      g.computeVertexNormals();
      return g;
    }
    case 'storm_drain': {
      const g = new THREE.BoxGeometry(0.78, 0.036, 0.44);
      return g;
    }
    case 'manhole_cover': {
      const g = new THREE.CylinderGeometry(0.38, 0.39, 0.034, 14);
      return g;
    }
  }
  return new THREE.BoxGeometry(0.3, 0.3, 0.3);
}

// ============================================================
// Procedural Canvas2D PBR Textures & Sobel Normal Maps
// ============================================================

function _mpCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function _mpNormalFromHeight(heightCanvas, strength = 2.6) {
  const w = heightCanvas.width, h = heightCanvas.height;
  const ctx = heightCanvas.getContext('2d');
  const src = ctx.getImageData(0, 0, w, h).data;
  const out = _mpCanvas(w, h);
  const octx = out.getContext('2d');
  const dst = octx.createImageData(w, h);
  const dd = dst.data;
  const lum = (x, y) => {
    const cx = Math.max(0, Math.min(w - 1, x));
    const cy = Math.max(0, Math.min(h - 1, y));
    return src[(cy * w + cx) * 4] / 255;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (lum(x + 1, y) - lum(x - 1, y)) * strength;
      const dy = (lum(x, y + 1) - lum(x, y - 1)) * strength;
      let nx = -dx, ny = -dy, nz = 1;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv; ny *= inv; nz *= inv;
      const k = (y * w + x) * 4;
      dd[k]     = Math.round((nx * 0.5 + 0.5) * 255);
      dd[k + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      dd[k + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      dd[k + 3] = 255;
    }
  }
  octx.putImageData(dst, 0, 0);
  const tex = new THREE.CanvasTexture(out);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function _mpConfigureColorTex(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.encoding = THREE.sRGBEncoding;
  if (typeof renderer !== 'undefined' && renderer && renderer.capabilities) {
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  }
  return tex;
}

function microPropMaterial(type) {
  switch (type) {
    case 'utility_box': {
      const c = _mpCanvas(256, 256);
      const g = c.getContext('2d');
      g.fillStyle = '#aeb4ba';
      g.fillRect(0, 0, 256, 256);
      // Subtle painted steel grain
      for (let i = 0; i < 600; i++) {
        const x = (i * 73) % 256, y = (i * 137) % 256;
        g.fillStyle = (i & 1) ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)';
        g.fillRect(x, y, 4, 2);
      }
      // Door seam & recessed handle
      g.strokeStyle = '#484e54';
      g.lineWidth = 4;
      g.strokeRect(18, 18, 220, 220);
      g.fillStyle = '#383e44';
      g.fillRect(198, 114, 14, 34);
      // Upper louver slots
      g.fillStyle = '#2e3338';
      for (let y = 38; y <= 78; y += 10) g.fillRect(42, y, 172, 4);
      // Small muted high-voltage warning diamond
      g.fillStyle = '#c89e32';
      g.beginPath();
      g.moveTo(128, 114); g.lineTo(150, 136); g.lineTo(128, 158); g.lineTo(106, 136);
      g.closePath(); g.fill();
      g.strokeStyle = '#222428'; g.lineWidth = 2; g.stroke();
      // Subtle lower grime streak
      const grad = g.createLinearGradient(0, 180, 0, 256);
      grad.addColorStop(0, 'rgba(30,28,24,0)');
      grad.addColorStop(1, 'rgba(30,28,24,0.22)');
      g.fillStyle = grad; g.fillRect(0, 180, 256, 76);

      const map = _mpConfigureColorTex(c);
      const normalMap = _mpNormalFromHeight(c, 2.2);
      return new THREE.MeshStandardMaterial({
        color: 0xffffff, map, normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.58, metalness: 0.42,
      });
    }
    case 'wall_vent': {
      const c = _mpCanvas(256, 256);
      const g = c.getContext('2d');
      g.fillStyle = '#b4bac0';
      g.fillRect(0, 0, 256, 256);
      // Outer steel frame
      g.strokeStyle = '#5c6268';
      g.lineWidth = 14;
      g.strokeRect(8, 8, 240, 240);
      // Horizontal dark louver gaps with bright lower edges
      for (let y = 32; y < 224; y += 18) {
        g.fillStyle = '#1e2226';
        g.fillRect(22, y, 212, 9);
        g.fillStyle = '#d0d6dc';
        g.fillRect(22, y + 9, 212, 5);
      }
      // Corner bolts
      g.fillStyle = '#383e44';
      for (const [bx, by] of [[14, 14], [242, 14], [14, 242], [242, 242]]) {
        g.beginPath(); g.arc(bx, by, 4, 0, Math.PI * 2); g.fill();
      }
      const map = _mpConfigureColorTex(c);
      const normalMap = _mpNormalFromHeight(c, 3.0);
      return new THREE.MeshStandardMaterial({
        color: 0xffffff, map, normalMap,
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughness: 0.48, metalness: 0.62,
      });
    }
    case 'weed_tuft': {
      const c = _mpCanvas(256, 256);
      const g = c.getContext('2d');
      g.clearRect(0, 0, 256, 256);
      // Crisp urban grass blades & small dandelion stems rising from center base
      const rng = makeRng(44109);
      for (let i = 0; i < 24; i++) {
        const bx = 128 + (rng() - 0.5) * 86;
        const h = 95 + rng() * 135;
        const lean = (bx - 128) * (0.65 + rng() * 0.55) + (rng() - 0.5) * 35;
        const w = 5 + rng() * 6;
        const shade = Math.floor(148 + rng() * 68);
        g.fillStyle = `rgb(${Math.round(shade * 0.72)}, ${shade}, ${Math.round(shade * 0.45)})`;
        g.beginPath();
        g.moveTo(bx - w * 0.5, 256);
        g.quadraticCurveTo(bx + lean * 0.45 - w * 0.25, 256 - h * 0.55, bx + lean, 256 - h);
        g.quadraticCurveTo(bx + lean * 0.45 + w * 0.35, 256 - h * 0.55, bx + w * 0.5, 256);
        g.closePath();
        g.fill();
      }
      // Bleed RGB into transparent pixels so mipmaps never get dark alpha fringes
      const img = g.getImageData(0, 0, 256, 256);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 10) { d[i] = 112; d[i + 1] = 152; d[i + 2] = 74; }
      }
      g.putImageData(img, 0, 0);
      const map = _mpConfigureColorTex(c);
      return new THREE.MeshStandardMaterial({
        color: 0xffffff, map, alphaTest: 0.45,
        side: THREE.DoubleSide, roughness: 0.88, metalness: 0.0,
      });
    }
    case 'grime_patch': {
      const c = _mpCanvas(256, 256);
      const g = c.getContext('2d');
      g.clearRect(0, 0, 256, 256);
      const rng = makeRng(88213);
      // Soft organic overlapping dark silt/oil/damp stain blotches
      for (let i = 0; i < 16; i++) {
        const cx = 128 + (rng() - 0.5) * 96;
        const cy = 128 + (rng() - 0.5) * 96;
        const r = 34 + rng() * 58;
        const grad = g.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
        grad.addColorStop(0, 'rgba(34,30,26,0.52)');
        grad.addColorStop(0.55, 'rgba(38,34,29,0.22)');
        grad.addColorStop(1, 'rgba(38,34,29,0)');
        g.fillStyle = grad;
        g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
      }
      const map = _mpConfigureColorTex(c);
      return new THREE.MeshLambertMaterial({
        color: 0xffffff, map, transparent: true, opacity: 0.72,
        depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      });
    }
    case 'newspaper': {
      const c = _mpCanvas(256, 256);
      const g = c.getContext('2d');
      g.fillStyle = '#e8e2d2';
      g.fillRect(0, 0, 256, 256);
      // Masthead & headline bars
      g.fillStyle = '#25262a';
      g.fillRect(16, 16, 224, 24);
      g.fillStyle = '#4a4c50';
      g.fillRect(16, 48, 150, 12);
      // Grayscale photo box
      g.fillStyle = '#7c7e82';
      g.fillRect(142, 70, 98, 72);
      // Text columns
      g.fillStyle = '#5a5c60';
      for (let y = 72; y < 236; y += 9) {
        g.fillRect(16, y, 54, 4);
        g.fillRect(78, y, 54, 4);
        if (y > 152) g.fillRect(142, y, 98, 4);
      }
      // Subtle center crease shadow
      const cg = g.createLinearGradient(118, 0, 138, 0);
      cg.addColorStop(0, 'rgba(0,0,0,0)');
      cg.addColorStop(0.5, 'rgba(0,0,0,0.14)');
      cg.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = cg; g.fillRect(118, 0, 20, 256);
      const map = _mpConfigureColorTex(c);
      return new THREE.MeshStandardMaterial({
        color: 0xffffff, map, side: THREE.DoubleSide,
        roughness: 0.92, metalness: 0.0,
      });
    }
    case 'soda_can': {
      const c = _mpCanvas(128, 128);
      const g = c.getContext('2d');
      g.fillStyle = '#dcdcdc';
      g.fillRect(0, 0, 128, 128);
      // Metallic silver top & bottom rims
      g.fillStyle = '#c8ced4';
      g.fillRect(0, 0, 128, 18);
      g.fillRect(0, 110, 128, 18);
      // Crisp white label stripe across mid-band (tinted by per-instance color)
      g.fillStyle = '#f2f2f0';
      g.fillRect(0, 50, 128, 22);
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(0, 46, 128, 4);
      g.fillRect(0, 72, 128, 4);
      const map = _mpConfigureColorTex(c);
      return new THREE.MeshStandardMaterial({
        color: 0xffffff, map, roughness: 0.34, metalness: 0.68,
      });
    }
    case 'small_debris': {
      return typeof surfMat === 'function'
        ? surfMat(0xffffff, 'rock', 0.90, 0.02)
        : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.90, metalness: 0.02 });
    }
    case 'storm_drain': {
      const c = _mpCanvas(256, 256);
      const g = c.getContext('2d');
      g.fillStyle = '#7e848a';
      g.fillRect(0, 0, 256, 256);
      g.strokeStyle = '#484d54';
      g.lineWidth = 18;
      g.strokeRect(9, 9, 238, 238);
      // Parallel cast-iron gutter drainage slots
      g.fillStyle = '#141618';
      for (let x = 28; x < 228; x += 22) {
        g.fillRect(x, 26, 11, 92);
        g.fillRect(x, 138, 11, 92);
      }
      const map = _mpConfigureColorTex(c);
      const normalMap = _mpNormalFromHeight(c, 3.2);
      return new THREE.MeshStandardMaterial({
        color: 0xffffff, map, normalMap,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughness: 0.62, metalness: 0.65,
      });
    }
    case 'manhole_cover': {
      const c = _mpCanvas(256, 256);
      const g = c.getContext('2d');
      g.fillStyle = '#787e84';
      g.fillRect(0, 0, 256, 256);
      // Concentric cast-iron rings + radial ribs
      g.strokeStyle = '#383d42';
      for (const [r, lw] of [[116, 12], [86, 6], [52, 6], [22, 6]]) {
        g.lineWidth = lw;
        g.beginPath(); g.arc(128, 128, r, 0, Math.PI * 2); g.stroke();
      }
      g.lineWidth = 5;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        g.beginPath();
        g.moveTo(128 + Math.cos(a) * 24, 128 + Math.sin(a) * 24);
        g.lineTo(128 + Math.cos(a) * 112, 128 + Math.sin(a) * 112);
        g.stroke();
      }
      // Pick-holes
      g.fillStyle = '#16181c';
      g.fillRect(122, 42, 12, 10);
      g.fillRect(122, 204, 12, 10);
      const map = _mpConfigureColorTex(c);
      const normalMap = _mpNormalFromHeight(c, 3.0);
      return new THREE.MeshStandardMaterial({
        color: 0xffffff, map, normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughness: 0.58, metalness: 0.68,
      });
    }
  }
  return new THREE.MeshStandardMaterial({ color: 0x888888, roughness: 0.8, metalness: 0.1 });
}

// ============================================================
// Surface Snapping & Spatial Helpers
// ============================================================

function _mpCellKey(cx, cz) {
  return (cx + 1024) * 4096 + (cz + 1024);
}

function _mpGridInsert(rec) {
  const cx = Math.floor(rec.x / MICRO_PROP_CELL);
  const cz = Math.floor(rec.z / MICRO_PROP_CELL);
  const k = _mpCellKey(cx, cz);
  let bucket = microPropGrid.get(k);
  if (!bucket) { bucket = []; microPropGrid.set(k, bucket); }
  bucket.push(rec);
}

function _mpGroundY(x, z) {
  const base = typeof heightAt === 'function' ? heightAt(x, z) : 0;
  const lift = typeof sidewalkLiftAt === 'function' ? sidewalkLiftAt(x, z) : 0;
  return base + lift;
}

function _mpRoadY(x, z, uFromCenter) {
  const base = typeof heightAt === 'function' ? heightAt(x, z) : 0;
  const edgeY = typeof ROAD_EDGE_Y !== 'undefined' ? ROAD_EDGE_Y : 0.024;
  const crownY = typeof ROAD_CROWN_Y !== 'undefined' ? ROAD_CROWN_Y : 0.042;
  const u = Math.min(1, Math.max(0, uFromCenter || 0));
  return base + edgeY + (crownY - edgeY) * (1 - u * u);
}

// Align an object's +Y axis to the exact local terrain slope + yaw
function _mpSlopeQuat(x, z, yaw, outQ) {
  outQ.setFromAxisAngle(_mpUp, yaw);
  if (typeof heightGrad === 'function') {
    const gr = heightGrad(x, z);
    _mpNorm.set(-gr.x, 1, -gr.z).normalize();
    _mpTiltQ.setFromUnitVectors(_mpUp, _mpNorm);
    outQ.premultiply(_mpTiltQ);
  }
  return outQ;
}

function _mpInIntersection(x, z, pad) {
  if (typeof roadIntersections === 'undefined') return false;
  for (let i = 0; i < roadIntersections.length; i++) {
    const ix = roadIntersections[i];
    if (Math.abs(x - ix.cx) <= ix.hx + pad && Math.abs(z - ix.cz) <= ix.hz + pad) return true;
  }
  return false;
}

function _mpInsideBuildingFootprint(x, z, pad) {
  if (typeof MASTER_PLANNER !== 'undefined') {
    return MASTER_PLANNER.isInsideBuildingOBB(x, z, pad || 0);
  }
  if (typeof BUILDINGS === 'undefined') return false;
  for (let i = 0; i < BUILDINGS.length; i++) {
    const b = BUILDINGS[i];
    if (b.style !== 'city') continue;
    const hx = b.w * 0.5 + pad, hz = b.d * 0.5 + pad;
    if (Math.abs(x - b.x) < hx && Math.abs(z - b.z) < hz) return true;
  }
  return false;
}

function _mpNearExistingManhole(x, z) {
  // Stay clear of centerline manholes placed by settlement.js buildRoadMarkings()
  const existing = [
    [200, 535], [200, 585], [200, 630], [150, 500], [252, 500],
    [520, 430], [520, 645], [580, 500], [360, 500],
  ];
  for (let i = 0; i < existing.length; i++) {
    const dx = x - existing[i][0], dz = z - existing[i][1];
    if (dx * dx + dz * dz < 36) return true;
  }
  return false;
}

// ============================================================
// Instance Registration & InstancedMesh Finalization
// ============================================================

function _mpEnsurePool(type) {
  if (microPropPools[type]) return microPropPools[type];
  const spec = MICRO_PROP_SPECS[type];
  const geo = microPropGeometry(type);
  const mat = microPropMaterial(type);
  const mesh = new THREE.InstancedMesh(geo, mat, spec.cap);
  mesh.name = 'microProp_' + type;
  mesh.castShadow = !!spec.castShadow;
  mesh.receiveShadow = !!spec.receiveShadow;
  mesh.count = 0;
  mesh.userData.isMicroProp = true;
  mesh.userData.microPropType = type;
  const pool = {
    type, spec, mesh, geometry: geo, material: mat,
    items: [],
    minX: Infinity, minY: Infinity, minZ: Infinity,
    maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity,
  };
  microPropPools[type] = pool;
  if (typeof scene !== 'undefined' && scene) scene.add(mesh);
  return pool;
}

function _mpPlace(type, x, y, z, quat, sx, sy, sz, colorHex, normVec) {
  const pool = _mpEnsurePool(type);
  const spec = pool.spec;
  if (pool.items.length >= spec.cap) return null;
  if (!isFinite(x + y + z + sx + sy + sz)) return null;

  const slot = pool.items.length;
  _mpPos.set(x, y, z);
  _mpScale.set(sx, sy, sz);
  _mpMat4.compose(_mpPos, quat, _mpScale);
  pool.mesh.setMatrixAt(slot, _mpMat4);
  const hex = colorHex != null ? colorHex : spec.palette[0];
  pool.mesh.setColorAt(slot, _mpColor.setHex(hex));
  pool.mesh.count = slot + 1;

  if (x < pool.minX) pool.minX = x; if (x > pool.maxX) pool.maxX = x;
  if (y < pool.minY) pool.minY = y; if (y > pool.maxY) pool.maxY = y;
  if (z < pool.minZ) pool.minZ = z; if (z > pool.maxZ) pool.maxZ = z;

  const dims = [spec.dims[0] * sx, spec.dims[1] * sy, spec.dims[2] * sz];
  const halfExtents = [dims[0] * 0.5, dims[1] * 0.5, dims[2] * 0.5];
  const radius = Math.hypot(halfExtents[0], halfExtents[1], halfExtents[2]);
  const rec = {
    id: ++_mpSeq,
    type, slot, pool,
    x, y, z,
    qx: quat.x, qy: quat.y, qz: quat.z, qw: quat.w,
    sx, sy, sz,
    nx: normVec ? normVec.x : 0,
    ny: normVec ? normVec.y : 1,
    nz: normVec ? normVec.z : 0,
    colorHex: hex,
    mass: spec.mass * Math.max(0.5, sx * sy * sz),
    dims, halfExtents, radius,
    support: halfExtents[1],
    tk: !!spec.tk,
    activated: false,
  };
  pool.items.push(rec);
  if (spec.tk) {
    microPropRecords.push(rec);
    _mpGridInsert(rec);
  }
  return rec;
}

function _mpFinalizePools() {
  for (const type in microPropPools) {
    const p = microPropPools[type];
    p.mesh.instanceMatrix.needsUpdate = true;
    if (p.mesh.instanceColor) p.mesh.instanceColor.needsUpdate = true;
    if (p.items.length > 0 && isFinite(p.minX)) {
      // Exact world-covering bounding sphere so instances frustum-cull cleanly outside the city
      const cx = (p.minX + p.maxX) * 0.5;
      const cy = (p.minY + p.maxY) * 0.5;
      const cz = (p.minZ + p.maxZ) * 0.5;
      const r = Math.hypot(p.maxX - cx, p.maxY - cy, p.maxZ - cz) + 2.0;
      p.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), r);
      p.mesh.frustumCulled = true;
    } else {
      p.mesh.visible = false;
    }
  }
}

// ============================================================
// Contextual Placement Passes (runs AFTER initSettlement())
// ============================================================

// 1. Building Perimeters: utility boxes, wall vents, foundation weeds & grime
function _dressBuildingPerimeters(rng) {
  if (typeof BUILDINGS === 'undefined') return;
  const sfLookup = new Map();
  if (typeof storefrontRecords !== 'undefined') {
    for (const sf of storefrontRecords) {
      let set = sfLookup.get(sf.building);
      if (!set) { set = new Set(); sfLookup.set(sf.building, set); }
      set.add(sf.faceKey);
    }
  }

  const q = new THREE.Quaternion();
  const nVec = new THREE.Vector3();
  const facesDef = [
    { key: 'px', axis: 'x', sign:  1, nx:  1, nz:  0, ry:  Math.PI / 2 },
    { key: 'nx', axis: 'x', sign: -1, nx: -1, nz:  0, ry: -Math.PI / 2 },
    { key: 'pz', axis: 'z', sign:  1, nx:  0, nz:  1, ry:  0 },
    { key: 'nz', axis: 'z', sign: -1, nx:  0, nz: -1, ry:  Math.PI },
  ];

  for (let bi = 0; bi < BUILDINGS.length; bi++) {
    const b = BUILDINGS[bi];
    if (b.style !== 'city') continue;
    // Focus dense dressing on downtown + urban districts; skip very sparse far outskirts if pools fill
    const sfFaces = sfLookup.get(b);
    const streetFaces = typeof buildingStreetFaces === 'function' ? buildingStreetFaces(b) : null;
    const isCore = b.x >= 80 && b.x <= 640 && b.z >= 350 && b.z <= 820;
    if (!isCore) continue;

    const hx = b.w * 0.5, hz = b.d * 0.5;

    for (const f of facesDef) {
      const span = f.axis === 'x' ? b.d : b.w;
      if (span < 6) continue;
      const hasStorefront = !!(sfFaces && sfFaces.has(f.key));
      const isStreetPrimary = !!(streetFaces && streetFaces.primary &&
        streetFaces.primary.axis === f.axis && streetFaces.primary.sign === f.sign);

      // Helper to evaluate a point at offset `along` along the wall face, protruding by `outDist`
      const wallPoint = (along, outDist) => {
        if (f.axis === 'x') {
          return { x: b.x + f.sign * (hx + outDist), z: b.z + along };
        }
        return { x: b.x + along, z: b.z + f.sign * (hz + outDist) };
      };

      // Reject faces pressed tightly (< 1.5 m) against another building
      const probe = wallPoint(0, 1.4);
      if (_mpInsideBuildingFootprint(probe.x, probe.z, 0.2)) continue;

      nVec.set(f.nx, 0, f.nz);
      q.setFromAxisAngle(_mpUp, f.ry);

      // Utility box: side/rear walls or outer masonry pier flanking a storefront
      if ((!hasStorefront && rng() < 0.52) || (hasStorefront && span >= 14 && rng() < 0.35)) {
        const margin = Math.max(1.4, span * 0.5 - 1.4);
        const along = hasStorefront
          ? (rng() < 0.5 ? -margin : margin)
          : (rng() - 0.5) * (span - 3.2);
        const outD = MICRO_PROP_SPECS.utility_box.dims[2] * 0.5 - 0.008;
        const pt = wallPoint(along, outD);
        const groundPt = wallPoint(along, 0.35);
        const gy = _mpGroundY(groundPt.x, groundPt.z);
        const mountY = gy + 1.38 + rng() * 0.28;
        if (mountY + 0.5 < gy + b.h - 0.8 && !_mpInsideBuildingFootprint(groundPt.x, groundPt.z, 0.05)) {
          const sc = 0.92 + rng() * 0.16;
          const pal = MICRO_PROP_SPECS.utility_box.palette;
          _mpPlace('utility_box', pt.x, mountY, pt.z, q, sc, sc, sc, pal[Math.floor(rng() * pal.length)], nVec);

          // Subtle grime/moisture patch beneath mounted utility box
          const gPt = wallPoint(along, 0.42);
          const gY = _mpGroundY(gPt.x, gPt.z) + 0.012;
          const gQ = _mpSlopeQuat(gPt.x, gPt.z, rng() * Math.PI * 2, new THREE.Quaternion());
          const gpPal = MICRO_PROP_SPECS.grime_patch.palette;
          _mpPlace('grime_patch', gPt.x, gY, gPt.z, gQ, 0.85 + rng() * 0.4, 1, 0.75 + rng() * 0.35, gpPal[Math.floor(rng() * gpPal.length)]);
        }
      }

      // Wall vents: 1–2 per non-storefront face (alley/side exhaust louvers)
      if (!hasStorefront && rng() < 0.65) {
        const count = span > 16 ? 2 : 1;
        for (let vi = 0; vi < count; vi++) {
          const along = count === 2
            ? (vi === 0 ? -span * 0.24 : span * 0.24) + (rng() - 0.5) * 1.4
            : (rng() - 0.5) * (span - 3.6);
          const outD = MICRO_PROP_SPECS.wall_vent.dims[2] * 0.5 - 0.008;
          const pt = wallPoint(along, outD);
          const groundPt = wallPoint(along, 0.35);
          const gy = _mpGroundY(groundPt.x, groundPt.z);
          const lowVent = rng() < 0.55;
          const mountY = gy + (lowVent ? (0.62 + rng() * 0.28) : (2.35 + rng() * 0.55));
          if (mountY + 0.35 < gy + b.h - 0.8 && !_mpInsideBuildingFootprint(groundPt.x, groundPt.z, 0.05)) {
            const sc = 0.90 + rng() * 0.22;
            const pal = MICRO_PROP_SPECS.wall_vent.palette;
            _mpPlace('wall_vent', pt.x, mountY, pt.z, q, sc, sc, sc, pal[Math.floor(rng() * pal.length)], nVec);
          }
        }
      }

      // Foundation weeds & small debris tucked cleanly against building base seams
      if (!isStreetPrimary || rng() < 0.45) {
        const nWeeds = 1 + Math.floor(rng() * 2);
        for (let wi = 0; wi < nWeeds; wi++) {
          const along = (rng() - 0.5) * (span - 1.6);
          const pt = wallPoint(along, 0.22 + rng() * 0.16);
          if (_mpInsideBuildingFootprint(pt.x, pt.z, 0.05)) continue;
          const gy = _mpGroundY(pt.x, pt.z);
          const wQ = new THREE.Quaternion().setFromAxisAngle(_mpUp, rng() * Math.PI * 2);
          const s = 0.65 + rng() * 0.55;
          const pal = MICRO_PROP_SPECS.weed_tuft.palette;
          _mpPlace('weed_tuft', pt.x, gy, pt.z, wQ, s, s * (0.85 + rng() * 0.35), s, pal[Math.floor(rng() * pal.length)]);
        }
      }
    }
  }
}

// 2. Sidewalk Edges, Curbs & Road Gutters: storm drains, manhole covers, weeds, grime
function _dressRoadsAndCurbs(rng) {
  if (typeof SETTLEMENT === 'undefined' || !SETTLEMENT.paths) return;
  const rawRoads = SETTLEMENT.paths.filter(p => p.road && !p.spur);
  const curbW = typeof CURB_W !== 'undefined' ? CURB_W : 0.24;
  const walkW = typeof WALK_W !== 'undefined' ? WALK_W : 2.55;
  const walkTopY = typeof WALK_TOP_Y !== 'undefined' ? WALK_TOP_Y : 0.186;

  for (const r of rawRoads) {
    const x0 = r.x0 !== undefined ? r.x0 : r.x;
    const x1 = r.x1 !== undefined ? r.x1 : r.x;
    const z0 = r.z0, z1 = r.z1;
    const isNS = Math.abs(z1 - z0) >= Math.abs(x1 - x0);
    const hw = (r.w + 2.4) * 0.5;
    const a0 = isNS ? Math.min(z0, z1) : Math.min(x0, x1);
    const a1 = isNS ? Math.max(z0, z1) : Math.max(x0, x1);
    const baseCoord = isNS ? (x0 + x1) * 0.5 : (z0 + z1) * 0.5;

    // 2a. Storm drains along both road gutters (snapped flush against curb face)
    for (let pos = a0 + 14; pos < a1 - 14; pos += 24) {
      for (const side of [-1, 1]) {
        if (rng() > 0.62) continue;
        const pOff = pos + (rng() - 0.5) * 4.5;
        const gutterOff = hw - 0.26;
        const wx = isNS ? baseCoord + side * gutterOff : pOff;
        const wz = isNS ? pOff : baseCoord + side * gutterOff;
        if (_mpInIntersection(wx, wz, 5.2)) continue;
        if (_mpInsideBuildingFootprint(wx, wz, 0.4)) continue;

        const u = gutterOff / hw;
        const ry = isNS ? Math.PI / 2 : 0; // long edge (0.78m) runs parallel to curb
        const gy = _mpRoadY(wx, wz, u) + MICRO_PROP_SPECS.storm_drain.dims[1] * 0.5 - 0.004;
        const q = _mpSlopeQuat(wx, wz, ry, new THREE.Quaternion());
        const pal = MICRO_PROP_SPECS.storm_drain.palette;
        _mpPlace('storm_drain', wx, gy, wz, q, 1, 1, 1, pal[Math.floor(rng() * pal.length)]);

        // Subtle silt/grime halo right around storm drain grate
        const gQ = _mpSlopeQuat(wx, wz, rng() * Math.PI * 2, new THREE.Quaternion());
        const gPal = MICRO_PROP_SPECS.grime_patch.palette;
        _mpPlace('grime_patch', wx, _mpRoadY(wx, wz, u) + 0.009, wz, gQ, 1.25, 1, 0.95, gPal[Math.floor(rng() * gPal.length)]);
      }
    }

    // 2b. Road-edge manhole covers (seated cleanly in right-hand shoulder/edge lanes)
    for (let pos = a0 + 22; pos < a1 - 22; pos += 34) {
      if (rng() > 0.58) continue;
      const side = rng() < 0.5 ? -1 : 1;
      const pOff = pos + (rng() - 0.5) * 6;
      const laneOff = Math.max(0.8, hw - 1.25);
      const wx = isNS ? baseCoord + side * laneOff : pOff;
      const wz = isNS ? pOff : baseCoord + side * laneOff;
      if (_mpInIntersection(wx, wz, 5.5) || _mpNearExistingManhole(wx, wz)) continue;
      if (_mpInsideBuildingFootprint(wx, wz, 0.5)) continue;

      const u = laneOff / hw;
      const gy = _mpRoadY(wx, wz, u) + MICRO_PROP_SPECS.manhole_cover.dims[1] * 0.5 - 0.003;
      const q = _mpSlopeQuat(wx, wz, rng() * Math.PI * 2, new THREE.Quaternion());
      const pal = MICRO_PROP_SPECS.manhole_cover.palette;
      _mpPlace('manhole_cover', wx, gy, wz, q, 1, 1, 1, pal[Math.floor(rng() * pal.length)]);
    }

    // 2c. Curb-seam weeds, sidewalk-crack tufts, and gutter grime along sidewalk edges
    for (let pos = a0 + 7; pos < a1 - 7; pos += 11) {
      for (const side of [-1, 1]) {
        const pOff = pos + (rng() - 0.5) * 3.8;
        const curbSeamOff = hw + curbW + 0.06; // seam between curb stone & concrete flag
        const outerEdgeOff = hw + curbW + walkW - 0.08;
        const useOuter = rng() < 0.45;
        const off = useOuter ? outerEdgeOff : curbSeamOff;
        const wx = isNS ? baseCoord + side * off : pOff;
        const wz = isNS ? pOff : baseCoord + side * off;
        if (_mpInIntersection(wx, wz, 3.6)) continue;
        if (_mpInsideBuildingFootprint(wx, wz, 0.25)) continue;

        const baseH = typeof heightAt === 'function' ? heightAt(wx, wz) : 0;
        const lift = typeof sidewalkLiftAt === 'function' ? sidewalkLiftAt(wx, wz) : 0;
        const sy = baseH + (lift > 0 ? lift : walkTopY);

        if (rng() < 0.52) {
          const wQ = new THREE.Quaternion().setFromAxisAngle(_mpUp, rng() * Math.PI * 2);
          const sc = 0.55 + rng() * 0.55;
          const pal = MICRO_PROP_SPECS.weed_tuft.palette;
          _mpPlace('weed_tuft', wx, sy, wz, wQ, sc, sc * (0.75 + rng() * 0.4), sc, pal[Math.floor(rng() * pal.length)]);
        }

        if (rng() < 0.34) {
          // Grime streak tucked in road gutter right below the curb lip
          const gutOff = hw - 0.32;
          const gx = isNS ? baseCoord + side * gutOff : pOff;
          const gz = isNS ? pOff : baseCoord + side * gutOff;
          const gY = _mpRoadY(gx, gz, gutOff / hw) + 0.009;
          const gQ = _mpSlopeQuat(gx, gz, (isNS ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.3, new THREE.Quaternion());
          const gPal = MICRO_PROP_SPECS.grime_patch.palette;
          _mpPlace('grime_patch', gx, gY, gz, gQ, 0.65 + rng() * 0.45, 1, 1.3 + rng() * 0.9, gPal[Math.floor(rng() * gPal.length)]);
        }

        // Occasional wind-blown newspaper or crushed can caught against the curb lip
        if (rng() < 0.14) {
          const gutOff = hw - 0.22;
          const lx = isNS ? baseCoord + side * gutOff : pOff + (rng() - 0.5) * 1.4;
          const lz = isNS ? pOff + (rng() - 0.5) * 1.4 : baseCoord + side * gutOff;
          if (!_mpInIntersection(lx, lz, 4.5)) {
            if (rng() < 0.55) {
              const ny = _mpRoadY(lx, lz, gutOff / hw) + 0.016;
              const nQ = _mpSlopeQuat(lx, lz, rng() * Math.PI * 2, new THREE.Quaternion());
              const nPal = MICRO_PROP_SPECS.newspaper.palette;
              _mpPlace('newspaper', lx, ny, lz, nQ, 0.9 + rng() * 0.2, 1, 0.9 + rng() * 0.2, nPal[Math.floor(rng() * nPal.length)]);
            } else {
              const cy = _mpRoadY(lx, lz, gutOff / hw) + MICRO_PROP_SPECS.soda_can.dims[0] * 0.5;
              const cQ = new THREE.Quaternion().setFromEuler(_mpEuler.set(Math.PI / 2, rng() * Math.PI * 2, 0));
              const cPal = MICRO_PROP_SPECS.soda_can.palette;
              _mpPlace('soda_can', lx, cy, lz, cQ, 1, 1, 1, cPal[Math.floor(rng() * cPal.length)]);
            }
          }
        }
      }
    }
  }
}

// 3. Street Furniture Anchors (benches, trash cans, lampposts, hydrants, dumpsters, news boxes)
function _dressStreetFurniture(rng) {
  const anchors = [];
  if (typeof streetFurnitureAnchors !== 'undefined') {
    for (const a of streetFurnitureAnchors) anchors.push(a);
  }
  if (typeof tkLamps !== 'undefined') {
    for (const l of tkLamps) {
      if (l && l.home) anchors.push({ kind: 'lamp', x: l.home.x, z: l.home.z, ry: 0 });
    }
  }

  const scatterGroundItem = (type, x, z, tiltOnSide) => {
    if (_mpInsideBuildingFootprint(x, z, 0.25)) return;
    const spec = MICRO_PROP_SPECS[type];
    const gy = _mpGroundY(x, z);
    const pal = spec.palette;
    const hex = pal[Math.floor(rng() * pal.length)];
    let q, yOff, sx = 1, sy = 1, sz = 1;
    if (type === 'newspaper') {
      sx = 0.88 + rng() * 0.24; sz = 0.88 + rng() * 0.24;
      yOff = 0.016;
      q = _mpSlopeQuat(x, z, rng() * Math.PI * 2, new THREE.Quaternion());
    } else if (type === 'soda_can') {
      if (tiltOnSide) {
        yOff = spec.dims[0] * 0.5;
        q = new THREE.Quaternion().setFromEuler(_mpEuler.set(Math.PI / 2, rng() * Math.PI * 2, 0));
      } else {
        yOff = spec.dims[1] * 0.5;
        q = _mpSlopeQuat(x, z, rng() * Math.PI * 2, new THREE.Quaternion());
      }
    } else if (type === 'small_debris') {
      sx = 0.78 + rng() * 0.45; sy = 0.78 + rng() * 0.35; sz = 0.78 + rng() * 0.45;
      yOff = spec.dims[1] * sy * 0.5;
      q = _mpSlopeQuat(x, z, rng() * Math.PI * 2, new THREE.Quaternion());
    } else if (type === 'grime_patch') {
      sx = 0.8 + rng() * 0.6; sz = 0.8 + rng() * 0.6;
      yOff = 0.011;
      q = _mpSlopeQuat(x, z, rng() * Math.PI * 2, new THREE.Quaternion());
    } else {
      sx = 0.6 + rng() * 0.5; sy = 0.6 + rng() * 0.5; sz = sx;
      yOff = 0;
      q = new THREE.Quaternion().setFromAxisAngle(_mpUp, rng() * Math.PI * 2);
    }
    _mpPlace(type, x, gy + yOff, z, q, sx, sy, sz, hex);
  };

  for (const a of anchors) {
    if (a.kind === 'bench') {
      // Newspapers resting near/under bench + 1–2 soda cans + small debris
      for (let i = 0; i < 2; i++) {
        const ang = rng() * Math.PI * 2;
        const r = 0.55 + rng() * 0.95;
        scatterGroundItem('newspaper', a.x + Math.cos(ang) * r, a.z + Math.sin(ang) * r, false);
      }
      for (let i = 0; i < 2; i++) {
        const ang = rng() * Math.PI * 2;
        const r = 0.45 + rng() * 0.95;
        scatterGroundItem('soda_can', a.x + Math.cos(ang) * r, a.z + Math.sin(ang) * r, rng() < 0.6);
      }
      if (rng() < 0.65) {
        const ang = rng() * Math.PI * 2;
        scatterGroundItem('small_debris', a.x + Math.cos(ang) * 0.85, a.z + Math.sin(ang) * 0.85, false);
      }
    } else if (a.kind === 'trashcan') {
      // Spillover litter halo around trash cans: grime base + cans + newspapers + small debris
      scatterGroundItem('grime_patch', a.x + (rng() - 0.5) * 0.25, a.z + (rng() - 0.5) * 0.25, false);
      for (let i = 0; i < 3; i++) {
        const ang = rng() * Math.PI * 2;
        const r = 0.42 + rng() * 0.72;
        scatterGroundItem('soda_can', a.x + Math.cos(ang) * r, a.z + Math.sin(ang) * r, rng() < 0.7);
      }
      for (let i = 0; i < 2; i++) {
        const ang = rng() * Math.PI * 2;
        const r = 0.45 + rng() * 0.85;
        scatterGroundItem('newspaper', a.x + Math.cos(ang) * r, a.z + Math.sin(ang) * r, false);
      }
      for (let i = 0; i < 2; i++) {
        const ang = rng() * Math.PI * 2;
        const r = 0.48 + rng() * 0.78;
        scatterGroundItem('small_debris', a.x + Math.cos(ang) * r, a.z + Math.sin(ang) * r, false);
      }
    } else if (a.kind === 'dumpster') {
      // Grime puddle + scattered alley rubble/debris + cans + papers
      scatterGroundItem('grime_patch', a.x + (rng() - 0.5) * 0.9, a.z + (rng() - 0.5) * 0.7, false);
      for (let i = 0; i < 4; i++) {
        const ang = rng() * Math.PI * 2;
        const r = 1.15 + rng() * 1.1;
        scatterGroundItem('small_debris', a.x + Math.cos(ang) * r, a.z + Math.sin(ang) * r, false);
      }
      for (let i = 0; i < 2; i++) {
        const ang = rng() * Math.PI * 2;
        const r = 1.2 + rng() * 0.95;
        scatterGroundItem('soda_can', a.x + Math.cos(ang) * r, a.z + Math.sin(ang) * r, true);
      }
      scatterGroundItem('newspaper', a.x + (rng() - 0.5) * 2.4, a.z + (rng() < 0.5 ? 1.15 : -1.15), false);
    } else if (a.kind === 'newsbox') {
      // Loose newspapers & a stray can around corner news boxes
      for (let i = 0; i < 3; i++) {
        const ang = rng() * Math.PI * 2;
        const r = 0.45 + rng() * 0.9;
        scatterGroundItem('newspaper', a.x + Math.cos(ang) * r, a.z + Math.sin(ang) * r, false);
      }
      scatterGroundItem('soda_can', a.x + (rng() - 0.5) * 1.1, a.z + (rng() - 0.5) * 1.1, rng() < 0.5);
    } else if (a.kind === 'hydrant') {
      // Damp stain ring + curb weed tuft + stray can near fire hydrants
      scatterGroundItem('grime_patch', a.x, a.z, false);
      scatterGroundItem('weed_tuft', a.x + 0.34, a.z + 0.22, false);
      scatterGroundItem('soda_can', a.x - 0.45, a.z + 0.38, true);
    } else if (a.kind === 'lamp') {
      // Subtle weed tuft at base + occasional litter around street lampposts
      if (rng() < 0.75) {
        const ang = rng() * Math.PI * 2;
        scatterGroundItem('weed_tuft', a.x + Math.cos(ang) * 0.28, a.z + Math.sin(ang) * 0.28, false);
      }
      if (rng() < 0.55) {
        const ang = rng() * Math.PI * 2;
        scatterGroundItem(rng() < 0.5 ? 'soda_can' : 'newspaper', a.x + Math.cos(ang) * 0.65, a.z + Math.sin(ang) * 0.65, true);
      }
      if (rng() < 0.45) {
        const ang = rng() * Math.PI * 2;
        scatterGroundItem('small_debris', a.x + Math.cos(ang) * 0.75, a.z + Math.sin(ang) * 0.75, false);
      }
    }
  }
}

// Public entry point — called once after initSettlement() finishes
function initWorldDressing(opts) {
  const force = opts === true || !!(opts && opts.force);
  if (!force && typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  if (_mpInitialized) return;
  _mpInitialized = true;
  const rng = makeRng(20260417);
  _dressBuildingPerimeters(rng);
  _dressRoadsAndCurbs(rng);
  _dressStreetFurniture(rng);
  _mpFinalizePools();
}

// ============================================================
// Telekinesis Raycast & On-Demand Single-Collider Activation
// ============================================================

// Fast spatial-grid raycast against unactivated instanced micro-props (<0.05 ms)
function microPropRaycast(origin, dir, maxDist) {
  if (!microPropRecords.length) return null;
  if (!origin || !dir || !Number.isFinite(origin.x + origin.y + origin.z + dir.x + dir.y + dir.z + maxDist) || maxDist <= 0) return null;
  const clampedDist = Math.min(maxDist, 120);
  let best = null;
  const seen = new Set();
  const step = MICRO_PROP_CELL * 0.6;
  const steps = Math.min(128, Math.ceil(clampedDist / step) + 1);

  for (let s = 0; s <= steps; s++) {
    const d = Math.min(clampedDist, s * step);
    const sx = origin.x + dir.x * d;
    const sz = origin.z + dir.z * d;
    const cx = Math.floor(sx / MICRO_PROP_CELL);
    const cz = Math.floor(sz / MICRO_PROP_CELL);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const k = _mpCellKey(cx + ox, cz + oz);
        if (seen.has(k)) continue;
        seen.add(k);
        const bucket = microPropGrid.get(k);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const rec = bucket[i];
          if (rec.activated) continue;
          const tx = rec.x - origin.x, ty = rec.y - origin.y, tz = rec.z - origin.z;
          const proj = tx * dir.x + ty * dir.y + tz * dir.z;
          // Generous aim radius floor (0.24 m) so small cans & newspapers feel crisp to seize
          const hitR = Math.max(rec.radius * 1.15, 0.24);
          if (proj + hitR < 0 || proj - hitR > maxDist) continue;
          const rx = origin.x + dir.x * proj - rec.x;
          const ry = origin.y + dir.y * proj - rec.y;
          const rz = origin.z + dir.z * proj - rec.z;
          const perp2 = rx * rx + ry * ry + rz * rz;
          if (perp2 > hitR * hitR) continue;
          const dist = Math.max(0.1, proj - Math.sqrt(Math.max(0, hitR * hitR - perp2)));
          if (dist > maxDist) continue;
          if (!best || dist < best.dist) {
            best = { rec, dist };
          }
        }
      }
    }
  }

  if (!best) return null;
  const rec = best.rec;
  _mpProxyBody.position.set(rec.x, rec.y, rec.z);
  _mpProxyBody.quaternion.set(rec.qx, rec.qy, rec.qz, rec.qw);
  const pt = new THREE.Vector3(
    origin.x + dir.x * best.dist,
    origin.y + dir.y * best.dist,
    origin.z + dir.z * best.dist
  );
  // Lift LOS test point slightly off the supporting wall/ground along surface normal
  const losPoint = new THREE.Vector3(
    rec.x + rec.nx * 0.36,
    rec.y + Math.max(0.36, rec.ny * 0.36),
    rec.z + rec.nz * 0.36
  );
  return {
    kind: 'microprop',
    rec,
    dist: best.dist,
    point: pt,
    losPoint,
    body: _mpProxyBody,
  };
}

// Expose instanced meshes & lookup for external tooling/audits
function microPropHitMeshes() {
  const out = [];
  for (const type in microPropPools) {
    const p = microPropPools[type];
    if (p.spec.tk && p.items.length > 0) out.push(p.mesh);
  }
  return out;
}

function microPropFromHit(mesh, instanceId) {
  if (!mesh || !mesh.userData || !mesh.userData.isMicroProp) return null;
  const p = microPropPools[mesh.userData.microPropType];
  if (!p || !p.spec.tk) return null;
  const rec = p.items[instanceId];
  return (rec && !rec.activated) ? rec : null;
}

// Already-activated dynamic micro-prop meshes so players can re-grab/shove thrown items
function microDynHitMeshes() {
  const out = [];
  for (let i = 0; i < activeMicroProps.length; i++) {
    const d = activeMicroProps[i];
    if (!d.dead && d.mesh) out.push(d.mesh);
  }
  return out;
}

function _mpDynamicMaterial(type, colorHex) {
  const key = type + ':' + colorHex;
  let m = _mpDynMatCache.get(key);
  if (m) return m;
  const base = microPropPools[type].material;
  m = base.clone();
  m.color.setHex(colorHex);
  _mpDynMatCache.set(key, m);
  return m;
}

function _mpBuildSingleCollider(rec) {
  const spec = MICRO_PROP_SPECS[rec.type];
  const he = rec.halfExtents;
  if (spec.shape === 'cylinder') {
    const r = Math.max(0.04, Math.max(he[0], he[2]));
    const h = Math.max(0.03, he[1] * 2);
    return {
      shape: new CANNON.Cylinder(r, r, h, 8),
      orient: typeof Z_TO_Y !== 'undefined' ? Z_TO_Y : null,
    };
  }
  return {
    shape: new CANNON.Box(new CANNON.Vec3(
      Math.max(0.03, he[0]),
      Math.max(0.02, he[1]),
      Math.max(0.03, he[2])
    )),
    orient: null,
  };
}

function _mpRemoveDynamic(dyn) {
  if (!dyn || dyn.dead) return;
  dyn.dead = true;
  if (dyn.body && typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) {
    try { PHYS_WORLD.removeBody(dyn.body); } catch (_) {}
  }
  if (dyn.mesh && typeof scene !== 'undefined' && scene) {
    scene.remove(dyn.mesh);
  }
  const idx = activeMicroProps.indexOf(dyn);
  if (idx >= 0) activeMicroProps.splice(idx, 1);
}

// Hide the static instanced micro-prop (scale to 0) and spawn a lightweight
// single-collider Cannon.js rigid body + individual mesh at its exact world transform.
function activateMicroProp(rec) {
  if (!rec || rec.activated || !rec.tk) return null;
  rec.activated = true;

  // 1. Hide this specific instance by scaling its instance matrix to 0
  const pool = rec.pool;
  pool.mesh.setMatrixAt(rec.slot, _mpZeroMat);
  if (typeof markInstanceRange === 'function') markInstanceRange(pool.mesh, rec.slot);
  else pool.mesh.instanceMatrix.needsUpdate = true;

  // 2. Enforce dynamic cap by evicting the oldest non-held dynamic micro-prop if full
  if (activeMicroProps.length >= MAX_ACTIVE_MICRO_PROPS) {
    const heldRec = (typeof tk !== 'undefined' && tk.held) ? tk.held.rec : null;
    const victim = activeMicroProps.find(d => !d.dead && d !== heldRec && d.body.type === CANNON.Body.DYNAMIC);
    if (victim) _mpRemoveDynamic(victim);
  }

  // 3. Create lightweight single-collider Cannon.js body at exact world transform
  const body = new CANNON.Body({
    mass: rec.mass,
    position: new CANNON.Vec3(rec.x, rec.y, rec.z),
  });
  const col = _mpBuildSingleCollider(rec);
  if (col.orient) body.addShape(col.shape, new CANNON.Vec3(0, 0, 0), col.orient);
  else body.addShape(col.shape);
  body.quaternion.set(rec.qx, rec.qy, rec.qz, rec.qw);
  if (typeof body.quaternion.normalize === 'function') body.quaternion.normalize();
  body.updateMassProperties();
  if (typeof body.updateInertiaWorld === 'function') body.updateInertiaWorld(true);
  body.allowSleep = true;
  if (typeof applyDynamicBodyDefaults === 'function') applyDynamicBodyDefaults(body);
  if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD) PHYS_WORLD.addBody(body);

  // 4. Spawn matching lightweight mesh at the exact world transform
  const mesh = new THREE.Mesh(pool.geometry, _mpDynamicMaterial(rec.type, rec.colorHex));
  mesh.position.set(rec.x, rec.y, rec.z);
  mesh.quaternion.set(rec.qx, rec.qy, rec.qz, rec.qw);
  mesh.scale.set(rec.sx, rec.sy, rec.sz);
  mesh.castShadow = pool.spec.castShadow;
  mesh.receiveShadow = true;
  if (typeof scene !== 'undefined' && scene) scene.add(mesh);

  const dyn = {
    type: rec.type,
    source: rec,
    mesh,
    body,
    mass: rec.mass,
    dims: rec.dims.slice(),
    support: rec.support,
    radius: rec.radius,
    dead: false,
    spawnT: performance.now(),
  };
  mesh.userData.microDyn = dyn;
  body.__microDyn = dyn;

  body.addEventListener('collide', (e) => {
    if (dyn.dead) return;
    const contact = e.contact;
    if (!contact || !contact.getImpactVelocityAlongNormal) return;
    const rawImpact = contact.getImpactVelocityAlongNormal();
    if (typeof rawImpact !== 'number' || !Number.isFinite(rawImpact)) return;
    const impact = Math.abs(rawImpact);
    const p = body.position;
    if (!p || !Number.isFinite(p.x + p.y + p.z)) return;
    const minNoiseSpd = (typeof STEALTH !== 'undefined' && STEALTH) ? STEALTH.noiseMinSpeed : 2.8;
    if (impact >= minNoiseSpd && body.__tkThrowT &&
        (performance.now() / 1000 - body.__tkThrowT) < 8.0 &&
        typeof stealthEmitNoise === 'function') {
      stealthEmitNoise(p.x, p.y, p.z, impact, dyn.mass, { body });
    }
    if (impact < 5) return;
    if (typeof fxImpact === 'function') fxImpact(p.x, p.y, p.z, Math.min(impact, 14));
    if (typeof audioImpact === 'function') audioImpact(Math.min(1, impact / 18), dyn.mass);
    const other = contact.bi === body ? contact.bj : contact.bi;
    const hitBlock = typeof buildingBlockFromContact === 'function'
      ? buildingBlockFromContact(other, e) : (other && other.__buildingBlock);
    if (hitBlock && typeof hitBuildingBlock === 'function' && dyn.mass >= 8) {
      hitBuildingBlock(hitBlock, impact * 0.65, p);
    }
  });

  activeMicroProps.push(dyn);
  return dyn;
}

// Per-frame sync & ground stability for activated dynamic micro-props only (0 ms when idle)
function updateWorldDressing(dt) {
  if (!activeMicroProps.length) return;
  for (let i = activeMicroProps.length - 1; i >= 0; i--) {
    const dyn = activeMicroProps[i];
    if (dyn.dead) { activeMicroProps.splice(i, 1); continue; }
    const b = dyn.body;
    if (b.type !== CANNON.Body.STATIC && b.sleepState !== CANNON.Body.SLEEPING) {
      const p = b.position;
      if (!p || !Number.isFinite(p.x + p.y + p.z + b.velocity.x + b.velocity.y + b.velocity.z + b.angularVelocity.x + b.angularVelocity.y + b.angularVelocity.z)) {
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        b.position.set(dyn.source.x, dyn.source.y + 0.05, dyn.source.z);
        b.quaternion.set(dyn.source.qx, dyn.source.qy, dyn.source.qz, dyn.source.qw);
        b.sleep();
        continue;
      }
      if (b.type === CANNON.Body.DYNAMIC && p.y > 2.0 && typeof checkPropHitLampBulbs === 'function') {
        const v2 = b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y + b.velocity.z * b.velocity.z;
        if (v2 > 9) checkPropHitLampBulbs(p.x, p.y, p.z, dyn.radius || 0.25, Math.sqrt(v2));
      }
      const groundH = typeof surfaceHeightAt === 'function' ? surfaceHeightAt(p.x, p.z) : _mpGroundY(p.x, p.z);
      if (b.type === CANNON.Body.DYNAMIC && typeof settleDynamicBodyOnGround === 'function') {
        let farSleep = false;
        if (typeof player !== 'undefined' && player && player.pos) {
          const dx = p.x - player.pos.x, dz = p.z - player.pos.z;
          farSleep = (dx * dx + dz * dz > 90 * 90);
        }
        const gRes = settleDynamicBodyOnGround(b, groundH, dt, { farSleep });
        const minNoiseSpd = (typeof STEALTH !== 'undefined' && STEALTH) ? STEALTH.noiseMinSpeed : 2.8;
        if (gRes && gRes.impact >= minNoiseSpd && b.__tkThrowT &&
            (performance.now() / 1000 - b.__tkThrowT) < 8.0 &&
            typeof stealthEmitNoise === 'function') {
          stealthEmitNoise(p.x, groundH + 0.08, p.z, gRes.impact, dyn.mass, { body: b });
        }
      } else {
        const floor = groundH + dyn.support;
        if (p.y < floor + 0.01) p.y = floor;
      }
    }
    dyn.mesh.position.set(b.position.x, b.position.y, b.position.z);
    dyn.mesh.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
  }
}

// Radial TK shockwave & tractor-pull hook — wakes nearby static micro-props on demand
function microPropApplyRadialForce(ox, oy, oz, radius, maxR, mode, dt, w) {
  // 1. Apply force to already-activated dynamic micro-props
  for (let i = 0; i < activeMicroProps.length; i++) {
    const dyn = activeMicroProps[i];
    if (dyn.dead || dyn.body.type === CANNON.Body.KINEMATIC) continue;
    const p = dyn.body.position;
    const dx = p.x - ox, dy = p.y - oy, dz = p.z - oz;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > radius || dist < 0.05) continue;
    if (mode === 'shockwave') {
      if (w && w.affected && w.affected.has(dyn)) continue;
      if (w && w.affected) w.affected.add(dyn);
      const fall = Math.max(0, 1 - dist / maxR);
      const power = (7 + 30 / (dyn.mass + 6)) * fall;
      dyn.body.wakeUp();
      dyn.body.velocity.x += (dx / dist) * power;
      dyn.body.velocity.y += power * 0.75 + 2.2 * fall;
      dyn.body.velocity.z += (dz / dist) * power;
      dyn.body.angularVelocity.x += (Math.random() - 0.5) * 8;
      dyn.body.angularVelocity.z += (Math.random() - 0.5) * 8;
    } else if (mode === 'tractor' && typeof tractorAccel === 'function') {
      const a = tractorAccel(w, p.x, p.y, p.z);
      if (a) {
        dyn.body.wakeUp();
        dyn.body.velocity.x += a.x * dt;
        dyn.body.velocity.y += a.y * dt;
        dyn.body.velocity.z += a.z * dt;
      }
    }
  }

  // 2. On-demand activation of nearby instanced micro-props (capped per wave for smooth FPS)
  if (!microPropRecords.length) return;
  const cx0 = Math.floor((ox - radius) / MICRO_PROP_CELL);
  const cx1 = Math.floor((ox + radius) / MICRO_PROP_CELL);
  const cz0 = Math.floor((oz - radius) / MICRO_PROP_CELL);
  const cz1 = Math.floor((oz + radius) / MICRO_PROP_CELL);
  let spawned = 0;
  for (let cx = cx0; cx <= cx1 && spawned < 8; cx++) {
    for (let cz = cz0; cz <= cz1 && spawned < 8; cz++) {
      const bucket = microPropGrid.get(_mpCellKey(cx, cz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length && spawned < 8; i++) {
        const rec = bucket[i];
        if (rec.activated) continue;
        const dx = rec.x - ox, dy = rec.y - oy, dz = rec.z - oz;
        const dist = Math.hypot(dx, dy, dz);
        if (dist > radius || dist < 0.05) continue;
        const dyn = activateMicroProp(rec);
        if (!dyn) continue;
        spawned++;
        if (mode === 'shockwave') {
          if (w && w.affected) w.affected.add(dyn);
          const fall = Math.max(0, 1 - dist / maxR);
          const power = (7 + 30 / (dyn.mass + 6)) * fall;
          dyn.body.velocity.set(
            (dx / dist) * power + rec.nx * 2.5,
            power * 0.75 + 2.2 * fall,
            (dz / dist) * power + rec.nz * 2.5
          );
          dyn.body.angularVelocity.set((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 9);
        } else if (mode === 'tractor' && typeof tractorAccel === 'function') {
          const a = tractorAccel(w, dyn.body.position.x, dyn.body.position.y, dyn.body.position.z);
          if (a) {
            dyn.body.velocity.set(a.x * dt + rec.nx * 1.5, a.y * dt + 1.2, a.z * dt + rec.nz * 1.5);
          }
        }
      }
    }
  }
}

// Restore all activated micro-props back into their pristine instanced state on resetWorld()
function resetWorldDressing() {
  for (const dyn of [...activeMicroProps]) _mpRemoveDynamic(dyn);
  activeMicroProps.length = 0;

  for (let i = 0; i < microPropRecords.length; i++) {
    const rec = microPropRecords[i];
    if (!rec.activated) continue;
    rec.activated = false;
    _mpPos.set(rec.x, rec.y, rec.z);
    _mpQuat.set(rec.qx, rec.qy, rec.qz, rec.qw);
    _mpScale.set(rec.sx, rec.sy, rec.sz);
    _mpMat4.compose(_mpPos, _mpQuat, _mpScale);
    rec.pool.mesh.setMatrixAt(rec.slot, _mpMat4);
    if (typeof markInstanceRange === 'function') markInstanceRange(rec.pool.mesh, rec.slot);
    else rec.pool.mesh.instanceMatrix.needsUpdate = true;
  }
}
