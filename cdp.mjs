#!/usr/bin/env node
// Zero-dependency CDP driver for Edge/Chrome started with --remote-debugging-port.
// Usage:
//   node cdp.mjs tabs
//   node cdp.mjs open <url>            open in a new tab, print its index
//   node cdp.mjs nav <url> [tabKey]    navigate existing tab
//   node cdp.mjs text [tabKey]         dump visible text of all frames (--out file.md)
//   node cdp.mjs html [tabKey] [--out file.html]
//   node cdp.mjs eval "<js expr>" [tabKey]
//   node cdp.mjs click "<css selector | visible text>" [tabKey] [--real]
//   node cdp.mjs type "<selector>" "<text>" [tabKey]
//   node cdp.mjs shot <file.png> [tabKey] [--full]
//   node cdp.mjs back [tabKey]
// tabKey: index (0,1,2...) or substring of url/title; default = active page.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const PORT = Number(process.env.CDP_PORT || 9222);
const HTTP = `http://127.0.0.1:${PORT}`;

const argv = process.argv.slice(2);
const flags = new Set(argv.filter(a => a.startsWith('--')));
const outIdx = argv.indexOf('--out');
const outFile = outIdx >= 0 ? argv[outIdx + 1] : null;
const pos = argv.filter((a, i) => !a.startsWith('--') && !(outIdx >= 0 && i === outIdx + 1));

async function httpJson(path, method = 'GET') {
  const res = await fetch(HTTP + path, { method });
  const txt = await res.text();
  try { return JSON.parse(txt); } catch { return txt; }
}

async function listPages() {
  let list;
  try { list = await httpJson('/json/list'); }
  catch (e) { throw new Error(`CDP unreachable at ${HTTP}. Browser not running with --remote-debugging-port=${PORT}? (${e.message})`); }
  if (!Array.isArray(list)) throw new Error(`Unexpected /json/list response: ${JSON.stringify(list).slice(0, 200)}`);
  return list.filter(t => t.type === 'page');
}

function pickTarget(pages, key) {
  if (!pages.length) throw new Error('No open tabs');
  if (!key) return pages[0];
  if (/^\d+$/.test(key)) {
    const i = Number(key);
    if (i < pages.length) return pages[i];
  }
  const k = key.toLowerCase();
  return pages.find(p => (p.url || '').toLowerCase().includes(k) || (p.title || '').toLowerCase().includes(k)) || pages[0];
}

class Session {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.listeners = [];
    ws.addEventListener('message', ev => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }
      }, 60000);
    });
  }
  waitEvent(method, timeout = 15000) {
    return new Promise(resolve => {
      const t = setTimeout(() => { remove(); resolve(false); }, timeout);
      const fn = m => { if (m.method === method) { remove(); resolve(true); } };
      const remove = () => { clearTimeout(t); this.listeners = this.listeners.filter(x => x !== fn); };
      this.listeners.push(fn);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', () => res());
    ws.addEventListener('error', () => rej(new Error('WebSocket connect failed (missing --remote-allow-origins=* ?)')));
  });
  return new Session(ws);
}

async function evaluate(s, expression, { contextId, awaitPromise = true } = {}) {
  const params = { expression, returnByValue: true, awaitPromise, userGesture: true };
  if (contextId) params.contextId = contextId;
  const r = await s.send('Runtime.evaluate', params);
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error(`JS error: ${d.exception?.description || d.text}`);
  }
  return r.result?.value;
}

async function frameList(s) {
  await s.send('Page.enable');
  const { frameTree } = await s.send('Page.getFrameTree');
  const out = [];
  (function walk(node) {
    out.push(node.frame);
    for (const child of node.childFrames || []) walk(child);
  })(frameTree);
  return out;
}

