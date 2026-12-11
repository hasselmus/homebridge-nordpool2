'use strict';
const planner = require('./scheduler');
const NAME = 'homebridge-nordpool2';
const PLATFORM = 'Nordpool2';
const fs = require('node:fs/promises');
const path = require('node:path');
const dashboard = require('./dashboard');
const colours = ['green','blue','red','off'];
const colourKey = c => 'indicator'+c[0].toUpperCase()+c.slice(1);
const label = c => c[0].toUpperCase()+c.slice(1);
class Platform {
  constructor(log, config, api) {
    this.log = log; this.api = api; this.cache = new Map(); this.sensors = new Map();
    this.stopped = false; this.running = false; this.lastAttempt = 0;
    this.lastPulse = -1; this.plans = new Map(); this.rows = new Map(); this.attempts = new Map(); this.day = null; this.used = new Set();
    this.settings = planner.config(config);
    this.cachePath = path.join(api.user.storagePath(),'nordpool2-prices-'+this.settings.area+'.json');
    this.explicitConsumers = config.consumers !== undefined;
    api.on('didFinishLaunching', () => this.start().catch(e=>this.log.error('Nordpool2 startup: '+String(e))));
    api.on('shutdown', () => {this.stopped = true; clearInterval(this.timer); clearTimeout(this.pulseTimer); this.server?.close();});
  }
  configureAccessory(accessory) { this.cache.set(accessory.UUID, accessory); }
  accessory(key, label, type) {
    const {hap} = this.api;
    const id = hap.uuid.generate(NAME + ':' + key);
    this.used.add(id);
    let accessory = this.cache.get(id);
    const fresh = !accessory;
    if (fresh) accessory = new this.api.platformAccessory(label, id);
    accessory.getService(hap.Service.AccessoryInformation)
      .setCharacteristic(hap.Characteristic.Manufacturer, 'Nordpool2')
      .setCharacteristic(hap.Characteristic.Model, 'Price permission')
      .setCharacteristic(hap.Characteristic.SerialNumber, id);
    const service = accessory.getService(type) || accessory.addService(type, label);
    if (fresh) this.api.registerPlatformAccessories(NAME, PLATFORM, [accessory]);
    return service;
  }
  async start() {
    const {Service, Characteristic} = this.api.hap;
    for (const p of this.settings.profiles) {
      this.sensors.set(p.id,this.accessory(p.id,'Nordpool2 '+p.name+' Permit',Service.OccupancySensor));
    }
    this.validSensor=this.accessory('valid','Nordpool2 Price Data Valid',Service.OccupancySensor);
    this.indicatorSensors=new Map();
    for(const c of colours){
      // Keep established indicator accessories even if the feature is disabled.
      if(this.settings.indicator.enabled||this.cache.has(this.api.hap.uuid.generate(NAME+':'+colourKey(c))))
        this.indicatorSensors.set(c,this.accessory(colourKey(c),'Nordpool2 Appliance Start '+label(c),Service.OccupancySensor));
    }
    this.priceSensor = this.accessory('spotPriceVat','Nordpool2 Price SEK incl VAT',Service.LightSensor)
      .getCharacteristic(Characteristic.CurrentAmbientLightLevel);
    this.priceReading = null;
    this.priceSensor.onGet(() => {
      if (this.priceReading === null) throw new Error('Current spot price unavailable');
      return this.priceReading;
    });
    this.priceSensor.updateValue(new Error('Current spot price unavailable'));
    this.ticker = this.accessory('ticker','Nordpool2 Reconcile',Service.Switch);
    this.ticker.getCharacteristic(Characteristic.On).onSet(() => {});
    this.ticker.updateCharacteristic(Characteristic.On,false);
    // Remove only explicitly retired consumers, never rename/recreate the retained IDs.
    if(this.explicitConsumers){
      const retired=[...this.cache].filter(([id])=>!this.used.has(id)).map(([,a])=>a);
      if(retired.length)this.api.unregisterPlatformAccessories(NAME,PLATFORM,retired);
    }
    await this.loadCache();
    if(this.stopped)return;
    if(this.settings.dashboard.enabled)this.server=dashboard.start(this.settings.dashboard,()=>this.status(),this.log);
    this.tick().catch(e=>this.log.error(String(e)));
    this.timer = setInterval(()=>this.tick().catch(e=>this.log.error(String(e))),15000);
  }
  publish(now) {
    if (this.stopped) return;
    const {Characteristic} = this.api.hap;
    const day=planner.local(now).day;
    const state = planner.state(now,this.settings,this.plans.get(day));
    const advice=planner.indicator(now,this.settings,[this.plans.get(day),this.plans.get(planner.nextDay(day))]);
    this.validSensor.updateCharacteristic(Characteristic.OccupancyDetected,state.valid?1:0);
    for (const [key,service] of this.sensors) {
      service.updateCharacteristic(Characteristic.OccupancyDetected,state.consumers[key].on?1:0);
    }
    // Clear other colours before asserting exactly one; only occupied
    // transitions should be used by the HomeKit colour automations.
    for(const [colour,service] of this.indicatorSensors)if(colour!==advice.colour)service.updateCharacteristic(Characteristic.OccupancyDetected,0);
    this.indicatorSensors.get(advice.colour)?.updateCharacteristic(Characteristic.OccupancyDetected,1);
    const reading = planner.priceSensorValue(state.spotPriceVat);
    if (reading !== this.priceReading) {
      this.priceReading = reading;
      this.priceSensor.updateValue(reading === null ? new Error('Current spot price unavailable') : reading);
    }
    const fingerprint = JSON.stringify({...state,indicator:advice.colour});
    if (fingerprint !== this.lastState) {
      this.log.info('Desired permits: '+fingerprint);
      this.lastState = fingerprint;
    }
    const pulse = Math.floor(now/300000);
    if (pulse !== this.lastPulse) {
      this.lastPulse = pulse;
      // Publish all permits first. A periodic pulse lets HomeKit reconcile
      // external TV state and recover from missed transitions.
      this.ticker.updateCharacteristic(Characteristic.On,true);
      clearTimeout(this.pulseTimer);
      this.pulseTimer=setTimeout(()=>{if(!this.stopped)this.ticker.updateCharacteristic(Characteristic.On,false);},3000);
    }
  }
  async loadCache(){
    try{
      const data=JSON.parse(await fs.readFile(this.cachePath,'utf8'));
      if(data.area!==this.settings.area)return;
      const today=planner.local(Date.now()).day;
      for(const day of [today,planner.nextDay(today)]){
        if(!data.days?.[day])continue;
        try{this.store(day,data.days[day]);}catch(e){this.log.warn('Ignoring invalid cached prices for '+day+': '+String(e));}
      }
    }catch(e){if(e.code!=='ENOENT')this.log.warn('Price cache: '+String(e));}
  }
  store(day,rows){
    const slots=planner.parse(rows,day,this.settings);
    const plan=planner.build(slots,this.settings);
    this.rows.set(day,rows);this.plans.set(day,plan);
    this.log.info('Plan '+day+': '+JSON.stringify(Object.fromEntries(Object.entries(plan.plans).map(([id,p])=>[id,{minutes:p.minutes,cost:p.cost}]))));
  }
  async saveCache(){
    const tmp=this.cachePath+'.'+process.pid+'.tmp';
    try{
      await fs.writeFile(tmp,JSON.stringify({area:this.settings.area,days:Object.fromEntries(this.rows)}),{mode:0o600});
      await fs.rename(tmp,this.cachePath);
    }catch(e){this.log.warn('Cannot save price cache: '+String(e));await fs.unlink(tmp).catch(()=>{});}
  }
  async fetchDay(day,now){
    if(this.plans.has(day)||now-(this.attempts.get(day)??0)<300000)return;
    this.attempts.set(day,now);
    try{
      const [year,month,date]=day.split('-');
      const url='https://www.elprisetjustnu.se/api/v1/prices/'+year+'/'+month+'-'+date+'_'+this.settings.area+'.json';
      const response=await fetch(url,{signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error('HTTP '+response.status);
      const rows=await response.json();
      if(this.stopped)return;
      this.store(day,rows);
      await this.saveCache();
    }catch(e){this.log.warn('Prices for '+day+' unavailable: '+String(e));}
  }
  async tick(){
    if(this.running||this.stopped)return;
    this.running=true;
    try{
      const now=Date.now(), {day,minute}=planner.local(now),tomorrow=planner.nextDay(day);
      if(this.day!==day){
        this.day=day;
        for(const map of [this.rows,this.plans,this.attempts])for(const k of map.keys())if(k!==day&&k!==tomorrow)map.delete(k);
      }
      await this.fetchDay(day,now);
      this.publish(Date.now());
      // The next day is normally published early afternoon. Retry only until
      // complete data is available; today's operation does not wait on it.
      if(minute>=13*60&&!this.plans.has(tomorrow)){
        await this.fetchDay(tomorrow,now);
        this.publish(Date.now());
      }
    }finally{this.running=false;}
  }
  status(){
    const now=Date.now(),day=planner.local(now).day,tomorrow=planner.nextDay(day);
    const state=planner.state(now,this.settings,this.plans.get(day));
    const advice=planner.indicator(now,this.settings,[this.plans.get(day),this.plans.get(tomorrow)]);
    const days=[day,tomorrow].map(date=>{
      const plan=this.plans.get(date);
      return {date,available:!!plan,slots:plan?.slots??[],consumers:plan?.plans??{}};
    });
    const consumers=this.settings.profiles.map(p=>{
      let next=null;
      const periods=days.flatMap(d=>d.consumers[p.id]?.periods??[]);
      const candidates=[...new Set(periods.flatMap(s=>[s.start,s.end]))].filter(t=>t>now).sort((a,b)=>a-b);
      if(state.valid){
        const current=state.consumers[p.id].on;
        next=candidates.find(t=>periods.some(s=>t>=s.start&&t<s.end)!==current)??null;
      }
      return {id:p.id,name:p.name,watts:p.watts,...state.consumers[p.id],next};
    });
    return {now,area:this.settings.area,price:state.price,spotPriceVat:state.spotPriceVat,valid:state.valid,advice,consumers,days};
  }
}
module.exports = api => api.registerPlatform(PLATFORM, Platform);
