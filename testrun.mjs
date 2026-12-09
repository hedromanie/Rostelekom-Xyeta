import { readFileSync, writeFileSync } from 'node:fs';

// Universal runner for Storyline quizzes inside Rise lessons (radio/checkbox + ordering).
// Map entry: { "q": "substring", "a": ["frag", ...] }  or  { "q": "...", "order": ["frag1","frag2",...] }
// node testrun.mjs <map.json> <dump.json> [--reload]
const PORT = Number(process.env.CDP_PORT || 9222);
const mapFile = process.argv[2];
const dumpFile = process.argv[3] || 'test-dump.json';
const doReload = process.argv.includes('--reload');
const map = mapFile && mapFile !== '-' ? JSON.parse(readFileSync(mapFile, 'utf8')) : [];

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
  if (!ctx) {
    try {
      ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true })).executionContextId;
      ctxCache.set(frame.id, ctx);
    } catch (e) { return null; }
  }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
async function quizFrame() {
  for (const f of await framesNow()) {
    if (!/story\.html/.test(f.url || '')) continue;
    const ok = await ev(f, `document.querySelectorAll('.slide').length > 0`);
    if (ok) return f;
  }
  return null;
}

if (doReload) {
  const url = readFileSync(new URL('./url.txt', import.meta.url), 'utf8').trim();
  await send('Page.navigate', { url });
  await sleep(11000);
}

// start screen
for (let k = 0; k < 5; k++) {
  const f = await quizFrame();
  if (!f) { await sleep(1500); continue; }
  const n = await ev(f, `document.querySelectorAll('input[type=radio],input[type=checkbox]').length`);
  if (n > 0) break;
  await ev(f, `(function () {
    var b = [].slice.call(document.querySelectorAll('button')).filter(function (x) { return /^Начать$/.test((x.textContent || '').trim()); })[0];
    if (!b) return 'no';
    var r = b.getBoundingClientRect();
    var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window };
    ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, e2)); });
    return 'ok';
  })()`);
  await sleep(2000);
}

const STATE = `(function () {
  function curSlide() {
    var ss = [].slice.call(document.querySelectorAll('.slide')).filter(function (s) { var r = s.getBoundingClientRect(); return r.width > 50 && r.height > 50; });
    return ss[ss.length - 1];
  }
  var c = curSlide();
  var d = document;
  function labelOf(i) {
    var el = i.parentElement;
    for (var k = 0; k < 6 && el; k++) { var x = (el.textContent || '').replace(/\\s+/g, ' ').trim(); if (x.length > 2) return x; el = el.parentElement; }
    return '';
  }
  var ins = [].slice.call(d.querySelectorAll('input[type=radio],input[type=checkbox]'));
  var shapes = [].slice.call(d.querySelectorAll('.slide-object-vectorshape')).filter(function (e) {
    var r = e.getBoundingClientRect(); return r.width > 30 && r.height > 20;
  }).map(function (e) { var r = e.getBoundingClientRect(); return { t: (e.textContent || '').replace(/\\s+/g, ' ').trim(), r: [r.left, r.top, r.width, r.height] }; });
  var slots = {};
  ['Первое','Второе','Третье','Четвертое','Пятое'].forEach(function (lb) {
    var h = [].slice.call(d.querySelectorAll('*')).filter(function (e) { return e.children.length === 0 && (e.textContent || '').trim() === lb; })[0];
    if (h) { var r = h.getBoundingClientRect(); slots[lb] = [r.left, r.top, r.width, r.height]; }
  });
  return JSON.stringify({
    text: c ? (c.textContent || '').replace(/\\s+/g, ' ') : '',
    opts: ins.map(labelOf),
    checked: ins.map(function (i) { return i.checked; }),
    shapes: shapes,
    slots: slots
  });
})()`;

async function pagePoint(frame, fx, fy) {
  const r = await send('Runtime.evaluate', {
    expression: `(function () { var x = ${fx}, y = ${fy}; var w = window; var g = 0; while (w && w.parent !== w && w.frameElement && g++ < 10) { var fr = w.frameElement.getBoundingClientRect(); x = fr.left + x * (fr.width / (w.innerWidth || fr.width)); y = fr.top + y * (fr.height / (w.innerHeight || fr.height)); w = w.parent; } return JSON.stringify({x:x,y:y}); })()`,
    contextId: ctxCache.get(frame.id), returnByValue: true, userGesture: true,
  });
  try { return JSON.parse(r.result?.result?.value || '{}'); } catch (e) { return {}; }
}

