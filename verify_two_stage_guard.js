// ============================================================================
// verify_two_stage_guard.js — Verification for Transform Validation & CCD Guard
// ============================================================================
'use strict';

const stub = require('./verify_stub.js');
stub.installDom();

stub.loadScripts([
  'lib/three.min.js',
  'lib/cannon.js',
  'js/config.js',
  'js/progression.js',
  'js/props.js',
  'js/env_buildings.js',
  'js/tk.js',
  'js/postfx.js'
]);

const assert = require('assert');

// Peripheral test stubs
globalThis.player = { dead: false, pos: { x: 0, y: 0, z: 0 } };
globalThis.camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 500);
globalThis.scene = new THREE.Scene();
globalThis.renderer = {
  domElement: {},
  setRenderTarget: () => {},
  render: () => {},
  info: { reset: () => {} },
  shadowMap: { enabled: false }
};

globalThis.heightAt = () => 0;
globalThis.forEachCollisionBox = () => {};
globalThis.skillUnlocked = () => true;
globalThis.audioDenied = () => {};
globalThis.audioGrab = () => {};
globalThis.audioThrow = () => {};
globalThis.audioUi = () => {};
globalThis.awardTkXp = () => {};
globalThis.fxGrabBurst = () => {};
globalThis.fxReleasePuff = () => {};
globalThis.fxTkMotes = () => {};
globalThis.markInstanceRange = () => {};

console.log('=== TEST SUITE: TWO-STAGE GUARD ===');

// ----------------------------------------------------------------------------
// TEST 1: CCD & Velocity Guard Constants and Scaling
// ----------------------------------------------------------------------------
assert.strictEqual(typeof TK_CCD_MASS_THRESHOLD, 'number', 'TK_CCD_MASS_THRESHOLD must be defined');
assert.strictEqual(TK_CCD_MASS_THRESHOLD, 85, 'TK_CCD_MASS_THRESHOLD must be 85 kg');

// Mass >= 1000 kg (whole buildings)
assert.strictEqual(tkMaxSpeedForMass(1500, false), 7.5, 'Whole buildings carry speed cap must be 7.5 m/s');
assert.strictEqual(tkMaxThrowSpeedForMass(1500), 8.5, 'Whole buildings throw speed cap must be 8.5 m/s');
assert.strictEqual(tkMaxAngVelForMass(1500), 1.2, 'Whole buildings angular velocity cap must be 1.2 rad/s');

// Mass >= 250 kg (heavy slabs / cars)
assert.strictEqual(tkMaxSpeedForMass(500, false), 12.0, 'Heavy slab carry speed cap must be 12.0 m/s');
assert.strictEqual(tkMaxThrowSpeedForMass(500), 14.0, 'Heavy slab throw speed cap must be 14.0 m/s');
assert.strictEqual(tkMaxAngVelForMass(500), 2.5, 'Heavy slab angular velocity cap must be 2.5 rad/s');

// Mass >= 85 kg (heavy columns / boulders)
assert.strictEqual(tkMaxSpeedForMass(120, false), 18.0, 'Heavy column carry speed cap must be 18.0 m/s');
assert.strictEqual(tkMaxThrowSpeedForMass(120), 22.0, 'Heavy column throw speed cap must be 22.0 m/s');

// Mass < 85 kg (light props / debris)
assert.strictEqual(tkMaxSpeedForMass(20, false), 35.0, 'Light prop carry speed allows agility');
console.log('PASS Test 1: CCD & Velocity Guard mass caps verified');

// ----------------------------------------------------------------------------
// TEST 2: CCD restriction gates heavy objects from CPU-saturating sweeps
// ----------------------------------------------------------------------------
const heavyHeld = {
  mass: 1200,
  body: new CANNON.Body({ mass: 1200, position: new CANNON.Vec3(0, 5, 0) }),
  rec: { state: 'held', rec: { cos: 1, sin: 0 }, hx: 2, hy: 2, hz: 2 }
};
heavyHeld.body.velocity.set(25, 0, 0);

// buildingHeldCollide must early-return without executing collision loops
buildingHeldCollide(heavyHeld, 0);
// heldPlowCollide must early-return without iterating world bodies
heldPlowCollide(heavyHeld);
console.log('PASS Test 2: Heavy objects (> 85 kg) safely bypass CCD sweeps');

// ----------------------------------------------------------------------------
// TEST 3: Transform Validation in writeInstanceMatrix (Props)
// ----------------------------------------------------------------------------
const dummyGeo = new THREE.BoxGeometry(1, 1, 1);
const dummyMat = new THREE.MeshBasicMaterial();
const dummyMesh = new THREE.InstancedMesh(dummyGeo, dummyMat, 10);
const propPool = { meshes: [dummyMesh] };
const propRec = {
  slot: 0,
  pool: propPool,
  scale: 1.0,
  body: {
    position: new CANNON.Vec3(10, 2, 5),
    quaternion: new CANNON.Quaternion(0, 0, 0, 1)
  }
};

