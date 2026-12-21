// Headless verification: rewritten first-person rebel hand model structure,
// camera attachment, smaller/snappier proportions vs troop rigs, fluid
// animations (grab, push, throw, heavy_grab, heavy_throw), and preserved
// telekinesis physics + tether bindings.
// Run: node verify_rebel_hands.js  (auto-discovered by check.js)
const stub = require('./verify_stub.js');
stub.installDom();

stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js',
  'js/config.js', 'js/progression.js', 'js/player.js', 'js/tk.js',
]);
console.log('scripts loaded');

// Minimal scene + camera + physics world + TK stubs
globalThis.scene = new THREE.Scene();
globalThis.camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
camera.rotation.order = 'YXZ';
globalThis.renderer = { domElement: stub.makeCanvas() };
globalThis.heightAt = () => 0;
globalThis.heightGrad = () => ({ x: 0, z: 0 });
globalThis.forEachCollisionBox = () => {};
globalThis.propBodies = [];
globalThis.skillUnlocked = () => true;
globalThis.denySkill = () => {};
globalThis.audioStep = () => {};
globalThis.audioLand = () => {};
globalThis.audioGrab = () => {};
globalThis.audioThrow = () => {};
globalThis.audioShove = () => {};
globalThis.audioDenied = () => {};
globalThis.audioUi = () => {};
globalThis.audioLevelUp = () => {};
globalThis.uiSetLock = () => {};
globalThis.uiToast = () => {};
globalThis.uiDamageFlash = () => {};
globalThis.uiDeath = () => {};
globalThis.uiRespawned = () => {};
globalThis.uiSetTarget = () => {};
globalThis.uiSetEnergy = () => {};
globalThis.fxGrabBurst = () => {};
globalThis.fxReleasePuff = () => {};
globalThis.fxSparks = () => {};
globalThis.fxTkMotes = () => {};
globalThis.fxDashBurst = () => {};
globalThis.fxDashTrail = () => {};
globalThis.propHitMeshes = () => [];
globalThis.droneHitMeshes = () => [];
globalThis.droneAlive = () => false;
globalThis.invIsHeldProp = () => false;
globalThis.environmentShockwave = () => {};
globalThis.environmentTractor = () => {};
globalThis.shockwaveAimPoint = () => new THREE.Vector3(0, 1, -8);

resetProgress();
initPlayer();
initTK();

let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

function stepFrames(count, dt = 1 / 60, tStart = 0) {
  let t = tStart;
  for (let i = 0; i < count; i++) {
    t += dt;
    updateCamera(dt, t);
    updateViewmodel(dt, t);
  }
  camera.updateMatrixWorld(true);
  return t;
}

function allTransformsFinite(root) {
  let ok = true;
  root.traverse(o => {
    const p = o.position, r = o.rotation, s = o.scale;
    if (!Number.isFinite(p.x + p.y + p.z) ||
        !Number.isFinite(r.x + r.y + r.z) ||
        !Number.isFinite(s.x + s.y + s.z) ||
        s.x <= 0 || s.y <= 0 || s.z <= 0) {
      ok = false;
    }
  });
  return ok;
}

// 1. Continuous SkinnedMesh structure, Skeleton with named bones, watertight CCW manifold, FrontSide & proportions
check(!!fpHands && !!vmGroup && vmGroup.parent === camera,
  'rebel hands mount (vmGroup) is attached directly to first-person camera');
check(fpArms === null, 'legacy rigid GLB-baked fpArms retired cleanly');
check(fpHands.left.fingers.length === 4 && fpHands.right.fingers.length === 4,
  'both rebel hands have 4 articulated fingers (index, middle, ring, pinky)');
check(!!fpHands.left.thumb.cmc && !!fpHands.left.thumb.mcp && !!fpHands.left.thumb.ip &&
      !!fpHands.right.thumb.cmc && !!fpHands.right.thumb.mcp && !!fpHands.right.thumb.ip,
  'both rebel hands have 3-bone opposable thumbs (cmc, mcp, ip)');
