# Godrej aer Smart Matic (Bluetooth air freshener)

Status (2026-12-03): protocol decoded from a static decompile of the vendor app (v2.6, versionCode 13); driver + screen on branch `godrej-aer`. **Not yet tried on the device.** Encoder output is byte-identical to the two public captures (spray now, stop).

## Identification

| | |
|---|---|
| Product | Godrej aer Smart Matic (dispenser + 225 ml can, 2,200 sprays; launched Feb 2020, India; 2 × AA) |
| App | "Godrej Aer Smart Matic", Android `com.godrejcp.aermatic` v2.6 (native Java/Kotlin), iOS id 1487789475 |
| OEM | **CWD** (`com.cwdin` BLE + "transcoder" libraries; friendly name "CWD"). Chip: **Telink** (TLSR, the app bundles a Telink OTA image and uses the Telink OTA service). |
| Advertised name | `Smart Matic` (the app lists any name containing "matic") |
| Auth | **None.** No bonding, no handshake, no key. A `DEFAULT_PASSKEY = 123456` constant and a provisioning message exist but the app never calls them. |

Existing public work (all partial): [buttplug.io STPIHKAL](https://buttplug.io/stpihkal/protocols/godrej/) / [stpihkal#163](https://github.com/buttplugio/stpihkal/issues/163) (two raw packets), [home-automation-india ESPHome page](https://home-automation-india.github.io/esphome/godrej-aer-smart-matic) (spray only). [Stella Smart](https://github.com/rcayadi/esphome-stella-smart) is a different Godrej Indonesia device with an unrelated protocol.

## GATT

Service `6e400000-b5a3-f393-e0a9-e50e24dcca9e`:

| UUID | Use |
|---|---|
| `6e400001-…` | **notify**: every reply (the public pages call this the write char; it isn't) |
| `6e400002-…` | provisioning write (unused) |
| `6e400003-…` | **write without response**: all commands |
| `6e400004-…` | **write without response**: schedule list only |

Also present: Telink OTA service `00010203-0405-0607-0809-0a0b0c0d1911` / char `…2b12` (firmware update; not used by us). The app requests MTU 185; the status reply can be ~98 bytes, so at a 23-byte MTU it arrives in several notifications (our link reassembles by CBOR item).

## Message format

CBOR maps with 2-3 letter text keys, written by Jackson's CBOR generator: indefinite-length map `bf … ff`, arrays `9f … ff`, shortest-form ints. Every message has `mT` (type) and `mN` (number). The app sets `mN` to the reply type it expects (`mT + 50`); the device echoes `mN` and replies with `mT + 50` and `ack: 200` on success. Write type: without response.

| Command | mT | Fields | Char | Reply mT |
|---|---|---|---|---|
| Set clock | 102 | `eP` Unix seconds **always as 8-byte uint (`1b` + 8 bytes)**, `tZ` standard offset in minutes **west** of UTC (India `-330`), `tD` DST saving in ms | 0003 | 152 |
| Write schedules | 103 | `S`: array of `{ s: bytes(5) }` (below) | **0004** | 153 |
| Spray now / interval | 104 | `rI`: 0 = one spray; 10 / 20 / 40 = spray every N minutes (app's "interval" button cycles 10→20→40; power-on sends 10) | 0003 | 154 |
| Refill done | 105 | `rR: true` (new can; resets counters) | 0003 | 155 |
| Stop interval | 106 | `sS: true` (power off). Variant: `sS: n` stops schedule slot n (0-9, 128 = current, 255 = all) | 0003 | 156 |
| Status | 107 | — | 0003 | 157 |
| Remove all schedules | 108 | — | 0003 | 158 |
| Read schedules | 109 | — | 0003 | 159 |
| Set unique id | 110 | `uID` 8-byte uint (app writes `System.currentTimeMillis()` at first pairing; used only by the app to recognise "its" device) | 0003 | 160 |
| Get unique id | 111 | — | 0003 | 161 |
| Restart schedule | 112 | `rS: n` (as `sS: n`) | 0003 | 162 |
| Test LED | 113 | — | 0003 | 163 |
| Get clock | 114 | — | 0003 | 164 |
| Provision | 101 | `dN` name, `pK` passkey | 0002 | 151 (never used) |

Examples: spray now `bf 62 6d 54 18 68 62 6d 4e 18 9a 62 72 49 00 ff`; stop `bf 62 6d 54 18 6a 62 6d 4e 18 9c 62 73 53 f5 ff`.

### Schedules

`s = [days, startHour, startMinute, repeatCount, interval]`; days bits Mon `0x40`, Tue `0x20`, Wed `0x10`, Thu `0x08`, Fri `0x04`, Sat `0x02`, Sun `0x01`. The device sprays every `interval` minutes from the start time, `repeatCount = (end − start) / interval` times. End must be after start on the same day: windows over midnight are split into two slots (the second on the following days). The app always sends "remove all" (108), waits 3 s, then the full list (103). Up to 10 slots in firmware terms (the app UI allows 12). Read-back (159) returns the same `S` list.

### Status reply (157)

The app parses it at **fixed byte offsets** (key names never appear in the app), in two layouts by length. Confidence: high that these are the offsets the shipping app uses; key names unknown (our link logs the full CBOR decode so the first real reply will show them).

| Field | < 83 bytes | ≥ 83 bytes |
|---|---|---|
| mT / mN / ack | byte 5 / 10 / 16 | same |
| battery (mV, uint32) | 21-24 | 21-24 |
| firmware | byte 29 as digits, `126` → "1.26" | bytes 29-36 ASCII |
| current status | byte 34 | byte 41 |
| spray-now counts (interval 0/10/20/40), uint16 | 44, 47, 50, 53 | 51, 54, 57, 60 |
| schedule counts (10/20/40) | 60, 63, 66 | 67, 70, 73 |
| button counts (10/20/40) | 73, 76, 79 | 80, 83, 86 |
| structure version | — | bytes 92-97 ASCII |

- **Battery**: millivolts. App: < 2700 "danger", 2700-2799 low-battery notification, ≥ 2800 fine.
- **Can level**: total sprays = sum of the ten counters; level % = (2200 − total) / 2200. App notifies at ≤ 7 % and ≤ 5 %. "Reset level" sends 105.
- **Current status**: 111 = idle; 112/113/114, 121/122/123, 131/132/133 = spraying every 10/20/40 min. The app maps these only to the interval; the 11x/12x/13x split matching the app/schedule/button counters is our inference (medium confidence).
- 161 (uid) and 164 (clock): value is an 8-byte uint at bytes 22-29.

### App flow (for reference)

First pairing: connect → MTU 185 → subscribe 0001 → set clock → get uid → set uid if none → status. Each later connect: get uid (checks it matches), status after 3 s, clock after 6 s. Firmware update via Telink OTA if version ≠ "1.26" (we don't do OTA).

## Live House driver (branch `godrej-aer`)

- `web/js/drivers/godrej-aer/cbor.js` — tiny CBOR codec (+ forced 8-byte uints).
- `web/js/drivers/godrej-aer/protocol.js` — UUIDs, command builders, schedule encode/decode, reply parsing (CBOR + app offsets), battery/refill helpers.
- `web/js/drivers/godrej-aer/ble.js` — `AerLink`: picker (name prefix "Smart Matic"/"Smart", or service), reconnect with backoff, write queue (without response), notification reassembly, `request()` waiting for `mT + 50`.
- `web/js/drivers/godrej-aer/driver.js` — `AerSmartMatic` (`type 'air-freshener'`, `capabilities.brightness = false`): `spray()`, `setInterval(0|10|20|40)`, `setPower(on)` (on = last interval), `refresh()`, `refillDone()`, `syncClock()`, `readSchedules()`, `writeSchedules(list)`, `testLed()`; status + clock on connect, status poll every 60 s, optional idle disconnect. It never writes the unique id, so the Godrej app keeps recognising the device.
- `web/js/ui/airfreshener.js` — Spray now + power, interval (Off/10/20/40), status (can level, battery volts, last spray, firmware, refresh, "New can fitted"), schedules editor (read / add / remove / save), settings sheet (name, room, idle disconnect, sync clock, blink LED, log, forget).
- Shared files touched minimally: `registry.js` (entry, `available: true`), `main.js` (generic `addBleDevice(type)` pairer for non-bar types), `ui/home.js` (`actionTile` for devices with `capabilities.brightness === false`), `.gitignore` (APK folder). `sw.js` not changed (network-first; add the new files to its cache list when merging).

## Testing on the device

1. Close the Godrej app (one central at a time). Put fresh batteries in if the device is old.
2. Serve the branch locally (`cd web && python3 -m http.server 8742`) and open `http://localhost:8742` in Chrome (Mac) or Bluefy (iPhone). Web Bluetooth needs localhost or HTTPS.
3. Add device → Air freshener → pick "Smart Matic". The screen should fill in can level, battery and firmware within ~2 s. If not, open ⚙ → Log and copy it: the `rx` lines show the raw reply and its CBOR keys.
4. Try in order: Spray now (one spray) → 10 min (it sprays and starts the interval) → Off → Refresh (status should read Off). Then add a schedule a few minutes ahead with 10 min interval, Save, Read from device, and wait for it to spray.
5. Things to confirm and report: status offsets (battery volts plausible, firmware "1.26"-ish, can level sane), whether `currentStatus` changes 111 → 112/113/114, schedule read-back, clock (`getTime` not wired in the UI; check the device sprays at the scheduled minute).
