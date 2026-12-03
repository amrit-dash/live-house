// Device driver registry: type -> { Driver, ui() }, plus the catalogue shown in "Add device".
import { ZenggeBar } from './zengge/driver.js';
import { AerSmartMatic } from './godrej-aer/driver.js';

export const drivers = {
  'zengge-bar': { Driver: ZenggeBar, ui: () => import('../ui/ledbar.js') },
  'air-freshener': { Driver: AerSmartMatic, ui: () => import('../ui/airfreshener.js'), defaults: { name: 'Air freshener' } },
};

/** Everything "Add device" offers. available:false entries show as "Coming soon". */
// transport: 'ble' = the browser talks to it directly; 'bridge' = Wi-Fi/LAN device reached through
// the always-on Live House bridge; 'cloud' = vendor cloud API via Firebase Functions.
export const deviceTypes = [
  { type: 'zengge-bar', label: 'LED light bar or strip', blurb: 'ZENGGE / LEDnetWF, Bluetooth', icon: 'bar', transport: 'ble', available: true },
  { type: 'air-freshener', label: 'Air freshener', blurb: 'Godrej aer Smart Matic, Bluetooth', icon: 'spray', transport: 'ble', available: true },
  { type: 'tv', label: 'TV or streaming box', blurb: 'Android TV, Airtel Xstream, smart TVs, Wi-Fi', icon: 'tv', transport: 'bridge', available: false },
  { type: 'smart-plug', label: 'Smart plug or extension', blurb: 'Wi-Fi sockets and power strips', icon: 'plug', transport: 'cloud', available: false },
];