check(fpHands.left.fingers.every(f => f.mcp && f.mcp.isBone && f.pip && f.pip.isBone && f.dip && f.dip.isBone) &&
      fpHands.right.fingers.every(f => f.mcp && f.mcp.isBone && f.pip && f.pip.isBone && f.dip && f.dip.isBone),
  'every finger is driven by named 3-stage MCP/PIP/DIP THREE.Bone chains');

// Natural first-person proportions smaller/leaner than troop scale
check(REBEL_HAND_CFG.forearmLen < 0.30 && REBEL_HAND_CFG.forearmRTop < 0.045 &&
      REBEL_HAND_CFG.palmW < 0.068 && REBEL_HAND_CFG.palmL < 0.080,
  `rebel proportions natural/leaner than troop scale (forearm=${REBEL_HAND_CFG.forearmLen}m, palmW=${REBEL_HAND_CFG.palmW}m)`);

let nonFrontSide = 0, skinnedCount = 0, primitiveMeshCount = 0;
const skinnedMeshes = [];
vmGroup.traverse(o => {
  if (o.isMesh) {
    if (o.material && o.material.side !== THREE.FrontSide) nonFrontSide++;
    if (o.userData && o.userData.isWeaponPart) return;
    if (o.isSkinnedMesh) {
      skinnedCount++;
      skinnedMeshes.push(o);
    } else {
      primitiveMeshCount++;
    }
  }
});
check(skinnedCount === 2 && primitiveMeshCount === 0 && nonFrontSide === 0,
  `hands use strictly 2 continuous SkinnedMeshes with 0 primitive hand meshes & THREE.FrontSide (skinned=${skinnedCount}, prim=${primitiveMeshCount}, badSide=${nonFrontSide})`);

// Inspect geometry topology, watertight manifold edges, signed volume (outward CCW), skin weights, and named bones
function auditSkinnedHand(arm, tag) {
  const sm = arm.skinnedMesh;
  const skel = arm.skeleton;
  const geo = sm && sm.geometry;
  if (!sm || !sm.isSkinnedMesh || !skel || !geo) return { ok: false, reason: 'missing SkinnedMesh/Skeleton' };

  const boneNames = skel.bones.map(b => b.name);
  const required = [
    `forearm_${tag}`, `wrist_${tag}`,
    `thumb_cmc_${tag}`, `thumb_mcp_${tag}`, `thumb_ip_${tag}`,
    `index_mcp_${tag}`, `index_pip_${tag}`, `index_dip_${tag}`,
    `middle_mcp_${tag}`, `middle_pip_${tag}`, `middle_dip_${tag}`,
    `ring_mcp_${tag}`, `ring_pip_${tag}`, `ring_dip_${tag}`,
    `pinky_mcp_${tag}`, `pinky_pip_${tag}`, `pinky_dip_${tag}`,
  ];
  const missingBones = required.filter(n => !boneNames.includes(n));

  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const uv  = geo.getAttribute('uv');
  const col = geo.getAttribute('color');
  const si  = geo.getAttribute('skinIndex');
  const sw  = geo.getAttribute('skinWeight');
  const idx = geo.index;

  let badWeight = 0, badIdx = 0, nonFiniteVert = 0;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
    if (!Number.isFinite(px + py + pz)) nonFiniteVert++;
    const w0 = sw.getX(i), w1 = sw.getY(i), w2 = sw.getZ(i), w3 = sw.getW(i);
    const sum = w0 + w1 + w2 + w3;
    if (!Number.isFinite(sum) || w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6 || w3 < -1e-6 || Math.abs(sum - 1) > 1e-3) {
      badWeight++;
    }
    const i0 = si.getX(i), i1 = si.getY(i), i2 = si.getZ(i), i3 = si.getW(i);
    if (i0 < 0 || i0 >= skel.bones.length || i1 < 0 || i1 >= skel.bones.length ||
        i2 < 0 || i2 >= skel.bones.length || i3 < 0 || i3 >= skel.bones.length) {
      badIdx++;
    }
  }

  // Watertight manifold edge & signed volume check
  const edgeDir = new Map();
  let signedVol6 = 0;
  const triCount = idx.count / 3;
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
    const pairs = [[a, b], [b, c], [c, a]];
    for (let k = 0; k < 3; k++) {
      const u = pairs[k][0], v = pairs[k][1];
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      const rec = edgeDir.get(key) || { fwd: 0, rev: 0 };
      if (u < v) rec.fwd++; else rec.rev++;
      edgeDir.set(key, rec);
    }
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    const cx1 = by * cz - bz * cy;
    const cy1 = bz * cx - bx * cz;
    const cz1 = bx * cy - by * cx;
    signedVol6 += ax * cx1 + ay * cy1 + az * cz1;
  }
  let boundaryEdges = 0, nonManifoldEdges = 0;
  for (const rec of edgeDir.values()) {
    if (rec.fwd === 1 && rec.rev === 1) continue;
    if (rec.fwd + rec.rev === 1) boundaryEdges++;
    else nonManifoldEdges++;
  }

  const mat = sm.material;
  const matOk = !!mat && mat.isMeshStandardMaterial && mat.side === THREE.FrontSide &&
                mat.vertexColors === true && !!mat.map && !!mat.roughnessMap && !!mat.bumpMap && !!mat.emissiveMap;

  return {
    ok: missingBones.length === 0 && !!nrm && !!uv && !!col &&
        nonFiniteVert === 0 && badWeight === 0 && badIdx === 0 &&
        boundaryEdges === 0 && nonManifoldEdges === 0 && signedVol6 > 0 && matOk,
    verts: pos.count,
    tris: triCount,
    bones: skel.bones.length,
    missingBones,
    nonFiniteVert,
    badWeight,
    badIdx,
    boundaryEdges,
    nonManifoldEdges,
    signedVol: signedVol6 / 6,
    matOk,
  };
}

