// ============================================================
// ui.js — HUD, overlays (start / pause / death), bars, minimap,
// damage vignette, help panel. All DOM lives in index.html.
// ============================================================

let uiStarted = false;
let dmgFlash = 0;
let bossBarOn = false; // hysteresis state for the boss healthbar
let refs = {};
let fpsLast = 0, fpsFrames = 0;

function initUI() {
  refs = {
    start: document.getElementById('startOverlay'),
    pause: document.getElementById('pauseOverlay'),
    death: document.getElementById('deathOverlay'),
    startBtn: document.getElementById('startBtn'),
    respawnBtn: document.getElementById('respawnBtn'),
    resetChar: document.getElementById('resetCharBtn'),
    resetWorld: document.getElementById('resetWorldBtn'),
    confirm: document.getElementById('confirmOverlay'),
    confirmYes: document.getElementById('confirmYesBtn'),
    confirmNo: document.getElementById('confirmNoBtn'),
    crossDot: document.getElementById('crossDot'),
    crossRing: document.getElementById('crossRing'),
    tkChargeBar: document.getElementById('tkChargeBar'),
    tkChargeFill: document.getElementById('tkChargeFill'),
    hitMarker: document.getElementById('hitMarker'),
    dmgDir: document.getElementById('dmgDir'),
    energyFill: document.getElementById('energyFill'),
    energyWrap: document.getElementById('energyWrap'),
    hpFill: document.getElementById('hpFill'),
    hpWrap: document.getElementById('hpWrap'),
    hpGodBadge: document.getElementById('hpGodBadge'),
    stealthHud: document.getElementById('stealthHud'),
    stealthLabel: document.getElementById('stealthLabel'),
    stealthCrouch: document.getElementById('stealthCrouch'),
    stealthFill: document.getElementById('stealthFill'),
    godToggleBtn: document.getElementById('godToggleBtn'),
    godPauseBtn: document.getElementById('godPauseBtn'),
    coords: document.getElementById('coords'),
    powerTag: document.getElementById('powerTag'),
    resourceTag: document.getElementById('resourceTag'),
    fpsTag: document.getElementById('fpsTag'),
    hitchTag: document.getElementById('hitchTag'),
    interactPrompt: document.getElementById('interactPrompt'),
    toast: document.getElementById('toast'),
    xpPop: document.getElementById('xpPop'),
    alertTag: document.getElementById('alertTag'),
    minimap: document.getElementById('minimap'),
    vignette: document.getElementById('vignette'),
    help: document.getElementById('helpPanel'),
    muteTag: document.getElementById('muteTag'),
    modeTag: document.getElementById('modeTag'),
    bossBar: document.getElementById('bossBar'),
    bossName: document.getElementById('bossName'),
    bossHpFill: document.getElementById('bossHpFill'),
  };
  refs.minimap.width = refs.minimap.height = 180;
  fpsLast = performance.now(); fpsFrames = 0;

  refs.pause.addEventListener('click', () => {
    renderer.domElement.requestPointerLock();
  });

  refs.startBtn.addEventListener('click', () => {
    audioInit(); audioUi();
    uiStarted = true;
    refs.start.style.display = 'none';
    const hud = document.getElementById('hud');
    if (hud) hud.classList.remove('title-open');
    renderer.domElement.requestPointerLock();
    // first run: the Dan intro plays before the player has control
    if (typeof startIntroCutscene === 'function') startIntroCutscene();
  });
  refs.respawnBtn.addEventListener('click', () => {
    audioInit(); audioUi();
    respawnPlayer();
    renderer.domElement.requestPointerLock();
  });
  refs.resetChar.addEventListener('click', (e) => {
    e.stopPropagation();
    audioInit(); audioUi();
    refs.confirm.style.display = 'flex';
  });
  refs.confirmYes.addEventListener('click', (e) => {
    e.stopPropagation();
    refs.confirm.style.display = 'none';
    audioInit(); audioUi();
    resetCharacter();
    renderer.domElement.requestPointerLock();
  });
  refs.confirmNo.addEventListener('click', (e) => {
    e.stopPropagation();
    refs.confirm.style.display = 'none';
    renderer.domElement.requestPointerLock();
  });
  refs.confirm.addEventListener('click', (e) => {
    if (e.target !== refs.confirm) return; // backdrop click = cancel
    refs.confirm.style.display = 'none';
    renderer.domElement.requestPointerLock();
  });
  refs.resetWorld.addEventListener('click', (e) => {
    e.stopPropagation();
    audioInit(); audioUi();
    if (typeof resetWorld === 'function') resetWorld();
    renderer.domElement.requestPointerLock();
  });

  document.querySelectorAll('.gfx-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      audioInit(); audioUi();
      if (typeof applyGraphicsQuality === 'function') applyGraphicsQuality(btn.dataset.gfx);
    });
  });
  uiSyncQualityBtns();

  if (refs.godToggleBtn) {
    refs.godToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      audioInit();
      if (typeof toggleGodMode === 'function') toggleGodMode();
    });
  }
  if (refs.godPauseBtn) {
    refs.godPauseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      audioInit();
      if (typeof toggleGodMode === 'function') toggleGodMode();
    });
  }
  const hud = document.getElementById('hud');
  if (hud && typeof hud.appendChild === 'function' && typeof document.createElement === 'function') {
    const tp = document.createElement('div');
    tp.id = 'timePauseTag';
    tp.className = 'hidden';
    tp.textContent = 'TIME PAUSED [T]';
    tp.style.cssText =
      'position:absolute;right:18px;top:234px;width:180px;height:22px;line-height:20px;' +
      'font-family:ui-monospace,"SFMono-Regular",Consolas,monospace;font-size:10px;font-weight:700;' +
      'letter-spacing:1.2px;text-align:center;color:#fff6cf;background:rgba(74,52,12,.86);' +
      'border:1px solid rgba(255,208,76,.88);border-radius:3px;pointer-events:none;' +
      'box-shadow:0 0 12px rgba(255,196,64,.42);text-shadow:0 1px 2px rgba(0,0,0,.9);';
    hud.appendChild(tp);
    refs.timePauseTag = tp;
  }
  uiSyncGodMode();
  uiSyncTimePause();

  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyH' && !e.repeat) refs.help.classList.toggle('hidden');
    if (e.code === 'KeyP' && !e.repeat && typeof toggleProf === 'function') toggleProf();
    if (e.code === 'KeyT' && !e.repeat && typeof toggleTimePause === 'function') toggleTimePause();
    if (e.code === 'KeyG' && !e.repeat && typeof applyGraphicsQuality === 'function') {
      const order = ['low', 'medium', 'high'];
      const cur = typeof gfxTierName === 'function' ? gfxTierName() : 'medium';
      applyGraphicsQuality(order[(order.indexOf(cur) + 1) % order.length]);
    }
    if (e.code === 'KeyN' && !e.repeat) {
      const m = audioMute();
      refs.muteTag.textContent = m ? 'MUTED [N]' : '';
    }
  });
  uiSetResources(envResources);
}

