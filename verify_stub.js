// verify_stub.js — shared DOM/browser stubs for the headless verify_*.js
// harnesses. One superset implementation (event recording + real-DOM
// className/innerHTML semantics) so the harnesses can't drift apart.
//
// Usage in a harness:
//   const stub = require('./verify_stub.js');
//   stub.installDom();                  // before loading any game script
//   stub.loadScripts([...files]);       // lib + game files, CANNON fixup
//   // tests then use: stub.els, stub.makeEl(), stub.fireLockChange(),
//   // and the globals stub.installDom created (document, window,
//   // localStorage, pointerLocked, ...)
const fs = require('fs');
const vm = require('vm');
const path = require('path');

function ctx2d() {
  const store = {};
  return new Proxy(store, {
    get(t, k) {
      if (k === 'createImageData' || k === 'getImageData')
        return (a, b, c, d) => ({ width: c || a, height: d || b, data: new Uint8ClampedArray((c || a) * (d || b) * 4) });
      if (k === 'measureText') return (s) => ({ width: String(s).length * 14 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createConicGradient')
        return () => ({ addColorStop() {} });
      if (k === 'createPattern') return () => ({});
      if (k === 'canvas') return {};
      if (!(k in t)) t[k] = (...a) => {};
      return t[k];
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}

function makeCanvas() {
  return { width: 0, height: 0, style: {}, getContext: () => ctx2d(), addEventListener() {}, toDataURL: () => '' };
}

function makeEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(), style: {}, _cls: new Set(),
    textContent: '', value: '', disabled: false,
    children: [], _handlers: {}, _html: '',
    classList: {
      add: (...c) => c.forEach(x => el._cls.add(x)),
      remove: (...c) => c.forEach(x => el._cls.delete(x)),
      toggle: (c, f) => { (f === undefined ? !el._cls.has(c) : f) ? el._cls.add(c) : el._cls.delete(c); },
      contains: (c) => el._cls.has(c),
    },
    appendChild(ch) { el.children.push(ch); return ch; },
    addEventListener(ev, fn) { (el._handlers[ev] = el._handlers[ev] || []).push(fn); },
    removeEventListener() {},
    setAttribute() {}, getAttribute: () => null,
    querySelector(sel) { // stable fake child per selector
      el._qs = el._qs || {};
      return el._qs[sel] || (el._qs[sel] = makeEl('button'));
    },
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
    getContext: () => ctx2d(), width: 0, height: 0,
    click() { (el._handlers.click || []).forEach(f => f({ target: el, stopPropagation() {} })); },
    get display() { return el.style.display; },
    set display(v) { el.style.display = v; },
  };
  // real-DOM semantics the tests rely on: className fills classList,
  // innerHTML assignment replaces children
  Object.defineProperty(el, 'className', {
    get: () => [...el._cls].join(' '),
    set: (v) => { el._cls.clear(); String(v).split(/\s+/).forEach(c => c && el._cls.add(c)); },
  });
  Object.defineProperty(el, 'innerHTML', {
    get: () => el._html,
    set: (v) => { el._html = String(v); el.children.length = 0; },
  });
  return el;
}

const els = {};

function installDom() {
  global.pointerLocked = false;
  global.document = {
    createElement: (tag) => (tag === 'canvas' ? makeCanvas() : makeEl(tag)),
    // THREE.TextureLoader creates <img> via createElementNS — the stub
    // element never fires onload, so textures simply stay unloaded
    createElementNS: (ns, tag) => makeEl(tag),
    getElementById: (id) => (els[id] || (els[id] = makeEl('div#' + id))),
    addEventListener(ev, fn) { (global.document._h = global.document._h || {}); (global.document._h[ev] = global.document._h[ev] || []).push(fn); },
    removeEventListener() {},
    exitPointerLock() { global.pointerLocked = false; fireLockChange(); },
    pointerLockElement: null, hidden: false, body: makeEl('body'),
  };
  global.window = {
    innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1,
    addEventListener() {}, removeEventListener() {},
    location: { href: 'http://localhost/' },
  };
  global.localStorage = { _d: {}, getItem(k) { return this._d[k] ?? null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } };
  global.requestAnimationFrame = () => 0;
  global.navigator = { userAgent: 'harness' };
  global.performance = { now: () => Date.now() };
  global.setTimeout = (fn) => 0; // milestone toasts — skip
}

function fireLockChange() {
  global.document.pointerLockElement = global.pointerLocked && globalThis.renderer ? globalThis.renderer.domElement : null;
  ((global.document._h || {}).pointerlockchange || []).forEach(f => f());
}

function loadScripts(files) {
  for (const f of files) {
    vm.runInThisContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), { filename: f });
    // expose window.THREE and window.CANNON before dependent game files evaluate
    if (global.window && global.window.THREE && !global.THREE) global.THREE = globalThis.THREE = global.window.THREE;
    if (global.window && global.window.CANNON && !global.CANNON) global.CANNON = globalThis.CANNON = global.window.CANNON;
  }
}

module.exports = { installDom, loadScripts, fireLockChange, makeEl, makeCanvas, ctx2d, els };
