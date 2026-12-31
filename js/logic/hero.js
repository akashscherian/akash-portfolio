/* A small neural network that learns one picture: position in, brightness out.

   (x, y) -> sines and cosines of x and of y -> 80 ReLU -> 80 ReLU -> sigmoid

   Every wave depends on x alone or y alone, so the first layer splits into a part per column
   and a part per row. Each is worked out once per step and shared by the whole batch, which is
   what makes this quick enough to watch in plain JavaScript. No DOM in this file. */

const TAU = Math.PI * 2;

/* Seeded random numbers (mulberry32), so a run can be repeated */
export function createRandom(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* `hidden` must be a multiple of 4: the inner loops are unrolled. */
export function createNet({ hidden = 80, waves = 40, slowest = 0.14, fastest = 35, seed = 1, Floats = Float32Array } = {}) {
  const H = hidden;
  const F = waves * 2;
  const random = createRandom(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(TAU * random());

  // Waves per picture height, evenly spaced on a log scale
  const speeds = Array.from({ length: waves }, (_, k) => slowest * (fastest / slowest) ** (k / Math.max(1, waves - 1)));

  const fill = (length, scale) => Floats.from({ length }, () => gauss() * scale);
  const params = {
    wx: fill(F * H, 1 / Math.sqrt(F)),
    wy: fill(F * H, 1 / Math.sqrt(F)),
    b1: new Floats(H),
    w2: fill(H * H, Math.sqrt(2 / H)),
    b2: new Floats(H),
    w3: fill(H, 1 / Math.sqrt(H)),
    b3: new Floats(1),
  };
  const names = Object.keys(params);
  const like = () => Object.fromEntries(names.map((n) => [n, new Floats(params[n].length)]));
  const grads = like();
  const mean = like();
  const spread = like();
  let updates = 0;

  /* A grid of positions to practise on or to draw. Positions are measured in picture heights,
     so the same network gives the same picture at any resolution. */
  function createGrid(cols, rows) {
    const axis = (count) => {
      const table = new Floats(count * F);
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < waves; k++) {
          const angle = TAU * speeds[k] * ((i + 0.5) / rows);
          table[i * F + 2 * k] = Math.sin(angle);
          table[i * F + 2 * k + 1] = Math.cos(angle);
        }
      }
      return { table, part: new Floats(count * H), grad: new Floats(count * H), used: new Uint8Array(count) };
    };
    return { cols, rows, x: axis(cols), y: axis(rows) };
  }

  /* First layer, for one column or one row */
  function project({ table, part }, weights, i) {
    const o = i * H;
    part.fill(0, o, o + H);
    for (let f = 0; f < F; f++) {
      const wave = table[i * F + f];
      const w = f * H;
      for (let h = 0; h < H; h += 4) {
        part[o + h] += wave * weights[w + h];
        part[o + h + 1] += wave * weights[w + h + 1];
        part[o + h + 2] += wave * weights[w + h + 2];
        part[o + h + 3] += wave * weights[w + h + 3];
      }
    }
  }

  function projectBack({ table, grad, used }, weightGrad) {
    for (let i = 0; i < used.length; i++) {
      if (!used[i]) continue;
      const o = i * H;
      for (let f = 0; f < F; f++) {
        const wave = table[i * F + f];
        const w = f * H;
        for (let h = 0; h < H; h += 4) {
          weightGrad[w + h] += wave * grad[o + h];
          weightGrad[w + h + 1] += wave * grad[o + h + 1];
          weightGrad[w + h + 2] += wave * grad[o + h + 2];
          weightGrad[w + h + 3] += wave * grad[o + h + 3];
        }
      }
    }
  }

  const out1 = new Floats(H);
  const out2 = new Floats(H);
  const delta2 = new Floats(H);
  const awake = new Int32Array(H); // first-layer units that are not zero for this position
  let awakeCount = 0;

  /* One position. Leaves both layers' outputs in out1 and out2 and returns the brightness. */
  function forward(xPart, yPart, col, row) {
    const { b1, w2, b2, w3, b3 } = params;
    const cx = col * H;
    const cy = row * H;
    awakeCount = 0;
    for (let j = 0; j < H; j++) out2[j] = b2[j];
    for (let h = 0; h < H; h++) {
      const z = xPart[cx + h] + yPart[cy + h] + b1[h];
      if (z <= 0) continue;
      out1[h] = z;
      awake[awakeCount++] = h;
      const w = h * H;
      for (let j = 0; j < H; j += 4) {
        out2[j] += z * w2[w + j];
        out2[j + 1] += z * w2[w + j + 1];
        out2[j + 2] += z * w2[w + j + 2];
        out2[j + 3] += z * w2[w + j + 3];
      }
    }
    let sum = b3[0];
    for (let j = 0; j < H; j++) {
      if (out2[j] > 0) sum += out2[j] * w3[j];
      else out2[j] = 0;
    }
    return 1 / (1 + Math.exp(-sum));
  }

  /* Backpropagation over a batch of cell numbers. The loss is cross-entropy. */
  function backward(grid, cells, target) {
    const { cols, x, y } = grid;
    for (const n of names) grads[n].fill(0);
    for (const axis of [x, y]) {
      axis.used.fill(0);
      axis.grad.fill(0);
    }
    const { w2, w3 } = params;
    const { b1: gb1, w2: gw2, b2: gb2, w3: gw3, b3: gb3 } = grads;
    const xGrad = x.grad;
    const yGrad = y.grad;
    let loss = 0;
    for (let s = 0; s < cells.length; s++) {
      const cell = cells[s];
      const col = cell % cols;
      const row = (cell - col) / cols;
      const want = target[cell];
      if (!x.used[col]) {
        x.used[col] = 1;
        project(x, params.wx, col);
      }
      if (!y.used[row]) {
        y.used[row] = 1;
        project(y, params.wy, row);
      }
      const got = forward(x.part, y.part, col, row);
      loss -= want * Math.log(got + 1e-12) + (1 - want) * Math.log(1 - got + 1e-12);

      const e = (got - want) / cells.length;
      gb3[0] += e;
      for (let j = 0; j < H; j++) {
        if (out2[j] > 0) {
          gw3[j] += e * out2[j];
          delta2[j] = e * w3[j];
          gb2[j] += delta2[j];
        } else delta2[j] = 0;
      }
      const cx = col * H;
      const cy = row * H;
      for (let k = 0; k < awakeCount; k++) {
        const h = awake[k];
        const w = h * H;
        const z = out1[h];
        let d = 0;
        for (let j = 0; j < H; j += 4) {
          const d0 = delta2[j], d1 = delta2[j + 1], d2 = delta2[j + 2], d3 = delta2[j + 3];
          d += d0 * w2[w + j] + d1 * w2[w + j + 1] + d2 * w2[w + j + 2] + d3 * w2[w + j + 3];
          gw2[w + j] += z * d0;
          gw2[w + j + 1] += z * d1;
          gw2[w + j + 2] += z * d2;
          gw2[w + j + 3] += z * d3;
        }
        gb1[h] += d;
        xGrad[cx + h] += d;
        yGrad[cy + h] += d;
      }
    }
    projectBack(x, grads.wx);
    projectBack(y, grads.wy);
    return loss / cells.length;
  }

  /* Adam */
  function update(rate) {
    updates++;
    const fixMean = 1 / (1 - 0.9 ** updates);
    const fixSpread = 1 / (1 - 0.99 ** updates);
    for (const n of names) {
      const p = params[n], g = grads[n], m = mean[n], v = spread[n];
      for (let i = 0; i < p.length; i++) {
        const gi = g[i];
        const mi = (m[i] = 0.9 * m[i] + 0.1 * gi);
        const vi = (v[i] = 0.99 * v[i] + 0.01 * gi * gi);
        p[i] -= (rate * mi * fixMean) / (Math.sqrt(vi * fixSpread) + 1e-8);
      }
    }
  }

  function learn(grid, cells, target, rate) {
    const loss = backward(grid, cells, target);
    update(rate);
    return loss;
  }

  /* The whole picture, brightness 0 to 1, row by row */
  function render({ cols, rows, x, y }) {
    for (let col = 0; col < cols; col++) project(x, params.wx, col);
    for (let row = 0; row < rows; row++) project(y, params.wy, row);
    const picture = new Float32Array(cols * rows);
    for (let row = 0, i = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) picture[i++] = forward(x.part, y.part, col, row);
    }
    return picture;
  }

  return { params, grads, createGrid, backward, learn, render };
}

