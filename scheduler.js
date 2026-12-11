'use strict';
const legacy=require('./planner');
const MIN=60000,Q=15*MIN;
const {local,priceSensorValue}=legacy;
const nextDay=day=>new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
// Expand historical hourly intervals into equal-price quarters.
function parse(rows,day,c){
  const original=legacy.parse(rows,day,c);
  if(local(original.at(-1).end).day!==nextDay(day))throw Error('Incorrect day boundary');
  return original.flatMap(s=>{
    const pieces=[];
    for(let start=s.start;start<s.end;start+=Q)pieces.push({...s,start,end:Math.min(start+Q,s.end)});
    return pieces;
  });
}
function number(v,lo,hi,label){if(!Number.isFinite(v)||v<lo||v>hi)throw Error('Invalid '+label);return v;}
function minute(s){if(s==='24:00')return 1440;if(typeof s!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(s))throw Error('Invalid time '+s);const [h,m]=s.split(':').map(Number);return h*60+m;}
function windows(input,label){
  if(!Array.isArray(input))throw Error(label+' must be an array');
  const ws=input.map(w=>{const pair=typeof w==='string'?w.split('-'):w;if(!Array.isArray(pair)||pair.length!==2)throw Error('Invalid '+label);const [a,b]=pair.map(minute);if(a>=b)throw Error(label+' must not cross midnight');return [a,b];}).sort((a,b)=>a[0]-b[0]);
  if(ws.some((w,i)=>i&&w[0]<ws[i-1][1]))throw Error('Overlapping '+label);
  return ws;
}
const inside=(m,ws)=>ws.some(([a,b])=>m>=a&&m<b);
const cap=(x,label)=>x==null?Infinity:number(x,-100,100,label);
function legacyProfiles(c){
  const l=legacy.config(c),hh=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),w=r=>r.map(hh).join('-'),finite=v=>Number.isFinite(v)?v:null;
  return [
    {id:'panels',name:'Panels',strategy:'scheduled',windows:[w(l.light)],coreWindows:l.core.map(w),extraHours:l.extraMinutes/60,extraMaxSek:finite(l.extraMax),maxPriceSek:finite(l.baseMax),powerWatts:60,fallback:'core'},
    {id:'boost',name:'SuperSpot',strategy:'dependent',parent:'panels',maxPriceSek:finite(l.boostMax),powerWatts:100,fallback:'off'},
    {id:'dry',name:'Tefnut',strategy:'flexible',windows:[w(l.dry)],hours:l.dryHours,blockMinutes:l.block,powerWatts:330,fallback:l.dryHours?'window':'off'}
  ];
}
function config(c={}){
  const area=c.area??'SE4';if(!/^SE[1-4]$/.test(area))throw Error('Invalid Swedish area');
  const mult=number(c.priceMultiplier??1.25,0,5,'priceMultiplier'),add=number(c.priceAdderSek??0,-10,20,'priceAdderSek');
  const raw=c.consumers===undefined?legacyProfiles(c):c.consumers;
  if(!Array.isArray(raw)||raw.length>50)throw Error('consumers must be an array of at most 50 profiles');
  const reserved=new Set(['valid','ticker','spotPriceVat','indicatorGreen','indicatorBlue','indicatorRed','indicatorOff']),seen=new Set();
  const profiles=raw.map(x=>{
    if(!x||typeof x.id!=='string'||! /^[a-zA-Z0-9_-]{1,48}$/.test(x.id)||reserved.has(x.id)||seen.has(x.id))throw Error('Invalid/duplicate/reserved consumer ID: '+x?.id);
    seen.add(x.id);
    const strategy=x.strategy??'scheduled';if(!['scheduled','flexible','dependent'].includes(strategy))throw Error('Invalid strategy for '+x.id);
    const ws=windows(x.windows??(strategy==='dependent'?['00:00-24:00']:[]),x.id+' windows');
    const core=windows(x.coreWindows??(strategy==='scheduled'?x.windows??[]:[]),x.id+' core windows');
    if(core.some(([a,b])=>!ws.some(([s,e])=>a>=s&&b<=e)))throw Error('Core outside allowed windows: '+x.id);
    const block=number(x.blockMinutes??15,15,1440,'blockMinutes'),hours=number(x.hours??0,0,24,'hours'),extraHours=number(x.extraHours??0,0,24,'extraHours');
    if(block%15||Math.abs(hours*60/block-Math.round(hours*60/block))>1e-8||Math.abs(extraHours*4-Math.round(extraHours*4))>1e-8)throw Error('Hours must fit whole blocks or quarters: '+x.id);
    if(strategy==='flexible'&&ws.some(([a,b])=>a%15||b%15))throw Error('Flexible windows must align with quarter hours');
    const fallback=x.fallback??(strategy==='scheduled'?'core':'off');if(!['off','core','window'].includes(fallback))throw Error('Invalid fallback');
    const name=x.name??x.id;if(typeof name!=='string'||!name.trim()||name.length>60)throw Error('Invalid name');
    return {id:x.id,name,strategy,windows:ws,core,parent:x.parent,block,hours,extraHours,max:cap(x.maxPriceSek,'maxPriceSek'),extraMax:cap(x.extraMaxSek,'extraMaxSek'),watts:number(x.powerWatts??0,0,100000,'powerWatts'),fallback};
  });
  const byId=new Map(profiles.map(p=>[p.id,p])),ordered=[],visiting=new Set(),done=new Set();
  function visit(p){if(done.has(p.id))return;if(visiting.has(p.id))throw Error('Consumer dependency cycle');visiting.add(p.id);if(p.strategy==='dependent'){if(!byId.has(p.parent))throw Error('Unknown parent for '+p.id);visit(byId.get(p.parent));}visiting.delete(p.id);done.add(p.id);ordered.push(p);}
  profiles.forEach(visit);
  const i=c.indicator??{},d=c.dashboard??{};
  const indicator={enabled:i.enabled!==false,windows:windows(i.windows??['08:00-22:00'],'indicator windows'),cycle:number(i.cycleHours??2,0.25,12,'cycleHours')*60*MIN,wait:number(i.waitHours??6,0,24,'waitHours')*60*MIN,greenSaving:number(i.greenSavingSek??0.2,0,100,'greenSavingSek'),redSaving:number(i.redSavingSek??0.5,0,100,'redSavingSek'),greenMax:number(i.greenMaxSek??3,-100,100,'greenMaxSek')};
  if(indicator.redSaving<=indicator.greenSaving)throw Error('Red saving must exceed green saving');
  const dashboard={enabled:d.enabled===true,host:d.host??'127.0.0.1',port:number(d.port??8791,1024,65535,'dashboard.port')};
  if(typeof dashboard.host!=='string'||!Number.isInteger(dashboard.port))throw Error('Invalid dashboard binding');
  return {area,mult,add,profiles:ordered,indicator,dashboard};
}
function segments(slots,profiles){
  const boundaries=new Set(profiles.flatMap(p=>[...p.windows,...p.core].flat()));
  const result=[];
  for(const s of slots){let start=s.start;for(let t=s.start+MIN;t<s.end;t+=MIN){if(boundaries.has(local(t).minute)){result.push({...s,start,end:t});start=t;}}result.push({...s,start,end:s.end});}
  return result;
}
function covers(s,ws){for(let t=s.start;t<s.end;t+=MIN)if(!inside(local(t).minute,ws))return false;return true;}
function overlaps(s,ws){for(let t=s.start;t<s.end;t+=MIN)if(inside(local(t).minute,ws))return true;return false;}
function average(slots,start,end,key='price'){
  let cursor=start,sum=0;
  for(const s of slots){if(s.end<=cursor)continue;if(s.start>cursor)return null;const e=Math.min(s.end,end);if(e>cursor){sum+=(e-cursor)*s[key];cursor=e;}if(cursor===end)return sum/(end-start);}
  return null;
}
function blocks(slots,p){
  const result=[];
  for(const s of slots){
    const m=local(s.start).minute,w=p.windows.find(([a,b])=>m>=a&&m<b&&(m-a)%p.block===0&&m+p.block<=b);
    if(!w)continue;
    const end=s.start+p.block*MIN;
    if(local(end-1).minute!==m+p.block-1||!covers({start:s.start,end},p.windows))continue;
    const price=average(slots,s.start,end);
    if(price!==null&&price<=p.max)result.push({start:s.start,end,price});
  }
  const fixed=[];for(const b of result)if(!fixed.length||b.start>=fixed.at(-1).end)fixed.push(b);
  return fixed;
}
function build(slots,c){
  const pieces=segments(slots,c.profiles),plans=Object.create(null);
  for(const p of c.profiles){
    let selected=[],baseline=[],requested=0;
    if(p.strategy==='scheduled'){
      const core=pieces.filter(s=>inside(local(s.start).minute,p.core)&&s.price<=p.max);
      const candidates=slots.filter(s=>covers(s,p.windows)&&!overlaps(s,p.core)&&s.price<=p.max&&s.price<=p.extraMax);
      let left=p.extraHours*60*MIN;const extras=[];
      for(const s of [...candidates].sort((a,b)=>a.price-b.price||a.start-b.start)){if(s.end-s.start<=left){extras.push(s);left-=s.end-s.start;}}
      selected=[...core,...extras];requested=p.extraHours*60;
    }else if(p.strategy==='flexible'){
      const choices=blocks(slots,p);requested=p.hours*60;
      selected=[...choices].sort((a,b)=>a.price-b.price||a.start-b.start).slice(0,p.hours*60/p.block);baseline=choices.slice(0,selected.length);
    }else{
      const parent=plans[p.parent].periods;
      // Intersect intervals, including a parent block ending inside an hourly price interval.
      for(const s of pieces){if(!inside(local(s.start).minute,p.windows)||s.price>p.max)continue;for(const b of parent){const start=Math.max(s.start,b.start),end=Math.min(s.end,b.end);if(start<end)selected.push({...s,start,end});}}
    }
    const periods=selected.sort((a,b)=>a.start-b.start);
    const minutes=periods.reduce((sum,s)=>sum+(s.end-s.start)/MIN,0);
    const estimate=ps=>ps.reduce((sum,s)=>sum+(s.end-s.start)/3600000*p.watts/1000*s.price,0);
    plans[p.id]={periods,minutes,kwh:minutes/60*p.watts/1000,cost:estimate(periods),savings:p.strategy==='flexible'?estimate(baseline)-estimate(periods):null,requested,allocated:p.strategy==='scheduled'?periods.filter(s=>!inside(local(s.start).minute,p.core)).reduce((sum,s)=>sum+(s.end-s.start)/MIN,0):p.strategy==='flexible'?minutes:null};
  }
  return {slots,plans};
}
function state(now,c,plan){
  const m=local(now).minute,slot=plan?.slots.find(s=>now>=s.start&&now<s.end),valid=!!slot,consumers=Object.create(null);
  for(const p of c.profiles){
    let on=false,reason;
    const allowed=inside(m,p.windows),core=inside(m,p.core);
    if(!allowed)reason='Outside allowed window';
    else if(p.strategy==='dependent'&&!consumers[p.parent]?.on)reason='Parent not permitted';
    else if(!valid){on=p.fallback==='window'||(p.fallback==='core'&&core);reason='Price data unavailable — '+(on?'fallback permitted':'fallback off');}
    else if(slot.price>p.max&&p.strategy!=='flexible')reason='Above price ceiling';
    else{
      on=plan.plans[p.id].periods.some(s=>now>=s.start&&now<s.end);
      if(on)reason=p.strategy==='dependent'?'Parent permitted, price acceptable':p.strategy==='flexible'?'Selected low-cost block':core?'Core operating window':'Selected extra cheap interval';
      else reason=p.strategy==='flexible'?'Outside selected blocks':p.strategy==='scheduled'&&slot.price>p.extraMax&&!core?'Above extra price ceiling':'Outside planned periods';
    }
    consumers[p.id]={on,reason};
  }
  return {valid,price:slot?.price??null,spotPriceVat:slot?.spotPriceVat??null,consumers};
}
function indicator(now,c,plans){
  const i=c.indicator;
  if(!i.enabled||!inside(local(now).minute,i.windows))return {colour:'off',reason:'Outside indicator window'};
  const slots=plans.flatMap(p=>p?.slots??[]).sort((a,b)=>a.start-b.start);
  const current=average(slots,now,now+i.cycle);
  if(current===null)return {colour:'off',reason:'Current cycle price unavailable'};
  let best=current,bestStart=now,complete=true;
  const starts=[];for(let t=Math.ceil(now/Q)*Q;t<=now+i.wait;t+=Q)if(t>now)starts.push(t);
  if(i.wait>0&&!starts.includes(now+i.wait))starts.push(now+i.wait);
  for(const t of starts){const value=average(slots,t,t+i.cycle);if(value===null){complete=false;continue;}if(value<best){best=value;bestStart=t;}}
  const saving=current-best,colour=saving>=i.redSaving?'red':complete&&saving<=i.greenSaving&&current<=i.greenMax?'green':'blue';
  return {colour,current,best,bestStart,saving,complete,reason:colour==='red'?'A materially cheaper start is available':colour==='green'?'Economical to start now':!complete?'Future prices incomplete':'Acceptable; consider postponement'};
}
module.exports={config,parse,local,nextDay,build,state,indicator,average,priceSensorValue};
