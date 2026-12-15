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
  points: 0,        // unspent skill points — +1 per level, +1 per boss kill
  skills: {},       // unlocked skill ids (root 'grab' is implicit)
  seen: {},        // milestone level -> true (each message shows once ever)
  ascensions: 0,   // completed ascensions — each grants permanent ×4 XP
  story: null,     // Combine arc state — owned by story.js, see freshStory()
  lastSave: 0,
};

// One-time milestone messages, keyed by level reached
const TK_MILESTONES = [2, 4, 7, 10, 15, 22];
const MILESTONE_TEXT = {
  2:  'Your grip resonates deeper — heavier objects answer your call.',
  4:  'Matter bends a little easier around you now.',
  7:  'You feel the weight of the world giving way.',
  10: 'True mastery emerges — nothing is too heavy, only unpracticed.',
  15: 'The boundary between you and matter dissolves.',
  22: 'You are the storm the world bends around.',
};

// ---------- derived stats (read live everywhere) ----------
function tkXpNeed(level) { return Math.round(110 * Math.pow(level, 1.3)); }
function liftCap()      { const L = Math.max(1, prog.level); return 12 + 24 * (L - 1); } // kg you can seize — Lv18 ≈ monolith (420)
// Seismic Grip tear budget — total kg a growing cluster may hold. Gated by
// the skill; scales with mastery so Lv100 can move any tower in the world.
function seismicCap()  { const L = Math.max(1, prog.level); return skillUnlocked('seismic') ? 1500 + 220 * (L - 40) : 0; }
// Late-mastery seismic pacing: past Lv50 the tear quickens (1 s rings
// instead of 3) and hurled-tear launch speed ramps to 2x by Lv100.
function seismicGrowInterval() { return prog.level > 50 ? 1.0 : 3.0; }
function tearThrowMult()      { return 1 + Math.min(1, Math.max(0, (prog.level - 50) / 50)); }
// Standing-hurl floor for tears — no swing speed required: the grip
// launches the chunk toward your aim. 10 m/s base on the same ramp
// → 20 m/s at Lv100.
function tearThrowMinSpeed()  { return 10 * tearThrowMult(); }
function tkPowerMult()  { return 0.8 + 0.15 * prog.level; }       // hold speed / throw power / TK damage — softer early, mastery still wins late
function tkDrainMult()  { return 1 / (1 + 0.08 * prog.level); }  // energy efficiency
// Past Lv10, energy pool and regen compound +10% per level.
function postTenMult()   { const L = Math.max(1, prog.level); return L > 10 ? Math.pow(1.1, L - 10) : 1; }
function tkEnergyMax()  { const L = Math.max(1, prog.level); return (24 + 14 * (L - 1)) * postTenMult(); }
function tkEnergyStart(){ return tkEnergyMax(); }
function tkRegen()       { const L = Math.max(1, prog.level); return (6 + 2.2 * L) * postTenMult(); }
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
  if (typeof audioLevelUp === 'function') audioLevelUp();
  uiToast('DEV LEVEL', 'LV ' + prog.level + ' — +' + gained + ' skill point' + (gained > 1 ? 's' : ''));
  if (typeof refreshSkillMenu === 'function') refreshSkillMenu();
  return gained;
}
function ascend() {
  if (!canAscend()) return false;
  prog.ascensions = (prog.ascensions || 0) + 1;
  prog.level = 1; prog.xp = 0; prog.points = 0; prog.skills = {};
  prog.story = null; // the Combine adapts — next cycle rewrites the arc
  prog.occ = null;   // the occupation resets with the world
  saveProgress(true);
  uiToast('ASCENSION ' + prog.ascensions,
    'the cycle begins anew — XP gain now ×' + xpMult());
  if (typeof audioLevelUp === 'function') audioLevelUp();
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
      // pre-skill-tree saves get their earned levels back as points —
      // detected by the absence of BOTH new fields (a real new save
      // always writes points, even when it's 0)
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
      skills: prog.skills, seen: prog.seen, ascensions: prog.ascensions,
      story: prog.story, occ: prog.occ,
    }));
  } catch (e) {}
}
function resetProgress() {
  prog.level = 1; prog.xp = 0; prog.gold = 0; prog.points = 0;
  prog.skills = {}; prog.seen = {}; prog.ascensions = 0; prog.story = null; prog.lastSave = 0;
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

// ---------- XP ----------
function awardTkXp(n) {
  if (!n || n <= 0 || player.dead) return;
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
    audioLevelUp();
    uiToast('TK MASTERY — LEVEL ' + prog.level,
      'your grip grows stronger · +' + ptsGained + ' skill point' + (ptsGained > 1 ? 's' : ''));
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
    if (typeof storyOnLevel === 'function') storyOnLevel(prog.level);
    saveProgress(true);
  } else {
    saveProgress(false);
  }
}
