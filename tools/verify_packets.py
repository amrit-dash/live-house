"""Send the web app's exact packets (from verify_js_packets.mjs) to the bar and check its state after each."""
import asyncio
import json
import subprocess
import sys

from bleak import BleakClient

from led import Bar, find_device

WRITE = "0000ff01-0000-1000-8000-00805f9b34fb"


async def main():
    lines = subprocess.run(["node", "verify_js_packets.mjs"], capture_output=True, text=True, check=True).stdout.splitlines()
    cases = [json.loads(x) for x in lines]
    query = next(c for c in cases if c.get("query"))
    ok_all = True
    async with BleakClient(await find_device(), timeout=20) as c:
        bar = Bar(c)
        await bar.start()

        async def state():
            bar.reply = asyncio.get_running_loop().create_future()
            await c.write_gatt_char(WRITE, bytes(query["pkt"]), response=False)
            return await asyncio.wait_for(bar.reply, 4)

        for case in cases:
            if case.get("query"):
                continue
            for pkt in case["pkts"]:
                await c.write_gatt_char(WRITE, bytes(pkt), response=False)
            await asyncio.sleep(1.2)
            r = await state()
            exp, problems = case["expect"], []
            if "on" in exp and (r[2] == 0x23) != exp["on"]:
                problems.append(f"power {'on' if r[2] == 0x23 else 'off'}")
            if "mode" in exp and r[3] != exp["mode"]:
                problems.append(f"mode {r[3]:#x}")
            if "effect" in exp and r[4] != exp["effect"]:
                problems.append(f"effect {r[4]}")
            if "rgb" in exp and list(r[6:9]) != exp["rgb"]:
                problems.append(f"rgb {list(r[6:9])}")
            status = "OK  " if not problems else "FAIL"
            ok_all &= not problems
            print(f"{status} {case['name']:28} ({len(case['pkts'])} write) state: {r.hex(' ')}  {'; '.join(problems)}", flush=True)
            if case["name"].startswith("zones"):
                await asyncio.sleep(2)
    print("ALL OK" if ok_all else "SOME FAILED")
    sys.exit(0 if ok_all else 1)


asyncio.run(main())
