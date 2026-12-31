import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SECRET, fitCurve, interpolate, lagrangeInterpolation, makeShares, parseSecret,
  possibleSecrets, randomCurve, rebuild, subsets, tamper, valueAt,
} from "../js/logic/secret.js";

const SECRETS = [0, 1, 2, 7, 42, 250, 427, 499, 500, 501, 733, 998, MAX_SECRET];

/* Repeatable random numbers, so a failure can be run again. */
function seeded(seed) {
  return () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
}

function eachCurve(run) {
  const random = seeded(20240611);
  for (const needed of [2, 3, 4]) {
    for (const secret of SECRETS) {
      for (let round = 0; round < 4; round++) {
        const curve = randomCurve(BigInt(secret), needed, random);
        run({ needed, secret: BigInt(secret), curve, shares: makeShares(curve), random });
      }
    }
  }
}

test("any group of the needed size rebuilds the secret, and extra shares agree", () => {
  eachCurve(({ needed, secret, shares }) => {
    for (const group of subsets(shares, needed)) assert.equal(lagrangeInterpolation(group), secret);
    for (let size = needed; size <= 6; size++) {
      for (const group of subsets(shares, size)) assert.deepEqual(rebuild(group, needed), { state: "whole", secret });
    }
  });
});

test("curves have the right degree, stay on the plot and visibly bend", () => {
  eachCurve(({ needed, secret, curve, shares }) => {
    assert.equal(curve.length, needed);
    assert.equal(curve[0], secret);
    assert.notEqual(curve.at(-1), 0n);
    const drawn = fitCurve(shares.slice(0, needed).map(({ x, y }) => ({ x: Number(x), y: Number(y) })));
    for (let x = 0; x <= 6; x += 0.25) {
      const y = valueAt(drawn, x);
      assert.ok(y > -0.01 && y < 1000.01, `y ${y} at x ${x} for ${curve}`);
    }
    const heights = [Number(secret), ...shares.map((s) => Number(s.y))];
    assert.ok(Math.max(...heights) - Math.min(...heights) > 150, `too flat: ${curve}`);
  });
});

test("matches the second sample in the original repo", () => {
  const sample = [
    [10, "28735619723837"], [16, "1A228867F0CA"], [12, "32811A4AA0B7B"],
    [11, "917978721331A"], [16, "1A22886782E1"], [10, "28735619654702"],
  ];
  const decode = ([base, text]) =>
    [...text].reduce((sum, digit) => sum * BigInt(base) + BigInt(parseInt(digit, 36)), 0n);
  const points = sample.map((entry, i) => ({ x: BigInt(i + 1), y: decode(entry) }));
  assert.equal(lagrangeInterpolation(points), 28735619723864n);
});

test("stays exact far above 2^53", () => {
  const secret = 123456789012345678901234567890n;
  const shares = makeShares([secret, 7n, -98765432109876543210n, 5n]);
  for (const group of subsets(shares, 4)) assert.equal(lagrangeInterpolation(group), secret);
});

test("too few shares fit several secrets, the real one among them", () => {
  eachCurve(({ needed, secret, shares }) => {
    for (let size = 0; size < needed; size++) {
      for (const group of subsets(shares, size)) {
        assert.equal(rebuild(group, needed).state, "few");
        const secrets = possibleSecrets(group);
        assert.ok(secrets.length >= 8, `${secrets.length} secrets for ${group.map((p) => p.x)}`);
        assert.ok(secrets.includes(Number(secret)));
      }
    }
  });
});

test("every secret it calls possible has a whole-number curve", () => {
  const group = makeShares(randomCurve(427n, 3, seeded(5))).filter(({ x }) => x === 2n || x === 5n);
  const secrets = possibleSecrets(group);
  assert.equal(secrets.length, 100); // one in every 2 x 5
  for (const secret of secrets) {
    const curve = fitCurve([{ x: 0, y: secret }, ...group.map(({ x, y }) => ({ x: Number(x), y: Number(y) }))]);
    for (const c of curve) assert.ok(Math.abs(c - Math.round(c)) < 1e-6, `${curve}`);
  }
});

test("a changed share gives a wrong number or none, and an extra share exposes it", () => {
  const seen = new Set();
  eachCurve(({ needed, secret, shares, random }) => {
    for (const wantWhole of [true, false]) {
      const group = subsets(shares, needed)[Math.floor(random() * subsets(shares, needed).length)];
      const changed = tamper(group, needed, wantWhole, random);
      assert.ok(changed, "always finds a change");
      const swap = (list) => list.map((share) => (share.x === changed.x ? changed : share));
      assert.notEqual(shares[Number(changed.x) - 1].y, changed.y);

      const result = rebuild(swap(group), needed);
      seen.add(result.state);
      if (result.state === "whole") assert.notEqual(result.secret, secret);
      else assert.throws(() => lagrangeInterpolation(swap(group)), /whole-number/);

      const extra = shares.find((share) => !group.includes(share));
      assert.equal(rebuild(swap([...group, extra]), needed).state, "conflict");
    }
  });
  assert.deepEqual([...seen].sort(), ["fraction", "whole"]);
});

test("tampering with a table that has spare shares never goes unnoticed", () => {
  eachCurve(({ needed, shares, random }) => {
    for (let size = needed + 1; size <= 6; size++) {
      const groups = subsets(shares, size);
      const group = groups[Math.floor(random() * groups.length)];
      const changed = tamper(group, needed, true, random);
      assert.ok(changed, `no change found for ${size} shares, ${needed} needed`);
      assert.equal(rebuild(group.map((s) => (s.x === changed.x ? changed : s)), needed).state, "conflict");
    }
  });
});

test("interpolates between shares as an exact fraction", () => {
  const { numerator, denominator } = interpolate([{ x: 1n, y: 1n }, { x: 3n, y: 2n }], 2n);
  assert.equal(numerator * 2n, denominator * 3n);
});

test("accepts only whole numbers from 0 to 999", () => {
  assert.equal(parseSecret("0"), 0n);
  assert.equal(parseSecret(" 999 "), 999n);
  assert.equal(parseSecret("007"), 7n);
  for (const bad of ["", " ", "1000", "-1", "12.5", "1e2", "0x10", "four", "99999999999999"]) {
    assert.equal(parseSecret(bad), null, bad);
  }
});