async function withFrameContext(s, frame, fn) {
  try {
    const { executionContextId } = await s.send('Page.createIsolatedWorld', {
      frameId: frame.id, worldName: 'dsh', grantUniveralAccess: true,
    });
    return await fn(executionContextId);
  } catch { return null; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function cmdTabs() {
  const pages = await listPages();
  pages.forEach((p, i) => console.log(`[${i}] ${p.title || '(no title)'}\n     ${p.url}`));
}

async function cmdOpen(url) {
  const r = await httpJson(`/json/new?${encodeURI(url)}`, 'PUT');
  if (typeof r === 'string') {
    // Older builds accept GET only
    const r2 = await httpJson(`/json/new?${encodeURI(url)}`, 'GET');
    console.log(JSON.stringify(r2 && r2.id ? `opened: ${url}` : r2));
  } else {
    console.log(`opened: ${url}`);
  }
  await sleep(500);
  await cmdTabs();
}

async function cmdNav(url, key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  await s.send('Page.enable');
  const loaded = s.waitEvent('Page.loadEventFired', 20000);
  await s.send('Page.navigate', { url });
  await loaded;
  await sleep(800);
  console.log(`url: ${await evaluate(s, 'location.href')}`);
  console.log(`title: ${await evaluate(s, 'document.title')}`);
  s.close();
}

async function cmdText(key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  const frames = await frameList(s);
  const chunks = [];
  for (const f of frames) {
    const info = await withFrameContext(s, f, ctx =>
      evaluate(s, `JSON.stringify({u:location.href, t:document.title, x:(document.body?document.body.innerText:'')})`, { contextId: ctx }));
    if (!info) continue;
    const { u, t, x } = JSON.parse(info);
    if (!x || !x.trim()) continue;
    const label = frames.length > 1 ? `\n\n===== FRAME: ${u} (${t}) =====\n` : '';
    chunks.push(label + x.trim());
  }
  const text = chunks.join('\n') || '(no text)';
  if (outFile) { mkdirSync(dirname(outFile), { recursive: true }); writeFileSync(outFile, text, 'utf8'); console.log(`wrote ${outFile} (${text.length} chars)`); }
  else console.log(text);
  s.close();
}

async function cmdHtml(key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  const html = await evaluate(s, 'document.documentElement.outerHTML');
  if (outFile) { mkdirSync(dirname(outFile), { recursive: true }); writeFileSync(outFile, html, 'utf8'); console.log(`wrote ${outFile} (${html.length} chars)`); }
  else console.log(html);
  s.close();
}

async function cmdEval(expr, key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  const v = await evaluate(s, expr);
  console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  s.close();
}

// Click by CSS selector or by visible text. Prefers real mouse events (works with
// ExtJS/React/Angular which listen to mousedown rather than synthetic click()).
async function cmdClick(q, key, real) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  const finder = `(() => {
    const q = ${JSON.stringify(q)};
    const norm = t => (t || '').replace(/\\s+/g, ' ').trim();
    const exact = t => norm(t).toLowerCase() === norm(q).toLowerCase();
    const info = (el) => {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height,
               tag: el.tagName, cls: String(el.className || '').slice(0, 60),
               label: norm(el.innerText || el.value || el.tagName).slice(0, 120) };
    };
    // 1. explicit selector
    try { const el = document.querySelector(q); if (el) return info(el); } catch (e) {}
    // 2. exact text among clickable elements, prefer the smallest (innermost)
    const clickable = [...document.querySelectorAll('a,button,input[type=button],input[type=submit],label,[role=button],[role=option],li,[class*=btn],[class*=option],[class*=answer]')];
    let cands = clickable.filter(el => exact(el.innerText || el.value));
    if (cands.length) { cands.sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return ra.width * ra.height - rb.width * rb.height; }); return info(cands[0]); }
    // 3. contains text, smallest matching clickable
    const t = norm(q).toLowerCase();
    if (t.length > 2) {
      cands = clickable.filter(el => norm(el.innerText || el.value).toLowerCase().includes(t));
      if (cands.length) { cands.sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return ra.width * ra.height - rb.width * rb.height; }); return info(cands[0]); }
    }
    return null;
  })()`;
  const hit = await evaluate(s, finder);
  if (!hit) { console.log(`NOT_FOUND: ${q}`); s.close(); return; }
  const x = Math.round(hit.x), y = Math.round(hit.y);
  const covered = await evaluate(s, `(() => { const el = document.elementFromPoint(${hit.x}, ${hit.y}); return el ? el.tagName + '.' + String(el.className||'').slice(0,60) : 'null'; })()`);
  if (real) {
    await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  } else {
    await evaluate(s, `(() => { const el = document.elementFromPoint(${hit.x}, ${hit.y}); if (el) { el.focus && el.focus(); el.click(); return true; } return false; })()`);
  }
  console.log(`CLICKED <${hit.tag}> ${hit.label}  @(${x},${y}) size=${Math.round(hit.w)}x${Math.round(hit.h)} under=${covered}`);
  s.close();
}

async function cmdType(selector, text, key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  await evaluate(s, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return 'NOT_FOUND';
    el.focus();
    if (el.isContentEditable) { el.innerText = ${JSON.stringify(text)}; }
    else {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(text)});
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'OK';
  })()`);
  console.log(`typed into ${selector}`);
  s.close();
}

async function cmdShot(file, key, full) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  await s.send('Page.enable');
  const params = { format: 'png' };
  if (full) params.captureBeyondViewport = true;
  const { data } = await s.send('Page.captureScreenshot', params);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`wrote ${file}`);
  s.close();
}

const KEYMAP = {
  Enter: [13, 'Enter', 'Enter'], Tab: [9, 'Tab', 'Tab'], Space: [32, ' ', 'Space'], Escape: [27, 'Escape', 'Escape'],
  ArrowRight: [39, 'ArrowRight', 'ArrowRight'], ArrowLeft: [37, 'ArrowLeft', 'ArrowLeft'],
  ArrowUp: [38, 'ArrowUp', 'ArrowUp'], ArrowDown: [40, 'ArrowDown', 'ArrowDown'],
  Backspace: [8, 'Backspace', 'Backspace'], Home: [36, 'Home', 'Home'], End: [35, 'End', 'End'],
  PageDown: [34, 'PageDown', 'PageDown'], PageUp: [33, 'PageUp', 'PageUp'],
  '.': [190, '.', 'Period'], ',': [188, ',', 'Comma'], '/': [191, '/', 'Slash'], '-': [189, '-', 'Minus'],
};

async function cmdKey(combo, key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  const parts = combo.split('+');
  const base = parts.pop();
  let modifiers = 0;
  for (const m of parts) {
    const l = m.toLowerCase();
    if (l === 'alt') modifiers |= 1; else if (l === 'ctrl' || l === 'control') modifiers |= 2;
    else if (l === 'meta') modifiers |= 4; else if (l === 'shift') modifiers |= 8;
  }
  let kc, keyName, code;
  if (KEYMAP[base]) { [kc, keyName, code] = KEYMAP[base]; }
  else if (/^[a-zA-Z]$/.test(base)) { kc = base.toUpperCase().charCodeAt(0); keyName = base; code = 'Key' + base.toUpperCase(); }
  else if (/^[0-9]$/.test(base)) { kc = base.charCodeAt(0); keyName = base; code = 'Digit' + base; }
  else { kc = 0; keyName = base; code = base; }
  const p = { key: keyName, code, windowsVirtualKeyCode: kc, nativeVirtualKeyCode: kc, modifiers };
  await s.send('Input.dispatchKeyEvent', { type: kc && kc < 128 ? 'keyDown' : 'rawKeyDown', ...p, ...(keyName.length === 1 && !modifiers ? { text: keyName } : {}) });
  await s.send('Input.dispatchKeyEvent', { type: 'keyUp', ...p });
  console.log(`key: ${combo}`);
  s.close();
}

// Click something inside the first (or matched) iframe, using real mouse events
// with iframe offset + transform scale accounted for.
async function cmdFrameClick(q, srcSubstr) {
  const target = pickTarget(await listPages(), srcSubstr);
  const s = await attach(target);
  const iframes = await evaluate(s, `(() => [...document.querySelectorAll('iframe')].map((f, i) => {
      const r = f.getBoundingClientRect();
      return { i, src: f.src || '', x: r.left, y: r.top, w: r.width, h: r.height,
               iw: f.contentWindow ? f.contentWindow.innerWidth : r.width,
               ih: f.contentWindow ? f.contentWindow.innerHeight : r.height };
    }))()`);
  if (!iframes || !iframes.length) { console.log('NO_IFRAMES'); s.close(); return; }
  const frames = await frameList(s);
  const kids = frames.filter(f => f.parentId);
  let best = null;
  for (const [idx, info] of iframes.entries()) {
    const matched = kids.find(f => (f.url || '') && info.src && (f.url === info.src || f.url.includes(info.src.split('?')[0].split('/').pop() || ''))) || kids[idx];
    const hit = await withFrameContext(s, matched, async ctx => {
      const r = await evaluate(s, `(() => {
        const q = ${JSON.stringify(q)};
        const norm = t => (t || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        let el = null;
        try { el = document.querySelector(q); } catch (e) {}
        if (!el) {
          const cands = [...document.querySelectorAll('a,button,div,span,li,p,td,[role=button],svg,[aria-label]')];
          const t = norm(q);
          el = cands.filter(e => norm(e.innerText) === t || norm(e.getAttribute('aria-label')) === t)
                     .sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return ra.width * ra.height - rb.width * rb.height; })[0]
            || cands.filter(e => norm(e.innerText).includes(t) && t.length > 2)
                     .sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return ra.width * ra.height - rb.width * rb.height; })[0]
            || null;
        }
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const rr = el.getBoundingClientRect();
        return { x: rr.left + rr.width / 2, y: rr.top + rr.height / 2, tag: el.tagName, label: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80) };
      })()`, { contextId: ctx });
      return r ? { ...r, idx, info } : null;
    });
    if (hit) { best = hit; break; }
  }
  if (!best) { console.log(`NOT_FOUND in frames: ${q}`); s.close(); return; }
  const sx = best.info.w / (best.info.iw || best.info.w);
  const sy = best.info.h / (best.info.ih || best.info.h);
  const x = Math.round(best.info.x + best.x * sx);
  const y = Math.round(best.info.y + best.y * sy);
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  console.log(`FCLICK <${best.tag}> ${best.label} @(${x},${y}) scale=${sx.toFixed(3)}`);
  s.close();
}

async function cmdFEval(expr, key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  const frames = (await frameList(s)).filter(f => f.parentId);
  const out = [];
  for (const f of frames) {
    const v = await withFrameContext(s, f, ctx => evaluate(s, expr, { contextId: ctx }));
    if (v !== null && v !== undefined && v !== '') out.push(`[${(f.url || '').split('/').pop().slice(0, 40)}] ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  }
  console.log(out.join('\n---\n') || '(nothing)');
  s.close();
}

