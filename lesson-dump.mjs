import { writeFileSync } from 'node:fs';

// Opens a lesson by title, scrolls it fully (to mount lazy blocks) and saves its text.
// node lesson-dump.mjs "<lesson title>" <outFile>
const PORT = Number(process.env.CDP_PORT || 9222);
const title = (process.argv[2] || '').toLowerCase();
const outFile = process.argv[3] || 'lesson.txt';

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
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'ld', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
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

// navigate by clicking the sidebar link
let nav = 'not found';
for (const f of await framesNow()) {
  const r = await ev(f, `(function(){ var a=[].slice.call(document.querySelectorAll('a[href*="lessons"]')).filter(function(x){return (x.innerText||'').toLowerCase().indexOf(${JSON.stringify(title)})>=0;})[0]; if(!a) return ''; a.scrollIntoView({block:'center'}); a.click(); return 'ok'; })()`);
  if (r === 'ok') { nav = 'clicked'; break; }
}
await sleep(2500);

const frame = await contentFrame();
if (!frame) { console.log('no content frame'); process.exit(1); }

for (let i = 0; i < 25; i++) {
  await ev(frame, `(function () {
    var sc = document.scrollingElement || document.documentElement;
    var max = sc.scrollHeight || 0;
    sc.scrollTop = Math.min(max, (${i} + 1) * (max / 25));
    return sc.scrollTop;
  })()`);
  await sleep(260);
}
await sleep(1200);
const txt = await ev(frame, `(function(){ return document.body ? document.body.innerText.replace(/\\n{2,}/g,'\\n') : ''; })()`);
writeFileSync(outFile, txt || '', 'utf8');
console.log('nav: ' + nav + ', chars: ' + (txt ? txt.length : 0) + ' -> ' + outFile);
ws.close();
process.exit(0);