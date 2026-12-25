// ============================================================
// progression.js — TK Mastery. "Resonance" XP is earned by
// doing telekinetic work (holding mass, throwing, shoving,
// breaking things). Levels raise your mass ceiling, hold speed
// and energy efficiency. Progress persists in localStorage.
// ============================================================

const TK_SAVE_KEY = 'psion_tk_v1';
const LEVEL_CAP = 100; // mastery ceiling — ASCEND resets the cycle
const prog = {
  level: 1,
  xp: 0,
  gold: 0,          // town currency — future shops spend it
  points: 0,        // unspent upgrade points — +1 per level, +1 per boss kill
  skills: {},       // legacy map kept for backward save compatibility
  stats: { maxHp: 0, tkMax: 0, tkRegen: 0 }, // core stat upgrade ranks (TAB menu)
  mods: { gravel: 'scatter', shield: 'wide', debrisBall: 'burst' }, // freely swappable A/B ability specializations
  seen: {},        // milestone level -> true (each message shows once ever)
  ascensions: 0,   // completed ascensions — each grants permanent ×4 XP
  story: null,     // Combine arc state — owned by story.js, see freshStory()
  lastSave: 0,
};

// One-time milestone messages, keyed by level reached
const TK_MILESTONES = [2, 4, 5, 7, 12, 18, 21, 30];
const MILESTONE_TEXT = {
  2:  'Shove [RMB] unlocked — fire a kinetic shockwave pulse.',
  4:  'Pin [MMB] unlocked — freeze objects or enemies mid-air.',
  5:  'Pull [Ctrl+RMB] unlocked — yank distant targets and loose cover toward you.',
  7:  'Slot [2] Debris Shield unlocked — raise an orbiting shard barrier to block gunfire.',
  12: 'Gravel Pouch evolved — 6/6 charges and tighter, faster orbiting chips.',
  18: 'Slot [3] Debris Ball unlocked — hold LMB to gather a rotating rubble sphere, release to hurl.',
  21: 'Structural masonry unlocked — concrete walls, columns, and slabs now yield to your TK.',
  30: 'You are the storm the world bends around.',
};

// ---------- derived stats (read live everywhere) ----------
function _tkProgCfg() {
  return (typeof TK_PROGRESSION !== 'undefined' && TK_PROGRESSION) ? TK_PROGRESSION : {
    structuralUnlockLevel: 21,
    fragileGlassLevel: 1,
    fragileTrimLevel: 1,
    fragileSignLevel: 3,
    fragileAwningLevel: 6,
    multiGrabMaxMass: 3.5,
    multiGrabRadiusBase: 2.35,
    multiGrabRadiusPerLv: 0.11,
    multiGrabRadiusMax: 4.8,
    multiGrabTiers: [
      { minLevel: 1, count: 1 }, { minLevel: 3, count: 2 },
      { minLevel: 7, count: 3 }, { minLevel: 12, count: 4 },
      { minLevel: 18, count: 5 }, { minLevel: 21, count: 6 },
    ],
    pinDurationBonusPerLv: 0.05,
    xpCurveBase: 85,
    xpCurveExp: 1.26,
    strainNearCapStart: 0.45,
    strainMaxMult: 1.45,
    sameObjWindowSec: 18.0,
    sameObjMoveResetDist: 3.5,
    sameObjSteps: [1.0, 0.80, 0.55, 0.35, 0.22, 0.15],
    bonusXp: { DISTRACTION: 28, STEALTH: 32, PIN: 26, 'COVER RIP': 30, CLEAN: 45 },
    bonusCooldownSec: { DISTRACTION: 3.0, STEALTH: 3.2, PIN: 2.5, 'COVER RIP': 3.5, CLEAN: 12.0 },
    cleanMaxCollateral: 1,
  };
}

