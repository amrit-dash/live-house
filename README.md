# Live House

Control the smart devices in your home from one web app. No vendor app, no account, no server needed for Bluetooth devices.

The first supported device is a **ZENGGE LEDnetWF addressable LED bar/strip** (product `0xA3`, "Symphony", WS2812B), driven straight from the browser over Web Bluetooth.

**Live app:** https://live-house-app.web.app

## What it does

- Home screen with every device, grouped by room: power, brightness and a live preview per tile.
- LED bar: colour, 100 built-in effects, dynamic multi-step scenes (fire, ocean, aurora, storm, police…), music mode (bar's own mic or your phone/laptop mic), and a per-LED painter.
- One brightness control for every mode.
- Share your setup with flatmates through a link (names, rooms, saved scenes, favourites).
- Installable PWA.

## Use it

- **Mac / Windows / Android:** open the app in Chrome or Edge.
- **iPhone:** iOS Safari has no Web Bluetooth. Use the free **Bluefy** browser.
- The bar accepts one connection at a time: close the ZENGGE app first.

## Run locally

```bash
cd web && python3 -m http.server 8765
```

Open http://localhost:8765 (Web Bluetooth needs `localhost` or HTTPS).

## Project layout

```
web/                      the app (static, no build step)
  js/core/                store, audio engine, LED bar renderer
  js/drivers/             one folder per device type; zengge/ = LED bar protocol, BLE transport, scenes
  js/ui/                  screens
docs/REDESIGN.md          architecture + verified protocol notes
tools/                    Python (bleak) scripts used to reverse-engineer and test the bar
capture/                  camera rig used to record and decode the bar's effects
```

## Adding a device type

Write a driver in `web/js/drivers/<type>/driver.js` (connect, state, power, brightness, apply) and register it in `web/js/drivers/registry.js` with a UI module. See `docs/REDESIGN.md`.

## Protocol notes

Packet framing, fragmentation, and every command we verified on hardware are documented in `docs/REDESIGN.md` and `web/js/drivers/zengge/protocol.js`. Credit to [8none1/lednetwf_ble](https://github.com/8none1/lednetwf_ble) and [flux_led](https://github.com/Danielhiversen/flux_led) for prior protocol research.

Not affiliated with ZENGGE.

## License

MIT
