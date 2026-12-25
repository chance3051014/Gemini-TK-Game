// ============================================================
// skills.js — Natural TK Level Unlocks + Compact TAB Upgrade &
// Specialization Menu (Core Stat Upgrades + Freely Swappable
// A/B Mods for Slot [1] Gravel Pouch and Slot [2] Debris Shield).
//
// Core verbs unlock automatically by TK mastery level (zero
// prereq chains or point-gating on core verbs). Level-up and
// boss points upgrade Max HP, TK Energy Max, and TK Energy Regen.
// ============================================================

const NATURAL_UNLOCKS = [
  { id: 'grab',       level: 1,    name: 'GRAB & THROW',   keys: 'LMB / RMB',  desc: 'Seize props and enemies, launch aimed throws with soft in-flight homing.' },
  { id: 'gravel',     level: 1,    name: 'GRAVEL POUCH',   keys: 'Slot [1]',   desc: 'Always-available 4-shot pebble burst with ground-swirl palm reload.' },
  { id: 'hover',      level: 1,    name: 'TK HOVER',       keys: 'Space ×2',   desc: 'Telekinetic glide & lift (accessible for testing; efficiency scales with level).' },
  { id: 'shove',      level: 2,    name: 'SHOVE',          keys: 'RMB',        desc: 'Kinetic shockwave pulse — knocks enemies back and clears loose clutter.' },
  { id: 'pin',        level: 4,    name: 'PIN',            keys: 'MMB',        desc: 'Freeze props or enemies mid-air, draining TK per second.' },
  { id: 'pull',       level: 5,    name: 'PULL',           keys: 'Ctrl + RMB', desc: 'Toggle tractor pull to yank distant props, cover, and targets toward you.' },
  { id: 'shield',     level: 7,    name: 'DEBRIS SHIELD',  keys: 'Slot [2]',   desc: 'Snap an orbiting curved cluster of concrete shards to intercept gunfire.' },
  { id: 'gravel6',    level: 12,   name: 'GRAVEL +2 PIPS', keys: 'Slot [1]',   desc: 'Expands Gravel Pouch to 6/6 charges with faster reload and tighter orbit.' },
  { id: 'debrisBall', level: 18,   name: 'DEBRIS BALL',    keys: 'Slot [3]',   desc: 'Hold to gather a rotating rubble sphere; release anytime to hurl.' },
  { id: 'structural', level: 21,   name: 'STRUCTURAL TEAR',keys: 'LMB / R',    desc: 'Rip attached concrete walls, columns, and slabs directly off buildings.' },
  { id: 'massPin',    level: 28,   name: 'MASS PIN ULT',   keys: 'Slot [4]',   desc: 'Endgame radial freeze — suspends enemies, drones, bullets, props, and cars for 6s.' },
];

const ABILITY_MODS = [
  {
    slotKey: 'gravel',
    slotLabel: 'SLOT [1]',
    title: 'GRAVEL POUCH',
    unlockId: 'gravel',
    unlockLevel: 1,
    options: [
      {
        id: 'scatter',
        tag: 'MOD A',
        code: 'SCAT',
        name: 'Scattershot',
        summary: '5-chip tight fan · wider stagger · easy glass/lamp breaks · louder distraction',
      },
      {
        id: 'slug',
        tag: 'MOD B',
        code: 'SLUG',
        name: 'Condensed Slug',
        summary: 'Compressed single slug · +38% speed · +55% damage · flatter arc & tighter homing',
      },
    ],
  },
  {
    slotKey: 'shield',
    slotLabel: 'SLOT [2]',
    title: 'DEBRIS SHIELD',
    unlockId: 'shield',
    unlockLevel: 7,
    options: [
      {
        id: 'wide',
        tag: 'MOD A',
        code: 'WIDE',
        name: 'Wide Guard',
        summary: 'Broad curved shard wall (±78° arc) · forgiving coverage against crossfire',
      },
      {
        id: 'deflect',
        tag: 'MOD B',
        code: 'DFLT',
        name: 'Deflect',
        summary: 'Dense high-RPM ring (±48° arc) · reflects incoming bullets back at shooters',
      },
    ],
  },
  {
    slotKey: 'debrisBall',
    slotLabel: 'SLOT [3]',
    title: 'DEBRIS BALL',
    unlockId: 'debrisBall',
    unlockLevel: 18,
    options: [
      {
        id: 'burst',
        tag: 'MOD A',
        code: 'BRST',
        name: 'Burst',
        summary: 'Wider, looser spiky shell · detonates into a crowd-control shrapnel nova on impact',
      },
      {
        id: 'heavy',
        tag: 'MOD B',
        code: 'HEVY',
        name: 'Heavy Mass',
        summary: 'Tighter, denser core · resists popping & punches through walls, cover, and supports',
      },
    ],
  },
];

