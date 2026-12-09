import { readFileSync, writeFileSync } from 'node:fs';

// Runner for the "Тест" player (slide-based course, single-choice questions).
// node aiq.mjs <map.json|-> <dump.json>
const PORT = Number(process.env.CDP_PORT || 9222);
const mapArg = process.argv[2];
const dumpFile = process.argv[3] || 'ai-dump.json';
const map = mapArg && mapArg !== '-' ? JSON.parse(readFileSync(mapArg, 'utf8')) : [];

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m.error ? { __error: m.error } : m.result); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

async function framesNow() {
  const { frameTree } = await send('Page.getFrameTree');
  const fs = [];
  (function walk(n) { fs.push(n.frame); for (const c of n.childFrames || []) walk(c); })(frameTree);
  return fs;
}
const ctxCache = new Map();
async function ev(frame, expr) {
  let ctx = ctxCache.get(frame.id);
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'ai', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
async function contentFrame() {
  let best = null, bestLen = 0;
  for (const f of await framesNow()) {
    const n = await ev(f, `(document.body ? document.body.innerText.length : 0)`);
    if (typeof n === 'number' && n > bestLen) { bestLen = n; best = f; }
  }
  return best;
}

const dump = [];
for (let step = 0; step < 30; step++) {
  const f = await contentFrame();
  if (!f) { console.log('no frame'); break; }
  const st = JSON.parse(await ev(f, `(function () {
    var ins = [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
    function lab(i) {
      if (i.labels && i.labels[0]) { var t = (i.labels[0].innerText || '').replace(/\\s+/g, ' ').trim(); if (t) return t; }
      var el = i.parentElement;
      for (var k = 0; k < 5 && el; k++) { var x = (el.innerText || '').replace(/\\s+/g, ' ').trim(); if (x.length > 1) return x; el = el.parentElement; }
      return '';
    }
    var txt = document.body ? document.body.innerText.replace(/\\n{2,}/g, '\\n').trim() : '';
    return JSON.stringify({ n: ins.length, opts: ins.map(lab), text: txt.slice(0, 400), tail: txt.slice(-160) });
  })()`) || '{}');

  if (!st.n) { console.log('END: ' + (st.text || '').slice(0, 120)); break; }
  const qt = (st.text || '').split('\n').filter(function (x) { return x.trim(); });
  const question = qt[1] || qt[0] || '';
  const rule = map.find(r => (question || '').toLowerCase().includes((r.q || '').toLowerCase()));

  const picked = await ev(f, `(function () {
    var ins = [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
    function lab(i) {
      if (i.labels && i.labels[0]) { var t = (i.labels[0].innerText || '').replace(/\\s+/g, ' ').trim(); if (t) return t; }
      var el = i.parentElement;
      for (var k = 0; k < 5 && el; k++) { var x = (el.innerText || '').replace(/\\s+/g, ' ').trim(); if (x.length > 1) return x; el = el.parentElement; }
      return '';
    }
    var want = ${JSON.stringify(rule ? rule.a : [])};
    var res = [];
    ins.forEach(function (i) { if (i.checked) i.click(); });
    if (want.length) {
      ins.forEach(function (i) { var t = lab(i); want.forEach(function (w) { if (t.indexOf(w) >= 0) { i.click(); res.push(w); } }); });
    } else {
      if (ins[0]) { ins[0].click(); res.push('[default] ' + lab(ins[0]).slice(0, 30)); }
    }
    return res.join(' + ');
  })()`);

  await sleep(300);
  await ev(f, `(function () {
    var b = [].slice.call(document.querySelectorAll('button')).filter(function (x) { return /^Принять ответ$/i.test((x.textContent || '').trim()); })[0];
    if (!b) b = [].slice.call(document.querySelectorAll('button')).filter(function (x) { return /^(Далее|Продолжить|Дальше)$/i.test((x.textContent || '').trim()); })[0];
    if (!b) return 'nobtn';
    b.scrollIntoView({ block: 'center' });
    var r = b.getBoundingClientRect();
    var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
    ['mouseover','mousedown','mouseup','click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, e2)); });
    b.click();
    return 'ok';
  })()`);
  await sleep(1500);

  const fb = await ev(f, `(function(){ var t = document.body ? document.body.innerText : ''; if (/Неправильно/.test(t)) return 'WRONG'; if (/Правильно/.test(t)) return 'OK'; return '?'; })()`);
  console.log(`Q${step + 1} [${fb}] ${rule ? '' : '[no-rule] '}${picked}  :: ${question.slice(0, 60)}`);
  dump.push({ n: step + 1, q: question, opts: st.opts, picked: picked, verdict: fb });
}
writeFileSync(dumpFile, JSON.stringify(dump, null, 1), 'utf8');
const f2 = await contentFrame();
if (f2) {
  const fin = await ev(f2, `(document.body ? document.body.innerText.replace(/\\n{2,}/g,'\\n').slice(-300) : '')`);
  console.log('--- tail ---');
  console.log(fin);
}
ws.close();
process.exit(0);