const auditL = auditSkinnedHand(fpHands.left, 'L');
const auditR = auditSkinnedHand(fpHands.right, 'R');
check(auditL.ok,
  `left hand SkinnedMesh watertight CCW manifold & valid skinning (v=${auditL.verts}, t=${auditL.tris}, bones=${auditL.bones}, boundary=${auditL.boundaryEdges}, nonManifold=${auditL.nonManifoldEdges}, vol=${auditL.signedVol.toFixed(6)}, badW=${auditL.badWeight}, matOk=${auditL.matOk})`);
check(auditR.ok,
  `right hand SkinnedMesh watertight CCW manifold & valid skinning (v=${auditR.verts}, t=${auditR.tris}, bones=${auditR.bones}, boundary=${auditR.boundaryEdges}, nonManifold=${auditR.nonManifoldEdges}, vol=${auditR.signedVol.toFixed(6)}, badW=${auditR.badWeight}, matOk=${auditR.matOk})`);
check(allTransformsFinite(vmGroup), 'all initial hand & skeleton transforms finite with strictly positive scales (no negative-scale mirroring)');

// 2. Camera attachment: near-plane safety, FOV compensation, look inertia, & idle bone sway
let t = stepFrames(30, 1 / 60, 0);
check(fpHands.left.shoulder.position.z < -camera.near && fpHands.right.shoulder.position.z < -camera.near,
  `arms stay safely beyond camera near plane (zL=${fpHands.left.shoulder.position.z.toFixed(3)}, zR=${fpHands.right.shoulder.position.z.toFixed(3)})`);

