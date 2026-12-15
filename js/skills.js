// ============================================================
// skills.js — TK skill tree + character menu (TAB).
// The player wakes with only TK GRAB; every other power is a node
// in the tree, bought with skill points (+1 per TK level, +1 per
// boss kill — see progression.js). TAB opens a pause menu styled
// like the ESC overlay with SKILLS / INVENTORY views; it does NOT
// behave like ESC — it owns its own overlay and toggles closed.
// While open, uiModalOpen suppresses the pause overlay and the
// missing pointer lock pauses the sim like any menu.
// ============================================================
//
// FILE MAP:
//   tree data (nodes/edges/reqs) · unlock state helpers ·
//   menu plumbing (tabs, open/close) · skill tree render ·
//   pan/zoom nav · inventory + stats panel

// ---------- tree data ----------
// x/y are pixel positions in a 1600×1000 world — bigger than the
// viewport on purpose: the player drags to pan and scrolls to zoom.
// Nodes render as blank state-colored squares; hover shows a popup.
// minLevel gates a node behind TK mastery even when its parent is
// unlocked and points are banked.
const SKILL_NODES = [
  { id: 'grab',  name: 'Grab',    cost: 0, x: 800, y: 560, req: null,
    keys: 'LMB',  desc: 'Seize matter — carry it at arm\'s length, release to throw. The root of everything.' },
  { id: 'shove', name: 'Shove',   cost: 1, x: 800, y: 340, req: 'grab',
    keys: 'RMB',  desc: 'Tap: a radial shockwave shoves everything near your aim — 10 damage to enemies caught in it.' },
  { id: 'hurl',  name: 'Hurl',    cost: 2, x: 800, y: 120, req: 'shove',
    keys: 'RMB',  desc: 'While holding: an aimed hurl launches the object down your sight line. The arc preview shows the landing.' },
  { id: 'guided', name: 'Guided Hurl', cost: 3, x: 800, y: 40, req: 'hurl',
    keys: 'RMB hold', desc: 'Hold RMB while holding: the hurl steers toward your live aim point until you release or it lands. Tap RMB for a normal hurl.' },
  { id: 'guided2', name: 'Guided Hurl II', cost: 5, x: 1140, y: 40, req: 'guided',
    keys: 'RMB hold', desc: 'Deeper attunement — homing correction is ~60% stronger and guidance lasts ~5s instead of 3.2s.' },
  { id: 'guided3', name: 'Guided Hurl III', cost: 8, x: 1340, y: 160, req: 'guided2',
    keys: 'RMB hold', desc: 'Sharper still — correction more than doubles and guidance stretches to ~7s.' },
  { id: 'eternalPull', name: 'Undying Pull', cost: 10, x: 1340, y: 320, req: 'guided3',
    keys: 'RMB hold', desc: 'The pull never lets go — unlimited guidance time at the strongest correction the tree offers.' },
  { id: 'seismic', name: 'Seismic Grip', cost: 12, x: 1500, y: 320, req: 'eternalPull', minLevel: 40,
    keys: 'LMB hold', desc: 'Hold LMB on a building block — every few seconds your grip spreads to attached blocks, tearing a chunk of the structure free. Bigger tears need higher mastery.' },
  { id: 'pull',  name: 'Pull',    cost: 2, x: 540, y: 340, req: 'shove', minLevel: 5,
    keys: 'Ctrl+RMB', desc: 'Tractor pull — a gravity well drags objects toward your aim, and reels held objects back to you. Strengthens at level 5.' },
  { id: 'pin',   name: 'Pin',     cost: 2, x: 1140, y: 560, req: 'grab', minLevel: 4,
    keys: 'MMB',  desc: 'Freeze objects, enemies and doors in place. Each pin drains TK every second; empty focus releases all. Strengthens at level 4.' },
  { id: 'hover', name: 'Hover',   cost: 3, x: 800, y: 800, req: 'grab', minLevel: 8,
    keys: 'Space', desc: 'Powered flight — gravity lets go. W/S follow your gaze: look up to climb, down to dive. Drains TK. Unlocks at level 8.' },
];
// edges: [parentId, childId] — drawn as curved lines on the tree
const SKILL_EDGES = [
  ['grab', 'shove'], ['shove', 'pull'], ['shove', 'hurl'], ['hurl', 'guided'],
  ['guided', 'guided2'], ['guided2', 'guided3'], ['guided3', 'eternalPull'],
  ['eternalPull', 'seismic'],
  ['grab', 'pin'], ['grab', 'hover'],
];
const SKILL_BY_ID = {};
for (const n of SKILL_NODES) SKILL_BY_ID[n.id] = n;
const SKILL_TREE_W = 1600, SKILL_TREE_H = 1000, SKILL_CX = 800, SKILL_CY = 500;

