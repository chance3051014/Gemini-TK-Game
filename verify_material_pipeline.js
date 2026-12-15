// Headless verification for js/material_pipeline.js:
//   1. Distinguishes character meshes/GLBs from world props & primitives.
//   2. Leaves character materials 100% untouched (no shader/normal/texture edits).
//   3. Injects triplanar PBR + Whiteout normal shaders on world props & primitives.
//   4. Skips excluded materials (glass/transparent/emissive/non-standard/noTriplanar).
//   5. Automatically hooks THREE.GLTFLoader.prototype.load.
//   6. Produces valid r149 ShaderLib.standard injections for all mode/space combos.
// Run: node verify_material_pipeline.js  (auto-discovered by check.js)
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const THREE = require('./lib/three.min.js');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass++;
    console.log(`PASS ${name}`);
  } else {
    fail++;
    console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}

// Minimal 2D canvas mock so surfaceNormalTexture() runs end-to-end in Node
function makeMockDocument() {
  return {
    createElement(tag) {
      if (tag !== 'canvas') return {};
      const canvas = {
        width: 256,
        height: 256,
        _imgData: null,
        getContext() {
          return {
            createImageData(w, h) {
              return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
            },
            putImageData(img) {
              canvas._imgData = img;
            },
            getImageData(x, y, w, h) {
              if (canvas._imgData) return canvas._imgData;
              const data = new Uint8ClampedArray(w * h * 4);
              // Non-flat deterministic wave heightfield for Sobel normal test
              for (let py = 0; py < h; py++) {
                for (let px = 0; px < w; px++) {
                  const v = Math.round((0.5 + 0.45 * Math.sin(px * 0.25) * Math.cos(py * 0.25)) * 255);
                  const i = (py * w + px) * 4;
                  data[i] = data[i + 1] = data[i + 2] = v;
                  data[i + 3] = 255;
                }
              }
              return { width: w, height: h, data };
            },
          };
        },
      };
      return canvas;
    },
  };
}

// Install a mock GLTFLoader onto THREE before evaluating material_pipeline.js
const mockScenes = {};
THREE.GLTFLoader = function MockGLTFLoader() {};
THREE.GLTFLoader.prototype.load = function (url, onLoad) {
  if (onLoad && mockScenes[url]) {
    onLoad({ scene: mockScenes[url], animations: [] });
  }
};

const doc = makeMockDocument();
const srcTexCache = {};
const ctx = vm.createContext({
  THREE,
  document: doc,
  console,
  Float32Array,
  Uint8ClampedArray,
  Math,
  Set,
  Map,
  Array,
  Object,
  String,
  RegExp,
  isFinite,
  surfaceTexture(kind) {
    if (!srcTexCache[kind]) {
      const cv = doc.createElement('canvas');
      srcTexCache[kind] = new THREE.CanvasTexture(cv);
    }
    return srcTexCache[kind];
  },
  fbm(x, y) {
    return 0.5 + 0.25 * Math.sin(x) * Math.cos(y);
  },
});

const code = fs.readFileSync(path.join(__dirname, 'js', 'material_pipeline.js'), 'utf8');
vm.runInContext(code, ctx, { filename: 'js/material_pipeline.js' });

// ---------- 1. Procedural normal map generation & caching ----------
const nStone1 = ctx.surfaceNormalTexture('stone');
const nStone2 = ctx.surfaceNormalTexture('stone');
const nMetal = ctx.surfaceNormalTexture('metal');
check('surfaceNormalTexture returns CanvasTexture with RepeatWrapping',
  nStone1 && nStone1.isTexture && nStone1.wrapS === THREE.RepeatWrapping && nStone1.wrapT === THREE.RepeatWrapping);
check('surfaceNormalTexture caches per kind (zero duplicates)',
  nStone1 === nStone2 && nStone1 !== nMetal);
const imgData = nStone1 && nStone1.image && nStone1.image._imgData;
let validNormalZ = true;
let hasVariation = false;
if (imgData) {
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 2] < 128) { validNormalZ = false; break; }
    if (Math.abs(d[i] - 128) > 8 || Math.abs(d[i + 1] - 128) > 8) hasVariation = true;
  }
}
check('surfaceNormalTexture generates valid tangent-space normals (Z > 0, non-flat)',
  !!imgData && validNormalZ && hasVariation);

