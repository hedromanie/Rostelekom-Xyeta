import { writeFileSync } from 'node:fs';

// Evaluate an expression against the CONTENT frame (document + window injected).
// Usage: node run.mjs <file-with-js-body>   (body may use `return` at top level)
const PORT = Number(process.env.CDP_PORT || 9222);
const { readFileSync } = await import('node:fs');
const bodyFile = process.argv[2];
const body = readFileSync(bodyFile, 'utf8');

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Page.enable');

const escaped = JSON.stringify(body).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r');

const script = `(function () {
  var TARGETSRC = '__TARGETSRC__';
  var target = null;
  function walk(win) {
    if (target) return;
    var d = null;
    try { d = win.document; } catch (e) { return; }
    if (d && /^https?:/.test(d.URL + '') && (d.body ? (d.body.innerText || '').length : 0) > 0) {
      if (!TARGETSRC || new RegExp(TARGETSRC, 'i').test(d.URL + '')) target = win;
    }
    for (var i = 0; i < win.frames.length; i++) { try { walk(win.frames[i]); } catch (e) {} }
  }
  walk(window);
  if (!target) return JSON.stringify({ error: 'no content frame' });
  var fn = new Function('document', 'window', BODY_TEXT);
  try {
    var v = fn(target.document, target);
    return typeof v === 'string' ? v : JSON.stringify(v, null, 1);
  } catch (e) {
    return JSON.stringify({ error: e.message + ' | ' + (e.stack || '').split('\\n').slice(0, 3).join(' '), url: String(target.document.URL).slice(-60) });
  }
})()`;
const target = process.argv[3] || '';
const scriptSrc = script
  .replace('BODY_TEXT', JSON.stringify(body))
  .replace('__TARGETSRC__', target.replace(/\\/g, '\\\\').replace(/'/g, "\\'"));

const r = await send('Runtime.evaluate', { expression: scriptSrc, returnByValue: true, awaitPromise: true, userGesture: true });
console.log(r.result?.value ?? JSON.stringify(r));
ws.close();
process.exit(0);