// Retired legacy guided chain — soft in-flight homing is always handled natively by tk.js
const _RETIRED_SKILLS = { guided: 1, guided2: 1, guided3: 1, eternalPull: 1 };

function _unlockLevelFor(id) {
  if (_RETIRED_SKILLS[id]) return Infinity;
  const u = (typeof TK_UPGRADES !== 'undefined' && TK_UPGRADES.unlocks) ? TK_UPGRADES.unlocks : null;
  if (u && Object.prototype.hasOwnProperty.call(u, id)) {
    return u[id] === null ? Infinity : u[id];
  }
  const rec = NATURAL_UNLOCKS.find(n => n.id === id);
  if (rec) return rec.level === null ? Infinity : rec.level;
  return 1;
}

function skillUnlocked(id) {
  if (_RETIRED_SKILLS[id]) return false;
  if (id === 'grab' || id === 'gravel' || id === 'hurl' || id === 'hover') return true;
  if (id === 'seismic' || id === 'structural') return (prog.level || 1) >= _unlockLevelFor('structural');
  const req = _unlockLevelFor(id);
  if (!Number.isFinite(req)) return false;
  return (prog.level || 1) >= req;
}

function skillPoints() {
  return prog.points || 0;
}

function denySkill(id) {
  const rec = NATURAL_UNLOCKS.find(n => n.id === id);
  const label = rec ? rec.name : String(id || 'ABILITY').toUpperCase();
  const req = _unlockLevelFor(id);
  if (typeof audioDenied === 'function') audioDenied();
  if (typeof uiToast === 'function') {
    if (!Number.isFinite(req)) {
      uiToast(label + ' — RESERVED', 'slot [4] reserved for future Mass Pin Ultimate');
    } else {
      uiToast(label + ' LOCKED', 'unlocks naturally at TK level ' + req);
    }
  }
}

// ---------- Core Stat Upgrades (spend upgrade points) ----------
function statUpgradeSpec(statId) {
  return (typeof TK_UPGRADES !== 'undefined' && TK_UPGRADES.stats) ? TK_UPGRADES.stats[statId] : null;
}

function statUpgradeCost(statId) {
  const spec = statUpgradeSpec(statId);
  if (!spec) return Infinity;
  const rank = typeof tkStatRank === 'function' ? tkStatRank(statId) : ((prog.stats && prog.stats[statId]) || 0);
  if (rank >= spec.maxRank) return null;
  return spec.costs[rank] !== undefined ? spec.costs[rank] : spec.costs[spec.costs.length - 1];
}

