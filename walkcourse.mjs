import { writeFileSync } from 'node:fs';

// Walk every lesson of the open Rise course through CDP frame contexts (SCORM frames are
// sandboxed, so the top window cannot reach them): open each lesson, scroll it, and press
// every interactive "Продолжить" button in the embedded blocks.
// node walkcourse.mjs [report.json]
const PORT = Number(process.env.CDP_PORT || 9222);
const report = [];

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
    } catch (e) { return '__noframe__'; }
  }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return '__err__' + (r.exceptionDetails.text || '');
    return r.result?.result?.value ?? r.result?.value ?? '';
  } catch (e) {
    ctxCache.delete(frame.id);
    return '__err__' + e.message;
  }
}

let frames = await framesNow();
let shell = null;
for (const f of frames) {
  const n = await ev(f, `document.querySelectorAll('a[href*="lessons"]').length`);
  if (typeof n === 'number' && n > 0) { shell = f; break; }
}
if (!shell) {
  console.log('no lesson links found. frames:');
  for (const f of frames) {
    const len = await ev(f, `(document.body ? document.body.innerText.length : -1)`);
    console.log(` - ${(f.url || '').slice(-60)} len=${len}`);
  }
  process.exit(1);
}

const linksRaw = await ev(shell, `JSON.stringify([].slice.call(document.querySelectorAll('a[href*="lessons"]')).map(function (a) { return { t: (a.innerText || '').replace(/\\s+/g, ' ').trim(), h: a.getAttribute('href') }; }))`);
const links = JSON.parse(linksRaw || '[]');
console.log(`lessons: ${links.length}`);

const SCROLL = `(function () {
  var sc = document.scrollingElement || document.documentElement;
  var max = sc.scrollHeight || 0;
  for (var y = 0; y < max; y += 450) { sc.scrollTop = y; }
  sc.scrollTop = max;
  return max;
})()`;

const CLICK = `(function () {
  var bs = [].slice.call(document.querySelectorAll('button')).filter(function (b) {
    if ((b.textContent || '').replace(/\\s+/g, ' ').trim() !== 'Продолжить') return false;
    var r = b.getBoundingClientRect();
    return r.width > 5 && r.height > 5;
  });
  var n = 0;
  for (var k = 0; k < bs.length && k < 15; k++) {
    var b = bs[k], r = b.getBoundingClientRect();
    var ev2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
    ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (x) { b.dispatchEvent(new MouseEvent(x, ev2)); });
    n++;
  }
  return n;
})()`;

for (let li = 0; li < links.length; li++) {
  const l = links[li];
  const navigated = await ev(shell, `(function () {
    var a = [].slice.call(document.querySelectorAll('a[href*="lessons"]')).filter(function (x) { return x.getAttribute('href') === ${JSON.stringify(l.h)}; })[0];
    if (!a) return 'no-nav';
    a.scrollIntoView({ block: 'center' });
    a.click();
    return 'nav';
  })()`);
  await sleep(2400);

  let clicks = 0;
  for (let round = 0; round < 5; round++) {
    frames = await framesNow();
    let perRound = 0;
    for (const f of frames) {
      await ev(f, SCROLL);
    }
    await sleep(450);
    for (const f of frames) {
      const n = await ev(f, CLICK);
      if (typeof n === 'number') perRound += n;
    }
    clicks += perRound;
    if (!perRound) break;
    await sleep(350);
  }

  let pct = null;
  frames = await framesNow();
  for (const f of frames) {
    const v = await ev(f, `(function(){ var m = (document.body ? document.body.innerText : '').match(/(\\d+)\\s*%\\s*ЗАВЕРШЕН/i); return m ? Number(m[1]) : null; })()`);
    if (typeof v === 'number') { pct = v; break; }
  }

  report.push({ lesson: l.t, href: l.h, clicks, pct });
  console.log(`${li + 1}/${links.length} ${l.t.slice(0, 44)} — кликов: ${clicks}, прогресс: ${pct}%`);
}

if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 1), 'utf8');
ws.close();
process.exit(0);