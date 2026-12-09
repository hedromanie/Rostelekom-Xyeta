// Plays and finishes every video in the current lesson, then reports lesson progress.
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
let frame = null, bestLen = 0;
for (const f of await framesNow()) {
  let ctx;
  try { ctx = (await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'vf', grantUniveralAccess: true })).executionContextId; } catch (e) { continue; }
  let n = 0;
  try {
    const r = await send('Runtime.evaluate', { expression: `(document.body ? document.body.innerText.length : 0)`, contextId: ctx, returnByValue: true });
    n = r.result?.result?.value || 0;
  } catch (e) {}
  if (n > bestLen) { bestLen = n; frame = { f, ctx }; }
}
if (!frame) { console.log('no frame'); process.exit(1); }
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, contextId: frame.ctx, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return null;
  return r.result?.result?.value ?? r.result?.value ?? null;
};

const n = await ev(`(function(){ var v=[].slice.call(document.querySelectorAll('video')); v.forEach(function(x){ try{ x.muted=true; var pr=x.play(); if(pr&&pr.catch)pr.catch(function(){}); }catch(e){} }); return v.length; })()`);
console.log('videos: ' + n);
await sleep(2500);

const seeked = await ev(`(function(){ var v=[].slice.call(document.querySelectorAll('video')); var c=0; v.forEach(function(x){ try{ if(x.duration&&isFinite(x.duration)&&x.duration>1){ x.muted=true; x.currentTime=Math.max(0,x.duration-0.2); var pr=x.play(); if(pr&&pr.catch)pr.catch(function(){}); c++; } }catch(e){} }); return c; })()`);
console.log('seeked: ' + seeked);
await sleep(3000);

const prog = await ev(`(function(){ var el=document.querySelector('.lesson-progress--sidebar'); return el ? (el.getAttribute('aria-label')||'') : ''; })()`);
console.log('lesson progress: ' + prog);
ws.close();
process.exit(0);