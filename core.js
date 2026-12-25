(function (factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    window.SensCore = factory();
  }
})(function () {
  'use strict';

  const CM_FACTOR = 360 * 2.54 / 0.022;
  const SHOT_WEIGHTS = { flick: 0.30, micro: 0.20, wide: 0.10 };
  const GRID_WEIGHT = 0.20;
  const TRACKING_WEIGHT = 0.20;
  const SAMPLES = 800;
  // What is assumed before any block is played, all weak: the best distance of CS players is spread widely around
  // 50 cm/360, a sens twice too high or low costs very roughly 5 to 25 %, and one block has about 5.5 % noise.
  const PRIOR = { center: Math.log(50), spread: 0.5, bend: 0.35, noise: 0.055, noiseWeight: 4 };

  function positive(value) {
    return Number.isFinite(value) && value > 0;
  }

  function cm360(dpi, sens) {
    return CM_FACTOR / dpi / sens;
  }

  function sensFromCm(dpi, cm) {
    return CM_FACTOR / dpi / cm;
  }

  function rng(seed) {
    let state = seed >>> 0;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      let bits = Math.imul(state ^ (state >>> 15), state | 1);
      bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
      return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
    };
  }

  function candidate(dpi, sens) {
    const rounded = Math.max(0.001, Number(sens.toFixed(3)));
    return { sens: rounded, cm: cm360(dpi, rounded) };
  }

  function makeCandidates({ dpi, sens }) {
    if (!positive(dpi) || !positive(sens)) return [];
    const distances = Array.from({ length: 5 }, (_, i) => 25 * (85 / 25) ** (i / 4));
    const candidates = distances.map(cm => candidate(dpi, sensFromCm(dpi, cm)));
    const current = candidate(dpi, sens);
    // Compare in sensitivity units to keep exact endpoints in range after conversion.
    if (sens > sensFromCm(dpi, 25) || sens < sensFromCm(dpi, 85)) {
      if (!candidates.some(item => item.sens === current.sens)) candidates.push(current);
    } else {
      const currentCm = cm360(dpi, sens);
      const nearest = distances.reduce((best, cm, i) =>
        Math.abs(cm - currentCm) < Math.abs(distances[best] - currentCm) ? i : best, 0);
      candidates[nearest] = current;
    }
    return candidates.sort((a, b) => a.cm - b.cm);
  }

  // Later stages play the estimate, a step to each side and the current sens. Wide steps locate a peak much better
  // than close ones, because the two sides then differ by more than the noise. As the estimate settles the steps
  // shrink, so that a curve that is steeper on one side pulls it away less.
  function refineCandidates(result, { dpi, sens }) {
    if (!positive(dpi) || !positive(result?.bestCm)) return [];
    const step = Math.max(1.28, Math.min(1.5, 1 + 0.02 * (result.spreadPct ?? 25)));
    const list = [1, 1 / step, step].map(factor => candidate(dpi, sensFromCm(dpi, result.bestCm * factor)));
    if (positive(sens)) {
      const current = candidate(dpi, sens);
      const near = list.findIndex(item => Math.abs(Math.log(item.cm / current.cm)) < 0.05);
      if (near < 0) list.push(current); else list[near] = current;
    }
    return list;
  }

  function shuffle(items, random) {
    const shuffled = items.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  function makeSchedule(candidates, passes, random) {
    if (!candidates.length || !Number.isFinite(passes) || passes < 1) return [];
    const first = shuffle(candidates, random);
    const schedule = [];
    for (let pass = 0; pass < Math.floor(passes); pass++) {
      const order = pass === 0 ? first : pass === 1 ? first.slice().reverse() : shuffle(candidates, random);
      const previous = schedule[schedule.length - 1];
      if (previous?.sens === order[0].sens) {
        const different = order.findIndex(item => item.sens !== previous.sens);
        if (different > 0) [order[0], order[different]] = [order[different], order[0]];
      }
      for (const { sens, cm } of order) schedule.push({ sens, cm, pass });
    }
    return schedule;
  }

  // Each row fixes unsigned yaw, pitch and size for one target.
  const SCORED_SHOTS = {
    flick: [
      [6, -0.8, 1.0], [8, 1.2, 1.5], [10, 0.4, 0.8], [12, -1.6, 1.6],
      [14, 1.8, 1.2], [16, -0.4, 1.8], [18, 0.8, 1.4], [20, -1.2, 0.9],
      [23, 1.6, 1.7], [25, -1.8, 1.1]
    ],
    micro: [
      [1.5, 0.2, 0.7], [2.1, -0.6, 0.5], [2.8, 0.8, 0.9],
      [3.4, -1.0, 0.8], [4.2, 0.6, 1.0], [5, -0.2, 0.6]
    ],
    wide: [[55, -2, 2.4], [70, 1.4, 1.8], [85, -1.4, 2.6], [100, 2, 2.1]]
  };
  const WARMUP_SHOTS = {
    flick: [[9, -0.5, 1.6], [17, 0.5, 1.4]],
    micro: [[2, -0.4, 0.9], [3, 0.4, 0.8]],
    wide: [[58, -1, 2.5], [77, 1, 2.3]]
  };

  function makeShots(random) {
    function phase(table, warmup) {
      const shots = [];
      for (const [kind, targets] of Object.entries(table)) {
        const sides = shuffle(targets.map((_, i) => i % 2 === 0 ? 1 : -1), random);
        targets.forEach(([distance, pitch, size], i) => {
          shots.push({ kind, yaw: distance * sides[i], pitch, size, warmup });
        });
      }
      return shuffle(shots, random);
    }
    return [...phase(WARMUP_SHOTS, true), ...phase(SCORED_SHOTS, false)];
  }

  function mean(values) {
    if (!values.length) return null;
    return values.reduce((sum, value) => sum + value / values.length, 0);
  }

  function trimmedMean(values) {
    values.sort((a, b) => a - b);
    const trim = Math.floor(values.length * 0.10);
    return mean(values.slice(trim, values.length - trim));
  }

  function blockData(block) {
    const costs = { flick: [], micro: [], wide: [] };
    const times = [];
    const overshoots = [];
    let hits = 0;
    let fired = 0;
    for (const shot of Array.isArray(block?.shots) ? block.shots : []) {
      if (!shot || shot.warmup || !Object.hasOwn(costs, shot.kind)) continue;
      if (!Number.isFinite(shot.time) || shot.time < 0) continue;
      const time = shot.time + (shot.firstHit ? 0 : 0.35);
      if (!positive(time)) continue;
      costs[shot.kind].push(Math.log(time));
      times.push(shot.time);
      if (Number.isFinite(shot.overshoot)) overshoots.push(shot.overshoot);
      if (positive(shot.shotsFired)) {
        fired += shot.shotsFired;
        hits++;
      }
    }

    let weighted = 0;
    let weight = 0;
    const scores = {};
    for (const [kind, kindWeight] of Object.entries(SHOT_WEIGHTS)) {
      const cost = trimmedMean(costs[kind]);
      scores[kind] = cost === null ? null : -cost;
      if (cost !== null) {
        weighted += kindWeight * scores[kind];
        weight += kindWeight;
      }
    }
    // Grid kills differ in distance because the player picks the order, so each time is
    // compared with a fixed Fitts estimate for that distance and size.
    const grid = [];
    for (const kill of Array.isArray(block?.grid) ? block.grid : []) {
      if (!kill || !positive(kill.time) || !positive(kill.size) || !(kill.distance >= 0)) continue;
      const time = kill.time + (kill.firstHit ? 0 : 0.35);
      grid.push(Math.log(time / (0.12 + 0.14 * Math.log2(kill.distance / kill.size + 1))));
    }
    // No hit at all is worse than any slow hit.
    if (Array.isArray(block?.grid) && !block.grid.length) grid.push(Math.log(5 / 0.4));
    const gridCost = trimmedMean(grid);
    scores.grid = gridCost === null ? null : -gridCost;
    if (gridCost !== null) {
      weighted += GRID_WEIGHT * scores.grid;
      weight += GRID_WEIGHT;
    }
    const error = block?.tracking?.meanErr;
    const tracking = Number.isFinite(error) && error >= 0 ? -Math.log(error + 0.3) : null;
    if (tracking !== null) {
      weighted += TRACKING_WEIGHT * tracking;
      weight += TRACKING_WEIGHT;
    }
    return {
      score: weight ? weighted / weight : null,
      ...scores,
      tracking,
      hitRate: fired ? hits / fired : null,
      overshoot: mean(overshoots),
      times,
      overshoots,
      hits,
      fired
    };
  }

  function scoreBlock(block) {
    const { score, flick, micro, wide, grid, tracking, hitRate, overshoot } = blockData(block);
    return { score, flick, micro, wide, grid, tracking, hitRate, overshoot };
  }

  function fit(rows) {
    const sessions = new Map();
    for (const row of rows) {
      if (!sessions.has(row.session)) sessions.set(row.session, []);
      sessions.get(row.session).push(row);
    }

    // Remove each session's intercept and index slope from score, x and x².
    // The two remaining predictors then give the common sensitivity curve.
    const nuisance = new Map();
    let xx = 0;
    let xq = 0;
    let qq = 0;
    let xy = 0;
    let qy = 0;
    let yy = 0;
    let spent = 0;
    for (const [session, group] of sessions) {
      const indexMean = mean(group.map(row => row.index));
      const xMean = mean(group.map(row => row.x));
      const qMean = mean(group.map(row => row.q));
      const yMean = mean(group.map(row => row.score));
      let tt = 0;
      let tx = 0;
      let tq = 0;
      let ty = 0;
      for (const row of group) {
        const t = row.index - indexMean;
        tt += t * t;
        tx += t * (row.x - xMean);
        tq += t * (row.q - qMean);
        ty += t * (row.score - yMean);
      }
      spent += tt ? 2 : 1;
      const xSlope = tt ? tx / tt : 0;
      const qSlope = tt ? tq / tt : 0;
      const ySlope = tt ? ty / tt : 0;
      for (const row of group) {
        const t = row.index - indexMean;
        const x = row.x - xMean - t * xSlope;
        const q = row.q - qMean - t * qSlope;
        const y = row.score - yMean - t * ySlope;
        xx += x * x;
        xq += x * q;
        qq += q * q;
        xy += x * y;
        qy += q * y;
        yy += y * y;
      }
      nuisance.set(session, { indexMean, xMean, qMean, yMean, xSlope, qSlope, ySlope });
    }
    const determinant = xx * qq - xq * xq;
    if (xx <= 1e-20 || qq <= 1e-20 || !(determinant > 1e-10 * xx * qq)) return null;
    const linear = (qq * xy - xq * qy) / determinant;
    const quadratic = (xx * qy - xq * xy) / determinant;
    if (!Number.isFinite(linear) || !Number.isFinite(quadratic)) return null;
    return { linear, quadratic, nuisance, sums: { xx, xq, qq, xy, qy, yy }, freedom: rows.length - spent };
  }

  // Probability of every peak position and bend given the blocks. Score = -bend * (x - peak)², with each session's
  // level and learning slope already removed and the unknown noise integrated out.
  function posterior({ sums, freedom }, center) {
    const cells = [];
    let top = -Infinity;
    for (let cm = 18; cm <= 115; cm *= 1.015) {
      const at = Math.log(cm), peak = at - center;
      for (let i = 0; i < 36; i++) {
        const bend = 0.004 + 0.03 * i, linear = 2 * bend * peak, quadratic = -bend;
        const errors = sums.yy - 2 * (linear * sums.xy + quadratic * sums.qy)
          + linear * linear * sums.xx + 2 * linear * quadratic * sums.xq + quadratic * quadratic * sums.qq;
        const log = -(PRIOR.noiseWeight + freedom) / 2 * Math.log(PRIOR.noiseWeight * PRIOR.noise ** 2 + Math.max(0, errors))
          - ((at - PRIOR.center) / PRIOR.spread) ** 2 / 2 - (bend / PRIOR.bend) ** 2 / 2;
        top = Math.max(top, log);
        cells.push({ peak, bend, linear, quadratic, log });
      }
    }
    let total = 0;
    for (const cell of cells) total += cell.weight = Math.exp(cell.log - top);
    for (const cell of cells) cell.weight /= total;
    return cells;
  }

  // Real curves are not exactly parabolas; this keeps the range honest however many blocks are played.
  const MODEL_ERROR = 0.06;
  function normal(random) {
    return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  }

  function draw(cells, count, random) {
    const samples = [];
    let i = 0, sum = cells[0].weight;
    const start = random();
    for (let k = 0; k < count; k++) {
      while (sum < (k + start) / count && i < cells.length - 1) sum += cells[++i].weight;
      samples.push(cells[i]);
    }
    return samples;
  }

  function evaluate({ linear, quadratic }, x) {
    return x * (linear + x * quadratic);
  }

  function adjustedScore(model, row) {
    const { indexMean, xMean, qMean, yMean, xSlope, qSlope, ySlope } = model.nuisance.get(row.session);
    const t = row.index - indexMean;
    return row.score - (yMean + t * ySlope)
      + model.linear * (xMean + t * xSlope) + model.quadratic * (qMean + t * qSlope);
  }

  function interval(values) {
    values.sort((a, b) => a - b);
    function quantile(p) {
      const i = (values.length - 1) * p;
      const lower = values[Math.floor(i)];
      return lower + (values[Math.ceil(i)] - lower) * (i % 1);
    }
    return values.length ? [quantile(0.10), quantile(0.90)] : [null, null];
  }

  function analyze(blocks, { dpi, currentSens } = {}) {
    const insufficient = {
      verdict: 'insufficient', bestSens: null, bestCm: null, lowSens: null, highSens: null,
      spreadPct: null, lossPct: null, blocks: 0, gainPct: 0, confidence: 0, curve: [], points: [], overshootNote: '',
      message: 'A recommendation needs at least 10 valid blocks at 4 different sensitivities.'
    };
    const currentCm = cm360(dpi, currentSens);
    if (!positive(dpi) || !positive(currentSens) || !positive(currentCm)) return insufficient;

    const candidates = new Map();
    const rows = [];
    const nextIndex = new Map();
    for (const block of Array.isArray(blocks) ? blocks : []) {
      if (!positive(block?.sens) || !positive(block.cm)) continue;
      const session = block.session ?? 0;
      const fallbackIndex = nextIndex.get(session) ?? 0;
      nextIndex.set(session, fallbackIndex + 1);
      const data = blockData(block);
      if (!Number.isFinite(data.score)) continue;
      const index = Number.isFinite(block.index) ? block.index : fallbackIndex;
      const row = { ...data, cm: block.cm, sens: block.sens, session, index };
      rows.push(row);
      if (!candidates.has(row.sens)) candidates.set(row.sens, []);
      candidates.get(row.sens).push(row);
    }
    if (rows.length < 10 || candidates.size < 4) return insufficient;

    const logs = rows.map(row => Math.log(row.cm));
    const min = logs.reduce((a, b) => Math.min(a, b));
    const max = logs.reduce((a, b) => Math.max(a, b));
    const center = (min + max) / 2;
    const current = Math.log(currentCm) - center;
    rows.forEach((row, i) => {
      row.x = logs[i] - center;
      row.q = row.x * row.x;
    });
    const fitted = fit(rows);
    if (!fitted) return { ...insufficient, message: 'These blocks cannot separate the effect of the sens from warming up.' };

    const left = min - center;
    const right = max - center;
    const cells = posterior(fitted, center);
    const expected = value => cells.reduce((sum, cell) => sum + cell.weight * value(cell), 0);
    const model = { linear: expected(c => c.linear), quadratic: expected(c => c.quadratic), nuisance: fitted.nuisance };
    // The peak of the average curve loses the least performance over everything the blocks still allow.
    const peak = -model.linear / (2 * model.quadratic);
    const best = Math.max(left, Math.min(right, peak));
    const bestCm = Math.exp(best + center);
    const bestSens = sensFromCm(dpi, bestCm);
    const pct = difference => 100 * Math.expm1(difference);
    const predictedDifference = (curve, x) => evaluate(curve, x) - evaluate(curve, current);
    const gainPct = Math.max(0, pct(predictedDifference(model, best)));
    const confidence = expected(cell => predictedDifference(cell, best) > 1e-12 ? 1 : 0);
    const random = rng(0x53454e53);
    const samples = draw(cells, SAMPLES, random);
    const [lowSens, highSens] = interval(samples.map(cell =>
      sensFromCm(dpi, Math.exp(cell.peak + center + MODEL_ERROR * normal(random)))));
    // How far the real best sens may still be, and what playing the estimate instead would cost.
    const spreadPct = 100 * (Math.sqrt(highSens / lowSens) - 1);
    const lossPct = pct(expected(cell => cell.bend * (cell.peak - best) ** 2));
    const edge = Math.abs(peak - best) > 0.03;
    const reliable = confidence >= 0.9 && gainPct >= 2;
    const verdict = !reliable ? 'keep' : edge ? 'edge' : 'change';

    const xs = Array.from({ length: 61 }, (_, i) => left + (right - left) * i / 60);
    xs.push(best);
    if (current >= left && current <= right) xs.push(current);
    const curve = xs.sort((a, b) => a - b)
      .filter((x, i) => i === 0 || x !== xs[i - 1])
      .map(x => {
        const cm = Math.exp(x + center);
        const [lo, hi] = interval(samples.map(cell => pct(predictedDifference(cell, x))));
        return { sens: sensFromCm(dpi, cm), cm, pct: pct(predictedDifference(model, x)), lo, hi };
      });

    const currentGroup = candidates.get(currentSens) ?? candidates.get(candidate(dpi, currentSens).sens);
    const baseline = currentGroup ? mean(currentGroup.map(row => adjustedScore(model, row))) : evaluate(model, current);
    const points = [...candidates.values()].map(group => {
      const { sens, cm } = group[0];
      const fired = group.reduce((sum, row) => sum + row.fired, 0);
      const hits = group.reduce((sum, row) => sum + row.hits, 0);
      return {
        sens, cm, pct: pct(mean(group.map(row => adjustedScore(model, row))) - baseline),
        n: group.length, hitRate: fired ? hits / fired : null,
        avgTime: mean(group.flatMap(row => row.times)),
        overshoot: mean(group.flatMap(row => row.overshoots))
      };
    }).sort((a, b) => a.cm - b.cm);

    const overshoot = mean((currentGroup ?? rows).flatMap(row => row.overshoots));
    let overshootNote = '';
    if (overshoot !== null) {
      if (overshoot >= 0.10) overshootNote = 'Your first movement tends to overshoot the target.';
      else if (overshoot <= -0.10) overshootNote = 'Your first movement tends to stop short of the target.';
      else overshootNote = 'Your first movement neither overshoots nor undershoots clearly.';
    }
    const messages = {
      change: 'The data shows that the suggested sens is better than your current one.',
      keep: 'The data shows no advantage big enough to change your current sens.',
      edge: 'The estimated peak is at the edge of the tested range. Play another round to extend it that way.'
    };
    return {
      verdict, bestSens, bestCm, lowSens, highSens, spreadPct, lossPct, blocks: rows.length, gainPct, confidence, curve, points,
      overshootNote, message: messages[verdict]
    };
  }

  return {
    cm360, sensFromCm, rng, makeCandidates, refineCandidates, makeSchedule, makeShots, scoreBlock, analyze
  };
});
