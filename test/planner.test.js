'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const p=require('../planner');
const t=Date.parse('2026-12-09T00:00:00+01:00');
const rows=Array.from({length:96},(_,i)=>({time_start:new Date(t+i*900000).toISOString(),time_end:new Date(t+(i+1)*900000).toISOString(),SEK_per_kWh:i>=40&&i<56?0.2:4}));
const c=p.config();
const plan=p.build(p.parse(rows,'2026-12-09',c),c);
const at=h=>p.state(t+h*3600000,c,plan);
test('preserve core, shed boost at high price',()=>{assert.equal(at(8.5).panels,true);assert.equal(at(8.5).boost,false);assert.equal(at(9.4).panels,false);assert.equal(at(18.5).panels,true);});
test('select two cheap extra hours, six daytime dry hours',()=>{assert.equal(plan.extra.length,8);assert.equal(at(10.5).boost,true);assert.equal(plan.dry.length,3);assert.equal(at(22).dry,false);});
test('no-data fallback never runs at night',()=>{assert.equal(p.state(t+8.5*3600000,c,null).panels,true);assert.equal(p.state(t+8.5*3600000,c,null).boost,false);assert.equal(p.state(t+22*3600000,c,null).dry,false);});
test('reject incomplete day and invalid config',()=>{assert.throws(()=>p.parse(rows.slice(1),'2026-12-09',c));assert.throws(()=>p.config({dryHours:5}));});
test('DST days retain unique timestamp intervals',()=>{for(const [date,start,count] of [['2026-03-29','2026-03-29T00:00:00+01:00',92],['2026-10-25','2026-10-25T00:00:00+02:00',100]]){const s=Date.parse(start);const data=Array.from({length:count},(_,i)=>({time_start:new Date(s+i*900000).toISOString(),time_end:new Date(s+(i+1)*900000).toISOString(),SEK_per_kWh:0.5}));assert.equal(p.parse(data,date,c).length,count);}});

test('VAT-inclusive display price independent of tariff settings',()=>{
  const cfg=p.config({priceMultiplier:2,priceAdderSek:0.3});
  const pl=p.build(p.parse(rows,'2026-12-09',cfg),cfg);
  const state=p.state(t+10.5*3600000,cfg,pl);
  assert.equal(state.spotPriceVat,0.25);
  assert.ok(Math.abs(state.price-0.7)<1e-10);
  assert.equal(p.priceSensorValue(state.spotPriceVat),0.25);
  assert.equal(p.priceSensorValue(1.234),1.23);
  assert.equal(p.priceSensorValue(0),0.0001);
  assert.equal(p.priceSensorValue(-0.2),0.0001);
  assert.equal(p.priceSensorValue(null),null);
  assert.equal(p.priceSensorValue(p.state(t,cfg,null).spotPriceVat),null);
});
test('price updates exactly at the interval boundary',()=>{
  const cfg=p.config();
  const pl=p.build(p.parse(rows,'2026-12-09',cfg),cfg);
  assert.equal(p.state(t+10*3600000-1,cfg,pl).spotPriceVat,5);
  assert.equal(p.state(t+10*3600000,cfg,pl).spotPriceVat,0.25);
});