async function cmdViewport(w, h, key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  await s.send('Page.enable');
  if (w === 'reset') {
    await s.send('Emulation.clearDeviceMetricsOverride');
    console.log('viewport: reset');
  } else {
    await s.send('Emulation.setDeviceMetricsOverride', {
      width: Number(w), height: Number(h), deviceScaleFactor: 1, mobile: false,
    });
    console.log(`viewport: ${w}x${h} dsf=1`);
  }
  console.log('dpr now: ' + await evaluate(s, 'window.devicePixelRatio + " / inner " + innerWidth + "x" + innerHeight'));
  s.close();
}

async function cmdPoint(x, y, key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  const px = Number(x), py = Number(y);
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py });
  await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 });
  await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', clickCount: 1 });
  console.log(`point click @(${px},${py})`);
  s.close();
}

// Same-origin walk from the top window into nested iframes. Isolated worlds are often
// skipped by SCORM/Articulate players; this follows the real frame tree instead.
async function cmdEvalDeep(expr, key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  const src = JSON.stringify(expr);
  const v = await evaluate(s, `(() => {
    const frames = [];
    (function walk(win, path) {
      frames.push({ win, path });
      for (let i = 0; i < win.frames.length; i++) { try { walk(win.frames[i], path + '.' + i); } catch (e) {} }
    })(window, 'top');
    const out = [];
    for (const f of frames) {
      try {
        const doc = f.win.document;
        if (!doc || !doc.body) continue;
        const res = new Function('document', 'window', 'return (' + ${src} + ')')(doc, f.win);
        if (res !== undefined && res !== null && res !== '') {
          out.push('[' + f.path + '] ' + (typeof res === 'string' ? res : JSON.stringify(res)));
          if (f.path !== 'top') break;
        }
      } catch (e) {}
    }
    return out.join('\\n---\\n');
  })()`);
  console.log(v || '(nothing)');
  s.close();
}

