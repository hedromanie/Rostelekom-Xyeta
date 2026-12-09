#!/usr/bin/env node
// Quiz helper for the Storyline player: read question, pick answer(s), press Далее.
// node quiz.mjs state | pick 0,2 | next | shot <file> | text

import { writeFileSync } from 'node:fs';

const PORT = Number(process.env.CDP_PORT || 9222);
const [cmd, ...args] = process.argv.slice(2);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.filter(t => t.type === 'page').find(t => t.url.includes('/cplayer2/')) || list.find(t => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', () => j(new Error('ws'))); });
let seq = 0; const pend = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } });
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });

await send('Page.enable');
const { frameTree } = await send('Page.getFrameTree');
const kids = []; (function walk(n) { for (const c of n.childFrames || []) { kids.push(c.frame); walk(c); } })(frameTree);
const frame = kids.find(f => /story\.html|rise/i.test(f.url || '')) || kids[0];
const ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true })).executionContextId;
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (cmd === 'state') {
  const raw = await ev(`(() => {
    const norm = t => (t || '').replace(/\\s+/g, ' ').trim();
    const radios = [...document.querySelectorAll('input.acc-radio,input.acc-checkbox')];
    const btns = [...document.querySelectorAll('button,[role=button],.acc-button')]
      .filter(b => b.offsetParent !== null)
      .map(b => norm(b.innerText || b.getAttribute('aria-label')))
      .filter(Boolean);
    const rows = [...document.querySelectorAll('div,td,li')]
      .filter(d => d.offsetParent !== null && d.children.length <= 3)
      .map(d => ({ t: norm(d.innerText), r: d.getBoundingClientRect() }))
      .filter(x => x.t.length > 0 && x.r.width > 300 && x.r.height > 30 && x.r.height < 260);
    return JSON.stringify({
      text: norm(document.body.innerText),
      nRadios: radios.length,
      checked: radios.map((r, i) => r.checked ? i : -1).filter(i => i >= 0),
      btns,
      rows: rows.map(x => x.t).slice(0, 30),
    });
  })()`);
  const st = JSON.parse(raw);
  const chrome = /МЕНЮ|ЗАКРЫТЬ|Меню|громкост|скорост|полноэкран|Воспроизвести|Повтор/i;
  console.log('SLIDE TEXT: ' + st.text);
  console.log('RADIOS: ' + st.nRadios + '  CHECKED: ' + JSON.stringify(st.checked));
  console.log('BUTTONS: ' + st.btns.filter(b => !chrome.test(b)).join(' | '));
} else if (cmd === 'rows') {
  const raw = await ev(`(() => {
    const norm = t => (t || '').replace(/\\s+/g, ' ').trim();
    const out = [];
    for (const d of document.querySelectorAll('div,td,li')) {
      if (d.offsetParent === null) continue;
      const r = d.getBoundingClientRect();
      if (r.width < 400 || r.height < 35 || r.height > 300) continue;
      const t = norm(d.innerText);
      if (!t) continue;
      out.push({ t, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) });
    }
    // keep only leaf-ish rows (no other captured row inside them)
    const res = out.filter((o, i) => !out.some((p, j) => j !== i && p.w <= o.w && p.h <= o.h && p.x === o.x && p.y === o.y && p.t !== o.t && o.t.includes(p.t)));
    return JSON.stringify(res.slice(0, 20));
  })()`);
  const rows = JSON.parse(raw);
  rows.forEach((r, i) => console.log(`[${i}] (${r.x},${r.y}) ${r.w}x${r.h} :: ${r.t.slice(0, 120)}`));
} else if (cmd === 'pickrow') {
  const idxs = args[0].split(',').map(Number);
  const raw = await ev(`(() => {
    const norm = t => (t || '').replace(/\\s+/g, ' ').trim();
    const out = [];
    for (const d of document.querySelectorAll('div,td,li')) {
      if (d.offsetParent === null) continue;
      const r = d.getBoundingClientRect();
      if (r.width < 400 || r.height < 35 || r.height > 300) continue;
      const t = norm(d.innerText);
      if (!t) continue;
      out.push({ t, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) });
    }
    const res = out.filter((o, i) => !out.some((p, j) => j !== i && p.w <= o.w && p.h <= o.h && p.x === o.x && p.y === o.y && p.t !== o.t && o.t.includes(p.t)));
    return JSON.stringify(res.slice(0, 20));
  })()`);
  const rows = JSON.parse(raw);
  for (const i of idxs) {
    const r = rows[i];
    if (!r) { console.log(`[${i}] not found`); continue; }
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await sleep(400);
    console.log(`clicked [${i}] ${r.t.slice(0, 60)}`);
  }
} else if (cmd === 'picktext') {
  const subs = args[0].split('|').map(s => s.trim().toLowerCase()).filter(Boolean);
  const raw = await ev(`(() => {
    const norm = t => (t || '').replace(/\\s+/g, ' ').trim();
    const seen = new Map();
    for (const d of document.querySelectorAll('div,td,li')) {
      if (d.offsetParent === null) continue;
      const r = d.getBoundingClientRect();
      if (r.width < 400 || r.height < 35 || r.height > 300) continue;
      const t = norm(d.innerText);
      if (!t || seen.has(t)) continue;
      seen.set(t, { t, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
    }
    return JSON.stringify([...seen.values()]);
  })()`);
  const rows = JSON.parse(raw);
  for (const sub of subs) {
    const r = rows.find(x => x.t.toLowerCase().includes(sub));
    if (!r) { console.log(`NOT FOUND: ${sub}`); continue; }
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await sleep(450);
    console.log(`clicked: ${r.t.slice(0, 70)}`);
  }
} else if (cmd === 'pick') {
  const idxs = args[0].split(',').map(Number);
  const res = await ev(`(() => {
    const idxs = ${JSON.stringify(idxs)};
    const radios = [...document.querySelectorAll('input.acc-radio,input.acc-checkbox')];
    const out = [];
    for (const i of idxs) {
      const r = radios[i];
      if (!r) { out.push(i + ':NF'); continue; }
      r.click();
      ['pointerdown','mousedown','pointerup','mouseup'].forEach(t => r.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true })));
      out.push(i + ':' + (r.checked ? 'on' : 'off'));
    }
    return out.join(' ');
  })()`);
  console.log('pick -> ' + res);
} else if (cmd === 'next') {
  const res = await ev(`(() => {
    const norm = t => (t || '').replace(/\\s+/g, ' ').trim();
    const want = ['Далее', 'Отправить', 'Отправить ответы', 'Продолжить', 'Завершить', 'Начать', 'Далее'];
    const cands = [...document.querySelectorAll('button,[role=button],.acc-button')].filter(b => b.offsetParent !== null);
    for (const w of want) {
      const b = cands.find(x => norm(x.innerText) === w);
      if (b) {
        ['pointerdown','mousedown','pointerup','mouseup'].forEach(t => b.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true })));
        b.click();
        return 'clicked ' + w;
      }
    }
    const geo = JSON.stringify({ w: innerWidth, h: innerHeight });
    return 'NOBUTTON ' + geo;
  })()`);
  if (res.startsWith('NOBUTTON')) {
    const { w, h } = JSON.parse(res.slice(9));
    const x = Math.round(w - 52), y = Math.round(h - 212);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    console.log('next -> arrow click');
  } else console.log('next -> ' + res);
} else if (cmd === 'shot') {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(args[0], Buffer.from(data, 'base64'));
  console.log('wrote ' + args[0]);
} else if (cmd === 'back') {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(args[0], Buffer.from(data, 'base64'));
  console.log('wrote ' + args[0]);
} else {
  console.log('state | pick <i,i> | next | shot <file>');
}
ws.close();
process.exit(0);