function tkXpNeed(level) {
  const cfg = _tkProgCfg();
  const L = Math.max(1, level);
  return Math.round(cfg.xpCurveBase * Math.pow(L, cfg.xpCurveExp));
}
function liftCap()      { const L = Math.max(1, prog.level); return 12 + 24 * (L - 1); } // kg you can seize — Lv1=12kg, Lv21=492kg
function tkStructuralUnlocked() { return Math.max(1, prog.level) >= _tkProgCfg().structuralUnlockLevel; }
function tkFragileUnlockLevel(kind) {
  const cfg = _tkProgCfg();
  if (kind === 'glass' || kind === 'fragile_glass') return cfg.fragileGlassLevel;
  if (kind === 'trim' || kind === 'fragile_trim') return cfg.fragileTrimLevel;
  if (kind === 'sign' || kind === 'fragile_sign') return cfg.fragileSignLevel;
  if (kind === 'awning' || kind === 'fragile_awning') return cfg.fragileAwningLevel;
  return 1;
}
function tkMultiGrabMaxCount(levelOverride) {
  const L = Math.max(1, levelOverride !== undefined ? levelOverride : prog.level);
  const tiers = _tkProgCfg().multiGrabTiers || [];
  let count = 1;
  for (let i = 0; i < tiers.length; i++) {
    if (L >= tiers[i].minLevel) count = tiers[i].count;
  }
  return count;
}
function tkMultiGrabRadius(levelOverride) {
  const L = Math.max(1, levelOverride !== undefined ? levelOverride : prog.level);
  const cfg = _tkProgCfg();
  return Math.min(cfg.multiGrabRadiusMax || 4.8, (cfg.multiGrabRadiusBase || 2.35) + (L - 1) * (cfg.multiGrabRadiusPerLv || 0.11));
}
// Pin duration perk: reduces pin energy drain smoothly per level (1.0x at Lv1 -> 2.0x duration at Lv21)
function tkPinDurationMult(levelOverride) {
  const L = Math.max(1, levelOverride !== undefined ? levelOverride : prog.level);
  return 1 + (_tkProgCfg().pinDurationBonusPerLv || 0.05) * (L - 1);
}
// Core stat upgrade rank & active A/B mod accessors
function tkStatRank(id) {
  const s = prog.stats || {};
  return Math.max(0, Math.floor(s[id] || 0));
}
function tkActiveMod(slotKey) {
  const m = prog.mods || {};
  if (slotKey === 'gravel') return m.gravel === 'slug' ? 'slug' : 'scatter';
  if (slotKey === 'shield') return m.shield === 'deflect' ? 'deflect' : 'wide';
  if (slotKey === 'debrisBall') return m.debrisBall === 'heavy' ? 'heavy' : 'burst';
  return null;
}
function _tkDebrisBallCfg() {
  return (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.debrisBall) ? TK_FEEL.debrisBall : {
    unlockLevel: 18, massDensityK: 62.5, diamLv18: 3.45, diamLv20: 4.0, diamLv50: 12.0, diamCeiling: 14.0,
    chargeSecLv18: 11.5, chargeSecLv50: 18.0, chargeSecCap: 20.0,
    burst: { radiusMult: 1.12, massMult: 1.0 },
    heavy: { radiusMult: 0.88, massMult: 1.25 },
  };
}
function tkDebrisBallBaseMaxDiam(levelOverride) {
  const cfg = _tkDebrisBallCfg();
  const L = Math.max(1, Math.min(LEVEL_CAP, levelOverride !== undefined ? levelOverride : prog.level));
  const d18 = cfg.diamLv18 || 3.45;
  const d20 = cfg.diamLv20 || 4.00;
  const d50 = cfg.diamLv50 || 12.00;
  const dCap = cfg.diamCeiling || 14.00;
  if (L <= 20) {
    const u = Math.max(0, Math.min(1, (L - 18) / 2));
    return d18 + (d20 - d18) * u;
  }
  if (L <= 50) {
    const u = (L - 20) / 30;
    return d20 + (d50 - d20) * Math.pow(u, 0.92);
  }
  return d50 + (dCap - d50) * (1 - Math.exp(-(L - 50) / 35));
}
function tkDebrisBallMaxDiameter(levelOverride, modOverride) {
  const cfg = _tkDebrisBallCfg();
  const mod = modOverride || tkActiveMod('debrisBall');
  const mSpec = mod === 'heavy' ? cfg.heavy : cfg.burst;
  return tkDebrisBallBaseMaxDiam(levelOverride) * ((mSpec && mSpec.radiusMult) || 1.0);
}
function tkDebrisBallMaxMass(levelOverride, modOverride) {
  const cfg = _tkDebrisBallCfg();
  const mod = modOverride || tkActiveMod('debrisBall');
  const mSpec = mod === 'heavy' ? cfg.heavy : cfg.burst;
  const baseD = tkDebrisBallBaseMaxDiam(levelOverride);
  const k = cfg.massDensityK || 62.5;
  return Math.round(k * baseD * baseD * baseD * ((mSpec && mSpec.massMult) || 1.0));
}
function tkDebrisBallChargeDuration(levelOverride) {
  const cfg = _tkDebrisBallCfg();
  const L = Math.max(1, Math.min(LEVEL_CAP, levelOverride !== undefined ? levelOverride : prog.level));
  const t18 = cfg.chargeSecLv18 || 11.5;
  const t50 = cfg.chargeSecLv50 || 18.0;
  const tCap = cfg.chargeSecCap || 20.0;
  if (L <= 50) {
    const u = Math.max(0, Math.min(1, (L - 18) / 32));
    return t18 + (t50 - t18) * u;
  }
  const hi = Math.max(0, Math.min(1, (L - 50) / Math.max(1, LEVEL_CAP - 50)));
  return t50 + (tCap - t50) * hi;
}
function tkDebrisBallDrainRate(chargeFrac, levelOverride) {
  // Natural TK energy drain curve calibrated to baseline level energy pool:
  // at rank-0 TK Energy Max, a full 10-18s charge consumes ~100% of a full bar
  // (upgrading TK Energy Max grants comfortable reserve; starting low caps size early).
  const L = Math.max(1, Math.min(LEVEL_CAP, levelOverride !== undefined ? levelOverride : prog.level));
  const p10 = L > 10 ? Math.pow(1.1, L - 10) : 1;
  const basePool = (24 + 14 * (L - 1)) * p10;
  const dur = Math.max(8, tkDebrisBallChargeDuration(L));
  const f = Math.max(0, Math.min(1, chargeFrac || 0));
  return (basePool / dur) * (0.48 + 1.04 * f);
}
function playerMaxHp() {
  const base = (typeof PLAYER !== 'undefined' && PLAYER && PLAYER.hpMax) ? PLAYER.hpMax : 100;
  const per = (typeof TK_UPGRADES !== 'undefined' && TK_UPGRADES.stats && TK_UPGRADES.stats.maxHp)
    ? TK_UPGRADES.stats.maxHp.perRank : 20;
  return base + tkStatRank('maxHp') * per;
}
function tkGravelMaxCharges(levelOverride) {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.gravel) || {
    maxCharges: 4, maxChargesLv12: 6, chargesUpgradeLevel: 12,
  };
  const L = Math.max(1, levelOverride !== undefined ? levelOverride : prog.level);
  return L >= (cfg.chargesUpgradeLevel || 12) ? (cfg.maxChargesLv12 || 6) : (cfg.maxCharges || 4);
}
function tkGravelReloadTime(levelOverride) {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.gravel) || {
    reloadTime: 1.10, reloadTimeLv12: 0.88, reloadTimeLv21: 0.72,
  };
  const L = Math.max(1, levelOverride !== undefined ? levelOverride : prog.level);
  const t1 = cfg.reloadTime || 1.10;
  const t12 = cfg.reloadTimeLv12 || 0.88;
  const t21 = cfg.reloadTimeLv21 || 0.72;
  if (L <= 12) {
    const u = Math.max(0, Math.min(1, (L - 1) / 11));
    return t1 + (t12 - t1) * u;
  }
  const u = Math.max(0, Math.min(1, (L - 12) / 9));
  return t12 + (t21 - t12) * u;
}
// Seismic Grip tear budget — total kg a growing cluster may hold. Unlocks naturally at Lv 21.
function seismicCap()  { const L = Math.max(1, prog.level); return (typeof skillUnlocked === 'function' ? skillUnlocked('seismic') : L >= 21) ? 1500 + 220 * Math.max(0, L - 21) : 0; }
// Late-mastery seismic pacing: past Lv50 the tear quickens (1 s rings
// instead of 3) and hurled-tear launch speed ramps to 2x by Lv100.
function seismicGrowInterval() { return prog.level > 50 ? 1.0 : 3.0; }
function tearThrowMult()      { return 1 + Math.min(1, Math.max(0, (prog.level - 50) / 50)); }
// Standing-hurl floor for tears — no swing speed required: the grip
// launches the chunk toward your aim. 10 m/s base on the same ramp
// → 20 m/s at Lv100.
function tearThrowMinSpeed()  { return 10 * tearThrowMult(); }
function tkPowerMult()  { return 0.8 + 0.15 * prog.level; }       // hold speed / throw power / TK damage — softer early, mastery still wins late
function tkGravelSpeed(levelOverride) {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.gravel) || { speedLv1: 24, speedLv20: 54, speedCap: 72 };
  const L = Math.max(1, Math.min(LEVEL_CAP, levelOverride !== undefined ? levelOverride : prog.level));
  if (L <= 20) {
    const t = (L - 1) / 19;
    return cfg.speedLv1 + (cfg.speedLv20 - cfg.speedLv1) * Math.pow(t, 0.88);
  }
  const hi = (L - 20) / Math.max(1, LEVEL_CAP - 20);
  return cfg.speedLv20 + (cfg.speedCap - cfg.speedLv20) * Math.min(1, hi);
}
function tkGravelDamage(levelOverride) {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.gravel) || { dmgLv1: 7, dmgLv20: 38, dmgCap: 68 };
  const L = Math.max(1, Math.min(LEVEL_CAP, levelOverride !== undefined ? levelOverride : prog.level));
  if (L <= 20) {
    const t = (L - 1) / 19;
    return cfg.dmgLv1 + (cfg.dmgLv20 - cfg.dmgLv1) * Math.pow(t, 1.05);
  }
  const hi = (L - 20) / Math.max(1, LEVEL_CAP - 20);
  return cfg.dmgLv20 + (cfg.dmgCap - cfg.dmgLv20) * Math.min(1, hi);
}
function tkGravelImpulse(levelOverride) {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.gravel) || { impulseLv1: 12, impulseLv20: 42, impulseCap: 72 };
  const L = Math.max(1, Math.min(LEVEL_CAP, levelOverride !== undefined ? levelOverride : prog.level));
  if (L <= 20) {
    const t = (L - 1) / 19;
    return cfg.impulseLv1 + (cfg.impulseLv20 - cfg.impulseLv1) * Math.pow(t, 0.95);
  }
  const hi = (L - 20) / Math.max(1, LEVEL_CAP - 20);
  return cfg.impulseLv20 + (cfg.impulseCap - cfg.impulseLv20) * Math.min(1, hi);
}
function tkSmallPropLaunchSpeed(mass, levelOverride) {
  const cfg = (typeof TK_FEEL !== 'undefined' && TK_FEEL && TK_FEEL.smallProp) || { lightMassMax: 12, speedLv1: 18.5, speedLv20: 44, speedCap: 55 };
  const L = Math.max(1, Math.min(LEVEL_CAP, levelOverride !== undefined ? levelOverride : prog.level));
  let v;
  if (L <= 20) {
    const t = (L - 1) / 19;
    v = cfg.speedLv1 + (cfg.speedLv20 - cfg.speedLv1) * Math.pow(t, 0.92);
  } else {
    const hi = (L - 20) / Math.max(1, LEVEL_CAP - 20);
    v = cfg.speedLv20 + (cfg.speedCap - cfg.speedLv20) * Math.min(1, hi);
  }
  const m = Math.max(0.2, mass || 1);
  // Subtle mass taper for 1..12 kg everyday objects (0.4kg tin can = 100%, 12kg = ~82%)
  const massTaper = m <= 1.2 ? 1.0 : Math.max(0.78, 1.0 - ((m - 1.2) / Math.max(1, cfg.lightMassMax - 1.2)) * 0.18);
  return Math.min(cfg.speedCap, v * massTaper);
}
function tkDrainMult()  { return 1 / (1 + 0.08 * prog.level); }  // energy efficiency
// Past Lv10, energy pool and regen compound +10% per level.
function postTenMult()   { const L = Math.max(1, prog.level); return L > 10 ? Math.pow(1.1, L - 10) : 1; }
function tkEnergyMax()  {
  const L = Math.max(1, prog.level);
  const pct = (typeof TK_UPGRADES !== 'undefined' && TK_UPGRADES.stats && TK_UPGRADES.stats.tkMax)
    ? TK_UPGRADES.stats.tkMax.perRankPct : 15;
  const statMult = 1 + (tkStatRank('tkMax') * pct) / 100;
  return (24 + 14 * (L - 1)) * postTenMult() * statMult;
}
function tkEnergyStart(){ return tkEnergyMax(); }
function tkRegen()       {
  const L = Math.max(1, prog.level);
  const pct = (typeof TK_UPGRADES !== 'undefined' && TK_UPGRADES.stats && TK_UPGRADES.stats.tkRegen)
    ? TK_UPGRADES.stats.tkRegen.perRankPct : 16;
  const statMult = 1 + (tkStatRank('tkRegen') * pct) / 100;
  return (6 + 2.2 * L) * postTenMult() * statMult;
}
function tkLiftMult()    { const L = Math.max(1, prog.level); return Math.min(1, 0.14 + 0.07 * (L - 1)); }
// Reach grows with mastery: 15 m at Lv1, +3.2 m/level (~60 m at Lv15),
// hard-capped at TK.grabRange.
function tkRangeMax()    { const L = Math.max(1, prog.level); return Math.min(TK.grabRange, 15 + 3.2 * (L - 1)); }
// RMB push/pull reach: 6 m at Lv1, +2 m/level — a point-blank shove early,
// a siege wave late. Tighter than grab range: you can hold far, push near.
function tkForceRange()  { const L = Math.max(1, prog.level); return TK.shoveRangeBase + TK.shoveRangePerLevel * (L - 1); }
// Power at max range: 25% at Lv1, rising to 100% by Lv10 (no falloff after).
function tkFarPower()    { const L = Math.max(1, prog.level); return 0.25 + 0.75 * Math.min(1, (L - 1) / 9); }
// 1.0 point-blank → tkFarPower() at max range, linear between.
function tkDistMult(dist) {
  const r = Math.max(1, tkRangeMax());
  return 1 - (1 - tkFarPower()) * Math.min(1, Math.max(0, dist) / r);
}
// Hover top speed: 13 m/s at Lv1, +2.8/level, capped — mastery = velocity
function hoverSpeedMax() { const L = Math.max(1, prog.level); return Math.min(HOVER_SPEED_CAP, HOVER_SPEED_BASE + HOVER_SPEED_PER_LVL * (L - 1)); }
// Hover drain gets an extra mastery divisor on top of tkDrainMult —
// self-lift is strength-gated: ~0.1 s at Lv1 → ~10 s/bar near Lv8.
function hoverDrainMult() { const L = Math.max(1, prog.level); return 1 / (1 + TK.hoverLevelK * (L - 1)); }
function xpFrac()       { return Math.min(1, prog.xp / tkXpNeed(prog.level)); }

