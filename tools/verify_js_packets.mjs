// Print the exact packets the web app sends, one JSON line per command, for verify_packets.py.
import { framePacket, framePackets, cmd, LAYOUT, FAMILY_REPLY } from './js/protocol.js';

const grad = Array.from({ length: 73 }, (_, i) => [255 - i * 3, 0, i * 3]);
const cases = [
  ['power off', cmd.power(false), { on: false }],
  ['power on', cmd.power(true), { on: true }],
  ['static red', cmd.hsv(0, 100, 100), { mode: 0x61, rgb: [255, 0, 0] }],
  ['effect 5', cmd.effect(5, 60, 100), { mode: 0x25, effect: 5 }],
  ['music strip p3 magenta 35', cmd.music({ layout: LAYOUT.STRIP, effect: 3, fg: [255, 0, 255], bg: [0, 0, 0], sensitivity: 35, brightness: 100 }), { mode: 0x62, effect: 3 }],
  ['zones 73 gradient', cmd.zones(grad, 1, 50), { mode: 0x24 }],
  ['zones 73 breathing', cmd.zones(grad, 5, 60), { mode: 0x24 }],
  ['effect 12 after zones', cmd.effect(12, 50, 100), { mode: 0x25, effect: 12 }],
];
let seq = 0;
for (const [name, payload, expect] of cases) {
  console.log(JSON.stringify({ name, pkts: framePackets(++seq, payload).map(p => [...p]), expect }));
}
console.log(JSON.stringify({ name: 'state query', pkt: [...framePacket(++seq, cmd.stateQuery(), FAMILY_REPLY)], query: true }));
