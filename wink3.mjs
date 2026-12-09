import { readFileSync } from 'node:fs';

// Wink test runner v3: pick answer -> remove .acc-blocker overlay -> real click on Далее.
// node wink3.mjs <questions.json>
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
  function unblock() {
    var n = 0;
    [].slice.call(d.querySelectorAll('.acc-blocker')).forEach(function (b) {
      var r = b.getBoundingClientRect();
      b.style.pointerEvents = 'none';
      n++;
    });
    return n;
  }
`;
async function js(code) {
  const r = await send('Runtime.evaluate', { expression: `(function(){${PRE}${code}})()`, returnByValue: true, userGesture: true });
  return r.result?.result?.value ?? r.result?.value ?? '';
}

async function nextPoint() {
  const raw = await js(`
    var b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { return /^Далее$/.test((x.textContent||'').trim()); })[0];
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
  return JSON.parse(raw || '{}');
}

async function realClick(X, Y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: X, y: Y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: X, y: Y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: X, y: Y, button: 'left', clickCount: 1 });
}

await js(`var b=[].slice.call(d.querySelectorAll('button')).filter(function(x){return /^Начать$/.test((x.textContent||'').trim());})[0]; if(b) b.click(); return 's';`);
await sleep(2500);
// confirm we actually reached the first question
for (let k = 0; k < 3; k++) {
  const n0 = await js(`return inputs().length;`);
  if (n0 > 0) break;
  await js(`var b=[].slice.call(d.querySelectorAll('button')).filter(function(x){return /^Начать$/.test((x.textContent||'').trim());})[0]; if(b) b.click(); return 's';`);
  await sleep(2000);
}

const log = [];
let prevHash = '';
for (let step = 0; step < 12; step++) {
  const text = await js(`return slideText();`);
  const n = await js(`return inputs().length;`);
  if (!n) { log.push('END ' + text.slice(0, 100)); break; }
  const rule = qs.find(r => text.includes(r.q));
  if (!rule) { log.push('NO-RULE ' + text.slice(0, 90)); break; }
  const picked = await js(`
    var want = ${JSON.stringify(rule.a)};
    var ins = inputs();
    var out = [];
    ins.forEach(function (i) { if (i.checked) i.click(); });
    ins.forEach(function (i) { var t = labelOf(i); want.forEach(function (w) { if (t.indexOf(w) >= 0) { i.click(); out.push(w); } }); });
    return out.join(' + ');
  `);
  await sleep(300);
  const unblocked = await js(`return unblock();`);
  await sleep(150);
  // synthetic mousedown/mouseup/click on the button itself (works once the blocker is gone)
  const clicked = await js(`
    var b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { return /^Далее$/.test((x.textContent||'').trim()); })[0];
    if (!b) return 'nobtn';
    var r = b.getBoundingClientRect();
    var ev = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: win, button: 0 };
    ['mousedown','mouseup','click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, ev)); });
    return 'clicked';
  `);
  await sleep(1800);
  const after = await js(`return slideText().slice(0, 40);`);
  log.push(`${step + 1}. ${picked}  [${clicked}]  -> ${after === text.slice(0, 40) ? 'STUCK' : 'ok'}`);
  if (after === text.slice(0, 40)) break;
}
console.log(log.join('\n'));
ws.close();
process.exit(0);
