// Press every visible "Продолжить" / "Далее" inside the open Rise lesson until none remain,
// scrolling the lesson as it goes. Reports the tail of the lesson text.
// node advance.mjs [maxClicks]
const PORT = Number(process.env.CDP_PORT || 9222);
const MAX = Number(process.argv[2] || 40);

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

const SCROLL = `(function () {
  var sc = document.scrollingElement || document.documentElement;
  var max = sc.scrollHeight || 0;
  for (var y = 0; y < max; y += 450) { sc.scrollTop = y; }
  sc.scrollTop = max;
  return max;
})()`;

const CLICK = `(function () {
  var bs = [].slice.call(document.querySelectorAll('button')).filter(function (b) {
    var t = (b.textContent || '').replace(/\\s+/g, ' ').trim();
    if (t !== 'Продолжить' && t !== 'Далее') return false;
    var r = b.getBoundingClientRect();
    return r.width > 5 && r.height > 5;
  });
  if (!bs.length) return 0;
  var b = bs[0], r = b.getBoundingClientRect();
  var ev2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
  ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (x) { b.dispatchEvent(new MouseEvent(x, ev2)); });
  return 1;
})()`;

let total = 0;
for (let i = 0; i < MAX; i++) {
  const frames = await framesNow();
  for (const f of frames) await ev(f, SCROLL);
  await sleep(300);
  let n = 0;
  for (const f of frames) {
    const c = await ev(f, CLICK);
    if (typeof c === 'number') n += c;
  }
  total += n;
  if (!n) break;
  await sleep(450);
}
console.log('clicks:', total);

const frames = await framesNow();
for (const f of frames) {
  const txt = await ev(f, `(function(){ var t = document.body ? document.body.innerText : ''; return t ? t.replace(/\\s+/g,' ').slice(-260) : null; })()`);
  if (txt && txt.length > 60) console.log(`[${(f.url || '').slice(-30)}] ...${txt}`);
}
ws.close();
process.exit(0);