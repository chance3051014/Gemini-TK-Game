#!/usr/bin/env node
// tools/optimize_grab3d.js — Optimize raw Grab3D rigged GLBs for real-time WebGL:
//   1. Quadric-decimate the 240k-300k tri sculpted mesh to ~16k tris (hi)
//      + add a ~3.2k tri `<name>_lod` skinned twin sharing the same skeleton
//      & PBR textures (wired automatically into THREE.LOD by js/characters.js).
//   2. Keep Grab3D's native `walk` and `run` clips and inject matching
//      `idle`, `rifle_fire`, `hit_reaction`, and `death` clips using each
//      model's exact world-space bind hierarchy (zero bone-twist artifacts).
//   3. Repack all buffers cleanly so each GLB drops from ~13 MB to ~2 MB.

'use strict';

const fs = require('fs');
const path = require('path');
const THREE = require('../lib/three.min.js');

const ANIMS_ONLY = process.argv.includes('--anims-only');
// Load meshoptimizer from /tmp/glbtool (or local node_modules if present)
let MeshoptSimplifier = null;
if (!ANIMS_ONLY) {
  try {
    ({ MeshoptSimplifier } = require('/tmp/glbtool/node_modules/meshoptimizer'));
  } catch (_) {
    ({ MeshoptSimplifier } = require('meshoptimizer'));
  }
}

const CHAR_DIR = path.join(__dirname, '..', 'assets', 'characters', 'realistic');
const TARGETS = [
  { file: 'scifi_soldier.glb', hiTris: 16000, lodTris: 3200 },
  { file: 'soldier_camo.glb',  hiTris: 16000, lodTris: 3200 },
  { file: 'rogue_hooded.glb',  hiTris: 16000, lodTris: 3200 },
  { file: 'casual_man.glb',    hiTris: 14000, lodTris: 2800 },
];

const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COMPS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function readGLB(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a GLB: ' + filePath);
  const jlen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.slice(20, 20 + jlen).toString('utf8'));
  const binOff = 20 + jlen;
  const binLen = buf.readUInt32LE(binOff);
  const bin = buf.slice(binOff + 8, binOff + 8 + binLen);
  return { json, bin };
}

function writeGLB(filePath, json, chunks) {
  let totalBin = 0;
  for (const c of chunks) totalBin += c.length;
  const binPad = (4 - (totalBin % 4)) % 4;
  const binBuf = Buffer.concat(binPad ? [...chunks, Buffer.alloc(binPad)] : chunks);
  json.buffers = [{ byteLength: binBuf.length }];

  const jRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jPad = (4 - (jRaw.length % 4)) % 4;
  const jBuf = jPad ? Buffer.concat([jRaw, Buffer.alloc(jPad, 0x20)]) : jRaw;

  const totalLen = 12 + 8 + jBuf.length + 8 + binBuf.length;
  const hdr = Buffer.alloc(12);
  hdr.writeUInt32LE(0x46546c67, 0);
  hdr.writeUInt32LE(2, 4);
  hdr.writeUInt32LE(totalLen, 8);

  const jHdr = Buffer.alloc(8);
  jHdr.writeUInt32LE(jBuf.length, 0);
  jHdr.writeUInt32LE(0x4e4f534a, 4);

  const bHdr = Buffer.alloc(8);
  bHdr.writeUInt32LE(binBuf.length, 0);
  bHdr.writeUInt32LE(0x004e4942, 4);

  fs.writeFileSync(filePath, Buffer.concat([hdr, jHdr, jBuf, bHdr, binBuf]));
  return totalLen;
}