export function meanSquaredError(picture, target) {
  let sum = 0;
  for (let i = 0; i < target.length; i++) sum += (picture[i] - target[i]) ** 2;
  return sum / target.length;
}

/* Averages blocks of `detail` x `detail` cells */
export function shrink(picture, cols, rows, detail) {
  const out = new Float32Array(cols * rows);
  const wide = cols * detail;
  for (let i = 0; i < picture.length; i++) {
    const col = ((i % wide) / detail) | 0;
    const row = (i / wide / detail) | 0;
    out[row * cols + col] += picture[i] / detail ** 2;
  }
  return out;
}

/* Which cells to practise on: a third from anywhere, the rest from near the outlines, where
   the difficult part of a letter is. */
export function createPractice(target, cols, rows, random) {
  const outline = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      let low = 1, high = 0;
      for (let r = Math.max(0, row - 3); r <= Math.min(rows - 1, row + 3); r++) {
        for (let c = Math.max(0, col - 3); c <= Math.min(cols - 1, col + 3); c++) {
          const v = target[r * cols + c];
          if (v < low) low = v;
          if (v > high) high = v;
        }
      }
      if (high - low > 0.3) outline.push(row * cols + col);
    }
  }
  return (cells) => {
    for (let i = 0; i < cells.length; i++) {
      cells[i] = random() < 0.35 || !outline.length
        ? random() * target.length
        : outline[(random() * outline.length) | 0];
    }
    return cells;
  };
}

