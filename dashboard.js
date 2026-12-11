'use strict';
const http=require('node:http');
const html=String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nordpool2 – electricity plan</title>
<style>
:root{color-scheme:light dark;--muted:#758396;--green:#24936b;--blue:#5788b9;--red:#cf4949}
*{box-sizing:border-box}body{max-width:1100px;margin:0 auto;padding:24px;font:15px/1.5 system-ui,sans-serif}
h1{font-size:26px;margin:0}h2{font-size:19px;margin:24px 0 10px}p{margin:8px 0}
#price{font-size:32px;font-weight:650}small,.muted{color:var(--muted)}
.card{border:1px solid #8793a04d;border-radius:8px;padding:15px;margin-top:12px}
#dot{display:inline-block;width:12px;height:12px;border-radius:50%;background:#888;margin-right:8px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:9px 6px;border-bottom:1px solid #8793a033;vertical-align:top}th{font-size:12px;color:var(--muted)}td.num,th.num{text-align:right}
canvas{display:block;width:100%;height:auto}.scroll{overflow-x:auto}.on{color:var(--green);font-weight:600}.off{color:var(--muted)}.error{color:var(--red)}
</style></head>
<body><h1>Nordpool2 <span id="area"></span></h1><p class="muted" id="updated"></p>
<div class="card"><small>Spot price including VAT</small><div id="price">—</div><small id="tariff"></small></div>
<div class="card"><h2 style="margin-top:0"><span id="dot"></span><span id="advice">Appliance start</span></h2><p id="reason"></p><p id="cycle"></p></div>
<h2>Current consumer permissions</h2><div class="scroll"><table><thead><tr><th>Consumer</th><th>Permit</th><th>Reason</th><th>Next planned change</th></tr></thead><tbody id="states"></tbody></table></div>
<div id="days"></div>
<p class="muted">Green bars show permitted operation, not measured usage. Estimates assume continuous nominal power while permitted. Savings for flexible loads compare the same operating duration against the earliest eligible blocks; they do not measure actual savings. HomeKit overrides and internal appliance controls are not observable here.</p><p class="error" id="error"></p>
<script>
'use strict';
const $=id=>document.getElementById(id);
const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const time=t=>t==null?'—':fmt.format(t);
const money=n=>n==null?'—':n.toFixed(2);
const dateTime=t=>t==null?'—':new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Stockholm',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(t);
function node(tag,text){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;}
function row(body,values){const r=node('tr');for(const v of values)r.append(node('td',v));body.append(r);return r;}
function chart(canvas,day,consumers,now){
  const W=900,H=170+consumers.length*25,scale=window.devicePixelRatio||1;
  canvas.width=W*scale;canvas.height=H*scale;const g=canvas.getContext('2d');g.scale(scale,scale);
  const dark=matchMedia('(prefers-color-scheme: dark)').matches;
  const ink=dark?'#e0e5eb':'#253442',grid=dark?'#46515e':'#d8dee5';
  const start=day.slots[0].start,end=day.slots.at(-1).end,L=145,R=W-20,T=14,B=126;
  const x=t=>L+(R-L)*(t-start)/(end-start);
  const vals=day.slots.map(s=>s.price),lo=Math.min(0,...vals),hi=Math.max(.1,...vals),y=v=>B-(B-T)*(v-lo)/(hi-lo);
  g.font='12px system-ui';g.fillStyle=ink;g.strokeStyle=grid;
  for(let i=0;i<=4;i++){const v=lo+(hi-lo)*i/4,yy=y(v);g.beginPath();g.moveTo(L,yy);g.lineTo(R,yy);g.stroke();g.fillText(v.toFixed(2),L-42,yy+4);}
  g.fillStyle='#5788b9';
  for(const s of day.slots){const a=x(s.start),b=x(s.end),zero=y(0),py=y(s.price);g.fillRect(a,Math.min(zero,py),Math.max(1,b-a-1),Math.max(1,Math.abs(zero-py)));}
  for(let i=0;i<consumers.length;i++){const p=consumers[i],yy=145+i*25;g.fillStyle=ink;g.fillText(p.name.slice(0,20),4,yy+11);g.fillStyle=grid;g.fillRect(L,yy,R-L,13);g.fillStyle='#24936b';for(const s of day.consumers[p.id]?.periods??[])g.fillRect(x(s.start),yy,Math.max(1,x(s.end)-x(s.start)),13);}
  g.fillStyle=ink;for(let t=start;t<end;t+=3*3600000)g.fillText(time(t),x(t)-14,H-5);g.fillText('24:00',R-25,H-5);
  if(now>=start&&now<end){g.strokeStyle='#d58b23';g.lineWidth=2;g.beginPath();g.moveTo(x(now),T);g.lineTo(x(now),H-22);g.stroke();}
}
function render(s){
  $('area').textContent=s.area;$('updated').textContent='Updated '+dateTime(s.now)+' Swedish time';
  $('price').textContent=s.valid?money(s.spotPriceVat)+' SEK/kWh':'Unavailable';
  $('tariff').textContent=s.valid?'Scheduling marginal price: '+money(s.price)+' SEK/kWh':'Fallback policies active';
  const a=s.advice;$('dot').style.background=({green:'#24936b',blue:'#5788b9',red:'#cf4949',off:'#888'})[a.colour];
  $('advice').textContent='Appliance start: '+a.colour.toUpperCase();$('reason').textContent=a.reason;
  $('cycle').textContent=a.current==null?'':('Start now '+money(a.current)+' SEK/kWh; best known start '+dateTime(a.bestStart)+' at '+money(a.best)+' SEK/kWh; possible saving '+money(a.saving)+' SEK/kWh'+(a.complete?'':' (incomplete look-ahead)'));
  $('states').replaceChildren();for(const p of s.consumers){const r=row($('states'),[p.name,p.on?'ON permitted':'OFF',p.reason,dateTime(p.next)]);r.children[1].className=p.on?'on':'off';}
  $('days').replaceChildren();for(const d of s.days){const section=node('section');section.append(node('h2',d.date));$('days').append(section);
    if(!d.available){section.append(node('p','Prices not available yet.'));continue;}
    const c=node('canvas');c.setAttribute('aria-label','Marginal price and planned permission periods');section.append(c);chart(c,d,s.consumers,s.now);
    const wrap=node('div');wrap.className='scroll';const table=node('table'),head=node('thead'),body=node('tbody'),hr=node('tr');
    for(const text of ['Consumer','Permitted hours','Nominal kWh','Estimated SEK','Estimated savings SEK','Allocated/requested minutes'])hr.append(node('th',text));
    head.append(hr);table.append(head,body);wrap.append(table);section.append(wrap);
    for(const p of s.consumers){const v=d.consumers[p.id];if(v)row(body,[p.name,(v.minutes/60).toFixed(2),money(v.kwh),money(v.cost),money(v.savings),v.allocated==null?'—':v.allocated+' / '+v.requested]);}
  }
}
async function refresh(){try{const r=await fetch('/api/status',{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);render(await r.json());$('error').textContent='';}catch(e){$('error').textContent='Dashboard unavailable; displayed data may be stale. '+e.message;}finally{setTimeout(refresh,15000);}}
refresh();
</script></body></html>`;
function start(config,status,log){
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
    if(req.method!=='GET'){res.writeHead(405);res.end();return;}
    if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html);}
    else if(req.url==='/api/status'){try{const data=JSON.stringify(status());res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(data);}catch(e){log.error('Dashboard status: '+String(e));res.writeHead(500);res.end('{}');}}
    else{res.writeHead(404);res.end();}
  });
  server.on('error',e=>log.error('Dashboard: '+String(e)));
  server.listen(config.port,config.host,()=>log.info('Nordpool2 dashboard listening on '+config.host+':'+config.port));
  return server;
}
module.exports={start,html};
