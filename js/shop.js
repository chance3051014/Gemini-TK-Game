// shop.js — NPC trade dialog. After the blacksmith finishes his line the
// pointer unlocks and this panel offers TRADE; the wares view sells TK
// "tempering" services and field supplies for gold (prog.gold).
// While the dialog is open `uiModalOpen` suppresses the pause overlay.

// Borin's stock — thrown blades in ascending cost/weight/damage. Each
// stacks to 10 per hotbar slot and flies farther than a 1 kg rock.
const SHOP_STOCK = [
  { id: 'knife_wood',  name: 'WOODEN KNIFE',  desc: 'light whittled blade — 8 dmg',            price: 2 },
  { id: 'knife_stone', name: 'STONE KNIFE',  desc: 'knapped edge — 13 dmg, better bite',     price: 4 },
  { id: 'knife_iron',  name: 'IRON KNIFE',   desc: 'smith-forged steel — 20 dmg, fastest throw', price: 7 },
];

let uiModalOpen = false;
let shopNpc = null;

function shopRefs() {
  return {
    dlg: document.getElementById('npcDialog'),
    name: document.getElementById('npcDialogName'),
    line: document.getElementById('npcDialogLine'),
    btns: document.getElementById('npcDialogBtns'),
    shopBtn: document.getElementById('npcShopBtn'),
    leaveBtn: document.getElementById('npcLeaveBtn'),
    body: document.getElementById('shopBody'),
    wallet: document.getElementById('shopWallet'),
    list: document.getElementById('shopList'),
    closeBtn: document.getElementById('shopCloseBtn'),
  };
}

function openNpcDialog(npc) {
  const r = shopRefs();
  if (!r.dlg) return;
  shopNpc = npc;
  clearNpcChoices(r);
  r.name.textContent = npc.smith ? 'BORIN — THE SMITH' : npc.inn ? 'MIRA — INNKEEPER' : 'TOWNSPERSON';
  r.line.textContent = npc.smith ? 'The forge doesn\'t cool for folk who prepare. Take a look.'
    : 'Pleasure doin\' your acquaintance.';
  r.shopBtn.classList.remove('hidden');
  r.btns.classList.remove('hidden');
  r.body.classList.add('hidden');
  r.dlg.style.display = 'flex';
  uiModalOpen = true;
  document.exitPointerLock(); // frees the cursor; uiSetLock sees uiModalOpen and stays quiet
}

// ---------- conversation runner ----------
// Normal game-dialog flow: the panel stays open and beats advance with
// CONTINUE / click / E / Space / Enter. Beats with `choices` show buttons
// instead; onPick(id) may return follow-up beats to splice in. The convo
// closes itself after the last beat (opts.onDone fires on close).
let convo = null;
function npcConvo(name, beats, opts = {}) {
  const r = shopRefs();
  if (!r.dlg) return;
  clearNpcChoices(r);
  convo = { name, beats: beats.slice(), idx: 0, onDone: opts.onDone || null, npc: opts.npc || null };
  shopNpc = null;
  showConvoBeat();
}
function showConvoBeat() {
  const r = shopRefs();
  if (!convo) return;
  const b = convo.beats[convo.idx];
  if (!b) { closeConvo(); return; }
  r.name.textContent = convo.name;
  r.line.textContent = b.line;
  r.shopBtn.classList.add('hidden');
  clearNpcChoices(r);
  if (b.choices && b.choices.length) {
    for (const ch of b.choices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'npc-choice';
      btn.textContent = ch.label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof audioUi === 'function') audioUi();
        pickConvo(ch.id);
      });
      r.btns.insertBefore(btn, r.leaveBtn);
    }
    r.line.style.cursor = 'default';
    r.line.onclick = null;
  } else {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'npc-choice npc-continue';
    btn.textContent = 'CONTINUE ▸';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof audioUi === 'function') audioUi();
      advanceConvo();
    });
    r.btns.insertBefore(btn, r.leaveBtn);
    // clicking the line itself also advances — standard visual-novel feel
    r.line.style.cursor = 'pointer';
    r.line.onclick = () => advanceConvo();
  }
  r.btns.classList.remove('hidden');
  r.body.classList.add('hidden');
  r.dlg.style.display = 'flex';
  uiModalOpen = true;
  document.exitPointerLock();
}
function advanceConvo() {
  if (!convo) return;
  convo.idx++;
  showConvoBeat();
}
function pickConvo(id) {
  if (!convo) return;
  const b = convo.beats[convo.idx];
  const res = b && b.onPick ? b.onPick(id) : null;
  if (Array.isArray(res) && res.length) {
    convo.beats.splice(convo.idx + 1, 0, ...res);
  }
  convo.idx++;
  showConvoBeat();
}
function closeConvo() {
  const done = convo && convo.onDone;
  convo = null;
  closeNpcDialog();
  if (done) done();
}

