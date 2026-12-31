/* Secret sharing over ordinary integers, ported from
   github.com/akashscherian/Lagrange-Interpolation-Secret-Sharing-Solver.
   A learning project: real Shamir sharing works in a finite field. */

export const MAX_SECRET = 999;
export const PEOPLE = 6;

/* The value at `at` of the curve through the points, as one exact fraction. */
export function interpolate(points, at = 0n) {
  let numerator = 0n;
  let denominator = 1n;
  for (const [i, { x: xi, y: yi }] of points.entries()) {
    let termNumerator = yi;
    let termDenominator = 1n;
    for (const [j, { x: xj }] of points.entries()) {
      if (i === j) continue;
      termNumerator *= at - xj;
      termDenominator *= xi - xj;
    }
    numerator = numerator * termDenominator + termNumerator * denominator;
    denominator *= termDenominator;
  }
  return { numerator, denominator };
}

/* The secret: the curve at x = 0, which has to be a whole number. */
export function lagrangeInterpolation(points) {
  const { numerator, denominator } = interpolate(points);
  if (numerator % denominator !== 0n) {
    throw new Error("Shares do not give a whole-number secret");
  }
  return numerator / denominator;
}

/* coefficients[0] is the secret, coefficients[1] goes with x, and so on. */
export function makeShares(coefficients, people = PEOPLE) {
  return Array.from({ length: people }, (_, i) => {
    const x = BigInt(i + 1);
    return { x, y: coefficients.reduceRight((sum, c) => sum * x + c, 0n) };
  });
}

/* Every way to pick `size` items, in order. */
export function subsets(items, size) {
  if (size === 0) return [[]];
  return items.flatMap((item, i) => subsets(items.slice(i + 1), size - 1).map((rest) => [item, ...rest]));
}

/* What a table of shares says when `needed` of them fix the curve. */
export function rebuild(points, needed) {
  if (points.length < needed) return { state: "few" };
  const base = points.slice(0, needed);
  const agrees = ({ x, y }) => {
    const { numerator, denominator } = interpolate(base, x);
    return numerator === y * denominator;
  };
  if (!points.slice(needed).every(agrees)) return { state: "conflict" };
  try {
    return { state: "whole", secret: lagrangeInterpolation(base) };
  } catch {
    return { state: "fraction" };
  }
}

/* Every secret from 0 to MAX_SECRET that a whole-number curve through these
   points could hide. The curve is whole when all its divided differences are. */
export function possibleSecrets(points) {
  const fits = (secret) => {
    const xs = [0n, ...points.map((p) => p.x)];
    let row = [secret, ...points.map((p) => p.y)];
    for (let gap = 1; row.length > 1; gap++) {
      const next = [];
      for (let i = 0; i + 1 < row.length; i++) {
        const rise = row[i + 1] - row[i];
        const run = xs[i + gap] - xs[i];
        if (rise % run !== 0n) return false;
        next.push(rise / run);
      }
      row = next;
    }
    return true;
  };
  return Array.from({ length: MAX_SECRET + 1 }, (_, s) => s).filter((s) => fits(BigInt(s)));
}

/* Ordinary-number coefficients (always four) of the curve through 1 to 4 points, for drawing. */
export function fitCurve(points) {
  const sum = [0, 0, 0, 0];
  for (const [i, { x: xi, y: yi }] of points.entries()) {
    let term = [yi, 0, 0, 0];
    for (const [j, { x: xj }] of points.entries()) {
      if (i === j) continue;
      term = term.map((c, power) => ((power ? term[power - 1] : 0) - xj * c) / (xi - xj));
    }
    term.forEach((c, power) => { sum[power] += c; });
  }
  return sum;
}

export const valueAt = (curve, x) => ((curve[3] * x + curve[2]) * x + curve[1]) * x + curve[0];

/* A random whole-number curve that starts at the secret, stays between 0 and
   1000 for everyone's point, and bends enough to see. */
export function randomCurve(secret, needed, random = Math.random) {
  const start = Number(secret);
  const spots = { 2: [6], 3: [3, 6], 4: [2, 4, 6] }[needed];
  const minBend = { 2: 260, 3: 240, 4: 190 }[needed];
  let best = null;
  for (let tries = 0; tries < 3000; tries++) {
    const guess = fitCurve([{ x: 0, y: start }, ...spots.map((x) => ({ x, y: 40 + random() * 920 }))]);
    const curve = guess.map(Math.round);
    if (!curve[needed - 1]) continue;
    const path = Array.from({ length: 27 }, (_, i) => valueAt(curve, i / 4));
    if (path.slice(0, 25).some((y) => y < 0 || y > 1000)) continue;

    // How far it is from the next simpler curve: flat, a line, or an arch
    const simpler = fitCurve([0, 6, 3].slice(0, needed - 1).map((x) => ({ x, y: valueAt(curve, x) })));
    const bend = Math.max(...path.slice(0, 25).map((y, i) => Math.abs(y - valueAt(simpler, i / 4))));
    if (!best || bend > best.bend) best = { curve, bend };
    if (bend >= minBend) { best = { curve, bend }; break; }
  }
  return best.curve.slice(0, needed).map(BigInt);
}

/* Change one share so that the answer is clearly wrong. Prefers an answer that
   still looks like a secret, and a whole or a broken number as asked. */
export function tamper(points, needed, wantWhole, random = Math.random) {
  const groups = subsets(points, needed);
  let options = [];
  let bestRank = Infinity;
  for (const share of points) {
    const affected = groups.filter((group) => group.includes(share)).map((group) => ({
      was: interpolate(group),
      weight: interpolate(group.map((p) => ({ x: p.x, y: p === share ? 1n : 0n }))),
    }));
    for (let step = 30n; step <= 180n; step++) {
      for (const change of [step, -step]) {
        const y = share.y + change;
        if (y < 0n || y > BigInt(MAX_SECRET)) continue;
        let whole = true;
        let plausible = true;
        let worst = 0;
        let least = Infinity;
        for (const { was, weight } of affected) {
          const shift = Number(change * weight.numerator) / Number(weight.denominator);
          const answer = Number(was.numerator) / Number(was.denominator) + shift;
          whole &&= (change * weight.numerator) % weight.denominator === 0n;
          plausible &&= answer >= 0 && answer <= MAX_SECRET;
          worst = Math.max(worst, Math.abs(shift));
          least = Math.min(least, Math.abs(shift));
        }
        if (least < 40) continue;
        const rank = plausible ? Number(whole !== wantWhole) : 2 + Math.floor(worst / 250);
        if (rank < bestRank) { bestRank = rank; options = []; }
        if (rank === bestRank) options.push({ x: share.x, y });
      }
    }
  }
  return options[Math.floor(random() * options.length)] ?? null;
}

/* Typed text to a secret, or null if it is not a whole number in range. */
export function parseSecret(text) {
  const clean = text.trim();
  if (!/^\d{1,9}$/.test(clean)) return null;
  const value = BigInt(clean);
  return value <= BigInt(MAX_SECRET) ? value : null;
}
