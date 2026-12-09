import { readFileSync } from 'node:fs';

// Wink/Storyline runner: pick answer fragments on the current slide, then advance the
// slide through the player API (GetPlayer().TriggerNextSlide), which the DOM button ignores.
// node winkrun.mjs <questions.json>
// questions.json: [{ "q": "substring", "a": ["fragment", ...] }, ...]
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
  function labelOf(i) {
    var el = i.parentElement;
    for (var k = 0; k < 6 && el; k++) { var x = (el.textContent || '').replace(/\\s+/g, ' ').trim(); if (x.length > 2) return x; el = el.parentElement; }
    return '';
  }
  function inputs() { return [].slice.call(d.querySelectorAll('input[type=radio],input[type=checkbox]')); }
  function slideText() {
    var ss = [].slice.call(d.querySelectorAll('.slide')).filter(function (s) { var r = s.getBoundingClientRect(); return r.width > 50 && r.height > 50; });
    var c = ss[ss.length - 1];
    return c ? (c.textContent || '').replace(/\\s+/g, ' ') : '';
  }
  function advance() {
    if (!win.GetPlayer) return 'no-api';
    try { win.GetPlayer().TriggerNextSlide(); return 'api-next'; } catch (e) { return 'err:' + e.message; }
  }
`;
async function js(code) {
  const r = await send('Runtime.evaluate', { expression: `(function(){${PRE}${code}})()`, returnByValue: true, userGesture: true });
  return r.result?.result?.value ?? r.result?.value ?? '';
}

// click start
await js(`var b=[].slice.call(d.querySelectorAll('button')).filter(function(x){return /^Начать$/.test((x.textContent||'').trim());})[0]; if(b) b.click(); return 's';`);
await sleep(1800);

const log = [];
for (let step = 0; step < 12; step++) {
  const text = await js(`return slideText();`);
  const n = await js(`return inputs().length;`);
  if (!n) { log.push('END ' + text.slice(0, 80)); break; }
  const rule = qs.find(r => text.includes(r.q));
  if (!rule) { log.push('NO-RULE ' + text.slice(0, 80)); break; }
  const picked = await js(`
    var want = ${JSON.stringify(rule.a)};
    var ins = inputs();
    var out = [];
    ins.forEach(function (i) { if (i.checked) i.click(); });
    ins.forEach(function (i) { var t = labelOf(i); want.forEach(function (w) { if (t.indexOf(w) >= 0) { i.click(); out.push(w); } }); });
    return out.join(' + ');
  `);
  await sleep(250);
  const adv = await js(`return advance();`);
  await sleep(1500);
  log.push(`${step + 1}. ${picked}  [${adv}]`);
}
console.log(log.join('\n'));
ws.close();
process.exit(0);