// ---------- 2. Asset classifier ----------
const charGroup = new THREE.Group();
const skinnedGeo = new THREE.BoxGeometry(1, 2, 1);
const skinnedMat = new THREE.MeshStandardMaterial({ color: 0x334455, roughness: 0.6 });
const origCharCompile = skinnedMat.onBeforeCompile;
const origCharCacheKey = skinnedMat.customProgramCacheKey;
const skinnedMesh = new THREE.SkinnedMesh(skinnedGeo, skinnedMat);
const visorMat = new THREE.MeshStandardMaterial({ color: 0x223344, roughness: 0.4 });
const origVisorCompile = visorMat.onBeforeCompile;
const visorMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.4), visorMat);
charGroup.add(skinnedMesh, visorMesh);

check('classifyAssetRoot detects character by URL',
  ctx.classifyAssetRoot(new THREE.Group(), 'assets/characters/realistic/scifi_soldier.glb') === 'character');
check('classifyAssetRoot detects character by SkinnedMesh even with neutral URL',
  ctx.classifyAssetRoot(charGroup, 'assets/models/unknown_rig.glb') === 'character');
check('classifyAssetRoot detects vehicle by URL',
  ctx.classifyAssetRoot(new THREE.Group(), 'assets/vehicles/sedan.glb') === 'vehicle');
check('classifyAssetRoot detects world prop by URL',
  ctx.classifyAssetRoot(new THREE.Group(), 'assets/models/ph/Barrel_01/Barrel_01_1k.gltf') === 'world_prop');

// ---------- 3. Character materials left 100% untouched ----------
ctx.materialPipelineProcessAsset(charGroup, { url: 'assets/characters/realistic/scifi_soldier.glb' });
check('character SkinnedMesh material left untouched (no triplanar, no normalMap injected)',
  !skinnedMat.userData.triplanarApplied &&
  skinnedMat.onBeforeCompile === origCharCompile &&
  skinnedMat.customProgramCacheKey === origCharCacheKey &&
  skinnedMat.normalMap === null &&
  skinnedMat.userData.assetClass === 'character');
check('character non-skinned attachment mesh inside character GLB also left untouched',
  !visorMat.userData.triplanarApplied &&
  visorMat.onBeforeCompile === origVisorCompile &&
  visorMat.normalMap === null &&
  visorMat.userData.assetClass === 'character');

// charMat()-tagged primitive material must also be skipped
const charPrimMat = new THREE.MeshStandardMaterial({ color: 0x884433 });
charPrimMat.userData.assetClass = 'character';
charPrimMat.userData.isCharacter = true;
const origCharPrimCompile = charPrimMat.onBeforeCompile;
ctx.materialPipelineUpgradePrimitive(charPrimMat, { kind: 'cloth' });
check('materialPipelineUpgradePrimitive leaves charMat-tagged materials untouched',
  !charPrimMat.userData.triplanarApplied && charPrimMat.onBeforeCompile === origCharPrimCompile);

// ---------- 4. World props & primitives dynamically upgraded ----------
// 4a. Tiling world prop (boulder) -> full triplanar + RepeatWrapping + normalMap
const boulderGroup = new THREE.Group();
const boulderDiff = new THREE.Texture();
boulderDiff.wrapS = boulderDiff.wrapT = THREE.ClampToEdgeWrapping;
const boulderMat = new THREE.MeshStandardMaterial({ map: boulderDiff, roughness: 0.85 });
const boulderMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 8), boulderMat);
boulderGroup.add(boulderMesh);
ctx.materialPipelineProcessAsset(boulderGroup, { url: 'assets/models/ph/boulder_01/boulder_01_1k.gltf' });
check('tiling world prop upgraded to full triplanar with RepeatWrapping & normalMap',
  boulderMat.userData.triplanarApplied === true &&
  boulderMat.userData.triplanarMode === 'full' &&
  boulderMat.userData.triplanarSpace === 'object' &&
  boulderMat.customProgramCacheKey() === 'triplanar_full_object' &&
  boulderDiff.wrapS === THREE.RepeatWrapping &&
  boulderMat.normalMap !== null);

// 4b. UV-atlas hero prop (Barrel_01) -> detail triplanar normal blending (preserves UV albedo)
const barrelGroup = new THREE.Group();
const barrelMat = new THREE.MeshStandardMaterial({ color: 0x885533, roughness: 0.7 });
const glassMat = new THREE.MeshStandardMaterial({ name: 'WindowGlass', transparent: true, opacity: 0.35, roughness: 0.1 });
const basicMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
const emissiveMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: new THREE.Color(0xffaa33), emissiveIntensity: 1.5 });
barrelGroup.add(
  new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 1, 10), barrelMat),
  new THREE.Mesh(new THREE.PlaneGeometry(1, 1), glassMat),
  new THREE.Mesh(new THREE.PlaneGeometry(1, 1), basicMat),
  new THREE.Mesh(new THREE.SphereGeometry(0.1), emissiveMat),
);
ctx.materialPipelineProcessAsset(barrelGroup, { url: 'assets/models/ph/Barrel_01/Barrel_01_1k.gltf' });
check('UV-atlas hero prop upgraded to detail triplanar mode',
  barrelMat.userData.triplanarApplied === true &&
  barrelMat.userData.triplanarMode === 'detail' &&
  barrelMat.customProgramCacheKey() === 'triplanar_detail_object' &&
  barrelMat.normalMap !== null);