// ---------- state helpers ----------
function skillUnlocked(id) {
  const n = SKILL_BY_ID[id];
  if (!n) return false;
  if (!n.cost) return true; // root is always known
  return !!(prog.skills && prog.skills[id]);
}
function skillReqMet(n) { return !n.req || skillUnlocked(n.req); }
function skillLevelMet(n) { return !n.minLevel || prog.level >= n.minLevel; }
function skillPoints() { return prog.points || 0; }

// powers call this when the player tries a locked ability — throttled toast
let _denyT = 0;
function denySkill(id) {
  const now = performance.now() / 1000;
  if (now - _denyT < 1.6) return;
  _denyT = now;
  const n = SKILL_BY_ID[id];
  uiToast('LOCKED', (n ? n.name : id) + ' — press TAB to spend points');
  if (typeof audioDenied === 'function') audioDenied();
}

function unlockSkill(id) {
  const n = SKILL_BY_ID[id];
  if (!n || skillUnlocked(id)) return;
  if (!skillReqMet(n)) { uiToast('SEALED', 'requires ' + SKILL_BY_ID[n.req].name); audioDenied(); return; }
  if (!skillLevelMet(n)) { uiToast('SEALED', 'requires TK level ' + n.minLevel); audioDenied(); return; }
  if (skillPoints() < n.cost) { uiToast('NO POINTS', 'need ' + n.cost + ' — earn them by leveling'); audioDenied(); return; }
  prog.points -= n.cost;
  prog.skills[id] = true;
  saveProgress(true);
  uiToast('UNLOCKED', n.name + ' — ' + n.keys);
  if (typeof audioLevelUp === 'function') audioLevelUp(); else if (typeof audioUi === 'function') audioUi();
  refreshSkillMenu();
}

// ---------- menu plumbing ----------
let tabMenuOpen = false;
let tabRefs = null;

function tabRefsInit() {
  if (tabRefs) return tabRefs;
  tabRefs = {
    menu: document.getElementById('tabMenu'),
    invTab: document.getElementById('tabInvTab'),
    skillsTab: document.getElementById('tabSkillsTab'),
    ptsBadge: document.getElementById('tabPtsBadge'),
    closeBtn: document.getElementById('tabCloseBtn'),
    invPanel: document.getElementById('tabInvPanel'),
    skillsPanel: document.getElementById('tabSkillsPanel'),
    pts: document.getElementById('skillPoints'),
    treeWrap: document.getElementById('skillTreeWrap'),
    world: document.getElementById('skillWorld'),
    edges: document.getElementById('skillEdges'),
    nodes: document.getElementById('skillNodes'),
    tip: document.getElementById('skillTip'),
    invBody: document.getElementById('invPanelBody'),
  };
  return tabRefs;
}

// folder-tab views: 'inv' is the default TAB landing; 'skills' only
// renders when its tab is clicked — the two views take each other's
// place inside the same panel
function showTabView(view) {
  const r = tabRefsInit();
  const v = view === 'skills' ? 'skills' : 'inv';
  r.invTab.classList.toggle('active', v === 'inv');
  r.skillsTab.classList.toggle('active', v === 'skills');
  r.invPanel.classList.toggle('hidden', v !== 'inv');
  r.skillsPanel.classList.toggle('hidden', v !== 'skills');
  if (v === 'skills') renderSkillTree();
  if (v === 'inv') renderInvPanel();
}

function openTabMenu() {
  if (!uiStarted || player.dead || tabMenuOpen) return;
  if (typeof playerControlActive === 'function' && !playerControlActive()) return;
  tabMenuOpen = true;
  uiModalOpen = true; // suppresses PAUSED overlay on pointerlockchange
  tabRefsInit().menu.style.display = 'flex';
  showTabView('inv'); // TAB lands on INVENTORY — the folder tabs switch views
  refreshSkillMenu(); // fresh point count on the SKILLS tab badge
  document.exitPointerLock(); // frees the cursor; sim pauses on lost lock
}