function readAccessorArray(json, bin, accIdx) {
  const acc = json.accessors[accIdx];
  const bv = json.bufferViews[acc.bufferView];
  const comps = TYPE_COMPS[acc.type];
  const bpc = COMP_BYTES[acc.componentType];
  const elemBytes = comps * bpc;
  const stride = bv.byteStride || elemBytes;
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const Ctor = acc.componentType === 5126 ? Float32Array
    : acc.componentType === 5125 ? Uint32Array
    : acc.componentType === 5123 ? Uint16Array
    : acc.componentType === 5121 ? Uint8Array
    : Int16Array;
  const out = new Ctor(acc.count * comps);
  if (stride === elemBytes) {
    const src = new Uint8Array(bin.buffer, bin.byteOffset + base, acc.count * elemBytes);
    new Uint8Array(out.buffer).set(src);
  } else {
    const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (let i = 0; i < acc.count; i++) {
      const off = base + i * stride;
      for (let k = 0; k < comps; k++) {
        const o = off + k * bpc;
        out[i * comps + k] = acc.componentType === 5126 ? dv.getFloat32(o, true)
          : acc.componentType === 5125 ? dv.getUint32(o, true)
          : acc.componentType === 5123 ? dv.getUint16(o, true)
          : acc.componentType === 5121 ? dv.getUint8(o)
          : dv.getInt16(o, true);
      }
    }
  }
  return { arr: out, acc, comps, bpc };
}

function compactPrimitive(attrsData, newIndices) {
  const vCountOrig = attrsData.POSITION.acc.count;
  const remap = new Int32Array(vCountOrig).fill(-1);
  const used = [];
  for (let i = 0; i < newIndices.length; i++) {
    const v = newIndices[i];
    if (remap[v] < 0) {
      remap[v] = used.length;
      used.push(v);
    }
  }
  const nVerts = used.length;
  const idxCtor = nVerts < 65536 ? Uint16Array : Uint32Array;
  const idxType = nVerts < 65536 ? 5123 : 5125;
  const indices = new idxCtor(newIndices.length);
  for (let i = 0; i < newIndices.length; i++) indices[i] = remap[newIndices[i]];

  const outAttrs = {};
  for (const [name, info] of Object.entries(attrsData)) {
    const { arr, acc, comps } = info;
    const dst = new arr.constructor(nVerts * comps);
    for (let i = 0; i < nVerts; i++) {
      const srcOff = used[i] * comps;
      const dstOff = i * comps;
      for (let k = 0; k < comps; k++) dst[dstOff + k] = arr[srcOff + k];
    }
    let min = null, max = null;
    if (name === 'POSITION') {
      min = [Infinity, Infinity, Infinity];
      max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < nVerts; i++) {
        for (let k = 0; k < 3; k++) {
          const v = dst[i * 3 + k];
          if (v < min[k]) min[k] = v;
          if (v > max[k]) max[k] = v;
        }
      }
    }
    outAttrs[name] = {
      arr: dst,
      componentType: acc.componentType,
      type: acc.type,
      count: nVerts,
      normalized: acc.normalized,
      min,
      max,
    };
  }
  return { indices, idxType, outAttrs };
}

// Compute world-space rest quaternions for every node so procedural clips
// apply world-axis deltas cleanly regardless of Grab3D's non-identity bind roots.
function buildRestWorldQuats(nodes) {
  const parent = new Array(nodes.length).fill(-1);
  nodes.forEach((n, i) => (n.children || []).forEach(c => { parent[c] = i; }));
  const localQ = nodes.map(n => new THREE.Quaternion(...(n.rotation || [0, 0, 0, 1])));
  const localP = nodes.map(n => new THREE.Vector3(...(n.translation || [0, 0, 0])));
  const worldQ = new Array(nodes.length);
  function getWQ(i) {
    if (worldQ[i]) return worldQ[i];
    const q = localQ[i].clone();
    if (parent[i] >= 0) q.premultiply(getWQ(parent[i]));
    return (worldQ[i] = q);
  }
  for (let i = 0; i < nodes.length; i++) getWQ(i);
  const byName = new Map();
  nodes.forEach((n, i) => { if (n.name) byName.set(n.name, i); });
  return { parent, localQ, localP, worldQ, byName };
}