// ---------- ascension ----------
// At LEVEL_CAP the cycle can restart: level, XP, skill points and the
// skill tree all reset, and each ascension banks a permanent ×4 XP
// multiplier (multiplicative — Ascension II earns at ×16). Gold and
// milestone "seen" flags persist; prog.ascensions is the hook future
// ascension perks will read.
function xpMult()     { return Math.pow(4, prog.ascensions || 0); }
function canAscend()  { return prog.level >= LEVEL_CAP; }
// dev-only level grant — same rewards as a level-up (+1 skill point),
// stops at the cap. Wired to the +10 LEVEL button in the TAB panel.
function devLevelUp(n) {
  let gained = 0;
  for (let i = 0; i < n && prog.level < LEVEL_CAP; i++) {
    prog.level++; prog.points = (prog.points || 0) + 1; gained++;
  }
  if (!gained) return 0;
  saveProgress(true);
  if (typeof syncGravelCapacity === 'function') syncGravelCapacity(true);
  if (typeof audioLevelUp === 'function') audioLevelUp();
  uiToast('DEV LEVEL', 'LV ' + prog.level + ' — +' + gained + ' upgrade point' + (gained > 1 ? 's' : ''));
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  if (typeof refreshSkillMenu === 'function') refreshSkillMenu();
  return gained;
}
function ascend() {
  if (!canAscend()) return false;
  prog.ascensions = (prog.ascensions || 0) + 1;
  prog.level = 1; prog.xp = 0; prog.points = 0; prog.skills = {};
  prog.stats = { maxHp: 0, tkMax: 0, tkRegen: 0 };
  prog.story = null; // the Combine adapts — next cycle rewrites the arc
  prog.occ = null;   // the occupation resets with the world
  if (typeof syncGravelCapacity === 'function') syncGravelCapacity(true);
  saveProgress(true);
  uiToast('ASCENSION ' + prog.ascensions,
    'the cycle begins anew — XP gain now ×' + xpMult());
  if (typeof audioLevelUp === 'function') audioLevelUp();
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  if (typeof refreshSkillMenu === 'function') refreshSkillMenu();
  return true;
}

