# Homebridge Nordpool2

A Swedish electricity-price scheduling companion for Homebridge. It runs alongside homebridge-nordpool-baltics rather than replacing it, so existing Nordpool accessories and automation references need not change. It does not import the upstream Git history or source code.

## Installation (test deployment)

Requires Node.js 20+ and Homebridge 1.8+ or 2.x. Use the existing Homebridge host and its normal plugin installation method. For a standard system-wide npm installation:

```sh
sudo npm install -g https://github.com/hasselmus/homebridge-nordpool2.git
```

For a Homebridge-managed Node installation, use the matching npm executable and prefix; do not install another Node version. Do not remove the old plugin. A Homebridge restart is required to load the new platform. Add the following object to the existing platforms array (do not replace the rest of config.json):

```json
{
  "platform": "Nordpool2",
  "name": "Nordpool2",
  "area": "SE4",
  "lightWindow": ["08:20", "21:00"],
  "coreWindows": [["08:20", "09:20"], ["18:30", "21:00"]],
  "extraHours": 2,
  "extraMaxSek": 1.5,
  "baseMaxSek": null,
  "boostMaxSek": 3,
  "dryWindow": ["08:00", "20:00"],
  "dryHours": 6,
  "dryBlockHours": 2,
  "priceMultiplier": 1.25,
  "priceAdderSek": 0
}
```

All defaults above are starting values, not established plant or humidity requirements. Prices are SEK/kWh, calculated as raw spot price times priceMultiplier plus priceAdderSek. The default adds VAT but not other variable tariff components; enter your marginal costs as appropriate. Null price caps mean unlimited. Core windows retain their exact minute boundaries. Extra illumination selects up to extraHours from the cheapest eligible quarter-hours in lightWindow, excluding core windows, subject to extraMaxSek and baseMaxSek. SuperSpot is permitted only alongside panels and below boostMaxSek. Tefnut selects the cheapest fixed, non-overlapping dryBlockHours blocks within dryWindow, up to dryHours, regardless of absolute price. Dry window start/end and block sizes must be whole hours; window length and dryHours must be divisible by dryBlockHours. All windows use Swedish local time and do not cross midnight. Tefnut is intended to be controlled via its native Active characteristic, not by interrupting mains power.

## HomeKit integration

Four read-only occupancy sensors, one light sensor and one momentary switch are exposed:

- Nordpool2 Panels Permit
- Nordpool2 SuperSpot Permit
- Nordpool2 Tefnut Permit
- Nordpool2 Price Data Valid
- Nordpool2 Reconcile (ON pulse every five minutes)
- Nordpool2 Price SEK incl VAT (current spot price as a virtual light sensor)

The price sensor publishes the current interval's raw Swedish spot price multiplied by 1.25 (25% VAT), in SEK/kWh, rounded to two decimal places. For example, 1.25 lux represents 1.25 SEK/kWh including VAT. It is independent of the configurable scheduling price multiplier and adder, which may include additional tariff components. It updates on the existing 15-second evaluation loop, without additional API calls. HomeKit still labels the value lux and may round it for display. Zero and negative prices are represented by the minimum light level (0.0001 lux); the signed VAT-inclusive value remains in the log and scheduling calculations are unchanged. If prices are unavailable, the sensor reports a read error instead of inventing a low price; use Price Data Valid to guard any price-based automation. This is a new stable accessory UUID; existing accessory identities and automations are unchanged.

Occupancy detected means permitted, not that the physical appliance is operating. The plugin cannot observe the TV, actual light output, humidity or appliance run time. It does not directly command any existing HomeKit accessory. First observe sensors and log without changing existing automations.

For cutover, create a Home automation triggered by Reconcile turning ON, converted to a shortcut with the following logic:
- If TV active: turn both panels and SuperSpot OFF.
- Otherwise: set both panels to Panels Permit; set SuperSpot to SuperSpot Permit.
- Set Tefnut Active to Tefnut Permit (its own humidity controller remains responsible for cycling).
Use separate IF/Otherwise branches and explicit ON/OFF actions in Apple Home. Keep an immediate TV-on OFF automation and a TV-off reevaluation if desired. Five-minute pulses allow recovery after a missed transition or TV-off, provided HomeKit executes the shortcut. For immediate schedule transitions, use sensor state-change triggers as well; do not create competing writers. Remove or disable old price/schedule/panel coupling rules affecting these loads only after verifying the replacement. Keep independent lighting, security and humidity safety rules, but resolve any conflicts with the new desired-state policy; in particular never allow the reconciliation shortcut to defeat a deliberate manual or safety override. The plugin has no access to actual appliance states and cannot track missed runtime or compensate automatically.

If prices are missing, core panels remain permitted, boost and extra lighting are denied, and Tefnut is permitted throughout its daytime window if dryHours is nonzero. No permission is issued for Tefnut outside its daytime window. The device's own humidistat must be configured appropriately; price optimisation is not a substitute for humidity monitoring. Fixed blocks are planned once per day; no real-time usage feedback or guarantee of runtime. No absolute price limit for Tefnut in this initial version. Restarting Homebridge causes a fresh plan download. On internet failure after a successful download, the in-memory current-day plan remains usable.

## Data and development

Price data: [Elpriset just nu](https://www.elprisetjustnu.se/elpris-api), republishing ENTSO-E prices converted to SEK. No API key; prices may differ slightly from official settlement values. Timestamped quarter-hour intervals are retained, including DST days. Price data is fetched on startup/day rollover and retried every five minutes if unavailable. Permissions are reevaluated every 15 seconds. No third-party npm runtime dependencies.

```sh
npm test
```

Initial release: pure planner synthetic checks performed, but Homebridge runtime and live provider integration not yet validated. No automated installation or migration is performed.
