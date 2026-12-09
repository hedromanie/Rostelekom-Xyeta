import { writeFileSync } from 'node:fs';

// Real mouse click at coordinates INSIDE the given iframe (by URL substring).
// node fclick2.mjs <urlSubstr> <x> <y>
const PORT = Number(process.env.CDP_PORT || 9222);
const [sub, xs, ys] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Page.enable');

const script = `(function () {
  var found = null;
  function walk(win) {
    if (found) return;
    var d = null;
    try { d = win.document; } catch (e) { return; }
    if (d && new RegExp(${JSON.stringify(sub)}, 'i').test(d.URL + '')) { found = win; return; }
    for (var i = 0; i < win.frames.length; i++) { try { walk(win.frames[i]); } catch (e) {} }
  }
  walk(window);
  if (!found) return JSON.stringify({ error: 'frame not found' });
  var f = found.frameElement;
  if (!f) return JSON.stringify({ error: 'no frameElement (top frame?)' });
  var r = f.getBoundingClientRect();
  var sx = r.width / (found.innerWidth || r.width);
  var sy = r.height / (found.innerHeight || r.height);
  return JSON.stringify({ x: r.left + ${Number(xs)} * sx, y: r.top + ${Number(ys)} * sy, scale: sx });
})()`;
const r = await send('Runtime.evaluate', { expression: script, returnByValue: true, userGesture: true });
const info = JSON.parse(r.result.value ?? '{}');
if (info.error) { console.log(info.error); process.exit(1); }
const x = Math.round(info.x), y = Math.round(info.y);
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
console.log(`clicked page@(${x},${y}) iframe@(${xs},${ys}) scale=${info.scale}`);
ws.close();
process.exit(0);