function closeTabMenu() {
  if (!tabMenuOpen) return;
  tabMenuOpen = false;
  uiModalOpen = false;
  tabRefsInit().menu.style.display = 'none';
  if (typeof renderer !== 'undefined' && renderer.domElement)
    renderer.domElement.requestPointerLock();
}

function refreshSkillMenu() {
  if (!tabMenuOpen) return;
  const r = tabRefsInit();
  // unspent-point badge rides on the SKILLS folder tab
  const pts = skillPoints();
  r.ptsBadge.textContent = pts ? String(pts) : '';
  r.ptsBadge.classList.toggle('hidden', !pts);
  if (!r.skillsPanel.classList.contains('hidden')) renderSkillTree();
  if (!r.invPanel.classList.contains('hidden')) renderInvPanel();
}

function initSkillMenu() {
  const r = tabRefsInit();
  if (!r.menu) return;

  // TAB toggles this menu — it is NOT the ESC/pause path. Only reachable
  // while pointer-locked (i.e. actually playing); closes on second press.
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Tab') {
      if (e.code === 'Escape' && tabMenuOpen) closeTabMenu();
      return;
    }
    e.preventDefault();
    if (e.repeat) return;
    if (tabMenuOpen) { closeTabMenu(); return; }
    if (document.pointerLockElement === renderer.domElement) openTabMenu();
  });

  r.invTab.addEventListener('click', () => { if (typeof audioUi === 'function') audioUi(); showTabView('inv'); });
  r.skillsTab.addEventListener('click', () => { if (typeof audioUi === 'function') audioUi(); showTabView('skills'); });
  r.closeBtn.addEventListener('click', () => { if (typeof audioUi === 'function') audioUi(); closeTabMenu(); });
  r.menu.addEventListener('click', (e) => { if (e.target === r.menu) closeTabMenu(); });
  initTreeNav();
}
initSkillMenu();

// ---------- skill tree render ----------
function nodeState(n) {
  if (skillUnlocked(n.id)) return 'unlocked';
  if (skillReqMet(n) && skillLevelMet(n) && skillPoints() >= n.cost) return 'avail';
  return 'locked';
}

// status line shown in the hover popup — why it is / isn't clickable
function nodeStatusText(n, st) {
  if (st === 'unlocked') return 'UNLOCKED';
  if (st === 'avail') return `CLICK TO UNLOCK — ${n.cost} PT${n.cost > 1 ? 'S' : ''}`;
  if (!skillReqMet(n)) return 'REQUIRES ' + SKILL_BY_ID[n.req].name;
  if (!skillLevelMet(n)) return `REQUIRES TK LEVEL ${n.minLevel}`;
  return `NEED ${n.cost} POINT${n.cost > 1 ? 'S' : ''} — HAVE ${skillPoints()}`;
}

function showNodeTip(n, st) {
  const r = tabRefsInit();
  const costTxt = n.cost ? `${n.cost} skill point${n.cost > 1 ? 's' : ''}` : 'core — always known';
  // flip below the node when it's near the top of the world
  const below = n.y < 150;
  r.tip.innerHTML =
    `<div class="tip-name">${n.name} <span class="tip-keys">${n.keys}</span></div>` +
    `<div class="tip-cost">${costTxt}</div>` +
    `<div class="tip-status ${st}">${nodeStatusText(n, st)}</div>` +
    `<div class="tip-desc">${n.desc}</div>`;
  r.tip.className = 'skill-tip ' + st + (below ? ' below' : '');
  r.tip.style.left = n.x + 'px';
  r.tip.style.top = (below ? n.y + 34 : n.y - 34) + 'px';
}
function hideNodeTip() { tabRefsInit().tip.className = 'skill-tip hidden'; }

