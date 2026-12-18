// Headless verification: upgraded multi-part PBR gun & club weapons,
// procedural CanvasTexture PBR maps on MeshStandardMaterial, direct right-hand
// wrist bone / grip pivot parenting (idle sway + sprint bob), equip/holster
// transitions, gun firing recoil + slide blowback + muzzle flash, club melee
// wind-up/strike/follow-through swing arcs, and automatic weapon tucking/holstering
// across all 5 telekinesis abilities (grab, push, throw, heavy_grab, heavy_throw).
// Run: node verify_weapons.js  (auto-discovered by check.js)
const stub = require('./verify_stub.js');
stub.installDom();

stub.loadScripts([
  'lib/three.min.js', 'lib/cannon.js', 'js/config.js', 'js/progression.js',
]);
globalThis.charMat = (spec, opt) => new THREE.MeshStandardMaterial({
  color: (spec && spec.base) || 0x888888,
  roughness: (opt && opt.roughness) || 0.8,
  metalness: (opt && opt.metalness) || 0.1,
  side: THREE.FrontSide,
});
stub.loadScripts([
  'js/characters.js', 'js/enemies.js', 'js/player.js', 'js/tk.js',
]);
console.log('scripts loaded');

// Minimal scene + camera + stubs
globalThis.scene = new THREE.Scene();
globalThis.camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
camera.rotation.order = 'YXZ';
globalThis.renderer = { domElement: stub.makeCanvas() };
globalThis.heightAt = () => 0;
globalThis.heightGrad = () => ({ x: 0, z: 0 });
globalThis.forEachCollisionBox = () => {};
globalThis.propBodies = [];
globalThis.cars = [];
globalThis.skillUnlocked = () => true;
globalThis.denySkill = () => {};
let shootAudioCount = 0, swingAudioCount = 0, hitAudioCount = 0, equipAudioCount = 0;
let muzzleFxCount = 0, impactFxCount = 0, sparkFxCount = 0;
globalThis.audioStep = () => {};
globalThis.audioLand = () => {};
globalThis.audioGrab = () => {};
globalThis.audioThrow = () => {};
globalThis.audioShove = () => {};
globalThis.audioDenied = () => {};
globalThis.audioUi = () => {};
globalThis.audioLevelUp = () => {};
globalThis.audioBreak = () => {};
globalThis.audioShoot = () => { shootAudioCount++; };
globalThis.audioClubSwing = () => { swingAudioCount++; };
globalThis.audioClubHit = () => { hitAudioCount++; };
globalThis.audioWeaponEquip = () => { equipAudioCount++; };
globalThis.uiSetLock = () => {};
globalThis.uiToast = () => {};
globalThis.uiDamageFlash = () => {};
globalThis.uiDeath = () => {};
globalThis.uiRespawned = () => {};
globalThis.uiSetTarget = () => {};
globalThis.uiSetEnergy = () => {};
globalThis.fxGrabBurst = () => {};
globalThis.fxReleasePuff = () => {};
globalThis.fxSparks = () => { sparkFxCount++; };
globalThis.fxImpact = () => { impactFxCount++; };
globalThis.fxMuzzle = () => { muzzleFxCount++; };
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

function auditSubtree(root) {
  let meshes = 0, badSide = 0, badScale = 0, nonFinite = 0;
  root.traverse(o => {
    const p = o.position, r = o.rotation, s = o.scale;
    if (!Number.isFinite(p.x + p.y + p.z) || !Number.isFinite(r.x + r.y + r.z) || !Number.isFinite(s.x + s.y + s.z)) {
      nonFinite++;
    }
    if (s.x <= 0 || s.y <= 0 || s.z <= 0) badScale++;
    if (o.isMesh) {
      meshes++;
      if (o.material && o.material.side !== THREE.FrontSide) badSide++;
    }
  });
  return { meshes, badSide, badScale, nonFinite };
}

// 1. Multi-part silhouettes, THREE.FrontSide, positive scales & procedural CanvasTexture PBR maps
check(!!fpWeapon && !!fpWeapon.pivot && !!fpWeapon.gun && !!fpWeapon.club,
  'first-person weapon controller, grip pivot, gun, and club initialized');

const gunAudit = auditSubtree(fpWeapon.gun.root);
const clubAudit = auditSubtree(fpWeapon.club.root);
check(gunAudit.meshes >= 16 && gunAudit.badSide === 0 && gunAudit.badScale === 0 && gunAudit.nonFinite === 0,
  `gun has rich multi-part silhouette with FrontSide & positive scales (meshes=${gunAudit.meshes}, badSide=${gunAudit.badSide}, badScale=${gunAudit.badScale})`);
