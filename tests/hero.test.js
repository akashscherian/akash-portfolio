import test from "node:test";
import assert from "node:assert/strict";
import {
  createNet, createPractice, createRandom, createTeacher, fitText, meanSquaredError, shrink, stepsAllowed, GOOD_ENOUGH, MOST_STEPS,
} from "../js/logic/hero.js";

/* A ring: curved, with a hole, so a straight line can't solve it */
function ring(cols, rows) {
  return Float32Array.from({ length: cols * rows }, (_, i) => {
    const d = Math.hypot((i % cols) - cols / 2, Math.floor(i / cols) - rows / 2) / rows;
    return d > 0.18 && d < 0.36 ? 1 : 0;
  });
}

test("backpropagation matches slopes measured by nudging each weight", () => {
  const net = createNet({ hidden: 8, waves: 4, fastest: 4, seed: 7, Floats: Float64Array });
  const grid = net.createGrid(12, 9);
  const target = ring(12, 9);
  const cells = Int32Array.from({ length: 40 }, (_, i) => (i * 17) % 108);
  net.backward(grid, cells, target);
  const claimed = Object.fromEntries(Object.entries(net.grads).map(([k, v]) => [k, v.slice()]));

  const nudge = 1e-6;
  for (const [name, weights] of Object.entries(net.params)) {
    for (let i = 0; i < weights.length; i += Math.max(1, Math.floor(weights.length / 12))) {
      const before = weights[i];
      weights[i] = before + nudge;
      const up = net.backward(grid, cells, target);
      weights[i] = before - nudge;
      const down = net.backward(grid, cells, target);
      weights[i] = before;
      const measured = (up - down) / (2 * nudge);
      assert.ok(Math.abs(measured - claimed[name][i]) < 1e-6, `${name}[${i}]: ${measured} vs ${claimed[name][i]}`);
    }
  }
});

test("the network learns a small picture, then a different one with the same weights", () => {
  const cols = 48, rows = 32;
  const net = createNet({ hidden: 32, waves: 12, fastest: 8, seed: 2 });
  const grid = net.createGrid(cols, rows);
  const cells = new Int32Array(256);
  const lesson = (target) => {
    const practise = createPractice(target, cols, rows, createRandom(5));
    const before = meanSquaredError(net.render(grid), target);
    for (let i = 0; i < 250; i++) net.learn(grid, practise(cells), target, 0.01);
    return [before, meanSquaredError(net.render(grid), target)];
  };
  const picture = ring(cols, rows);
  for (const target of [picture, picture.map((v) => 1 - v)]) {
    const [before, after] = lesson(target);
    assert.ok(before > 0.15 && after < 0.02, `${before} -> ${after}`);
  }
});

test("the same seed gives the same picture, another seed does not", () => {
  const draw = (seed) => {
    const net = createNet({ hidden: 8, waves: 4, seed });
    return net.render(net.createGrid(10, 6));
  };
  assert.deepEqual(draw(1), draw(1));
  assert.notDeepEqual(draw(1), draw(2));
});

test("shrink averages blocks", () => {
  const fine = Float32Array.from([1, 1, 0, 0, 1, 1, 0, 1]);
  assert.deepEqual([...shrink(fine, 2, 1, 2)], [1, 0.25]);
});

test("practice favours outlines but survives an empty picture", () => {
  const cols = 60, rows = 20;
  const half = Float32Array.from({ length: cols * rows }, (_, i) => (i % cols < 30 ? 1 : 0));
  const cells = createPractice(half, cols, rows, createRandom(1))(new Int32Array(2000));
  const near = cells.filter((c) => Math.abs((c % cols) - 29.5) < 4).length;
  assert.ok(near > 1200, String(near));
  const blank = createPractice(new Float32Array(100), 10, 10, createRandom(1))(new Int32Array(500));
  assert.ok(blank.every((c) => c >= 0 && c < 100));
});

function lessonFor(id, extra = {}) {
  const cols = 24, rows = 16, detail = 2;
  const target = Uint8Array.from(ring(cols * detail, rows * detail), (v) => v * 255);
  return { type: "learn", id, cols, rows, detail, target, fresh: true, seed: 4, paced: false, ...extra };
}

test("the teacher waits for resume, stops on pause, and finishes once", async () => {
  const frames = [];
  let finished;
  const end = new Promise((resolve) => { finished = resolve; });
  const teacher = createTeacher((frame) => {
    frames.push(frame);
    if (frame.done) finished();
  }, { slice: 10, mostSteps: 200 });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  teacher.receive(lessonFor(1));
  await wait(30);
  assert.equal(frames.length, 1, "only the untrained picture before resume");
  assert.equal(frames[0].step, 0);

  teacher.receive({ type: "resume" });
  await wait(150);
  teacher.receive({ type: "pause" });
  const seen = frames.length;
  assert.ok(seen > 1);
  await wait(120);
  assert.equal(frames.length, seen, "nothing while paused");

  teacher.receive({ type: "resume" });
  await end;
  await wait(100);
  assert.equal(frames.filter((f) => f.done).length, 1);
  const last = frames.at(-1);
  assert.ok(last.done && last.error < 0.03 && last.step <= 200);
  assert.ok(last.error < GOOD_ENOUGH || last.step === 200);
  assert.deepEqual([last.cols, last.rows], [48, 32], "the finished picture has all the detail");
});

test("a second lesson starts from the old picture, not from noise", () => {
  const frames = [];
  const teacher = createTeacher((frame) => frames.push(frame));
  teacher.receive(lessonFor(1));
  teacher.receive(lessonFor(2, { fresh: false, seed: 99 }));
  teacher.receive(lessonFor(3, { fresh: true, seed: 99 }));
  assert.deepEqual(frames[1].picture, frames[0].picture);
  assert.notDeepEqual(frames[2].picture, frames[0].picture);
});

test("the speed limit starts slowly and then lets go", () => {
  assert.equal(stepsAllowed(0), 1);
  assert.ok(stepsAllowed(500) < 25);
  assert.ok(stepsAllowed(2600) > MOST_STEPS);
});

test("taught words fit the space and never leave it", () => {
  const measure = (text) => ({ width: text.length * 0.45, up: /[ÄÖÜ]/.test(text) ? 0.95 : 0.73, down: /[gjpqy]/.test(text) ? 0.2 : 0.01 });
  for (const [width, height] of [[1120, 310], [335, 115], [280, 96]]) {
    for (const text of ["a", "Hello", "Grüße", "ÜBERMÜDUNG", "WWWWWWWWWWWWWW", "guten Tag", "eins zwei drei", "a b c d e f g"]) {
      const { size, lines } = fitText(text, width, height, measure);
      assert.equal(lines.map((l) => l.text).join(" "), text);
      for (const line of lines) {
        const m = measure(line.text);
        assert.ok(m.width * size <= width);
        assert.ok(line.y - m.up * size >= -0.001 && line.y + m.down * size <= height + 0.001, text);
      }
    }
  }
  assert.equal(fitText("eins zwei drei", 335, 115, measure).lines.length, 2);
  assert.equal(fitText("Hello", 1120, 310, measure).lines.length, 1);
});
