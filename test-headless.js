/* Velvet — headless smoke + behavior tests.
   Loads the game's <script> from index.html into a Node vm with DOM/canvas
   stubs and drives real frames through the captured rAF callback.
   Run: node test-headless.js   (exit code 0 = all checks passed) */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const src = blocks.sort((a, b) => b.length - a.length)[0];
if (!src || src.length < 10000) { console.error('FAIL: game script not found'); process.exit(1); }

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('  ok  ' + name); }
  else { failed++; console.log('FAIL  ' + name); }
}

function gradStub() { return { addColorStop() {} }; }
function ctxStub() {
  return new Proxy({}, {
    get(t, k) {
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return gradStub;
      if (k === 'measureText') return () => ({ width: 10 });
      if (k === 'canvas') return null;
      if (typeof k === 'string' && !(k in t)) t[k] = function () {};
      return t[k];
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}
function elStub() {
  return {
    style: {}, textContent: '', value: '', disabled: false,
    setAttribute() {}, appendChild() {}, addEventListener() {},
    getContext: () => ctxStub(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 540 })
  };
}

function loadGame() {
  const winListeners = {}, docListeners = {}, canvasListeners = {};
  const store = {};
  const canvas = elStub();
  canvas.addEventListener = (type, fn) => { (canvasListeners[type] = canvasListeners[type] || []).push(fn); };
  const wrap = elStub();
  const doc = {
    hidden: false,
    getElementById: id => (id === 'game' ? canvas : (id === 'wrap' ? wrap : null)),
    createElement: () => elStub(),
    addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
    body: elStub()
  };
  let rafCb = null;
  const sandbox = {
    console, Math, JSON, Date, Blob,
    setInterval, clearInterval, setTimeout, clearTimeout,
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    navigator: {},
    document: doc,
    requestAnimationFrame: cb => { rafCb = cb; },
    addEventListener: (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn); }
    // AudioContext deliberately absent: AU must degrade silently.
    // fetch deliberately absent: the tracker must no-op.
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.module = { exports: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'velvet-script.js' });
  return {
    api: sandbox.module.exports,
    winListeners, docListeners, canvasListeners, doc,
    _ts: 0,
    frames(n, stepMs) {
      for (let i = 0; i < n; i++) {
        const cb = rafCb; rafCb = null;
        if (!cb) throw new Error('rAF chain broke at frame ' + i);
        this._ts += (stepMs || 16.7);
        cb(this._ts);
      }
    },
    key(code) { (winListeners.keydown || []).forEach(fn => fn({ code, preventDefault() {}, target: null })); },
    tap(x, y) { (canvasListeners.pointerdown || []).forEach(fn => fn({ clientX: x, clientY: y })); }
  };
}

function servePerfect(G) {
  const A = G.api;
  const d = A.state().guest.drink;
  A.beginPour();
  A.debug.setPourOz(d.pour);
  A.endPour();
  A.debug.setNeedle(d.zone);
  A.lockChill();
  A.debug.setGarnishY(A.state().RIM_Y);
  A.placeGarnish();
  return d;
}
function waitForGuest(G, maxFrames) {
  for (let i = 0; i < (maxFrames || 200); i++) {
    if (G.api.state().guest) return true;
    G.frames(1);
  }
  return !!G.api.state().guest;
}

/* ---------------- instance 1: main behavior ---------------- */
console.log('— main instance —');
const G = loadGame();
const A = G.api;
check('exports present', !!A && typeof A.startService === 'function');
check('menu roster has 5 drinks', A.DRINKS.length === 5);
check('every drink has a name, price, pour target and zone',
  A.DRINKS.every(d => d.name && d.price > 0 && d.pour > 0 && d.zone > 0 && d.zone < 1));

G.frames(30); // menu frames
check('boots to menu', A.state().state === 'menu');
A.startService();
check('service starts', A.state().state === 'playing');
check('first guest arrives with a drink', !!A.state().guest && !!A.state().guest.drink);
check('service opens on the pour step', A.state().step === 'pour');

/* a perfect three-step serve scores 100 and pays the EXQUISITE bonus */
const d0 = servePerfect(G);
let st = A.state();
check('perfect serve scores through all three steps', st.served === 1);
check('EXQUISITE pays price + $18', st.earnings === d0.price + 18);
check('best precision is 100', st.bestPrecision === 100);

/* pause: the whole sim must freeze solid */
check('next guest arrives', waitForGuest(G));
A.beginPour(); A.debug.setPourOz(A.state().guest.drink.pour); A.endPour();
check('reached the needle step', A.state().step === 'chill');
G.frames(10);
const before = A.state();
A.setPaused(true);
check('pause engages', A.state().paused === true);
G.frames(180); // 3 simulated seconds while paused — draw path (incl. overlay) runs too
const during = A.state();
check('needle is frozen while paused', Math.abs(during.needle - before.needle) < 1e-9);
check('service clock is frozen while paused', Math.abs(during.elapsed - before.elapsed) < 1e-9);
A.setPaused(false);
check('resume releases the pause', A.state().paused === false);
G.frames(30);
check('clock runs again after resume', A.state().elapsed > before.elapsed);

/* keyboard pause: P toggles, Esc toggles back */
G.key('KeyP');
check('P key pauses', A.state().paused === true);
G.key('Escape');
check('Esc key resumes', A.state().paused === false);

/* auto-pause: window blur and tab hide */
(G.winListeners.blur || []).forEach(fn => fn());
check('window blur auto-pauses', A.state().paused === true);
A.setPaused(false);
G.doc.hidden = true;
(G.docListeners.visibilitychange || []).forEach(fn => fn());
check('tab hide auto-pauses', A.state().paused === true);
G.doc.hidden = false;
A.setPaused(false);
check('manual resume after auto-pause', A.state().paused === false);

/* canvas buttons: ⏸ pauses, RESUME resumes */
G.tap(923, 55); // pause button (top-right, under the gems)
check('pause button pauses', A.state().paused === true);
G.frames(5); // let the pause overlay draw so RESUME has a rect
G.tap(480, 301); // RESUME button center
check('RESUME button resumes', A.state().paused === false);

/* while paused, gameplay input is dead: Space must not advance the step */
A.setPaused(true);
const frozenStep = A.state().step;
G.key('Space');
check('Space is ignored while paused', A.state().step === frozenStep && A.state().paused === true);
A.setPaused(false);

/* finish this guest, then flood three pours: service ends */
A.debug.setNeedle(A.state().guest.drink.zone); A.lockChill();
A.debug.setGarnishY(A.state().RIM_Y); A.placeGarnish();
for (let i = 0; i < 3; i++) {
  check('guest ' + (i + 1) + ' arrives for the flood test', waitForGuest(G));
  A.beginPour(); A.debug.setPourOz(3.9); A.endPour();
}
check('three flooded pours end the service', A.state().state === 'over' && A.state().rep === 0);

/* a fresh service still starts cleanly after game over */
A.startService();
check('next service starts', A.state().state === 'playing' && A.state().rep === 3 && A.state().paused === false);

/* long clean run: 10 perfect guests back to back */
let servedBefore = A.state().served;
for (let i = 0; i < 10; i++) {
  if (!waitForGuest(G)) break;
  servePerfect(G);
}
check('10-guest perfect run serves them all', A.state().served === servedBefore + 10);
G.frames(300);
check('long run stays clean', A.state().state === 'playing');

/* ---------------- instance 3: service timer + closing rush ---------------- */
console.log('— timer instance —');
const V = loadGame();
const VA = V.api;
VA.startService();
check('service opens with the full 2 minutes on the clock',
  Math.abs(VA.state().timeLeft - VA.state().SERVICE_LEN) < 0.01 && VA.state().SERVICE_LEN === 120);
check('no rush at the open', VA.state().inRush === false);

/* needle pace before the rush: 1.35/s */
VA.beginPour(); VA.debug.setPourOz(VA.state().guest.drink.pour); VA.endPour();
check('reached the needle step (timer instance)', VA.state().step === 'chill');
VA.debug.setNeedle(0.5); VA.update(0.1);
check('needle runs at base pace before the rush', Math.abs(Math.abs(VA.state().needle - 0.5) - 0.135) < 1e-6);

/* burn 95 seconds at the needle step: the rush should be on */
for (let i = 0; i < 95; i++) VA.update(1);
check('rush is on with 30s or less left', VA.state().inRush === true && VA.state().timeLeft <= 30);
VA.debug.setNeedle(0.5); VA.update(0.1);
check('needle runs faster in the rush', Math.abs(Math.abs(VA.state().needle - 0.5) - 0.135 * 1.45) < 1e-6);

/* a perfect serve inside the rush pays the +$6 rush tip */
const vd = VA.state().guest.drink;
VA.debug.setNeedle(vd.zone); VA.lockChill();
VA.debug.setGarnishY(VA.state().RIM_Y); VA.placeGarnish();
check('perfect serve in the rush pays price + $18 + $6 rush tip',
  VA.state().earnings === vd.price + 18 + 6 && VA.state().served === 1);

/* run the clock out: service ends at closing time, not by send-backs */
for (let i = 0; i < 40 && VA.state().state === 'playing'; i++) VA.update(1);
check('the clock ends the service', VA.state().state === 'over');
check('ending is closing time, with reputation intact',
  VA.state().endReason === 'closed' && VA.state().rep === 3);

/* ---------------- instance 2: tap-to-start ---------------- */
console.log('— tap instance —');
const T = loadGame();
T.frames(5); // menu renders, button gets its rect
T.tap(480, 355); // OPEN THE BAR button center
check('a tap starts service', T.api.state().state === 'playing');
T.frames(60);
check('tap-started service runs clean', !!T.api.state().guest);

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