check(clubAudit.meshes >= 12 && clubAudit.badSide === 0 && clubAudit.badScale === 0 && clubAudit.nonFinite === 0,
  `club has rich multi-part silhouette with FrontSide & positive scales (meshes=${clubAudit.meshes}, badSide=${clubAudit.badSide}, badScale=${clubAudit.badScale})`);

// Verify procedural CanvasTexture PBR materials on MeshStandardMaterial
const wm = fpWeapon.mats;
const pbrKeys = ['gunmetal', 'polymer', 'scratchedSteel', 'wood', 'gripTape'];
let pbrOk = true;
for (const k of pbrKeys) {
  const m = wm[k];
  const ok = !!m && m.isMeshStandardMaterial && m.side === THREE.FrontSide &&
    !!m.map && m.map.isCanvasTexture &&
    !!m.roughnessMap && m.roughnessMap.isCanvasTexture &&
    !!m.bumpMap && m.bumpMap.isCanvasTexture &&
    m.bumpScale > 0;
  if (!ok) pbrOk = false;
}
check(pbrOk && wm.gunmetal.metalness >= 0.8 && wm.scratchedSteel.metalness >= 0.8 &&
      wm.polymer.metalness <= 0.15 && wm.wood.metalness <= 0.1,
  'all 5 weapon PBR materials use MeshStandardMaterial + procedural CanvasTexture map/roughnessMap/bumpMap with authentic metalness split');

// Verify upgraded enemy pistol/baton/club rigs in enemies.js
const enfRig = buildEnforcerRig();
const copRig = buildCopRig();
const rebRig = buildRebelMeleeRig();
const copGunAudit = auditSubtree(copRig.weaponGroup);
const rebClubAudit = auditSubtree(rebRig.weaponGroup);
check(copGunAudit.meshes >= 6 && rebClubAudit.meshes >= 6 && !!enfRig.weapon && copGunAudit.badSide === 0 && rebClubAudit.badSide === 0,
  `enemy pistol & club/baton rigs upgraded to multi-part PBR silhouettes (copGun=${copGunAudit.meshes}, rebelClub=${rebClubAudit.meshes})`);

// 2. Direct parenting to first-person right hand wrist bone / grip pivot
check(fpWeapon.pivot.parent === fpHands.right.wristBone &&
      fpWeapon.gun.root.parent === fpWeapon.pivot &&
      fpWeapon.club.root.parent === fpWeapon.pivot,
  'both gun and club are parented directly to fpHands.right.wristBone via weaponGripPivot_R');

// 3. Equip / holster transitions + idle sway & sprint bob inheritance
let t = stepFrames(15, 1 / 60, 0);
check(fpWeapon.active === 'none' && !fpWeapon.gun.root.visible && !fpWeapon.club.root.visible,
  'weapons start cleanly holstered (hands free for default TK)');

fpEquipWeapon('gun');
check(fpWeapon.desired === 'gun' && fpWeapon.transition === 'drawing' && equipAudioCount >= 1,
  'equip gun initiates smooth draw transition and audio cue');
t = stepFrames(6, 1 / 60, t);
const midDrawW = fpWeapon.equipW;
t = stepFrames(20, 1 / 60, t);
check(midDrawW > 0.05 && midDrawW < 0.98 && fpWeapon.equipW === 1 && fpWeapon.transition === 'idle' &&
      fpWeapon.gun.root.visible && !fpWeapon.club.root.visible,
  `gun equip transition interpolates smoothly to ready (midW=${midDrawW.toFixed(2)} -> 1.00)`);

// Measure natural idle sway movement on gun world position (inherited from wristBone / mount)
const wpPos = new THREE.Vector3();
let minIdleY = 99, maxIdleY = -99;
for (let i = 0; i < 90; i++) {
  t = stepFrames(1, 1 / 60, t);
  fpWeapon.gun.muzzleMarker.getWorldPosition(wpPos);
  if (wpPos.y < minIdleY) minIdleY = wpPos.y;
  if (wpPos.y > maxIdleY) maxIdleY = wpPos.y;
}
const idleSpan = maxIdleY - minIdleY;

// Measure sprint bob movement on gun world position
player.grounded = true;
player.vel.set(0, 0, -14);
keys['ShiftLeft'] = true;
let minSprintY = 99, maxSprintY = -99, minSprintX = 99, maxSprintX = -99;
for (let i = 0; i < 60; i++) {
  t = stepFrames(1, 1 / 60, t);
  fpWeapon.gun.muzzleMarker.getWorldPosition(wpPos);
  if (wpPos.y < minSprintY) minSprintY = wpPos.y;
  if (wpPos.y > maxSprintY) maxSprintY = wpPos.y;
  if (wpPos.x < minSprintX) minSprintX = wpPos.x;
  if (wpPos.x > maxSprintX) maxSprintX = wpPos.x;
}
const sprintSpanY = maxSprintY - minSprintY;
const sprintSpanX = maxSprintX - minSprintX;
keys['ShiftLeft'] = false;
player.vel.set(0, 0, 0);
t = stepFrames(25, 1 / 60, t);
check(idleSpan > 0.005 && sprintSpanY > idleSpan * 1.3 && sprintSpanX > 0.008,
  `right-hand bone parenting carries gun naturally through idle sway (dY=${idleSpan.toFixed(4)}) and sprint bob (dY=${sprintSpanY.toFixed(4)}, dX=${sprintSpanX.toFixed(4)})`);

