import { readFileSync } from 'node:fs';

// Wink runner v5: answers come from the map; submission uses the player's own API
// (SetVar on the pick target + TriggerNextSlide), falling back to the creativity button.
// node wink5.mjs <questions.json>
const PORT = Number(process.env.CDP_PORT || 9222);
const qs = JSON.parse(readFileSync(process.argv[2], 'utf8'));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

const PRE = `
  var win = null;
  (function walk(w) { try { if (w.document && /story\\.html/.test(w.document.URL)) { win = w; return; } } catch (e) {}
    for (var i = 0; i < w.frames.length; i++) { try { walk(w.frames[i]); } catch (e) {} } })(window);
  if (!win) return 'no-frame';
  var d = win.document;
  function inputs() { return [].slice.call(d.querySelectorAll('input[type=radio],input[type=checkbox]')); }
  function labelOf(i) {
    var el = i.parentElement;
    for (var k = 0; k < 6 && el; k++) { var x = (el.textContent || '').replace(/\\s+/g, ' ').trim(); if (x.length > 2) return x; el = el.parentElement; }
    return '';
  }
  function slideText() {
    var ss = [].slice.call(d.querySelectorAll('.slide')).filter(function (s) { var r = s.getBoundingClientRect(); return r.width > 50 && r.height > 50; });
    var c = ss[ss.length - 1];
    return c ? (c.textContent || '').replace(/\\s+/g, ' ') : '';
  }
`;
async function js(code) {
  const r = await send('Runtime.evaluate', { expression: `(function(){${PRE}${code}})()`, returnByValue: true, userGesture: true });
  return r.result?.result?.value ?? r.result?.value ?? '';
}

// start: click Начать, then verify quiz inputs appear
for (let k = 0; k < 5; k++) {
  const n = await js(`return inputs().length;`);
  if (n > 0) break;
  await js(`var b=[].slice.call(d.querySelectorAll('button')).filter(function(x){return /^Начать$/.test((x.textContent||'').trim());})[0]; if (b) b.click(); return 's';`);
  await sleep(1800);
}

// probe: does the player expose a settable answer variable?
const probe = await js(`
  var p = win.GetPlayer ? win.GetPlayer() : null;
  if (!p) return 'no-player';
  var names = [];
  var s = p.GetCourseStateData ? p.GetCourseStateData() : '';
  return JSON.stringify({ hasSetVar: !!p.SetVar, keys: Object.keys(p), stateHead: String(s).slice(0, 120) });
`);
console.log('probe:', probe);
ws.close();
process.exit(0);
