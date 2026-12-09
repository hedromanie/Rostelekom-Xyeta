// Dumps text of every CDP frame (sandbox-safe) of the active page into frames-text.txt
const PORT = Number(process.env.CDP_PORT || 9222);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.filter(x => x.type === 'page')[0];
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const p = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m.error ? { __error: m.error } : m.result); p.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Page.enable');

const { frameTree } = await send('Page.getFrameTree');
const frames = [];
(function walk(n) { frames.push(n.frame); for (const c of n.childFrames || []) walk(c); })(frameTree);

const { writeFileSync } = await import('node:fs');
const parts = [];
for (const f of frames) {
  let ctx;
  try { ctx = (await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'ft', grantUniveralAccess: true })).executionContextId; } catch (e) { continue; }
  let val = null;
  try {
    const r = await send('Runtime.evaluate', {
      expression: `(function(){ var d = document; var t = d && d.body ? (d.body.innerText || '').replace(/\\n{2,}/g,'\\n').trim() : ''; return t; })()`,
      contextId: ctx, returnByValue: true, awaitPromise: true,
    });
    val = r.result?.result?.value ?? r.result?.value ?? null;
  } catch (e) { continue; }
  if (val && val.length > 60) parts.push('===== ' + String(f.url).slice(-46) + ' (' + val.length + ') =====\n' + val);
}
parts.sort((a, b) => b.length - a.length);
const txt = parts.join('\n\n');
writeFileSync(new URL('./frames-text.txt', import.meta.url), txt, 'utf8');
console.log('frames: ' + frames.length + ', parts: ' + parts.length + ', chars: ' + txt.length);
console.log(parts.map(x => x.split('\n')[0]).join('\n').slice(0, 500));
ws.close();
process.exit(0);