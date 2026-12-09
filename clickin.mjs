import { writeFileSync } from 'node:fs';

// node clickin.mjs <urlSubstr> <x> <y>
const PORT = Number(process.env.CDP_PORT || 9222);
const sub = process.argv[2];
const fx = Number(process.argv[3]);
const fy = Number(process.argv[4]);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Page.enable');

const parts = [
  '(function(){',
  '  var SUB = ' + JSON.stringify(sub) + ';',
  '  var found = null;',
  '  function walk(win){ if (found) return; var d=null; try { d = win.document; } catch(e){ return; }',
  '    if (d && (d.URL + "").indexOf(SUB) >= 0) { found = win; return; }',
  '    for (var i = 0; i < win.frames.length; i++) { try { walk(win.frames[i]); } catch(e){} } }',
  '  walk(window);',
  '  if (!found) return JSON.stringify({error:"nf"});',
  '  var x = ' + fx + ', y = ' + fy + ', guard = 0, win = found;',
  '  while (win && win !== window && win.frameElement && guard++ < 10) {',
  '    var r = win.frameElement.getBoundingClientRect();',
  '    var sx = r.width / (win.innerWidth || r.width);',
  '    var sy = r.height / (win.innerHeight || r.height);',
  '    x = r.left + x * sx; y = r.top + y * sy; win = win.parent;',
  '  }',
  '  return JSON.stringify({x:x, y:y, depth:guard});',
  '})()',
].join('\n');

const r = await send('Runtime.evaluate', { expression: parts, returnByValue: true, userGesture: true });
const raw = r.result?.result?.value ?? r.result?.value;
console.log('RAW:', JSON.stringify(r));
const geo = JSON.parse(raw || '{}');
if (geo.error) { console.log('frame not found:', sub); process.exit(1); }
const X = Math.round(geo.x / 2), Y = Math.round(geo.y / 2);
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: X, y: Y });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: X, y: Y, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: X, y: Y, button: 'left', clickCount: 1 });
console.log('clicked @(' + X + ',' + Y + ') from frame (' + fx + ',' + fy + ') depth ' + geo.depth);
ws.close();
process.exit(0);


