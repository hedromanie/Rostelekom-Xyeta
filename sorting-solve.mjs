import { } from 'node:fs';

// Solves a Rise "sorting" activity: drags the top card of the deck into the correct pile.
// node sorting-solve.mjs
const PORT = Number(process.env.CDP_PORT || 9222);

const GOOD = ['Всегда комментирую', 'Уточню у диспетчера', 'расскажу Клиенту о всех возможных', 'Переспрошу или уточню', 'Обращаюсь к Клиенту на «Вы»'];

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
    try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; }
  }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
let frame = null;
for (const f of await framesNow()) {
  const has = await ev(f, `!!document.querySelector('.sorting, [class*="sorting"]')`);
  if (has) { frame = f; break; }
}
if (!frame) { console.log('no sorting block'); process.exit(1); }

async function pagePoint(fx, fy) {
  const r = await send('Runtime.evaluate', {
    expression: `(function(){ var x=${fx}, y=${fy}, w=window, g=0; while (w && w.parent!==w && w.frameElement && g++<10) { var fr=w.frameElement.getBoundingClientRect(); x=fr.left+x*(fr.width/(w.innerWidth||fr.width)); y=fr.top+y*(fr.height/(w.innerHeight||fr.height)); w=w.parent; } return JSON.stringify({x:x,y:y}); })()`,
    contextId: ctxCache.get(frame.id), returnByValue: true, userGesture: true,
  });
  try { return JSON.parse(r.result?.result?.value || '{}'); } catch (e) { return {}; }
}

async function drag(ax, ay, bx, by) {
  const a = await pagePoint(ax, ay), b = await pagePoint(bx, by);
  const AX = Math.round(a.x), AY = Math.round(a.y), BX = Math.round(b.x), BY = Math.round(b.y);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: AX, y: AY });
  await sleep(110);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: AX, y: AY, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(180);
  for (let i = 1; i <= 18; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(AX + (BX - AX) * i / 18), y: Math.round(AY + (BY - AY) * i / 18), button: 'left', buttons: 1 });
    await sleep(45);
  }
  await sleep(220);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: BX, y: BY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(500);
}

const INFO = `(function () {
  var deck = document.querySelector('.deck__content');
  if (!deck) return JSON.stringify({ done: true });
  var r = deck.getBoundingClientRect();
  var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  var el = document.elementFromPoint(cx, cy);
  var card = el ? el.closest('.playing-card') : null;
  var piles = [].slice.call(document.querySelectorAll('.pile')).map(function (p) {
    var pr = p.getBoundingClientRect();
    return { t: (p.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 30), x: pr.left + pr.width / 2, y: pr.top + pr.height / 2 };
  });
  var scoreEl = document.querySelector('.deck__title');
  return JSON.stringify({
    card: card ? (card.innerText || '').replace(/\\s+/g, ' ').trim() : '',
    deck: { x: cx, y: cy },
    piles: piles,
    score: scoreEl ? (scoreEl.innerText || '').replace(/\\s+/g, ' ').trim() : ''
  });
})()`;

for (let step = 0; step < 14; step++) {
  const raw = await ev(frame, INFO);
  if (!raw) { console.log('no info'); break; }
  const st = JSON.parse(raw);
  if (st.done || !st.card) { console.log('done: ' + (st.score || '')); break; }
  const isGood = GOOD.some(k => st.card.includes(k));
  const pile = isGood ? st.piles[0] : st.piles[1];
  if (!pile) { console.log('no pile'); break; }
  await drag(st.deck.x, st.deck.y, pile.x, pile.y);
  console.log(`${isGood ? 'OK ' : 'BAD'} ${st.card.slice(0, 45)} -> ${pile.t}`);
}
ws.close();
process.exit(0);