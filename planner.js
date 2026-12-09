'use strict';
module.exports = (function plannerSource() {
  const fmt = new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Stockholm",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  function local(t){const p=Object.fromEntries(fmt.formatToParts(t).map(x=>[x.type,x.value]));return {day:`${p.year}-${p.month}-${p.day}`,minute:Number(p.hour)*60+Number(p.minute)};}
  function minute(s){if(typeof s!=="string"||!/^([01]\d|2[0-3]):[0-5]\d$/.test(s))throw Error("Invalid time: "+s);const [h,m]=s.split(":").map(Number);return h*60+m;}
  function range(a){if(!Array.isArray(a)||a.length!==2)throw Error("Window must have start and end");const r=a.map(minute);if(r[0]>=r[1])throw Error("Window must stay within one day");return r;}
  function num(v,min,max,label){if(typeof v!=="number"||!Number.isFinite(v)||v<min||v>max)throw Error("Invalid "+label);return v;}
  function config(c={}){
    const area=c.area??"SE4";if(!/^SE[1-4]$/.test(area))throw Error("Invalid Swedish area");
    const light=range(c.lightWindow??["08:20","21:00"]);
    const core=(c.coreWindows??[["08:20","09:20"],["18:30","21:00"]]).map(range);
    if(core.some(w=>w[0]<light[0]||w[1]>light[1])||!core.length)throw Error("Core windows must be inside lightWindow");
    const dry=range(c.dryWindow??["08:00","20:00"]);
    const block=num(c.dryBlockHours??2,1,6,"dryBlockHours")*60;
    const dryHours=num(c.dryHours??6,0,24,"dryHours");
    if(!Number.isInteger(block/60)||dry[0]%60||dry[1]%60||!Number.isInteger(dryHours*60/block)||dryHours*60>dry[1]-dry[0])throw Error("Dry windows and blocks must be whole hours; dryHours must fit as whole blocks");
    if((dry[1]-dry[0])%block)throw Error("dryWindow must contain whole dry blocks");
    const cap=(v,d,l)=>v===null?Infinity:num(v??d,-100,100,l);
    return {area,light,core,dry,block,dryHours,extraMinutes:num(c.extraHours??2,0,12,"extraHours")*60,extraMax:cap(c.extraMaxSek,1.5,"extraMaxSek"),boostMax:cap(c.boostMaxSek,3,"boostMaxSek"),baseMax:cap(c.baseMaxSek??null,0,"baseMaxSek"),mult:num(c.priceMultiplier??1.25,0,5,"priceMultiplier"),add:num(c.priceAdderSek??0,-10,20,"priceAdderSek")};
  }
  function parse(rows,day,c){
    if(!Array.isArray(rows)||![23,24,25,92,96,100].includes(rows.length))throw Error("Unexpected price count");
    const slots=rows.map(r=>{const start=Date.parse(r.time_start),end=Date.parse(r.time_end),raw=r.SEK_per_kWh;if(!Number.isFinite(start)||!Number.isFinite(end)||![900000,3600000].includes(end-start)||typeof raw!=="number"||!Number.isFinite(raw))throw Error("Invalid price interval");return {start,end,price:raw*c.mult+c.add,spotPriceVat:raw*1.25};}).sort((a,b)=>a.start-b.start);
    if(local(slots[0].start).day!==day||local(slots[0].start).minute!==0||local(slots.at(-1).end).day===day||local(slots.at(-1).end).minute!==0||slots.some((s,i)=>i>0&&s.start!==slots[i-1].end))throw Error("Incomplete price day");
    return slots;
  }
  const inWindow=(m,w)=>m>=w[0]&&m<w[1];
  function build(slots,c){
    const extra=[];
    const candidates=slots.filter(s=>{const m=local(s.start).minute, e=m+(s.end-s.start)/60000;return m>=c.light[0]&&e<=c.light[1]&&!c.core.some(w=>m<w[1]&&e>w[0])&&s.price<=c.extraMax;}).sort((a,b)=>a.price-b.price||a.start-b.start);
    let remaining=c.extraMinutes;
    for(const s of candidates){const n=(s.end-s.start)/60000;if(n<=remaining){extra.push(s);remaining-=n;}}
    const blocks=[];
    for(let m=c.dry[0];m+c.block<=c.dry[1];m+=c.block){
      const parts=slots.filter(s=>{const k=local(s.start).minute;return k>=m&&k<m+c.block;});
      const minutes=parts.reduce((sum,s)=>sum+(s.end-s.start)/60000,0);
      if(minutes===c.block)blocks.push({start:m,end:m+c.block,price:parts.reduce((sum,s)=>sum+s.price*(s.end-s.start)/60000,0)/minutes});
    }
    const dry=blocks.sort((a,b)=>a.price-b.price||a.start-b.start).slice(0,c.dryHours*60/c.block);
    return {slots,extra,dry};
  }
  function state(now,c,plan){
    const m=local(now).minute;
    const slot=plan?.slots.find(s=>now>=s.start&&now<s.end);
    const valid=!!slot;
    const core=c.core.some(w=>inWindow(m,w));
    const extra=valid&&plan.extra.some(s=>now>=s.start&&now<s.end);
    const panels=(core||extra)&&(!valid||slot.price<=c.baseMax);
    const boost=panels&&valid&&slot.price<=c.boostMax;
    // In absence of prices, retain daytime availability for humidity control.
    const dry=valid?plan.dry.some(b=>m>=b.start&&m<b.end):c.dryHours>0&&inWindow(m,c.dry);
    return {panels,boost,dry,valid,price:slot?.price??null,spotPriceVat:slot?.spotPriceVat??null};
  }
  // Light sensors require a non-negative, strictly positive HAP reading.
  // Never confuse unavailable data with a cheap price.
  function priceSensorValue(price){
    return Number.isFinite(price)?Math.max(0.0001,Math.min(100000,Math.round(price*100)/100)):null;
  }
  return {local,config,parse,build,state,priceSensorValue};
})();
