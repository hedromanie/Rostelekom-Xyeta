import { readFileSync, writeFileSync } from 'node:fs';

// Runner for Storyline quizzes (radio/checkbox + "Далее" div).
// map entry: { "q": "substring of question", "a": ["substring", "=exact label", ...] }
// node storyquiz.mjs <map.json> <dump.json>
const PORT = Number(process.env.CDP_PORT || 9222);
const map = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const dumpFile = process.argv[3] || 'story-dump.json';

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
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'sq', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
let frame = null;
for (const f of await framesNow()) {
  if (await ev(f, `!!document.querySelector('.slide')`)) { frame = f; break; }
}
if (!frame) { console.log('no story frame'); process.exit(1); }

const STATE = `(function () {
  var ss = [].slice.call(document.querySelectorAll('.slide')).filter(function (s) { var r = s.getBoundingClientRect(); return r.width > 50 && r.height > 50; });
  var c = ss[ss.length - 1];
  var txt = c ? (c.textContent || '').replace(/\\s+/g, ' ') : '';
  var ins = [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
  function lab(i) {
    if (i.labels && i.labels[0]) { var t = (i.labels[0].innerText || '').replace(/\\s+/g, ' ').trim(); if (t) return t; }
    var el = i.parentElement;
    for (var k = 0; k < 4 && el; k++) { var x = (el.innerText || '').replace(/\\s+/g, ' ').trim(); if (x.length > 1) return x; el = el.parentElement; }
    return '';
  }
  return JSON.stringify({ txt: txt.slice(0, 400), n: ins.length, opts: ins.map(lab), checked: ins.map(function (i) { return i.checked; }) });
})()`;

const dump = [];
for (let step = 0; step < 20; step++) {
  const st = JSON.parse(await ev(frame, STATE) || '{}');
  if (/Ты ответил правильно|баллов|Повторить тестирование/i.test(st.txt || '')) { console.log('RESULT: ' + (st.txt || '').slice(0, 120)); break; }
  if (!st.n) {
    const started = await ev(frame, `(function () {
      var b = [].slice.call(document.querySelectorAll('div,button,span,a')).filter(function (x) {
        return /^Начать$/i.test((x.textContent || '').trim()) && x.getBoundingClientRect().width > 5;
      })[0];
      if (!b) return 'nostart';
      var r = b.getBoundingClientRect();
      var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
      ['mouseover','mousedown','mouseup','click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, e2)); });
      b.click();
      return 'started';
    })()`);
    if (started === 'started') { await sleep(2000); continue; }
    console.log('no inputs: ' + (st.txt || '').slice(0, 100));
    break;
  }

  // start screen
  if (/пройти итоговое тестирование/i.test(st.txt) && st.n === 0) { /* handled above */ }

  const rule = map.find(r => (st.txt || '').toLowerCase().includes((r.q || '').toLowerCase()));
  let picked = 'none';
  if (rule) {
    picked = await ev(frame, `(function () {
      var want = ${JSON.stringify(rule.a)};
      var ins = [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
      function lab(i) {
        if (i.labels && i.labels[0]) { var t = (i.labels[0].innerText || '').replace(/\\s+/g, ' ').trim(); if (t) return t; }
        var el = i.parentElement;
        for (var k = 0; k < 4 && el; k++) { var x = (el.innerText || '').replace(/\\s+/g, ' ').trim(); if (x.length > 1) return x; el = el.parentElement; }
        return '';
      }
      var out = [];
      ins.forEach(function (i) { if (i.checked) i.click(); });
      ins.forEach(function (i) {
        var t = lab(i);
        want.forEach(function (w) {
          var hit = (w.charAt(0) === '=') ? (t === w.slice(1)) : (t.indexOf(w) >= 0);
          if (hit) { i.click(); out.push((w.charAt(0) === '=' ? '=' : '') + t.slice(0, 30)); }
        });
      });
      return out.join(' + ') || 'no-match';
    })()`);
  }
  await sleep(2600);
  let advanced = 'nobtn';
  for (let attempt = 0; attempt < 3; attempt++) {
    advanced = await ev(frame, `(function () {
      var cands = [].slice.call(document.querySelectorAll('div,button,span,a')).filter(function (x) {
        var t = (x.textContent || '').replace(/\\s+/g, ' ').trim();
        var r = x.getBoundingClientRect();
        return /^Далее$/i.test(t) && r.width > 5 && r.height > 5;
      });
      if (!cands.length) return 'nobtn';
      cands.sort(function (a, b) { return b.getBoundingClientRect().top - a.getBoundingClientRect().top; });
      var b = cands[0];
      var r = b.getBoundingClientRect();
      var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
      ['mouseover','mousedown','mouseup','click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, e2)); });
      b.click();
      return 'next';
    })()`);
    await sleep(1800);
    const chk = JSON.parse(await ev(frame, STATE) || '{}');
    if ((chk.txt || '').slice(0, 40) !== (st.txt || '').slice(0, 40)) break;
  }
  await sleep(600);
  // dismiss validation dialog
  await ev(frame, `(function () { var b=[].slice.call(document.querySelectorAll('button')).filter(function(x){return /^ОК$/i.test((x.textContent||'').trim());})[0]; if(b) b.click(); return 'ok'; })()`);
  await sleep(300);
  console.log(`Q${step + 1} ${rule ? '' : '[no-rule] '}${picked} (${advanced})`);
  dump.push({ n: step + 1, q: (st.txt || '').slice(0, 160), opts: st.opts, picked: picked, next: advanced });
}
writeFileSync(dumpFile, JSON.stringify(dump, null, 1), 'utf8');
ws.close();
process.exit(0);