function upgradeStat(statId) {
  const spec = statUpgradeSpec(statId);
  if (!spec) return false;
  if (!prog.stats) prog.stats = { maxHp: 0, tkMax: 0, tkRegen: 0 };
  const rank = prog.stats[statId] || 0;
  if (rank >= spec.maxRank) {
    if (typeof audioDenied === 'function') audioDenied();
    return false;
  }
  const cost = statUpgradeCost(statId);
  if (skillPoints() < cost) {
    if (typeof audioDenied === 'function') audioDenied();
    if (typeof uiToast === 'function') uiToast('NEED ' + cost + ' PT' + (cost > 1 ? 'S' : ''), 'level up TK mastery to earn upgrade points');
    return false;
  }
  prog.points -= cost;
  prog.stats[statId] = rank + 1;

  if (statId === 'maxHp' && typeof player !== 'undefined' && player && !player.dead) {
    const cap = typeof playerMaxHp === 'function' ? playerMaxHp() : (100 + prog.stats.maxHp * 20);
    player.hp = Math.min(cap, player.hp + (spec.perRank || 20));
  } else if (statId === 'tkMax' && typeof tk !== 'undefined' && tk && typeof tkEnergyMax === 'function') {
    tk.energy = Math.min(tkEnergyMax(), tk.energy + tkEnergyMax() * 0.15);
  }

  saveProgress(true);
  if (typeof audioLevelUp === 'function') audioLevelUp();
  if (typeof uiToast === 'function') uiToast(spec.name + ' TIER ' + prog.stats[statId], 'upgrade applied');
  refreshSkillMenu();
  return true;
}

// ---------- Freely Swappable A/B Specializations (0 respec cost) ----------
function setAbilityMod(slotKey, modId) {
  const group = ABILITY_MODS.find(g => g.slotKey === slotKey);
  if (!group) return false;
  const opt = group.options.find(o => o.id === modId);
  if (!opt) return false;
  if (!prog.mods) prog.mods = { gravel: 'scatter', shield: 'wide', debrisBall: 'burst' };
  if (prog.mods[slotKey] === modId) return true;
  prog.mods[slotKey] = modId;
  saveProgress(true);
  if (typeof audioUi === 'function') audioUi();
  if (typeof uiRefreshHotbar === 'function') uiRefreshHotbar();
  if (typeof uiToast === 'function') uiToast(group.title + ' — ' + opt.name.toUpperCase(), 'mod active (free swap anytime)');
  refreshSkillMenu();
  return true;
}

// ---------- TAB menu (folder tabs: INVENTORY | UPGRADES) ----------
let tabOpen = false;
let activeTab = 'inv';
const tabDom = {};

function updatePtsBadge() {
  if (!tabDom.ptsBadge) return;
  const pts = skillPoints();
  tabDom.ptsBadge.textContent = pts > 0 ? String(pts) : '';
  tabDom.ptsBadge.classList.toggle('hidden', pts <= 0);
}

function setTabView(name) {
  activeTab = name;
  if (tabDom.invTab)    tabDom.invTab.classList.toggle('active', name === 'inv');
  if (tabDom.skillsTab) tabDom.skillsTab.classList.toggle('active', name === 'skills');
  if (tabDom.invPanel)    tabDom.invPanel.classList.toggle('hidden', name !== 'inv');
  if (tabDom.skillsPanel) tabDom.skillsPanel.classList.toggle('hidden', name !== 'skills');
  if (name === 'inv') renderInvPanel();
  else renderUpgradeMenu();
}

function openTabMenu() {
  if (!tabDom.menu) return;
  tabOpen = true;
  uiModalOpen = true;
  if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
  if (typeof refs !== 'undefined' && refs && refs.pauseOverlay) refs.pauseOverlay.style.display = 'none';
  tabDom.menu.style.display = 'flex';
  updatePtsBadge();
  setTabView('inv');
  if (typeof audioUi === 'function') audioUi();
}

function closeTabMenu() {
  if (!tabOpen) return;
  tabOpen = false;
  uiModalOpen = false;
  if (tabDom.menu) tabDom.menu.style.display = 'none';
  if (typeof renderer !== 'undefined' && renderer && renderer.domElement && renderer.domElement.requestPointerLock) {
    renderer.domElement.requestPointerLock();
  }
  if (typeof audioUi === 'function') audioUi();
}

function refreshSkillMenu() {
  updatePtsBadge();
  if (!tabOpen) return;
  if (activeTab === 'skills') renderUpgradeMenu();
  else renderInvPanel();
}