// Index finger extends onto pistol trigger while ring/pinky wrap tightly around grip
const idxGunMcp = Math.abs(fpHands.right.fingers[0].mcp.rotation.x);
const midGunMcp = Math.abs(fpHands.right.fingers[1].mcp.rotation.x);
check(midGunMcp > idxGunMcp + 0.20,
  `right-hand skeleton adapts grip pose (middle wrap=${midGunMcp.toFixed(2)} > trigger index=${idxGunMcp.toFixed(2)})`);

// 4. Gun firing recoil, reciprocating slide blowback, muzzle flash, & enemy hitscan damage
let enemyDmgRecv = 0;
const mockEnemy = {
  dead: false, hp: 100, radius: 0.6,
  body: { position: new THREE.Vector3(player.pos.x, player.pos.y + 1.5, player.pos.z - 10), velocity: new THREE.Vector3() },
};
enemies.length = 0;
enemies.push(mockEnemy);
const origDmgEnemy = globalThis.damageEnemy;
globalThis.damageEnemy = (e, dmg) => { enemyDmgRecv += dmg; e.hp -= dmg; };

const slideRestZ = fpWeapon.gun.slideRestZ;
const fired = fpFireGun();
let maxSlideDelta = 0, maxRecoil = 0, maxPitch = 0, sawFlash = false, maxLight = 0;
for (let i = 0; i < 20; i++) {
  if (fpWeapon.gun.muzzleFlash.visible) sawFlash = true;
  if (fpWeapon.gun.muzzleLight.intensity > maxLight) maxLight = fpWeapon.gun.muzzleLight.intensity;
  t = stepFrames(1, 1 / 60, t);
  const sd = fpWeapon.gun.slide.position.z - slideRestZ;
  if (sd > maxSlideDelta) maxSlideDelta = sd;
  if (fpWeapon.fireRec > maxRecoil) maxRecoil = fpWeapon.fireRec;
  if (fpWeapon.firePitch > maxPitch) maxPitch = fpWeapon.firePitch;
}
const slideReturned = Math.abs(fpWeapon.gun.slide.position.z - slideRestZ) < 0.001;
const flashOff = !fpWeapon.gun.muzzleFlash.visible && fpWeapon.gun.muzzleLight.intensity === 0;
check(fired && maxSlideDelta > 0.025 && slideReturned && sawFlash && maxLight > 2.5 && flashOff &&
      maxRecoil > 0.25 && maxPitch > 0.15 && shootAudioCount >= 1 && muzzleFxCount >= 1 && enemyDmgRecv >= 20,
  `gun fire delivers recoil (${maxRecoil.toFixed(2)}), slide blowback (dZ=${maxSlideDelta.toFixed(4)}m -> battery), muzzle flash (${maxLight.toFixed(1)} -> off) & hitscan dmg (${enemyDmgRecv})`);

// 5. Switch to Club -> verify equip transition & wind-up / strike / follow-through melee swing arc
fpEquipWeapon('club');
t = stepFrames(35, 1 / 60, t);
check(fpWeapon.active === 'club' && fpWeapon.equipW === 1 && fpWeapon.club.root.visible && !fpWeapon.gun.root.visible,
  'switching gun -> club smoothly holsters gun and draws club');

// Place mock enemy within melee reach
mockEnemy.body.position.set(player.pos.x, player.pos.y + 1.5, player.pos.z - 2.2);
let clubPushCount = 0;
const origEnemyPush = globalThis.enemyPush;
globalThis.enemyPush = (e, vx, vy, vz, dmg) => { clubPushCount++; enemyDmgRecv += dmg; };

