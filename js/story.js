// ============================================================
// story.js — the Combine arc. Chapter/quest spine for the
// recruitment-defection storyline: the Combine (publicly
// "Safety Enforcers") was founded to hunt TK users; lawmakers
// stripped civil rights so the hunt became legal. The player
// starts a civilian, is recruited, and culls rebel cells —
// TK users on "the List" — before learning the file on them
// already exists. State lives in prog.story — persisted with
// the save, wiped by ascend() and resetProgress (ascension is
// replayability only; the story runs once per save).
//
// Stage types: 'talk' (E on an NPC), 'kill' (tag/kind/faction
// filtered), 'reach' (enter a radius), 'level' (TK level).
// Quests chain sequentially inside a chapter; chapters chain
// sequentially inside a cycle.
// ============================================================
//
// FILE MAP:
//   story state (prog.story) + chapter/quest/stage helpers ·
//   event hooks (storyOnKill/Level/Talk) · spawn guards ·
//   objective marker (gold pillar) · updateStory per-frame ·
//   handler NPC · greeter (Ellis) · quest panel HTML

// runtime-only spawn guards — NOT persisted. Kill packs respawn
// by deficit math (target - progress - alive); ambient packs
// spawn once per chapter per session (page reload = fresh session,
// so patrols return after a reload but stay dead once killed).
const STORY_SESSION = { spawned: {} };

function freshStory() {
  return {
    cycle: prog.ascensions || 0, // which ascension cycle this run is
    chapter: 0, q: 0, stage: 0, count: 0,
    flags: {},                    // one-off beats: metHandler, bountyKnown…
    chapterEntered: false,        // chapter card + enter toast fired
    done: false,                  // arc complete — epilogue barks only
  };
}
function story() { if (!prog.story) prog.story = freshStory(); return prog.story; }

// ---------- the arc ----------
// pts entries: [x, z, kind?]. Positions sit on the wilds trail
// corridor between the village (z~530) and the camp (z~297).
const STORY_CHAPTERS = [
  {
    title: 'THE ENGAGEMENT',
    enter: 'a signature no scanner can read — the Combine pays for rebels removed',
    packs: {
      rebel: { pts: [[196, 386, 'rebel'], [216, 398, 'rebel_rifle'], [204, 374, 'rebel']] },
    },
    quests: [
      {
        id: 'contact', name: 'First Contact',
        desc: 'Someone is watching the trail. Approach and talk.',
        stages: [{ type: 'talk', who: 'handler' }],
        dialog: [
          'Easy. You walk the path like you own it — the scanners say otherwise. I work for the Combine: the Safety Enforcers, they call us now. Peacekeepers, law-abiders, the whole song.',
          'They flagged something in this valley — a signature no sensor can read. Yours might be it. Which makes you either valuable or a problem.',
          'Prove which. A rebel cell is dug in on the path south of here — TK users, the listed ones, fighting the law with pipes and scrap guns. Cull them, then report back.',
        ],
      },
      {
        id: 'cull', name: 'Marked Rebels', gold: 30,
        desc: 'Cull the three marked rebels on the trail.',
        hint: 'Three marks on the path — they don\'t know you\'re coming.',
        stages: [{ type: 'kill', tag: 'rebel', count: 3 }],
      },
      {
        id: 'report', name: 'Report Back', gold: 15,
        desc: 'Return to the handler and collect your credit.',
        stages: [{ type: 'talk', who: 'handler' }],
        dialog: [
          'Clean work. The List loses a cell and nobody asks questions — that\'s the job.',
          'Deeper toward the camp there\'s a bigger outfit — same terms, bigger number. They\'re calling it a forward post. I call it a processing point.',
          'And remember — whatever file they keep on you, keep it quiet. Some signatures are worth more dead than catalogued.',
        ],
      },
    ],
  },
  {
    title: 'THE WORK',
    enter: 'eyes on the old camp — the Combine is moving in',
    packs: {
      rebel: { pts: [[250, 320, 'rebel'], [266, 304, 'rebel_rifle'], [238, 292, 'rebel'], [256, 286, 'rebel_rifle']] },
    },
    quests: [
      {
        id: 'scout', name: 'Eyes on the Camp', gold: 15,
        desc: 'Reach the camp overlook — a Combine forward post is raising there.',
        hint: 'The camp overlook — see what they\'re building.',
        stages: [{ type: 'reach', x: 228, z: 318, r: 14 }],
      },
      {
        id: 'cull2', name: 'Deep Cell', gold: 50,
        desc: 'Cull the marked pack stirring near the camp flank.',
        hint: 'Four deep marks on the camp flank.',
        stages: [{ type: 'kill', tag: 'rebel', count: 4 }],
      },
      {
        id: 'report2', name: 'After Action', gold: 20,
        desc: 'Report what you saw at the camp to the handler.',
        stages: [{ type: 'talk', who: 'handler' }],
        dialog: [
          'You saw them — contractors raising a post on the old camp ground. Orders are to process the listed. That\'s not a patrol, that\'s a factory.',
          'Contract three is different. Combine enforcement moves into the valley — a visible presence. Watch them. Do not engage.',
          'That\'s the job. Money for work, quiet for silence.',
        ],
      },
    ],
  },
  {
    title: 'THE LIST',
    enter: 'Combine enforcement in the valley — observe only',
    ambient: [
      { tag: 'patrol', pts: [[236, 394, 'enforcer'], [252, 408, 'cop'], [220, 386, 'enforcer']] },
    ],
    quests: [
      {
        id: 'file', name: 'The File',
        desc: 'Hear what the wire brought down.',
        setFlags: { bountyKnown: true },
        stages: [{ type: 'talk', who: 'handler' }],
        dialog: [
          'There — holding the east approach. Light kit, scavenged hardware. They\'re not hiding anymore.',
          'Word came down the wire, and you\'re the first to hear it. Your file — the one with no sensor reading — just got a bounty tag.',
          'I filed it myself. Orders are orders. The Combine pays for the listed — and right now, you\'re the one on the list.',
        ],
      },
    ],
  },
];

