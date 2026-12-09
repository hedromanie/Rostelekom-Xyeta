import { readFileSync, writeFileSync } from 'node:fs';

// Runs a whole quiz unattended. Answers come from map.json ({q, a[]}); the run stops
// when the results slide appears. Each iteration is 3 CDP evaluations: pick, next, read.
const PORT = Number(process.env.CDP_PORT || 9222);
const mapFile = process.argv[2];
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

const PRELUDE = `
  var win = null;
  (function walk(w) { try { if (w.document && /story\\.html/.test(w.document.URL)) { win = w; return; } } catch (e) {}
    for (var i = 0; i < w.frames.length; i++) { try { walk(w.frames[i]); } catch (e) {} } })(window);
  if (!win) return 'no-frame';
  var d = win.document;
  var ss = [].slice.call(d.querySelectorAll('.slide')).filter(function (s) { var r = s.getBoundingClientRect(); return r.width > 50 && r.height > 50; });
  var cur = ss[ss.length - 1];
  var body = cur ? (cur.textContent || '') : '';
  var ins = cur ? [].slice.call(cur.querySelectorAll('input[type=radio],input[type=checkbox]')) : [];
`;

async function evalJS(code) {
  const r = await send('Runtime.evaluate', { expression: `(function(){${PRELUDE}${code}})()`, returnByValue: true, userGesture: true });
  return r.result?.result?.value ?? r.result?.value ?? '';
}

const START = `
  var b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { return /^Начать$/.test((x.textContent || '').trim()); })[0];
  if (b) { b.click(); return 'started'; }
  return 'no-start';
`;

const RESULT = `
  var m = body.match(/(\\d+)\\s*из\\s*(\\d+)/);
  if (m && ins.length === 0) return 'RESULT ' + m[1] + '/' + m[2];
  if (ins.length) return 'quiz';
  return 'other';
`;

const PICK = (rule) => `
  var rule = ${JSON.stringify(rule)};
  if (!ins.length) return 'no-options';
  var picked = [];
  for (var i = 0; i < ins.length; i++) {
    var li = ins[i].closest('li') || ins[i].closest('div');
    var t = ((li ? li.textContent : '') || '').replace(/\\s+/g, ' ').trim();
    for (var k = 0; k < rule.a.length; k++) {
      if (t.indexOf(rule.a[k]) >= 0) { ins[i].click(); picked.push(rule.a[k]); }
    }
  }
  return 'picked:' + picked.join('|');
`;

const NEXT = `
  var bs = [].slice.call(cur ? cur.querySelectorAll('button') : []);
  var b = bs.filter(function (x) { return /^Далее$/.test((x.textContent || '').trim()); })[0];
  if (!b) b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { var r = x.getBoundingClientRect(); return r.width > 20 && /^Далее$/.test((x.textContent || '').trim()); })[0];
  if (!b) return 'no-next';
  b.click();
  return 'next';
`;

let started = await evalJS(START);
console.log(started);

for (let step = 0; step < 40; step++) {
  await sleep(1200);
  const st = await evalJS(RESULT);
  if (st.startsWith('RESULT')) { console.log(st); break; }
  const q = await evalJS(`return body.slice(0, 300);`);
  const rule = map.find(r => q.includes(r.q));
  if (!rule) { console.log('NO-RULE:', q.slice(0, 100)); break; }
  const picked = await evalJS(PICK(rule));
  await sleep(300);
  const nx = await evalJS(NEXT);
  console.log(`${picked} -> ${nx}`);
}
ws.close();
process.exit(0);
