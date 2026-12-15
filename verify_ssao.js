// Headless verification for js/postfx.js SSAO pipeline:
//   1. Attaches DepthTexture to sceneRT and allocates half-res ssaoA/ssaoB targets.
//   2. Configures dual-scale contact + structural SSAO uniforms with direct-light protection.
//   3. Executes full renderFrame() pass order (scene -> ssao -> bilateral H/V -> bloom -> composite).
//   4. Respects setSSAOEnabled() and GFX_PRESETS (low/medium/high) toggles cleanly.
//   5. Updates target sizes and uDepthTexel on resize without leaking or throwing.
// Run: node verify_ssao.js  (auto-discovered by check.js)
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const THREE = require('./lib/three.min.js');

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}

const renderCalls = [];
let currentRT = null;
const mockRenderer = {
  capabilities: { isWebGL2: true },
  extensions: { get: () => null },
  shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false },
  info: { autoReset: true, reset() {} },
  getPixelRatio: () => 1,
  setRenderTarget(rt) { currentRT = rt; },
  render(sc, cam) {
    let activeMat = null;
    if (sc && sc.children) {
      for (const ch of sc.children) {
        if (ch.visible !== false && ch.material) { activeMat = ch.material; break; }
      }
    }
    renderCalls.push({ rt: currentRT, sc, cam, activeMat });
  },
};

const cam = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 4200);
cam.updateProjectionMatrix();
const mockScene = new THREE.Scene();

let tier = 'medium';
const presets = {
  low: { postfx: false, ssao: false, shadowSkip: 3 },
  medium: { postfx: true, ssao: true, shadowSkip: 2 },
  high: { postfx: true, ssao: true, shadowSkip: 1 },
};

const ctx = vm.createContext({
  THREE,
  renderer: mockRenderer,
  scene: mockScene,
  camera: cam,
  isSoftwareGl: false,
  window: { innerWidth: 1280, innerHeight: 720, addEventListener() {} },
  location: { search: '' },
  performance: { now: () => 100 },
  gfxPreset: () => presets[tier],
  gfxTierName: () => tier,
  console, Math, Float32Array,
});

const code = fs.readFileSync(path.join(__dirname, 'js', 'postfx.js'), 'utf8');
vm.runInContext(code, ctx, { filename: 'js/postfx.js' });

ctx.initPostFX();
const fx = vm.runInContext('_fx', ctx);
const cfg = vm.runInContext('SSAO_CONFIG', ctx);

check('initPostFX creates sceneRT with UnsignedInt DepthTexture',
  !!fx && !!fx.sceneRT && !!fx.sceneRT.depthTexture &&
  fx.sceneRT.depthTexture.isDepthTexture &&
  fx.sceneRT.depthTexture.format === THREE.DepthFormat &&
  fx.sceneRT.depthTexture.type === THREE.UnsignedIntType);

check('SSAO render targets allocated at half resolution',
  fx.ssaoA.width === 640 && fx.ssaoA.height === 360 &&
  fx.ssaoB.width === 640 && fx.ssaoB.height === 360 &&
  fx.ssaoSupported === true);

check('SSAO_CONFIG calibrated for crisp contact + structural grounding with direct-light protection',
  cfg.enabled === true &&
  cfg.contactRadius > 0.2 && cfg.contactRadius <= 0.6 &&
  cfg.structRadius >= 0.9 && cfg.structRadius <= 2.0 &&
  cfg.directLightProtect >= 0.35 && cfg.directLightProtect <= 0.65 &&
  cfg.biasAngle >= 0.08 && cfg.biasAngle <= 0.25);

check('SSAO fragment shader uses 4-tap min-delta normals & dual-scale horizon occlusion',
  fx.ssaoMat.fragmentShader.includes('abs(posR.z - posC.z) < abs(posC.z - posL.z)') &&
  fx.ssaoMat.fragmentShader.includes('uContactRadius') &&
  fx.ssaoMat.fragmentShader.includes('uStructRadius') &&
  fx.ssaoMat.fragmentShader.includes('uBiasAngle'));

check('Bilateral blur shader respects depth discontinuities',
  fx.ssaoBlurMat.fragmentShader.includes('linearDepth') &&
  fx.ssaoBlurMat.fragmentShader.includes('exp(-abs(zP - zC) * invTol)'));

check('Composite shader applies direct-light-preserving SSAO before bloom',
  fx.compMat.fragmentShader.includes('uDirectProtect') &&
  fx.compMat.fragmentShader.indexOf('uSsaoEnabled') < fx.compMat.fragmentShader.indexOf('texture2D(tBloom, vUv)'));

// Full frame pass execution
renderCalls.length = 0;
ctx.renderFrame();
check('renderFrame executes all 7 passes (scene, SSAO, bilateral H/V, bright, bloom H/V, composite)',
  renderCalls.length === 8 &&
  renderCalls[0].rt === fx.sceneRT &&
  renderCalls[1].rt === fx.ssaoA &&
  renderCalls[2].rt === fx.ssaoB &&
  renderCalls[3].rt === fx.ssaoA &&
  renderCalls[4].rt === fx.bloomA &&
  renderCalls[5].rt === fx.bloomB &&
  renderCalls[6].rt === fx.bloomA &&
  renderCalls[7].rt === null,
  `got ${renderCalls.length} passes`);

check('renderFrame syncs camera projection & inverse projection matrices to SSAO',
  fx.ssaoMat.uniforms.uProj.value.equals(cam.projectionMatrix) &&
  fx.ssaoMat.uniforms.uInvProj.value.elements[0] !== 0);

// Disabling SSAO skips SSAO + bilateral passes cleanly
ctx.setSSAOEnabled(false);
renderCalls.length = 0;
ctx.renderFrame();
check('setSSAOEnabled(false) skips SSAO & bilateral passes and sets uSsaoEnabled=0',
  renderCalls.length === 5 && fx.compMat.uniforms.uSsaoEnabled.value === 0.0);

// Re-enabling + switching to high preset sets uHighQuality=1
ctx.setSSAOEnabled(true);
tier = 'high';
ctx.setPostFXEnabled(true, true);
check('high quality preset enables 16-sample SSAO mode',
  fx.ssaoMat.uniforms.uHighQuality.value === 1.0 &&
  fx.compMat.uniforms.uSsaoEnabled.value === 1.0);

// Resize updates depth texel size & half-res targets
fx.setSize(1920, 1080);
check('resize updates sceneRT, half-res SSAO targets, and uDepthTexel',
  fx.sceneRT.width === 1920 && fx.sceneRT.height === 1080 &&
  fx.ssaoA.width === 960 && fx.ssaoA.height === 540 &&
  Math.abs(fx.ssaoMat.uniforms.uDepthTexel.value.x - 1 / 1920) < 1e-6);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