// Idle sway drives wrist, forearm, and finger bone rotations smoothly over time
let minIdleWristX = 9, maxIdleWristX = -9, minIdleForeZ = 9, maxIdleForeZ = -9, minIdleIdxMcp = 9, maxIdleIdxMcp = -9;
for (let i = 0; i < 120; i++) {
  t = stepFrames(1, 1 / 60, t);
  const wx = fpHands.right.wristBone.rotation.x;
  const fz = fpHands.right.forearmBone.rotation.z;
  const im = fpHands.right.fingers[0].mcp.rotation.x;
  if (wx < minIdleWristX) minIdleWristX = wx;
  if (wx > maxIdleWristX) maxIdleWristX = wx;
  if (fz < minIdleForeZ) minIdleForeZ = fz;
  if (fz > maxIdleForeZ) maxIdleForeZ = fz;
  if (im < minIdleIdxMcp) minIdleIdxMcp = im;
  if (im > maxIdleIdxMcp) maxIdleIdxMcp = im;
}
check((maxIdleWristX - minIdleWristX) > 0.008 &&
      (maxIdleForeZ - minIdleForeZ) > 0.004 &&
      (maxIdleIdxMcp - minIdleIdxMcp) > 0.008,
  `idle sway procedurally animates wrist, forearm & finger bones (dWristX=${(maxIdleWristX - minIdleWristX).toFixed(4)}, dForeZ=${(maxIdleForeZ - minIdleForeZ).toFixed(4)}, dIdxMcp=${(maxIdleIdxMcp - minIdleIdxMcp).toFixed(4)})`);

const baseMountZ = fpHands.mount.position.z;
player.hover = true;
player.hoverFov = 8;
player.vel.set(0, 0, -80);
t = stepFrames(10, 1 / 60, t);
const hoverMountZ = fpHands.mount.position.z;
check(Math.abs(hoverMountZ - baseMountZ) > 0.005,
  `FOV compensation adjusts camera attachment smoothly (fov=${camera.fov.toFixed(1)}, baseZ=${baseMountZ.toFixed(4)} -> hoverZ=${hoverMountZ.toFixed(4)})`);
player.hover = false;
player.hoverFov = 0;
player.vel.set(0, 0, 0);
t = stepFrames(15, 1 / 60, t);

// Rapid mouse turn + landing shock stay bounded and finite
player.yaw += 0.6;
player.pitch -= 0.35;
fpTriggerImpulse('land', 1.0);
t = stepFrames(15, 1 / 60, t);
check(allTransformsFinite(vmGroup) && Math.abs(_fpSpr.swayX) < 0.05 && Math.abs(_fpSpr.dip) < 0.25,
  'inertial look sway and landing dip remain bounded and finite');
t = stepFrames(40, 1 / 60, t);

