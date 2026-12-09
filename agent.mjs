import { } from 'node:fs';

// Persistent-ish browser agent for the LMS: one command per invocation, compact output.
//   node agent.mjs state
//   node agent.mjs ls [filter]
//   node agent.mjs click <text>
//   node agent.mjs answer <frag>|<frag>
//   node agent.mjs next
//   node agent.mjs drag <srcFrag> <dstFrag> [--dnd]
const PORT = Number(process.env.CDP_PORT || 9222);
const [cmd, ...args] = process.argv.slice(2);
const dndMode = process.argv.includes('--dnd');

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
if (!t) { console.log('no page'); process.exit(1); }
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m.error ? { __error: m.error } : m.result); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send('Page.enable');

// choose the frame: quiz (story.html) first, else the one with the most text
async function pickFrame() {
  const { frameTree } = await send('Page.getFrameTree');
  const fs = [];
  (function walk(n) { fs.push(n.frame); for (const c of n.childFrames || []) walk(c); })(frameTree);
  const story = fs.find(f => /story\.html/.test(f.url || ''));
  if (story) return story;
  let best = null, bestLen = -1;
  for (const f of fs) {
    const len = await evRaw(f, `(document.body ? document.body.innerText.length : -1)`);
    if (typeof len === 'number' && len > bestLen) { bestLen = len; best = f; }
  }
  return best;
}
async function evRaw(frame, expr) {
  let ctx;
  try { ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'agent', grantUniveralAccess: true })).executionContextId; } catch (e) { return null; }
  try {
    const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return null;
    return r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { return null; }
}

const frame = await pickFrame();
if (!frame) { console.log('no frame'); process.exit(1); }
const ctx = (await send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'agent', grantUniveralAccess: true })).executionContextId;
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, contextId: ctx, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'js error');
  return r.result?.result?.value ?? r.result?.value ?? '';
}

const PRE = `
  function vis(e) {
    var r = e.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    var cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return false;
    return true;
  }
  function txt(e) { return (e.textContent || '').replace(/\\s+/g, ' ').trim(); }
  function pageXY(e) {
    var r = e.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2, w = window, g = 0;
    while (w && w.parent !== w && w.frameElement && g++ < 10) {
      var fr = w.frameElement.getBoundingClientRect();
      x = fr.left + x * (fr.width / (w.innerWidth || fr.width));
      y = fr.top + y * (fr.height / (w.innerHeight || fr.height));
      w = w.parent;
    }
    return { x: x, y: y };
  }
  function all() {
    return [].slice.call(document.querySelectorAll('button,a,[role="button"],input,label,.slide-object,.playing-card,.pile,[class*="Selectable"]')).filter(vis);
  }
  function lab(i) {
    if (i.labels && i.labels[0]) { var lt = (i.labels[0].innerText || '').replace(/\\s+/g, ' ').trim(); if (lt) return lt; }
    var el = i.parentElement;
    for (var k = 0; k < 4 && el; k++) { var x = txt(el); if (x.length > 1) return x; el = el.parentElement; }
    return '';
  }
`;

async function realClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x), y: Math.round(y) });
  await sleep(80);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(x), y: Math.round(y), button: 'left', buttons: 1, clickCount: 1 });
  await sleep(70);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(x), y: Math.round(y), button: 'left', buttons: 0, clickCount: 1 });
}