// ---------- persistence ----------
function loadProgress() {
  try {
    const s = JSON.parse(localStorage.getItem(TK_SAVE_KEY));
    if (s && typeof s.level === 'number') {
      prog.level = s.level; prog.xp = s.xp || 0; prog.gold = s.gold || 0;
      prog.seen = s.seen || {};
      prog.ascensions = s.ascensions || 0;
      prog.story = s.story || null;
      prog.occ = s.occ || null;
      prog.stats = {
        maxHp: (s.stats && Number.isFinite(s.stats.maxHp)) ? s.stats.maxHp : 0,
        tkMax: (s.stats && Number.isFinite(s.stats.tkMax)) ? s.stats.tkMax : 0,
        tkRegen: (s.stats && Number.isFinite(s.stats.tkRegen)) ? s.stats.tkRegen : 0,
      };
      prog.mods = {
        gravel: (s.mods && s.mods.gravel === 'slug') ? 'slug' : 'scatter',
        shield: (s.mods && s.mods.shield === 'deflect') ? 'deflect' : 'wide',
        debrisBall: (s.mods && s.mods.debrisBall === 'heavy') ? 'heavy' : 'burst',
      };
      if (s.points == null && s.skills == null) prog.points = s.level;
      else { prog.points = s.points || 0; prog.skills = s.skills || {}; }
    }
  } catch (e) {}
}
function saveProgress(force) {
  const now = performance.now() / 1000;
  if (!force && now - prog.lastSave < 5) return;
  prog.lastSave = now;
  try {
    localStorage.setItem(TK_SAVE_KEY, JSON.stringify({
      level: prog.level, xp: prog.xp, gold: prog.gold, points: prog.points,
      skills: prog.skills, stats: prog.stats, mods: prog.mods,
      seen: prog.seen, ascensions: prog.ascensions,
      story: prog.story, occ: prog.occ,
    }));
  } catch (e) {}
}
function resetProgress() {
  prog.level = 1; prog.xp = 0; prog.gold = 0; prog.points = 0;
  prog.skills = {};
  prog.stats = { maxHp: 0, tkMax: 0, tkRegen: 0 };
  prog.mods = { gravel: 'scatter', shield: 'wide', debrisBall: 'burst' };
  prog.seen = {}; prog.ascensions = 0; prog.story = null; prog.lastSave = 0;
  tkResetXpTrackers();
  if (typeof syncGravelCapacity === 'function') syncGravelCapacity(true);
  try { localStorage.removeItem(TK_SAVE_KEY); } catch (e) {}
  saveProgress(true);
}