// Return local quaternion for node `idx` after applying world-space Euler/axis
// rotations `[ [ax,ay,az, angleRad], ... ]` on top of its rest bind pose.
function posedLocalQuat(rig, idx, worldRots) {
  const qRest = rig.localQ[idx].clone();
  if (!worldRots || !worldRots.length) return qRest;
  const par = rig.parent[idx];
  const qPar = par >= 0 ? rig.worldQ[par] : new THREE.Quaternion();
  const qParInv = qPar.clone().invert();
  const qDelta = new THREE.Quaternion();
  const qTmp = new THREE.Quaternion();
  const vAxis = new THREE.Vector3();
  for (const [ax, ay, az, ang] of worldRots) {
    if (!ang) continue;
    vAxis.set(ax, ay, az).normalize();
    qTmp.setFromAxisAngle(vAxis, ang);
    qDelta.premultiply(qTmp);
  }
  // par^-1 * deltaWorld * par * restLocal
  return qParInv.multiply(qDelta).multiply(qPar).multiply(qRest).normalize();
}

// World-space translation delta converted into parent's local frame (accounting for parent scale).
function posedLocalTrans(rig, nodes, idx, worldDelta) {
  const base = rig.localP[idx].clone();
  const par = rig.parent[idx];
  const s = (par >= 0 && nodes[par].scale) ? nodes[par].scale : [1, 1, 1];
  const qParInv = (par >= 0 ? rig.worldQ[par] : new THREE.Quaternion()).clone().invert();
  const d = new THREE.Vector3(...worldDelta).applyQuaternion(qParInv);
  d.x /= (s[0] || 1); d.y /= (s[1] || 1); d.z /= (s[2] || 1);
  return base.add(d);
}