// ---------- Render Compact TAB Upgrades & Specializations ----------
function _formatStatValue(statId, rank) {
  const spec = statUpgradeSpec(statId);
  if (!spec) return '';
  if (statId === 'maxHp') {
    const base = (typeof PLAYER !== 'undefined' && PLAYER && PLAYER.hpMax) ? PLAYER.hpMax : 100;
    return (base + rank * (spec.perRank || 20)) + ' HP';
  }
  if (statId === 'tkMax') {
    const pct = rank * (spec.perRankPct || 15);
    return '+' + pct + '% (' + Math.round(tkEnergyMax()) + ')';
  }
  if (statId === 'tkRegen') {
    const pct = rank * (spec.perRankPct || 16);
    return '+' + pct + '% (' + tkRegen().toFixed(1) + '/s)';
  }
  return 'Tier ' + rank;
}

function _formatStatNext(statId, rank) {
  const spec = statUpgradeSpec(statId);
  if (!spec || rank >= spec.maxRank) return 'MAX';
  if (statId === 'maxHp') return '+' + (spec.perRank || 20) + ' HP';
  if (statId === 'tkMax') return '+' + (spec.perRankPct || 15) + '% MAX';
  if (statId === 'tkRegen') return '+' + (spec.perRankPct || 16) + '%/s';
  return '+1 TIER';
}

