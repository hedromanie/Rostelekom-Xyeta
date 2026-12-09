// Clicks the visible "Далее" button of the current Storyline slide with a real mouse click.
const PORT = Number(process.env.CDP_PORT || 9222);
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
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'cn', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
let frame = null;
for (const f of await framesNow()) {
  if (await ev(f, `!!document.querySelector('.slide')`)) { frame = f; break; }
}
if (!frame) { console.log('no frame'); process.exit(1); }

const raw = await ev(frame, `(function () {
  var slides = [].slice.call(document.querySelectorAll('.slide')).filter(function (s) {
    var r = s.getBoundingClientRect(); return r.width > 50 && r.height > 50;
  });
  var cands = [];
  [].slice.call(document.querySelectorAll('button,div,span,a')).forEach(function (x) {
    var t = (x.textContent || '').replace(/\\s+/g, ' ').trim();
    if (!/^Далее$/i.test(t)) return;
    var r = x.getBoundingClientRect();
    if (r.width < 5 || r.height < 5) return;
    cands.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, tag: x.tagName });
  });
  if (!cands.length) return '';
  cands.sort(function (a, b) { return b.top - a.top; });
  var c = cands[cands.length - 1];
  var x = c.x, y = c.y, w = window, g = 0;
  while (w && w.parent !== w && w.frameElement && g++ < 10) {
    var fr = w.frameElement.getBoundingClientRect();
    x = fr.left + x * (fr.width / (w.innerWidth || fr.width));
    y = fr.top + y * (fr.height / (w.innerHeight || fr.height));
    w = w.parent;
  }
  return x + ',' + y + ',' + c.tag + ',' + cands.length;
})()`);
if (!raw) { console.log('no Далее'); process.exit(0); }
const [x, y, tag, count] = raw.split(',');
const X = Math.round(Number(x)), Y = Math.round(Number(y));
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: X, y: Y });
await sleep(90);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: X, y: Y, button: 'left', buttons: 1, clickCount: 1 });
await sleep(70);
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: X, y: Y, button: 'left', buttons: 0, clickCount: 1 });
await sleep(1300);
console.log(`clicked Далее <${tag}> @${X},${Y} (found ${count})`);
ws.close();
process.exit(0);