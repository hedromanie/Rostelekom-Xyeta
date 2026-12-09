import { writeFileSync } from 'node:fs';

const PORT = Number(process.env.CDP_PORT || 9222);
const expr = process.argv[2] || 'document.body.innerText.slice(0,200)';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Page.enable');

const wrapped = JSON.stringify(expr);
const safe = wrapped.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r');

const script = `(function () {
  var OUT = [];
  var FOUND = null;
  function walk(win, path) {
    var d = null;
    try { d = win.document; } catch (e) { OUT.push(path + ': ERR'); return; }
    if (!d || !d.body) { OUT.push(path + ': no body'); return; }
    OUT.push(path + ': len=' + (d.body.innerText || '').length);
    if (FOUND === null) {
      try {
        var fn = new Function('document', 'window', 'return (' + '${safe}' + ')');
        var v = fn(d, win);
        if (v !== undefined && v !== null && v !== '') { FOUND = path + ' => ' + (typeof v === 'string' ? v : JSON.stringify(v)); }
      } catch (e) { OUT.push(path + ': EXPR ERR ' + e.message); }
    }
    for (var i = 0; i < win.frames.length; i++) { try { walk(win.frames[i], path + '.' + i); } catch (e) {} }
  }
  walk(window, 'top');
  return JSON.stringify({ found: FOUND, frames: OUT }, null, 1);
})()`;

const r = await send('Runtime.evaluate', { expression: script, returnByValue: true, awaitPromise: true, userGesture: true });
if (r.result && r.result.exceptionDetails) console.log('EXC', JSON.stringify(r.result.exceptionDetails));
const val = r.result?.value ?? JSON.stringify(r);
console.log(val);
ws.close();
process.exit(0);