// Helper to sample peak deltas for an action directly from SkinnedMesh skeleton bones & rig pose
function sampleAction(name, strength = 1.0, setupFn = null, cleanupFn = null) {
  if (setupFn) setupFn();
  t = stepFrames(35, 1 / 60, t);
  const baseL = { ...fpHands.left.pose };
  const baseR = { ...fpHands.right.pose };
  const baseIdxMcpR = fpHands.right.fingers[0].mcp.rotation.x;
  const baseIdxPipR = fpHands.right.fingers[0].pip.rotation.x;
  const baseThumbMcpR = fpHands.right.thumb.mcp.rotation.x;
  fpTriggerImpulse(name, strength);
  const stats = {
    maxDzR: 0, minDzR: 0, maxDzL: 0, minDzL: 0,
    maxCurlR: -9, minCurlR: 9, maxSplayR: -9, maxSplayL: -9,
    maxWristXR: -9, minWristXR: 9, maxWristXL: -9,
    maxBoneWristXR: -9, minBoneWristXR: 9,
    maxBoneIdxMcpDelta: -9, minBoneIdxMcpDelta: 9,
    maxBoneIdxPipDelta: -9,
    maxBoneIdxSpreadR: -9, maxBoneIdxSpreadL: -9,
    maxBoneThumbDelta: -9,
    maxEmissive: 0, finite: true, nearSafe: true,
  };
  for (let i = 0; i < 45; i++) {
    t = stepFrames(1, 1 / 60, t);
    const pL = fpHands.left.pose, pR = fpHands.right.pose;
    const dzR = pR.pz - baseR.pz, dzL = pL.pz - baseL.pz;
    if (dzR > stats.maxDzR) stats.maxDzR = dzR;
    if (dzR < stats.minDzR) stats.minDzR = dzR;
    if (dzL > stats.maxDzL) stats.maxDzL = dzL;
    if (dzL < stats.minDzL) stats.minDzL = dzL;
    if (pR.curl > stats.maxCurlR) stats.maxCurlR = pR.curl;
    if (pR.curl < stats.minCurlR) stats.minCurlR = pR.curl;
    if (pR.splay > stats.maxSplayR) stats.maxSplayR = pR.splay;
    if (pL.splay > stats.maxSplayL) stats.maxSplayL = pL.splay;
    if (pR.wristX > stats.maxWristXR) stats.maxWristXR = pR.wristX;
    if (pR.wristX < stats.minWristXR) stats.minWristXR = pR.wristX;
    if (pL.wristX > stats.maxWristXL) stats.maxWristXL = pL.wristX;

    // Sample live THREE.Bone rotations directly:
    // Palmar flexion curls fingers toward -Y via negative rotation.x; lateral splay spreads fingers via rotation.y
    const bwR = fpHands.right.wristBone.rotation.x;
    const dMcp = baseIdxMcpR - fpHands.right.fingers[0].mcp.rotation.x;
    const dPip = baseIdxPipR - fpHands.right.fingers[0].pip.rotation.x;
    const dThm = Math.abs(fpHands.right.thumb.mcp.rotation.x - baseThumbMcpR);
    const spR = Math.abs(fpHands.right.fingers[0].mcp.rotation.y - fpHands.right.fingers[3].mcp.rotation.y);
    const spL = Math.abs(fpHands.left.fingers[0].mcp.rotation.y - fpHands.left.fingers[3].mcp.rotation.y);
    if (bwR > stats.maxBoneWristXR) stats.maxBoneWristXR = bwR;
    if (bwR < stats.minBoneWristXR) stats.minBoneWristXR = bwR;
    if (dMcp > stats.maxBoneIdxMcpDelta) stats.maxBoneIdxMcpDelta = dMcp;
    if (dMcp < stats.minBoneIdxMcpDelta) stats.minBoneIdxMcpDelta = dMcp;
    if (dPip > stats.maxBoneIdxPipDelta) stats.maxBoneIdxPipDelta = dPip;
    if (dThm > stats.maxBoneThumbDelta) stats.maxBoneThumbDelta = dThm;
    if (spR > stats.maxBoneIdxSpreadR) stats.maxBoneIdxSpreadR = spR;
    if (spL > stats.maxBoneIdxSpreadL) stats.maxBoneIdxSpreadL = spL;

    if (fpHands.mats.glow.emissiveIntensity > stats.maxEmissive) stats.maxEmissive = fpHands.mats.glow.emissiveIntensity;
    if (!allTransformsFinite(vmGroup)) stats.finite = false;
    if (fpHands.left.shoulder.position.z >= -camera.near || fpHands.right.shoulder.position.z >= -camera.near) {
      stats.nearSafe = false;
    }
  }
  if (cleanupFn) cleanupFn();
  t = stepFrames(45, 1 / 60, t);
  stats.settledIdle = !fpHands.action.active && fpHands.action.name === 'idle';
  return stats;
}

// 3. Verify all 5 required TK animations drive Skeleton bones cleanly: grab, push, throw, heavy_grab, heavy_throw
const stGrab = sampleAction('grab', 0.9);
check(stGrab.finite && stGrab.nearSafe && stGrab.settledIdle &&
      stGrab.maxCurlR > 0.65 && stGrab.maxBoneIdxMcpDelta > 0.25 && stGrab.maxBoneIdxPipDelta > 0.25 &&
      stGrab.maxBoneThumbDelta > 0.08 && stGrab.maxEmissive > 0.4,
  `grab drives finger MCP/PIP & thumb bones into claw curl (curl=${stGrab.maxCurlR.toFixed(2)}, dMcp=${stGrab.maxBoneIdxMcpDelta.toFixed(2)}, dPip=${stGrab.maxBoneIdxPipDelta.toFixed(2)})`);

