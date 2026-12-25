<div align="center">

<img src="icon.svg" width="88" alt="">

# SensBul

**Find your best CS2 sensitivity with a blind test, not a guess.**

An aim trainer for Linux that changes your sens behind your back, measures how you play, and tells you which one fits you and how sure it is.

<img src="docs/hits.gif" width="800" alt="Shooting targets in the training room">

</div>

## How it works

1. **You play short blocks.** Each one uses a different sens, and the app does not tell you which. That way it measures performance, not belief.
2. **Every block has three parts:** 16 seconds of gridshot, 26 single targets from micro adjustments to 100° turns, and 12 seconds of tracking a target that strafes like a CS2 player.
3. **It fits a curve** through speed, accuracy and tracking, and corrects for warming up during the round.
4. **You get a sens and its margin of error.** Later rounds test closer to the estimate and narrow it down.

A first round has about 10 blocks and takes around 12 minutes. You can stop and continue later.

| Menu | Result |
|---|---|
| ![Menu](docs/menu.jpg) | ![Result page](docs/results.png) |

<sub>The result shown comes from a simulated player whose best distance is 50 cm/360°.</sub>

## Made for CS2

- Turns are calculated the way CS2 does it: `counts × sensitivity × m_yaw`, with the same vertical field of view (73.74°) and optional 4:3 stretched.
- Your sens, `m_yaw`, resolution and crosshair are read from your CS2 config. Nothing is written to it.
- On [supported mice](#supported-mice) the real DPI is read from the hardware, and the app checks that no movement got lost on the way.
- **Verify against CS2** in the menu compares real turns in the game (`getpos`) with what the app calculates.

## How accurate is it?

The conversion is a formula. The *best sens* is a statistical estimate, and the app always shows its range.

In simulations with typical players, the median error was 4.6% after four rounds. That is about ±0.03 at a sens of 0.6. The displayed 80% range held the true value in 92–95% of runs, and in 76–81% when the player's curve was strongly lopsided. Real people have good and bad days, so spread your rounds over several days.

## Install

You need Linux, Python 3, `curl` and Chromium or Google Chrome. There is nothing to build and there are no packages to download.

```bash
git clone https://github.com/mstfemre/sensbul.git
cd sensbul
./install.sh
```

Then start **SensBul** from your app menu. `~/.local/bin` has to be in your `PATH` for the `sensbul` command.

SensBul is developed and tested on Hyprland (Omarchy). It should start on other desktops too, but only Hyprland's mouse settings are detected. Elsewhere, turn mouse acceleration off and leave the pointer speed at its default.

### Supported mice

Any mouse works. For these, the DPI is also read automatically:

| Mouse | Status |
|---|---|
| ATK mice with the 8K receiver | Tested with the X1 Ultimate 2.0 |
| Genius W1 SE | Implemented, not confirmed |

They need permission to be read:

```bash
sudo cp udev/71-sensbul-mouse.rules /etc/udev/rules.d/
sudo udevadm control --reload && sudo udevadm trigger
```

With any other mouse, enter the DPI by hand or measure it with a bank card in the app.

## Training modes

Gridshot, Flick, Micro adjust and Tracking: 45 seconds each, with your own sens. They do not affect the test.

![Gridshot](docs/game.jpg)

## Privacy

Everything runs on your computer. A small server listens on `127.0.0.1` only, and your results stay in `~/.local/share/sensbul`.

## Development

| File | What it does |
|---|---|
| `core.js` | Conversion, block order, scoring and the Bayesian estimate |
| `app.js` | Input, test flow, sounds and pages |
| `arena.js` | The room, targets and hit effects (three.js) |
| `server.py`, `mouse.py`, `cs2config.py` | Local server, mouse and CS2 config readers |
| `tools/` | Blender script for the room, synthesizer for the sounds, three.js bundle |

```bash
node --test core.test.js
```

Two findings that may save you time if you build something similar with Chromium on Linux:

- In Wayland mode, pointer lock lost roughly half of the mouse movement in my measurements. X11 mode lost none.
- With a power-saver profile active, Chromium caps every page at 30 FPS. `--disable-features=BatterySaverModeFollowsSystemPowerSaver` turns that off.

## License

[MIT](LICENSE). Third-party parts are listed in [THIRD-PARTY.md](THIRD-PARTY.md).

SensBul is an independent project and is not affiliated with Valve. Counter-Strike and CS2 are trademarks of Valve Corporation.