check('excluded materials (glass, MeshBasicMaterial, high-emissive) left untouched',
  !glassMat.userData.triplanarApplied &&
  !basicMat.userData.triplanarApplied &&
  !emissiveMat.userData.triplanarApplied);

// 4c. World primitive via materialPipelineUpgradePrimitive
const crateMat = new THREE.MeshStandardMaterial({ color: 0xaa8855, roughness: 0.8 });
ctx.materialPipelineUpgradePrimitive(crateMat, { kind: 'wood' });
check('world primitive upgraded to full triplanar with procedural wood normalMap',
  crateMat.userData.triplanarApplied === true &&
  crateMat.userData.triplanarMode === 'full' &&
  crateMat.customProgramCacheKey() === 'triplanar_full_object' &&
  crateMat.normalMap === ctx.surfaceNormalTexture('wood'));

// ---------- 5. Automated GLTFLoader.prototype.load hook ----------
const autoCharScene = new THREE.Group();
const autoCharMat = new THREE.MeshStandardMaterial({ color: 0x444444 });
autoCharScene.add(new THREE.SkinnedMesh(new THREE.BoxGeometry(1, 1, 1), autoCharMat));
mockScenes['assets/characters/realistic/swat.glb'] = autoCharScene;

const autoPropScene = new THREE.Group();
const autoPropMat = new THREE.MeshStandardMaterial({ color: 0x666655, roughness: 0.8 });
autoPropScene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), autoPropMat));
mockScenes['assets/models/ph/stone_slab/stone_slab_1k.gltf'] = autoPropScene;

const loader = new THREE.GLTFLoader();
let autoCharCallbackRan = false;
let autoPropCallbackRan = false;
loader.load('assets/characters/realistic/swat.glb', () => { autoCharCallbackRan = true; });
loader.load('assets/models/ph/stone_slab/stone_slab_1k.gltf', () => { autoPropCallbackRan = true; });
check('GLTFLoader hook intercepts loads: character untouched, world prop upgraded',
  autoCharCallbackRan && autoPropCallbackRan &&
  !autoCharMat.userData.triplanarApplied &&
  autoCharMat.userData.assetClass === 'character' &&
  autoPropMat.userData.triplanarApplied === true &&
  autoPropMat.userData.triplanarMode === 'full');

// ---------- 6. ShaderLib.standard onBeforeCompile injection verification ----------
function testShaderCompile(label, mat, expectedTokens) {
  const shader = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  };
  mat.onBeforeCompile(shader);
  const combined = shader.vertexShader + '\n' + shader.fragmentShader;
  const missing = expectedTokens.filter(t => !combined.includes(t));
  check(`shader injection (${label})`, missing.length === 0, missing.length ? 'missing: ' + missing.join(', ') : '');
}

testShaderCompile('full/object', crateMat, [
  'varying vec3 vTriPos;', 'varying vec3 vTriNormal;', 'varying vec3 vTriWorldNormal;',
  'varying float vTriBaseH;', 'varying vec3 vTriAxisX;',
  'triSample2D', 'triWhiteoutNormal', '_triEdgeBlend', 'uTriEdgeSmooth',
  'uTriAOMap', 'uTriAOStrength', 'uPbrRoughRange', 'uBaseBlendH', 'uGroundBounceColor',
  '_triTotalAO', 'computeSpecularOcclusion',
]);

testShaderCompile('detail/object', barrelMat, [
  'varying vec3 vTriPos;', 'uTriDetailNormalMap', 'uTriDetailStrength',
  'triWhiteoutNormal', '#include <map_fragment>', '#include <normal_fragment_maps>',
  'uTriAOMap', 'uPbrRoughRange', '_triTotalAO',
]);

const bldgMat = new THREE.MeshStandardMaterial({ color: 0x999999, roughness: 0.85 });
ctx.materialPipelineApplyTriplanar(bldgMat, { mode: 'full', space: 'restWorld', scale: 0.45, kind: 'stone' });
testShaderCompile('full/restWorld', bldgMat, [
  'attribute mat4 aRestMat;', 'vTriPos = ( aRestMat * vec4( transformed, 1.0 ) ).xyz;',
  'triSample2D', 'triWhiteoutNormal', 'uTriAOMap', '_triTotalAO',
]);