async function cmdBack(key) {
  const target = pickTarget(await listPages(), key);
  const s = await attach(target);
  await s.send('Page.enable');
  await evaluate(s, 'history.back()');
  await sleep(1200);
  console.log(`url: ${await evaluate(s, 'location.href')}`);
  s.close();
}

function nonFlag(v, i) { return v; }

async function main() {
  const cmd = pos[0];
  const a = pos.slice(1);
  const key = [...a].reverse().find(x => /^\d+$/.test(x)) ?? null;
  switch (cmd) {
    case 'tabs': return cmdTabs();
    case 'open': return cmdOpen(a[0]);
    case 'nav': return cmdNav(a[0], a[1]);
    case 'text': return cmdText(a[0]);
    case 'html': return cmdHtml(a[0]);
    case 'eval': return cmdEval(a[0], a[1]);
    case 'click': return cmdClick(a[0], a[1], flags.has('--real'));
    case 'type': return cmdType(a[0], a[1], a[2]);
    case 'shot': return cmdShot(a[0], a[1], flags.has('--full'));
    case 'key': return cmdKey(a[0], a[1]);
    case 'fclick': return cmdFrameClick(a[0], a[1]);
    case 'feval': return cmdFEval(a[0], a[1]);
    case 'edeep': return cmdEvalDeep(a[0], a[1]);
    case 'viewport': return cmdViewport(a[0], a[1], a[2]);
    case 'point': return cmdPoint(a[0], a[1], a[2]);
    case 'back': return cmdBack(a[0]);
    default:
      console.log('commands: tabs | open <url> | nav <url> [tab] | text [tab] | html [tab] | eval <js> [tab] | click <q> [tab] [--real] | fclick <q> [tab] | key <combo> [tab] | type <sel> <text> [tab] | shot <file> [tab] | back [tab]');
      console.log('flags: --out <file> (text/html), --full (shot), --real (dispatch real mouse events)');
  }
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR: ' + e.message); process.exit(1); });
