import { readFileSync } from 'node:fs';

// Runs a Rise quiz end-to-end: answers each question (radio/checkbox or matching/ordering),
// submits it, records the per-question verdict, and prints a summary.
// node risequiz.mjs <map.json>
const PORT = Number(process.env.CDP_PORT || 9222);
const map = JSON.parse(readFileSync(process.argv[2], 'utf8'));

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
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'rq', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { ctxCache.delete(frame.id); return null; }
}
let frame = null;
for (const f of await framesNow()) {
  if (await ev(f, `document.querySelectorAll('.quiz-card').length > 0`)) { frame = f; break; }
}
if (!frame) { console.log('no quiz'); process.exit(1); }

const ACT = `
  function activeCard() {
    var cards = [].slice.call(document.querySelectorAll('.quiz-card'));
    if (!cards.length) return null;
    var act = null, best = 1e9;
    cards.forEach(function (c) {
      var r = c.getBoundingClientRect();
      if (r.top > -400 && r.top < window.innerHeight && (c.innerText || '').trim().length > 20) { var d = Math.abs(r.top); if (d < best) { best = d; act = c; } }
    });
    return act || cards[cards.length - 1];
  }
  function lab(i) {
    if (i.labels && i.labels[0]) { var t = (i.labels[0].innerText || '').replace(/\\s+/g, ' ').trim(); if (t) return t; }
    var el = i.parentElement;
    for (var k = 0; k < 4 && el; k++) { var x = (el.innerText || '').replace(/\\s+/g, ' ').trim(); if (x.length > 1) return x; el = el.parentElement; }
    return '';
  }
  function fire(el) {
    var r = el.getBoundingClientRect();
    var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
    ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (x) { el.dispatchEvent(new MouseEvent(x, e2)); });
  }
`;
async function js(code) {
  return await ev(frame, `(function(){${ACT}${code}})()`);
}

async function pagePointIn(expr) {
  const r = await send('Runtime.evaluate', {
    expression: `(function(){${ACT} var el = ${expr}; if (!el) return ''; var r = el.getBoundingClientRect(); var x = r.left + r.width/2, y = r.top + r.height/2, w = window, g = 0; while (w && w.parent !== w && w.frameElement && g++ < 10) { var fr = w.frameElement.getBoundingClientRect(); x = fr.left + x * (fr.width/(w.innerWidth||fr.width)); y = fr.top + y * (fr.height/(w.innerHeight||fr.height)); w = w.parent; } return x + ',' + y; })()`,
    contextId: ctxCache.get(frame.id), returnByValue: true, userGesture: true,
  });
  return r.result?.result?.value || '';
}
async function realClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x, y: y });
  await sleep(70);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(60);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(400);
}

const summary = [];
for (let step = 0; step < 20; step++) {
  const st = JSON.parse(await js(`
    var c = activeCard();
    if (!c) return JSON.stringify({ none: true });
    var num = c.querySelector('.quiz-card__counter');
    var title = c.querySelector('.quiz-card__title');
    var ins = [].slice.call(c.querySelectorAll('input[type=radio],input[type=checkbox]'));
    var matching = !!c.querySelector('.matching-interaction-col');
    return JSON.stringify({
      counter: num ? (num.innerText || '').trim() : '',
      title: title ? (title.innerText || '').replace(/\\s+/g, ' ').trim() : '',
      n: ins.length, matching: matching,
      done: /quiz-card--done/.test(String(c.className)),
      tail: (c.innerText || '').replace(/\\s+/g, ' ').trim().slice(-40)
    });
  `) || '{}');
  if (st.none) { summary.push('no active card — finished?'); break; }
  if (st.done) {
    const nx = await js(`var c=activeCard(); var b=[].slice.call(c.querySelectorAll('button')).filter(function(x){return ['Дальше','Далее','Завершить'].indexOf((x.textContent||'').trim())>=0;})[0]; if(b){ b.click(); fire(b); return 'next'; } return 'none';`);
    await sleep(1600);
    if (nx === 'none') break;
    continue;
  }

  const rule = map.find(r => (st.title || '').toLowerCase().includes((r.q || '').toLowerCase()));
  if (!rule) { summary.push(`${st.counter} NO-RULE: ${st.title.slice(0, 60)}`); break; }

  if (st.matching && rule.order) {
    for (let i = 0; i < rule.order.length; i++) {
      const frag = JSON.stringify(rule.order[i].toLowerCase());
      const slot = JSON.stringify(String(i + 1));
      const a = await pagePointIn(`[].slice.call(document.querySelectorAll('.matching-interaction-col')[0].querySelectorAll('.matching-interaction-item')).filter(function(it){return (it.innerText||'').toLowerCase().indexOf(${frag})>=0;})[0]`);
      if (a) { const [ax, ay] = a.split(','); await realClick(Math.round(Number(ax)), Math.round(Number(ay))); }
      const b = await pagePointIn(`[].slice.call(document.querySelectorAll('.matching-interaction-col')[1].querySelectorAll('.matching-interaction-item')).filter(function(it){var c=it.querySelector('.matching-interaction-piece-content'); return c && (c.innerText||'').trim()===${slot};})[0]`);
      if (b) { const [bx, by] = b.split(','); await realClick(Math.round(Number(bx)), Math.round(Number(by))); }
    }
  } else if (st.n) {
    await js(`
      var c = activeCard(); var want = ${JSON.stringify(rule.a || [])};
      var ins = [].slice.call(c.querySelectorAll('input[type=radio],input[type=checkbox]'));
      ins.forEach(function (i) { if (i.checked) i.click(); });
      ins.forEach(function (i) { var t = lab(i); want.forEach(function (w) { if (t.indexOf(w) >= 0) i.click(); }); });
      return 'ok';
    `);
    await sleep(250);
  }

  await js(`var c=activeCard(); var b=[].slice.call(c.querySelectorAll('button')).filter(function(x){return (x.textContent||'').trim()==='Ответить';})[0]; if(b){ b.click(); fire(b); return 'submitted'; } return 'no-submit';`);
  await sleep(1600);
  const verdict = await js(`
    var c = activeCard();
    var t = c ? (c.innerText || '').replace(/\\s+/g, ' ') : '';
    var m = t.match(/(Верно|Неверно|Частично верно)/);
    return m ? m[1] : '?';
  `);
  summary.push(`${st.counter} [${verdict}] ${st.title.slice(0, 55)}`);
  console.log(summary[summary.length - 1]);
}
console.log('---- summary ----');
console.log(summary.join('\n'));
ws.close();
process.exit(0);