function renderSkillTree() {
  const r = tabRefsInit();
  r.pts.textContent = `${skillPoints()} skill point${skillPoints() === 1 ? '' : 's'} available — click a glowing node to unlock`;

  // edges — quadratic curves bowed away from the tree center
  let svg = '';
  const pos = {};
  for (const n of SKILL_NODES) pos[n.id] = n;
  for (const [pid, cid] of SKILL_EDGES) {
    const a = pos[pid], b = pos[cid];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    let dx = mx - SKILL_CX, dy = my - SKILL_CY;
    const dl = Math.hypot(dx, dy) || 1;
    const cx = mx + (dx / dl) * 34, cy = my + (dy / dl) * 34;
    const lit = skillUnlocked(pid) && skillReqMet(SKILL_BY_ID[cid]);
    svg += `<path class="sk-edge${lit ? ' lit' : ''}" d="M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}"/>`;
  }
  r.edges.setAttribute('viewBox', `0 0 ${SKILL_TREE_W} ${SKILL_TREE_H}`);
  r.edges.innerHTML = svg;

  // nodes — blank squares; all info lives in the hover popup
  r.nodes.innerHTML = '';
  for (const n of SKILL_NODES) {
    const st = nodeState(n);
    const el = document.createElement('div');
    el.className = 'skill-node ' + st + (n.cost ? '' : ' root');
    el.style.left = n.x + 'px';
    el.style.top = n.y + 'px';
    el.addEventListener('mouseenter', () => showNodeTip(n, st));
    el.addEventListener('mouseleave', hideNodeTip);
    el.addEventListener('click', () => {
      if (typeof audioUi === 'function') audioUi();
      if (st === 'unlocked') { showNodeTip(n, st); return; }
      unlockSkill(n.id); // handles req/points feedback + refresh
    });
    r.nodes.appendChild(el);
  }
  hideNodeTip();
  centerTreeOnce();
}

// ---------- pan / zoom ----------
// view = screen transform of the world: screen = world*scale + offset
const treeView = { x: 0, y: 0, z: 1 };
let treeCentered = false, treeDrag = null, treeJustDragged = false;

function applyTreeView() {
  const r = tabRefsInit();
  if (r.world) r.world.style.transform =
    `translate(${treeView.x}px, ${treeView.y}px) scale(${treeView.z})`;
}

// keep the world covering the viewport (with margin); center when zoomed out
function clampTreeView() {
  const r = tabRefsInit();
  const rect = r.treeWrap.getBoundingClientRect();
  const vw = rect.width, vh = rect.height;
  if (!vw || !vh) { applyTreeView(); return; } // headless/stub — skip clamp
  const M = 90, W = SKILL_TREE_W * treeView.z, H = SKILL_TREE_H * treeView.z;
  if (W <= vw - M * 2) treeView.x = (vw - W) / 2;
  else treeView.x = Math.min(M, Math.max(vw - M - W, treeView.x));
  if (H <= vh - M * 2) treeView.y = (vh - H) / 2;
  else treeView.y = Math.min(M, Math.max(vh - M - H, treeView.y));
  applyTreeView();
}

// first open frames the GRAB core dead-center
function centerTreeOnce() {
  if (treeCentered) return;
  treeCentered = true;
  const r = tabRefsInit();
  const rect = r.treeWrap.getBoundingClientRect();
  const grab = SKILL_BY_ID.grab;
  treeView.x = (rect.width || SKILL_TREE_W) / 2 - grab.x * treeView.z;
  treeView.y = (rect.height || SKILL_TREE_H) / 2 - grab.y * treeView.z;
  clampTreeView();
}

