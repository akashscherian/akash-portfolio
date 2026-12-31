import {
  MAX_SECRET, PEOPLE, fitCurve, makeShares, parseSecret, possibleSecrets,
  randomCurve, rebuild, subsets, tamper, valueAt,
} from "../logic/secret.js";

const NAMES = ["Ada", "Bruno", "Chidi", "Devi", "Elif", "Finn"];
const FAN = 26; // curves drawn while the secret is open; the first one is the bold guess
const END = 6.5; // the plot runs a little past the last person
const GOLDEN = 0.618034;
const SVG = "http://www.w3.org/2000/svg";

const EASE = {
  snap: (t) => t ** 3, // speeds up, then hits
  open: (t) => 1 - (1 - t) ** 3,
  move: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2),
};
const LENGTH = { snap: 320, open: 520, move: 420 };

const MARKUP = `
  <div class="secret-bar">
    <div class="secret-control">
      <label for="secret-input">Secret number</label>
      <input class="field secret-input" id="secret-input" inputmode="numeric" autocomplete="off" maxlength="9" aria-describedby="secret-hint">
      <p class="secret-hint" id="secret-hint"></p>
    </div>
    <fieldset class="secret-control">
      <legend>Shares needed, out of ${PEOPLE}</legend>
      <span class="secret-options"></span>
    </fieldset>
    <button class="btn secret-new" type="button">New shares</button>
  </div>
  <svg class="secret-plot" aria-hidden="true">
    <clipPath id="secret-clip-plot"><rect/></clipPath>
    <clipPath id="secret-clip-zone"><rect/></clipPath>
    <g class="secret-grid"></g>
    <g class="secret-drops"></g>
    <circle class="secret-fill" clip-path="url(#secret-clip-zone)"/>
    <g class="secret-fan" clip-path="url(#secret-clip-plot)"></g>
    <line class="secret-axis"/>
    <text class="secret-zero">x = 0</text>
    <g class="secret-scale"></g>
    <g class="secret-dots" clip-path="url(#secret-clip-plot)"></g>
    <g class="secret-answer"><text></text></g>
  </svg>
  <div class="secret-people" role="group" aria-labelledby="secret-people-label">
    <p class="secret-people-label" id="secret-people-label">Six friends hold one point each. Who puts theirs on the table?</p>
  </div>
  <div class="secret-result">
    <p class="secret-status" role="status"></p>
    <button class="btn secret-tamper" type="button"></button>
  </div>`;

const svg = (tag, className, parent) => {
  const el = document.createElementNS(SVG, tag);
  if (className) el.setAttribute("class", className);
  parent.append(el);
  return el;
};
const set = (el, attributes) => {
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
};
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
const spread = (n) => (n * GOLDEN) % 1; // evenly scattered 0 to 1, the same every time
const signed = (n) => String(n).replace("-", "\u2212");
const plain = ({ x, y }) => ({ x: Number(x), y: Number(y) });

