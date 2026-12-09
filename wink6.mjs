import { readFileSync } from 'node:fs';

// Wink runner v6: choose answers in DOM, submit with a REAL mouse press on the button.
// node wink6.mjs <questions.json>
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

async function pressButton(re) {
  const raw = await js(`
    var re = new RegExp('^' + ${JSON.stringify(re)} + '$');
    var b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { return re.test((x.textContent || '').trim()); })[0];
    if (!b) return JSON.stringify({error:'nobtn'});
    var r = b.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2, guard = 0, w = win;
    while (w && w !== window && w.frameElement && guard++ < 10) {
      var fr = w.frameElement.getBoundingClientRect();
      x = fr.left + x * (fr.width / (w.innerWidth || fr.width));
      y = fr.top + y * (fr.height / (w.innerHeight || fr.height));
      w = w.parent;
    }
    return JSON.stringify({x: x, y: y});
  `);
  const geo = JSON.parse(raw || '{}');
  if (geo.error) return geo.error;
  const X = Math.round(geo.x / 2), Y = Math.round(geo.y / 2);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: X, y: Y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: X, y: Y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: X, y: Y, button: 'left', clickCount: 1 });
  return `press@${X},${Y}`;
}

// start screen
for (let k = 0; k < 4; k++) {
  const n = await js(`return inputs().length;`);
  if (n > 0) break;
  await pressButton('Начать');
  await sleep(2500);
}

const log = [];
for (let step = 0; step < 12; step++) {
  const text = await js(`return slideText();`);
  const n = await js(`return inputs().length;`);
  if (!n) { log.push('END ' + text.slice(0, 100)); break; }
  const rule = qs.find(r => text.includes(r.q));
  if (!rule) { log.push('NO-RULE ' + text.slice(0, 100)); break; }
  const picked = await js(`
    var want = ${JSON.stringify(rule.a)};
    var ins = inputs();
    var out = [];
    ins.forEach(function (i) { if (i.checked) i.click(); });
    ins.forEach(function (i) { var t = labelOf(i); want.forEach(function (w) { if (t.indexOf(w) >= 0) { i.click(); out.push(w); } }); });
    return out.join(' + ');
  `);
  await sleep(350);
  // the modal overlay sits above the slide and swallows clicks: let clicks through
  await js(`[].slice.call(d.querySelectorAll('.layer-modal-bg, .acc-blocker')).forEach(function (e) { e.style.pointerEvents = 'none'; }); return 'u';`);
  const pressed = await pressButton('Далее');
  await sleep(1700);
  const after = await js(`return slideText().slice(0, 45);`);
  log.push(`${step + 1}. ${picked} [${pressed}] -> ${after === text.slice(0, 45) ? 'STUCK' : 'ok'}`);
  if (after === text.slice(0, 45)) break;
}
console.log(log.join('\n'));
ws.close();
process.exit(0);
