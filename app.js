(() => {
  'use strict';

  const Core = window.SensCore;
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.hash.slice(1));
  const testing = params.has('test');
  const KEY = 'zeroed:v2';
  const RAD = Math.PI / 180;
  const FOV = 73.74;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const fmt = (x, digits = 2) => Number(x).toLocaleString('en-US', { maximumFractionDigits: digits });
  const seed = () => Math.floor(Math.random() * 4294967296);
  const defaults = () => ({ settings: { sens: 0.6, dpi: 800, ratio: '4:3' }, sessions: [], pending: null, best: {} });
  const api = path => fetch('/api/' + path).then(r => r.json());

  let CS2 = {}, GAIN = 1, YAW = 0.022, PITCH = 0.022;
  const state = { phase: 'setup', mode: 'test', yaw: 0, pitch: 0, targets: [], shot: null, block: null, shotIndex: 0 };
  let data = defaults();
  let result, arena, random, requested, frame, timer, active = false;
  let lockAttempt = 0, storageError = false, mouse = null, dpiManual = false;

  function warn(message = '') {
    $('warning').textContent = message || (storageError ? 'The browser could not save your data. Closing the page may lose your progress.' : '');
    $('warning').hidden = !$('warning').textContent;
  }
  try {
    const old = localStorage.getItem('sensbul:v2'); // the app's first name
    if (old) {
      if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, old);
      localStorage.removeItem('sensbul:v2');
    }
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved?.settings && Array.isArray(saved.sessions)) data = { ...defaults(), ...saved };
  } catch { storageError = true; }
  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      storageError = false;
    } catch { storageError = true; }
  }

  // ---------------------------------------------------------------- setup
  function screen(phase) {
    state.phase = phase;
    $('setup').hidden = phase !== 'setup';
    $('resume').hidden = phase !== 'paused' && phase !== 'break' && phase !== 'freeEnd';
    $('results').hidden = phase !== 'results';
    $('history').hidden = !data.sessions.some(s => s.blocks.some(fair));
    $('play-tab').classList.toggle('on', phase !== 'results');
    $('history').classList.toggle('on', phase === 'results');
    $('reset').hidden = !data.sessions.length;
    disarm();
    warn();
  }

  const presetButtons = [...$('presets').children];
  function selectDpi(dpi, manual = false) {
    $('dpi').value = dpi;
    const index = manual ? -1 : [400, 800, 1600].indexOf(dpi);
    $('dpi').hidden = index !== -1;
    presetButtons.forEach((button, i) => button.setAttribute('aria-pressed', i === (index < 0 ? 3 : index)));
    preview();
  }
  function configuration() {
    const sens = Number($('sensitivity').value.trim().replace(',', '.'));
    const dpi = $('dpi').valueAsNumber;
    if (!(sens >= 0.001 && sens <= 100 && dpi >= 1 && dpi <= 100000 && Number.isInteger(dpi))) return null;
    return { sens, dpi, ratio: $('settings').elements.ratio.value };
  }
  function preview() {
    $('sensitivity').setCustomValidity('');
    const cfg = configuration();
    $('edpi').textContent = cfg ? fmt(cfg.dpi * cfg.sens) : '—';
    $('cm').textContent = cfg ? fmt(Core.cm360(cfg.dpi, cfg.sens), 1) : '—';
    $('length').textContent = cfg ? Core.makeCandidates(cfg).length * 2 + ' blocks' : '—';
  }
  function setup() {
    if (busy()) return;
    if (data.pending) return resumeScreen('paused');
    screen('setup');
    $('settings').elements.ratio.value = data.settings.ratio;
    $('sensitivity').value = data.settings.sens;
    selectDpi(data.settings.dpi);
    showMouse();
    for (const button of document.querySelectorAll('[data-mode]')) {
      const best = data.best[button.dataset.mode];
      button.querySelector('small').textContent = best ? 'Best: ' + fmt(best, 0) : 'Not played yet';
    }
  }
  function showMouse() {
    const known = Boolean(mouse?.dpi) && !dpiManual;
    $('mouseCard').hidden = !known;
    $('dpiManual').hidden = known;
    $('manual').hidden = !known;
    if (known) {
      $('mouseName').textContent = mouse.name;
      $('mouseDpi').textContent = fmt(mouse.dpi) + ' DPI' + (mouse.hz ? ' · ' + fmt(mouse.hz) + ' Hz' : '');
      if ($('dpi').valueAsNumber !== mouse.dpi) selectDpi(mouse.dpi);
    }
    $('cs2').textContent = CS2.found
      ? 'Read from CS2: sens ' + fmt(CS2.sens, 3) + (CS2.res ? ', ' + CS2.res.join('×') : '') + ', m_yaw ' + fmt(CS2.yaw, 4) + ' and your crosshair.'
      : 'No CS2 config found. Enter the values by hand.';
  }
  async function refresh() {
    if (testing) return;
    try {
      const status = await api('dpi');
      if (status.mouse?.dpi) mouse = status.mouse;
      else if (status.mice === 0) mouse = null;
      if (!active) GAIN = status.gain || 1;   // never change the scale inside a block
      return status;
    } catch { return null; }
  }
  // The DPI button on the mouse can change the stage at any time, so keep reading while the menu is open.
  let polled = 0, polling = false;
  setInterval(async () => {
    if (state.phase !== 'setup' || active || document.hidden || polling) return;
    if (mouse?.dpi && Date.now() - polled < 3000) return;   // a sleeping mouse answers as soon as it moves
    polled = Date.now();
    const before = mouse?.dpi;
    polling = true;
    try { await refresh(); } finally { polling = false; }
    if (state.phase === 'setup' && mouse?.dpi !== before) showMouse();
  }, 700);

  presetButtons.forEach((button, i) => button.onclick = () => {
    if (i < 3) selectDpi(Number(button.textContent));
    else {
      selectDpi($('dpi').value, true);
      $('dpi').select();
    }
  });
  $('manual').onclick = () => { dpiManual = true; showMouse(); };
  $('settings').oninput = preview;
  $('settings').onsubmit = event => {
    event.preventDefault();
    if (busy()) return;
    const settings = configuration();
    if (!settings) {
      $('sensitivity').setCustomValidity('Enter a sensitivity between 0.001 and 100.');
      $('sensitivity').reportValidity();
      return;
    }
    begin(1, settings);
  };
  $('home').onclick = $('back').onclick = $('play-tab').onclick = setup;
  $('help').onclick = () => $('info').showModal();
  $('measure').onclick = () => $('calibrate').showModal();
  $('calStart').onclick = () => {
    $('calibrate').close();
    lock('calibration');
  };
  $('history').onclick = () => {
    if (busy()) return;
    data.settings = data.sessions.findLast(s => s.blocks.some(fair)).settings;
    showResult();
  };
  for (const button of document.querySelectorAll('[data-mode]')) button.onclick = () => {
    if (busy()) return;
    const settings = configuration();
    if (!settings) return $('sensitivity').reportValidity();
    data.settings = settings;
    state.mode = button.dataset.mode;
    lock('free');
  };

  // CS2 proof: the server pairs getpos lines from CS2's console log with the mouse's own counts.
  let proofTimer;
  $('compare').onclick = () => {
    $('verify').showModal();
    clearInterval(proofTimer);
    const show = async () => {
      if (!$('verify').open) return clearInterval(proofTimer);
      const status = await api('status').catch(() => null);
      const samples = status?.proof.samples ?? [];
      const wanted = data.settings.sens * YAW;
      $('proof').textContent = samples.length ? samples.slice(-4).map(({ counts, yaw }) => {
        const expected = counts * wanted;
        const turned = yaw + 360 * Math.round((expected - yaw) / 360);
        return 'CS2 ' + fmt(turned) + '°  ·  Zeroed ' + fmt(expected) + '°  ·  match ' + fmt(100 - Math.abs(turned / expected - 1) * 100) + '%';
      }).join('\n') : status?.proof.log ? 'getpos received. Move the mouse sideways and press N again.' : 'Waiting for the CS2 console…';
    };
    show();
    proofTimer = setInterval(show, 700);
  };

  let armed, resetTimer;
  function disarm() {
    clearTimeout(resetTimer);
    if (!armed) return;
    armed.textContent = armed.dataset.label;
    armed.classList.remove('armed');
    armed = null;
  }
  function twoSteps(button, label, action) {
    button.dataset.label = button.textContent;
    button.onclick = () => {
      if (armed === button) {
        disarm();
        action();
      } else {
        disarm();
        armed = button;
        button.textContent = label;
        button.classList.add('armed');
        resetTimer = setTimeout(disarm, 5000);
      }
    };
  }
  twoSteps($('reset'), 'Click again to delete everything', () => {
    data = defaults();
    try { localStorage.removeItem(KEY); storageError = false; } catch { storageError = true; }
    applyCs2();
    setup();
  });
  twoSteps($('abandon'), 'Click again to end it', () => {
    data.pending = null;
    save();
    setup();
  });

  // ---------------------------------------------------------------- sessions
  let checking = false;
  const busy = () => Boolean(requested || active);
  function begin(stage, settings) {
    if (busy()) return;
    if (data.pending) return resumeScreen('paused');
    const candidates = stage === 1 ? Core.makeCandidates(settings) : Core.refineCandidates(result, settings);
    const schedule = Core.makeSchedule(candidates, 2, Core.rng(seed()));
    data.settings = settings;
    data.sessions.push({ settings, stage, blocks: [] });
    data.pending = { session: data.sessions.length - 1, schedule, seed: seed() };
    save();
    state.mode = 'test';
    startTest();
  }
  function resumeScreen(phase, notes = []) {
    screen(phase);
    const free = phase === 'freeEnd';
    $('abandon').hidden = free;
    $('leaveFree').hidden = !free;
    $('continue').textContent = free ? 'Play again' : 'Continue';
    $('summary').hidden = !notes.length;
    $('summary').innerHTML = notes.map(([label, value]) => '<div>' + label + '<strong>' + value + '</strong></div>').join('');
    $('dots').replaceChildren();
    if (free) {
      $('stage').textContent = 'Free training';
      $('resumeTitle').textContent = MODES[state.mode].name;
      $('instructions').textContent = 'These modes do not count towards the measurement. They are for warming up and practice.';
      return;
    }
    const run = data.sessions[data.pending.session];
    $('stage').textContent = 'Round ' + run.stage + ' · Block ' + (run.blocks.length + 1) + '/' + data.pending.schedule.length;
    $('dots').append(...data.pending.schedule.map((_, i) => {
      const dot = document.createElement('i');
      dot.className = i < run.blocks.length ? 'done' : i === run.blocks.length ? 'now' : '';
      return dot;
    }));
    $('resumeTitle').textContent = phase === 'break' ? 'Block done' : 'Test paused';
    $('instructions').textContent = phase === 'break'
      ? 'The sensitivity may change in the next block. Press space when you are ready.'
      : 'This block will start from the beginning.';
  }
  $('continue').onclick = proceed;
  $('leaveFree').onclick = () => { if (busy()) return; state.mode = 'test'; setup(); };
  function proceed() {
    if (busy()) return;
    if (state.phase === 'freeEnd') lock('free'); else startTest();
  }
  // Every block must use the DPI the session started with.
  function startTest() {
    // The click only allows a mouse lock for a few seconds, and a sleeping mouse can take longer than that to
    // answer. So lock at once and check the DPI while the block is already counting down.
    const dpi = data.sessions[data.pending.session].settings.dpi;
    lock('test');
    if (testing || checking) return;
    checking = true;
    refresh().then(() => {
      checking = false;
      if (!mouse?.dpi || dpiManual || mouse.dpi === dpi || state.mode !== 'test' || !(active || requested)) return;
      leave();
      resumeScreen('paused');
      warn('Your mouse is at ' + fmt(mouse.dpi) + ' DPI instead of ' + fmt(dpi) + '. Switch it back with the DPI button on the mouse, then continue.');
    });
  }

  // ---------------------------------------------------------------- mouse lock
  function lock(mode) {
    if (requested || active || !loaded) return;
    unlockSound();
    requested = mode;
    const attempt = ++lockAttempt;
    if (testing) return enter();
    const deadline = performance.now() + 3000;
    const again = () => { if (requested && attempt === lockAttempt) ask(); };
    function ask() {
      // Chromium on Linux has no unadjusted mode. X11 mode is lossless and the server gives the multiplier to undo.
      document.body.requestPointerLock().catch(() => {
        if (!requested || attempt !== lockAttempt) return;
        // The lock is refused for a moment after a full screen switch and after Esc.
        if (performance.now() < deadline) return setTimeout(again, 150);
        requested = null;
        warn('The mouse could not be locked. Click the page and try again.');
      });
    }
    ask();
  }
  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement === document.body) {
      if (!requested) { if (!active) document.exitPointerLock(); return; }
      if (document.fullscreenElement) return enter();
      // The picture only matches CS2 in full screen. Full screen uses up the click, so the lock has to come first.
      const attempt = lockAttempt;
      const go = () => { if (requested && attempt === lockAttempt && document.pointerLockElement) enter(); };
      document.documentElement.requestFullscreen().catch(() => {}).then(() => setTimeout(go, 250));
    } else if (active || requested) pause();
  });

  function enter() {
    const mode = requested;
    requested = null;
    active = true;
    warn();
    document.body.classList.remove('menu');
    $('shell').hidden = true;
    $('play').hidden = false;
    $('play').classList.toggle('calibration', mode === 'calibration');
    $('exit').textContent = mode === 'test' ? 'Esc · Pause' : 'Esc · Quit';
    $('arrow').hidden = true;
    if (mode === 'calibration') {
      state.phase = 'calibration';
      readings.length = 0;
      prepareReading();
      return;
    }
    resize();
    startBlock(mode === 'free');
    draw();
  }
  function leave() {
    active = false;
    humming(false);
    requested = null;
    ++lockAttempt;
    clearInterval(timer);
    clearInterval(sampler);
    cancelAnimationFrame(frame);
    $('play').hidden = true;
    $('shell').hidden = false;
    document.body.classList.add('menu');
    backdrop();
    if (document.pointerLockElement) document.exitPointerLock();
  }
  function pause() {
    if (!active && !requested) return;
    const calibrating = state.phase === 'calibration';
    leave();
    if (state.mode !== 'test' && !calibrating) { state.mode = 'test'; setup(); }
    else if (data.pending) resumeScreen('paused');
    else setup();
  }
  addEventListener('blur', pause);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  addEventListener('resize', () => resize());
  const aspect = () => data.settings.ratio === '4:3' ? 4 / 3 : innerWidth / innerHeight;
  function resize() {
    arena.resize(aspect());
    crosshair();
  }

  // The training room stays alive behind the menu, at no more than 60 pictures a second.
  let loaded = false, menuFrame, menuLast = 0;
  function backdrop() {
    cancelAnimationFrame(menuFrame);
    if (active) return;
    menuFrame = requestAnimationFrame(now => {
      if (!active && !document.hidden && now - menuLast > 15) {
        menuLast = now;
        arena.menu(now);
      }
      backdrop();
    });
  }
  function loadArena() {
    const label = $('start').querySelector('b'), text = label.textContent;
    label.textContent = 'Loading…';
    document.body.classList.add('loading');
    arena = window.SensArena.create($('view'));
    return arena.ready.then(() => {
      loaded = true;
      label.textContent = text;
      document.body.classList.remove('loading');
      resize();
      backdrop();
    }, error => {
      label.textContent = text;
      warn('The room could not be loaded (' + error.message + '). Close the app and open it again.');
    });
  }

  // ---------------------------------------------------------------- DPI by hand
  const readings = [];
  let countX, countY;
  function prepareReading() {
    countX = countY = 0;
    $('block').textContent = 'DPI measurement ' + (readings.length + 1) + '/3';
    cue((readings.length ? 'Now move back 8.56 cm' : 'Move the mouse 8.56 cm') + ' and press space.');
  }
  function recordReading() {
    const distance = Math.hypot(countX, countY);
    if (distance < 85) return cue('That was too short. Move 8.56 cm and press space.');
    readings.push(distance / 8.56 * 2.54);
    if (readings.length < 3) return prepareReading();
    const dpi = Math.round((readings[0] + readings[1] + readings[2]) / 150) * 50;
    leave();
    data.settings.dpi = dpi;
    dpiManual = true;
    setup();
    warn('Measured and set: ' + fmt(dpi) + ' DPI.');
  }
  addEventListener('keydown', event => {
    if (event.code === 'Escape') pause();
    if (event.code !== 'Space' || event.repeat) return;
    if (state.phase === 'calibration') {
      event.preventDefault();
      recordReading();
    } else if (['break', 'paused', 'freeEnd'].includes(state.phase) && !active && !document.querySelector('dialog[open]')
      && !event.target.matches('#reset,#abandon,#help,#leaveFree')) {
      event.preventDefault();
      proceed();
    }
  });

  // ---------------------------------------------------------------- sound
  // Ready-made samples (tools/sounds.py), decoded before the first click so that nothing is late.
  const SOUNDS = ['shot0', 'shot1', 'shot2', 'shot3', 'miss0', 'miss1', 'track', 'count', 'start', 'done', 'record', 'hover', 'click',
    ...Array.from({ length: 9 }, (_, i) => 'hit' + i)];
  const TOP = 8;                                 // highest note of the hit sound
  const sounds = {};
  let audio, master, hum;
  try {
    audio = new AudioContext({ latencyHint: 'interactive' });
    const limiter = audio.createDynamicsCompressor();
    Object.entries({ threshold: -9, knee: 6, ratio: 8, attack: 0.002, release: 0.09 }).forEach(([key, value]) => { limiter[key].value = value; });
    master = audio.createGain();
    master.connect(limiter).connect(audio.destination);
    for (const name of SOUNDS) fetch('assets/snd_' + name + '.wav').then(r => r.arrayBuffer()).then(b => audio.decodeAudioData(b)).then(b => { sounds[name] = b; }).catch(() => {});
  } catch { audio = null; }
  function loudness() { if (master) master.gain.value = ((data.volume ?? 70) / 100) ** 1.7; }
  function unlockSound() { audio?.resume().catch(() => {}); }
  function play(name, volume = 1, rate = 1) {
    if (audio?.state !== 'running' || !sounds[name]) return;
    const source = audio.createBufferSource(), gain = audio.createGain();
    source.buffer = sounds[name];
    source.playbackRate.value = rate;
    gain.gain.value = volume;
    source.connect(gain).connect(master);
    source.start();
  }
  let lastShot = 0;
  function shotSound(hit) {                      // a hit has its own sound, so the shot steps back
    lastShot = (lastShot + 1 + Math.floor(Math.random() * 3)) % 4;
    play('shot' + lastShot, hit ? 0.5 : 0.62, 0.98 + Math.random() * 0.04);
  }
  // One soft tone that swells while the aim is on the moving target.
  function humming(on) {
    if (audio?.state !== 'running' || !sounds.track) return;
    if (!hum) {
      if (!on) return;
      const source = audio.createBufferSource();
      hum = audio.createGain();
      hum.gain.value = 0;
      source.buffer = sounds.track;
      source.loop = true;
      source.connect(hum).connect(master);
      source.start();
    }
    hum.gain.setTargetAtTime(on ? 0.3 : 0, audio.currentTime, on ? 0.025 : 0.05);
  }
  addEventListener('pointerdown', event => {
    unlockSound();
    if (!active && event.target.closest?.('button, .options label')) play('click', 0.8);
  }, true);
  document.addEventListener('pointerover', event => {
    const button = event.target.closest?.('button, .options label');
    if (!active && button && !button.contains(event.relatedTarget)) play('hover');
  });
  $('volume').value = data.volume ?? 70;
  $('volume').oninput = () => { data.volume = $('volume').valueAsNumber; loudness(); save(); };
  $('volume').onchange = () => play('hit2');
  loudness();

  // ---------------------------------------------------------------- play
  // A block is one hidden sensitivity: grid, then single heads, then a strafing head, with no stops in between.
  const COUNTDOWN = 3, GRID_TIME = 16, GRID_WARMUP = 4, TRACK_TIME = 12, TRACK_WARMUP = 2, FREE_TIME = 45, GAP = 0.15;
  const MODES = { grid: { name: 'Gridshot' }, heads: { name: 'Flick' }, micro: { name: 'Micro adjust' }, track: { name: 'Tracking' } };
  const PHASE_TEXT = { grid: 'Hit the targets', shot: 'Hit the single target', tracking: 'Do not shoot, follow the target' };
  let movementScale, pitchScale, nextId = 0;
  let started, phaseStart, freeStart, originYaw, originPitch, attempts, lastMove, peak, overshoot;
  let points, combo, hits, fired, killTimes, lastKillAt, lastKillYaw, lastKillPitch, missed, trackTicks, trackHits;
  let netX, netY, path, samples, sampler;

  // Instructions fade out by themselves, except while measuring the DPI.
  function cue(text) {
    if ($('cue').textContent === text) return;
    $('cue').textContent = text;
    $('cue').getAnimations().forEach(a => a.cancel());
    if (state.phase !== 'calibration') $('cue').animate([{ opacity: 1 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 2400, fill: 'forwards' });
  }
  function startBlock(free) {
    let sens;
    if (free) {
      random = Core.rng(seed());
      sens = data.settings.sens;
      state.block = { sens, shots: [], grid: [], tracking: null };
      $('block').textContent = MODES[state.mode].name;
    } else {
      const { session, schedule, seed } = data.pending;
      const index = data.sessions[session].blocks.length;
      random = Core.rng((seed + index) >>> 0);
      sens = schedule[index].sens;
      state.block = { ...schedule[index], index, session, shots: Core.makeShots(random), grid: [], tracking: null };
      $('block').textContent = 'Block ' + (index + 1) + '/' + schedule.length;
    }
    state.free = free;
    state.yaw = state.pitch = state.shotIndex = 0;
    movementScale = sens * YAW;
    pitchScale = sens * PITCH;
    points = combo = hits = fired = missed = netX = netY = path = trackTicks = trackHits = 0;
    killTimes = [];
    frames = [];
    lastFrame = 0;
    samples = [];
    setTargets([]);
    arena.setTracking(false);
    humming(false);
    state.phase = 'countdown';
    phaseStart = performance.now();
    cue('');
    hud();
    timer = setInterval(update, 8);
  }
  function setTargets(list) {
    state.targets = list;
    arena.setTargets(list);
  }
  function hud() {
    $('points').textContent = fmt(points, 0);
    $('accuracy').textContent = fired ? Math.round(100 * hits / fired) + '%' : '–';
    $('combo').textContent = combo > 2 ? combo + ' streak' : '';
  }
  // Hit feedback on the page: marker, points floating up, score and streak jumping. The aim itself never shakes,
  // because that would disturb the measurement.
  const floats = Array.from({ length: 5 }, () => $('floats').appendChild(document.createElement('span')));
  let floatIndex = 0;
  const jump = id => $(id).animate([{ transform: 'scale(1.22)', color: '#7ff6f4' }, { transform: 'none' }], { duration: 190, easing: 'cubic-bezier(.2,.8,.3,1)' });
  function hitMark(gain) {
    $('mark').getAnimations().forEach(a => a.cancel());
    $('mark').animate([
      { opacity: 1, transform: 'translate(-50%,-50%) scale(.7)' },
      { opacity: 1, transform: 'translate(-50%,-50%) scale(1.2)', offset: 0.25 },
      { opacity: 0, transform: 'translate(-50%,-50%) scale(1)' }], { duration: 220, easing: 'ease-out' });
    const el = floats[floatIndex++ % floats.length];
    el.textContent = '+' + gain;
    el.getAnimations().forEach(a => a.cancel());
    el.animate([{ opacity: 1, transform: 'translateY(0)' }, { opacity: 1, transform: 'translateY(-1.3rem)', offset: 0.45 }, { opacity: 0, transform: 'translateY(-1.9rem)' }], { duration: 520, easing: 'ease-out' });
    jump('points');
    if (combo > 2) jump('combo');
  }
  function clock(seconds) {
    const s = Math.max(0, Math.ceil(seconds)), text = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    if ($('clock').textContent !== text) $('clock').textContent = text;
  }
  function progress(fraction) { $('bar').style.transform = 'scaleX(' + clamp(1 - fraction, 0, 1).toFixed(4) + ')'; }

  function startPlay() {
    $('count').textContent = '';
    play('start');
    freeStart = performance.now();
    if (!state.free && !testing) {
      sample(samples);
      sampler = setInterval(sample, 2000, samples);
    }
    if (state.free && state.mode === 'track') startTracking();
    else if (state.free && state.mode !== 'grid') nextShot();
    else startGrid();
  }

  // Grid: three orbs on a 5 x 3 wall, a new one appears for each one hit.
  const CELL = 6, ORB = 2.4;
  function orb(exclude) {
    let col, row;
    do {
      col = Math.floor(random() * 5) - 2;
      row = Math.floor(random() * 3) - 1;
    } while (exclude.some(t => t.col === col && t.row === row));
    return { id: ++nextId, col, row, yaw: state.gridYaw + col * CELL, pitch: row * CELL + 3, size: ORB };
  }
  function startGrid() {
    state.phase = 'grid';
    state.gridYaw = state.yaw;
    phaseStart = lastKillAt = performance.now();
    lastKillYaw = state.yaw;
    lastKillPitch = state.pitch;
    missed = 0;
    const list = [];
    while (list.length < 3) list.push(orb(list));
    setTargets(list);
    cue(PHASE_TEXT.grid);
  }

  // Single targets the size of a head: the same distances in every block, always measured from where the last shot landed.
  const FREE_SHOTS = { heads: [6, 25, 0.8, 1.8], micro: [1.5, 5, 0.5, 1] };
  function nextShot() {
    state.phase = 'gap';
    phaseStart = performance.now();
    $('arrow').hidden = true;
    setTargets([]);
    arena.setTracking(false);
    humming(false);
  }
  function reveal() {
    if (state.free) {
      const [lo, hi, small, big] = FREE_SHOTS[state.mode];
      state.shot = { kind: state.mode === 'micro' ? 'micro' : 'flick', yaw: (lo + random() * (hi - lo)) * (random() < 0.5 ? -1 : 1),
        pitch: random() * 2, size: small + random() * (big - small) };
    } else state.shot = state.block.shots[state.shotIndex];
    state.phase = 'shot';
    originYaw = state.yaw;
    originPitch = state.pitch;
    // Same vertical distance as planned, but towards the horizon so the aim does not drift away.
    // Unscored warm-up shots bring the aim back to the horizon after the grid.
    state.shot.pitch = state.shot.warmup ? -originPitch : Math.abs(state.shot.pitch) * (originPitch > 0 ? -1 : 1);
    attempts = peak = 0;
    overshoot = null;
    setTargets([{ id: ++nextId, yaw: originYaw + state.shot.yaw, pitch: originPitch + state.shot.pitch, size: state.shot.size }]);
    cue(PHASE_TEXT.shot);
    direction();
    started = lastMove = performance.now();
  }
  function direction() {
    const delta = (state.targets[0].yaw - state.yaw) * RAD;
    const horizontal = Math.atan(Math.tan(FOV * RAD / 2) * aspect());
    const out = Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) > horizontal - 0.02;
    if (out) $('arrow').className = Math.sin(delta) < 0 ? 'left' : 'right';
    if ($('arrow').hidden === out) $('arrow').hidden = !out;
  }
  // Signed projection of the angular endpoint error onto the original movement.
  function endpoint() {
    const s = state.shot;
    return ((state.yaw - originYaw - s.yaw) * s.yaw + (state.pitch - originPitch - s.pitch) * s.pitch)
      / (s.yaw * s.yaw + s.pitch * s.pitch);
  }
  function stopped() {
    const error = endpoint();
    if (error > -0.7) overshoot = error;   // ignore a twitch before the real movement
  }
  function detectStop(now) {
    // A stationary mouse sends no movement events.
    if (peak && overshoot === null && now - lastMove >= 32) stopped();
  }

  function look(dx, dy) {
    if (!active) return;
    if (state.phase === 'calibration') {
      countX += dx;
      countY += dy;
      return;
    }
    netX += dx;
    netY += dy;
    path += Math.abs(dx) + Math.abs(dy);
    const now = performance.now();
    const measuring = state.phase === 'shot';
    if (measuring) detectStop(now);
    const pitch = clamp(state.pitch - dy * pitchScale, -89, 89);
    const speed = Math.hypot(dx * movementScale, pitch - state.pitch) / Math.max(0.125, now - lastMove);
    state.yaw += dx * movementScale;
    state.pitch = pitch;
    if (!measuring) return;
    peak = Math.max(peak, speed);
    if (overshoot === null && speed < peak * 0.15) stopped();
    lastMove = now;
    if (state.shot.kind === 'wide') direction();
  }
  function angle(yaw1, pitch1, yaw2, pitch2) {
    const p = pitch1 * RAD, q = pitch2 * RAD;
    const dot = Math.sin(p) * Math.sin(q) + Math.cos(p) * Math.cos(q) * Math.cos((yaw1 - yaw2) * RAD);
    return Math.acos(clamp(dot, -1, 1)) / RAD;
  }
  // Central angle equals the ray/sphere hit angle, including off-axis shots.
  const errorTo = t => angle(state.yaw, state.pitch, t.yaw, t.pitch);

  function fire() {
    if (!active || !['grid', 'shot', 'gap', 'countdown'].includes(state.phase)) return false;
    const now = performance.now();
    const target = state.targets.find(t => errorTo(t) <= t.size / 2);
    arena.shot(target ? target.id : null);
    shotSound(!!target);
    if (state.phase === 'gap' || state.phase === 'countdown') return false;
    fired++;
    if (!target) {
      attempts++;
      missed++;
      play('miss' + (missed & 1));
      combo = 0;
      hud();
      return false;
    }
    hits++;
    combo++;
    const time = Math.max(0.001, (now - (state.phase === 'grid' ? lastKillAt : started)) / 1000);
    killTimes.push(time);
    const gain = Math.round(60 + 120 / (1 + time * 1.5)) + Math.min(combo, 20) * 3;
    points += gain;
    play('hit' + (combo <= TOP ? combo - 1 : TOP - (combo & 1)));
    hitMark(gain);
    hud();
    if (state.phase === 'grid') {
      if ((lastKillAt - phaseStart) / 1000 >= GRID_WARMUP) state.block.grid.push({
        time, firstHit: missed === 0, size: target.size, distance: angle(lastKillYaw, lastKillPitch, target.yaw, target.pitch)
      });
      lastKillAt = now;
      lastKillYaw = state.yaw;
      lastKillPitch = state.pitch;
      missed = 0;
      const rest = state.targets.filter(t => t !== target);
      setTargets([...rest, orb([...rest, target])]);
      return true;
    }
    attempts++;
    if (!state.free) Object.assign(state.shot, { time, firstHit: attempts === 1, shotsFired: attempts, overshoot: overshoot ?? endpoint() });
    if (!state.free && ++state.shotIndex === state.block.shots.length) startTracking();
    else nextShot();
    return true;
  }
  addEventListener('mousemove', event => look(event.movementX / GAIN, event.movementY / GAIN));
  addEventListener('mousedown', event => { if (active && event.button === 0) fire(); });
  addEventListener('contextmenu', event => { if (active) event.preventDefault(); });

  // ---------------------------------------------------------------- tracking
  let strafeOrigin, strafeSide, previousTime, totalError, onTarget, lastTick, wasOn;
  // AD strafing with Source movement: 64 tick, sv_accelerate 5.5, sv_friction 5.2, sv_stopspeed 80, 215 u/s (AK).
  // Every block uses the same set of strafe lengths, only their order changes.
  const TICK = 1 / 64;
  const HEAD_UNITS = 8.6;   // approximate CS2 head diameter, sets the distance for the visible size
  const strafePath = new Float64Array(12 * 64 + 2);
  function buildStrafe(size) {
    const lengths = [0.45, 0.55, 0.65, 0.75, 0.85, 0.95, 1.05, 1.15, 1.25, 1.35, 1.45, 1.55];
    for (let i = lengths.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [lengths[i], lengths[j]] = [lengths[j], lengths[i]];
    }
    const distance = HEAD_UNITS / 2 / Math.sin(size * RAD / 2);
    let velocity = 0, x = 0, leg = 0, left = lengths[0], way = strafeSide;
    for (let i = 0; i < strafePath.length; i++) {
      strafePath[i] = x / distance / RAD;
      if (left <= 0) {
        leg = (leg + 1) % lengths.length;
        left += lengths[leg];
        way = -way;
      }
      const speed = Math.abs(velocity);
      if (speed) velocity *= Math.max(0, speed - Math.max(speed, 80) * 5.2 * TICK) / speed;
      const add = 215 - velocity * way;
      if (add > 0) velocity += way * Math.min(add, 5.5 * 215 * TICK);
      x += velocity * TICK;
      left -= TICK;
    }
  }
  function strafeYaw(time) {
    const t = clamp(time, 0, 12) / TICK, i = Math.min(Math.floor(t), strafePath.length - 2);
    return strafeOrigin + strafePath[i] + (strafePath[i + 1] - strafePath[i]) * (t - i);
  }
  function startTracking() {
    state.phase = 'tracking';
    state.shot = null;
    $('arrow').hidden = true;
    strafeOrigin = state.yaw;
    strafeSide = random() > 0.5 ? 1 : -1;
    totalError = onTarget = previousTime = lastTick = 0;
    wasOn = false;
    // A duel at about 550 units. Closer bots cross the screen too fast to be followed at any sens.
    const size = 0.9;
    buildStrafe(size);
    setTargets([{ id: ++nextId, yaw: state.yaw, pitch: 0, size }]);
    cue(PHASE_TEXT.tracking);
    phaseStart = performance.now();
  }
  function track(now) {
    const target = state.targets[0];
    const time = Math.min(TRACK_TIME, (now - phaseStart) / 1000);
    target.yaw = strafeYaw(time);
    const error = errorTo(target), on = error <= target.size / 2;
    if (on !== wasOn) {
      wasOn = on;
      arena.setTracking(on);
      humming(on);
    }
    trackTicks++;
    if (on) {
      trackHits++;
      if (now - lastTick > 90) {
        lastTick = now;
        points += 9;
        hud();
      }
    }
    if (time > TRACK_WARMUP) {
      const dt = time - Math.max(TRACK_WARMUP, previousTime);
      totalError += error * dt;
      if (on) onTarget += dt;
    }
    previousTime = time;
    return time >= TRACK_TIME;
  }

  function update() {
    const now = performance.now(), time = (now - phaseStart) / 1000;
    if (state.phase === 'countdown') {
      const left = Math.ceil(COUNTDOWN - time);
      if (left <= 0) return startPlay();
      if ($('count').textContent !== String(left)) {
        $('count').textContent = left;
        play('count');
      }
      progress(0);
      clock(left);
      return;
    }
    if (state.phase === 'shot') detectStop(now);
    if (state.phase === 'gap' && time >= GAP) reveal();
    if (state.free) {
      const elapsed = (now - freeStart) / 1000;
      progress(elapsed / FREE_TIME);
      clock(FREE_TIME - elapsed);
      if (state.phase === 'tracking' && track(now)) startTracking();
      if (elapsed >= FREE_TIME) endFree();
      return;
    }
    if (state.phase === 'grid') {
      progress(time / GRID_TIME);
      clock(GRID_TIME - time);
      if (time >= GRID_TIME) nextShot();
    } else if (state.phase === 'tracking') {
      progress(time / TRACK_TIME);
      clock(TRACK_TIME - time);
      if (track(now)) endBlock();
    } else {
      progress(state.shotIndex / state.block.shots.length);
      const left = state.block.shots.length - state.shotIndex + ' left';
      if ($('clock').textContent !== left) $('clock').textContent = left;
    }
  }

  function summary() {
    const list = [['Score', fmt(points, 0)]];
    if (fired) list.push(['Accuracy', Math.round(100 * hits / fired) + '%']);
    if (killTimes.length) list.push(['Average time', fmt(killTimes.reduce((a, b) => a + b) / killTimes.length * 1000, 0) + ' ms']);
    if (trackTicks) list.push(['On target', Math.round(100 * trackHits / trackTicks) + '%']);
    return list;
  }
  function endFree() {
    const best = data.best[state.mode] || 0;
    const notes = summary(), record = points > best;
    notes.push(['Best', record ? 'New record' : fmt(best, 0)]);
    data.best[state.mode] = Math.max(best, points);
    save();
    leave();
    play(record ? 'record' : 'done');
    resumeScreen('freeEnd', notes);
  }

  // Compares the movement this page received with the counts the mouse itself reported over USB,
  // in short intervals so that losses to the left and right cannot cancel out.
  async function sample(list) {
    const before = [netX, netY, path];
    const raw = await api('counts').catch(() => null);
    if (raw) list.push({ motion: raw.motion, rawX: raw.x, rawY: raw.y,
      x: (before[0] + netX) / 2, y: (before[1] + netY) / 2, path: (before[2] + path) / 2 });
  }
  function movementLost(list) {
    if (list.length < 2 || list.some(s => s.motion !== list[0].motion)) return null;
    let off = 0;
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      off += Math.abs(b.rawX - a.rawX - b.x + a.x) + Math.abs(b.rawY - a.rawY - b.y + a.y);
    }
    const total = list.at(-1).path - list[0].path;
    return total > 2000 ? off / total : null;
  }
  async function endBlock() {
    const block = state.block, attempt = lockAttempt, list = samples;
    block.tracking = { onTarget: clamp(onTarget / (TRACK_TIME - TRACK_WARMUP), 0, 1), meanErr: totalError / (TRACK_TIME - TRACK_WARMUP) };
    state.phase = 'checking';
    clearInterval(timer);
    clearInterval(sampler);
    if (!testing) {
      const last = [];
      await Promise.race([sample(last), new Promise(resolve => setTimeout(resolve, 1000))]);
      list.push(...last);
    }
    if (!active || attempt !== lockAttempt) return;   // paused or restarted while waiting
    const notes = summary();
    block.frame = frames.sort((a, b) => a - b)[frames.length >> 1] || 0;
    notes.push(['FPS', fmt(1000 / (block.frame || Infinity), 0)]);
    const lost = movementLost(list);
    if (lost !== null) {
      block.inputError = lost;
      notes.push(['Mouse data', fmt(100 - lost * 100, 1) + '%']);
    }
    leave();
    if (lost > 0.05) {
      resumeScreen('break', notes);
      return warn('Part of the mouse movement never reached the app. This block was not counted and will be played again.');
    }
    if (!fair(block)) {
      resumeScreen('break', notes);
      return warn('The picture was too slow (' + fmt(1000 / (block.frame || Infinity), 0) + ' FPS). This block was not counted. Close other programs that use the graphics card and try again.');
    }
    const run = data.sessions[block.session];
    run.blocks.push(block);
    if (run.blocks.length === data.pending.schedule.length) data.pending = null;
    save();
    play(data.pending ? 'done' : 'record');
    if (data.pending) resumeScreen('break', notes);
    else showResult();
  }
  // Below about 50 pictures a second every sens feels bad, so such a block says nothing about the hand.
  const SLOW = 20;
  let frames, lastFrame;
  const fair = b => b.frame > 0 && b.frame <= SLOW;
  function draw() {
    const now = performance.now();
    if (lastFrame) frames.push(now - lastFrame);
    lastFrame = now;
    if (state.phase === 'tracking') {
      // Sample the path at display frequency without changing the scoring clock.
      arena.move(state.targets[0].id, strafeYaw((now - phaseStart) / 1000), state.targets[0].pitch);
    }
    arena.render(state.yaw, state.pitch, now);
    frame = requestAnimationFrame(draw);
  }

  // ---------------------------------------------------------------- result
  const SURE = 16;   // half width of the 80 % range, in percent, from which more rounds hardly change the answer
  function showResult() {
    screen('results');
    const { sens, dpi, ratio } = data.settings;
    // Blocks played before the user changed the sens in CS2 stay valid: they measure the hand, not the setting.
    const sessions = data.sessions.filter(s => s.settings.dpi === dpi && s.settings.ratio === ratio && s.blocks.some(fair));
    const blocks = sessions.flatMap(s => s.blocks.filter(fair));
    result = Core.analyze(blocks, { dpi, currentSens: sens });
    const enough = result.verdict !== 'insufficient';
    const change = result.verdict === 'change' || result.verdict === 'edge';
    const spread = enough ? result.spreadPct : 100, sure = spread <= SURE;
    $('sample').textContent = sessions.length + (sessions.length === 1 ? ' round · ' : ' rounds · ') + blocks.length + (blocks.length === 1 ? ' block · ' : ' blocks · ') + fmt(dpi) + ' DPI';
    $('recommendation').textContent = !enough ? 'No result yet' : change ? (sure ? 'Your best sens' : 'Best estimate so far') : sure ? 'Your sens is already right' : 'Keep your sens for now';
    $('best').hidden = !enough;
    $('best').textContent = fmt(change ? result.bestSens : sens, 3);
    $('range').textContent = enough
      ? 'Estimate ' + fmt(result.bestSens, 3) + ' (' + fmt(result.bestCm, 1) + ' cm/360°) · 80% range ' + fmt(result.lowSens, 3) + ' – ' + fmt(result.highSens, 3)
      : '';
    const command = 'sensitivity ' + Number(result.bestSens || sens).toFixed(3);
    const copy = $('copy');
    copy.hidden = !change;
    copy.textContent = command + '  ·  Copy';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(command);
        copy.textContent = command + '  ·  Copied';
      } catch {
        copy.textContent = command;
        getSelection().selectAllChildren(copy);
        warn('Press Ctrl + C to copy the command.');
      }
    };
    $('verdict').textContent = enough ? result.message : 'Blocks played so far: ' + blocks.length + '. Play a full round for the first result, these blocks count too.';
    $('note').textContent = (enough ? 'Chance that the estimate beats your current sens: ' + fmt(result.confidence * 100, 0)
      + '%, expected gain ' + fmt(result.gainPct, 1) + '%. ' : '') + (result.overshootNote || '');
    $('sure').hidden = !enough;
    $('sureBar').style.width = clamp(100 * (45 - spread) / (45 - SURE), 4, 100) + '%';
    $('sureText').textContent = '±' + fmt(spread, 0) + '%';
    $('nextText').textContent = !enough ? 'A new round has about 10 blocks and takes around 12 minutes. You can stop and continue later.'
      : sure ? 'The result is clear. Play CS2 with this sens for a few days, then confirm it with another round if you like.'
        : result.lossPct < 0.7 ? 'The estimate can still move by ±' + fmt(spread, 0) + '%, but you perform almost the same everywhere in that range.'
          : 'The estimate can still move by ±' + fmt(spread, 0) + '%. Play another fine-tuning round, ideally on another day.';
    $('next').textContent = enough ? 'Fine-tuning round' : 'New round';
    $('next').onclick = () => begin(enough ? Math.max(...sessions.map(s => s.stage)) + 1 : 1, data.settings);
    plot(result, sens);
  }

  function plot({ curve = [], points = [], bestSens }, current) {
    const graph = $('graph');
    graph.parentElement.hidden = !curve?.length;
    graph.closest('.resultGrid').classList.toggle('single', !curve?.length);
    if (!curve?.length) {
      graph.textContent = 'Not enough data to draw the curve.';
      return;
    }
    const samples = [...curve, ...points];
    const xs = samples.map(p => Math.log(p.sens));
    xs.push(Math.log(current), Math.log(bestSens || current));
    const ys = samples.flatMap(p => [p.lo ?? p.pct, p.hi ?? p.pct, p.pct]);
    const left = Math.min(...xs), right = Math.max(...xs);
    const lo = Math.floor(Math.min(0, ...ys)), hi = Math.ceil(Math.max(0, ...ys));
    const x = v => 65 + 496 * (Math.log(v) - left) / (right - left || 1);
    const y = v => 45 + 202 * (hi - v) / (hi - lo || 1);
    const line = (x1, y1, x2, y2, color, dash = '') =>
      '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + color + '" stroke-dasharray="' + (dash || 'none') + '"/>';
    const label = (x, y, value, align = 'middle') =>
      '<text x="' + x + '" y="' + y + '" text-anchor="' + align + '">' + value + '</text>';
    const path = (list, key) => list.map(p => x(p.sens) + ',' + y(p[key] ?? p.pct)).join(' ');
    let svg = '<svg viewBox="0 0 600 312" role="img" aria-label="Performance compared with the current sensitivity" fill="#c3cad4" font-size="15">';
    svg += label(8, 19, 'Performance difference (%)', 'start') + label(313, 307, 'CS2 sensitivity');
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * i / 4;
      const s = Math.exp(left + (right - left) * i / 4);
      svg += line(65, y(v), 561, y(v), '#ffffff1f') + label(54, y(v) + 5, fmt(v), 'end');
      svg += label(x(s), 273, fmt(s, 3));
    }
    svg += line(65, y(0), 561, y(0), '#939c9f', '3 4');
    svg += '<polygon points="' + path(curve, 'hi') + ' ' + path(curve.slice().reverse(), 'lo') + '" fill="#16d3d9" opacity=".18"/>';
    svg += '<polyline points="' + path(curve, 'pct') + '" fill="none" stroke="#16d3d9" stroke-width="2.5"/>';
    if (bestSens) svg += line(x(bestSens), 34, x(bestSens), 248, '#ffb547');
    svg += line(x(current), 34, x(current), 248, '#f2efe6', '6 4');
    for (const p of points) {
      svg += '<circle cx="' + x(p.sens) + '" cy="' + y(p.pct) + '" r="5" stroke="#12161c" stroke-width="1.5" fill="#f6f4ed"><title>'
        + fmt(p.sens, 3) + ' · ' + fmt(p.pct) + '% · ' + p.n + ' blocks · shot accuracy ' + fmt(100 * p.hitRate, 1) + '%'
        + ' · ' + fmt(p.avgTime) + ' s</title></circle>';
    }
    graph.innerHTML = svg + '</svg>';
  }

  // The user's own CS2 crosshair, scaled and stretched like the game's picture.
  function crosshair() {
    const c = CS2.crosshair;
    if (!c) return;
    const v = innerHeight / c.refHeight;
    const h = v * innerWidth / innerHeight / aspect();
    const color = 'rgba(' + c.color.join(',') + ',' + c.alpha + ')';
    // A thin dark edge even when the game has none: a cyan crosshair would vanish on a cyan target.
    // Whole pixels only, so that no line disappears when it falls between two rows.
    const px = (a, scale) => Math.round(a * scale), one = (a, scale) => Math.max(1, Math.round(a * scale));
    const tx = one(c.thickness, h), ty = one(c.thickness, v), lx = one(c.size, h), ly = one(c.size, v), gx = px(c.gap, h), gy = px(c.gap, v);
    const x0 = -Math.ceil(tx / 2), y0 = -Math.ceil(ty / 2), line = one(c.outline || 1, v);
    const bar = (x, y, w, H) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + H + '"/>';
    const bars = bar(x0 - gx - lx, y0, lx, ty) + bar(x0 + tx + gx, y0, lx, ty) + (c.t ? '' : bar(x0, y0 - gy - ly, tx, ly))
      + bar(x0, y0 + ty + gy, tx, ly) + (c.dot ? bar(x0, y0, tx, ty) : '');
    const w = lx + gx + tx + line + 1, H = ly + gy + ty + line + 1;
    const box = $('cross');
    box.className = 'own';
    box.innerHTML = '<svg width="' + 2 * w + '" height="' + 2 * H + '" viewBox="' + [-w, -H, 2 * w, 2 * H].join(' ') + '" shape-rendering="crispEdges">'
      + '<g fill="#04141c" stroke="#04141c" stroke-width="' + 2 * line + '">' + bars + '</g><g fill="' + color + '">' + bars + '</g></svg>';
  }

  // ---------------------------------------------------------------- start
  function applyCs2() {
    if (CS2.sens) data.settings.sens = CS2.sens;
    if (CS2.res) data.settings.ratio = CS2.res[0] / CS2.res[1] < 1.5 ? '4:3' : '16:9';
    if (mouse?.dpi) data.settings.dpi = mouse.dpi;
    YAW = CS2.yaw || 0.022;
    PITCH = (CS2.pitch || 0.022) * (CS2.yScale || 1);
  }
  // Blocks from before 25 December 2026 were played at 30 FPS. They stay on disk but are not counted, and an
  // unfinished round with such blocks starts over.
  if (data.pending && !data.sessions[data.pending.session]?.blocks.every(fair)) data.pending = null;
  if (testing || params.has('bot')) window.__sens = {
    state, look, fire, errorTo, get arena() { return arena; },
    counts: (yaw, pitch) => [(yaw - state.yaw) / movementScale, (state.pitch - pitch) / pitchScale]
  };
  (async () => {
    const status = await api('dpi').catch(() => null);
    if (status) {
      CS2 = status.cs2 || {};
      GAIN = status.gain || 1;
      if (status.mouse?.dpi) mouse = status.mouse;
    }
    if (!data.pending) applyCs2();
    else {
      YAW = CS2.yaw || 0.022;
      PITCH = (CS2.pitch || 0.022) * (CS2.yScale || 1);
    }
    setup();
    loadArena();
    if (status?.flat === false) warn('Mouse acceleration is on in Hyprland. The measurement is only right with accel_profile = flat.');
  })();
})();