// ---------- gold (shop currency) ----------
function gold()       { return prog.gold || 0; }
function addGold(n) {
  prog.gold = gold() + n;
  saveProgress(false);
  if (typeof uiSetResources === 'function' && typeof envResources !== 'undefined') uiSetResources(envResources);
}
function spendGold(n) {
  if (gold() < n) return false;
  prog.gold -= n;
  saveProgress(false);
  if (typeof uiSetResources === 'function' && typeof envResources !== 'undefined') uiSetResources(envResources);
  return true;
}

// ---------- skill points ----------
// +1 per TK level (inside awardTkXp's level loop) and +1 per boss kill
// (killEnemy calls this). Points persist with the save; RESTART WORLD
// wipes them along with everything else.
function addSkillPoint(src) {
  prog.points = (prog.points || 0) + 1;
  saveProgress(false);
  uiToast('SKILL POINT', src ? 'earned — ' + src : 'press TAB to spend it');
  if (typeof refreshSkillMenu === 'function') refreshSkillMenu();
}

// ---------- Hybrid XP: strain + gentle diminishing returns + grounded bonuses ----------
const _xpObjHistory = new WeakMap(); // object -> { x, y, z, uses, lastT }
let _xpLastObj = null;
const _xpBonusLastT = {};            // tag -> last award time (s)
const _xpEncounter = {
  active: false,
  startedT: 0,
  lastActionT: 0,
  enemiesEngaged: 0,
  enemiesDowned: 0,
  collateralHits: 0,
};

