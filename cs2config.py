#!/usr/bin/env python3
"""Reads sens, yaw, resolution and crosshair from CS2's own files (read-only) and prints JSON."""
import glob, json, os, re

BASE = os.path.expanduser("~/.local/share/Steam/userdata/*/730/local/cfg/")

def read(name):
    files = sorted(glob.glob(BASE + name), key=os.path.getmtime)
    if not files:
        return {}
    return dict(re.findall(r'^\s*"([^"]+)"\s+"([^"]*)"', open(files[-1], errors="replace").read(), re.M))

def num(d, key, default):
    v = d.get(key, "")
    if v in ("true", "false"):
        return int(v == "true")
    try:
        return float(v)
    except ValueError:
        return default

c, v = read("cs2_user_convars_0_slot0.vcfg"), read("cs2_video.txt")
out = {"found": bool(c)}
if c:
    out.update(sens=num(c, "sensitivity", 1), yaw=num(c, "m_yaw", .022), pitch=num(c, "m_pitch", .022),
               yScale=num(c, "sensitivity_y_scale", 1))
    out["crosshair"] = {
        "size": num(c, "cl_crosshair_length", 3), "gap": num(c, "cl_crosshair_gap", 2),
        "thickness": num(c, "cl_crosshair_thickness", 1), "refHeight": num(c, "cl_crosshair_screen_height", 1080) or 1080,
        "dot": num(c, "cl_crosshairdot", 0), "t": num(c, "cl_crosshair_t", 0), "outline": num(c, "cl_crosshair_drawoutline", 0),
        "color": [int(num(c, f"cl_crosshaircolor_{k}", d)) for k, d in (("r", 0), ("g", 255), ("b", 0))],
        "alpha": num(c, "cl_crosshairalpha", 255) / 255}
w, h = num(v, "setting.defaultres", 0), num(v, "setting.defaultresheight", 0)
if w and h:
    out["res"] = [int(w), int(h)]
print(json.dumps(out))