// strip injected convo buttons before reusing the panel
function clearNpcChoices(r) {
  r.btns.querySelectorAll('.npc-choice').forEach(b => b.remove());
}

// ---------- shop stock view ----------
function openShopView() {
  const r = shopRefs();
  r.btns.classList.add('hidden');
  r.body.classList.remove('hidden');
  renderShopStock();
}

function renderShopStock() {
  const r = shopRefs();
  r.wallet.textContent = `GOLD ${gold()} — spend it or lose it, drifter.`;
  r.list.innerHTML = '';
  for (const item of SHOP_STOCK) {
    const row = document.createElement('div');
    row.className = 'shop-row';
    const afford = gold() >= item.price;
    row.innerHTML =
      `<div class="shop-item"><b>${item.name}</b><span>${item.desc}</span></div>` +
      `<button type="button" class="shop-buy" ${afford ? '' : 'disabled'}>${item.price}g</button>`;
    row.querySelector('.shop-buy').addEventListener('click', () => {
      if (gold() < item.price) return;
      // blades need a hotbar slot (or stack room) — don't charge for a
      // purchase that can't be held
      if (typeof inventoryHasRoom === 'function' && !inventoryHasRoom(item.id)) {
        uiToast('INVENTORY FULL', ''); if (typeof audioDenied === 'function') audioDenied(); return;
      }
      if (!spendGold(item.price)) return;
      if (typeof addToInventory === 'function') addToInventory(item.id);
      if (typeof audioUi === 'function') audioUi();
      renderShopStock(); // refresh wallet + affordability
      if (typeof uiSetResources === 'function' && typeof envResources !== 'undefined')
        uiSetResources(envResources);
    });
    r.list.appendChild(row);
  }
}

function closeNpcDialog() {
  const r = shopRefs();
  if (r.dlg) r.dlg.style.display = 'none';
  uiModalOpen = false;
  shopNpc = null;
  convo = null; // LEAVE/backdrop/Escape abandon the conversation — no onDone
  if (typeof renderer !== 'undefined' && renderer.domElement) {
    try {
      const p = renderer.domElement.requestPointerLock();
      if (p && p.catch) p.catch(() => {}); // already-locked rejects async — swallow
    } catch (_) {}
  }
}

// ---------- init ----------
function initShop() {
  const r = shopRefs();
  if (!r.dlg) return;
  r.shopBtn.addEventListener('click', (e) => { e.stopPropagation(); openShopView(); });
  r.leaveBtn.addEventListener('click', (e) => { e.stopPropagation(); closeNpcDialog(); });
  r.closeBtn.addEventListener('click', (e) => { e.stopPropagation(); closeNpcDialog(); });
  // backdrop click = leave; Escape works too since the cursor is free
  r.dlg.addEventListener('click', (e) => { if (e.target === r.dlg) closeNpcDialog(); });
  document.addEventListener('keydown', (e) => {
    // only swallow Escape while THIS dialog is actually open — the TAB
    // character menu shares uiModalOpen and handles its own Escape
    if (e.code === 'Escape' && uiModalOpen && r.dlg.style.display !== 'none') { closeNpcDialog(); return; }
    // conversation advance — E / Space / Enter step through beats that
    // have no choices (choice beats need a real pick)
    if (convo && (e.code === 'KeyE' || e.code === 'Space' || e.code === 'Enter')) {
      const b = convo.beats[convo.idx];
      if (b && !(b.choices && b.choices.length)) {
        e.preventDefault();
        advanceConvo();
      }
    }
  });
}

initShop();
