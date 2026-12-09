const PORT=9222; const list=await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t=list.filter(x=>x.type==='page').find(x=>x.url.includes('/cplayer2/'));
const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.addEventListener('open',r));
let id=0; const p=new Map(); ws.addEventListener('message',e=>{const m=JSON.parse(e.data); if(m.id&&p.has(m.id)){p.get(m.id)(m);p.delete(m.id);}});
const send=(method,params={})=>new Promise(r=>{const i=++id;p.set(i,r);ws.send(JSON.stringify({id:i,method,params}));});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function click(x,y){ await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
 await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1}); }
async function text(){ const r=await send('Runtime.evaluate',{expression:'document.body.innerText.replace(/\\s+/g," ").slice(0,120)',returnByValue:true}); return r.result.value; }
console.log('before:', await text());
await click(2463,1528); await sleep(1500);
console.log('after css-click:', await text());
await click(1231,764); await sleep(1500);
console.log('after px-click:', await text());
ws.close(); process.exit(0);