function uiSyncQualityBtns() {
  const cur = typeof gfxTierName === 'function' ? gfxTierName() : 'medium';
  document.querySelectorAll('.gfx-btn').forEach(btn => {
    if (!btn.dataset.gfx) return;
    btn.classList.toggle('active', btn.dataset.gfx === cur);
  });
}

let _lastGodUi = null;
function uiSyncGodMode() {
  const on = typeof player !== 'undefined' && !!player.god;
  _lastGodUi = on;
  if (refs.godToggleBtn) {
    refs.godToggleBtn.classList.toggle('active', on);
    refs.godToggleBtn.textContent = on ? 'GOD: ON [U]' : 'GOD: OFF [U]';
  }
  if (refs.godPauseBtn) {
    refs.godPauseBtn.classList.toggle('active', on);
    refs.godPauseBtn.textContent = on ? 'GOD MODE: ON [U / ~]' : 'GOD MODE: OFF [U / ~]';
  }
  if (refs.hpWrap) refs.hpWrap.classList.toggle('god', on);
  if (refs.hpGodBadge) refs.hpGodBadge.classList.toggle('hidden', !on);
}

let _lastTimePauseUi = null;
function uiSyncTimePause() {
  const on = typeof window !== 'undefined' && !!window.TIME_PAUSE;
  _lastTimePauseUi = on;
  if (refs.timePauseTag) refs.timePauseTag.classList.toggle('hidden', !on);
}