const stPush = sampleAction('push', 1.0);
check(stPush.finite && stPush.nearSafe && stPush.settledIdle &&
      stPush.minDzR < -0.08 && stPush.maxSplayR > 0.55 &&
      stPush.maxBoneWristXR > 0.40 && stPush.maxBoneIdxSpreadR > 0.35,
  `push drives wristBone extension & finger bone splay (minDzR=${stPush.minDzR.toFixed(3)}, boneWristX=${stPush.maxBoneWristXR.toFixed(2)}, boneSpread=${stPush.maxBoneIdxSpreadR.toFixed(2)})`);

const stThrow = sampleAction('throw', 1.1);
check(stThrow.finite && stThrow.nearSafe && stThrow.settledIdle &&
      stThrow.minDzR < -0.09 && stThrow.minBoneWristXR < -0.15 && stThrow.maxBoneIdxSpreadR > 0.30,
  `throw drives wristBone snap flexion & finger bone release (minDzR=${stThrow.minDzR.toFixed(3)}, minBoneWristX=${stThrow.minBoneWristXR.toFixed(2)})`);

const stHeavyGrab = sampleAction('heavy_grab', 1.25);
check(stHeavyGrab.finite && stHeavyGrab.nearSafe && stHeavyGrab.settledIdle &&
      stHeavyGrab.minDzL < -0.035 && stHeavyGrab.minDzR < -0.035 &&
      stHeavyGrab.maxCurlR > 0.78 && stHeavyGrab.maxBoneIdxMcpDelta > 0.35,
  `heavy_grab engages both hands symmetrically in deep bone-driven vice clamp (minDzL=${stHeavyGrab.minDzL.toFixed(3)}, minDzR=${stHeavyGrab.minDzR.toFixed(3)}, dMcp=${stHeavyGrab.maxBoneIdxMcpDelta.toFixed(2)})`);

const stHeavyThrow = sampleAction('heavy_throw', 1.35);
check(stHeavyThrow.finite && stHeavyThrow.nearSafe && stHeavyThrow.settledIdle &&
      stHeavyThrow.minDzL < -0.11 && stHeavyThrow.minDzR < -0.11 &&
      stHeavyThrow.maxSplayL > 0.65 && stHeavyThrow.maxSplayR > 0.65 &&
      stHeavyThrow.maxBoneIdxSpreadL > 0.40 && stHeavyThrow.maxBoneIdxSpreadR > 0.40 &&
      Math.abs(stHeavyThrow.minDzL) > Math.abs(stThrow.minDzL) * 2,
  `heavy_throw delivers explosive two-handed heave & dual finger bone splay (minDzL=${stHeavyThrow.minDzL.toFixed(3)}, spreadL=${stHeavyThrow.maxBoneIdxSpreadL.toFixed(2)}, spreadR=${stHeavyThrow.maxBoneIdxSpreadR.toFixed(2)})`);

// Sustained heavy hold engages left arm far more than standard light hold
const mockBody = () => ({
  type: CANNON.Body.DYNAMIC,
  position: new THREE.Vector3(0, 1.5, -6),
  velocity: new THREE.Vector3(),
  angularVelocity: new THREE.Vector3(),
  quaternion: new THREE.Quaternion(),
  shapes: [{ halfExtents: { x: 0.5, y: 0.5, z: 0.5 } }],
  allowSleep: true,
  collisionFilterMask: -1,
  wakeUp() {},
});