const STORY_BARKS = [
  'The file\'s out there now. Every Combine eye in the valley is reading for your signature.',
  'My advice? Get stronger before they get organized. Ascend if you have to — I hear the cycle makes you hungry.',
  'The door stays open. The Combine pays its debts — in both directions.',
];

// ---------- state helpers ----------
function storyChapter() { const s = story(); return STORY_CHAPTERS[s.chapter] || null; }
function storyQuest()    { const c = storyChapter(); return c && c.quests ? c.quests[story().q] || null : null; }
function storyStage()    { const q = storyQuest(); return q ? q.stages[story().stage] || null : null; }

function saveStory() {
  if (typeof saveProgress === 'function') saveProgress(true);
  if (typeof questRefresh === 'function') questRefresh();
}

// stage/quest/chapter completion cascade — rewards pay on quest end
function storyAdvance() {
  const s = story(), q = storyQuest(), c = storyChapter();
  if (!q) return;
  s.stage++;
  if (s.stage < q.stages.length) { saveStory(); return; }
  s.stage = 0; s.q++; s.count = 0;
  if (q.gold) {
    if (typeof addGold === 'function') addGold(q.gold);
    uiToast('CONTRACT COMPLETE', q.name + ' — +' + q.gold + ' gold');
  }
  if (q.setFlags) Object.assign(s.flags, q.setFlags);
  if (!c || s.q >= c.quests.length) {
    s.chapter++; s.q = 0;
    if (s.chapter >= STORY_CHAPTERS.length) {
      s.done = true;
      uiToast('THE LIST', 'the Combine knows your name — your story continues');
    } else {
      s.chapterEntered = false; // next updateStory fires the chapter card
    }
  }
  saveStory();
}

// ---------- event hooks (called from other modules) ----------
function storyOnKill(e) {
  const s = story(); if (s.done || !e) return;
  const st = storyStage();
  if (!st || st.type !== 'kill') return;
  if (st.tag && e.storyTag !== st.tag) return;
  if (st.kind && e.kind !== st.kind) return;
  if (st.faction && e.faction !== st.faction) return;
  if (!st.tag && !st.kind && !st.faction) return; // kill stages need a filter
  s.count++;
  if (s.count >= st.count) storyAdvance(); else saveStory();
}

function storyOnLevel(level) {
  const s = story(); if (s.done) return;
  const st = storyStage();
  if (st && st.type === 'level' && level >= st.level) storyAdvance();
}

