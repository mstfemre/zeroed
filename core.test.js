'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');
const {
  cm360, sensFromCm, rng, makeCandidates, refineCandidates, makeSchedule, makeShots, scoreBlock, analyze
} = require('./core.js');

const DPI = 800;
const CURVATURE = -Math.log(0.88) / Math.log(2) ** 2;

function close(actual, expected, tolerance = 1e-10) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≈ ${expected} (±${tolerance})`);
}

test('exports the same API in Node and as window.SensCore without a DOM', () => {
  const window = {};
  runInNewContext(readFileSync(require.resolve('./core.js'), 'utf8'), { window });
  const api = ['cm360', 'sensFromCm', 'rng', 'makeCandidates', 'refineCandidates',
    'makeSchedule', 'makeShots', 'scoreBlock', 'analyze'];
  assert.deepEqual(Object.keys(window.SensCore).sort(), api.slice().sort());
  assert.deepEqual(Object.keys(require('./core.js')).sort(), api.slice().sort());
  close(window.SensCore.cm360(DPI, 0.6), cm360(DPI, 0.6));
});

test('CS2 conversions and seeded random numbers', () => {
  close(cm360(DPI, 0.6), 86.5909090909091);
  for (const dpi of [400, 800, 1600]) {
    for (const cm of [25, 50, 85]) close(cm360(dpi, sensFromCm(dpi, cm)), cm);
  }
  function sequence(seed) {
    const random = rng(seed);
    return Array.from({ length: 20 }, () => random());
  }
  for (const seed of [0, 1, -1, 4294967295]) {
    const values = sequence(seed);
    assert.deepEqual(values, sequence(seed));
    assert.ok(values.every(value => value >= 0 && value < 1));
  }
  assert.notDeepEqual(sequence(1), sequence(2));
});

test('initial candidates are logarithmic, include current sens and refine around the peak', () => {
  const grid = Array.from({ length: 5 }, (_, i) => 25 * (85 / 25) ** (i / 4));
  for (const sens of [0.6, 1.3214, 3]) {
    const cm = cm360(DPI, sens);
    const expected = grid.slice();
    if (cm < 25 || cm > 85) expected.push(cm);
    else {
      const nearest = expected.map(point => Math.abs(cm - point));
      expected[nearest.indexOf(Math.min(...nearest))] = cm;
    }
    const candidates = makeCandidates({ dpi: DPI, sens });
    assert.deepEqual(candidates.map(item => item.sens), expected.sort((a, b) => a - b)
      .map(point => Number(sensFromCm(DPI, point).toFixed(3))));
    assert.ok(candidates.some(item => item.sens === Number(sens.toFixed(3))));
    candidates.forEach(item => close(item.cm, cm360(DPI, item.sens)));
  }
  for (const cm of [24.9999, 25, 85, 85.0001]) {
    const sens = sensFromCm(DPI, cm);
    const rounded = makeCandidates({ dpi: DPI, sens }).map(item => item.sens);
    assert.equal(rounded.length, 5);
    assert.equal(new Set(rounded).size, 5);
    assert.ok(rounded.includes(Number(sens.toFixed(3))));
  }
  assert.equal(refineCandidates({ bestCm: 48 }, { dpi: DPI, sens: sensFromCm(DPI, 80) }).length, 4);
  assert.equal(refineCandidates({ bestCm: 48 }, { dpi: DPI, sens: sensFromCm(DPI, 48.5) }).length, 3);
  close(refineCandidates({ bestCm: 48, spreadPct: 5 }, { dpi: DPI })[2].cm, 48 * 1.28, 0.1);
  const refined = refineCandidates({ bestCm: 48 }, { dpi: DPI });
  assert.equal(refined.length, 3);
  [48, 48 / 1.5, 48 * 1.5].forEach((cm, i) => {
    assert.deepEqual(refined[i], {
      sens: Number(sensFromCm(DPI, cm).toFixed(3)),
      cm: cm360(DPI, Number(sensFromCm(DPI, cm).toFixed(3)))
    });
  });
});

test('every schedule pass contains all candidates and reverses the first pass with a boundary swap', () => {
  for (const sens of [0.6, 1.25]) {
    const candidates = makeCandidates({ dpi: DPI, sens });
    const ids = candidates.map(item => item.sens);
    const orders = new Set();
    for (let seed = 0; seed < 64; seed++) {
      const schedule = makeSchedule(candidates, 4, rng(seed));
      assert.equal(schedule.length, 4 * ids.length);
      for (let pass = 0; pass < 4; pass++) {
        const group = schedule.slice(pass * ids.length, (pass + 1) * ids.length);
        assert.ok(group.every(item => item.pass === pass));
        assert.deepEqual(group.map(item => item.sens).sort(), ids.slice().sort());
        group.forEach(({ sens, cm }) => close(cm, cm360(DPI, sens)));
      }
      assert.ok(schedule.every((item, i) => !i || item.sens !== schedule[i - 1].sens));
      const first = schedule.slice(0, ids.length).map(item => item.sens);
      const reversed = first.slice().reverse();
      [reversed[0], reversed[1]] = [reversed[1], reversed[0]];
      assert.deepEqual(schedule.slice(ids.length, 2 * ids.length).map(item => item.sens), reversed);
      assert.deepEqual(makeSchedule(candidates, 4, rng(seed)), schedule);
      orders.add(first.join(','));
    }
    assert.ok(orders.size > 10);
  }
});

test('shots keep the same difficulty set across seeds, with fixed counts and balanced sides', () => {
  const difficulty = shots => shots.map(({ kind, yaw, pitch, size, warmup }) =>
    [kind, Math.abs(yaw), pitch, size, warmup].join(',')).sort();
  const baseline = difficulty(makeShots(rng(0)));
  const limits = {
    flick: [10, 6, 25, 0.8, 1.8],
    micro: [6, 1.5, 5, 0.5, 1],
    wide: [4, 55, 100, 1.8, 2.6]
  };
  const positions = new Set();
  const sides = new Set();
  for (let i = 0; i < 256; i++) {
    const seed = i * 2654435761;
    const shots = makeShots(rng(seed));
    assert.equal(shots.length, 26);
    assert.ok(shots.every((shot, index) => shot.warmup === (index < 6) && Math.abs(shot.pitch) <= 2));
    assert.deepEqual(difficulty(shots), baseline);
    assert.equal(shots.slice(0, 6).filter(shot => shot.yaw > 0).length, 3);
    for (const [kind, [count, minYaw, maxYaw, minSize, maxSize]] of Object.entries(limits)) {
      const group = shots.slice(6).filter(shot => shot.kind === kind);
      assert.equal(group.length, count);
      assert.equal(group.filter(shot => shot.yaw > 0).length, count / 2);
      for (const { yaw, size } of group) {
        assert.ok(Math.abs(yaw) >= minYaw && Math.abs(yaw) <= maxYaw);
        assert.ok(size >= minSize && size <= maxSize);
      }
    }
    positions.add(shots.map(shot => Math.abs(shot.yaw)).join(','));
    if (shots.find(shot => !shot.warmup && Math.abs(shot.yaw) === 100).yaw > 0) sides.add(1);
    else sides.add(-1);
  }
  assert.ok(positions.size > 200);
  assert.equal(sides.size, 2);
});

function shot(kind, time, firstHit = true, overshoot = 0) {
  return { kind, time, firstHit, shotsFired: firstHit ? 1 : 2, overshoot, warmup: false };
}

test('block score uses log costs, a first-hit penalty, per-kind trimming and tracking', () => {
  const shots = [
    shot('flick', 0.001), ...Array.from({ length: 8 }, () => shot('flick', 0.5, true, 0.2)),
    shot('flick', 100), ...Array.from({ length: 6 }, () => shot('micro', 0.25, false, -0.1)),
    ...Array.from({ length: 4 }, () => shot('wide', 1)),
    { ...shot('wide', 1000, false, 10), warmup: true }
  ];
  const expected = 0.12 + 0.14 * Math.log2(8 / 2 + 1);
  const grid = Array.from({ length: 5 }, () => ({ time: expected * 1.2, size: 2, distance: 8, firstHit: true }));
  const result = scoreBlock({ shots, grid, tracking: { onTarget: 0.8, meanErr: 0.5 } });
  close(result.grid, -Math.log(1.2));
  assert.deepEqual(Object.keys(result).sort(),
    ['score', 'flick', 'micro', 'wide', 'grid', 'tracking', 'hitRate', 'overshoot'].sort());
  close(result.flick, -Math.log(0.5));
  close(result.micro, -Math.log(0.25 + 0.35));
  close(result.wide, 0);
  close(result.tracking, -Math.log(0.5 + 0.3));
  close(result.score, 0.30 * result.flick + 0.20 * result.micro + 0.10 * result.wide + 0.20 * result.grid + 0.20 * result.tracking);
  close(result.hitRate, 20 / 26);
  close(result.overshoot, (8 * 0.2 - 6 * 0.1) / 20);
});

function normal(random) {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

function simulateSchedule(schedule, {
  peakCm, random, session = 0, startIndex = 0, offset = 0, learning = 0.006, noise = 0.04,
  curvature = CURVATURE
}) {
  return schedule.map((item, i) => {
    const index = startIndex + i;
    const performance = offset + learning * index + noise * normal(random)
      - curvature * Math.log(item.cm / peakCm) ** 2;
    const scale = Math.exp(-performance);
    const baseTime = { flick: 0.62, micro: 0.50, wide: 0.95 };
    const shots = makeShots(random).map(({ kind, yaw, pitch, size, warmup }) => {
      const firstHit = random() >= 0.12;
      const time = baseTime[kind] * scale - (firstHit ? 0 : 0.35);
      return { ...shot(kind, time, firstHit, 0.15 * Math.log(peakCm / item.cm)), yaw, pitch, size, warmup };
    });
    return { ...item, index, session, shots, tracking: { onTarget: 0.75, meanErr: 0.9 * scale - 0.3 } };
  });
}

test('the model recovers the peak with separate learning slopes and offsets by session', () => {
  const currentSens = sensFromCm(DPI, 30);
  const candidates = makeCandidates({ dpi: DPI, sens: currentSens });
  const blocks = [0, 1].flatMap(session => simulateSchedule(makeSchedule(candidates, 2, rng(session)), {
    peakCm: 50, random: rng(100 + session), session, offset: session * 0.2,
    learning: session ? -0.022 : 0.016, noise: 0
  }));
  const options = { dpi: DPI, currentSens };
  const result = analyze(blocks, options);
  assert.deepEqual(result, analyze(blocks, options));
  assert.deepEqual(Object.keys(result).sort(), [
    'verdict', 'bestSens', 'bestCm', 'lowSens', 'highSens', 'spreadPct', 'lossPct', 'blocks', 'gainPct', 'confidence',
    'curve', 'points', 'overshootNote', 'message'
  ].sort());
  assert.equal(result.verdict, 'change');
  close(result.bestCm, 50, 0.5);
  close(result.bestSens, sensFromCm(DPI, result.bestCm));
  assert.ok(result.lowSens < result.bestSens && result.highSens > result.bestSens);
  assert.ok(result.spreadPct > 5 && result.spreadPct < 15 && result.lossPct < 0.5);
  assert.equal(result.blocks, blocks.length);
  assert.ok(result.confidence > 0.95);
  close(result.gainPct, 100 * Math.expm1(CURVATURE * Math.log(30 / 50) ** 2), 1);
  const current = result.curve.find(point => Math.abs(point.sens - currentSens) < 1e-10);
  assert.deepEqual(Object.keys(current).sort(), ['sens', 'cm', 'pct', 'lo', 'hi'].sort());
  close(current.pct, 0);
  close(current.lo, 0);
  close(current.hi, 0);
  const testedCurrent = result.points.find(point => point.sens === Number(currentSens.toFixed(3)));
  assert.deepEqual(Object.keys(testedCurrent).sort(), ['sens', 'cm', 'pct', 'n', 'hitRate', 'avgTime', 'overshoot'].sort());
  close(testedCurrent.pct, 0);
  assert.equal(testedCurrent.n, 4);
  assert.ok(testedCurrent.avgTime > 0 && testedCurrent.hitRate > 0 && testedCurrent.hitRate <= 1);
});

test('the model clips an untested peak and applies the minimum gain to interior peaks', () => {
  const currentSens = sensFromCm(DPI, 49);
  const candidates = makeCandidates({ dpi: DPI, sens: currentSens });
  const schedule = makeSchedule(candidates, 2, rng(39));
  const options = { dpi: DPI, currentSens };
  const exact = peakCm => simulateSchedule(schedule, { peakCm, random: rng(17), noise: 0 });
  const edge = analyze(exact(110), options);
  assert.equal(edge.verdict, 'edge');
  close(edge.bestCm, Math.max(...candidates.map(item => item.cm)));
  const nearby = analyze(exact(50), options);
  close(nearby.bestCm, 50, 1);
  assert.equal(nearby.verdict, 'keep');
  assert.ok(nearby.gainPct < 2);
});

test('missing tracking, NaN, a single session and singular fits are handled', () => {
  const missing = scoreBlock({
    shots: [shot('flick', 0.5), shot('flick', NaN), shot('wide', 0.8, true, NaN)],
    tracking: { onTarget: NaN, meanErr: NaN }
  });
  assert.equal(missing.tracking, null);
  assert.equal(missing.micro, null);
  close(missing.overshoot, 0);
  close(missing.score, (-0.30 * Math.log(0.5) - 0.10 * Math.log(0.8)) / 0.40);
  assert.equal(scoreBlock({ shots: [null, shot('flick', NaN)] }).score, null);

  const currentSens = sensFromCm(DPI, 40);
  const options = { dpi: DPI, currentSens };
  const candidates = makeCandidates({ dpi: DPI, sens: currentSens });
  const blocks = simulateSchedule(makeSchedule(candidates, 2, rng(79)), {
    peakCm: 55, random: rng(12), noise: 0
  });
  const noTracking = blocks.map(block => ({ ...block, tracking: undefined, index: NaN }));
  const single = analyze([...noTracking, null, { ...noTracking[0], cm: NaN }], options);
  close(single.bestCm, 55, 1.5);
  assert.equal(analyze(blocks.slice(1), options).verdict, 'insufficient');
  const threeSens = new Set(candidates.slice(0, 3).map(candidate => candidate.sens));
  const threeCandidates = blocks.filter(block => threeSens.has(block.sens));
  assert.equal(analyze([...threeCandidates, ...threeCandidates], options).verdict, 'insufficient');
  assert.equal(analyze(blocks, { ...options, currentSens: NaN }).verdict, 'insufficient');
  const singular = analyze(blocks.map((block, session) => ({ ...block, session })), options);
  assert.equal(singular.verdict, 'insufficient');
  assert.match(singular.message, /warming up/);
  assert.equal(singular.bestSens, null);
});

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function syntheticPlayer(i, peakCm, curvature = CURVATURE) {
  const currentSens = sensFromCm(DPI, 30 + (i * 17) % 52);
  const options = { dpi: DPI, currentSens };
  const random = rng(0x750a4000 + i);
  const candidates = makeCandidates({ dpi: DPI, sens: currentSens });
  const model = { peakCm, random, curvature, learning: 0.003 + 0.009 * random() };
  const screening = simulateSchedule(makeSchedule(candidates, 2, random), model);
  const first = analyze(screening, options);
  const followup = simulateSchedule(makeSchedule(refineCandidates(first, options), 2, random), {
    ...model, startIndex: screening.length
  });
  return { first, final: analyze([...screening, ...followup], options) };
}

test('60 synthetic players recover peaks at 35, 50 and 65 cm', t => {
  const peaks = [35, 50, 65];
  const results = Array.from({ length: 60 }, (_, i) => {
    const peakCm = peaks[i % peaks.length];
    const { first, final } = syntheticPlayer(i, peakCm);
    assert.ok(Number.isFinite(first.bestCm) && Number.isFinite(final.bestCm));
    return { peakCm, first: Math.abs(first.bestCm / peakCm - 1), final: Math.abs(final.bestCm / peakCm - 1) };
  });
  const percent = fraction => (100 * fraction).toFixed(2) + '%';
  const finalMedian = median(results.map(row => row.final));
  t.diagnostic(`n=60, first-pass median error ${percent(median(results.map(row => row.first)))}, final median error ${percent(finalMedian)}`);
  for (const peakCm of peaks) {
    const group = results.filter(row => row.peakCm === peakCm);
    const error = median(group.map(row => row.final));
    t.diagnostic(`peak ${peakCm} cm, n=${group.length}, final median error ${percent(error)}`);
    assert.ok(error < 0.20);
  }
  assert.ok(finalMedian < 0.20);
});

test('60 flat-curve players have at most 10% change verdicts', t => {
  const counts = { change: 0, keep: 0, edge: 0, insufficient: 0 };
  for (let i = 0; i < 60; i++) counts[syntheticPlayer(60 + i, 50, 0).final.verdict]++;
  t.diagnostic(`n=60, change=${counts.change} (${(100 * counts.change / 60).toFixed(2)}%), keep=${counts.keep}, edge=${counts.edge}, insufficient=${counts.insufficient}`);
  assert.equal(counts.insufficient, 0);
  assert.ok(counts.change / 60 <= 0.10);
});