function resetCharacter() {
  if (typeof resetProgress === 'function') resetProgress();
  if (typeof envResources !== 'undefined') uiSetResources(envResources); // wallet back to 0
  if (typeof resetWorld === 'function') resetWorld();
  if (typeof restartIntro === 'function') restartIntro();
  if (typeof startIntroCutscene === 'function') startIntroCutscene();
  uiToast('RESTARTED', 'world reset — the intro replays');
}

// ---------- called from other modules ----------
function uiSetLock(locked) {
  if (!uiStarted) return;
  if (locked) {
    refs.pause.style.display = 'none';
    refs.confirm.style.display = 'none';
    if (player.dead) refs.death.style.display = 'none';
  } else {
    // NPC trade dialog or Mentor reveal choice owns the screen while open — don't stack PAUSED on it
    if (typeof uiModalOpen !== 'undefined' && uiModalOpen) return;
    if (typeof isEastForestCutsceneActive === 'function' && isEastForestCutsceneActive()) return;
    if (typeof isNorthLiaisonActive === 'function' && isNorthLiaisonActive()) return;
    if (player.dead) refs.death.style.display = 'flex';
    else refs.pause.style.display = 'flex';
  }
}
let _lastSledgeRangeUi = null;
function uiSetSledgeRange(inRange) {
  const on = !!inRange;
  if (on === _lastSledgeRangeUi) return;
  _lastSledgeRangeUi = on;
  if (refs.crossDot) refs.crossDot.classList.toggle('sledge-in-range', on);
}
function uiSetTarget(on) {
  refs.crossDot.style.opacity = on ? '0' : '1';
  refs.crossRing.style.opacity = on ? '1' : '0';
}
function uiSetResources(r) {
  const parts = [`GOLD ${prog.gold || 0}`]; // wallet first — shop currency
  for (const k of ENV_RESOURCES) {
    if (r[k]) parts.push(`${k.toUpperCase()} ${r[k]}`);
  }
  refs.resourceTag.textContent = parts.join(' · ');
}
function uiSetInteract(label) {
  if (!label) {
    refs.interactPrompt.classList.add('hidden');
    refs.interactPrompt.textContent = '';
    return;
  }
  refs.interactPrompt.textContent = label;
  refs.interactPrompt.classList.remove('hidden');
}
function uiSetEnergy(frac) {
  refs.energyFill.style.width = (frac * 100).toFixed(1) + '%';
  refs.energyWrap.classList.toggle('low', frac < 0.25);
}
function uiSetThrowCharge(charge01, tier, active) {
  const bar = refs.tkChargeBar;
  const fill = refs.tkChargeFill;
  if (!bar || !fill) return;
  const show = !!active && charge01 > 0.005;
  bar.classList.toggle('visible', show);
  bar.classList.toggle('tier1', show && tier === 1);
  bar.classList.toggle('tier2', show && tier >= 2);
  fill.style.width = show ? (Math.max(0, Math.min(1, charge01)) * 100).toFixed(1) + '%' : '0%';
}
function uiDamageFlash() { dmgFlash = 0.6; }
let _hitMarkT = 0, _hitMarkKill = false;
function uiHitMarker(isKill) {
  _hitMarkT = isKill ? 0.24 : 0.14;
  _hitMarkKill = !!isKill;
  if (refs.hitMarker) {
    refs.hitMarker.classList.toggle('kill', _hitMarkKill);
    refs.hitMarker.style.opacity = '1';
  }
}
function uiDeath() { refs.death.style.display = 'flex'; }
function uiRespawned() { refs.death.style.display = 'none'; }

