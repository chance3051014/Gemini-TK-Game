// ============================================================
// occupation.js — the Combine occupation layer. The meta-war:
//   • ALERT meter (0-100, persisted in prog.occ) — fed by crimes
//     vs Combine (sentryCrime funnel: provoke/kill/report) and by
//     structural destruction (killBuildingBlock hook). Decays with
//     time, faster far from the road net.
//   • ESCALATION — alert tiers SURGE → MOBILIZATION → CRACKDOWN
//     spawn reinforcement pairs on the road net and feed
//     escalationLevel() into the sentry response dispatch.
//   • STRONGPOINTS — destructible military sites (bunker/tower/
//     depot buildings tagged occ:<id>). Wreck the `core` building
//     below 35% intact and the site is LIBERATED: gold, XP, the
//     garrison stands down permanently, alert bleeds off.
// ============================================================
//
// FILE MAP:
//   occ state (prog.occ) + alert/level helpers · event hooks ·
//   surge spawning · strongpoint liberation · per-frame update ·
//   init (garrison spawn)

let _occSimT = 0;
function occState() {
  if (!prog.occ) prog.occ = { alert: 0, liberated: [], surgeT: 0, blipT: 0, lastLevel: 0, lastCrimeT: -99 };
  return prog.occ;
}
function occNow() { return _occSimT; }

// ---------- alert / levels ----------
function occupationLevel() {
  const a = occState().alert;
  let lv = 0;
  for (let i = 0; i < OCCUPATION.levels.length; i++)
    if (a >= OCCUPATION.levels[i].at) lv = i;
  return lv;
}
// response level for sentry dispatch — Combine alert counts as
// wanted-level equivalents so crackdowns bring the heavy kit
function escalationLevel() {
  const a = occState().alert;
  const occ = a >= 75 ? 3 : a >= 50 ? 2 : a >= 25 ? 1 : 0;
  return Math.max(typeof wantedLevel === 'function' ? wantedLevel() : 0, occ);
}
function occupationAlert(n) {
  const s = occState();
  s.alert = Math.max(0, Math.min(OCCUPATION.alertMax, s.alert + n));
  s.lastCrimeT = occNow();
}
// clear the alert state without touching saved liberation progress —
// world resets and player death both stand the occupation down
function occupationResetAlert() {
  const s = occState();
  _occSimT = 0;
  s.alert = 0; s.lastCrimeT = -99; s.surgeT = 0; s.lastLevel = 0;
}

// ---------- event hooks (called from other modules) ----------
// every Combine crime funnels through sentryCrime — one tap covers
// provoked-unit attacks, kills, and sentry "SPOTTED" reports
function occupationOnCrime(n) { occupationAlert(n * 0.3); }

// structural destruction — called from killBuildingBlock. Mass-scaled
// so dropping a floor plate alerts more than chipping a sandbag.
function occupationBlockDestroyed(block) {
  occupationAlert(Math.min(4, (block.mass || 10) * 0.03));
  // Troops investigate nearby structural destruction unless they directly witness the player
  const p = block.body && block.body.position;
  if (!p || typeof enemies === 'undefined') return;
  if (typeof stealthEvaluateCombatAlert === 'function') {
    let anyNear = false;
    for (const e of enemies) {
      if (e.dead || e.faction !== 'combine' || !e.body) continue;
      const dx = e.body.position.x - p.x, dz = e.body.position.z - p.z;
      if (dx * dx + dz * dz < 900) { anyNear = true; break; }
    }
    if (anyNear) {
      stealthEvaluateCombatAlert(null, p, null, {
        reason: 'destruction',
        heat: (typeof WANTED !== 'undefined' && WANTED.tkHeat) || 14,
        squadRadius: 30,
        violent: false,
      });
    }
    return;
  }
  let witnessed = false;
  if (typeof provokeCombine === 'function') {
    for (const e of enemies) {
      if (e.dead || e.faction !== 'combine' || e.provoked) continue;
      const dx = e.body.position.x - p.x, dz = e.body.position.z - p.z;
      if (dx * dx + dz * dz < 900) { provokeCombine(e); witnessed = true; }
    }
  }
  if (witnessed && typeof wantedReportCrime === 'function' && typeof WANTED !== 'undefined') {
    wantedReportCrime(WANTED.tkHeat || 14, 'property_destroyed', p);
  }
}

