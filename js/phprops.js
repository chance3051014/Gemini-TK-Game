// ---------- PolyHaven decorative props ----------
// Real-model dressing for the settlement: streetscape furniture,
// interiors, camp clutter. gltf clones swap in over the primitive
// placeholders the builders already place, so nothing pops empty while
// assets stream.
const _phGltf = {};      // url -> gltf
const _phPending = {};   // url -> Promise
const _phLoader = (typeof THREE !== 'undefined' && THREE.GLTFLoader) ? new THREE.GLTFLoader() : null;
// Groups that receive a GLB swap must stay OUT of mergeSettlementStatics —
// the merge bakes primitives into static geometry and removes the meshes,
// so a later visible=false can't hide them (ghost props).
const PH_MERGE_HOSTS = new Set();

function phGltfUrl(slug) { return 'assets/models/ph/' + slug + '/' + slug + '_1k.gltf?v=3'; }

function phGltfLoad(slug) {
  const url = phGltfUrl(slug);
  if (_phGltf[url]) return Promise.resolve(_phGltf[url]);
  if (_phPending[url]) return _phPending[url];
  if (!_phLoader) return Promise.reject(new Error('GLTFLoader unavailable'));
  const p = new Promise((res, rej) => {
    _phLoader.load(url, g => {
      _phGltf[url] = g;
      delete _phPending[url];
      if (typeof queueObjectTextures === 'function') queueObjectTextures(g.scene);
      res(g);
    }, undefined,
      e => rej(e instanceof Error ? e : new Error('ph gltf failed: ' + url)));
  });
  _phPending[url] = p;
  p.catch(() => { _phPending[url] = null; });
  return p;
}

// Normalized clone — scaled so its largest dimension ~= opts.size
// (default: native meter size), bottom-center at local origin, +Z front.
function phDecorClone(slug, opts) {
  opts = opts || {};
  const g = _phGltf[phGltfUrl(slug)];
  if (!g) return null;
  const c = g.scene.clone(true);
  const box = new THREE.Box3().setFromObject(c);
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3());
  const s = (opts.size || Math.max(size.x, size.y, size.z)) / Math.max(size.x, size.y, size.z, 1e-6);
  c.scale.setScalar(s);
  const b2 = new THREE.Box3().setFromObject(c);
  const c2 = b2.getCenter(new THREE.Vector3());
  c.position.set(-c2.x, -b2.min.y, -c2.z);
  const s2 = b2.getSize(new THREE.Vector3());
  const maxDim = Math.max(s2.x, s2.y, s2.z);
  let totalTris = 0;
  c.traverse(o => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    totalTris += g.index ? g.index.count / 3 : (g.attributes.position ? g.attributes.position.count / 3 : 0);
  });
  // Only large, reasonably lean props cast shadows — tiny clutter & high-tri
  // photogrammetry pieces otherwise double shadow-pass draw calls & triangles.
  const cast = maxDim >= 1.5 && totalTris <= 12000;
  c.traverse(o => { if (o.isMesh) { o.castShadow = cast; o.receiveShadow = true; } });
  if (opts.ry) c.rotation.y = opts.ry;
  return c;
}

// Stream a model in early (call during settlement init).
function phGltfPreload(slug) { phGltfLoad(slug).catch(() => {}); }

// Swap a primitive placeholder for the real model once it lands.
// `host` is the group the builder already positioned/rotated; its
// existing meshes hide (anything tagged userData.keepPh stays), and
// the clone inserts at local origin. No-op if the settlement was
// rebuilt while the fetch was in flight.
const _phCullList = [];
let _phCullT = 0;
const _phCullV = new THREE.Vector3();

function updatePhCulling(px, pz, dt) {
  _phCullT += dt || 0.016;
  if (_phCullT < 0.25) return;
  _phCullT = 0;
  const maxD = (typeof gfxPreset === 'function') ? gfxPreset().propCull : 100;
  const maxD2 = maxD * maxD;
  for (let i = _phCullList.length - 1; i >= 0; i--) {
    const it = _phCullList[i];
    if (!it.host || !it.host.parent) { _phCullList.splice(i, 1); continue; }
    it.host.getWorldPosition(_phCullV);
    const dx = _phCullV.x - px, dz = _phCullV.z - pz;
    const vis = (dx * dx + dz * dz) <= maxD2;
    if (it.host.visible !== vis) it.host.visible = vis;
  }
}