// E on the handler — talk stages run their dialog script; anything
// else gets the quest hint. Epilogue barks once the arc is done.
function storyTalk(n) {
  const s = story();
  if (s.done) {
    n.dlgIdx = (n.dlgIdx || 0) + 1;
    bubbleText(n, STORY_BARKS[n.dlgIdx % STORY_BARKS.length], 4.5);
    return;
  }
  const q = storyQuest(), st = storyStage();
  if (st && st.type === 'talk') {
    const seq = q.dialog || ['Acknowledged.'];
    if (typeof npcConvo === 'function') {
      // repeat talk while this convo is open just advances it — the
      // quest completes when the script finishes (onDone)
      if (typeof convo !== 'undefined' && convo && convo.npc === n) { advanceConvo(); return; }
      npcConvo('THE HANDLER — COMBINE LIAISON', seq.map(l => ({ line: l })),
        { npc: n, onDone: () => { if (!story().done) storyAdvance(); } });
      return;
    }
    // fallback: one bubble line per talk (pre-convo path)
    let idx = n.dlgIdx || 0;
    if (idx >= seq.length) idx = 0;
    bubbleText(n, seq[idx], 6.5);
    idx++;
    if (idx >= seq.length) { n.dlgIdx = 0; storyAdvance(); }
    else n.dlgIdx = idx;
    return;
  }
  bubbleText(n, (q && q.hint) || 'The contract is open — finish the work first.', 4);
}

// ---------- spawning ----------
// Kill packs spawn by deficit: enough tagged hostiles must be alive
// to cover (target - progress). Idempotent across reloads — alive
// counts come from the live enemies array, progress from the save.
function storyEnsureSpawns() {
  const s = story(), c = storyChapter();
  if (s.done || !c) return;
  const st = storyStage();
  if (st && st.type === 'kill' && st.tag) {
    const pack = (c.packs || {})[st.tag];
    if (pack) {
      let alive = 0;
      for (const e of enemies) if (!e.dead && e.storyTag === st.tag) alive++;
      let want = Math.min(pack.pts.length, Math.max(0, st.count - s.count - alive));
      for (const p of pack.pts) {
        if (want <= 0) break;
        const e = spawnEnemy(p[0], p[1], p[2]);
        if (e) { e.storyTag = st.tag; e.noRespawn = true; want--; }
      }
    }
  }
  for (const a of (c.ambient || [])) {
    const key = s.cycle + '|' + c.title + '|' + a.tag;
    if (STORY_SESSION.spawned[key]) continue;
    STORY_SESSION.spawned[key] = true;
    for (const p of a.pts) {
      const e = spawnEnemy(p[0], p[1], p[2]);
      if (e) { e.storyTag = a.tag; e.noRespawn = true; }
    }
  }
}

// ---------- objective marker — gold light pillar at the current
// "go here" target: reach point, the handler for talk stages, or the
// nearest live tagged rebel for kill stages. One reused group.
let storyMarker = null;
function storyMarkerBuild() {
  const g = new THREE.Group();
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.8, 1.4, 70, 10, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true,
      opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false,
      side: THREE.DoubleSide }));
  beam.position.y = 35;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(1.7, 2.5, 24),
    new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true,
      opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.15;
  const top = new THREE.Mesh(new THREE.OctahedronGeometry(0.7),
    new THREE.MeshBasicMaterial({ color: 0xffe9a8 }));
  top.position.y = 4;
  g.add(beam, ring, top);
  g.visible = false;
  scene.add(g);
  return { group: g, beamMat: beam.material, top };
}
function storyMarkerAt(x, z) {
  if (!storyMarker) storyMarker = storyMarkerBuild();
  const m = storyMarker;
  m.group.position.set(x, heightAt(x, z), z);
  m.group.visible = true;
  const t = performance.now() / 1000;
  m.top.position.y = 4 + Math.sin(t * 2.2) * 0.45;
  m.beamMat.opacity = 0.16 + Math.sin(t * 3.1) * 0.07;
}
function storyMarkerHide() {
  if (storyMarker) storyMarker.group.visible = false;
}

// pick the world position the current stage wants the player to reach
function storyMarkerTarget() {
  const st = storyStage();
  if (!st) return null;
  if (st.type === 'reach') return { x: st.x, z: st.z };
  if (st.type === 'talk' && st.who === 'handler' && storyHandler)
    return { x: storyHandler.group.position.x, z: storyHandler.group.position.z };
  if (st.type === 'kill' && st.tag) {
    // pillar over the nearest live rebel of the required tag
    let best = null, bd = Infinity;
    for (const e of enemies) {
      if (e.dead || e.storyTag !== st.tag) continue;
      const dx = e.body.position.x - player.pos.x, dz = e.body.position.z - player.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = e; }
    }
    if (best) return { x: best.body.position.x, z: best.body.position.z };
  }
  return null;
}

