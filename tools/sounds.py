"""Synthesises every sound from scratch: python3 sounds.py OUT_DIR. The app loads them as assets/snd_NAME.wav."""
import sys, os, wave
import numpy as np
SR = 48000; OUT = sys.argv[1]; rng = np.random.default_rng(7)
def t(sec): return np.arange(int(SR * sec)) / SR
def env(x, attack, decay): return np.minimum(1, x / attack) * np.exp(-x / decay)
def filt(x, lo=0, hi=1e9, slope=2):
    """gentle band-pass filter in the frequency domain"""
    n = len(x) * 2; f = np.fft.rfftfreq(n, 1 / SR) + 1e-9
    g = 1 / np.sqrt(1 + (f / hi) ** (2 * slope)) / np.sqrt(1 + (lo / f) ** (2 * slope))
    return np.fft.irfft(np.fft.rfft(x, n) * g, n)[:len(x)]
def noise(sec): return rng.standard_normal(int(SR * sec))
def modes(x, f, parts):
    """a struck object: modes of (ratio, level, decay)"""
    return sum(a * np.sin(2 * np.pi * f * r * x + p) * np.exp(-x / d) for p, (r, a, d) in enumerate(parts))
def sweep(x, a, b, d): return np.sin(2 * np.pi * (b * x + (a - b) * d * (1 - np.exp(-x / d))))
def room(x, wet, size=.35, bright=5000):
    """a small room: short echo, different in each ear"""
    n = t(size); out = []
    for _ in range(2):
        ir = filt(rng.standard_normal(len(n)) * np.exp(-n / (size / 5)), 250, bright, 1); ir[:int(.006 * SR)] = 0
        for d, a in ((.007, .8), (.011, .6), (.017, .5), (.023, .35)): ir[int((d + rng.uniform(0, .002)) * SR)] += a * 3
        ir /= np.sqrt((ir ** 2).sum()); m = len(x) + len(ir)
        w = np.fft.irfft(np.fft.rfft(x, m) * np.fft.rfft(ir, m), m)
        out.append(np.pad(x, (0, len(ir))) + wet * w)
    return np.stack(out, 1)
def save(name, x, peak):
    if x.ndim == 1: x = np.stack([x, x], 1)
    x = np.tanh(1.3 * x / np.abs(x).max()) / np.tanh(1.3) * peak
    keep = np.nonzero(np.abs(x).max(1) > 10 ** (-66 / 20))[0][-1]; x = x[:keep + 1]
    k = min(len(x), int(.008 * SR)); x[-k:] *= np.linspace(1, 0, k)[:, None]
    with wave.open(os.path.join(OUT, 'snd_' + name + '.wav'), 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((x * 32767).astype('<i2').tobytes())

# Shot: short and dry, like a silenced pistol. Four variants, so that fast fire does not sound mechanical.
for i in range(4):
    x = t(.26); k = 1 + rng.uniform(-.04, .04)
    snap = filt(noise(.26), 1800, 9500) * env(x, .0003, .007)
    body = filt(noise(.26), 260, 1500 * k) * env(x, .0006, .026)
    thump = sweep(x, 210 * k, 62, .016) * env(x, .0008, .045)
    slide = np.zeros_like(x); j = int(.052 * SR); s = x[:-j]
    slide[j:] = modes(s, 2350 * k, ((1, .5, .006), (1.62, .35, .005), (2.4, .2, .004))) + filt(noise(.26), 3000, 9000)[:-j] * env(s, .0003, .004) * .5
    save(f'shot{i}', room(filt(snap * .55 + body * 1.5 + thump * 1.5 + slide * .13, 45, 11000), .16, .3, 3800), .8)

# Hit: a full knock between glass and wood. It climbs a pentatonic scale as the streak grows.
SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19]
for i, semi in enumerate(SCALE):
    x = t(.5); f = 587.33 * 2 ** (semi / 12)
    bell = modes(x, f, ((1, 1, .085), (2.0, .32, .05), (3.93, .3, .03), (6.8, .12, .014), (9.2, .06, .008))) * np.minimum(1, x / .0008)
    knock = sweep(x, 420, 150, .008) * env(x, .0005, .022)
    crisp = filt(noise(.5), 3500, 12000) * env(x, .0002, .0045)
    burst = filt(noise(.5), 1200, 6000) * env(x, .004, .03)
    save(f'hit{i}', room(bell * .62 + knock * .9 + crisp * .4 + burst * .1, .24, .45, 7000), .72)

# Miss: a dull wall
for i in range(2):
    x = t(.2)
    save(f'miss{i}', room(filt(noise(.2), 180, 850 + 250 * i) * env(x, .001, .022) + .7 * sweep(x, 170, 85, .02) * env(x, .001, .03), .25, .3, 2500), .4)

# Tracking: a seamless soft loop while the aim is on the target (exactly 1 second)
x = t(1.0)
hum = sum(a * np.sin(2 * np.pi * f * x) * (1 + .22 * np.sin(2 * np.pi * m * x)) for f, a, m in ((294, .8, 3), (440, .6, 4), (588, .5, 5), (882, .16, 6), (1176, .08, 8)))
with wave.open(os.path.join(OUT, 'snd_track.wav'), 'wb') as w:
    h = hum / np.abs(hum).max() * .5; w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes((h * 32767).astype('<i2').tobytes())

# Countdown, start, block done, record, menu
def chime(notes, gap, decay, sec):
    x = t(sec); y = np.zeros_like(x)
    for i, n in enumerate(notes):
        j = int(i * gap * SR); s = x[:len(x) - j]
        y[j:] += modes(s, n, ((1, 1, decay), (2, .35, decay * .5), (3, .14, decay * .35), (5.4, .06, decay * .15))) * np.minimum(1, s / .002)
    return y
save('count', room(chime([587.33], 0, .06, .3), .25, .4), .42)
save('start', room(chime([880, 1174.66], .07, .13, .7), .3, .6), .55)
save('done', room(chime([587.33, 739.99, 880, 1174.66], .085, .26, 1.4), .35, .9), .55)
save('record', room(chime([587.33, 739.99, 880, 1174.66, 1479.98, 1760], .075, .34, 1.7), .4, 1.0), .6)
x = t(.09); save('hover', filt(noise(.09), 2500, 7000) * env(x, .001, .004) * .5 + modes(x, 1500, ((1, .5, .008),)), .1)
x = t(.2); save('click', room(sweep(x, 520, 300, .01) * env(x, .001, .02) + filt(noise(.2), 2500, 9000) * env(x, .0003, .004) * .5, .15, .25), .4)
