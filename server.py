#!/usr/bin/env python3
"""Local Zeroed server: serves the page, reads the mouse and the CS2 files. 127.0.0.1 only, writes nothing."""
import glob, json, os, re, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import mouse

DIR = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("ZEROED_PORT", "47821"))
FILES = {"index.html": "text/html", "app.js": "text/javascript", "core.js": "text/javascript", "arena.js": "text/javascript",
         "three.min.js": "text/javascript", "style.css": "text/css", "icon.svg": "image/svg+xml"}
TYPES = {".wav": "audio/wav", ".jpg": "image/jpeg", ".ttf": "font/ttf"}
FILES |= {"assets/" + n: TYPES[os.path.splitext(n)[1]] for n in os.listdir(os.path.join(DIR, "assets")) if os.path.splitext(n)[1] in TYPES}
mice, lock = [], threading.Lock()


def scan():
    """Adds newly plugged mice."""
    mice[:] = [m for m in mice if not m.gone]
    known = {m.motion for m in mice}
    for m in mouse.find():
        if m.motion not in known:
            mice.append(m)
            threading.Thread(target=mouse.listen, args=(m,), daemon=True).start()


def active():
    moved = [m for m in mice if m.last and not m.gone]
    return max(moved, key=lambda m: m.last) if moved else None


def hypr(option, key, default):
    try:
        out = subprocess.run(["hyprctl", "-j", "getoption", option], capture_output=True, text=True, timeout=2).stdout
        return json.loads(out).get(key, default)
    except (OSError, ValueError, subprocess.SubprocessError):
        return default


def status(read_dpi):
    with lock:
        scan()
        m = active()
        if read_dpi:
            for x in ([m] if m else mice):
                x.read()
            m = m or next((x for x in mice if x.info.get("dpi")), None)
    cs2 = json.loads(subprocess.run([sys.executable, os.path.join(DIR, "cs2config.py")], capture_output=True, text=True).stdout or "{}")
    return {"mouse": m and m.json(), "mice": len(mice), "cs2": cs2,
            "gain": 1 + float(hypr("input:sensitivity", "float", 0)), "flat": None if (accel := hypr("input:accel_profile", "str", None)) is None else accel == "flat",
            "proof": proof}


# CS2 proof: compares the turn between two getpos lines in the console with the raw counts of the mouse.
proof = {"log": False, "samples": []}


def watch_cs2():
    path = next(iter(glob.glob(os.path.expanduser(
        "~/.local/share/Steam/steamapps/common/Counter-Strike*/game/csgo/console.log"))), None)
    f = previous = None
    size, inode, first = 0, None, True
    while True:
        time.sleep(.02)
        try:
            path = path or next(iter(glob.glob(os.path.expanduser(
                "~/.local/share/Steam/steamapps/common/Counter-Strike*/game/csgo/console.log"))), None)
            if not path:
                time.sleep(2)
                continue
            st = os.stat(path)
            if f is None or st.st_size < size or st.st_ino != inode:
                if f:
                    f.close()
                f = open(path, errors="replace")
                previous = None
                if first:
                    f.seek(0, 2)  # skip lines from before the start
            size, inode, first = st.st_size, st.st_ino, False
            for line in f:
                a = re.search(r"setang\s+(-?[\d.]+)\s+(-?[\d.]+)", line)
                m = active()
                if not a or not m:
                    continue
                proof["log"] = True
                yaw, x = float(a[2]), m.x
                if previous and previous[2] is m and abs(x - previous[1]) > 200:
                    counts = x - previous[1]
                    proof["samples"] = (proof["samples"] + [{"counts": counts, "yaw": round((previous[0] - yaw) % 360, 4)}])[-10:]
                previous = (yaw, x, m)
        except OSError as e:
            if f:
                f.close()
            f = None
            if isinstance(e, FileNotFoundError):
                path = None
            time.sleep(1)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host") not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
            return self.send_error(403)
        path = self.path.split("?")[0].lstrip("/") or "index.html"
        if path in ("api/status", "api/dpi"):
            return self.reply(json.dumps(status(path == "api/dpi")).encode(), "application/json")
        if path == "api/counts":
            m = active()
            return self.reply(json.dumps(m and {"x": m.x, "y": m.y, "reports": m.reports, "motion": m.motion}).encode(), "application/json")
        if path in FILES:
            with open(os.path.join(DIR, path), "rb") as f:
                return self.reply(f.read(), FILES[path] + ("; charset=utf-8" if "text" in FILES[path] else ""))
        self.send_error(404)

    def reply(self, body, kind):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    scan()
    threading.Thread(target=watch_cs2, daemon=True).start()
    server.serve_forever()