function initTreeNav() {
  const r = tabRefsInit();
  if (!r.treeWrap || r.treeWrap._treeNav) return;
  r.treeWrap._treeNav = true;

  r.treeWrap.addEventListener('pointerdown', (e) => {
    treeJustDragged = false;
    treeDrag = { sx: e.clientX, sy: e.clientY, x: treeView.x, y: treeView.y, moved: false };
    r.treeWrap.classList.add('dragging');
    // NOTE: no setPointerCapture here — capturing on pointerdown retargets
    // the click to the wrap and node unlock handlers never fire. Capture
    // engages lazily once the drag threshold is crossed (below).
  });
  r.treeWrap.addEventListener('pointermove', (e) => {
    if (!treeDrag) return;
    const dx = e.clientX - treeDrag.sx, dy = e.clientY - treeDrag.sy;
    if (!treeDrag.moved && Math.hypot(dx, dy) < 6) return; // click, not drag
    if (!treeDrag.moved) {
      treeDrag.moved = true;
      if (r.treeWrap.setPointerCapture) {
        try { r.treeWrap.setPointerCapture(e.pointerId); } catch (_) {}
      }
    }
    treeView.x = treeDrag.x + dx;
    treeView.y = treeDrag.y + dy;
    clampTreeView();
  });
  const endDrag = (e) => {
    if (treeDrag && treeDrag.moved) treeJustDragged = true;
    // release before the click event dispatches so it targets the node
    if (e && e.pointerId !== undefined && r.treeWrap.releasePointerCapture) {
      try { r.treeWrap.releasePointerCapture(e.pointerId); } catch (_) {}
    }
    treeDrag = null;
    r.treeWrap.classList.remove('dragging');
  };
  r.treeWrap.addEventListener('pointerup', endDrag);
  r.treeWrap.addEventListener('pointercancel', endDrag);

  // a click that ends a drag must not also trigger a node unlock
  r.treeWrap.addEventListener('click', (e) => {
    if (!treeJustDragged) return;
    treeJustDragged = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);

  // scroll zooms toward the cursor
  r.treeWrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = r.treeWrap.getBoundingClientRect();
    const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
    const z2 = Math.min(2.4, Math.max(0.45, treeView.z * Math.exp(-e.deltaY * 0.0013)));
    const k = z2 / treeView.z;
    treeView.x = cx - (cx - treeView.x) * k;
    treeView.y = cy - (cy - treeView.y) * k;
    treeView.z = z2;
    clampTreeView();
  }, { passive: false });
}

// ---------- inventory + stats panel ----------
function renderInvPanel() {
  const r = tabRefsInit();
  let html = '<div id="invPanelBody"><div id="invSlotsCol">';
  for (let i = 0; i < INV_SIZE; i++) {
    const s = inv.slots[i];
    html += `<div class="invp-slot${i === inv.active && s ? ' active' : ''}${!s ? ' empty' : ''}">` +
      `<span class="inv-key">${i + 1}</span>` +
      `<span class="invp-name">${s ? PROP_TYPES[s.type].name : '— empty —'}</span>` +
      `<span class="inv-count">${s && s.count > 1 ? '×' + s.count : ''}</span></div>`;
  }
  html += '</div><div id="invStatsCol">';
  const stat = (k, v) => `<div class="invp-stat"><span>${k}</span><b>${v}</b></div>`;
  html += stat('TK MASTERY', `LV ${prog.level}${prog.level >= LEVEL_CAP ? ' · MAX' : ''} · ${Math.round(xpFrac() * 100)}%`);
  html += stat('SKILL POINTS', String(skillPoints()));
  html += stat('GOLD', String(gold()));
  html += stat('LIFT CAPACITY', liftCap() + ' kg');
  html += stat('TK ENERGY', Math.round(tkEnergyMax()));
  html += stat('HOVER SPEED', hoverSpeedMax().toFixed(0) + ' m/s');
  html += stat('PUSH / PULL RANGE', tkForceRange() + ' m');
  html += stat('ASCENSIONS', String(prog.ascensions || 0));
  html += stat('XP BONUS', '×' + xpMult());
  html += stat('HEALTH', Math.ceil(player.hp) + ' / ' + PLAYER.hpMax);
  // dev level grant — always on for playtesting; capped at LEVEL_CAP
  html += `<div id="devRow"><button id="devLevelBtn" class="dev-btn">+10 LEVEL</button>` +
    `<div class="ascend-hint">dev — grant 10 mastery levels</div></div>`;
  // Ascend — only at the cap; two-step confirm because it wipes the cycle
  if (canAscend()) {
    html += `<div id="ascendRow"><button id="ascendBtn" class="ascend-btn">ASCEND</button>` +
      `<div class="ascend-hint">resets level · skills · XP — permanent ×4 XP</div></div>`;
  }
  html += '</div></div>';
  r.invBody.innerHTML = html;
  const db = r.invBody.querySelector('#devLevelBtn');
  if (db) db.addEventListener('click', () => { devLevelUp(10); renderInvPanel(); });
  const ab = r.invBody.querySelector('#ascendBtn');
  if (ab) ab.addEventListener('click', () => {
    if (ab.dataset.armed) { delete ab.dataset.armed; ascend(); return; }
    ab.dataset.armed = '1';
    ab.textContent = 'SURE?';
    setTimeout(() => { if (ab.isConnected && ab.dataset.armed) { delete ab.dataset.armed; ab.textContent = 'ASCEND'; } }, 4000);
  });
}
