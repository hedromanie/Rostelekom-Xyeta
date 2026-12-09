// Try keyboard-based card placement: focus card, Enter, focus pile, Enter.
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
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
let frame = null;
for (const f of await framesNow()) {
  if (await ev(f, `!!document.querySelector('.deck__content')`)) { frame = f; break; }
}
if (!frame) { console.log('no deck'); process.exit(1); }

const info = JSON.parse(await ev(frame, `(function(){
  var deck = document.querySelector('.deck__content');
  var r = deck.getBoundingClientRect();
  var el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  var card = el ? el.closest('.playing-card') : null;
  var piles = [].slice.call(document.querySelectorAll('.pile__wrap')).map(function (p) { var pr = p.getBoundingClientRect(); return { x: pr.left + pr.width / 2, y: pr.top + pr.height / 2, t: (p.innerText||'').replace(/\\s+/g,' ').slice(0,20) }; });
  return JSON.stringify({ card: card ? (card.innerText||'').replace(/\\s+/g,' ').slice(0,40) : '', piles: piles });
})()`) || '{}');
console.log('card:', info.card);
console.log('piles:', JSON.stringify(info.piles));

// focus the card
await ev(frame, `(function(){ var deck=document.querySelector('.deck__content'); var r=deck.getBoundingClientRect(); var el=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); var c=el?el.closest('.playing-card'):null; var f=c?c.querySelector('[tabindex],button,a'):null; (f||c).focus(); return 'focused'; })()`);
await sleep(300);
async function key(k, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}
await key('Enter', 'Enter', 13);
await sleep(600);
await ev(frame, `(function(){ var p=document.querySelectorAll('.pile__wrap')[1]; p.setAttribute('tabindex','0'); p.focus(); return 'p'; })()`);
await sleep(300);
await key('Enter', 'Enter', 13);
await sleep(900);
const score = await ev(frame, `(function(){ var s=document.querySelector('.deck__title'); return s?(s.innerText||'').replace(/\\s+/g,' ').trim():''; })()`);
console.log('score after keyboard:', score);
ws.close();
process.exit(0);