import { writeFileSync } from 'node:fs';

// Slides through a click-through course, saving each slide's text.
// node slidewalk.mjs <outFile> [maxSlides]
const PORT = Number(process.env.CDP_PORT || 9222);
const outFile = process.argv[2] || 'slides.txt';
const MAX = Number(process.argv[3] || 200);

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
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'sl', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
async function contentFrame() {
  let best = null, bestLen = 0;
  for (const f of await framesNow()) {
    const n = await ev(f, `(document.body ? document.body.innerText.length : 0)`);
    if (typeof n === 'number' && n > bestLen) { bestLen = n; best = f; }
  }
  return best;
}

const TEXT = `(function(){ return document.body ? document.body.innerText.replace(/\\n{2,}/g,'\\n').trim() : ''; })()`;
const CLICK = `(function () {
  var names = ['Продолжить','Далее','Дальше','Начать','Начать курс','Завершить','Завершить курс'];
  function clickable(b) { var r = b.getBoundingClientRect(); return r.width > 5 && r.height > 5; }
  var bs = [].slice.call(document.querySelectorAll('button,a[role="button"],[role="button"]')).filter(function (b) {
    var t = (b.textContent || '').replace(/\\s+/g, ' ').trim();
    return names.indexOf(t) >= 0 && clickable(b);
  });
  if (!bs.length) {
    // fallback: a long-titled button (next lesson link)
    bs = [].slice.call(document.querySelectorAll('button')).filter(function (b) {
      var t = (b.textContent || '').replace(/\\s+/g, ' ').trim();
      return t.length > 10 && clickable(b);
    });
  }
  if (!bs.length) return 'none';
  var b = bs[bs.length - 1], r = b.getBoundingClientRect();
  var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
  ['mouseover','mousedown','mouseup','click'].forEach(function (x) { b.dispatchEvent(new MouseEvent(x, e2)); });
  b.click();
  return (b.textContent || '').trim().slice(0, 40);
})()`;
const INPUTS = `(function(){ return document.querySelectorAll('input[type=radio],input[type=checkbox]').length; })()`;
const SEEK = `(function () {
  var v = [].slice.call(document.querySelectorAll('video'));
  var n = 0;
  v.forEach(function (x) {
    try {
      x.muted = true;
      var pr = x.play(); if (pr && pr.catch) pr.catch(function () {});
      if (x.duration && isFinite(x.duration) && x.duration > 1) {
        if (x.currentTime < x.duration - 1) { x.currentTime = Math.max(0, x.duration - 0.2); n++; }
      }
    } catch (e) {}
  });
  return n;
})()`;

const slides = [];
let last = '';
for (let i = 0; i < MAX; i++) {
  const f = await contentFrame();
  if (!f) break;
  await ev(f, SEEK);
  await sleep(900);
  const txt = await ev(f, TEXT) || '';
  const nIn = await ev(f, INPUTS);
  if (nIn > 0) { slides.push(`===== TEST at step ${i + 1} (inputs: ${nIn}) =====\n${txt}`); console.log('TEST found at step ' + (i + 1) + ', inputs ' + nIn); break; }
  if (txt && txt !== last) {
    slides.push(`===== slide ${slides.length + 1} (inputs: ${nIn}) =====\n${txt}`);
    last = txt;
  }
  const res = await ev(f, CLICK);
  if (res === 'none' || res === null) { console.log('no more buttons at slide ' + (slides.length + 1)); break; }
  await sleep(1200);
}
writeFileSync(outFile, slides.join('\n\n'), 'utf8');
console.log('slides: ' + slides.length + ' -> ' + outFile);
ws.close();
process.exit(0);