function tkResetXpTrackers() {
  _xpLastObj = null;
  for (const k in _xpBonusLastT) delete _xpBonusLastT[k];
  _xpEncounter.active = false;
  _xpEncounter.startedT = 0;
  _xpEncounter.lastActionT = 0;
  _xpEncounter.enemiesEngaged = 0;
  _xpEncounter.enemiesDowned = 0;
  _xpEncounter.collateralHits = 0;
}

function _xpNowSec() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() / 1000 : Date.now() / 1000;
}

function _xpPosOf(obj) {
  if (!obj) return null;
  if (obj.position && Number.isFinite(obj.position.x)) return obj.position;
  if (obj.body && obj.body.position && Number.isFinite(obj.body.position.x)) return obj.body.position;
  if (obj.pos && Number.isFinite(obj.pos.x)) return obj.pos;
  return null;
}

// Compute gentle diminishing-return multiplier when repeatedly lifting/pushing the
// EXACT same object in place. Moving it > 3.5m, switching objects, or waiting > 18s resets.
function tkSameObjectMult(sourceObj, increment) {
  if (!sourceObj || (typeof sourceObj !== 'object')) return 1.0;
  const cfg = _tkProgCfg();
  const now = _xpNowSec();
  const pos = _xpPosOf(sourceObj);
  const steps = cfg.sameObjSteps || [1.0, 0.80, 0.55, 0.35, 0.22, 0.15];
  let rec = _xpObjHistory.get(sourceObj);

  if (!rec || (now - rec.lastT) > (cfg.sameObjWindowSec || 18.0)) {
    rec = { x: pos ? pos.x : 0, y: pos ? pos.y : 0, z: pos ? pos.z : 0, uses: 0, lastT: now };
    _xpObjHistory.set(sourceObj, rec);
  } else {
    // Switching to another object gently cools previous repetition; moving the object
    // across the street (e.g. a real throw) resets the in-place counter cleanly.
    const moved = pos ? Math.hypot(pos.x - rec.x, pos.y - rec.y, pos.z - rec.z) : 0;
    if (moved >= (cfg.sameObjMoveResetDist || 3.5)) {
      rec.uses = 0;
      rec.x = pos.x; rec.y = pos.y; rec.z = pos.z;
    } else if (_xpLastObj && _xpLastObj !== sourceObj && rec.uses > 0) {
      rec.uses = Math.max(0, rec.uses - 1);
    }
  }

  const idx = Math.min(steps.length - 1, rec.uses);
  const mult = steps[idx];
  if (increment) {
    rec.uses = Math.min(steps.length - 1, rec.uses + 1);
    rec.lastT = now;
    if (pos) { rec.x = pos.x; rec.y = pos.y; rec.z = pos.z; }
    _xpLastObj = sourceObj;
  }
  return mult;
}

