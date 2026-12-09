import { readFileSync, writeFileSync } from 'node:fs';

// Wink test runner v8: answers from a map, submits like a user, and reads the per-question
// verdict (Правильно / Неправильно) so wrong answers can be fixed in one pass.
// node wink8.mjs <questions.json> [--reload]
const PORT = Number(process.env.CDP_PORT || 9222);
const qs = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const doReload = process.argv.includes('--reload');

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
  function curSlideText() {
    var ss = [].slice.call(d.querySelectorAll('.slide')).filter(function (s) { var r = s.getBoundingClientRect(); return r.width > 50 && r.height > 50; });
    var c = ss[ss.length - 1];
    return c ? (c.textContent || '').replace(/\\s+/g, ' ') : '';
  }
  function verdict() {
    // Storyline a11y shadow buttons carry the feedback wording; visible == feedback shown
    var out = null;
    [].slice.call(d.querySelectorAll('button')).forEach(function (b) {
      var t = (b.textContent || '').trim();
      if (!/^(Правильно|Неправильно)$/.test(t)) return;
      var cs = win.getComputedStyle(b);
      if (cs.visibility === 'visible' && cs.display !== 'none' && parseFloat(cs.opacity || '1') > 0.1) out = t;
    });
    return out;
  }
  function clickNext() {
    var b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { return /^Далее$/.test((x.textContent || '').trim()); })[0];
    if (!b) return 'nobtn';
    var r = b.getBoundingClientRect();
    var ev = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: win, button: 0 };
    ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (x) { b.dispatchEvent(new MouseEvent(x, ev)); });
    return 'clicked';
  }
  function clickStart() {
    var b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { return /^Начать$/.test((x.textContent || '').trim()); })[0];
    if (!b) return 'nostart';
    var r = b.getBoundingClientRect();
    var ev = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: win, button: 0 };
    ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (x) { b.dispatchEvent(new MouseEvent(x, ev)); });
    return 'started';
  }
  function dismissOk() {
    var n = 0;
    [].slice.call(d.querySelectorAll('button')).forEach(function (b) {
      if (!/^ОК$/i.test((b.textContent || '').trim())) return;
      var r = b.getBoundingClientRect();
      var ev = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: win };
      ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (x) { b.dispatchEvent(new MouseEvent(x, ev)); });
      n++;
    });
    return n;
  }
`;
async function js(code) {
  const r = await send('Runtime.evaluate', { expression: `(function(){${PRE}${code}})()`, returnByValue: true, userGesture: true });
  return r.result?.result?.value ?? r.result?.value ?? '';
}

if (doReload) {
  const url = readFileSync(new URL('./url.txt', import.meta.url), 'utf8').trim();
  await send('Page.navigate', { url });
  await sleep(10000);
}

// reach the first question
for (let k = 0; k < 6; k++) {
  const n = await js(`return inputs().length;`);
  if (n > 0) break;
  await js(`return clickStart();`);
  await sleep(2200);
}

const log = [];
const dump = [];
for (let step = 0; step < 14; step++) {
  const state = JSON.parse(await js(`return JSON.stringify({ text: curSlideText(), n: inputs().length, opts: inputs().map(labelOf) });`));
  if (!state.n) { log.push('END: ' + state.text.slice(0, 110)); break; }

  const rule = qs.find(r => state.text.includes(r.q));
  if (!rule) { log.push('NO-RULE: ' + state.text.slice(0, 110)); break; }

  const pick = await js(`
    var want = ${JSON.stringify(rule.a)};
    var ins = inputs(), out = [];
    ins.forEach(function (i) { if (i.checked) i.click(); });
    ins.forEach(function (i) { var t = labelOf(i); want.forEach(function (w) { if (t.indexOf(w) >= 0) { ins[i] && 0; i.click(); out.push(w); } }); });
    return out.join(' + ');
  `);
  await sleep(300);
  await js(`return clickNext();`);
  await sleep(1500);

  let v = await js(`return verdict();`);
  if (!v) {
    // maybe a validation dialog appeared
    const d2 = await js(`return dismissOk();`);
    if (d2 > 0) { await sleep(700); await js(`return clickNext();`); await sleep(1500); v = await js(`return verdict();`); }
  }
  let after = await js(`return curSlideText().slice(0, 60);`);
  if (after === state.text.slice(0, 60)) {
    const layers = await js(`return JSON.stringify([].slice.call(d.querySelectorAll('.slide')).map(function (s) { var r = s.getBoundingClientRect(); var cs = win.getComputedStyle(s); return { w: Math.round(r.width), vis: cs.visibility, t: (s.textContent || '').replace(/\\s+/g, ' ').slice(0, 70) }; }).filter(function (x) { return x.w > 50; }));`);
    log.push(`   layers: ${layers}`);
    await js(`return dismissOk();`);
    await sleep(600);
    await js(`return clickNext();`);
    await sleep(1500);
    after = await js(`return curSlideText().slice(0, 60);`);
    if (after === state.text.slice(0, 60)) { log.push('   STUCK - stopping'); break; }
  }
  log.push(`Q${step + 1} [${v || '?'}] ${pick}`);
  dump.push({ n: step + 1, q: state.text, opts: state.opts, picked: pick });
}
writeFileSync(new URL('./wink-questions.json', import.meta.url), JSON.stringify(dump, null, 1), 'utf8');
console.log(log.join('\n'));
ws.close();
process.exit(0);
