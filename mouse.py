#!/usr/bin/env python3
"""Reads the active DPI from the mouse and listens to its raw movement counts. Never writes a setting to the mouse.

The ATK protocol and DPI encoding come from github.com/atuuuuuuu/atk-software-opensource (MIT, see THIRD-PARTY.md).
"""
import glob, json, os, select, struct, sys, threading, time

TABLE = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "mouse-tables.json")))


def nodes():
    """List of (vid, pid, report descriptor, path, usb device)."""
    out = []
    for h in sorted(glob.glob("/sys/class/hidraw/hidraw*")):
        try:
            ue = open(h + "/device/uevent").read()
            rd = open(h + "/device/report_descriptor", "rb").read()
        except OSError:
            continue
        hid = next((l[7:] for l in ue.splitlines() if l.startswith("HID_ID=")), "").split(":")
        if len(hid) == 3:
            usb = os.path.dirname(os.path.dirname(os.path.realpath(h + "/device")))  # interfaces of the same physical device
            out.append((int(hid[1], 16), int(hid[2], 16), rd, "/dev/" + os.path.basename(h), usb))
    return out


def wait(fd, ok, timeout):
    end = time.monotonic() + timeout
    while (left := end - time.monotonic()) > 0:
        if select.select([fd], [], [], left)[0]:
            r = os.read(fd, 64)
            if ok(r):
                return r
    return None


def drain(fd):
    while select.select([fd], [], [], 0)[0]:
        os.read(fd, 64)


# --- Genius W1 SE -----------------------------------------------------------
def w1_frame(*data):
    f = bytearray(32)
    f[:len(data)] = bytes(data)
    f[31] = 255 - (sum(f[:31]) & 255)
    return bytes(f)


W1_STATUS = bytes([10, 170, 255, 221])


def w1_read(path):
    fd = os.open(path, os.O_RDWR)
    try:
        def echo(f):
            for _ in range(3):
                drain(fd)
                os.write(fd, b"\0" + f)
                if wait(fd, lambda r: r == f, .5):
                    return True
            return False

        def packet(n):
            for _ in range(3):
                drain(fd)
                os.write(fd, b"\0" + w1_frame(0x80 | n))
                r = wait(fd, lambda r: len(r) >= 32 and r[0] in (0x80 | n, n) and r[:4] != W1_STATUS and any(r[1:31]), .4)
                if r:
                    return r
            return None

        if not echo(w1_frame(0, 170, 85)):
            return {"asleep": True}
        try:
            sys1, levels = packet(1), packet(5)
            sys6 = packet(6) if sys1 and sys1[1] > 5 else None
        finally:
            echo(w1_frame(0, 204, 51))
        if not sys1 or not levels:
            return {"asleep": True}
        active = sys1[1]
        src, i = (levels, active) if active < 6 else (sys6, active - 6)
        if not src:
            return {"error": "could not read the active DPI stage"}
        o = 1 + i * 5
        dpi = TABLE["w1se"].get(f"{src[o + 1] | src[o + 2] << 8}:{src[o]}")
        return {"dpi": dpi, "stage": active + 1, "hz": {8: 125, 4: 250, 2: 500, 1: 1000}.get(sys1[2])}
    finally:
        os.close(fd)


# --- ATK / Compx 8K receiver ------------------------------------------------
def atk_check(v):
    return (0x55 - v) & 255


def atk_decode(family, i, f):
    if family == "ultra":
        return (i + 1) * 10 if not f & 2 else (i * 50 + 10050) * (2 if f & 1 else 1)
    if family == "step50":
        return (i + 1) * 50 * (2 if f & 1 else 1)
    if family == "core":
        return (i + 1) * (100 if f & 2 else 50) * (2 if f & 1 else 1)
    table = TABLE["atk"]["tables"].get(family or "")
    return (table.index(i) + 1) * 50 * (2 if f & 2 else 1) if table and i in table else None


