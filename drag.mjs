// Drag inside the Storyline frame: node drag.mjs <sx> <sy> <tx> <ty>
const PORT = Number(process.env.CDP_PORT || 9222);
const [sx, sy, tx, ty] = process.argv.slice(2).map(Number);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

const expr = `(function () {
  var found = null;
  (function walk(w) {
    try { if (w.document && /story\\.html/.test(w.document.URL)) { found = w; return; } } catch (e) {}
    for (var i = 0; i < w.frames.length; i++) { try { walk(w.frames[i]); } catch (e) {} }
  })(window);
  if (!found) return JSON.stringify({ error: 'nf' });
  function map(x, y) {
    var w = found, g = 0;
    while (w && w !== window && w.frameElement && g++ < 10) {
      var r = w.frameElement.getBoundingClientRect();
      x = r.left + x * (r.width / (w.innerWidth || r.width));
      y = r.top + y * (r.height / (w.innerHeight || r.height));
      w = w.parent;
    }
    return { x: x, y: y };
  }
  var a = map(${sx}, ${sy}), b = map(${tx}, ${ty});
  return JSON.stringify({ ax: a.x, ay: a.y, bx: b.x, by: b.y });
})()`;
const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, userGesture: true });
const g = JSON.parse(r.result?.result?.value || '{}');
if (g.error) { console.log('frame not found'); process.exit(1); }
const AX = Math.round(g.ax / 2), AY = Math.round(g.ay / 2);
const BX = Math.round(g.bx / 2), BY = Math.round(g.by / 2);

await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: AX, y: AY });
await sleep(120);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: AX, y: AY, button: 'left', clickCount: 1 });
await sleep(150);
for (let i = 1; i <= 12; i++) {
  const x = Math.round(AX + (BX - AX) * i / 12);
  const y = Math.round(AY + (BY - AY) * i / 12);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
  await sleep(60);
}
await sleep(200);
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: BX, y: BY, button: 'left', clickCount: 1 });
await sleep(500);
console.log(`dragged (${AX},${AY}) -> (${BX},${BY})`);
ws.close();
process.exit(0);