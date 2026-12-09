import { readFileSync, writeFileSync } from 'node:fs';

// Runs a whole quiz unattended and prints per-question verdicts, so the answer map can be
// corrected in one pass. Usage: node auto2.mjs <map.json> [--reload]
const PORT = Number(process.env.CDP_PORT || 9222);
const mapFile = process.argv[2];
const doReload = process.argv.includes('--reload');
const map = JSON.parse(readFileSync(mapFile, 'utf8'));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

const HELPERS = `
  var win = null;
  (function walk(w) { try { if (w.document && /story\\.html/.test(w.document.URL)) { win = w; return; } } catch (e) {}
    for (var i = 0; i < w.frames.length; i++) { try { walk(w.frames[i]); } catch (e) {} } })(window);
  if (!win) return 'no-frame';
  var d = win.document;
  // the quiz answer inputs: 4 shadow inputs per slide; label = nearest ancestor with text
  function groupInputs() {
    var boxes = [].slice.call(d.querySelectorAll('input.acc-radio,input.acc-checkbox,input[type=radio],input[type=checkbox]'));
    return boxes.filter(function (i) {
      var el = i;
      for (var k = 0; k < 8 && el; k++) {
        var cs = win.getComputedStyle(el);
        if (cs.display === 'none') return false;
        el = el.parentElement;
      }
      return true;
    });
  }
  function curInputs() { return groupInputs(); }
  function labelOf(i) {
    var el = i.parentElement;
    for (var k = 0; k < 5 && el; k++) {
      var t = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (t.length > 1) return t;
      el = el.parentElement;
    }
    return '';
  }
  function feedback() {
    var txt = d.body ? (d.body.textContent || '') : '';
    if (/Необходимо ответить/.test(txt)) return 'NOTANSWERED';
    return 'unknown';
  }
`;

async function js(code) {
  const r = await send('Runtime.evaluate', { expression: `(function(){${HELPERS}${code}})()`, returnByValue: true, userGesture: true });
  return r.result?.result?.value ?? r.result?.value ?? '';
}

async function dismissDialog() {
  return js(`
    var n = 0;
    [].slice.call(d.querySelectorAll('button')).forEach(function (b) {
      if (!/^ОК$/i.test((b.textContent || '').trim())) return;
      var r = b.getBoundingClientRect();
      var evn = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: win };
      ['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, evn)); });
      if (b.onclick) { try { b.onclick(evn); } catch (e) {} }
      n++;
    });
    return n;
  `);
}

if (doReload) {
  const url = readFileSync(new URL('./url.txt', import.meta.url), 'utf8').trim();
  await send('Page.navigate', { url });
  await sleep(9000);
}

for (let i = 0; i < 3; i++) {
  const r = await js(`var b=[].slice.call(d.querySelectorAll('button')).filter(function(x){return /^Начать$/.test((x.textContent||'').trim());})[0]; if(b){b.click();return 'start';} return 'already';`);
  if (r === 'start') break;
  await sleep(800);
}
await sleep(1500);

const lines = [];
for (let step = 0; step < 14; step++) {
  const closed = await dismissDialog();
  if (closed) await sleep(600);
  const body = await js(`return d.body ? (d.body.innerText||'').replace(/\\s+/g,' ').slice(0, 160) : '';`);
  const qtext = await js(`
    var ps = [].slice.call(d.querySelectorAll('p,div,h3,h4')).filter(function (e) { return e.children.length === 0; });
    for (var i = 0; i < ps.length; i++) { var t = (ps[i].textContent||'').trim(); if (t.length > 20) return t; }
    return '';
  `);
  const n = await js(`return curInputs().length;`);
  if (!n) {
    const closed = await dismissDialog();
    if (closed) { lines.push(`(closed ${closed} dialog)`); await sleep(700); continue; }
    lines.push('END ' + body.slice(0, 90));
    break;
  }
  const rule = map.find(r => body.includes(r.q));
  if (!rule) { lines.push('NO-RULE: ' + body.slice(0, 110)); break; }

  // clear previous selection (radio picks auto-clear, checkboxes may not)
  await js(`var ins=curInputs(); for(var i=0;i<ins.length;i++){ if(ins[i].checked) ins[i].click(); } return 'cleared';`);

  await js(`
    var rule = ${JSON.stringify(rule)};
    var ins = curInputs();
    for (var i = 0; i < ins.length; i++) {
      var t = labelOf(ins[i]);
      for (var k = 0; k < rule.a.length; k++) if (t.indexOf(rule.a[k]) >= 0) ins[i].click();
    }
    return 'picked';
  `);
  await sleep(200);
  await js(`
    var c = curSlide();
    var b = [].slice.call((c || d).querySelectorAll('button')).filter(function (x) { return /^Далее$/.test((x.textContent||'').trim()); })[0];
    if (!b) b = [].slice.call(d.querySelectorAll('button')).filter(function (x) { var r = x.getBoundingClientRect(); return r.width > 20 && r.height > 20 && /^Далее$/.test((x.textContent||'').trim()); })[0];
    if (!b) return 'none';
    var r = b.getBoundingClientRect();
    var evn = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: win };
    ['mouseover','mousedown','mouseup','click'].forEach(function (t) { b.dispatchEvent(new MouseEvent(t, evn)); });
    if (b.onclick) { try { b.onclick(evn); } catch (e) {} }
    return 'n';
  `);
  await sleep(1300);
  const fb = await js(`return feedback();`);
  lines.push(`Q${step + 1} ${fb} :: ${(rule.q || '').slice(0, 60)} -> ${rule.a.join(' + ')}`);
}
console.log(lines.join('\n'));
ws.close();
process.exit(0);
