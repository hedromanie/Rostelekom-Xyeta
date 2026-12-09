import { readFileSync } from 'node:fs';

// Drags items onto targets inside the active quiz card.
// node dragpairs.mjs <cfg.json>   cfg = { "pairs": [ {"from": "text", "to": "text"}, ... ] }
const PORT = Number(process.env.CDP_PORT || 9222);
const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'));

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
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dp', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
let frame = null;
for (const f of await framesNow()) {
  if (await ev(f, `document.querySelectorAll('.quiz-card').length > 0`)) { frame = f; break; }
}
if (!frame) { console.log('no quiz card'); process.exit(1); }

async function pointFor(frag, needDraggable) {
  const raw = await ev(frame, `(function () {
    var f = ${JSON.stringify(frag.toLowerCase())};
    var sel = ${needDraggable ? "'.quiz-match__item-wrapper.draggable, .quiz-match__item--draggable'" : "'.quiz-match__item--immobile, .droppable'"};
    var els = [].slice.call(document.querySelectorAll(sel)).filter(function (e) {
      return (e.innerText || '').toLowerCase().indexOf(f) >= 0 && e.getBoundingClientRect().width > 10;
    });
    if (!els.length) return '';
    var e = els[0];
    var r = e.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2, w = window, g = 0;
    while (w && w.parent !== w && w.frameElement && g++ < 10) {
      var fr = w.frameElement.getBoundingClientRect();
      x = fr.left + x * (fr.width / (w.innerWidth || fr.width));
      y = fr.top + y * (fr.height / (w.innerHeight || fr.height));
      w = w.parent;
    }
    return x + ',' + y + ',' + (e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 30);
  })()`);
  if (!raw) return null;
  const [x, y, label] = raw.split(',');
  return { x: Math.round(Number(x)), y: Math.round(Number(y)), label };
}

async function drag(a, b) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
  await sleep(110);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(200);
  for (let i = 1; i <= 16; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(a.x + (b.x - a.x) * i / 16), y: Math.round(a.y + (b.y - a.y) * i / 16), button: 'left', buttons: 1 });
    await sleep(50);
  }
  await sleep(200);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(600);
}

for (const pair of cfg.pairs) {
  const a = await pointFor(pair.from, true);
  const b = await pointFor(pair.to, false);
  if (!a || !b) { console.log(`miss: ${pair.from} -> ${pair.to} (${!!a}/${!!b})`); continue; }
  await drag(a, b);
  console.log(`dragged: ${a.label} -> ${b.label}`);
}
const after = await ev(frame, `(function(){ var c=document.querySelector('.quiz-card--active'); return c ? (c.innerText||'').replace(/\\s+/g,' ').slice(0,400) : ''; })()`);
console.log('after: ' + after);
ws.close();
process.exit(0);