// 4. Verify TK integration: grab -> throw, push, heavy struct_root grab -> heavy throw, and tether preserved
const propRec = { type: 'crate', mass: 12, body: mockBody(), dead: false };
tk.energy = 100;
seizeTarget({ kind: 'prop', rec: propRec, body: propRec.body, point: propRec.body.position.clone() });
check(!!tk.held && fpHands.action.active && fpHands.action.name === 'grab',
  'TK seizeTarget on standard prop triggers "grab" animation and binds tk.held');
t = stepFrames(25, 1 / 60, t);
const lightHoldL = fpHands.blend.holdL;
releaseHeldThrow();
check(tk.held === null && fpHands.action.active && fpHands.action.name === 'throw' && propRec.body.velocity.length() > 3,
  'TK releaseHeldThrow fires "throw" animation and preserves launch velocity');

tk.shockCd = 0;
tk.energy = 100;
tk.target = null;
tryShove();
check(fpHands.action.active && fpHands.action.name === 'push',
  'TK tryShove triggers "push" animation');

// Heavy building root grab & throw via STRUCTURAL_ASSEMBLIES stub
const rootBody = mockBody();
rootBody.position.set(0, 6, -16);
let rootGrabbed = false, rootReleased = false;
globalThis.STRUCTURAL_ASSEMBLIES = {
  grabBuildingRoot(asm) {
    rootGrabbed = true;
    asm.rootHeld = true;
    asm.rootBody = rootBody;
    return { body: rootBody, mass: 1800, dims: [10, 12, 10] };
  },
  releaseBuildingRoot(asm, lv) {
    rootReleased = true;
    asm.rootHeld = false;
    asm.lastReleaseSpeed = lv.length();
  },
};
const mockAsm = { building: { w: 10, d: 10 }, roofY: 12, totalMass: 1800, rootHeld: false };
if (typeof prog !== 'undefined') prog.level = 21;
tk.energy = 100;
seizeTarget({ kind: 'struct_root', rec: mockAsm, assembly: mockAsm, body: rootBody, point: rootBody.position.clone() });
check(rootGrabbed && tk.held && tk.held.kind === 'struct_root' && fpHands.action.name === 'heavy_grab',
  'TK struct_root grab triggers "heavy_grab" animation and preserves heavy root hold');
t = stepFrames(35, 1 / 60, t);
check(fpHands.blend.heavyHold > 0.8 && fpHands.blend.holdL > lightHoldL + 0.5,
  `sustained heavy hold engages two-handed brace (heavyHold=${fpHands.blend.heavyHold.toFixed(2)}, holdL=${fpHands.blend.holdL.toFixed(2)})`);
releaseHeldThrow();
check(rootReleased && tk.held === null && fpHands.action.name === 'heavy_throw' &&
      mockAsm.lastReleaseSpeed > 0 && mockAsm.lastReleaseSpeed <= 8.6,
  `TK struct_root throw triggers "heavy_throw" and preserves <=8.5m/s mass cap (spd=${mockAsm.lastReleaseSpeed.toFixed(2)}m/s)`);

// Tether arm + launch preserved
const tetherProp = { type: 'crate', mass: 10, body: mockBody(), dead: false };
tetherProp.body.position.set(0, 1.5, -8);
tk.energy = 100;
tk.target = { kind: 'prop', rec: tetherProp, body: tetherProp.body, point: tetherProp.body.position.clone(), dist: 8 };
_targetUpdatedAt = nowSec();
tryTether();
check(!!tk.tetherSrc && tk.tetherSrc.rec === tetherProp,
  'Shift+LMB tryTether first click arms tk.tetherSrc cleanly');
tk.target = { kind: 'prop', rec: propRec, body: propRec.body, point: new THREE.Vector3(4, 1.5, -10), dist: 10 };
_targetUpdatedAt = nowSec();
tryTether();
check(!!tk.held && !!tk.held.tether && tk.tetherSrc === null && fpHands.action.name === 'push',
  'Shift+LMB tryTether second click launches tether flight and triggers snap push animation');

console.log(fail === 0 ? '\nALL REBEL HANDS CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);