// ---------- per-frame ----------
function updateStory() {
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) { storyMarkerHide(); return; }
  const s = story();
  // greeter intel marker — granted post-arc, so it must run even
  // when s.done has already hidden every other marker
  if (s.flags.gGaveIntel && !s.flags.gIntelSeen && player.pos) {
    const idx = player.pos.x - GREETER_INTEL.x, idz = player.pos.z - GREETER_INTEL.z;
    if (idx * idx + idz * idz < 45 * 45) { s.flags.gIntelSeen = true; saveStory(); }
    else if (s.done || !storyMarkerTarget()) {
      storyMarkerAt(GREETER_INTEL.x, GREETER_INTEL.z); return;
    }
  }
  if (s.done) { storyMarkerHide(); return; }
  const c = storyChapter();
  if (!c) { s.done = true; saveStory(); storyMarkerHide(); return; }
  if (!s.chapterEntered) {
    s.chapterEntered = true;
    uiToast('CYCLE ' + (s.cycle + 1) + ' — ' + c.title, c.enter || '');
    saveStory();
  }
  const st = storyStage();
  if (st && st.type === 'reach' && player.pos) {
    const dx = player.pos.x - st.x, dz = player.pos.z - st.z;
    if (dx * dx + dz * dz < st.r * st.r) { storyAdvance(); storyMarkerHide(); return; }
  }
  storyEnsureSpawns();
  const tgt = storyMarkerTarget();
  if (tgt) storyMarkerAt(tgt.x, tgt.z); else storyMarkerHide();
}

// ---------- the handler NPC ----------
let storyHandler = null;
function initStory() {
  story(); // materialize prog.story (fresh or restored from save)
  if (typeof WORLD_CLEAN_SLATE !== 'undefined' && WORLD_CLEAN_SLATE) return;
  if (!storyHandler && typeof buildNpc === 'function') {
    // casual_man — the shared townsfolk body (same as every civilian);
    // the cool tint is the only tell that he's staff, not a local
    storyHandler = buildNpc({ x: 214, z: 408, shirt: 0x232a33, hat: 0x14181d, gltf: 'casual_man', gltfTint: 0xdfe6f0 });
    storyHandler.handler = true;
  }
}

// ---------- the greeter — Ellis, the town cynic ----------
// Story-dialogue NPC: anti-Combine, anti-recruitment. Chapter- and
// flag-aware beats; two-choice options max; one-time intel pays out
// once (f.gGaveIntel) and marks the rebel camp via the objective
// pillar fallback in updateStory.
const GREETER_TITLE = 'ELLIS — TOWNSFOLK';
const GREETER_INTEL = { x: -150, z: 415 }; // the cell past the pod

function greeterScene(s) {
  const f = s.flags;
  if (f.bountyKnown) return 'bounty';
  if (s.chapter >= 1 && !s.done) return 'working';
  if (s.done) return 'done';
  return 'grievance';
}
const GREETER_BEATS = {
  grievance: [
    { line: 'Thank the stars you walk alone, friend. The Combine "Safety Enforcers" have had this valley under curfew since spring.' },
    { line: 'They fined my boy for fishing the north reeds. Fined him. For fishing.' },
    { line: 'Word is they\'re hiring — contractors, patrols, the whole apparatus. Pays well. Costs more.', choices: [
      { id: 'join',   label: 'I might take their coin' },
      { id: 'noref',  label: 'I\'d rather not' },
    ]},
  ],
  working: [
    { line: 'So it\'s true — you walk with the contractors now. I heard the pay\'s good.' },
    { line: 'Just remember what they are. Safety Enforcers. The name\'s a lie they bought with lobbyists.', choices: [
      { id: 'defend', label: 'The work is honest' },
      { id: 'wonder', label: 'I\'m starting to wonder' },
    ]},
  ],
  bounty: [
    { line: 'You came back different. The contractors\' coin weighs heavy, doesn\'t it?' },
    { line: 'Word\'s going around — a file, a bounty, a name they don\'t say out loud. Is it yours?', choices: [
      { id: 'tell',   label: 'Tell him about the file' },
      { id: 'quiet',  label: 'Say nothing' },
    ]},
  ],
  done: [
    { line: 'They got your name now, haven\'t they? I told you — they don\'t hire, they collect.' },
    { line: 'If you\'re going to burn their post, burn it mean. And don\'t come crying to me after.' },
  ],
};
const GREETER_CHOICES = {
  join:   { flag: 'gLean',       val: 'join',     resp: 'Then keep your head down and your file clean. They don\'t hire, friend — they collect.' },
  noref:  { flag: 'gLean',       val: 'refused',  resp: 'Smart. Best either of us can do is watch and wait.' },
  defend: { flag: 'gDefend',     val: 'yes',      resp: 'Honest. Aye. And the sky\'s green.' },
  wonder: { flag: 'gDefend',     val: 'no',       resp: 'Wonder all you like. Just don\'t say it where their ears are.' },
  quiet:  { flag: 'gKeptQuiet',  val: true,       resp: 'Smart. Some doors you don\'t open. I\'ll say no more.' },
  tell:   { flag: 'gHeardBounty', val: true,      resp: null }, // special-cased: intel below
};