// Award snappy strain XP with weight-limit bonus and gentle in-place diminishing returns.
function awardTkStrainXp(baseXp, sourceObj, mass, opts) {
  if (!baseXp || baseXp <= 0 || (typeof player !== 'undefined' && player && player.dead)) return 0;
  const cfg = _tkProgCfg();
  const cap = Math.max(1, liftCap());
  const ratio = Math.max(0, Math.min(1.2, (mass || 0) / cap));
  const start = cfg.strainNearCapStart || 0.45;
  let strainMult = 1.0;
  if (ratio > start) {
    const t = Math.min(1, (ratio - start) / Math.max(0.05, 1.0 - start));
    strainMult = 1.0 + ((cfg.strainMaxMult || 1.45) - 1.0) * t;
  }
  const inc = !(opts && opts.continuous);
  const sameMult = sourceObj ? tkSameObjectMult(sourceObj, inc) : 1.0;
  const finalXp = baseXp * strainMult * sameMult;
  awardTkXp(finalXp);
  return finalXp;
}

// Award grounded smart-play bonus XP (DISTRACTION, STEALTH, PIN, COVER RIP, CLEAN)
// with clean per-tag debounce and compact floating XP pop feedback.
function awardTkBonusXp(tag, amountOverride, detail) {
  if (!tag || (typeof player !== 'undefined' && player && player.dead)) return 0;
  const cfg = _tkProgCfg();
  const key = String(tag).toUpperCase();
  const now = _xpNowSec();
  const cd = (cfg.bonusCooldownSec && cfg.bonusCooldownSec[key]) || 2.5;
  if (_xpBonusLastT[key] !== undefined && (now - _xpBonusLastT[key]) < cd) return 0;
  const amt = (amountOverride !== undefined && amountOverride > 0)
    ? amountOverride
    : ((cfg.bonusXp && cfg.bonusXp[key]) || 25);
  _xpBonusLastT[key] = now;
  awardTkXp(amt);
  if (typeof uiXpPop === 'function') uiXpPop(key, Math.round(amt * xpMult()), detail);
  return amt;
}