function makeExtraAnimations(nodes) {
  const rig = buildRestWorldQuats(nodes);
  const find = (...names) => {
    for (const nm of names) {
      if (rig.byName.has(nm)) return rig.byName.get(nm);
    }
    return -1;
  };
  const B = {
    Hips: find('Hips'),
    SpineLow: find('Spine02', 'Spine'),
    SpineMid: find('Spine01'),
    SpineHi: find('Spine', 'Spine02'),
    Neck: find('neck', 'Neck'),
    Head: find('Head'),
    LArm: find('LeftArm'),
    LFore: find('LeftForeArm'),
    LHand: find('LeftHand'),
    RArm: find('RightArm'),
    RFore: find('RightForeArm'),
    RHand: find('RightHand'),
    LUpLeg: find('LeftUpLeg'),
    LLeg: find('LeftLeg'),
    RUpLeg: find('RightUpLeg'),
    RLeg: find('RightLeg'),
  };

  function sampleClip(name, times, poseAt) {
    const rotTracks = new Map();
    const posTracks = new Map();
    for (let ti = 0; ti < times.length; ti++) {
      const p = poseAt(times[ti], ti);
      if (p.rots) {
        for (const [bKey, rots] of Object.entries(p.rots)) {
          const idx = B[bKey];
          if (idx < 0) continue;
          if (!rotTracks.has(idx)) rotTracks.set(idx, new Float32Array(times.length * 4));
          const q = posedLocalQuat(rig, idx, rots);
          const arr = rotTracks.get(idx);
          arr[ti * 4] = q.x; arr[ti * 4 + 1] = q.y; arr[ti * 4 + 2] = q.z; arr[ti * 4 + 3] = q.w;
        }
      }
      if (p.hipsDelta && B.Hips >= 0) {
        if (!posTracks.has(B.Hips)) posTracks.set(B.Hips, new Float32Array(times.length * 3));
        const v = posedLocalTrans(rig, nodes, B.Hips, p.hipsDelta);
        const arr = posTracks.get(B.Hips);
        arr[ti * 3] = v.x; arr[ti * 3 + 1] = v.y; arr[ti * 3 + 2] = v.z;
      }
    }
    return { name, times: new Float32Array(times), rotTracks, posTracks };
  }

  // Note world axes for Grab3D models (facing +Z, Left=+X, Right=-X):
  //   Around +X: +ang pitches upright torso FORWARD (+Z), swings hanging limb BACK (-Z)
  //   Around +Z: -ang lowers LeftArm (+X) inward toward hip, +ang lowers RightArm (-X) inward
  const idleTimes = [0, 0.45, 0.9, 1.35, 1.8, 2.25, 2.7];
  const idle = sampleClip('idle', idleTimes, (t) => {
    const ph = (t / 2.7) * Math.PI * 2;
    const br = Math.sin(ph);
    const sw = Math.sin(ph * 0.5);
    return {
      hipsDelta: [sw * 0.012, br * 0.008, 0],
      rots: {
        Hips: [[0, 1, 0, sw * 0.03]],
        SpineLow: [[1, 0, 0, 0.03 + br * 0.02]],
        SpineMid: [[1, 0, 0, -0.02 - br * 0.025]],
        SpineHi: [[1, 0, 0, -0.02 - br * 0.015]],
        Neck: [[0, 1, 0, sw * 0.06]],
        Head: [[0, 1, 0, sw * 0.08], [1, 0, 0, -0.02 - br * 0.02]],
        LArm: [[0, 0, 1, -0.58 - br * 0.02], [1, 0, 0, -0.05]],
        LFore: [[1, 0, 0, -0.20 - br * 0.025], [0, 1, 0, -0.10]],
        LHand: [[0, 0, 1, 0.08], [0, 1, 0, -0.10]],
        RArm: [[0, 0, 1, 0.58 + br * 0.02], [1, 0, 0, -0.05]],
        RFore: [[1, 0, 0, -0.20 - br * 0.025], [0, 1, 0, 0.10]],
        RHand: [[0, 0, 1, -0.08], [0, 1, 0, 0.10]],
      },
    };
  });

  const fireTimes = [0, 0.08, 0.22, 0.45];
  const fire = sampleClip('rifle_fire', fireTimes, (t, i) => {
    const kick = i === 1 ? 1.0 : i === 2 ? 0.35 : 0.0;
    return {
      hipsDelta: [0, -0.03, -0.02 * kick],
      rots: {
        Hips: [[0, 1, 0, 0.14]],
        SpineLow: [[1, 0, 0, 0.10 - 0.08 * kick]],
        SpineMid: [[1, 0, 0, 0.06 - 0.10 * kick]],
        Head: [[1, 0, 0, -0.06 - 0.05 * kick], [0, 1, 0, -0.10]],
        LArm: [[0, 0, 1, -0.35], [1, 0, 0, -0.55 - 0.18 * kick]],
        LFore: [[1, 0, 0, -0.45]],
        RArm: [[0, 0, 1, 0.35], [1, 0, 0, -0.65 - 0.22 * kick]],
        RFore: [[1, 0, 0, -0.35]],
      },
    };
  });

  const hitTimes = [0, 0.12, 0.32, 0.55];
  const hit = sampleClip('hit_reaction', hitTimes, (t, i) => {
    const k = i === 1 ? 1.0 : i === 2 ? 0.4 : 0.0;
    return {
      hipsDelta: [0, -0.04 * k, -0.08 * k],
      rots: {
        Hips: [[1, 0, 0, -0.14 * k]],
        SpineLow: [[1, 0, 0, -0.22 * k], [0, 1, 0, 0.15 * k]],
        SpineMid: [[1, 0, 0, -0.18 * k]],
        Head: [[1, 0, 0, -0.32 * k], [0, 0, 1, 0.14 * k]],
        LArm: [[0, 0, 1, -0.18 + 0.35 * k], [1, 0, 0, -0.28 * k]],
        RArm: [[0, 0, 1, 0.18 - 0.35 * k], [1, 0, 0, -0.28 * k]],
      },
    };
  });

  const deathTimes = [0, 0.25, 0.58, 0.95];
  const death = sampleClip('death', deathTimes, (t, i) => {
    const k = [0, 0.35, 0.85, 1.0][i];
    return {
      hipsDelta: [0, -0.82 * k, -0.48 * k],
      rots: {
        Hips: [[1, 0, 0, -1.42 * k], [0, 0, 1, 0.18 * k]],
        SpineLow: [[1, 0, 0, -0.15 * k]],
        Head: [[1, 0, 0, -0.22 * k], [0, 1, 0, 0.24 * k]],
        LArm: [[0, 0, 1, -0.25 + 0.45 * k], [1, 0, 0, 0.35 * k]],
        LFore: [[1, 0, 0, -0.28 * k]],
        RArm: [[0, 0, 1, 0.25 - 0.40 * k], [1, 0, 0, 0.25 * k]],
        RFore: [[1, 0, 0, -0.22 * k]],
        LUpLeg: [[1, 0, 0, -0.25 * k], [0, 0, 1, -0.12 * k]],
        LLeg: [[1, 0, 0, 0.45 * k]],
        RUpLeg: [[1, 0, 0, -0.12 * k], [0, 0, 1, 0.14 * k]],
        RLeg: [[1, 0, 0, 0.25 * k]],
      },
    };
  });

  return [idle, fire, hit, death];
}

