import { readFileSync } from 'node:fs';

// Pick the answers the user specifies on the CURRENT slide, then press Далее.
// node answer.mjs "frag1|frag2|frag3"
const PORT = Number(process.env.CDP_PORT || 9222);
const frags = (process.argv[2] || '').split('|').filter(Boolean);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

const finder = `
  var win = null;
  (function walk(w) { try { if (w.document && /story\\.html/.test(w.document.URL)) { win = w; return; } } catch (e) {}
    for (var i = 0; i < w.frames.length; i++) { try { walk(w.frames[i]); } catch (e) {} } })(window);
  if (!win) return 'no-frame';
  var d = win.document;
  function labelOf(i) {
    var el = i.parentElement;
    for (var k = 0; k < 6 && el; k++) { var x = (el.textContent || '').replace(/\\s+/g, ' ').trim(); if (x.length > 2) return x; el = el.parentElement; }
    return '';
  }
`;

async function js(code) {
  const r = await send('Runtime.evaluate', { expression: `(function(){${finder}${code}})()`, returnByValue: true, userGesture: true });
  return r.result?.result?.value ?? r.result?.value ?? '';
}

const picked = await js(`
  var ins = [].slice.call(d.querySelectorAll('input[type=radio],input[type=checkbox]'));
  var want = ${JSON.stringify(frags)};
  var out = [];
  for (var i = 0; i < ins.length; i++) {
    if (ins[i].checked) ins[i].click();
  }
  for (var i = 0; i < ins.length; i++) {
    var t = labelOf(ins[i]);
    for (var k = 0; k < want.length; k++) if (t.indexOf(want[k]) >= 0) { ins[i].click(); out.push(t.slice(0, 45)); }
  }
  return out.join(' || ');
`);
await sleep(300);
const advance = await js(`
  var b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { return /^Далее$/.test((x.textContent||'').trim()); })[0];
  if (!b) return 'none';
  var w = win;
  var r = b.getBoundingClientRect();
  var evn = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: w };
  ['mouseover','mousedown','mouseup','click'].forEach(function (x) { b.dispatchEvent(new MouseEvent(x, evn)); });
  if (b.onclick) { try { b.onclick(evn); } catch (e) {} }
  b.click();
  return 'next@' + Math.round(r.left) + ',' + Math.round(r.top);
`);
await sleep(1600);
const next = await js(`
  var ins = [].slice.call(d.querySelectorAll('input[type=radio],input[type=checkbox]'));
  var ps = [].slice.call(d.querySelectorAll('p,div')).filter(function (e) { return e.children.length === 0 && (e.textContent||'').trim().length > 20; });
  var q = ps.length ? (ps[0].textContent||'').trim() : '';
  var opts = ins.map(function (i) { return labelOf(i).slice(0, 60); });
  return JSON.stringify({ q: q.slice(0, 160), n: ins.length, opts: opts });
`);
console.log('picked:', picked);
console.log('advance:', advance);
console.log('next:', next);
ws.close();
process.exit(0);
