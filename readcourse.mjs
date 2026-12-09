#!/usr/bin/env node
// Read every lesson of an Articulate Rise course by walking the sidebar hash routes.
// node readcourse.mjs <outDir> [maxLessons]

import { writeFileSync, mkdirSync } from 'node:fs';

const PORT = Number(process.env.CDP_PORT || 9222);
const outDir = process.argv[2] || 'rise-text';
const MAX = Number(process.argv[3] || 100);
mkdirSync(outDir, { recursive: true });

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.filter(t => t.type === 'page').find(t => t.url.includes('/cplayer2/')) || list.find(t => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', () => j(new Error('ws'))); });
let seq = 0; const pend = new Map();
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
});
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

await send('Page.enable');

async function framesNow() {
  const { frameTree } = await send('Page.getFrameTree');
  const fs = []; (function walk(n) { for (const c of n.childFrames || []) { fs.push(c.frame); walk(c); } })(frameTree);
  return fs;
}
const isCourse = f => /scormcontent\/index\.html/.test(f.url || '');
const ctxCache = new Map();
async function ev(frame, expr) {
  let ctx = ctxCache.get(frame.id);
  if (!ctx) {
    ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true })).executionContextId;
    ctxCache.set(frame.id, ctx);
  }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  } catch (e) { ctxCache.delete(frame.id); throw e; }
}

const fs0 = await framesNow();
const course0 = fs0.find(isCourse);
if (!course0) throw new Error('course frame not found; frames: ' + fs0.map(f => f.url).join(', '));

const links = JSON.parse(await ev(course0, `(() => JSON.stringify([...document.querySelectorAll('a[href^="#/lessons/"]')].map(a => ({
  title: (a.innerText || '').replace(/\\s+/g, ' ').trim(),
  href: a.getAttribute('href'),
}))))()`));
console.log(`found ${links.length} lessons`);

const readExpr = `(() => {
  const el = document.querySelector('.lesson__content');
  const t = (el ? el.innerText : document.body.innerText).replace(/\\s+/g, ' ').trim();
  return t + ' ||| ' + (document.title || '');
})()`;

let i = 0;
for (const l of links.slice(0, MAX)) {
  i++;
  const id = String(i).padStart(2, '0');
  let fs = await framesNow();
  const course = fs.find(isCourse) || course0;
  try {
    const nav = await ev(course, `(() => {
      const href = ${JSON.stringify(l.href)};
      const a = [...document.querySelectorAll('a[href^="#/lessons/"]')].find(x => x.getAttribute('href') === href);
      if (a) { a.click(); return 'link'; }
      location.hash = href; return 'hash';
    })()`);
    if (nav !== 'link') console.log(`${id} nav via ${nav}`);
  } catch (e) { console.log(`${id} nav fail: ${e.message}`); }
  await sleep(2200);
  let text = '';
  for (let attempt = 0; attempt < 3 && !text; attempt++) {
    fs = await framesNow();
    const c = fs.find(isCourse) || course;
    try { text = await ev(c, readExpr); } catch (e) { text = ''; }
    if (!text || text.length < 5) { text = ''; await sleep(1200); }
  }
  writeFileSync(`${outDir}/lesson-${id}.txt`, `# ${l.title}\n${l.href}\n\n${text}\n`, 'utf8');
  console.log(`${id} ${l.title} — ${text.length} chars`);
}
ws.close();
process.exit(0);