export const GOOD_ENOUGH = 0.0008; // mean squared error
export const MOST_STEPS = 600;
const LONGEST = 9000; // ms, for slow devices
const BATCH = 512;

/* Fast computers would be done before anyone could see it happen, so the first steps are
   spread out. This is only a speed limit: every step is still worked out live. */
export const stepsAllowed = (ms) => 12 * Math.exp(ms / 600) - 11;

/* Runs the lessons. It talks in messages, so it works the same inside a Worker and, if there
   are no Workers, on the page itself with a smaller `slice` (milliseconds of work at a time).

   It practises on a grid `detail` times finer than the one it first draws. While the picture is
   rough, small quick drawings are enough. Once letters appear it draws all the detail. */
export function createTeacher(send, { slice = 40, mostSteps = MOST_STEPS, now = () => performance.now() } = {}) {
  let net = null;
  let lesson = null;
  let paused = true;
  let timer = 0;

  function begin({ id, cols, rows, detail, target, fresh, seed, paced }) {
    if (fresh || !net) net = createNet({ seed });
    const wanted = Float32Array.from(target, (v) => v / 255);
    const fine = net.createGrid(cols * detail, rows * detail);
    lesson = {
      id, paced,
      fine, fineTarget: wanted,
      rough: net.createGrid(cols, rows), roughTarget: shrink(wanted, cols, rows, detail),
      practise: createPractice(wanted, fine.cols, fine.rows, createRandom(seed + 1)),
      cells: new Int32Array(BATCH),
      step: 0, spent: 0, last: now(), nextDrawing: 0, error: 1, sharp: false, done: false,
    };
    draw();
  }

  const progress = () => Math.max(lesson.step / mostSteps, lesson.spent / LONGEST);

  function draw() {
    const started = now();
    lesson.sharp ||= lesson.error < 0.007 || progress() >= 1;
    const { sharp } = lesson;
    const grid = sharp ? lesson.fine : lesson.rough;
    const picture = net.render(grid);
    lesson.error = meanSquaredError(picture, sharp ? lesson.fineTarget : lesson.roughTarget);
    lesson.done = sharp && (lesson.error < GOOD_ENOUGH || progress() >= 1);
    const bytes = Uint8Array.from(picture, (v) => v * 255 + 0.5);
    const { id, step, error, done } = lesson;
    send({ id, cols: grid.cols, rows: grid.rows, step, error, done, picture: bytes }, [bytes.buffer]);
    // Drawing must not eat the time for learning
    lesson.nextDrawing = now() + Math.max(50, (now() - started) * 2.5);
  }

  /* Big corrections first, then smaller and smaller ones to settle */
  const rate = () => 0.01 * Math.min(1, Math.max(0.04, 1.25 * (1 - progress())));

  function work() {
    timer = 0;
    if (paused || !lesson || lesson.done) return;
    const started = now();
    lesson.spent += Math.min(started - lesson.last, 1000);
    lesson.last = started;
    const limit = Math.min(mostSteps, lesson.paced ? stepsAllowed(lesson.spent) : Infinity);
    while (lesson.step < limit && now() - started < slice && now() < lesson.nextDrawing) {
      net.learn(lesson.fine, lesson.practise(lesson.cells), lesson.fineTarget, rate());
      lesson.step++;
    }
    if (now() >= lesson.nextDrawing || progress() >= 1) draw();
    schedule(lesson.step >= limit ? 10 : 0);
  }

  function schedule(wait = 0) {
    if (!timer && !paused && lesson && !lesson.done) timer = setTimeout(work, wait);
  }

  return {
    receive(message) {
      if (message.type === "learn") begin(message);
      else if (message.type === "pause") {
        paused = true;
        clearTimeout(timer);
        timer = 0;
      } else if (message.type === "resume") {
        paused = false;
        if (lesson) lesson.last = now();
      }
      schedule();
    },
  };
}

/* The largest type for a taught word: one line, or two if it has a space and that is bigger.
   measure(text) gives { width, up, down } for type of size 1. */
export function fitText(text, width, height, measure, lineHeight = 0.86) {
  const options = [[text]];
  for (let i = text.indexOf(" "); i > 0; i = text.indexOf(" ", i + 1)) {
    options.push([text.slice(0, i).trim(), text.slice(i).trim()]);
  }
  let best = null;
  for (const lines of options) {
    const sizes = lines.map(measure);
    const up = sizes[0].up;
    const tall = up + (lines.length - 1) * lineHeight + sizes.at(-1).down;
    const wide = Math.max(...sizes.map((s) => s.width));
    const size = Math.min((width * 0.985) / wide, (height * 0.94) / tall, height * 1.2);
    if (!best || size > best.size) {
      const top = (height - tall * size) / 2 + up * size;
      best = { size, lines: lines.map((line, i) => ({ text: line, y: top + i * lineHeight * size })) };
    }
  }
  return best;
}
