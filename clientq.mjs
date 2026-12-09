import { readFileSync, writeFileSync } from 'node:fs';

// Runner for the "Клиентоориентированность" test: handles quiz-match (drag pairs) and
// radio/checkbox questions inside quiz cards; logs each question and its verdict.
// node clientq.mjs <cfg.json> <dump.json>
const PORT = Number(process.env.CDP_PORT || 9222);
const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const dumpFile = process.argv[3] || 'client-dump.json';
const rules = cfg.rules || [];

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
  if (!ctx) { try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'cq', grantUniveralAccess: true })).executionContextId; ctxCache.set(frame.id, ctx); } catch (e) { return null; } }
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
if (!frame) { console.log('no quiz cards'); process.exit(1); }

const ACTIVE = `(function () {
  function activeCard() {
    var cards = [].slice.call(document.querySelectorAll('.quiz-card'));
    var vis = cards.filter(function (c) {
      var r = c.getBoundingClientRect();
      return r.top > -500 && r.top < window.innerHeight && (c.querySelector('.quiz-card__title') || {}).innerText;
    });
    return vis[vis.length - 1] || cards[cards.length - 1];
  }
  function titleOf(c) { var t = c.querySelector('.quiz-card__title'); return t ? (t.innerText || '').replace(/\\s+/g, ' ').trim() : ''; }
  function numOf(c) { var n = c.querySelector('.quiz-card__counter'); return n ? (n.innerText || '').trim() : ''; }
  function done(c) { return /quiz-card--done|quiz-card__feedback/.test(String(c.className) + (c.querySelector('.quiz-card__feedback') ? 'feedback' : '')); }
})()`;

async function state() {
  return JSON.parse(await ev(frame, `(function () {
    var cards = [].slice.call(document.querySelectorAll('.quiz-card'));
    var withTitle = cards.filter(function (c) { var t = c.querySelector('.quiz-card__title'); return t && (t.innerText || '').trim().length > 3; });
    var c = withTitle[withTitle.length - 1] || cards[cards.length - 1];
    if (!c) return JSON.stringify({ none: true });
    var t = c.querySelector('.quiz-card__title');
    var n = c.querySelector('.quiz-card__counter');
    var ins = [].slice.call(c.querySelectorAll('input[type=radio],input[type=checkbox]'));
    function lab(i) {
      if (i.labels && i.labels[0]) { var x = (i.labels[0].innerText || '').replace(/\\s+/g, ' ').trim(); if (x) return x; }
      var el = i.parentElement;
      for (var k = 0; k < 5 && el; k++) { var y = (el.innerText || '').replace(/\\s+/g, ' ').trim(); if (y.length > 1) return y; el = el.parentElement; }
      return '';
    }
    var feed = c.querySelector('.quiz-card__feedback');
    return JSON.stringify({
      num: n ? (n.innerText || '').trim() : '',
      title: t ? (t.innerText || '').replace(/\\s+/g, ' ').trim() : '',
      nIn: ins.length,
      opts: ins.map(lab),
      match: !!c.querySelector('.quiz-match'),
      cards: c.querySelectorAll('.playing-card').length,
      done: !!feed,
      verdict: feed ? ((feed.innerText || '').match(/Верно|Неверно|Частично/) || [''])[0] : ''
    });
  })()`));
}

async function pairsFor(text) {
  // draggable item -> immobile target, resolved by prefix matching from cfg.pairsByQuestion
  return cfg.pairsByQuestion && cfg.pairsByQuestion[text] ? cfg.pairsByQuestion[text] : null;
}

async function dragPair(fromFrag, toFrag) {
  async function pt(frag, sel) {
    const raw = await ev(frame, `(function () {
      var f = ${JSON.stringify('')};
      var s = ${JSON.stringify('')};
      return '';
    })()`);
    return null;
  }
  return null;
}

const log = [];
for (let step = 0; step < 24; step++) {
  const st = await state();
  if (st.none) { log.push('no card'); break; }
  if (st.done) {
    log.push(`${st.num} [${st.verdict}] ${st.title.slice(0, 60)}`);

    const nx = await ev(frame, `(function () {
      var cards = [].slice.call(document.querySelectorAll('.quiz-card'));
      var withF = cards.filter(function (c) { return c.querySelector('.quiz-card__feedback'); });
      var c = withF[withF.length - 1];
      if (!c) return 'none';
      var b = [].slice.call(c.querySelectorAll('button')).filter(function (x) { return /^ДАЛЕЕ$/i.test((x.textContent || '').trim()); })[0];
      if (!b) b = [].slice.call(document.querySelectorAll('button')).filter(function (x) { return /^ДАЛЕЕ$/i.test((x.textContent || '').trim()); })[0];
      if (!b) return 'none';
      b.scrollIntoView({ block: 'center' });
      var r = b.getBoundingClientRect();
      var e2 = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, button: 0 };
      ['mouseover','mousedown','mouseup','click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, e2)); });
      b.click();
      return 'next';
    })()`);
    await sleep(1200);
    if (nx === 'none') break;
    continue;
  }
  log.push(`${st.num} ${st.title.slice(0, 70)} | in=${st.nIn} match=${st.match} cards=${st.cards}`);
  break;
}
writeFileSync(dumpFile, JSON.stringify(log, null, 1), 'utf8');
console.log(log.join('\n'));
ws.close();
process.exit(0);