#!/usr/bin/env node
// Auto-answer an Articulate Rise / Storyline quiz using a JSON answer map.
// node answerquiz.mjs <answers.json> [--dry]
// Map format: [ { "q": "substring of question (lowercase ok)", "a": ["substring of option", ...] }, ... ]

import { readFileSync } from 'node:fs';

const PORT = Number(process.env.CDP_PORT || 9222);
const mapFile = process.argv[2];
const dry = process.argv.includes('--dry');
const map = JSON.parse(readFileSync(mapFile, 'utf8'));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.filter(t => t.type === 'page').find(t => t.url.includes('/cplayer2/')) || list.find(t => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', () => j(new Error('ws'))); });
let seq = 0; const pend = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } });
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

async function framesNow() {
  const { frameTree } = await send('Page.getFrameTree');
  const fs = []; (function walk(n) { for (const c of n.childFrames || []) { fs.push(c.frame); walk(c); } })(frameTree);
  return fs;
}
let frame = (await framesNow()).find(f => /scormcontent\/index\.html/.test(f.url || '') || /story\.html/.test(f.url || ''));
if (!frame) throw new Error('quiz frame not found');
let ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true })).executionContextId;
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
}
const norm = s => (s || '').replace(/\s+/g, ' ').trim();

for (let step = 1; step <= 25; step++) {
  const st = JSON.parse(await ev(`(() => {
    const opts = [...document.querySelectorAll('input[type=radio],input[type=checkbox]')].map(i => ({
      label: (i.labels && i.labels[0] ? i.labels[0].innerText : '').replace(/\\s+/g, ' ').trim(),
      type: i.type, checked: i.checked,
    }));
    const btns = [...document.querySelectorAll('button,a[role=button]')].filter(b => b.offsetParent !== null)
      .map(b => (b.innerText || '').replace(/\\s+/g, ' ').trim()).filter(Boolean);
    return JSON.stringify({ text: document.body.innerText.replace(/\\s+/g, ' ').trim(), opts, btns,
      title: (document.querySelector('.lesson__content') || document.body).innerText.replace(/\\s+/g, ' ').trim().slice(0, 300) });
  })()`));

  if (/Results Slide|Вы ответили правильно на|Ты верно ответил на|Поздравляем|К сожалению/.test(st.text)) {
    const m = st.text.match(/(\d+)\s*из\s*(\d+)/);
    console.log('RESULT: ' + (m ? `${m[1]} из ${m[2]}` : st.text.slice(0, 200)));
    break;
  }
  if (!st.opts.length) {
    // no question inputs: maybe intro screen with "Начать"/"Далее"
    const startBtn = st.btns.find(b => ['Начать', 'Далее', 'Продолжить', 'Повторить тестирование'].includes(b));
    if (startBtn && !dry) { await ev(`(() => { const b=[...document.querySelectorAll('button,a[role=button]')].find(x=>(x.innerText||'').replace(/\\s+/g,' ').trim()===${JSON.stringify(startBtn)}); if(b) b.click(); })()`); console.log(`clicked: ${startBtn}`); await sleep(1800); continue; }
    console.log('no inputs, no start button. text: ' + st.text.slice(0, 300));
    break;
  }

  // split question text: options repeat in body text; take the part before first option label
  const qtRaw = st.title || st.text;
  const firstLabel = st.opts[0].label;
  const idx = qtRaw.indexOf(firstLabel);
  const questionText = (idx > 0 ? qtRaw.slice(0, idx) : qtRaw).toLowerCase();

  const rule = map.find(r => questionText.includes(r.q.toLowerCase()) || qtRaw.toLowerCase().includes(r.q.toLowerCase()));
  if (!rule) { console.log('NO RULE for: ' + questionText.slice(0, 160)); break; }
  const want = rule.a.map(a => a.toLowerCase());
  console.log(`Q: ${questionText.slice(0, 110)} -> ${rule.a.join(' + ')}`);

  for (const w of want) {
    const hit = st.opts.find(o => o.label.toLowerCase().includes(w));
    if (!hit) { console.log('  !! option not found: ' + w); continue; }
    if (!dry) {
      await ev(`(() => {
        const w = ${JSON.stringify(w)};
        const i = [...document.querySelectorAll('input[type=radio],input[type=checkbox]')]
          .find(x => x.labels && x.labels[0] && x.labels[0].innerText.replace(/\\s+/g, ' ').trim().toLowerCase().includes(w));
        if (i) i.click();
      })()`);
      await sleep(350);
    }
  }
  const nextBtn = st.btns.find(b => ['Далее', 'Отправить', 'Отправить ответы', 'Продолжить'].includes(b));
  if (!nextBtn) { console.log('  no next button'); break; }
  if (!dry) {
    await ev(`(() => { const b=[...document.querySelectorAll('button,a[role=button]')].find(x=>(x.innerText||'').replace(/\\s+/g,' ').trim()===${JSON.stringify(nextBtn)}); if(b) b.click(); })()`);
    await sleep(1500);
  } else { await sleep(100); }
  // refresh frame/context in case it re-created
  const f2 = (await framesNow()).find(f => /scormcontent\/index\.html/.test(f.url || '') || /story\.html/.test(f.url || ''));
  if (f2 && f2.id !== frame.id) {
    frame = f2;
    ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true })).executionContextId;
  }
}
ws.close();
process.exit(0);
