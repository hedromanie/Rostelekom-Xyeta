import { readFileSync, writeFileSync } from 'node:fs';

// Runs a whole quiz unattended in ONE process:
//  - reload the player URL if --reload
//  - click "Начать"
//  - answer each question by matching option fragments from map JSON
//  - print the final score
// Usage: node runquiz.mjs <map.json> [--reload]
const PORT = Number(process.env.CDP_PORT || 9222);
const mapFile = process.argv[2];
const doReload = process.argv.includes('--reload');
const map = JSON.parse(readFileSync(mapFile, 'utf8'));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

const HELPERS = `
  var win = null;
  (function walk(w) { try { if (w.document && /story\\.html/.test(w.document.URL)) { win = w; return; } } catch (e) {}
    for (var i = 0; i < w.frames.length; i++) { try { walk(w.frames[i]); } catch (e) {} } })(window);
  if (!win) return 'no-frame';
  var d = win.document;
  function curSlide() {
    var ss = [].slice.call(d.querySelectorAll('.slide')).filter(function (s) { var r = s.getBoundingClientRect(); return r.width > 50 && r.height > 50; });
    return ss[ss.length - 1];
  }
  function curInputs() { var c = curSlide(); return c ? [].slice.call(c.querySelectorAll('input[type=radio],input[type=checkbox]')) : []; }
  function labelOf(i) { var li = i.closest('li') || i.closest('div'); return ((li ? li.textContent : '') || '').replace(/\\s+/g, ' ').trim(); }
`;

async function js(code) {
  const r = await send('Runtime.evaluate', { expression: `(function(){${HELPERS}${code}})()`, returnByValue: true, userGesture: true });
  return r.result?.result?.value ?? r.result?.value ?? '';
}

if (doReload) {
  const url = readFileSync(new URL('./url.txt', import.meta.url), 'utf8').trim();
  await send('Page.navigate', { url });
  await sleep(9000);
}

// start
for (let i = 0; i < 3; i++) {
  const started = await js(`
    var b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { return /^Начать$/.test((x.textContent||'').trim()); })[0];
    if (b) { b.click(); return 'start'; }
    return 'already';
  `);
  if (started === 'start') break;
  await sleep(1000);
}
await sleep(1500);

for (let step = 0; step < 20; step++) {
  const body = await js(`var c = curSlide(); return c ? (c.textContent||'').replace(/\\s+/g,' ').slice(0, 400) : '';`);
  const n = await js(`
    var s = curSlide();
    if (s && /(\\d+)\\s*из\\s*(\\d+)/.test(s.textContent||'') && !curInputs().length) return -1;
    return curInputs().length;
  `);
  if (n === -1) { console.log('RESULT:', body.slice(0, 120)); break; }
  if (!n) {
    const dismissed = await js(`
      var fixed = 0;
      [].slice.call(d.querySelectorAll('button,div')).forEach(function (b) {
        var t = (b.textContent || '').trim();
        if (/^ОК$/i.test(t) && b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().width < 300) { b.click(); fixed++; }
      });
      return fixed;
    `);
    console.log('popups:', dismissed);
    await sleep(800);
    continue;
  }
  const rule = map.find(r => body.includes(r.q));
  if (!rule) { console.log('NO-RULE:', body.slice(0, 120)); break; }
  const picked = await js(`
    var rule = ${JSON.stringify(rule)};
    var ins = curInputs();
    var out = [];
    for (var i = 0; i < ins.length; i++) {
      var t = labelOf(ins[i]);
      for (var k = 0; k < rule.a.length; k++) { if (t.indexOf(rule.a[k]) >= 0) { ins[i].click(); out.push(rule.a[k]); } }
    }
    return out.join('|');
  `);
  await sleep(300);
  await js(`
    var c = curSlide();
    var b = [].slice.call((c || d).querySelectorAll('button')).filter(function (x) { return /^Далее$/.test((x.textContent||'').trim()); })[0];
    if (b) b.click();
    return 'n';
  `);
  await sleep(1400);
  console.log(`${step + 1}. ${picked}`);
}
ws.close();
process.exit(0);