// ---------- surge spawning — extra patrol pairs on the road net ----------
const SURGE_KINDS = [null, ['cop', 'cop'], ['cop', 'rifleman'], ['rifleman', 'enforcer']];
function occupationSurge(dt) {
  const lv = occupationLevel();
  const s = occState();
  if (lv === 0) return;
  s.surgeT -= dt;
  if (s.surgeT > 0) return;
  s.surgeT = OCCUPATION.surgeEvery[lv];
  let alive = 0;
  for (const e of enemies) if (!e.dead && e.storyTag === 'surge') alive++;
  if (alive >= OCCUPATION.surgeCap[lv]) return;
  const lkp = (typeof wantedLastKnownPos === 'function') ? wantedLastKnownPos() : null;
  const ref = lkp || player.pos;
  if (typeof outpostsSuppressSwarmAt === 'function' && outpostsSuppressSwarmAt(ref.x, ref.z)) return;
  let [rx, rz] = nearestRoadPoint(ref.x, ref.z);
  // Keep surge pairs spawning at a fair street standoff (>=34m) so stealthing players aren't popped on
  const pdx = rx - player.pos.x, pdz = rz - player.pos.z;
  const pd = Math.hypot(pdx, pdz);
  if (pd < 34) {
    const ang = pd > 0.5 ? Math.atan2(pdz, pdx) : Math.random() * Math.PI * 2;
    rx = player.pos.x + Math.cos(ang) * 40;
    rz = player.pos.z + Math.sin(ang) * 40;
  }
  const heading = Math.atan2(ref.x - rx, ref.z - rz);
  const perpX = Math.cos(heading), perpZ = -Math.sin(heading);
  const kinds = SURGE_KINDS[lv];
  const wState = (typeof wantedState === 'function') ? wantedState() : 'peaceful';
  for (let i = 0; i < kinds.length; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const ox = perpX * side * 3.4 + (Math.random() - 0.5) * 2.5;
    const oz = perpZ * side * 3.4 + (Math.random() - 0.5) * 2.5;
    const e = spawnEnemy(rx + ox, rz + oz, kinds[i]);
    if (e) {
      e.storyTag = 'surge';
      e._flankSign = side;
      e._squadRole = kinds[i];
      if (lkp && wState !== 'pursuit' && typeof stealthAlertInvestigate === 'function') {
        stealthAlertInvestigate(e, { x: lkp.x + perpX * side * 2.6, y: lkp.y || 0, z: lkp.z + perpZ * side * 2.6 }, 'surge_sweep');
      }
    }
  }
  if (alive === 0) uiToast('REINFORCEMENTS', 'occupation patrol inbound');
}

// ---------- strongpoints ----------
function occSite(id) {
  const s = occState();
  let st = s.sites && s.sites[id];
  if (!st) {
    if (!s.sites) s.sites = {};
    st = s.sites[id] = { liberated: false, checked: false };
    // restore persisted liberation across sessions
    if (s.liberated.includes(id)) st.liberated = true;
  }
  return st;
}
function occCoreRec(sp) {
  for (const rec of buildingRecords)
    if (rec.def && rec.def.occ === sp.id && rec.def.core) return rec;
  return null;
}
function occupationCheckSites() {
  for (const sp of OCCUPATION.strongpoints) {
    const st = occSite(sp.id);
    if (st.liberated) continue;
    const core = occCoreRec(sp);
    // blocks generate progressively — wait until the core has a real
    // body count before trusting the intact fraction
    if (!core || core.blocks.length < 6) continue;
    if (core.liveCount <= Math.max(2, core.blocks.length * 0.35))
      occupationLiberate(sp);
  }
}
function occupationLiberate(sp) {
  const st = occSite(sp.id);
  st.liberated = true;
  const s = occState();
  s.liberated.push(sp.id);
  occupationAlert(-18); // a win takes the edge off the alert state
  // the garrison stands down — killed or driven off, they don't come back
  for (const e of enemies) {
    if (e.occId !== sp.id) continue;
    e.noRespawn = true;
    if (!e.dead && !e.provoked && typeof provokeCombine === 'function') provokeCombine(e);
  }
  if (typeof addGold === 'function') addGold(sp.gold);
  if (typeof awardTkXp === 'function') awardTkXp(60);
  if (typeof uiToast === 'function')
    uiToast(sp.name + ' LIBERATED', sp.desc + ' — the occupation loses a foothold (+' + sp.gold + ' gold)');
  if (typeof saveProgress === 'function') saveProgress(true);
}

// ---------- init / per-frame ----------
function initOccupation() {
  occState();
  for (const sp of OCCUPATION.strongpoints) {
    const st = occSite(sp.id);
    if (st.liberated) continue; // saved liberation — no garrison returns
    for (const g of sp.garrison) {
      const e = spawnEnemy(g[0], g[1], g[2]);
      if (e) { e.occId = sp.id; e.storyTag = 'occupier'; }
    }
  }
}

let _occSiteT = 0, _occBlipT = 0;
function updateOccupation(dt) {
  _occSimT += Math.min(0.05, Math.max(0, dt || 0));
  const s = occState();
  const now = occNow();

  // alert decay — same road-net logic as wanted heat
  if (s.alert > 0 && now - s.lastCrimeT > OCCUPATION.graceT) {
    const near = distToRoad(player.pos.x, player.pos.z) < OCCUPATION.farDist;
    s.alert = Math.max(0, s.alert - (near ? OCCUPATION.decayNear : OCCUPATION.decayFar) * dt);
  }

  // level-change toasts — the city feels the escalation
  const lv = occupationLevel();
  if (lv > s.lastLevel) {
    s.lastLevel = lv;
    uiToast('OCCUPATION ALERT — ' + OCCUPATION.levels[lv].name,
      OCCUPATION.levels[lv].desc);
    if (typeof audioLand === 'function') audioLand(true);
  } else if (lv < s.lastLevel) s.lastLevel = lv;

  occupationSurge(dt);

  _occSiteT -= dt;
  if (_occSiteT <= 0) { _occSiteT = 1; occupationCheckSites(); }

  // strongpoints ride the radar while they stand
  _occBlipT -= dt;
  if (_occBlipT <= 0) {
    _occBlipT = 10;
    for (const sp of OCCUPATION.strongpoints)
      if (!occSite(sp.id).liberated) addRadarBlip(sp.x, sp.z, 30, '#ffd23f');
  }
}