if (cmd === 'state') {
  const st = await ev(`(function(){${PRE}
    var c = [].slice.call(document.querySelectorAll('.slide')).filter(function(s){var r=s.getBoundingClientRect();return r.width>50&&r.height>50;});
    var cur = c.length ? c[c.length-1] : null;
    var ins = [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
    var btns = all().filter(function(e){return e.tagName==='BUTTON'||e.getAttribute('role')==='button';}).map(txt).filter(Boolean).slice(0,12);
    return JSON.stringify({
      title: cur ? txt(cur).slice(0,140) : '',
      n: ins.length,
      opts: ins.map(function(i){return (i.checked?'[x] ':'[ ] ')+lab(i);}),
      btns: btns
    });
  })()`);
  console.log(st);
} else if (cmd === 'go') {
  const target = args.join(' ').toLowerCase();
  const expr = `(function () {
    var found = null, el = null;
    (function walk(w) {
      if (found) return;
      var d = null; try { d = w.document; } catch (e) { return; }
      if (!d) return;
      var as = [].slice.call(d.querySelectorAll('a[href*="lessons"]'));
      var hit = as.filter(function (a) { return (a.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase().indexOf(${JSON.stringify(target)}) >= 0; })[0];
      if (hit) { found = w; el = hit; return; }
      for (var i = 0; i < w.frames.length; i++) { try { walk(w.frames[i]); } catch (e) {} }
    })(window);
    if (!el) return '';
    var r = el.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2, w = found, g = 0;
    while (w && w.parent !== w && w.frameElement && g++ < 10) {
      var fr = w.frameElement.getBoundingClientRect();
      x = fr.left + x * (fr.width / (w.innerWidth || fr.width));
      y = fr.top + y * (fr.height / (w.innerHeight || fr.height));
      w = w.parent;
    }
    return x + ',' + y + ',' + (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
  })()`;
  const rr = await send('Runtime.evaluate', { expression: expr, returnByValue: true, userGesture: true });
  const pos = rr.result?.result?.value || rr.result?.value || '';
  if (!pos) { console.log('lesson not found: ' + target); process.exit(0); }
  const [gx, gy, glabel] = pos.split(',');
  await realClick(Number(gx), Number(gy));
  await sleep(2200);
  console.log('opened: ' + glabel);
} else if (cmd === 'ls') {
  const filter = (args[0] || '').toLowerCase();
  const out = await ev(`(function(){${PRE}
    var res = [];
    all().forEach(function(e){
      var t = txt(e);
      if (!t) return;
      if (${JSON.stringify(filter)} && t.toLowerCase().indexOf(${JSON.stringify(filter)}) < 0) return;
      var p = pageXY(e);
      res.push([e.tagName, t.slice(0,60), Math.round(p.x), Math.round(p.y)].join(' | '));
    });
    return res.slice(0, 40).join('\\n');
  })()`);
  console.log(out || '(nothing)');
} else if (cmd === 'click') {
  const target = args.join(' ').toLowerCase();
  const pos = await ev(`(function(){${PRE}
    var t = ${JSON.stringify(target)};
    var cands = all().filter(function(e){ return txt(e).toLowerCase().indexOf(t) >= 0; });
    if (!cands.length) return '';
    var inView = cands.filter(function(e){ var r = e.getBoundingClientRect(); return r.top >= 0 && r.top < window.innerHeight && r.width > 5; });
    var pool = inView.length ? inView : cands;
    pool.sort(function(a,b){ var ra=a.getBoundingClientRect(), rb=b.getBoundingClientRect(); return ra.width*ra.height - rb.width*rb.height; });
    var p = pageXY(pool[0]);
    return p.x + ',' + p.y + ',' + txt(pool[0]).slice(0,40);
  })()`);
  if (!pos) { console.log('not found: ' + target); process.exit(0); }
  const [x, y, label] = pos.split(',');
  await realClick(Number(x), Number(y));
  console.log('clicked: ' + label);
} else if (cmd === 'answer') {
  const frags = (args[0] || '').split('|').filter(Boolean);
  const res = await ev(`(function(){${PRE}
    var want = ${JSON.stringify(frags)};
    var ins = [].slice.call(document.querySelectorAll('input[type=radio],input[type=checkbox]'));
    var out = [];
    ins.forEach(function(i){ if(i.checked) i.click(); });
    ins.forEach(function(i){ var t = lab(i); want.forEach(function(w){ if(t.indexOf(w)>=0){ i.click(); out.push(w); } }); });
    return out.join(' + ') || 'none';
  })()`);
  console.log('answer: ' + res);
} else if (cmd === 'next') {
  const pos = await ev(`(function(){${PRE}
    var names = ['Далее','Ответить','Продолжить','Начать','Завершить курс'];
    for (var i=0;i<names.length;i++) {
      var b = all().filter(function(e){ return txt(e) === names[i]; })[0];
      if (b) { var p = pageXY(b); return p.x + ',' + p.y + ',' + names[i]; }
    }
    return '';
  })()`);
  if (!pos) { console.log('no next button'); process.exit(0); }
  const [x, y, label] = pos.split(',');
  await realClick(Number(x), Number(y));
  await sleep(900);
  console.log('pressed: ' + label);
} else if (cmd === 'dragxy') {
  const srcFrag = (args[0] || '').toLowerCase();
  const tx = Number(args[1]), ty = Number(args[2]);
  const pos = await ev(`(function(){${PRE}
    var f = ${JSON.stringify(srcFrag)};
    var els = all();
    var c = els.filter(function(e){ return txt(e).toLowerCase().indexOf(f) >= 0; });
    c.sort(function(a,b){ var ra=a.getBoundingClientRect(), rb=b.getBoundingClientRect(); return ra.width*ra.height - rb.width*rb.height; });
    if (!c.length) return '';
    var p = pageXY(c[0]);
    return JSON.stringify({ x: p.x, y: p.y, t: txt(c[0]).slice(0,40) });
  })()`);
  if (!pos) { console.log('dragxy: source not found'); process.exit(0); }
  const g = JSON.parse(pos);
  const AX = Math.round(g.x), AY = Math.round(g.y), BX = Math.round(tx), BY = Math.round(ty);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: AX, y: AY });
  await sleep(110);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: AX, y: AY, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(180);
  for (let i = 1; i <= 18; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(AX + (BX - AX) * i / 18), y: Math.round(AY + (BY - AY) * i / 18), button: 'left', buttons: 1 });
    await sleep(45);
  }
  await sleep(250);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: BX, y: BY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(450);
  console.log(`dragxy: ${g.t} -> (${BX},${BY})`);
} else if (cmd === 'drag') {
  const [srcFrag, dstFrag] = args;
  const pos = await ev(`(function(){${PRE}
    var s = ${JSON.stringify((srcFrag || '').toLowerCase())}, d = ${JSON.stringify((dstFrag || '').toLowerCase())};
    var els = all();
    function pick(f) {
      var c = els.filter(function(e){ return txt(e).toLowerCase().indexOf(f) >= 0; });
      c.sort(function(a,b){ var ra=a.getBoundingClientRect(), rb=b.getBoundingClientRect(); return ra.width*ra.height - rb.width*rb.height; });
      return c[0] || null;
    }
    var a = pick(s), b = pick(d);
    if (!a || !b) return '';
    var pa = pageXY(a), pb = pageXY(b);
    return JSON.stringify({ ax: pa.x, ay: pa.y, bx: pb.x, by: pb.y, at: txt(a).slice(0,40), bt: txt(b).slice(0,40) });
  })()`);
  if (!pos) { console.log('drag: element not found'); process.exit(0); }
  const g = JSON.parse(pos);
  const AX = Math.round(g.ax), AY = Math.round(g.ay), BX = Math.round(g.bx), BY = Math.round(g.by);
  if (dndMode) {
    await ev(`(function(){${PRE}
      var s = ${JSON.stringify((srcFrag || '').toLowerCase())}, d = ${JSON.stringify((dstFrag || '').toLowerCase())};
      var els = all();
      function pick(f){ var c = els.filter(function(e){return txt(e).toLowerCase().indexOf(f)>=0;}); c.sort(function(a,b){var ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect();return ra.width*ra.height-rb.width*rb.height;}); return c[0]||null; }
      var a = pick(s), b = pick(d);
      if (!a || !b) return 'missing';
      var dt = new DataTransfer();
      function fire(el, type){ var r = el.getBoundingClientRect(); el.dispatchEvent(new DragEvent(type, { bubbles:true, cancelable:true, composed:true, dataTransfer: dt, clientX: r.left+r.width/2, clientY: r.top+r.height/2 })); }
      fire(a, 'dragstart'); fire(b, 'dragenter'); fire(b, 'dragover'); fire(b, 'drop'); fire(a, 'dragend');
      return 'dnd sent';
    })()`);
    console.log(`dnd: ${g.at} -> ${g.bt}`);
  } else {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: AX, y: AY });
    await sleep(120);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: AX, y: AY, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(200);
    for (let i = 1; i <= 18; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(AX + (BX - AX) * i / 18), y: Math.round(AY + (BY - AY) * i / 18), button: 'left', buttons: 1 });
      await sleep(45);
    }
    await sleep(250);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: BX, y: BY, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(400);
    console.log(`drag: ${g.at} -> ${g.bt}`);
  }
} else {
  console.log('commands: state | ls [filter] | click <text> | answer <a|b> | next | drag <src> <dst> [--dnd]');
}
ws.close();
process.exit(0);