async function drag(frame, fx, fy, tx, ty) {
  const a = await pagePoint(frame, fx, fy);
  const b = await pagePoint(frame, tx, ty);
  if (!a.x || !b.x) return false;
  const AX = Math.round(a.x), AY = Math.round(a.y), BX = Math.round(b.x), BY = Math.round(b.y);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: AX, y: AY });
  await sleep(90);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: AX, y: AY, button: 'left', clickCount: 1 });
  await sleep(160);
  for (let i = 1; i <= 14; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(AX + (BX - AX) * i / 14), y: Math.round(AY + (BY - AY) * i / 14), button: 'left', buttons: 1 });
    await sleep(50);
  }
  await sleep(160);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: BX, y: BY, button: 'left', clickCount: 1 });
  await sleep(450);
  return true;
}

const CLICK_NEXT = `(function () {
  var b = [].slice.call(document.querySelectorAll('button')).filter(function (x) { return /^Далее$/.test((x.textContent || '').trim()); })[0];
  if (!b) return 'nobtn';
  var r = b.getBoundingClientRect();
  var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
  ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, e2)); });
  return 'ok';
})()`;
const OK = `(function () {
  var n = 0;
  [].slice.call(document.querySelectorAll('button')).forEach(function (b) {
    if (!/^ОК$/i.test((b.textContent || '').trim())) return;
    var r = b.getBoundingClientRect();
    var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window };
    ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, e2)); });
    n++;
  });
  return n;
})()`;

const SLOTS = ['Первое', 'Второе', 'Третье', 'Четвертое', 'Пятое'];
const dump = [];
const log = [];

for (let step = 0; step < 26; step++) {
  const f = await quizFrame();
  if (!f) { log.push('no quiz frame'); break; }
  let st;
  try { st = JSON.parse(await ev(f, STATE) || '{}'); } catch (e) { log.push('state err'); break; }
  const text = st.text || '';
  if (/из\s*\d+\s*вопрос/i.test(text) && !st.opts.length) { log.push('RESULT: ' + text.slice(0, 120)); break; }
  if (!st.opts.length && !Object.keys(st.slots || {}).length) { log.push('END: ' + text.slice(0, 120)); break; }

  const rule = map.find(r => text.includes(r.q));
  let action = '';

  if (rule && rule.order) {
    for (let i = 0; i < rule.order.length; i++) {
      const st2 = JSON.parse(await ev(f, STATE) || '{}');
      const slot = st2.slots[SLOTS[i]];
      const frag = rule.order[i].toLowerCase();
      const shape = (st2.shapes || []).find(s => (s.t || '').toLowerCase().includes(frag));
      if (!slot || !shape) { action += `[miss ${SLOTS[i]}]`; continue; }
      await drag(f, shape.r[0] + shape.r[2] / 2, shape.r[1] + shape.r[3] / 2, slot[0] + slot[2] / 2, slot[1] + slot[3] / 2);
    }
    action = 'ordered';
  } else if (rule) {
    action = await ev(f, `(function () {
      var want = ${JSON.stringify(rule.a)};
      var ins = [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
      function labelOf(i) { var el = i.parentElement; for (var k = 0; k < 6 && el; k++) { var x = (el.textContent || '').replace(/\\s+/g, ' ').trim(); if (x.length > 2) return x; el = el.parentElement; } return ''; }
      var out = [];
      ins.forEach(function (i) { if (i.checked) i.click(); });
      ins.forEach(function (i) { var t = labelOf(i); want.forEach(function (w) { if (t.indexOf(w) >= 0) { i.click(); out.push(w); } }); });
      return out.join(' + ');
    })()`);
  } else if (st.opts.length) {
    action = await ev(f, `(function () {
      var ins = [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
      ins.forEach(function (i) { if (i.checked) i.click(); });
      if (ins[0]) ins[0].click();
      return 'DEFAULT';
    })()`);
  }

  await sleep(300);
  await ev(f, CLICK_NEXT);
  await sleep(1500);

  let after = '';
  const f2 = await quizFrame();
  if (f2) { try { after = JSON.parse(await ev(f2, STATE) || '{}').text || ''; } catch (e) {} }
  if (after.slice(0, 60) === text.slice(0, 60)) {
    await ev(f2, OK);
    await sleep(600);
    await ev(f2, CLICK_NEXT);
    await sleep(1500);
    const f3 = await quizFrame();
    if (f3) { try { after = JSON.parse(await ev(f3, STATE) || '{}').text || ''; } catch (e) {} }
    if (after.slice(0, 60) === text.slice(0, 60)) { log.push('STUCK at Q' + (step + 1)); break; }
  }
  dump.push({ n: step + 1, q: text, opts: st.opts, action });
  log.push(`Q${step + 1} ${rule ? '' : '[no-rule] '}${action}`);
}

writeFileSync(new URL('./' + dumpFile, import.meta.url), JSON.stringify(dump, null, 1), 'utf8');
console.log(log.join('\n'));
ws.close();
process.exit(0);