function renderUpgradeMenu() {
  if (!tabDom.root) return;
  const pts = skillPoints();
  if (tabDom.pts) {
    tabDom.pts.innerHTML =
      '<span>TK LEVEL <b>' + prog.level + '</b></span>' +
      '<span class="upg-sep">·</span>' +
      '<span>UPGRADE POINTS <b class="' + (pts > 0 ? 'upg-pts-hot' : '') + '">' + pts + '</b></span>' +
      '<span class="upg-sep">·</span>' +
      '<span class="upg-hint">A/B mods swap freely at any time</span>';
  }

  tabDom.root.innerHTML = '';

  // 1) Core Stat Upgrades (spend points)
  const statSec = document.createElement('div');
  statSec.className = 'upg-section';
  const statHdr = document.createElement('div');
  statHdr.className = 'upg-sec-hdr';
  statHdr.innerHTML = '<span>CORE STATS</span><span class="upg-sec-sub">SPEND LEVEL-UP POINTS</span>';
  statSec.appendChild(statHdr);

  const statGrid = document.createElement('div');
  statGrid.className = 'upg-stat-grid';
  for (const statId of ['maxHp', 'tkMax', 'tkRegen']) {
    const spec = statUpgradeSpec(statId);
    if (!spec) continue;
    const rank = typeof tkStatRank === 'function' ? tkStatRank(statId) : 0;
    const cost = statUpgradeCost(statId);
    const maxed = cost === null;
    const afford = !maxed && pts >= cost;

    const card = document.createElement('div');
    card.className = 'upg-stat-card' + (maxed ? ' maxed' : afford ? ' avail' : '');
    let pipsHtml = '';
    for (let p = 0; p < spec.maxRank; p++) {
      pipsHtml += '<i class="upg-pip' + (p < rank ? ' on' : '') + '"></i>';
    }
    card.innerHTML =
      '<div class="upg-stat-top">' +
        '<span class="upg-stat-name">' + spec.name + '</span>' +
        '<span class="upg-stat-val">' + _formatStatValue(statId, rank) + '</span>' +
      '</div>' +
      '<div class="upg-pips">' + pipsHtml + '<span class="upg-tier-lbl">' + rank + '/' + spec.maxRank + '</span></div>' +
      '<div class="upg-stat-desc">' + spec.desc + '</div>';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'upg-buy-btn' + (maxed ? ' is-max' : '');
    btn.disabled = maxed || !afford;
    btn.textContent = maxed
      ? 'MAXED'
      : ('UPGRADE ' + _formatStatNext(statId, rank) + ' · ' + cost + ' PT' + (cost > 1 ? 'S' : ''));
    btn.addEventListener('click', () => upgradeStat(statId));
    card.appendChild(btn);
    statGrid.appendChild(card);
  }
  statSec.appendChild(statGrid);
  tabDom.root.appendChild(statSec);

  // 2) Freely Swappable A/B Specializations
  const modSec = document.createElement('div');
  modSec.className = 'upg-section';
  const modHdr = document.createElement('div');
  modHdr.className = 'upg-sec-hdr';
  modHdr.innerHTML = '<span>ABILITY MODS</span><span class="upg-sec-sub">FREE A/B SWAP · ZERO RESPEC COST</span>';
  modSec.appendChild(modHdr);

  const modGrid = document.createElement('div');
  modGrid.className = 'upg-mod-grid';
  for (const group of ABILITY_MODS) {
    const unlocked = skillUnlocked(group.unlockId);
    const activeId = typeof tkActiveMod === 'function' ? tkActiveMod(group.slotKey) : group.options[0].id;
    const box = document.createElement('div');
    box.className = 'upg-mod-box' + (unlocked ? '' : ' mod-locked');

    const titleRow = document.createElement('div');
    titleRow.className = 'upg-mod-head';
    titleRow.innerHTML =
      '<span><b>' + group.slotLabel + '</b> ' + group.title + '</span>' +
      '<span class="upg-mod-state ' + (unlocked ? 'ready' : 'locked') + '">' +
        (unlocked ? 'ACTIVE' : ('UNLOCKS LV ' + group.unlockLevel)) +
      '</span>';
    box.appendChild(titleRow);

    const seg = document.createElement('div');
    seg.className = 'upg-mod-seg';
    for (const opt of group.options) {
      const isOn = activeId === opt.id;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'upg-mod-opt' + (isOn ? ' selected' : '');
      b.innerHTML =
        '<div class="upg-mod-opt-top"><span class="upg-mod-tag">' + opt.tag + '</span><b>' + opt.name + '</b></div>' +
        '<div class="upg-mod-opt-desc">' + opt.summary + '</div>';
      b.addEventListener('click', () => setAbilityMod(group.slotKey, opt.id));
      seg.appendChild(b);
    }
    box.appendChild(seg);
    modGrid.appendChild(box);
  }
  modSec.appendChild(modGrid);
  tabDom.root.appendChild(modSec);

  // 3) Natural Level Unlock Schedule (compact overview)
  const unlSec = document.createElement('div');
  unlSec.className = 'upg-section';
  const unlHdr = document.createElement('div');
  unlHdr.className = 'upg-sec-hdr';
  unlHdr.innerHTML = '<span>NATURAL LEVEL UNLOCKS</span><span class="upg-sec-sub">AUTO-UNLOCKED BY TK LEVEL</span>';
  unlSec.appendChild(unlHdr);

  const unlGrid = document.createElement('div');
  unlGrid.className = 'upg-unlock-grid';
  for (const item of NATURAL_UNLOCKS) {
    const isReserved = item.level === null;
    const isUnlocked = !isReserved && skillUnlocked(item.id);
    const row = document.createElement('div');
    row.className = 'upg-unlock-row' + (isUnlocked ? ' unlocked' : isReserved ? ' reserved' : ' locked');
    row.innerHTML =
      '<span class="upg-lv">' + (isReserved ? 'SOON' : ('LV ' + item.level)) + '</span>' +
      '<span class="upg-un-name">' + item.name + '</span>' +
      '<span class="upg-un-key">' + item.keys + '</span>';
    unlGrid.appendChild(row);
  }
  unlSec.appendChild(unlGrid);
  tabDom.root.appendChild(unlSec);
}

// Keep legacy symbol name so callers or tests invoking renderSkillTree() work seamlessly
const renderSkillTree = renderUpgradeMenu;