function greeterIntelText() {
  return 'Then listen once, because I\'ll only say it once. That post on the old camp ground isn\'t a patrol — it\'s a processing point. And if you mean to burn it... there\'s a cell holding the west ridge, past the pod. Red armbands. They\'ll know you.';
}

function greeterPick(id) {
  const f = story().flags;
  const c = GREETER_CHOICES[id];
  if (!c) return [];
  if (c.flag) { f[c.flag] = c.val; saveStory(); }
  if (id === 'tell') {
    f.gHeardBounty = true;
    if (!f.gGaveIntel) {
      f.gGaveIntel = true;
      saveStory();
      return [{ line: greeterIntelText() }];
    }
    return [{ line: 'I know. Keep walking — knowledge like that gets people killed.' }];
  }
  return [{ line: c.resp }];
}

function greeterTalk(n) {
  if (typeof npcConvo !== 'function') {
    bubbleText(n, 'The Combine owns this valley now.', 3); return;
  }
  if (typeof convo !== 'undefined' && convo && convo.npc === n) { advanceConvo(); return; }
  const s = story();
  const scene = greeterScene(s);
  if (n.gScene !== scene) { n.gScene = scene; n.gIdx = 0; }
  const beats = GREETER_BEATS[scene].map(b => ({
    line: b.line,
    choices: b.choices || null,
    onPick: b.choices ? (id) => greeterPick(id) : null,
  }));
  npcConvo(GREETER_TITLE, beats, { npc: n });
}

// ---------- quest stage text + html (rendered inside settlement's quest panel) ----------
function storyStageText(st, count) {
  const distTo = (x, z) => {
    if (!player.pos) return '';
    return ' — ' + Math.round(Math.hypot(player.pos.x - x, player.pos.z - z)) + 'm';
  };
  if (st.type === 'kill')  return 'Hostiles removed: ' + count + '/' + st.count;
  if (st.type === 'reach') return 'Reach the marker' + distTo(st.x, st.z);
  if (st.type === 'talk') {
    if (st.who === 'handler' && storyHandler)
      return 'Report to the handler' + distTo(storyHandler.group.position.x, storyHandler.group.position.z);
    return 'Talk to who\'s waiting';
  }
  if (st.type === 'level') return 'Reach TK level ' + st.level;
  return '';
}
function storyQuestsHTML() {
  const s = story(), c = STORY_CHAPTERS[s.chapter];
  if (s.done || !c) {
    return '<div class="quest chapter"><b>CYCLE ' + (s.cycle + 1) + ' — THE LIST</b>' +
      '<span class="qstatus">DONE</span><p>The Combine knows your name.</p></div>';
  }
  let html = '<div class="quest chapter"><b>CYCLE ' + (s.cycle + 1) + ' — ' + c.title + '</b></div>';
  c.quests.forEach((q, i) => {
    let status = 'LOCKED', prog = '';
    if (i < s.q) status = 'DONE';
    else if (i === s.q) {
      status = 'ACTIVE';
      const st = q.stages[s.stage];
      if (st) prog = '<p class="qprog">' + storyStageText(st, s.count) + '</p>';
    }
    html += '<div class="quest"><b>' + q.name + '</b><span class="qstatus">' + status + '</span>' +
      '<p>' + (q.desc || '') + '</p>' + prog + '</div>';
  });
  return html;
}