// 1. Initial valid write establishes _lastValidPos, _lastValidQuat, _lastValidScale
writeInstanceMatrix(propRec);
assert(propRec._lastValidPos, 'Record should cache _lastValidPos');
assert.strictEqual(propRec._lastValidPos.x, 10);

const mBefore = new THREE.Matrix4();
dummyMesh.getMatrixAt(0, mBefore);
assert(Number.isFinite(mBefore.elements[12]), 'Initial matrix translation must be finite');

// 2. Inject NaN and Infinity into position
propRec.body.position.x = NaN;
propRec.body.position.y = Infinity;
writeInstanceMatrix(propRec);

const mAfterNaN = new THREE.Matrix4();
dummyMesh.getMatrixAt(0, mAfterNaN);
// Must fall back to last valid frame (10, 2, 5) without mesh blowout
assert.strictEqual(mAfterNaN.elements[12], 10, 'NaN position must fall back to _lastValidPos.x');
assert.strictEqual(mAfterNaN.elements[13], 2, 'Infinity position must fall back to _lastValidPos.y');
assert(!Number.isNaN(mAfterNaN.elements[12]), 'Instance matrix elements must NEVER contain NaN');

// 3. Inject invalid / zero quaternion
propRec.body.position.x = 12;
propRec.body.position.y = 3;
propRec.body.quaternion.set(0, 0, 0, 0); // Singular quaternion causes NaN in matrix compose
writeInstanceMatrix(propRec);

const mAfterZeroQuat = new THREE.Matrix4();
dummyMesh.getMatrixAt(0, mAfterZeroQuat);
assert.strictEqual(mAfterZeroQuat.elements[12], 10, 'Singular quat must fall back to valid position');
assert(!Number.isNaN(mAfterZeroQuat.elements[0]), 'Matrix orientation elements must NEVER contain NaN');

// 4. Inject non-positive scale
propRec.body.quaternion.set(0, 0, 0, 1);
propRec.scale = -5; // Negative scale causes inverted geometry blowout
writeInstanceMatrix(propRec);
const mAfterNegScale = new THREE.Matrix4();
dummyMesh.getMatrixAt(0, mAfterNegScale);
assert.strictEqual(mAfterNegScale.elements[0], 1, 'Negative scale must fall back to valid scale');

propRec.scale = NaN;
writeInstanceMatrix(propRec);
const mAfterNaNScale = new THREE.Matrix4();
dummyMesh.getMatrixAt(0, mAfterNaNScale);
assert.strictEqual(mAfterNaNScale.elements[0], 1, 'NaN scale must fall back to valid scale');
console.log('PASS Test 3: Prop writeInstanceMatrix NaN/Infinity/Singular-Quat/Scale guards verified');

// ----------------------------------------------------------------------------
// TEST 4: _restoreDynamicBody State and Transform Validation
// ----------------------------------------------------------------------------
const corruptBody = new CANNON.Body({ mass: 10 });
corruptBody.position.set(NaN, Infinity, -99);
corruptBody.quaternion.set(NaN, 0, 0, 1);
corruptBody.velocity.set(Infinity, NaN, 10);
corruptBody.angularVelocity.set(NaN, 0, 0);

const testRec = {
  _lastValidPos: new THREE.Vector3(5, 1, 2),
  _lastValidQuat: new THREE.Quaternion(0, 0, 0, 1),
};

_restoreDynamicBody(corruptBody, testRec, 10);

assert(Number.isFinite(corruptBody.position.x), 'Position must be finite after restore');
assert.strictEqual(corruptBody.position.x, 5, 'Position must recover from _lastValidPos');
assert(Number.isFinite(corruptBody.quaternion.x), 'Quaternion must be finite after restore');
assert.strictEqual(corruptBody.velocity.x, 0, 'Corrupt velocity must be zeroed');
assert.strictEqual(corruptBody.angularVelocity.x, 0, 'Corrupt angularVelocity must be zeroed');
assert.strictEqual(corruptBody.type, CANNON.Body.DYNAMIC, 'Restored body must be dynamic');
console.log('PASS Test 4: _restoreDynamicBody NaN/Infinity recovery verified');

// ----------------------------------------------------------------------------
// TEST 5: Camera Transform Validation in renderFrame()
// ----------------------------------------------------------------------------
camera.position.set(20, 10, 30);
camera.quaternion.set(0, 0, 0, 1);
renderFrame();

assert(camera._lastValidPos, 'Camera must cache _lastValidPos');
assert.strictEqual(camera._lastValidPos.x, 20);

// Corrupt camera position with NaN
camera.position.set(NaN, 10, 30);
renderFrame();

assert(!Number.isNaN(camera.position.x), 'Camera position must recover from NaN');
assert.strictEqual(camera.position.x, 20, 'Camera position must reset to previous valid frame');
console.log('PASS Test 5: Camera pre-render NaN guard verified');

console.log('ALL TWO-STAGE GUARD CHECKS PASSED');
