// Device driver registry: type -> { Driver, ui() }, plus the catalogue shown in "Add device".
import { ZenggeBar } from './zengge/driver.js';

export const drivers = {
  'zengge-bar': { Driver: ZenggeBar, ui: () => import('../ui/ledbar.js') },
};

/** Everything "Add device" offers. available:false entries show as "Coming soon". */
export const deviceTypes = [
  { type: 'zengge-bar', label: 'LED light bar or strip', blurb: 'ZENGGE / LEDnetWF, Bluetooth', icon: 'bar', available: true },
  { type: 'air-freshener', label: 'Air freshener', blurb: 'Godrej aer smart, Bluetooth', icon: 'spray', available: false },
  { type: 'smart-plug', label: 'Smart plug', blurb: 'Wi-Fi sockets', icon: 'plug', available: false },
];