const staticWorldMat = new THREE.MeshStandardMaterial({ color: 0x888888, roughness: 0.9 });
ctx.materialPipelineApplyTriplanar(staticWorldMat, { mode: 'full', space: 'world', scale: 0.5, kind: 'rock' });
testShaderCompile('full/world', staticWorldMat, [
  'vTriPos = ( modelMatrix * triWPos ).xyz;', 'triSample2D', 'triWhiteoutNormal', 'uTriAOMap',
]);

// ---------- 7. Crevice AO texture, unified PBR calibration, & terrain triplanar ----------
const aoStone1 = ctx.surfaceAOTexture('stone');
const aoStone2 = ctx.surfaceAOTexture('stone');
const aoWood = ctx.surfaceAOTexture('wood');
check('surfaceAOTexture generates cached seamless RepeatWrapping cavity map',
  aoStone1 && aoStone1.isTexture && aoStone1 === aoStone2 && aoStone1 !== aoWood &&
  aoStone1.wrapS === THREE.RepeatWrapping && aoStone1.wrapT === THREE.RepeatWrapping);
const aoImg = aoStone1 && aoStone1.image && aoStone1.image._imgData;
let aoInRange = true;
let aoHasCavity = false;
if (aoImg) {
  const ad = aoImg.data;
  for (let i = 0; i < ad.length; i += 4) {
    if (ad[i] < 130) { aoInRange = false; break; }
    if (ad[i] < 245) aoHasCavity = true;
  }
}
check('surfaceAOTexture produces clean crevice darkening without black smudges',
  !!aoImg && aoInRange && aoHasCavity);

// Uncalibrated shiny rock prop must be unified into matte stone/rock PBR bounds
const shinyRockMat = new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.15, metalness: 0.5 });
ctx.materialPipelineUpgradePrimitive(shinyRockMat, { kind: 'rock', baseMinY: -0.6, baseBlendH: 0.25 });
check('unified PBR clamps outlier prop roughness/metalness into surface profile',
  shinyRockMat.userData.pbrCalibrated === true &&
  shinyRockMat.roughness >= 0.84 && shinyRockMat.roughness <= 0.96 &&
  shinyRockMat.metalness <= 0.04 &&
  shinyRockMat.userData.triBaseBlendH === 0.25);

const syncSet = vm.runInContext('MAT_PIPELINE_SYNC_MATS', ctx);
check('world props register for live IBL sync while characters stay strictly excluded',
  syncSet.has(shinyRockMat) && syncSet.has(crateMat) && syncSet.has(barrelMat) &&
  !syncSet.has(skinnedMat) && !syncSet.has(visorMat) && !syncSet.has(charPrimMat));

// Terrain & farShell world-space triplanar PBR shaders
const terrMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: ctx.surfaceTexture('dirt'), roughness: 0.95 });
ctx.materialPipelineApplyTerrainTriplanar(terrMat, { macroScale: 0.14, microScale: 0.56 });
check('terrainMat upgraded to world-space triplanar PBR with subtle dirt normal & AO',
  terrMat.userData.terrainTriplanarApplied === true &&
  terrMat.bumpMap === null &&
  terrMat.normalMap === ctx.surfaceNormalTexture('dirt') &&
  terrMat.roughness >= 0.88 && terrMat.roughness <= 0.95 &&
  terrMat.metalness === 0 &&
  terrMat.customProgramCacheKey() === 'terrain_triplanar_chunk' &&
  syncSet.has(terrMat));
testShaderCompile('terrain/chunk', terrMat, [
  'vTerrPos', 'vTerrNormal', 'terrTriSample2D', 'terrTriWhiteout',
  'uTerrRockNormal', 'uTerrDirtAO', 'uTerrRockAO', '_terrSlope', '_terrAO',
]);

const shellMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: ctx.surfaceTexture('dirt'), roughness: 0.95 });
ctx.materialPipelineApplyTerrainTriplanar(shellMat, { hideDist: 540 });
testShaderCompile('terrain/farShell', shellMat, [
  'uTerrHideDist', 'distance( vTerrPos.xz, cameraPosition.xz ) < uTerrHideDist', 'terrTriWhiteout', '_terrAO',
]);

const stats = vm.runInContext('MAT_PIPELINE_STATS', ctx);
check('MAT_PIPELINE_STATS recorded skipped characters, calibrated props, and terrain shaders',
  stats.charactersSkipped >= 4 &&
  stats.worldPropsFull >= 2 &&
  stats.worldPropsDetail >= 1 &&
  stats.primitivesUpgraded >= 2 &&
  stats.excludedSkipped >= 3 &&
  stats.pbrCalibrated >= 5 &&
  stats.terrainUpgraded >= 2,
  JSON.stringify(stats));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