// Lightweight encounter tracker for CLEAN encounter completion bonus
function tkEncounterNoteCombat(engagedDelta) {
  const now = _xpNowSec();
  if (!_xpEncounter.active) {
    _xpEncounter.active = true;
    _xpEncounter.startedT = now;
    _xpEncounter.enemiesEngaged = 0;
    _xpEncounter.enemiesDowned = 0;
    _xpEncounter.collateralHits = 0;
  }
  _xpEncounter.lastActionT = now;
  if (engagedDelta > 0) _xpEncounter.enemiesEngaged += engagedDelta;
}

function tkEncounterNoteCollateral(weight) {
  if (!_xpEncounter.active) return;
  _xpEncounter.collateralHits += (weight || 1);
}

function tkEncounterNoteEnemyDown() {
  tkEncounterNoteCombat(1);
  _xpEncounter.enemiesDowned++;
  // If no other hostiles remain actively pursuing/attacking nearby, resolve cleanly
  let activeLeft = 0;
  if (typeof enemies !== 'undefined' && Array.isArray(enemies) && typeof player !== 'undefined' && player && player.pos) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || e.dead || e.asleep || !e.body) continue;
      if (e.aiState === 'chase' || e.aiState === 'attack' || e.aiState === 'search' || e.aiState === 'investigate') {
        const d = Math.hypot(e.body.position.x - player.pos.x, e.body.position.z - player.pos.z);
        if (d < 42) activeLeft++;
      }
    }
  }
  if (activeLeft === 0 && (typeof wantedLevel !== 'function' || wantedLevel() === 0)) {
    tkEncounterResolve('cleared');
  }
}

function tkEncounterResolve(reason) {
  if (!_xpEncounter.active) return false;
  const cfg = _tkProgCfg();
  const maxCollat = cfg.cleanMaxCollateral !== undefined ? cfg.cleanMaxCollateral : 1;
  const qualified = (_xpEncounter.enemiesDowned > 0 || _xpEncounter.enemiesEngaged > 0) &&
    _xpEncounter.collateralHits <= maxCollat;
  _xpEncounter.active = false;
  _xpEncounter.enemiesEngaged = 0;
  _xpEncounter.enemiesDowned = 0;
  _xpEncounter.collateralHits = 0;
  if (qualified) {
    awardTkBonusXp('CLEAN', undefined, reason || 'minimal collateral');
    return true;
  }
  return false;
}

// ---------- XP ----------
function awardTkXp(n) {
  if (!n || n <= 0 || (typeof player !== 'undefined' && player && player.dead)) return;
  prog.xp += n * xpMult(); // ascension multiplier applies to every source
  let leveled = false, ptsGained = 0;
  while (prog.xp >= tkXpNeed(prog.level) && prog.level < LEVEL_CAP) {
    prog.xp -= tkXpNeed(prog.level);
    prog.level++;
    prog.points = (prog.points || 0) + 1; // every level grants a skill point
    ptsGained++;
    leveled = true;
  }
  if (leveled) {
    saveProgress(true);
    if (typeof syncGravelCapacity === 'function') syncGravelCapacity(true);
    if (typeof audioLevelUp === 'function') audioLevelUp();
    if (typeof uiToast === 'function') {
      uiToast('TK MASTERY — LEVEL ' + prog.level,
        'your grip grows stronger · +' + ptsGained + ' upgrade point' + (ptsGained > 1 ? 's' : ''));
      if (prog.level >= LEVEL_CAP && !prog.seen.asc) {
        prog.seen.asc = true;
        uiToast('MAX MASTERY', 'press TAB — ASCENSION awaits');
      }
      // milestone messages — each fires exactly once, ever, staggered
      let mi = 0;
      for (const m of TK_MILESTONES) {
        if (prog.level >= m && !prog.seen[m]) {
          prog.seen[m] = true;
          (function (text, delay) { setTimeout(() => uiToast(text), delay); })(MILESTONE_TEXT[m], 1600 + mi++ * 2600);
        }
      }
    }
    if (typeof storyOnLevel === 'function') storyOnLevel(prog.level);
    if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
    if (typeof refreshSkillMenu === 'function') refreshSkillMenu();
    saveProgress(true);
  } else {
    saveProgress(false);
  }
}
