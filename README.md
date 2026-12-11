# Homebridge Nordpool2

A Swedish electricity-price scheduler for Homebridge. It exposes permissions, current spot price and an appliance-start recommendation. It does not directly control physical appliances or observe their actual consumption. It can coexist with homebridge-nordpool-baltics.

## Install / upgrade

Requires Node.js 20+ and Homebridge 1.8+ or 2.x. On a standard system-wide npm installation:

```sh
sudo npm install -g --allow-git=all https://github.com/hasselmus/homebridge-nordpool2.git
sudo hb-service restart
```

Use the existing Homebridge Node/npm installation and prefix. Back up config.json before changes.

## Configuration

Configure the Nordpool2 platform using the Homebridge settings interface or by editing its entry in config.json. See [examples/lund.json](examples/lund.json) for a complete configuration example with three consumers, an appliance-start indicator and a dashboard. Adapt the example to your own installation. The settings UI has not yet been independently tested.

Define your consumers in the `consumers` array. Each consumer has a stable `id`, display name, strategy, nominal `powerWatts` for estimates, allowed windows and a missing-price fallback. Keep IDs unchanged when renaming consumers to preserve their HomeKit accessory identities. Removing a consumer unregisters its accessory and can invalidate associated automations. Use an explicit empty array (`"consumers": []`) for indicator-only operation. Times use Europe/Stockholm; windows are HH:MM-HH:MM strings, end exclusive, with 24:00 allowed as the end. Split overnight windows at midnight.

| Strategy | Parameters |
| --- | --- |
| scheduled | windows, coreWindows (defaults to all allowed windows), maxPriceSek, optional extraHours and extraMaxSek |
| flexible | windows, hours per calendar day, blockMinutes, optional maxPriceSek (block-average ceiling) |
| dependent | parent (another consumer ID), optional windows and maxPriceSek |

Scheduled core windows have exact minute boundaries. Optional extra hours are selected from whole eligible quarter-hours outside core windows, cheapest first, subject to both ceilings. Flexible loads select the cheapest eligible fixed non-overlapping blocks, anchored at each allowed window's start; windows must align with quarter hours and the daily quota must be a whole multiple of blockMinutes. Partial blocks and DST-distorted blocks are excluded. A ceiling or short window can reduce the allocation below its target. A dependent load follows the parent's permission, subject to its own window and price ceiling. Dependency cycles and duplicate/reserved IDs are rejected.

All price limits use the marginal price = spot SEK/kWh × priceMultiplier + priceAdderSek. Defaults are 1.25 and 0, including VAT but not other tariff components. Omitted or null ceilings mean unlimited. Fallback is off, core (core windows only), or window (all allowed windows). Dependent fallback still requires the parent to be permitted. Choose fallbacks with the physical appliance's requirements in mind. For a dehumidifier, retain its internal humidistat and native Active control; never defeat independent humidity or electrical safety measures.

Operating quotas are calendar-day based. Rolling multi-day quotas and actual runtime feedback are not implemented.

## HomeKit automations

Each consumer exposes Nordpool2 <name> Permit (occupancy sensor). Occupied means permission to operate, not measured operation. Create occupied → ON and unoccupied → OFF automations with any necessary external conditions (TV, manual overrides, etc.). Preserve independent safety rules. Remove competing price/schedule writers only after testing the new rules. The optional Nordpool2 Reconcile switch pulses ON every five minutes; use it for periodic reconciliation only if you want automatic recovery from missed transitions and are willing to override manual changes.

Nordpool2 also exposes Price Data Valid and Price SEK incl VAT accessories. The light sensor shows raw spot price × 1.25, rounded to two decimals, with lux as a proxy for SEK/kWh. Zero/negative prices are clipped to 0.0001 lux, unavailable data produces a read error. The dashboard retains signed prices. The sensor is independent of the scheduling tariff multiplier and adder.

### Appliance-start indicator (e.g. a colour-adjustable lamp)

The indicator is enabled by default, with a display window of 08:00–22:00, representative cycle 2 hours and maximum suggested wait 6 hours. It calculates the time-weighted average marginal price for starting a constant-power cycle now, compared with later quarter-hour starts and the end of the wait horizon. Green requires a full look-ahead, savings from waiting no more than 0.20 SEK/kWh and current cycle price no more than 3 SEK/kWh. Red indicates savings of at least 0.50 SEK/kWh; blue is the intermediate case, including incomplete look-ahead where red cannot be established. Off means outside the display window, disabled, or unavailable current-cycle prices. This is a representative load model, not an appliance-specific consumption forecast.

Create four automations, each triggered only when its respective sensor detects occupancy:

| Sensor | Lamp action |
| --- | --- |
| Nordpool2 Appliance Start Green | ON, green |
| Nordpool2 Appliance Start Blue | ON, blue |
| Nordpool2 Appliance Start Red | ON, red |
| Nordpool2 Appliance Start Off | OFF |

Do not trigger on the unoccupied transition. Only one colour/off sensor is asserted at a time. Avoid competing lamp price automations and manually synchronise the lamp to the initial active indicator state. The indicator can recommend a later start outside its display window; the display window is not a restriction on appliance starts. It does not start appliances automatically.

## Dashboard

Add to the Nordpool2 platform configuration:

```json
"dashboard": {
  "enabled": true,
  "host": "0.0.0.0",
  "port": 8791
}
```

Restart and visit http://YOUR-HOMEBRIDGE-HOST:8791/. Default binding is 127.0.0.1, dashboard disabled. With loopback binding, use an SSH tunnel to access remotely. Binding 0.0.0.0 exposes a read-only, unauthenticated HTTP dashboard on the network; use only on a trusted LAN, never forward its port publicly. The dashboard refreshes every 15 seconds and shows signed VAT-inclusive spot price, marginal price, current permissions and reasons, next known transitions, today's and tomorrow's charts and estimated costs. Flexible-load savings compare the same selected duration with the earliest eligible blocks, not actual historical bills. Power estimates assume full nominal power while permitted.

## Prices and persistence

[Elpriset just nu](https://www.elprisetjustnu.se/elpris-api) supplies Swedish prices in SEK; quarter-hour timestamps are retained and hourly data, if supplied, is expanded into equal-price quarters. Today is retrieved when needed, tomorrow from 13:00 local time with five-minute retries until available. Current-day operation does not wait for tomorrow. Validated raw daily prices are cached in Homebridge's storage directory (nordpool2-prices-SE4.json or the configured area) via atomic replacement. Plans are rebuilt from those prices after restart so changed configuration takes effect. At midnight the cached tomorrow plan becomes today's plan. The consumer quotas remain calendar-day based; the appliance-start calculation can cross midnight when prices exist. If data is unavailable, individual configured fallback policies apply and incomplete forecasts are labelled. Plans and permissions are refreshed at 15-second intervals; network fetching can delay a transition. A single platform instance per Homebridge deployment is supported.

## Development

No third-party runtime dependencies. Run `npm test` to execute the legacy, generic scheduler and mocked platform regression tests. v0.2.0 was checked using synthetic prices, a mocked Homebridge API, cache and provider, and dashboard JavaScript syntax checking; live Homebridge, live provider and browser rendering have not been independently tested.
