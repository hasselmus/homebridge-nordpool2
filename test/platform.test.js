'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const scheduler=require('../scheduler');
const source=fs.readFileSync(path.join(__dirname,'../index.js'),'utf8');
test('platform registers stable sensors, fetches tomorrow, persists and restores plans',async()=>{
  let now=Date.parse('2026-12-11T14:00:00+01:00'),calls=[],disk=new Map(),registered=[],removed=[];
  class Characteristic {
    updateValue(v){this.value=v;return this;}
    onGet(fn){this.get=fn;return this;}
    onSet(fn){this.set=fn;return this;}
  }
  class Service{
    constructor(){this.c=new Map();}
    getCharacteristic(key){if(!this.c.has(key))this.c.set(key,new Characteristic());return this.c.get(key);}
    setCharacteristic(k,v){this.getCharacteristic(k).updateValue(v);return this;}
    updateCharacteristic(k,v){return this.setCharacteristic(k,v);}
  }
  class Accessory{
    constructor(name,id){this.displayName=name;this.UUID=id;this.services=new Map([['AccessoryInformation',new Service()]]);}
    getService(key){return this.services.get(key);}
    addService(key){const s=new Service();this.services.set(key,s);return s;}
  }
  const api={
    user:{storagePath:()=>'/virtual'},hap:{uuid:{generate:x=>x},Service:{AccessoryInformation:'AccessoryInformation',OccupancySensor:'OccupancySensor',LightSensor:'LightSensor',Switch:'Switch'},Characteristic:new Proxy({}, {get:(_,key)=>key})},
    platformAccessory:Accessory,on:()=>{},registerPlatformAccessories:(n,p,a)=>registered.push(...a),unregisterPlatformAccessories:(n,p,a)=>removed.push(...a),
    registerPlatform:(name,cls)=>{api.Platform=cls;}
  };
  const log={info:()=>{},warn:()=>{},error:()=>{}};
  const fakeFs={
    async readFile(p){if(!disk.has(p))throw Object.assign(Error('Missing'),{code:'ENOENT'});return disk.get(p);},
    async writeFile(p,d){disk.set(p,d);},
    async rename(a,b){disk.set(b,disk.get(a));disk.delete(a);},
    async unlink(p){disk.delete(p);}
  };
  const mockFetch=async url=>{
    calls.push(url);const day=url.includes('12-12_')?'2026-12-12':'2026-12-11',start=Date.parse(day+'T00:00:00+01:00');
    return {ok:true,json:async()=>Array.from({length:96},(_,i)=>({time_start:new Date(start+i*900000).toISOString(),time_end:new Date(start+(i+1)*900000).toISOString(),SEK_per_kWh:day==='2026-12-11'?2:.2}))};
  };
  const context={module:{exports:{}},require:n=>n==='./scheduler'?scheduler:n==='node:fs/promises'?fakeFs:n==='node:path'?path:n==='./dashboard'?{start:()=>{throw Error('Dashboard unexpectedly enabled');}}:(()=>{throw Error(n)})(),Date:class extends Date{static now(){return now;}},fetch:mockFetch,AbortSignal:{timeout:()=>undefined},process:{pid:1},setInterval:()=>1,clearInterval:()=>{},setTimeout:()=>1,clearTimeout:()=>{}};
  vm.runInNewContext(source,context);context.module.exports(api);
  const a=new api.Platform(log,{area:'SE4'},api);
  async function settle(p){for(let i=0;p.running&&i<500;i++)await Promise.resolve();assert.equal(p.running,false);}
  await a.start();await settle(a);
  assert.equal(calls.length,2);
  assert.equal(a.plans.size,2);
  assert.equal(registered.length,10);
  assert.ok(registered.some(x=>x.UUID==='homebridge-nordpool2:panels'));
  assert.ok(registered.some(x=>x.UUID==='homebridge-nordpool2:boost'));
  assert.ok(registered.some(x=>x.UUID==='homebridge-nordpool2:dry'));
  assert.equal([...a.indicatorSensors.values()].filter(s=>s.getCharacteristic('OccupancyDetected').value===1).length,1);
  assert.equal(a.status().days[1].available,true);
  assert.equal(a.priceReading,2.5);
  const b=new api.Platform(log,{area:'SE4'},api);for(const accessory of registered)b.configureAccessory(accessory);
  await b.start();await settle(b);
  assert.equal(calls.length,2);assert.equal(registered.length,10);assert.equal(removed.length,0);
  now=Date.parse('2026-12-11T23:00:00+01:00');await b.tick();
  assert.equal(b.indicatorSensors.get('off').getCharacteristic('OccupancyDetected').value,1);
  now=Date.parse('2026-12-12T00:00:00+01:00');await b.tick();
  assert.equal(b.priceReading,0.25);assert.equal(calls.length,2);
});