// ---------- inventory view inside the TAB menu ----------
function renderInvPanel() {
  if (!tabDom.invBody) return;
  const gs = typeof getGravelPouchState === 'function'
    ? getGravelPouchState()
    : { charges: 4, maxCharges: 4, reloading: false };
  const gravelMod = typeof tkActiveMod === 'function' ? tkActiveMod('gravel') : 'scatter';
  const shieldMod = typeof tkActiveMod === 'function' ? tkActiveMod('shield') : 'wide';
  const ballMod = typeof tkActiveMod === 'function' ? tkActiveMod('debrisBall') : 'burst';
  const shieldUnlocked = skillUnlocked('shield');
  const ballUnlocked = skillUnlocked('debrisBall');
  const maxHp = typeof playerMaxHp === 'function' ? playerMaxHp() : PLAYER.hpMax;

  let slotsHtml = '';
  for (let i = 0; i < INV_SIZE; i++) {
    if (i === 0) {
      const act = inv.gravelEquipped ? ' active' : '';
      slotsHtml += `<div class="invp-slot${act}"><span class="inv-key">1</span>` +
        `<span class="invp-name">GRAVEL · ${gravelMod === 'slug' ? 'SLUG' : 'SCAT'}</span>` +
        `<span class="inv-count">${gs.charges}/${gs.maxCharges}</span></div>`;
    } else if (i === 1) {
      const act = (typeof invIsShieldEquipped === 'function' && invIsShieldEquipped()) ? ' active' : '';
      const cls = shieldUnlocked ? act : ' empty';
      slotsHtml += `<div class="invp-slot${cls}"><span class="inv-key">2</span>` +
        `<span class="invp-name">${shieldUnlocked ? ('SHIELD · ' + (shieldMod === 'deflect' ? 'DFLT' : 'WIDE')) : 'DEBRIS SHIELD'}</span>` +
        `<span class="inv-count">${shieldUnlocked ? 'READY' : 'LV 7'}</span></div>`;
    } else if (i === 2) {
      const act = (typeof invIsDebrisBallEquipped === 'function' && invIsDebrisBallEquipped()) ? ' active' : '';
      const cls = ballUnlocked ? act : ' empty';
      slotsHtml += `<div class="invp-slot${cls}"><span class="inv-key">3</span>` +
        `<span class="invp-name">${ballUnlocked ? ('BALL · ' + (ballMod === 'heavy' ? 'HEVY' : 'BRST')) : 'DEBRIS BALL'}</span>` +
        `<span class="inv-count">${ballUnlocked ? 'READY' : 'LV 18'}</span></div>`;
    } else if (i === 3) {
      const mp = typeof getMassPinState === 'function'
        ? getMassPinState()
        : { unlocked: skillUnlocked('massPin'), unlockLevel: 28, active: false, cooldown: 0 };
      const act = mp.active ? ' active' : '';
      const cls = mp.unlocked ? act : ' empty';
      const status = !mp.unlocked ? ('LV ' + mp.unlockLevel) : (mp.active ? 'ACTIVE' : (mp.cooldown > 0 ? Math.ceil(mp.cooldown) + 's' : 'READY'));
      slotsHtml += `<div class="invp-slot${cls}"><span class="inv-key">4</span>` +
        `<span class="invp-name">${mp.unlocked ? 'MASS PIN ULT' : 'MASS PIN'}</span>` +
        `<span class="inv-count">${status}</span></div>`;
    } else {
      const s = inv.slots[i];
      const act = (!inv.gravelEquipped &&
        !(typeof invIsShieldEquipped === 'function' && invIsShieldEquipped()) &&
        !(typeof invIsDebrisBallEquipped === 'function' && invIsDebrisBallEquipped()) &&
        i === inv.active && s) ? ' active' : '';
      const emp = s ? '' : ' empty';
      slotsHtml += `<div class="invp-slot${act}${emp}"><span class="inv-key">${i + 1}</span>` +
        `<span class="invp-name">${s ? PROP_TYPES[s.type].name : '— empty —'}</span>` +
        `<span class="inv-count">${s && s.count > 1 ? '×' + s.count : ''}</span></div>`;
    }
  }
  const hp = typeof player !== 'undefined' ? Math.round(player.hp) : maxHp;
  const ascRow = typeof canAscend === 'function' && canAscend()
    ? `<div id="ascendRow"><button id="ascendBtn" type="button" class="ascend-btn">ASCEND</button>` +
      `<div class="ascend-hint">resets level &amp; stats · permanent ×${xpMult() * 4} XP</div></div>` : '';
  const devRow = prog.level < LEVEL_CAP
    ? `<div id="devRow"><button id="devLvlBtn" type="button" class="dev-btn">+10 LEVEL</button></div>` : '';
  const multStr = typeof xpMult === 'function' && xpMult() > 1 ? ` (×${xpMult()} XP)` : '';
  tabDom.invBody.innerHTML =
    `<div id="invSlotsCol">${slotsHtml}</div>` +
    `<div id="invStatsCol">` +
      `<div class="invp-stat"><span>TK MASTERY</span><b>LV ${prog.level}${multStr}</b></div>` +
      `<div class="invp-stat"><span>LIFT CAPACITY</span><b>${liftCap()} kg</b></div>` +
      `<div class="invp-stat"><span>REACH</span><b>${Math.round(tkRangeMax())} m</b></div>` +
      `<div class="invp-stat"><span>TK ENERGY</span><b>${Math.round(tkEnergyMax())} · ${tkRegen().toFixed(1)}/s</b></div>` +
      `<div class="invp-stat"><span>HEALTH</span><b>${hp} / ${maxHp}</b></div>` +
      `<div class="invp-stat"><span>GOLD</span><b>${gold()} g</b></div>` +
      `<div class="invp-stat"><span>UPGRADE POINTS</span><b>${skillPoints()}</b></div>` +
      ascRow + devRow +
    `</div>`;
  const ab = document.getElementById('ascendBtn');
  if (ab) ab.addEventListener('click', () => ascend());
  const db = document.getElementById('devLvlBtn');
  if (db) db.addEventListener('click', () => devLevelUp(10));
}