const restArmPx = fpHands.right.pose.px;
const restArmPy = fpHands.right.pose.py;
const swung = fpSwingClub();
let sawWindup = false, sawStrike = false, sawFollow = false;
let windMaxPx = -9, windMaxPy = -9, strikeMinPx = 9, minWristStrike = 9;
for (let i = 0; i < 36; i++) {
  t = stepFrames(1, 1 / 60, t);
  if (fpWeapon.swingPhase === 'windup') {
    sawWindup = true;
    if (fpHands.right.pose.px > windMaxPx) windMaxPx = fpHands.right.pose.px;
    if (fpHands.right.pose.py > windMaxPy) windMaxPy = fpHands.right.pose.py;
  } else if (fpWeapon.swingPhase === 'strike') {
    sawStrike = true;
    if (fpHands.right.pose.px < strikeMinPx) strikeMinPx = fpHands.right.pose.px;
    if (fpHands.right.wristBone.rotation.x < minWristStrike) minWristStrike = fpHands.right.wristBone.rotation.x;
  } else if (fpWeapon.swingPhase === 'followthrough') {
    sawFollow = true;
  }
}
const swingDone = !fpWeapon.swingActive && fpWeapon.swingPhase === 'idle';
check(swung && sawWindup && sawStrike && sawFollow && swingDone &&
      windMaxPx > restArmPx + 0.03 && windMaxPy > restArmPy + 0.04 &&
      strikeMinPx < restArmPx - 0.05 && clubPushCount >= 1 && swingAudioCount >= 1,
  `club melee swing executes wind-up (+x/+y), diagonal strike slash (-x), follow-through & melee hit (windDx=${(windMaxPx - restArmPx).toFixed(3)}, strikeDx=${(strikeMinPx - restArmPx).toFixed(3)}, hits=${clubPushCount})`);

// Restore enemy hooks
globalThis.damageEnemy = origDmgEnemy;
globalThis.enemyPush = origEnemyPush;
enemies.length = 0;

// 6. Automatic weapon tucking/holstering across ALL 5 telekinesis abilities + sustained hold + auto re-draw
fpEquipWeapon('gun');
t = stepFrames(35, 1 / 60, t);
const tkAbilities = ['grab', 'push', 'throw', 'heavy_grab', 'heavy_throw'];
let allTkTucked = true;
const tuckSummary = [];
for (const ab of tkAbilities) {
  fpTriggerImpulse(ab, 1.1);
  let peakTuck = 0, hidDuringTk = false;
  for (let i = 0; i < 20; i++) {
    t = stepFrames(1, 1 / 60, t);
    if (fpWeapon.tkTuck > peakTuck) peakTuck = fpWeapon.tkTuck;
    if (!fpWeapon.gun.root.visible) hidDuringTk = true;
  }
  // Wait for TK action & grace window to expire so weapon automatically re-draws
  t = stepFrames(55, 1 / 60, t);
  const redrawn = fpWeapon.tkTuck < 0.08 && fpWeapon.gun.root.visible && fpWeapon.active === 'gun';
  tuckSummary.push(`${ab}:${peakTuck.toFixed(2)}/${redrawn ? 'ok' : 'FAIL'}`);
  if (peakTuck < 0.85 || !hidDuringTk || !redrawn) allTkTucked = false;
}
check(allTkTucked, `automatic weapon tucking & re-draw verified across all 5 TK abilities (${tuckSummary.join(', ')})`);

// Verify sustained TK hold keeps weapon tucked continuously until released
const mockProp = {
  type: 'crate', mass: 12, dead: false,
  body: {
    type: CANNON.Body.DYNAMIC,
    position: new THREE.Vector3(0, 1.5, -6),
    velocity: new THREE.Vector3(),
    angularVelocity: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    shapes: [{ halfExtents: { x: 0.5, y: 0.5, z: 0.5 } }],
    allowSleep: true, collisionFilterMask: -1, wakeUp() {},
  },
};
tk.energy = 100;
seizeTarget({ kind: 'prop', rec: mockProp, body: mockProp.body, point: mockProp.body.position.clone() });
t = stepFrames(40, 1 / 60, t);
const tuckedWhileHeld = fpWeapon.tkTuck > 0.95 && !fpWeapon.gun.root.visible;
releaseHeldThrow();
t = stepFrames(75, 1 / 60, t);
const redrawnAfterRelease = fpWeapon.tkTuck < 0.08 && fpWeapon.gun.root.visible;
check(tuckedWhileHeld && redrawnAfterRelease,
  `sustained TK hold keeps weapon tucked (tuck=${tuckedWhileHeld}) and auto-redraws after throw (redrawn=${redrawnAfterRelease})`);

// Holster cleanly back to none
fpEquipWeapon('none');
t = stepFrames(25, 1 / 60, t);
check(fpWeapon.active === 'none' && fpWeapon.equipW === 0 && !fpWeapon.gun.root.visible && !fpWeapon.club.root.visible,
  'explicit holster returns cleanly to bare TK hands');

// Final full-hierarchy finiteness & positive scale check
const fullAudit = auditSubtree(vmGroup);
check(fullAudit.badSide === 0 && fullAudit.badScale === 0 && fullAudit.nonFinite === 0,
  `entire viewmodel hierarchy remains FrontSide, strictly positive scale, and finite (meshes=${fullAudit.meshes})`);

console.log(fail === 0 ? '\nALL WEAPON CHECKS PASSED' : `\n${fail} FAILURES`);
process.exit(fail ? 1 : 0);