function optimizeFile({ file, hiTris, lodTris }) {
  const filePath = path.join(CHAR_DIR, file);
  const { json, bin } = readGLB(filePath);
  const origBytes = fs.statSync(filePath).size;

  // Build fresh binary buffer so orphaned 300k-tri geometry is completely dropped
  const chunks = [];
  let binOffset = 0;
  const newBufferViews = [];
  const newAccessors = [];

  function pushView(buf, target) {
    const pad = (4 - (binOffset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); binOffset += pad; }
    const view = { buffer: 0, byteOffset: binOffset, byteLength: buf.length };
    if (target) view.target = target;
    chunks.push(buf);
    binOffset += buf.length;
    const idx = newBufferViews.length;
    newBufferViews.push(view);
    return idx;
  }

  function pushTypedArray(typedArr, componentType, type, target, opts = {}) {
    const raw = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const bvIdx = pushView(raw, target);
    const acc = {
      bufferView: bvIdx,
      componentType,
      count: opts.count != null ? opts.count : (typedArr.length / TYPE_COMPS[type]),
      type,
    };
    if (opts.normalized) acc.normalized = true;
    if (opts.min) acc.min = opts.min;
    if (opts.max) acc.max = opts.max;
    const idx = newAccessors.length;
    newAccessors.push(acc);
    return idx;
  }

  // Copy an existing accessor cleanly into the new binary buffer (deduped)
  const copiedAcc = new Map();
  function copyOldAccessor(oldAccIdx) {
    if (copiedAcc.has(oldAccIdx)) return copiedAcc.get(oldAccIdx);
    const { arr, acc } = readAccessorArray(json, bin, oldAccIdx);
    const newIdx = pushTypedArray(arr, acc.componentType, acc.type, undefined, {
      count: acc.count,
      normalized: acc.normalized,
      min: acc.min,
      max: acc.max,
    });
    copiedAcc.set(oldAccIdx, newIdx);
    return newIdx;
  }

  // 1. Copy images
  const newImages = (json.images || []).map(im => {
    const out = { ...im };
    if (im.bufferView != null) {
      const oldBv = json.bufferViews[im.bufferView];
      const imgBuf = Buffer.from(bin.slice(oldBv.byteOffset || 0, (oldBv.byteOffset || 0) + oldBv.byteLength));
      out.bufferView = pushView(imgBuf);
    }
    return out;
  });

  // 2. Copy skin inverseBindMatrices
  const newSkins = (json.skins || []).map(sk => {
    const out = { ...sk };
    if (sk.inverseBindMatrices != null) {
      out.inverseBindMatrices = copyOldAccessor(sk.inverseBindMatrices);
    }
    return out;
  });

  // 3. Copy or simplify meshes
  const newMeshes = [];
  let newNodes;
  let hiActualTris = 0, lodActualTris = 0;

  if (ANIMS_ONLY) {
    newNodes = json.nodes.map(n => ({ ...n, children: n.children ? [...n.children] : undefined }));
    for (let mi = 0; mi < json.meshes.length; mi++) {
      const origMesh = json.meshes[mi];
      const isLod = !!(origMesh.name && /_lod$/i.test(origMesh.name));
      const prims = origMesh.primitives.map(prim => {
        const attributes = {};
        for (const [k, accIdx] of Object.entries(prim.attributes)) attributes[k] = copyOldAccessor(accIdx);
        const p = { attributes };
        if (prim.indices != null) {
          p.indices = copyOldAccessor(prim.indices);
          const tris = Math.floor(json.accessors[prim.indices].count / 3);
          if (isLod) lodActualTris += tris; else hiActualTris += tris;
        }
        if (prim.material != null) p.material = prim.material;
        if (prim.mode != null) p.mode = prim.mode;
        return p;
      });
      newMeshes.push({ name: origMesh.name, primitives: prims });
    }
  } else {
    const origLodNodes = new Set();
    json.nodes.forEach((n, i) => { if (n.name && /_lod$/i.test(n.name)) origLodNodes.add(i); });
    newNodes = json.nodes.map(n => ({
      ...n,
      children: n.children ? n.children.filter(c => !origLodNodes.has(c)) : undefined,
    }));
    const parentOf = new Array(newNodes.length).fill(-1);
    newNodes.forEach((n, i) => (n.children || []).forEach(c => { parentOf[c] = i; }));

    for (let mi = 0; mi < json.meshes.length; mi++) {
      const origMesh = json.meshes[mi];
      if (origMesh.name && /_lod$/i.test(origMesh.name)) continue;
      const hiPrims = [];
      const lodPrims = [];

      for (const prim of origMesh.primitives) {
        const attrsData = {};
        for (const [attrName, accIdx] of Object.entries(prim.attributes)) {
          attrsData[attrName] = readAccessorArray(json, bin, accIdx);
        }
        const posArr = attrsData.POSITION.arr;
        const idxInfo = readAccessorArray(json, bin, prim.indices);
        const srcIndices = idxInfo.arr instanceof Uint32Array ? idxInfo.arr : Uint32Array.from(idxInfo.arr);

        const [hiIdx] = MeshoptSimplifier.simplify(srcIndices, posArr, 3, hiTris * 3, 0.02);
        hiActualTris += Math.floor(hiIdx.length / 3);
        const hiCompact = compactPrimitive(attrsData, hiIdx);

        const [lodIdx] = MeshoptSimplifier.simplifySloppy
          ? MeshoptSimplifier.simplifySloppy(hiIdx, posArr, 3, null, Math.min(hiIdx.length, lodTris * 3), 0.15)
          : MeshoptSimplifier.simplify(hiIdx, posArr, 3, Math.min(hiIdx.length, lodTris * 3), 0.15);
        lodActualTris += Math.floor(lodIdx.length / 3);
        const lodCompact = compactPrimitive(attrsData, lodIdx);

        function buildPrim(compact) {
          const attributes = {};
          for (const [k, a] of Object.entries(compact.outAttrs)) {
            attributes[k] = pushTypedArray(a.arr, a.componentType, a.type, 34962, {
              count: a.count,
              normalized: a.normalized,
              min: a.min,
              max: a.max,
            });
          }
          const indices = pushTypedArray(compact.indices, compact.idxType, 'SCALAR', 34963, {
            count: compact.indices.length,
          });
          const p = { attributes, indices };
          if (prim.material != null) p.material = prim.material;
          if (prim.mode != null) p.mode = prim.mode;
          return p;
        }

        hiPrims.push(buildPrim(hiCompact));
        lodPrims.push(buildPrim(lodCompact));
      }

      const hiMeshIdx = newMeshes.length;
      newMeshes.push({ name: origMesh.name || ('Mesh' + mi), primitives: hiPrims });

      const lodMeshIdx = newMeshes.length;
      const lodName = (origMesh.name || ('Mesh' + mi)) + '_lod';
      newMeshes.push({ name: lodName, primitives: lodPrims });

      const origNodeCount = newNodes.length;
      for (let ni = 0; ni < origNodeCount; ni++) {
        const node = newNodes[ni];
        if (origLodNodes.has(ni)) { delete node.mesh; delete node.skin; continue; }
        if (node.mesh !== mi) continue;
        node.mesh = hiMeshIdx;
        const baseName = node.name || origMesh.name || ('Mesh' + mi);
        node.name = baseName;
        const lodNode = { name: baseName + '_lod', mesh: lodMeshIdx };
        if (node.skin != null) lodNode.skin = node.skin;
        if (node.translation) lodNode.translation = [...node.translation];
        if (node.rotation) lodNode.rotation = [...node.rotation];
        if (node.scale) lodNode.scale = [...node.scale];
        const lodNodeIdx = newNodes.length;
        newNodes.push(lodNode);
        const pIdx = parentOf[ni];
        if (pIdx >= 0) {
          newNodes[pIdx].children = newNodes[pIdx].children || [];
          newNodes[pIdx].children.push(lodNodeIdx);
        } else {
          json.scenes[json.scene || 0].nodes.push(lodNodeIdx);
        }
      }
    }
  }

  // 4. Copy existing Grab3D native animations (walk, run); regenerate procedural clips cleanly
  const PROCEDURAL_NAMES = new Set(['idle', 'rifle_fire', 'hit_reaction', 'death']);
  const existingNames = new Set();
  const newAnims = (json.animations || []).filter(a => !PROCEDURAL_NAMES.has((a.name || '').toLowerCase())).map(anim => {
    existingNames.add((anim.name || '').toLowerCase());
    return {
      name: anim.name,
      samplers: anim.samplers.map(s => ({
        input: copyOldAccessor(s.input),
        output: copyOldAccessor(s.output),
        interpolation: s.interpolation || 'LINEAR',
      })),
      channels: anim.channels.map(c => ({
        sampler: c.sampler,
        target: { ...c.target },
      })),
    };
  });

  // 5. Append idle, rifle_fire, hit_reaction, death clips
  const extras = makeExtraAnimations(newNodes);
  for (const clip of extras) {
    if (existingNames.has(clip.name.toLowerCase())) continue;
    const tMin = [clip.times[0]];
    const tMax = [clip.times[clip.times.length - 1]];
    const timeAcc = pushTypedArray(clip.times, 5126, 'SCALAR', undefined, {
      count: clip.times.length,
      min: tMin,
      max: tMax,
    });
    const samplers = [];
    const channels = [];
    for (const [nodeIdx, arr] of clip.rotTracks) {
      const outAcc = pushTypedArray(arr, 5126, 'VEC4', undefined, { count: clip.times.length });
      const sIdx = samplers.length;
      samplers.push({ input: timeAcc, output: outAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: sIdx, target: { node: nodeIdx, path: 'rotation' } });
    }
    for (const [nodeIdx, arr] of clip.posTracks) {
      const outAcc = pushTypedArray(arr, 5126, 'VEC3', undefined, { count: clip.times.length });
      const sIdx = samplers.length;
      samplers.push({ input: timeAcc, output: outAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: sIdx, target: { node: nodeIdx, path: 'translation' } });
    }
    newAnims.push({ name: clip.name, samplers, channels });
  }

  const outJson = {
    asset: { ...(json.asset || { version: '2.0' }), generator: 'PSION optimize_grab3d (Grab3D CC0 + meshoptimizer)' },
    scene: json.scene || 0,
    scenes: json.scenes,
    nodes: newNodes,
    materials: json.materials,
    meshes: newMeshes,
    textures: json.textures,
    images: newImages,
    samplers: json.samplers,
    skins: newSkins,
    animations: newAnims,
    accessors: newAccessors,
    bufferViews: newBufferViews,
    buffers: [{ byteLength: 0 }],
  };

  const outBytes = writeGLB(filePath, outJson, chunks);
  console.log(
    `[opt-grab3d] ${file}: ${(origBytes / 1e6).toFixed(2)}MB -> ${(outBytes / 1e6).toFixed(2)}MB ` +
    `| hi ${hiActualTris} tris, lod ${lodActualTris} tris | clips: ${newAnims.map(a => a.name).join(', ')}`
  );
}

(async () => {
  if (MeshoptSimplifier) await MeshoptSimplifier.ready;
  for (const t of TARGETS) optimizeFile(t);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
