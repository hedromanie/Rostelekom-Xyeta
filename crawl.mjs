#!/usr/bin/env node
// Crawl an Articulate Storyline course inside an iframe: read each slide, screenshot it,
// click "next"/"Продолжить", until the deck stops advancing.
// Usage: node crawl.mjs <outDir> [maxSlides] [--quiet]

import { writeFileSync, mkdirSync } from 'node:fs';

const PORT = Number(process.env.CDP_PORT || 9222);
const HTTP = `http://127.0.0.1:${PORT}`;
const [outDir, maxArg] = process.argv.slice(2);
const MAX = Number(maxArg || 80);
const quiet = process.argv.includes('--quiet');
mkdirSync(outDir, { recursive: true });

const list = await (await fetch(`${HTTP}/json/list`)).json();
const target = list.filter(t => t.type === 'page').find(t => t.url.includes('/cplayer2/')) || list.find(t => t.type === 'page');
if (!target) throw new Error('no page target');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', () => j(new Error('ws fail'))); });
let seq = 0; const pend = new Map();
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
});
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

await send('Page.enable');
const { frameTree } = await send('Page.getFrameTree');
const kids = [];
(function walk(node) { for (const c of node.childFrames || []) { kids.push(c.frame); walk(c); } })(frameTree);
const frame = kids[0];
if (!frame) throw new Error('no child frame');
let ctx = null;
async function frameCtx() {
  if (ctx) return ctx;
  ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true })).executionContextId;
  return ctx;
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, contextId: await frameCtx(), returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('js: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result?.value;
}
async function shot(file) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, Buffer.from(data, 'base64'));
}
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; } return h; }

const readState = `(() => {
  const norm = t => (t || '').replace(/\\s+/g, ' ').trim();
  const btns = [...document.querySelectorAll('button,a[role=button],[role=button],.acc-button,input[type=button]')]
    .filter(b => b.offsetParent !== null)
    .map(b => ({ t: norm(b.innerText).slice(0, 60), a: b.getAttribute('aria-label') || '', cls: String(b.className || '').slice(0, 50) }))
    .filter(b => b.t || b.a);
  return JSON.stringify({
    text: norm(document.body.innerText),
    title: norm(document.title),
    btns,
    quiz: document.querySelectorAll('.cs-quiz, .quiz, [class*=quiz]').length,
    results: /Results Slide|Результат|Ты ответил правильно/i.test(document.body.innerText),
  });
})()`;

const clickByText = t => `(() => {
  const norm = x => (x || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const t = norm(${JSON.stringify(t)});
  const cands = [...document.querySelectorAll('button,a[role=button],[role=button],.acc-button,div,span')].filter(b => b.offsetParent !== null);
  const el = cands.find(b => norm(b.innerText) === t) || cands.filter(b => norm(b.innerText).includes(t)).sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height)[0];
  if (!el) return 'NF';
  el.scrollIntoView({ block: 'center' });
  ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach(t2 => el.dispatchEvent(new MouseEvent(t2, { bubbles: true, cancelable: true })));
  el.click();
  return 'OK';
})()`;

const clickNextHotspot = `(() => {
  const cands = [...document.querySelectorAll('button,a[role=button],[role=button],.acc-button')].filter(b => b.offsetParent !== null);
  const el = cands.find(b => /^next icon/i.test(b.getAttribute('aria-label') || ''))
          || cands.find(b => /next|далее/i.test(b.getAttribute('aria-label') || ''));
  if (!el) return 'NF';
  ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach(t => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true })));
  el.click();
  return 'OK';
})()`;

// Real mouse click on the player "next" arrow (bottom-right). Reliable where
// synthetic clicks are ignored by the Storyline player.
async function clickNextArrow() {
  const geo = await ev('JSON.stringify({w: innerWidth, h: innerHeight})');
  const { w, h } = JSON.parse(geo);
  const x = Math.round(w - 52), y = Math.round(h - 212);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

const slides = [];
let lastHash = 0;
let same = 0;
let clicked = new Set();

async function unstick() {
  // Click content buttons we haven't clicked yet on this slide (gate slides like
  // "click every tariff / every hotspot to continue").
  const list = JSON.parse(await ev(`(() => {
    const skip = /^(next icon|menu icon|close|prev|previous|Закрыть|МЕНЮ)/i;
    const seen = [];
    for (const b of document.querySelectorAll('button,[role=button],.acc-button')) {
      if (b.offsetParent === null) continue;
      const t = (b.innerText || '').replace(/\\s+/g, ' ').trim();
      if (!t || skip.test(t)) continue;
      if (t === 'Продолжить' || t === 'Далее') continue;
      seen.push(t);
    }
    return JSON.stringify([...new Set(seen)]).slice(0, 4000);
  })()`)).filter(t => !clicked.has(t));
  for (const t of list.slice(0, 8)) {
    clicked.add(t);
    await ev(`(() => {
      const t = ${JSON.stringify(t)};
      const b = [...document.querySelectorAll('button,[role=button],.acc-button')].find(e => (e.innerText || '').replace(/\\s+/g, ' ').trim() === t && e.offsetParent !== null);
      if (!b) return 'NF';
      ['pointerdown','mousedown','pointerup','mouseup'].forEach(x => b.dispatchEvent(new MouseEvent(x, { bubbles: true, cancelable: true })));
      b.click();
      return 'ok';
    })()`);
    await sleep(700);
  }
  console.log(`[unstick] clicked: ${list.slice(0, 8).join(' | ')}`);
}

for (let i = 1; i <= MAX; i++) {
  await sleep(900);
  const st = JSON.parse(await ev(readState));
  const h = hash(st.text);
  const id = String(i).padStart(2, '0');
  writeFileSync(`${outDir}/slide-${id}.txt`, `# slide ${i}\n${st.text}\n\n# buttons\n${st.btns.map(b => `${b.t || b.a} [${b.a}]`).join('\n')}\n`, 'utf8');
  await shot(`${outDir}/slide-${id}.png`);
  slides.push({ n: i, text: st.text, results: st.results, btns: st.btns.map(b => b.t || b.a) });
  if (!quiet) {
    console.log(`\n--- slide ${i}${st.results ? ' [RESULTS]' : ''} ---`);
    console.log(st.text.slice(0, 700));
    console.log('[buttons] ' + st.btns.map(b => (b.t || b.a).slice(0, 30)).join(' | '));
  }
  if (st.results) { console.log('\nSTOP: results slide reached'); break; }
  if (h === lastHash) {
    same++;
    if (same >= 2) {
      await unstick();
      const st2 = JSON.parse(await ev(readState));
      if (hash(st2.text) === lastHash) {
        console.log(`\nSTOP: slide ${i} unchanged after unstick`);
        break;
      }
      lastHash = hash(st2.text);
      same = 0;
      continue;
    }
  } else { same = 0; clicked = new Set(); }
  lastHash = h;
  await clickNextArrow();
}
writeFileSync(`${outDir}/summary.json`, JSON.stringify(slides, null, 1), 'utf8');
console.log(`\nDONE ${slides.length} slides -> ${outDir}`);
ws.close();
process.exit(0);