// ---------- init ----------
function initSkills() {
  tabDom.menu        = document.getElementById('tabMenu');
  tabDom.invTab      = document.getElementById('tabInvTab');
  tabDom.skillsTab   = document.getElementById('tabSkillsTab');
  tabDom.ptsBadge    = document.getElementById('tabPtsBadge');
  tabDom.closeBtn    = document.getElementById('tabCloseBtn');
  tabDom.invPanel    = document.getElementById('tabInvPanel');
  tabDom.skillsPanel = document.getElementById('tabSkillsPanel');
  tabDom.invBody     = document.getElementById('invPanelBody');
  tabDom.pts         = document.getElementById('skillPoints');
  tabDom.root        = document.getElementById('upgradeMenuRoot');
  if (!tabDom.menu) return;

  if (tabDom.invTab)    tabDom.invTab.addEventListener('click',    () => setTabView('inv'));
  if (tabDom.skillsTab) tabDom.skillsTab.addEventListener('click', () => setTabView('skills'));
  if (tabDom.closeBtn)  tabDom.closeBtn.addEventListener('click',  () => closeTabMenu());

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Tab' && !e.repeat) {
      e.preventDefault();
      if (tabOpen) { closeTabMenu(); return; }
      if (!uiStarted || (typeof player !== 'undefined' && player.dead)) return;
      if (typeof playerControlActive === 'function' && !playerControlActive()) return;
      if (uiModalOpen) return;
      openTabMenu();
    } else if (e.code === 'Escape' && tabOpen) {
      closeTabMenu();
    }
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initSkills);
else initSkills();

window.skillUnlocked = skillUnlocked;
window.upgradeStat = upgradeStat;
window.setAbilityMod = setAbilityMod;
window.NATURAL_UNLOCKS = NATURAL_UNLOCKS;
window.ABILITY_MODS = ABILITY_MODS;
