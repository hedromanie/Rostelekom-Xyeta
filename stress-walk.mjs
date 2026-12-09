import { } from 'node:fs';

// Walks a Rise course: opens each lesson, scrolls it, ticks every checklist checkbox and
// presses interactive "Продолжить" buttons; reports per-lesson progress.
// node stress-walk.mjs [maxRounds]
const PORT = Number(process.env.CDP_PORT || 9222);
const MAXR = Number(process.argv[2] || 3);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m.error ? { __error: m.error } : m.result); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

async function framesNow() {
  const { frameTree } = await send('Page.getFrameTree');
  const fs = [];
  (function walk(n) { fs.push(n.frame); for (const c of n.childFrames || []) walk(c); })(frameTree);
  return fs;
}
const ctxCache = new Map();
async function ev(frame, expr) {
  let ctx = ctxCache.get(frame.id);
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'sw', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
async function mainFrame() {
  let best = null, bestLen = 0;
  for (const f of await framesNow()) {
    const n = await ev(f, `(document.body ? document.body.innerText.length : 0)`);
    if (typeof n === 'number' && n > bestLen) { bestLen = n; best = f; }
  }
  return best;
}

let links = [];
{
  const f = await mainFrame();
  const raw = await ev(f, `JSON.stringify([].slice.call(document.querySelectorAll('a[href*="lessons"]')).map(function(a){return {t:(a.innerText||'').replace(/\\s+/g,' ').trim(), h:a.getAttribute('href')};}))`);
  try { links = JSON.parse(raw || '[]'); } catch (e) { links = []; }
}
if (!links.length) { console.log('no lessons'); process.exit(1); }
console.log('lessons: ' + links.length);

const SCROLL = `(function () {
  var sc = document.scrollingElement || document.documentElement;
  var max = sc.scrollHeight || 0;
  for (var y = 0; y < max; y += 500) { sc.scrollTop = y; }
  sc.scrollTop = max;
  return max;
})()`;

const TICK = `(function () {
  var ins = [].slice.call(document.querySelectorAll('input[type=checkbox]'));
  var n = 0;
  ins.forEach(function (i) { if (!i.checked) { i.click(); n++; } });
  return n;
})()`;

const CONT = `(function () {
  var bs = [].slice.call(document.querySelectorAll('button')).filter(function (b) {
    return (b.textContent || '').replace(/\\s+/g, ' ').trim() === 'Продолжить' && b.getBoundingClientRect().width > 5;
  });
  var n = 0;
  bs.slice(0, 12).forEach(function (b) {
    var r = b.getBoundingClientRect();
    var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
    ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (x) { b.dispatchEvent(new MouseEvent(x, e2)); });
    n++;
  });
  return n;
})()`;

const TABS = `(function () {
  var els = [].slice.call(document.querySelectorAll('.blocks-tabs__header-item, [class*="tabs__header-item"]'));
  var n = 0;
  els.forEach(function (e) { try { if (e.getBoundingClientRect().width > 5) { e.click(); n++; } } catch (err) {} });
  return n;
})()`;

const PLAY = `(function () {
  var bs = [].slice.call(document.querySelectorAll('button')).filter(function (b) {
    return /^Play Video$/i.test((b.textContent || '').trim()) && b.getBoundingClientRect().width > 5;
  });
  var n = 0;
  bs.forEach(function (b) { try { b.click(); n++; } catch (e) {} });
  return n;
})()`;

const PROGRESS = `(function () {
  var out = [];
  [].slice.call(document.querySelectorAll('.lesson-progress')).forEach(function (el) {
    if (!/lesson-progress--sidebar/.test(String(el.className))) return;
    var li = el.closest('li');
    var a = li ? li.querySelector('a') : null;
    var lbl = el.getAttribute('aria-label') || '';
    if (!lbl) { var inner = el.querySelector('[aria-label]'); if (inner) lbl = inner.getAttribute('aria-label') || ''; }
    out.push({ name: a ? (a.innerText || '').trim().slice(0, 40) : '', pct: lbl });
  });
  return JSON.stringify(out);
})()`;

const VIDEO = `(function () {
  var vids = [].slice.call(document.querySelectorAll('video'));
  var n = 0;
  vids.forEach(function (v) {
    try {
      v.muted = true;
      var ready = v.duration && isFinite(v.duration) && v.duration > 1;
      if (!ready) {
        try { v.load(); } catch (e) {}
        var pr = v.play(); if (pr && pr.catch) pr.catch(function () {});
      } else if (v.currentTime < v.duration - 1) {
        v.currentTime = Math.max(0, v.duration - 0.5);
        var pr2 = v.play(); if (pr2 && pr2.catch) pr2.catch(function () {});
        n++;
      }
    } catch (e) {}
  });
  return n;
})()`;

const FLIP = `(function () {
  var els = [].slice.call(document.querySelectorAll('[class*="flashcard-side-flip"], .flashcard'));
  var n = 0;
  els.forEach(function (e) {
    try {
      var r = e.getBoundingClientRect();
      if (r.width < 5) return;
      e.click();
      n++;
    } catch (err) {}
  });
  return n;
})()`;

for (let round = 0; round < MAXR; round++) {
  for (let li = 0; li < links.length; li++) {
    const f0 = await mainFrame();
    await ev(f0, `(function(){ var a=[].slice.call(document.querySelectorAll('a[href*="lessons"]')).filter(function(x){return x.getAttribute('href')===${JSON.stringify(links[li].h)};})[0]; if(a){a.scrollIntoView({block:'center'}); a.click(); return 'ok';} return 'no'; })()`);
    await sleep(2000);

    let ticked = 0, conts = 0, vids = 0, flips = 0;
    for (let pass = 0; pass < 5; pass++) {
      const f = await mainFrame();
      await ev(f, SCROLL);
      await sleep(400);
      const n = await ev(f, TICK);
      const c = await ev(f, CONT);
      const v = await ev(f, VIDEO);
      const fl = await ev(f, FLIP);
      if (typeof fl === 'number') flips += fl;
      await ev(f, TABS);
      await ev(f, PLAY);
      if (typeof n === 'number') ticked += n;
      if (typeof c === 'number') conts += c;
      if (typeof v === 'number') vids += v;
      await sleep(700);
      if (!n && !c && !v) break;
    }
  }
  const f = await mainFrame();
  const prog = await ev(f, PROGRESS);
  console.log(`--- round ${round + 1} ---`);
  try {
    const arr = JSON.parse(prog || '[]');
    arr.forEach(x => console.log(`${x.pct}  ${x.name}`));
    const done = arr.filter(x => /^Completed$/i.test((x.pct || '').trim())).length;
    console.log(`completed: ${done}/${arr.length}`);
    if (done === arr.length) break;
  } catch (e) { console.log('progress parse fail'); }
}
ws.close();
process.exit(0);