let toastTimer = null;
function uiToast(title, sub) {
  const t = refs.toast;
  t.innerHTML = '<div class="t1"></div>' + (sub ? '<div class="t2"></div>' : '');
  t.querySelector('.t1').textContent = title;
  if (sub) t.querySelector('.t2').textContent = sub;
  t.classList.remove('show');
  void t.offsetWidth; // restart CSS animation
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3400);
}

function uiXpPop(tag, amount, detail) {
  const wrap = refs.xpPop;
  if (!wrap || typeof wrap.appendChild !== 'function' || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
  const el = document.createElement('div');
  el.className = 'xp-pop-item';
  const lbl = tag ? (' · ' + String(tag).toUpperCase()) : '';
  const det = detail ? (' (' + detail + ')') : '';
  el.textContent = `+${Math.round(amount || 0)} XP${lbl}${det}`;
  wrap.appendChild(el);
  // Keep stack compact (max 4 visible at once)
  while (wrap.children && wrap.children.length > 4 && typeof wrap.removeChild === 'function' && wrap.firstChild) {
    wrap.removeChild(wrap.firstChild);
  }
  setTimeout(() => {
    if (el.parentNode && typeof el.parentNode.removeChild === 'function') el.parentNode.removeChild(el);
  }, 1900);
}

// ---------- per-frame ----------
let uiSlowT = 0.1, uiHitchT = 0;
// Legacy verbose 1s ?prof stream (only when ?prof is explicitly in the URL;
// always-on hitch + 5s summary telemetry is handled in main.js via profQueueSend).
const _URL_PROF = typeof location !== 'undefined' && location.search.indexOf('prof') >= 0;
function uiUpdate(dt) {
  uiSlowT += dt;
  const slow = uiSlowT >= 0.1;
  if (slow) uiSlowT = 0;
  const now = performance.now();
  fpsFrames++;
  if (now - fpsLast >= 1000) {
    const fps = Math.round(fpsFrames * 1000 / (now - fpsLast));
    const maxMs = typeof TK_FRAME_MAX !== 'undefined' ? TK_FRAME_MAX : 0;
    let txt = `${fps} FPS`;
    if (typeof TK_PROF !== 'undefined' && TK_PROF) {
      const parts = Object.keys(TK_PROF).filter(k => k !== 'awake').map(k => [k, TK_PROF[k] / fpsFrames]).sort((a, b) => b[1] - a[1]).slice(0, 5);
      txt += `  max:${maxMs.toFixed(0)}ms  ` + parts.map(p => p[0] + ':' + p[1].toFixed(1)).join(' ');
      if (TK_PROF.awake) txt += '  awake:' + Math.round(TK_PROF.awake / fpsFrames);
      if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD.profile && PHYS_WORLD.doProfiling) { const pr = PHYS_WORLD.profile; txt += '  | bp:' + (pr.broadphase || 0).toFixed(1) + ' np:' + (pr.narrowphase || 0).toFixed(1) + ' sol:' + (pr.solve || 0).toFixed(1) + ' pairs:' + (pr.broadphasePairs || 0); }
      if (typeof renderer !== 'undefined' && renderer && renderer.info) { const ri = renderer.info.render; txt += '  | dc:' + ri.calls + ' tri:' + (ri.triangles / 1e6).toFixed(2) + 'M dpr:' + renderer.getPixelRatio().toFixed(2); }
      if (typeof TK_MEM_LAST !== 'undefined' && TK_MEM_LAST) {
        const m = TK_MEM_LAST;
        const mParts = [];
        if (m.ram) mParts.push('RAM:' + m.ram.usedMB.toFixed(0) + 'MB');
        if (m.vram) mParts.push('VRAM:~' + m.vram.totalMB.toFixed(0) + 'MB(T:' + m.vram.texMB.toFixed(0) + ' G:' + m.vram.geoMB.toFixed(0) + ' RT:' + m.vram.rtMB.toFixed(0) + ')');
        if (mParts.length) txt += '  | ' + mParts.join(' ');
      }
      if (_URL_PROF && typeof profQueueSend === 'function') {
        const sample = { type: 'prof1s', sid: typeof TK_PROF_SESSION !== 'undefined' ? TK_PROF_SESSION : '', t: Date.now(), fps, maxMs: +maxMs.toFixed(1), ms: {}, awake: Math.round(TK_PROF.awake ? TK_PROF.awake / fpsFrames : 0), dpr: (typeof renderer !== 'undefined' && renderer.getPixelRatio) ? renderer.getPixelRatio() : 0, tag: (/[?&]tag=([^&]+)/.exec(location.search) || [])[1] || '' };
        for (const k in TK_PROF) if (k !== 'awake') sample.ms[k] = +(TK_PROF[k] / fpsFrames).toFixed(2);
        if (typeof PHYS_WORLD !== 'undefined' && PHYS_WORLD && PHYS_WORLD.profile && PHYS_WORLD.doProfiling) { const pr = PHYS_WORLD.profile; sample.phys = { bp: +(pr.broadphase || 0).toFixed(2), np: +(pr.narrowphase || 0).toFixed(2), sol: +(pr.solve || 0).toFixed(2), pairs: pr.broadphasePairs || 0 }; }
        if (typeof renderer !== 'undefined' && renderer && renderer.info) { const ri = renderer.info.render; sample.dc = ri.calls; sample.tri = ri.triangles; }
        profQueueSend(sample, false);
      }
      for (const k in TK_PROF) delete TK_PROF[k];
    }
    // single-frame hitch capture — catches true spikes (>=50ms with perf HUD,
    // >=80ms normally) including off-rAF stalls (async callbacks, GC, shaders)
    if (typeof TK_HITCH_PEAK !== 'undefined' && TK_HITCH_PEAK && refs.hitchTag) {
      const h = TK_HITCH_PEAK;
      const parts = [];
      if (h.betweenMs >= 25) parts.push('gap:' + h.betweenMs.toFixed(0));
      if (h.async && h.async.length) {
        for (let i = 0; i < Math.min(2, h.async.length); i++) parts.push(h.async[i].n + ':' + h.async[i].ms.toFixed(0));
      }
      for (const p of h.top) parts.push(p[0] + ':' + p[1].toFixed(0));
      refs.hitchTag.textContent = `HITCH ${h.total.toFixed(0)}ms  ${parts.slice(0, 5).join(' ')}  | dc:${h.dc} tri:${(h.tri / 1e6).toFixed(2)}M`;
      refs.hitchTag.classList.remove('hidden');
      clearTimeout(uiHitchT);
      uiHitchT = setTimeout(() => refs.hitchTag && refs.hitchTag.classList.add('hidden'), 10000);
      TK_HITCH_PEAK = null;
    }
    if (typeof TK_FRAME_MAX !== 'undefined') TK_FRAME_MAX = 0;
    if (typeof TK_FRAME_WORK_MAX !== 'undefined') TK_FRAME_WORK_MAX = 0;
    refs.fpsTag.textContent = txt;
    fpsFrames = 0; fpsLast = now;
  }

  dmgFlash = Math.max(0, dmgFlash - dt * 1.8);
  const isGod = typeof player !== 'undefined' && !!player.god;
  if (isGod !== _lastGodUi) uiSyncGodMode();
  const isTimePaused = typeof window !== 'undefined' && !!window.TIME_PAUSE;
  if (isTimePaused !== _lastTimePauseUi) uiSyncTimePause();
  const maxHp = typeof playerMaxHp === 'function' ? playerMaxHp() : PLAYER.hpMax;
  const hpFrac = Math.max(0, Math.min(1, player.hp / Math.max(1, maxHp)));
  refs.hpFill.style.width = (hpFrac * 100).toFixed(1) + '%';
  refs.hpFill.style.background = isGod
    ? 'linear-gradient(90deg, #e0a82e, #ffe066)'
    : (hpFrac < 0.3 ? '#ff5566' : '#59d98c');

  // vignette: damage flash + low-hp pulse
  let vig = dmgFlash * 0.55;
  if (hpFrac < 0.3 && !player.dead) vig = Math.max(vig, 0.18 + 0.12 * Math.sin(performance.now() / 180));
  refs.vignette.style.opacity = vig.toFixed(2);

  // hitmarker / kill-confirm fade
  if (_hitMarkT > 0 && refs.hitMarker) {
    _hitMarkT = Math.max(0, _hitMarkT - dt);
    refs.hitMarker.style.opacity = (_hitMarkT / (_hitMarkKill ? 0.24 : 0.14)).toFixed(2);
  }

  // damage-direction arc — fades over ~0.9s, rotated toward the attacker
  const hAge = player.hurtT ? now / 1000 - player.hurtT : 99;
  if (refs.dmgDir) {
    if (hAge < 0.9) {
      refs.dmgDir.style.opacity = (0.8 * (1 - hAge / 0.9)).toFixed(2);
      refs.dmgDir.style.transform = `rotate(${(player.hurtAng * 180 / Math.PI).toFixed(1)}deg)`;
    } else refs.dmgDir.style.opacity = '0';
  }

  // slow-changing readouts — refreshed ~10x/sec instead of every frame
  if (slow) {
    const hSpeed = Math.sqrt(player.vel.x * player.vel.x + player.vel.z * player.vel.z);
    refs.coords.textContent =
      `X ${player.pos.x.toFixed(0)}  Z ${player.pos.z.toFixed(0)}  Y ${player.pos.y.toFixed(0)}m` +
      `  ·  SPD ${hSpeed.toFixed(1)} m/s`;

    // TK mastery + push/pull mode readout
    refs.powerTag.textContent =
      `PWR Lv.${prog.level} · ${Math.round(xpFrac() * 100)}%` +
      ` · lift ≤${liftCap()}kg` +
      (prog.points ? ` · PTS ${prog.points}` : '') +
      (typeof natureConceal === 'function' && natureConceal(player.pos.x, player.pos.z) > 0.4 ? ' · HIDING' : '');
    const pull = typeof tk !== 'undefined' && tk.pullMode;
    const smallMulti = typeof tk !== 'undefined' && tk.held && tk.held.isSmallMulti && tk.held.members;
    const heavy = typeof tk !== 'undefined' && (tk.heavyGrab || (tk.held && !tk.held.isSmallMulti && (tk.held.kind === 'struct_root' || tk.held.kind === 'heavy_group' || tk.held.heavyPull)));
    const tether = typeof tk !== 'undefined' && (tk.tetherSrc || (tk.held && tk.held.tether));
    const seismic = typeof tk !== 'undefined' && tk.held && tk.held.cluster && tk.held.cluster.blocks.length > 1;
    const wpActive = (typeof fpWeapon !== 'undefined' && fpWeapon && fpWeapon.active !== 'none' && fpWeapon.equipW > 0.45 && fpWeapon.tkTuck < 0.45)
      ? fpWeapon.active : null;
    if (typeof isDebrisBallCharging === 'function' && isDebrisBallCharging()) {
      const dbs = typeof getDebrisBallState === 'function' ? getDebrisBallState() : null;
      const dStr = dbs ? dbs.diameter.toFixed(1) + 'm' : '';
      const mStr = dbs && dbs.mass >= 1000 ? (dbs.mass / 1000).toFixed(1) + 't' : (dbs ? Math.round(dbs.mass) + 'kg' : '');
      refs.modeTag.textContent = `DEBRIS BALL · ${dStr} · ${mStr} [RELEASE]`;
      refs.modeTag.className = 'pull';
    } else if (seismic || heavy || smallMulti || tether || (typeof tk !== 'undefined' && tk.held)) {
      refs.modeTag.textContent = seismic ? 'TK SEISMIC' : smallMulti ? ('TK MULTI ×' + tk.held.members.length) : heavy ? 'TK HEAVY' : tether ? 'TK TETHER' : pull ? 'TK PULL' : 'TK HOLD';
      refs.modeTag.className = 'pull';
    } else if (typeof invIsDebrisBallEquipped === 'function' && invIsDebrisBallEquipped()) {
      const bm = typeof tkActiveMod === 'function' ? tkActiveMod('debrisBall') : 'burst';
      refs.modeTag.textContent = bm === 'heavy' ? 'BALL · HEAVY MASS [HOLD LMB]' : 'BALL · BURST [HOLD LMB]';
      refs.modeTag.className = 'pull';
    } else if (typeof invIsShieldEquipped === 'function' && invIsShieldEquipped()) {
      const sm = typeof tkActiveMod === 'function' ? tkActiveMod('shield') : 'wide';
      refs.modeTag.textContent = sm === 'deflect' ? 'SHIELD · DEFLECT [2]' : 'SHIELD · WIDE [2]';
      refs.modeTag.className = 'pull';
    } else if (typeof invIsGravelEquipped === 'function' && invIsGravelEquipped()) {
      const gm = typeof tkActiveMod === 'function' ? tkActiveMod('gravel') : 'scatter';
      refs.modeTag.textContent = gm === 'slug' ? 'GRAVEL · SLUG [1]' : 'GRAVEL · SCAT [1]';
      refs.modeTag.className = 'push';
    } else if (wpActive === 'gun') {
      refs.modeTag.textContent = 'SIDEARM [6/X]';
      refs.modeTag.className = 'push';
    } else if (wpActive === 'club') {
      refs.modeTag.textContent = 'WAR CLUB [7/X]';
      refs.modeTag.className = 'push';
    } else {
      const bUnlocked = typeof skillUnlocked === 'function' && skillUnlocked('debrisBall');
      refs.modeTag.textContent = pull ? 'TK PULL' : (bUnlocked ? 'TK PUSH · [1]GRVL [2]SHLD [3]BALL' : 'TK PUSH · [1]GRVL [2]SHLD');
      refs.modeTag.className = pull ? 'pull' : 'push';
    }
    // Compact stealth visibility HUD (HIDDEN / DIM / LIT / SUSPICIOUS / SPOTTED)
    if (refs.stealthHud && typeof stealthGetState === 'function') {
      const st = stealthGetState();
      const lbl = st.label || 'LIT';
      const cls = 'state-' + lbl.toLowerCase();
      const pct = Math.round(Math.max(0, Math.min(1, st.visibility)) * 100);
      const crouchOn = !!st.crouched;
      if (refs._lastStealthCls !== cls) {
        refs._lastStealthCls = cls;
        refs.stealthHud.className = cls;
      }
      if (refs._lastStealthLbl !== lbl && refs.stealthLabel) {
        refs._lastStealthLbl = lbl;
        refs.stealthLabel.textContent = lbl;
      }
      if (refs._lastStealthCrouch !== crouchOn && refs.stealthCrouch) {
        refs._lastStealthCrouch = crouchOn;
        refs.stealthCrouch.classList.toggle('hidden', !crouchOn);
      }
      const wPct = (lbl === 'SPOTTED' ? 100 : pct) + '%';
      if (refs._lastStealthW !== wPct && refs.stealthFill) {
        refs._lastStealthW = wPct;
        refs.stealthFill.style.width = wPct;
      }
    }
    drawMinimap(player.pos, player.yaw);
  }

  // wanted/"spotted"/occupation indicator — cached DOM key avoids per-frame innerHTML rebuilds
  if (typeof wantedLevel === 'function' && refs.alertTag) {
    const wl = wantedLevel();
    const wState = typeof wantedState === 'function' ? wantedState() : (wl > 0 ? 'pursuit' : 'peaceful');
    const sFrac = typeof wantedSearchFrac === 'function' ? wantedSearchFrac() : 0;
    const sp = typeof sentrySpotted === 'function' && sentrySpotted();
    const ol = typeof occupationLevel === 'function' ? occupationLevel() : 0;
    if (wl > 0 || sp || ol > 0) {
      const alertKey = wl + '|' + wState + '|' + (sp ? 1 : 0) + '|' + ol;
      if (refs._lastAlertKey !== alertKey) {
        refs._lastAlertKey = alertKey;
        refs.alertTag.classList.remove('hidden');
        let html = '';
        if (wl > 0) {
          const maxLv = (typeof WANTED !== 'undefined' && WANTED.maxLevel) ? WANTED.maxLevel : 3;
          const filled = '★'.repeat(wl);
          const empty = '☆'.repeat(Math.max(0, maxLv - wl));
          html += `<span class="pips">${filled}<span class="pips-dim">${empty}</span></span> WANTED`;
          if (wState === 'searching') {
            html += `<div class="wanted-sub searching-lbl">SEARCHING · EVADE</div>`;
            html += `<div class="search-bar"><div class="search-fill"></div></div>`;
          } else {
            html += `<div class="wanted-sub pursuit-lbl">${sp ? '◉ SPOTTED · PURSUIT' : 'PURSUIT ACTIVE'}</div>`;
          }
        } else if (ol > 0) {
          html += `<span class="pips">${'▲'.repeat(ol)}</span> ALERT`;
        }
        if (wl > 0 && ol > 0) {
          html += `<div class="wanted-occ"><span class="pips">${'▲'.repeat(ol)}</span> CITY ALERT</div>`;
        }
        refs.alertTag.innerHTML = html;
        refs._searchFillEl = refs.alertTag.querySelector('.search-fill');
        refs.alertTag.classList.toggle('pursuit', wl > 0 && wState === 'pursuit');
        refs.alertTag.classList.toggle('searching', wl > 0 && wState === 'searching');
        refs.alertTag.classList.toggle('spotted', sp && wState !== 'searching');
      }
      if (wl > 0 && wState === 'searching' && refs._searchFillEl) {
        const pct = Math.max(0, Math.min(100, sFrac * 100)).toFixed(1) + '%';
        if (refs._lastSearchPct !== pct) {
          refs._lastSearchPct = pct;
          refs._searchFillEl.style.width = pct;
        }
      }
    } else if (refs._lastAlertKey !== 'none') {
      refs._lastAlertKey = 'none';
      refs._searchFillEl = null;
      refs._lastSearchPct = '';
      refs.alertTag.classList.add('hidden');
      refs.alertTag.classList.remove('pursuit', 'searching', 'spotted');
    }
  }

  // boss healthbar — nearest living boss within 30 m, hysteresis to 35 m
  let boss = null, bossD = Infinity;
  if (typeof enemies !== 'undefined') {
    for (const e of enemies) {
      if (!e.boss || e.dead) continue;
      const bp = e.body.position;
      // measure feet-to-feet — a 40 m giant's body center is ~20 m up
      const d = Math.hypot(bp.x - player.pos.x, (bp.y - (e.lift || 0)) - player.pos.y, bp.z - player.pos.z);
      if (d < bossD) { bossD = d; boss = e; }
    }
  }
  if (boss) {
    // JOTUN's bar is visible across the whole arena approach — 300 m
    const showR = boss.kind === 'icegiant' ? 300 : 30;
    const hideR = boss.kind === 'icegiant' ? 320 : 35;
    if (bossD < showR) bossBarOn = true;
    else if (bossD > hideR) bossBarOn = false;
    if (bossBarOn) {
      refs.bossName.textContent = (boss.bossName || 'BOSS') + (boss.iceAegis ? ' · AEGIS' : '');
      refs.bossBar.classList.remove('hidden');
      refs.bossHpFill.style.width = (Math.max(0, Math.min(1, boss.hp / boss.maxHp)) * 100).toFixed(1) + '%';
    } else refs.bossBar.classList.add('hidden');
  } else {
    bossBarOn = false;
    refs.bossBar.classList.add('hidden');
  }
}