function phDecorSwap(host, slug, opts) {
  PH_MERGE_HOSTS.add(host);
  phGltfLoad(slug).then(() => {
    if (!host.parent) return;
    const _t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
    const c = phDecorClone(slug, opts);
    if (!c) return;
    host.traverse(o => { if (o.isMesh && !(o.userData && o.userData.keepPh)) o.visible = false; });
    host.add(phCompactGroup(c));
    if (!opts || (opts.size || 1.2) <= 2.4) _phCullList.push({ host });
    if (typeof scheduleUnkeyedMerge === 'function') scheduleUnkeyedMerge();
    if (_t0 && typeof profAsyncRecord === 'function') profAsyncRecord('phSwap:' + slug, performance.now() - _t0);
  }).catch(() => {});
}

// Compact a clone's mesh soup into one mesh per material — PolyHaven
// models ship 5-15 submeshes and these props never move, so baking them
// down keeps the settlement's draw-call budget intact. Falls back to
// the untouched clone if geometries can't merge.
function phCompactGroup(c) {
  if (typeof mergeStaticGeos !== 'function') return c;
  c.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(c.matrixWorld).invert();
  const buckets = new Map(); // matUuid|attrSig -> {mat, geos}
  c.traverse(o => {
    if (!o.isMesh) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!mat) return;
    const g = o.geometry;
    const sig = Object.keys(g.attributes).sort().join(',');
    const key = mat.uuid + '|' + sig;
    let b = buckets.get(key);
    if (!b) { b = { mat, geos: [], cast: false }; buckets.set(key, b); }
    if (o.castShadow) b.cast = true;
    const rel = new THREE.Matrix4().multiplyMatrices(rootInv, o.matrixWorld);
    b.geos.push((g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(rel));
  });
  if (!buckets.size) return c;
  const merged = new THREE.Group();
  merged.userData.phCompacted = true; // mergeUnkeyedStatics whitelist tag
  // rel matrices excluded c's own TRS — carry it over so the compacted
  // group lands exactly where the clone would have
  merged.scale.copy(c.scale);
  merged.position.copy(c.position);
  merged.rotation.copy(c.rotation);
  for (const b of buckets.values()) {
    const geo = mergeStaticGeos(b.geos);
    if (!geo) return c; // signature clash — keep original hierarchy
    const tris = geo.attributes.position ? geo.attributes.position.count / 3 : 0;
    const m = new THREE.Mesh(geo, b.mat);
    m.castShadow = b.cast && tris <= 12000;
    m.receiveShadow = true;
    merged.add(m);
    for (const g of b.geos) g.dispose();
  }
  return merged;
}

// Spawn an already-positioned decorated prop: empty group now, model
// fills in when the gltf lands. Returns the host group.
function phDecorPlace(parent, slug, x, y, z, ry, opts) {
  const host = new THREE.Group();
  host.position.set(x, y, z);
  if (ry) host.rotation.y = ry;
  parent.add(host);
  phDecorSwap(host, slug, opts);
  return host;
}

// ---------- kit extraction + instancing ----------
// PolyHaven "modular" packs ship a display layout of parts (fence
// sections, gate, posts). phNodePart pulls ONE named mesh out in its
// own local frame, normalized bottom-center — the kit offsets are
// discarded. phInstancedParts then stamps N copies as InstancedMeshes,
// one draw call per material for the whole run.
const _phNodeCache = {};
// Returns an ARRAY of {geometry, material} — a named kit node can be a
// Group of several single-material meshes (multi-primitive glTF), and
// each becomes its own instanced part. Geometries are baked into the
// node's local frame and normalized bottom-center.
function phNodeParts(slug, nodeName) {
  const key = slug + '|' + nodeName;
  if (key in _phNodeCache) return _phNodeCache[key];
  const g = _phGltf[phGltfUrl(slug)];
  if (!g) return (_phNodeCache[key] = null);
  g.scene.updateMatrixWorld(true);
  let nodeObj = null;
  g.scene.traverse(o => {
    if (!nodeObj && (o.name === nodeName || (o.userData && o.userData.name === nodeName))) nodeObj = o;
  });
  if (!nodeObj) return (_phNodeCache[key] = null);
  const rootInv = new THREE.Matrix4().copy(nodeObj.matrixWorld).invert();
  const parts = [];
  nodeObj.traverse(o => {
    if (!o.isMesh) return;
    const rel = new THREE.Matrix4().multiplyMatrices(rootInv, o.matrixWorld);
    const geo = o.geometry.clone();
    geo.applyMatrix4(rel);
    geo.computeBoundingBox();
    const b = geo.boundingBox;
    const c = b.getCenter(new THREE.Vector3());
    geo.translate(-c.x, -b.min.y, -c.z);
    parts.push({ geometry: geo, material: o.material });
  });
  return (_phNodeCache[key] = parts.length ? parts : null);
}