export function mount(root, { reducedMotion }) {
  root.innerHTML = MARKUP;
  const $ = (selector) => root.querySelector(`.secret-${selector}`);
  const plot = $("plot");
  const input = $("input");
  const hint = $("hint");
  const status = $("status");
  const tamperButton = $("tamper");
  const axis = $("axis");
  const panel = $("fill");
  const answer = $("answer");
  const answerText = answer.firstElementChild;

  /* What the visitor has set up */
  let secret = 427n;
  let needed = 3;
  let shares = makeShares(randomCurve(secret, needed));
  let changed = null; // one share with a wrong y
  let wantWhole = true;
  const table = new Set([1, 4]);

  /* What follows from it */
  let result; // from rebuild()
  let correct = false;
  let candidates = []; // secrets that still fit
  let solved = []; // the curves to draw once there are enough shares
  let freeSpots = [];

  /* What is on screen, moving towards that */
  let clock = 0;
  let progress = 1;
  let motion = "open";
  let hit = 1; // the bold line landing, 0 to 1
  let fill = 0; // the answer panel turning solid, 0 to 1
  const pulse = Array(PEOPLE).fill(1);
  let curves = [];
  let curvesFrom = [];
  let heights = [];
  let heightsFrom = [];
  let range = [-60, 1060];
  let rangeFrom = range;
  let rangeTo = range;
  let size = null; // see measure()
  let frame = 0;
  let last = 0;
  let active = false;
  let shownAnswer = "";

  /* Build the parts that repeat */
  const options = $("options");
  const radios = [2, 3, 4].map((n) => {
    const label = document.createElement("label");
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "secret-needed", value: n, checked: n === needed });
    const text = document.createElement("span");
    text.textContent = n;
    label.append(radio, text);
    options.append(label);
    return radio;
  });

  const cards = NAMES.map((name, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secret-person";
    button.dataset.person = i;
    const [who, point, old] = ["b", "span", "s"].map((tag) => button.appendChild(document.createElement(tag)));
    who.textContent = name;
    $("people").append(button);
    return { button, point, old };
  });

  const fan = Array.from({ length: FAN }, (_, i) => svg("path", i ? "secret-maybe" : "secret-guess", $("fan")));
  const [bold] = fan;
  const grid = Array.from({ length: 9 }, () => ({ line: svg("line", "", $("grid")), text: svg("text", "", $("scale")) }));
  const dots = NAMES.map((_, i) => {
    const drop = svg("path", "secret-drop", $("drops"));
    const g = svg("g", "secret-dot", $("dots"));
    g.dataset.person = i;
    const link = svg("line", "secret-was", g);
    const was = svg("circle", "secret-was", g);
    const ring = svg("circle", "secret-ring", g);
    const target = svg("circle", "secret-target", g);
    const dot = svg("circle", "secret-point", g);
    set(target, { r: 22 });
    set(was, { r: 7 });
    return { drop, g, link, was, ring, target, dot };
  });

  /* The sums */
  const shareOf = (i) => (changed?.x === shares[i].x ? changed : shares[i]);
  const onTable = () => [...table].sort().map(shareOf);

  function solve() {
    const points = onTable();
    result = rebuild(points, needed);
    correct = result.state === "whole" && result.secret === secret;
    solved = [];
    candidates = [];
    if (result.state === "few") {
      candidates = possibleSecrets(points);
      // The curve is still loose here: at zero, then as far as possible from everything else
      freeSpots = [0];
      while (freeSpots.length + points.length < needed) {
        const taken = [...freeSpots, ...points.map((p) => Number(p.x))];
        const room = (x) => Math.min(...taken.map((t) => Math.abs(t - x)));
        freeSpots.push([6, 5, 4, 3, 2, 1].reduce((best, x) => (room(x) > room(best) ? x : best)));
      }
    } else {
      const groups = result.state === "conflict" ? subsets(points, needed) : [points.slice(0, needed)];
      solved = groups.map((group) => fitCurve(group.map(plain)));
    }
    rangeTo = fitRange(points);
  }

  function fitRange(points) {
    let low = 0;
    let high = 1000;
    for (const { y } of points) { low = Math.min(low, Number(y)); high = Math.max(high, Number(y)); }
    for (const curve of solved) {
      for (let x = 0; x <= PEOPLE; x += 0.25) {
        const y = valueAt(curve, x);
        low = Math.min(low, y);
        high = Math.max(high, y);
      }
    }
    if (result.state === "conflict") { low = Math.max(low, -800); high = Math.min(high, 1800); }
    const room = (high - low) * 0.06;
    return [low - room, high + room];
  }

  /* Where curve i wants to be right now */
  function goal(i) {
    if (solved.length) return solved[i % solved.length];
    const points = onTable().map(plain);
    if (i === 0) {
      // The bold guess hops between secrets that really fit, and rests on each
      const beat = clock / 1700;
      const n = Math.floor(beat);
      const t = EASE.move(Math.min(1, (beat - n) / 0.45));
      const pick = (step) => candidates[Math.floor(spread(step + 1) * candidates.length)] ?? spread(step) * MAX_SECRET;
      const free = freeSpots.map((x, spot) => ({
        x,
        y: spot ? mix(spread(n * 3 + spot * 5), spread(n * 3 + 3 + spot * 5), t) * 800 + 100 : mix(pick(n), pick(n + 1), t),
      }));
      return fitCurve([...points, ...free]);
    }
    const sway = (rate, width) => Math.sin(clock / rate + i * 2.4) * width;
    const free = freeSpots.map((x, spot) => ({
      x,
      y: spot ? 60 + spread(i * (spot + 1) + spot * 0.37) * 880 + sway(1500, 60) : ((i - 0.5) / (FAN - 1)) * 1000 + sway(1100, 24),
    }));
    return fitCurve([...points, ...free]);
  }

  /* Drawing */
  function draw() {
    if (!size) return;
    const { w, h, wide, zone, bottom } = size;
    const eased = EASE[motion](progress);
    curves = fan.map((_, i) => {
      const to = goal(i);
      return progress < 1 && curvesFrom[i] ? to.map((c, power) => mix(curvesFrom[i][power], c, eased)) : to;
    });
    heights = NAMES.map((_, i) => mix(heightsFrom[i], Number(shareOf(i).y), eased));
    range = rangeTo.map((edge, i) => mix(rangeFrom[i], edge, eased));

    const X = (x) => zone + (x / END) * (w - zone);
    const Y = (y) => bottom - ((y - range[0]) / (range[1] - range[0])) * bottom;
    const open = result.state === "few";
    const landed = !open && progress === 1;

    // Height lines
    const span = range[1] - range[0];
    const step = [500, 1000, 2000, 5000].find((s) => span / s <= 5) ?? 10000;
    const first = Math.ceil(range[0] / step);
    grid.forEach(({ line, text }, i) => {
      const value = (first + i) * step;
      const y = Y(value);
      line.style.display = text.style.display = value <= range[1] ? "" : "none";
      set(line, { x1: zone, x2: w, y1: y, y2: y });
      set(text, { x: w - 8, y: y < 20 ? y + 16 : y - 6 });
      text.textContent = signed(value);
    });

    // Curves of degree 3 or less are exactly one Bezier segment each
    const tick = wide ? 12 : 7;
    fan.forEach((path, i) => {
      const curve = curves[i];
      const slope = (x) => (3 * curve[3] * x + 2 * curve[2]) * x + curve[1];
      const third = END / 3;
      const a = curve[0];
      const d = valueAt(curve, END);
      const out = X(0) - (i ? tick : tick * 1.6);
      path.setAttribute("d", `M${out} ${Y(a)}H${X(0)}C${X(third)} ${Y(a + slope(0) * third)} ${X(2 * third)} ${Y(d - slope(END) * third)} ${X(END)} ${Y(d)}`);
      path.style.display = i && landed && result.state !== "conflict" ? "none" : "";
    });
    plot.dataset.state = landed ? result.state : "few";
    const landing = 1 - EASE.open(hit);
    bold.style.strokeWidth = landed && result.state !== "conflict" ? (wide ? 6 : 4) + landing * 8 : "";

    // People
    dots.forEach(({ drop, g, link, was, ring, target, dot }, i) => {
      const x = X(i + 1);
      const y = Y(heights[i]);
      const used = table.has(i);
      const grown = 1 - EASE.open(pulse[i]);
      g.classList.toggle("is-used", used);
      drop.classList.toggle("is-used", used);
      drop.setAttribute("d", `M${x} ${Math.min(y, bottom)}V${bottom + 20}L${cards[i].middle} ${h}`);
      set(dot, { cx: x, cy: y, r: (used ? (wide ? 10 : 8) : (wide ? 7 : 5.5)) + grown * 5 });
      set(target, { cx: x, cy: y });
      set(ring, { cx: x, cy: y, r: 10 + EASE.open(pulse[i]) * 26 });
      ring.style.opacity = pulse[i] < 1 ? grown : 0;
      const moved = changed?.x === shares[i].x;
      const real = Y(Number(shares[i].y));
      link.style.display = was.style.display = moved ? "" : "none";
      set(was, { cx: x, cy: real });
      set(link, { x1: x, x2: x, y1: y, y2: real });
    });

    // The answer
    const at = Y(curves[0][0]);
    set(panel, { cx: zone, cy: clamp(at, 0, bottom), r: EASE.open(fill) * Math.hypot(zone, bottom) });
    let lines;
    if (open || progress < 1) lines = [signed(Math.round(curves[0][0])) + (open || motion === "snap" ? "?" : "")];
    else if (result.state === "whole") lines = [signed(result.secret)];
    else if (result.state === "fraction") lines = ["Not a", "whole", "number"];
    else lines = ["They", "don\u2019t", "agree"];

    const gap = wide ? 26 : 11;
    const longest = lines.length > 1 ? 6 : open ? 4 : Math.max(3, lines[0].length);
    const font = Math.min((zone - gap - (wide ? 14 : 5)) / (longest * 0.5), h * 0.36);
    const key = `${lines}|${font.toFixed(1)}`;
    if (key !== shownAnswer) {
      shownAnswer = key;
      answerText.replaceChildren();
      answerText.style.fontSize = `${font}px`;
      lines.forEach((line, i) => {
        const part = svg("tspan", "", answerText);
        set(part, { x: 0, y: font * (0.35 + (i - (lines.length - 1) / 2) * 0.88) });
        part.textContent = line;
      });
    }
    const half = font * (0.42 + (lines.length - 1) * 0.44);
    const middle = clamp(at, half + 8, bottom - half - 4);
    answer.setAttribute("transform", `translate(${zone - gap} ${middle}) scale(${1 + (landed ? landing * 0.18 : 0)})`);
    answer.classList.toggle("is-solid", fill > 0.35);
    answer.classList.toggle("is-open", open);
    answer.classList.toggle("is-wrong", landed && result.state === "whole" && !correct);
  }

  /* Time */
  function advance(ms) {
    clock += ms;
    if (progress < 1) {
      progress = Math.min(1, progress + ms / LENGTH[motion]);
      if (progress === 1 && motion === "snap") {
        hit = 0;
        table.forEach((i) => { pulse[i] = 0; });
      }
      if (progress < 1 && motion === "snap") return;
    }
    hit = Math.min(1, hit + ms / 280);
    fill = clamp(fill + (correct && (progress === 1 || motion === "move") ? ms : -ms) / 260, 0, 1);
    pulse.forEach((p, i) => { pulse[i] = Math.min(1, p + ms / 420); });
  }

  function loop(now) {
    advance(Math.min(50, now - last));
    last = now;
    draw();
    const busy = result.state === "few" || progress < 1 || hit < 1 || fill !== Number(correct) || pulse.some((p) => p < 1);
    frame = busy ? requestAnimationFrame(loop) : 0;
  }

  function run() {
    if (reducedMotion.matches) {
      cancelAnimationFrame(frame);
      frame = 0;
      progress = hit = 1;
      fill = Number(correct);
      pulse.fill(1);
      draw();
    } else if (active && !frame) {
      last = performance.now();
      frame = requestAnimationFrame(loop);
    }
  }

  /* Words */
  function describe() {
    const n = table.size;
    const shareWord = (count) => `${count} ${count === 1 ? "share" : "shares"}`;
    const who = changed && NAMES[Number(changed.x) - 1];
    const used = changed && table.has(Number(changed.x) - 1);

    if (result.state === "few") {
      if (n === 0) return `No shares on the table. The secret could be any number from 0 to ${MAX_SECRET}.`;
      const count = candidates.length;
      if (!count) return `${n} of ${shareWord(needed)}. No whole-number curve fits, so one was changed.`;
      return `${n} of ${shareWord(needed)}. ${count} different secrets still fit.${n === needed - 1 ? " One more share settles it." : ""}`;
    }
    if (result.state === "conflict") {
      return `${who}\u2019s share was changed, and the extra share gives it away: these points don\u2019t lie on one curve.`;
    }
    if (result.state === "fraction") {
      return `${who}\u2019s share was changed. The curve misses every whole number at zero, so something must be wrong.`;
    }
    if (used) {
      const looksFine = result.secret >= 0n && result.secret <= BigInt(MAX_SECRET);
      return `${who}\u2019s share was changed, so the answer is ${signed(result.secret)}, not ${secret}.${looksFine ? " Nothing looks wrong until you add an extra share." : ""}`;
    }
    if (changed) return `${who}\u2019s changed share is off the table. The others still give ${secret}.`;
    if (n > needed) return `${shareWord(n)}, ${n - needed} more than needed. The extra ${n - needed === 1 ? "point sits" : "points sit"} on the same curve, so everyone agrees.`;
    return `${n} of ${shareWord(needed)}. Only one ${needed === 2 ? "line" : "curve"} fits, and the secret is ${secret}.`;
  }

  /* Every change goes through here */
  function update() {
    const wasOpen = result?.state === "few";
    curvesFrom = curves;
    heightsFrom = heights.length ? heights : shares.map((s) => Number(s.y));
    rangeFrom = range;
    solve();
    progress = curves.length ? 0 : 1;
    motion = result.state === "few" ? "open" : wasOpen ? "snap" : "move";

    cards.forEach(({ button, point, old }, i) => {
      const { x, y } = shareOf(i);
      const moved = changed?.x === x;
      button.setAttribute("aria-pressed", table.has(i));
      button.classList.toggle("is-changed", moved);
      point.textContent = `(${x}, ${y})`;
      old.textContent = moved ? `(${x}, ${shares[i].y})` : "";
    });
    tamperButton.textContent = changed ? "Undo the change" : "Tamper with a share";
    tamperButton.disabled = !changed && table.size < needed;
    status.textContent = describe();
    run();
  }

  function deal() {
    shares = makeShares(randomCurve(secret, needed));
    changed = null;
    update();
  }

  function setHint(bad) {
    input.setAttribute("aria-invalid", bad);
    hint.textContent = bad ? `Only whole numbers from 0 to ${MAX_SECRET}. Still using ${secret}.` : `Any whole number from 0 to ${MAX_SECRET}`;
  }

  input.value = secret;
  setHint(false);
  input.addEventListener("input", () => {
    const next = parseSecret(input.value);
    setHint(next === null);
    if (next === null || next === secret) return;
    secret = next;
    deal();
  });
  options.addEventListener("change", () => {
    needed = Number(radios.find((radio) => radio.checked).value);
    deal();
  });
  $("new").addEventListener("click", deal);

  root.addEventListener("click", (event) => {
    const target = event.target.closest("[data-person]");
    if (!target) return;
    const i = Number(target.dataset.person);
    if (!table.delete(i)) {
      table.add(i);
      pulse[i] = 0;
    }
    update();
  });

  tamperButton.addEventListener("click", () => {
    if (changed) changed = null;
    else {
      changed = tamper(onTable(), needed, wantWhole);
      wantWhole = !wantWhole; // next time, the other kind of wrong
      pulse[Number(changed.x) - 1] = 0;
    }
    update();
  });

  function measure() {
    const { left, width: w, height: h } = plot.getBoundingClientRect();
    if (!w) return;
    const wide = w >= 700;
    const zone = w * (wide ? 0.26 : 0.3); // left of x = 0, where the answer goes
    const bottom = h - (wide ? 34 : 56);
    size = { w, h, wide, zone, bottom };
    for (const card of cards) {
      const box = card.button.getBoundingClientRect();
      card.middle = box.left + box.width / 2 - left;
    }
    set(root.querySelector("#secret-clip-plot rect"), { width: w, height: bottom });
    set(root.querySelector("#secret-clip-zone rect"), { width: zone, height: bottom });
    set(axis, { x1: zone, x2: zone, y1: 0, y2: bottom });
    set($("zero"), { x: zone, y: bottom + (wide ? 21 : 16) });
    draw();
  }

  update();
  measure();
  new ResizeObserver(measure).observe(plot);
  reducedMotion.addEventListener("change", run);

  return {
    pause() {
      active = false;
      cancelAnimationFrame(frame);
      frame = 0;
    },
    resume() {
      active = true;
      run();
    },
  };
}