def atk_read(path):
    fd = os.open(path, os.O_RDWR)
    try:
        def ask(cmd, addr=0, n=0):
            p = bytearray(16)
            p[0], p[2], p[3], p[4] = cmd, addr >> 8, addr & 255, n
            p[15] = atk_check(8 + sum(p[:15]))
            for _ in range(2):
                drain(fd)
                os.write(fd, b"\x08" + p)
                r = wait(fd, lambda r: len(r) == 17 and r[0] == 8 and r[1] == cmd and r[3:5] == bytes(p[2:4])
                         and r[16] == atk_check(sum(r[:16])), .4)
                if r:
                    return r[6:16]
            return None

        status = ask(3)
        if not status or not status[0]:
            return {"asleep": True}
        ident, base = ask(0x10), ask(8, 0, 6)
        if not ident or not base:
            return {"asleep": True}
        if any(base[i + 1] != atk_check(base[i]) for i in (0, 2, 4)):
            return {"error": "the DPI record was corrupt"}
        sensor, name = TABLE["atk"]["models"].get(f"{ident[0]},{ident[1]}", (None, None))
        s = ask(8, 0x0C + base[4] * 4, 4)
        if not s or s[3] != atk_check(sum(s[:3])):
            return {"error": "could not read the DPI stage"}
        out = {"name": name, "stage": base[4] + 1,
               "hz": {8: 125, 4: 250, 2: 500, 1: 1000, 16: 2000, 32: 4000, 64: 8000}.get(base[0])}
        if not sensor:
            return {**out, "error": f"unknown model (CID {ident[0]}, MID {ident[1]})"}
        fam = TABLE["atk"]["sensors"][sensor]
        out["dpi"] = atk_decode(fam, (s[2] >> 2 & 3) << 8 | s[0], s[2] & 3)
        y = atk_decode(fam, (s[2] >> 6 & 3) << 8 | s[1], s[2] >> 4 & 3)
        if y != out["dpi"]:
            out["dpiY"] = y
        return out
    finally:
        os.close(fd)


# --- Common -----------------------------------------------------------------
KINDS = {
    "w1se": dict(name="Genius W1 SE", match=lambda v, p: v == 0x738 and p in (0xA0AF, 0xA09F),
                 cfg=lambda rd: rd.startswith(b"\x06\x00\xff"), read=w1_read),
    "atk": dict(name="ATK 8K", match=lambda v, p: v == 0x373B,
                cfg=lambda rd: b"\x06\x02\xff" in rd, read=atk_read),
}


class Mouse:
    def __init__(self, kind, cfg, motion):
        self.kind, self.cfg, self.motion = kind, cfg, motion
        self.name = KINDS[kind]["name"]
        self.x = self.y = self.reports = 0
        self.last = 0.0
        self.gone = False
        self.info = {}

    def read(self):
        try:
            self.info = KINDS[self.kind]["read"](self.cfg)
        except OSError as e:
            self.info = {"error": str(e)}
        self.name = self.info.get("name") or self.name
        return self.info

    def json(self):
        return {"kind": self.kind, **self.info, "name": self.name, "x": self.x, "y": self.y, "reports": self.reports,
                "idle": round(time.monotonic() - self.last, 2) if self.last else None}


def find():
    all_nodes, mice = nodes(), []
    for kind, k in KINDS.items():
        matching = [n for n in all_nodes if k["match"](n[0], n[1])]
        for usb in dict.fromkeys(n[4] for n in matching):
            mine = [n for n in matching if n[4] == usb]
            cfg = next((n[3] for n in mine if k["cfg"](n[2])), None)
            # Plain mouse interface without a report number: buttons, X16, Y16, wheel...
            motion = next((n[3] for n in mine if n[2].startswith(b"\x05\x01\x09\x02") and b"\x85" not in n[2][:20]), None)
            if cfg and motion and os.access(cfg, os.R_OK | os.W_OK):
                mice.append(Mouse(kind, cfg, motion))
    return mice


def listen(mouse):
    """Adds up the raw X/Y counts. Reading hidraw does not disturb the mouse, the kernel gets the same reports."""
    try:
        with open(mouse.motion, "rb", buffering=0) as f:
            while r := f.read(64):
                if len(r) >= 5:
                    dx, dy = struct.unpack_from("<hh", r, 1)
                    mouse.reports += 1
                    if dx or dy:
                        mouse.x += dx
                        mouse.y += dy
                        mouse.last = time.monotonic()
    except OSError:
        pass
    mouse.gone = True  # unplugged


if __name__ == "__main__":
    found = find()
    if "listen" in sys.argv:
        for m in found:
            threading.Thread(target=listen, args=(m,), daemon=True).start()
        time.sleep(float(sys.argv[2]))
    for m in found:
        m.read()
        print(json.dumps(m.json(), ensure_ascii=False))