// PolyHaven packs wire/foliage opacity into a JPEG (no alpha channel) and
// marks the material BLEND anyway — three.js then renders the dark
// "holes" as opaque black-green greebles. Derive real alpha from the
// diffuse luminance once per slug: dark pixels → transparent, bright
// wire → opaque, smoothstep between for anti-aliased edges.
const _phAlphaDone = {};
function phApplyAlphaFix(slug) {
  if (_phAlphaDone[slug]) return;
  _phAlphaDone[slug] = true;
  const g = _phGltf[phGltfUrl(slug)];
  if (!g || typeof document === 'undefined') return;
  const _t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
  const seen = new Set();
  g.scene.traverse(o => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m || seen.has(m.uuid) || !m.transparent || !m.map) continue;
      seen.add(m.uuid);
      const src = m.map.image;
      if (!src || !src.width) continue;
      try {
        const cv = document.createElement('canvas');
        cv.width = src.width; cv.height = src.height;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(src, 0, 0);
        const id = cx.getImageData(0, 0, cv.width, cv.height);
        const d = id.data;
        for (let i = 0; i < d.length; i += 4) {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          let a = (lum - 45) / 40;                    // holes ~16 → 0, wire ~85+ → 1
          a = a < 0 ? 0 : a > 1 ? 1 : a;
          a = a * a * (3 - 2 * a);                    // smoothstep
          d[i + 3] = Math.round(a * 255);
        }
        cx.putImageData(id, 0, 0);
        const tex = new THREE.CanvasTexture(cv);
        tex.flipY = m.map.flipY;
        tex.encoding = m.map.encoding;
        tex.wrapS = m.map.wrapS; tex.wrapT = m.map.wrapT;
        tex.repeat.copy(m.map.repeat); tex.offset.copy(m.map.offset);
        tex.center.copy(m.map.center); tex.rotation = m.map.rotation;
        tex.generateMipmaps = m.map.generateMipmaps;
        tex.minFilter = m.map.minFilter; tex.magFilter = m.map.magFilter;
        tex.anisotropy = m.map.anisotropy;
        tex.matrixAutoUpdate = m.map.matrixAutoUpdate;
        tex.matrix.copy(m.map.matrix);
        m.map = tex;
        m.needsUpdate = true;
      } catch (_) {}
    }
  });
  if (_t0 && typeof profAsyncRecord === 'function') profAsyncRecord('phAlphaFix:' + slug, performance.now() - _t0);
}

// defs: [{ node, items:[{x,y,z,ry,sx,sy,sz}] }] — items are in `parent`'s
// local space; one InstancedMesh per def once the gltf lands.
function phInstancedParts(parent, slug, defs) {
  phGltfLoad(slug).then(() => {
    phApplyAlphaFix(slug);
    for (const d of defs) {
      const parts = phNodeParts(slug, d.node);
      if (!parts || !d.items || !d.items.length) continue;
      for (const part of parts) {
        const g = part.geometry;
        const triPer = g.index ? g.index.count / 3 : (g.attributes.position ? g.attributes.position.count / 3 : 0);
        const im = new THREE.InstancedMesh(g, part.material, d.items.length);
        // Skip shadow casting on dense instanced kits (e.g. chainlink fences/posts)
        im.castShadow = (triPer * d.items.length) <= 8000;
        im.receiveShadow = true;
        const m = new THREE.Matrix4(), q = new THREE.Quaternion(),
              s = new THREE.Vector3(), p = new THREE.Vector3(), eu = new THREE.Euler();
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        d.items.forEach((it, i) => {
          eu.set(0, it.ry || 0, 0); q.setFromEuler(eu);
          p.set(it.x, it.y, it.z);
          s.set(it.sx || 1, it.sy || 1, it.sz || 1);
          m.compose(p, q, s);
          im.setMatrixAt(i, m);
          if (it.x < minX) minX = it.x; if (it.x > maxX) maxX = it.x;
          if (it.y < minY) minY = it.y; if (it.y > maxY) maxY = it.y;
          if (it.z < minZ) minZ = it.z; if (it.z > maxZ) maxZ = it.z;
        });
        im.instanceMatrix.needsUpdate = true;
        const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
        const rad = Math.hypot(maxX - cx, maxY - cy, maxZ - cz) + 8;
        im.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), rad);
        im.frustumCulled = true;
        parent.add(im);
      }
    }
  }).catch(() => {});
}
