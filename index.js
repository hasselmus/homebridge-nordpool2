'use strict';
const planner = require('./planner');
const NAME = 'homebridge-nordpool2';
const PLATFORM = 'Nordpool2';
const outputs = {
  panels: 'Nordpool2 Panels Permit',
  boost: 'Nordpool2 SuperSpot Permit',
  dry: 'Nordpool2 Tefnut Permit',
  valid: 'Nordpool2 Price Data Valid',
};
class Platform {
  constructor(log, config, api) {
    this.log = log; this.api = api; this.cache = new Map(); this.sensors = new Map();
    this.stopped = false; this.running = false; this.lastAttempt = 0;
    this.lastPulse = -1; this.plan = null; this.day = null;
    this.settings = planner.config(config);
    api.on('didFinishLaunching', () => this.start());
    api.on('shutdown', () => {this.stopped = true; clearInterval(this.timer); clearTimeout(this.pulseTimer);});
  }
  configureAccessory(accessory) { this.cache.set(accessory.UUID, accessory); }
  accessory(key, label, type) {
    const {hap} = this.api;
    const id = hap.uuid.generate(NAME + ':' + key);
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
  start() {
    const {Service, Characteristic} = this.api.hap;
    for (const [key,label] of Object.entries(outputs)) {
      this.sensors.set(key,this.accessory(key,label,Service.OccupancySensor));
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
    this.tick().catch(e=>this.log.error(String(e)));
    this.timer = setInterval(()=>this.tick().catch(e=>this.log.error(String(e))),15000);
  }
  publish(now) {
    if (this.stopped) return;
    const {Characteristic} = this.api.hap;
    const state = planner.state(now,this.settings,this.plan);
    for (const [key,service] of this.sensors) {
      service.updateCharacteristic(Characteristic.OccupancyDetected,state[key]?1:0);
    }
    const reading = planner.priceSensorValue(state.spotPriceVat);
    if (reading !== this.priceReading) {
      this.priceReading = reading;
      this.priceSensor.updateValue(reading === null ? new Error('Current spot price unavailable') : reading);
    }
    const fingerprint = JSON.stringify(state);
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
  async tick() {
    if(this.running||this.stopped)return;
    this.running=true;
    try {
      const now=Date.now(), day=planner.local(now).day;
      if(this.day!==day){this.day=day;this.plan=null;this.lastAttempt=0;}
      if(!this.plan && now-this.lastAttempt>=300000){
        this.lastAttempt=now;
        try {
          const [year,month,date]=day.split('-');
          const url='https://www.elprisetjustnu.se/api/v1/prices/'+year+'/'+month+'-'+date+'_'+this.settings.area+'.json';
          const response=await fetch(url,{signal:AbortSignal.timeout(10000)});
          if(!response.ok)throw Error('HTTP '+response.status);
          const slots=planner.parse(await response.json(),day,this.settings);
          if(this.stopped||planner.local(Date.now()).day!==day)return;
          this.plan=planner.build(slots,this.settings);
          this.log.info('Day plan '+day+': extra lighting '+this.plan.extra.map(s=>new Date(s.start).toISOString()).join(', ')+'; Tefnut blocks (local minute): '+JSON.stringify(this.plan.dry));
        } catch(e){this.log.warn('Price unavailable; daytime fallback in use. '+String(e));}
      }
      if(planner.local(Date.now()).day===day)this.publish(Date.now());
    } finally {this.running=false;}
  }
}
module.exports = api => api.registerPlatform(PLATFORM, Platform);
