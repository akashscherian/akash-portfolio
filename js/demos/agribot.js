/* AgriBot simulation: a small field you drive a robot through.
   The rules live in ../logic/agribot.js. This file draws them and handles input. */
import {
  HALF_TRACK, NUDGE_MOVE, PUMP_SECONDS, REACH, checkSoil, createField, hold, isDone, nearestUnfinished,
  nudge, photograph, plantInReach, probe, progress, pump, random, release, step, stop,
} from "../logic/agribot.js";

/* The camera looks down at an angle: ground depth and height are both shortened. */
const DEPTH = 0.68;
const HEIGHT = Math.sqrt(1 - DEPTH * DEPTH);
const TAU = Math.PI * 2;
const FIRST_FIELD = 21;
const canHover = matchMedia("(hover: hover)");
const PATCH = 1.5; // how far water spreads around a plant

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const easeOut = (t) => 1 - (1 - clamp01(t)) ** 3;
const hash = (i, j) => {
  const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

const MARKUP = `
  <div class="agribot-goal">
    <p><strong>Check all six plants and water the dry ones.</strong></p>
    <p class="agribot-count"></p>
    <button type="button" class="text-button agribot-new">New field</button>
  </div>
  <div class="agribot-drive">
    <div class="agribot-view">
      <div class="agribot-field" tabindex="0" role="application" aria-label="Field. Drive the robot with the arrow keys or W, A, S and D. Keys 1, 2 and 3 check the soil, photograph a leaf and run the pump.">
        <canvas aria-hidden="true"></canvas>
      </div>
      <div class="agribot-finish" hidden>
        <p><strong>All six checked.</strong></p>
        <button type="button" class="btn is-main agribot-again">New field</button>
      </div>
    </div>
    <div class="agribot-status">
      <p class="agribot-where"></p>
      <p class="agribot-says"></p>
    </div>
    <div class="agribot-pad" role="group" aria-label="Drive">
      <button type="button" class="btn" data-drive="forward"><svg viewBox="0 0 16 10" aria-hidden="true"><path d="M8 0l8 10H0z"/></svg>Forward</button>
      <button type="button" class="btn" data-drive="left"><svg viewBox="0 0 10 16" aria-hidden="true"><path d="M0 8L10 0v16z"/></svg>Left</button>
      <button type="button" class="btn" data-drive="stop"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M0 0h12v12H0z"/></svg>Stop</button>
      <button type="button" class="btn" data-drive="right"><svg viewBox="0 0 10 16" aria-hidden="true"><path d="M10 8L0 0v16z"/></svg>Right</button>
      <button type="button" class="btn" data-drive="backward"><svg viewBox="0 0 16 10" aria-hidden="true"><path d="M8 10L0 0h16z"/></svg>Backward</button>
    </div>
    <div class="agribot-actions" role="group" aria-label="Plant in reach">
      <button type="button" class="btn" data-act="soil" aria-keyshortcuts="1">Check soil</button>
      <button type="button" class="btn" data-act="photo" aria-keyshortcuts="2">Photograph leaf</button>
      <button type="button" class="btn" data-act="pump" aria-keyshortcuts="3">Pump</button>
    </div>
  </div>
  <div class="agribot-camera">
    <div class="agribot-film"><canvas role="img" aria-label="Leaf camera, no photo yet"></canvas></div>
    <div class="agribot-label">
      <p class="agribot-shot">Leaf camera</p>
      <p class="agribot-result">No photo yet</p>
      <p class="agribot-note">The result is set in advance. No model runs here.</p>
    </div>
  </div>
  <table class="agribot-list">
    <caption class="vh">What you know about each plant so far</caption>
    <thead><tr><th scope="col">Plant</th><th scope="col">Soil</th><th scope="col">Leaf</th></tr></thead>
    <tbody></tbody>
  </table>
  <p class="vh" aria-live="polite"></p>`;

export function mount(root, { reducedMotion }) {
  root.innerHTML = `<div class="agribot"><div class="agribot-grid">${MARKUP}</div></div>`;
  const el = root.firstElementChild;
  const $ = (selector) => el.querySelector(selector);
  const fieldEl = $(".agribot-field");
  const canvas = fieldEl.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const photoCanvas = $(".agribot-camera canvas");
  const photoCtx = photoCanvas.getContext("2d");
  const live = $("[aria-live]");
  const soilLayer = document.createElement("canvas").getContext("2d");
  const trackLayer = document.createElement("canvas").getContext("2d");
  const pad = $(".agribot-pad");
  const rowsEl = $("tbody");

  let state;
  let looks; // how each plant is drawn: leaves, spots, wetness on screen
  let rows;
  let stamps; // wheel marks in the soil
  let lastStamp;
  let tags; // short-lived words above plants
  let effect; // the probe or the camera at work
  let photo = null; // what the camera panel shows
  let reachPlant = null;
  let reachSince = 0;
  let says = ""; // the last result, shown until the robot drives on
  let clock = 0;
  let view = { w: 0, h: 0, scale: 1, x: 0, y: 0, dpr: 1 };
  let colors;
  let active = false;
  let frameId = 0;
  let lastFrame = 0;
  let evenFrame = false;
  let settleTimer = 0;
  let repeatTimer = 0;
  let finished = false;

  /* ---------- Field setup ---------- */
  const wantedLayout = () => (root.clientWidth < 560 ? "tall" : "wide");

  function newField(seed) {
    state = createField(seed, wantedLayout());
    looks = state.plants.map(growPlant);
    stamps = [];
    lastStamp = { left: 0, right: 0 };
    tags = [];
    effect = null;
    photo = null;
    reachPlant = null;
    says = "";
    finished = false;
    $(".agribot-finish").hidden = true;
    fieldEl.style.aspectRatio = `${state.width} / ${(state.height * DEPTH + 0.95).toFixed(3)}`;
    rowsEl.replaceChildren(...state.plants.map((plant) => {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.scope = "row";
      const badge = document.createElement("span");
      badge.className = "agribot-badge";
      badge.textContent = plant.id;
      const done = document.createElement("span");
      done.className = "vh";
      th.append(badge, done);
      tr.append(th, document.createElement("td"), document.createElement("td"));
      return tr;
    }));
    rows = [...rowsEl.children];
    resize();
    refreshText();
    drawPhoto();
  }

  function growPlant(plant) {
    const rnd = random(plant.seed);
    const leaves = [];
    const tiers = [
      { count: 6, length: 1.08, width: 0.23, lift: 0.75, z: 0.12 },
      { count: 5, length: 0.84, width: 0.2, lift: 1.12, z: 0.3 },
    ];
    for (const [tier, { count, length, width, lift, z }] of tiers.entries()) {
      const turn = rnd() * TAU;
      for (let i = 0; i < count; i++) {
        leaves.push({
          angle: turn + ((i + (rnd() - 0.5) * 0.35) / count) * TAU,
          length: length * (0.88 + rnd() * 0.24),
          width: width * (0.9 + rnd() * 0.25),
          lift: lift * (0.9 + rnd() * 0.2),
          z,
          tier,
          phase: rnd() * TAU,
          spots: makeSpots(plant.condition, rnd),
        });
      }
    }
    return {
      leaves,
      cracks: Array.from({ length: 7 }, (_, i) => {
        const angle = ((i + rnd() * 0.6) / 7) * TAU;
        return Array.from({ length: 4 }, (_, j) => ({ a: angle + (rnd() - 0.5) * 0.32, r: 0.42 + j * 0.25 }));
      }),
      edge: [rnd() * TAU, rnd() * TAU],
      wet: plant.soil === "Wet" ? 1 : 0,
      droop: plant.soil === "Wet" ? 0 : 1,
      rustle: 0,
    };
  }

  /* Spots sit at t along the leaf (0 stem, 1 tip) and s across it (-1 to 1). */
  function makeSpots(condition, rnd) {
    if (condition === "Rust") {
      return Array.from({ length: 6 }, (_, i) => ({ t: 0.2 + ((i + rnd() * 0.8) / 6) * 0.65, s: rnd() * 1.3 - 0.65, r: 0.7 + rnd() * 0.6 }));
    }
    if (condition === "Powdery") {
      // Two dusted patches per leaf, each made of a few specks
      return [0.3, 0.62].flatMap((middle) => {
        const t = middle + rnd() * 0.12;
        const s = rnd() * 0.8 - 0.4;
        return Array.from({ length: 7 }, () => ({ t: t + (rnd() - 0.5) * 0.2, s: s + (rnd() - 0.5) * 0.9, r: 0.4 + rnd() * 0.75 }));
      });
    }
    return [];
  }

  /* ---------- Sizes and colours ---------- */
  function readColors() {
    const css = getComputedStyle(document.documentElement);
    const get = (name) => css.getPropertyValue(name).trim();
    const dark = document.documentElement.dataset.theme === "dark";
    const bg = get("--bg");
    const fg = get("--fg");
    colors = { bg, fg, soft: get("--soft"), line: get("--line"), light: dark ? fg : bg, dark: dark ? bg : fg };
  }

  function fit(target, context, box, dpr) {
    target.width = Math.round(box.width * dpr);
    target.height = Math.round(box.height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function resize() {
    const box = fieldEl.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const scale = Math.min(box.width / state.width, box.height / (state.height * DEPTH + 0.95));
    view = {
      w: box.width,
      h: box.height,
      dpr,
      scale,
      x: (box.width - state.width * scale) / 2,
      y: box.height - state.height * DEPTH * scale - (box.height - (state.height * DEPTH + 0.95) * scale) / 2,
    };
    fit(canvas, ctx, box, dpr);
    fit(soilLayer.canvas, soilLayer, box, dpr);
    fit(trackLayer.canvas, trackLayer, box, dpr);
    fit(photoCanvas, photoCtx, photoCanvas.getBoundingClientRect(), dpr);
    drawSoil();
    redrawTracks();
  }

  const px = (x) => view.x + x * view.scale;
  const py = (y, z = 0) => view.y + (y * DEPTH - z * HEIGHT) * view.scale;

  /* ---------- Ground ---------- */
  function wetness(x, y, dotHash) {
    let wet = 0;
    for (const [i, plant] of state.plants.entries()) {
      const look = looks[i];
      if (!look.wet) continue;
      const dx = x - plant.x;
      const dy = y - plant.y;
      const d = Math.hypot(dx, dy);
      if (d > PATCH * 1.25) continue;
      const angle = Math.atan2(dy, dx);
      const radius = PATCH * (0.88 + 0.09 * Math.sin(3 * angle + look.edge[0]) + 0.06 * Math.sin(5 * angle + look.edge[1]));
      wet = Math.max(wet, clamp01((radius * look.wet - d) / 0.5 + (dotHash - 0.5) * 0.7));
    }
    return wet;
  }

  /* Soil is a halftone: small dots in furrows when dry, fat ones where it is wet. */
  function drawSoil(plant) {
    const c = soilLayer;
    const gap = Math.max(6, view.scale * 0.125);
    const rowGap = gap * 0.62;
    let [x0, y0, x1, y1] = [0, 0, view.w, view.h];
    if (plant) {
      const r = PATCH * 1.2;
      [x0, y0, x1, y1] = [px(plant.x - r), py(plant.y - r), px(plant.x + r), py(plant.y + r)];
    }
    c.save();
    c.beginPath();
    c.rect(x0, y0, x1 - x0, y1 - y0);
    c.clip();
    c.clearRect(x0, y0, x1 - x0, y1 - y0);
    c.fillStyle = colors.fg;
    c.beginPath();
    for (let j = Math.floor(y0 / rowGap) - 1; j * rowGap < y1 + rowGap; j++) {
      const sy = j * rowGap;
      const wy = (sy - view.y) / view.scale / DEPTH;
      const furrow = 0.5 + 0.5 * Math.sin(wy * 11);
      for (let i = Math.floor(x0 / gap) - 1; i * gap < x1 + gap; i++) {
        const sx = (i + (j & 1) / 2) * gap;
        const h = hash(i, j);
        const wet = wetness((sx - view.x) / view.scale, wy, h);
        const dry = h < 0.12 ? 0 : gap * (0.02 + 0.075 * furrow * furrow);
        const r = Math.max(dry, wet * gap * (0.24 + 0.08 * h));
        if (r < 0.2) continue;
        c.moveTo(sx + r, sy);
        c.ellipse(sx, sy, r, r * 0.8, 0, 0, TAU);
      }
    }
    c.fill();
    c.restore();
  }

  function drawStamp({ x, y, heading }) {
    const c = trackLayer;
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    const point = (lx, ly) => [px(x + lx * cos - ly * sin), py(y + lx * sin + ly * cos)];
    c.fillStyle = colors.bg;
    c.beginPath();
    for (const [lx, ly] of [[-0.09, -0.11], [0.09, -0.11], [0.09, 0.11], [-0.09, 0.11]]) c.lineTo(...point(lx, ly));
    c.fill();
    c.strokeStyle = colors.fg;
    c.lineWidth = Math.max(1, view.scale * 0.026);
    c.beginPath();
    c.moveTo(...point(-0.02, -0.1));
    c.lineTo(...point(0.03, 0));
    c.lineTo(...point(-0.02, 0.1));
    c.stroke();
  }
  function redrawTracks() {
    trackLayer.clearRect(0, 0, view.w, view.h);
    stamps.forEach(drawStamp);
  }
  function leaveTracks() {
    const { robot } = state;
    const turning = Math.sign(robot.leftWheels - lastStamp.left) !== Math.sign(robot.rightWheels - lastStamp.right);
    for (const [side, ly] of [["left", -HALF_TRACK], ["right", HALF_TRACK]]) {
      const rolled = robot[`${side}Wheels`] - lastStamp[side];
      if (Math.abs(rolled) < 0.13) continue;
      lastStamp[side] = robot[`${side}Wheels`];
      // Only the wheels at the back leave a mark that lasts; in a turn all four scrub.
      const wheels = turning ? [-0.42, 0.42] : [rolled > 0 ? -0.42 : 0.42];
      for (const lx of wheels) {
        const stamp = {
          x: robot.x + lx * Math.cos(robot.heading) - ly * Math.sin(robot.heading),
          y: robot.y + lx * Math.sin(robot.heading) + ly * Math.cos(robot.heading),
          heading: robot.heading,
        };
        stamps.push(stamp);
        drawStamp(stamp);
      }
    }
    if (stamps.length > 3000) {
      stamps.splice(0, 1200);
      redrawTracks();
    }
  }

  function groundRing(x, y, radius, from = 0, to = TAU) {
    ctx.beginPath();
    ctx.ellipse(px(x), py(y), radius * view.scale, radius * view.scale * DEPTH, 0, from, to);
    ctx.stroke();
  }

  function drawFence(front) {
    const { width, height } = state;
    const inset = 0.12;
    const top = 0.42;
    const across = Math.round(width / 1.1);
    const along = Math.round(height / 1.1);
    const posts = [];
    const rails = [];
    if (front) {
      for (let i = 0; i <= across; i++) posts.push([lerp(inset, width - inset, i / across), height - inset]);
      rails.push([inset, height - inset, width - inset, height - inset]);
    } else {
      for (let i = 0; i <= across; i++) posts.push([lerp(inset, width - inset, i / across), inset]);
      for (let i = 1; i < along; i++) posts.push([inset, lerp(inset, height - inset, i / along)], [width - inset, lerp(inset, height - inset, i / along)]);
      rails.push([inset, inset, width - inset, inset], [inset, inset, inset, height - inset], [width - inset, inset, width - inset, height - inset]);
    }
    ctx.strokeStyle = colors.fg;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [xa, ya, xb, yb] of rails) {
      ctx.moveTo(px(xa), py(ya, top * 0.62));
      ctx.lineTo(px(xb), py(yb, top * 0.62));
    }
    ctx.stroke();
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (const [x, y] of posts) {
      ctx.moveTo(px(x), py(y));
      ctx.lineTo(px(x), py(y, top));
    }
    ctx.stroke();
  }

  function drawCracks(plant, look) {
    if (look.wet > 0.98) return;
    ctx.strokeStyle = colors.fg;
    ctx.lineWidth = Math.max(1, view.scale * 0.022);
    ctx.beginPath();
    for (const crack of look.cracks) {
      const open = crack.filter(({ r }) => r > look.wet * PATCH * 0.9);
      open.forEach(({ a, r }, i) => {
        const point = [px(plant.x + Math.cos(a) * r), py(plant.y + Math.sin(a) * r)];
        if (i) ctx.lineTo(...point);
        else ctx.moveTo(...point);
      });
    }
    ctx.stroke();
  }

  /* ---------- Leaves: used small in the field and large in the camera ---------- */
  const widthAt = (t) => Math.sin(Math.PI * t ** 0.72) * (1 - 0.25 * t);

  /* at(t, s) returns the screen point t along and s across the leaf. */
  function drawLeaf(c, at, { segments, veins, hatch = 0, line, spots, condition, spotSize }) {
    c.beginPath();
    for (let i = 0; i <= segments; i++) c.lineTo(...at(i / segments, -1));
    for (let i = segments; i >= 0; i--) c.lineTo(...at(i / segments, 1));
    c.closePath();
    c.fillStyle = colors.dark;
    c.fill();
    c.strokeStyle = colors.light;
    c.lineWidth = line;
    c.lineJoin = "round";
    c.stroke();

    c.beginPath();
    for (let i = 0; i <= segments; i++) {
      const point = at((i / segments) * 0.96, 0);
      if (i) c.lineTo(...point);
      else c.moveTo(...point);
    }
    for (let i = 0; i < veins; i++) {
      const t = 0.1 + (i / veins) * 0.72;
      for (const side of [-1, 1]) {
        c.moveTo(...at(t, 0));
        c.quadraticCurveTo(...at(t + 0.07, side * 0.55), ...at(t + 0.17, side * 0.86));
      }
    }
    c.lineWidth = line * 0.75;
    c.stroke();
    if (hatch) {
      // One half of the leaf is in shade
      c.beginPath();
      for (let i = 0; i < hatch; i++) {
        const t = 0.06 + (i / hatch) * 0.82;
        c.moveTo(...at(t, 0.06));
        c.quadraticCurveTo(...at(t + 0.05, 0.4), ...at(t + 0.1, i % 2 ? 0.62 : 0.78));
      }
      c.lineWidth = line * 0.35;
      c.stroke();
    }

    for (const spot of spots) {
      const [x, y] = at(spot.t, spot.s);
      const r = spotSize * spot.r;
      c.beginPath();
      if (condition === "Powdery") {
        c.fillStyle = colors.light;
        c.ellipse(x, y, r * 1.35, r, spot.s * 3, 0, TAU);
        c.fill();
      } else {
        c.fillStyle = colors.dark;
        c.arc(x, y, r * 0.8, 0, TAU);
        c.fill();
        c.lineWidth = line;
        c.stroke();
      }
    }
  }

  function drawPlant(plant, look) {
    const { scale } = view;
    const still = reducedMotion.matches;
    const wind = still ? 0 : Math.sin(clock * 1.1 - plant.x * 0.45) * 0.5 + Math.sin(clock * 0.43 + plant.y);
    const shapes = look.leaves.map((leaf) => {
      const flutter = still ? 0 : Math.sin(clock * 1.7 + leaf.phase);
      const shake = look.rustle * Math.sin(clock * 34 + leaf.phase) * 0.22;
      const angle = leaf.angle + flutter * 0.035 + wind * 0.02 + shake;
      const lift = leaf.lift * (1 - 0.42 * look.droop) + flutter * 0.03 + shake;
      const bend = 1.15 + 0.85 * look.droop - leaf.tier * 0.25;
      const spine = [{ d: 0.03, z: leaf.z }];
      const parts = 9;
      for (let i = 1; i <= parts; i++) {
        const slope = lift - bend * (i / parts);
        const last = spine[i - 1];
        spine.push({ d: last.d + (Math.cos(slope) * leaf.length) / parts, z: Math.max(0.02, last.z + (Math.sin(slope) * leaf.length) / parts) });
      }
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const at = (t, s) => {
        const f = Math.min(t, 0.9999) * parts;
        const a = spine[Math.floor(f)];
        const b = spine[Math.floor(f) + 1];
        const d = lerp(a.d, b.d, f % 1);
        const across = s * leaf.width * widthAt(Math.min(1, t));
        return [px(plant.x + cos * d - sin * across + wind * 0.02 * t), py(plant.y + sin * d + cos * across, lerp(a.z, b.z, f % 1))];
      };
      return { leaf, at, order: leaf.tier * 0.35 + sin * spine[parts].d };
    });
    shapes.sort((a, b) => a.order - b.order);
    for (const { leaf, at } of shapes) {
      drawLeaf(ctx, at, {
        segments: 9,
        veins: scale > 50 ? 4 : 3,
        line: Math.max(1, scale * 0.022),
        spots: leaf.spots,
        condition: plant.condition,
        spotSize: scale * (plant.condition === "Powdery" ? 0.034 : 0.04),
      });
    }
  }

  function drawSign(plant) {
    const done = isDone(plant);
    const x = px(plant.x - 0.82);
    const base = py(plant.y + 0.72);
    const top = py(plant.y + 0.72, 0.42);
    const w = 18;
    ctx.strokeStyle = colors.fg;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, base);
    ctx.lineTo(x, top);
    ctx.stroke();
    ctx.fillStyle = done ? colors.fg : colors.bg;
    ctx.fillRect(x - w / 2, top - w, w, w);
    ctx.strokeRect(x - w / 2, top - w, w, w);
    ctx.fillStyle = done ? colors.bg : colors.fg;
    text(plant.id, x, top - w / 2 + 0.5, 13);
  }

  function text(string, x, y, size) {
    ctx.font = `750 ${size}px Archivo, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(string, x, y);
  }

  /* ---------- Robot ---------- */
  function drawRobot() {
    const { robot, motion } = state;
    const cos = Math.cos(robot.heading);
    const sin = Math.sin(robot.heading);
    const line = Math.max(1.2, view.scale * 0.03);
    const P = (lx, ly, z) => [px(robot.x + lx * cos - ly * sin), py(robot.y + lx * sin + ly * cos, z)];
    const shape = (points, fill, stroke = colors.fg) => {
      ctx.beginPath();
      for (const p of points) ctx.lineTo(...P(...p));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = line;
        ctx.stroke();
      }
    };
    const box = (x0, x1, y0, y1, z0, z1, top, side) => {
      if (sin > 0.01) shape([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], side);
      if (sin < -0.01) shape([[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]], side);
      if (cos > 0.01) shape([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], side);
      if (cos < -0.01) shape([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], side);
      shape([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], top);
    };

    // Shadow: hatching on the ground, clipped to the robot's outline
    ctx.save();
    ctx.beginPath();
    for (const [lx, ly] of [[-0.68, -0.6], [0.68, -0.6], [0.68, 0.6], [-0.68, 0.6]]) {
      const [x, y] = P(lx, ly, 0);
      ctx.lineTo(x + view.scale * 0.2, y + view.scale * 0.06);
    }
    ctx.fillStyle = colors.bg;
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = colors.fg;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const cx = px(robot.x);
    const cy = py(robot.y);
    const reach = view.scale * 1.3;
    for (let d = -reach * 2; d < reach * 2; d += 4) {
      ctx.moveTo(cx + d - reach, cy + reach);
      ctx.lineTo(cx + d + reach, cy - reach);
    }
    ctx.stroke();
    ctx.restore();

    const R = 0.26;
    const wheel = (lx, side) => {
      const roll = (side < 0 ? robot.leftWheels : robot.rightWheels) / R;
      const inner = side * 0.4;
      const outer = side * 0.6;
      const rim = (a, r, ly) => [lx + Math.cos(a) * r, ly, R + Math.sin(a) * r];
      const disc = (r, ly) => Array.from({ length: 18 }, (_, i) => rim((i / 18) * TAU, r, ly));
      for (let i = 0; i <= 5; i++) shape(disc(R, lerp(inner, outer, i / 5)), colors.fg);
      ctx.strokeStyle = colors.bg;
      ctx.lineWidth = line;
      ctx.beginPath();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU - roll;
        if (Math.cos(a) * sin * HEIGHT + Math.sin(a) * DEPTH < 0.12) continue;
        ctx.moveTo(...P(...rim(a, R, inner)));
        ctx.lineTo(...P(...rim(a, R, outer)));
      }
      ctx.stroke();
      if (Math.abs(cos) < 0.05) return;
      const face = cos * side > 0 ? outer : inner;
      shape(disc(R * 0.68, face), colors.bg, null);
      ctx.strokeStyle = colors.fg;
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        ctx.moveTo(...P(lx, face, R));
        ctx.lineTo(...P(...rim((i / 5) * TAU - roll, R * 0.7, face)));
      }
      ctx.stroke();
    };
    const wheels = [[-0.42, -1], [0.42, -1], [-0.42, 1], [0.42, 1]]
      .map(([lx, side]) => ({ lx, side, near: side * cos, y: lx * sin + side * 0.5 * cos }))
      .sort((a, b) => a.y - b.y);
    for (const w of wheels) if (w.near < 0) wheel(w.lx, w.side);

    const nozzle = () => {
      ctx.lineCap = "round";
      for (const [color, width] of [[colors.bg, line * 4], [colors.fg, line * 2]]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(...P(0.6, 0, 0.42));
        ctx.lineTo(...P(0.92, 0, 0.42));
        const dip = effect?.kind === "soil" ? Math.sin(Math.PI * clamp01((clock - effect.start) / 0.5)) : 0;
        ctx.lineTo(...P(0.98, 0, lerp(0.3, 0, dip)));
        ctx.stroke();
      }
      ctx.lineCap = "butt";
    };
    if (sin < 0) nozzle();
    box(-0.66, 0.62, -0.38, 0.38, 0.24, 0.52, colors.fg, colors.bg);
    if (sin >= 0) nozzle();
    for (const w of wheels) if (w.near >= 0) wheel(w.lx, w.side);

    const tank = () => {
      box(-0.54, -0.1, -0.25, 0.25, 0.52, 0.9, colors.bg, colors.bg);
      shape([[-0.4, -0.08, 0.9], [-0.24, -0.08, 0.9], [-0.24, 0.08, 0.9], [-0.4, 0.08, 0.9]], colors.fg);
    };
    const mast = () => {
      ctx.strokeStyle = colors.fg;
      ctx.lineWidth = line * 2.4;
      ctx.beginPath();
      ctx.moveTo(...P(0.34, 0, 0.52));
      ctx.lineTo(...P(0.34, 0, 1.08));
      ctx.stroke();
      ctx.strokeStyle = colors.bg;
      ctx.lineWidth = line * 0.8;
      ctx.stroke();
      box(0.2, 0.5, -0.17, 0.17, 1.02, 1.28, colors.fg, colors.bg);
      if (sin > 0.12) {
        ctx.beginPath();
        ctx.ellipse(...P(0.5, 0, 1.15), view.scale * 0.075 * sin, view.scale * 0.075, 0, 0, TAU);
        ctx.fillStyle = colors.fg;
        ctx.fill();
      }
    };
    if (sin >= 0) { tank(); mast(); } else { mast(); tank(); }

    // The remote: an antenna, with waves while a drive command comes in
    const [ax, ay] = P(-0.6, -0.3, 0.52);
    const tip = ay - view.scale * 0.62;
    ctx.strokeStyle = colors.fg;
    ctx.lineWidth = line;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax, tip);
    ctx.stroke();
    ctx.fillStyle = colors.fg;
    ctx.beginPath();
    ctx.arc(ax, tip, line * 1.6, 0, TAU);
    ctx.fill();
    if (motion) {
      const beat = reducedMotion.matches ? 0.5 : (clock * 2.6) % 1;
      ctx.beginPath();
      for (const side of [-1, 1]) {
        for (const k of [0, 0.5]) {
          const r = view.scale * (0.14 + 0.2 * ((beat + k) % 1));
          const middle = side > 0 ? 0 : Math.PI;
          ctx.moveTo(ax + Math.cos(middle - 0.7) * r, tip + Math.sin(middle - 0.7) * r);
          ctx.arc(ax, tip, r, middle - 0.7, middle + 0.7);
        }
      }
      ctx.stroke();
    }
  }

  /* ---------- Things that happen for a moment ---------- */
  function drawWater() {
    const { plant } = state.pump;
    const { robot } = state;
    const from = { x: robot.x + Math.cos(robot.heading) * 0.98, y: robot.y + Math.sin(robot.heading) * 0.98 };
    const ran = PUMP_SECONDS - state.pump.left;
    ctx.fillStyle = colors.fg;
    ctx.strokeStyle = colors.bg;
    ctx.lineWidth = 1.5;
    const count = 30;
    for (let i = 0; i < count; i++) {
      const u = (ran * 2.2 + i / count) % 1;
      if (u > ran * 2.2 || u < 0.02) continue;
      // Drops fan out on the way and land around the stem
      const side = (hash(i, 4) - 0.5) * 0.9 * u;
      const over = (hash(i, 7) - 0.3) * 0.5 * u;
      const x = lerp(from.x, plant.x, u) - Math.sin(robot.heading) * side + Math.cos(robot.heading) * over;
      const y = lerp(from.y, plant.y, u) + Math.cos(robot.heading) * side + Math.sin(robot.heading) * over;
      const z = lerp(0.36, 0.02, u) + 4 * (0.6 + 0.25 * hash(i, 2)) * u * (1 - u);
      ctx.beginPath();
      ctx.arc(px(x), py(y, z), view.scale * (0.028 + 0.022 * hash(i, 9)), 0, TAU);
      ctx.stroke();
      ctx.fill();
    }
    // Rings where it lands
    ctx.strokeStyle = colors.fg;
    for (let i = 0; i < 4; i++) {
      const beat = ran * 2.4 - 0.9 + i / 4;
      if (beat < 0) continue;
      const u = beat % 1;
      const a = hash(i, Math.floor(beat)) * TAU;
      ctx.lineWidth = 2.5 * (1 - u);
      groundRing(plant.x + Math.cos(a) * 0.6, plant.y + Math.sin(a) * 0.6, 0.06 + 0.26 * u);
    }
  }

  function drawShutter(plant, t) {
    // Viewfinder corners close in on the plant
    const size = view.scale * lerp(1.7, 0.95, easeOut(t * 1.6));
    const x = px(plant.x);
    const y = py(plant.y, 0.4);
    ctx.strokeStyle = colors.fg;
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        ctx.moveTo(x + sx * size, y + sy * size * 0.45);
        ctx.lineTo(x + sx * size, y + sy * size * 0.8);
        ctx.lineTo(x + sx * size * 0.6, y + sy * size * 0.8);
      }
    }
    ctx.stroke();
  }

  function drawTag(string, x, y, grow) {
    const size = 15;
    ctx.font = `750 ${size}px Archivo, system-ui, sans-serif`;
    const w = ctx.measureText(string).width + size * 1.1;
    const h = size * 1.75;
    const left = Math.min(view.w - w - 4, Math.max(4, x - w / 2));
    const top = Math.max(4, y - h);
    ctx.save();
    ctx.translate(left + w / 2, top + h);
    ctx.scale(grow, grow);
    ctx.fillStyle = colors.fg;
    ctx.strokeStyle = colors.bg;
    ctx.lineWidth = 2;
    ctx.fillRect(-w / 2, -h, w, h);
    ctx.strokeRect(-w / 2 - 1, -h - 1, w + 2, h + 2);
    ctx.beginPath();
    ctx.moveTo(-6, -0.5);
    ctx.lineTo(6, -0.5);
    ctx.lineTo(0, 6);
    ctx.fill();
    ctx.fillStyle = colors.bg;
    text(string, 0, -h / 2 + 0.5, size);
    ctx.restore();
  }

  function drawPrompt(string, x, y) {
    ctx.font = "750 17px Archivo, system-ui, sans-serif";
    const w = ctx.measureText(string).width + 22;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 9, y - 16);
    ctx.lineTo(x + 9 + w, y - 16);
    ctx.lineTo(x + 9 + w, y + 16);
    ctx.lineTo(x + 9, y + 16);
    ctx.closePath();
    ctx.strokeStyle = colors.bg;
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.fillStyle = colors.fg;
    ctx.fill();
    ctx.fillStyle = colors.bg;
    text(string, x + 9 + w / 2 - 1, y + 0.5, 17);
  }

  /* ---------- The field, back to front ---------- */
  function draw() {
    if (!view.w) return;
    const still = reducedMotion.matches;
    ctx.clearRect(0, 0, view.w, view.h);
    ctx.drawImage(soilLayer.canvas, 0, 0, view.w, view.h);
    state.plants.forEach((plant, i) => drawCracks(plant, looks[i]));
    ctx.drawImage(trackLayer.canvas, 0, 0, view.w, view.h);
    drawFence(false);

    // The reach ring in front of the robot, and a solid ring on the plant it touches
    const ring = probe(state.robot);
    ctx.strokeStyle = colors.fg;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 5]);
    groundRing(ring.x, ring.y, REACH);
    ctx.setLineDash([]);
    if (reachPlant) {
      const grow = still ? 1 : easeOut((clock - reachSince) / 0.25);
      const radius = lerp(1.5, 1.08, grow);
      const turn = still ? 0.4 : clock * 0.5;
      for (const [color, width] of [[colors.bg, 8], [colors.fg, 4]]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        for (let i = 0; i < 4; i++) groundRing(reachPlant.x, reachPlant.y, radius, turn + (i * TAU) / 4, turn + (i * TAU) / 4 + 1.15);
      }
    }

    const things = [{ y: state.robot.y, paint: drawRobot }];
    state.plants.forEach((plant, i) => {
      things.push({ y: plant.y, paint: () => drawPlant(plant, looks[i]) }, { y: plant.y + 0.72, paint: () => drawSign(plant) });
    });
    things.sort((a, b) => a.y - b.y).forEach((thing) => thing.paint());
    drawFence(true);

    if (state.pump && !still) drawWater();
    if (effect?.kind === "photo") drawShutter(effect.plant, (clock - effect.start) / 0.45);
    for (const tag of tags) {
      const grow = still ? 1 : easeOut((clock - tag.start) / 0.2);
      drawTag(tag.text, px(tag.plant.x), py(tag.plant.y, 1.05), grow);
    }
    if (!state.touched) {
      const { robot } = state;
      drawPrompt("Drive it", px(robot.x + 1.25) + (still ? 0 : Math.sin(clock * 3) * 3), py(robot.y, 0.42));
    }
  }

  /* ---------- Camera panel ---------- */
  function drawPhoto() {
    const c = photoCtx;
    const w = photoCanvas.width / view.dpr;
    const h = photoCanvas.height / view.dpr;
    if (!w || !h) return;
    c.clearRect(0, 0, w, h);
    c.save();

    const develop = photo && !reducedMotion.matches ? clamp01((clock - photo.start) / 0.45) : 1;
    const gap = Math.max(8, w / 34);
    const dots = (paint) => {
      c.beginPath();
      for (let j = -1; j * gap * 0.5 < h + gap; j++) {
        for (let i = -1; i * gap < w + gap; i++) paint((i + (j & 1) / 2) * gap, j * gap * 0.5);
      }
    };
    // Out of focus soil behind the leaf
    c.fillStyle = colors.fg;
    dots((x, y) => {
      const r = gap * (photo ? 0.09 + 0.09 * (y / h) : 0.06);
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    });
    c.fill();

    if (photo) {
      if (develop < 1) {
        // The picture grows out of halftone dots
        const r = gap * 0.75 * easeOut(develop);
        dots((x, y) => {
          c.moveTo(x + r, y);
          c.arc(x, y, r, 0, TAU);
        });
        c.clip();
      }
      drawPhotoLeaf(c, w, h);
    }
    c.restore();

    c.beginPath();
    const m = Math.min(16, w * 0.07);
    const arm = Math.min(22, w * 0.12);
    for (const [x, sx] of [[m, 1], [w - m, -1]]) {
      for (const [y, sy] of [[m, 1], [h - m, -1]]) {
        c.moveTo(x + sx * arm, y);
        c.lineTo(x, y);
        c.lineTo(x, y + sy * arm);
      }
    }
    if (!photo) {
      c.moveTo(w / 2 - arm / 2, h / 2);
      c.lineTo(w / 2 + arm / 2, h / 2);
      c.moveTo(w / 2, h / 2 - arm / 2);
      c.lineTo(w / 2, h / 2 + arm / 2);
    }
    c.lineCap = "square";
    for (const [color, width] of [[colors.bg, 8], [colors.fg, 2]]) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.stroke();
    }
  }

  function drawPhotoLeaf(c, w, h) {
    const rnd = random(photo.plant.seed + 5);
    const { condition } = photo.plant;
    const length = Math.min(w * 0.92, h * 1.5);
    const tilt = -(h > w * 0.85 ? 0.85 : 0.42) + (rnd() - 0.5) * 0.2;
    const curve = (rnd() - 0.5) * 0.5;
    const half = Math.min(length * (0.21 + rnd() * 0.04), h * 0.36);
    const cos = Math.cos(tilt);
    const sin = Math.sin(tilt);
    const at = (t, s) => {
      const along = (t - 0.47) * length;
      const teeth = Math.abs(s) === 1 ? 1 + 0.05 * ((t * 17) % 1) : 1;
      const across = s * half * widthAt(clamp01(t)) * teeth + curve * length * 0.5 * (t - 0.5) ** 2;
      return [w / 2 + along * cos - across * sin, h / 2 + along * sin + across * cos];
    };
    // Stem
    c.strokeStyle = colors.fg;
    c.lineWidth = Math.max(3, length * 0.014);
    c.beginPath();
    c.moveTo(...at(-0.14, 0));
    c.lineTo(...at(0.01, 0));
    c.stroke();

    const spots = [];
    if (condition === "Rust") {
      for (let i = 0; i < 34; i++) spots.push({ t: 0.12 + rnd() * 0.74, s: (rnd() * 2 - 1) * 0.82, r: 0.45 + rnd() * 0.9 });
    }
    if (condition === "Powdery") {
      for (let i = 0; i < 9; i++) {
        // Each patch is a dusting: many specks, thick in the middle
        const t = 0.14 + ((i + rnd() * 0.7) / 9) * 0.68;
        const s = (rnd() * 2 - 1) * 0.6;
        for (let k = 0; k < 90; k++) {
          const a = rnd() * TAU;
          const d = rnd() ** 0.8;
          spots.push({ t: t + Math.cos(a) * d * 0.085, s: Math.max(-0.9, Math.min(0.9, s + Math.sin(a) * d * 0.42)), r: (0.62 - d * 0.42) * (0.5 + rnd() * 0.5) });
        }
      }
    }
    drawLeaf(c, at, { segments: 68, veins: 9, hatch: 46, line: Math.max(1.4, length * 0.0055), spots, condition, spotSize: length * 0.017 });
  }

  /* ---------- Words ---------- */
  const set = (node, value) => {
    if (node.textContent !== value) node.textContent = value;
  };
  function guide(withDistance) {
    const next = nearestUnfinished(state);
    if (!next) return "";
    const ahead = next.direction.includes("ahead") && next.distance > 2.2;
    const far = withDistance && ahead ? `, about ${next.presses} short ${next.presses === 1 ? "press" : "presses"} of Forward` : "";
    return `Plant ${next.plant.id} still needs a look. It’s ${next.direction}${far}.`;
  }
  function missing(plant) {
    const todo = [];
    if (!plant.reading) todo.push("check the soil");
    if (!plant.photo) todo.push("photograph a leaf");
    if (plant.reading === "Dry" && plant.soil === "Dry") todo.push("run the pump");
    if (!todo.length) return "";
    const words = todo.join(" and ");
    return `${words[0].toUpperCase()}${words.slice(1)}.`;
  }

  function refreshText() {
    const { done, total } = progress(state);
    set($(".agribot-count"), `${done} of ${total} done`);
    set($(".agribot-where"), reachPlant ? `Plant ${reachPlant.id} is in reach` : state.touched ? "Nothing in reach" : "You’re the driver");
    let line = says;
    if (!line && !state.touched) line = `${canHover.matches ? "Hold Forward, or use the arrow keys." : "Hold Forward to drive."} A plant is in reach when the dashed ring touches it.`;
    if (!line && reachPlant) line = isDone(reachPlant) ? `Done here. ${guide(false) || thanks()}` : missing(reachPlant);
    set($(".agribot-says"), line || guide(false) || thanks());

    state.plants.forEach((plant, i) => {
      const [th, soil, leaf] = rows[i].children;
      const isPlantDone = isDone(plant);
      rows[i].classList.toggle("is-done", isPlantDone);
      rows[i].classList.toggle("is-near", plant === reachPlant);
      set(th.lastElementChild, isPlantDone ? "done" : "");
      let words = plant.reading ?? "Not checked";
      if (plant.watered) words = plant.reading ? `${plant.reading}, watered` : "Watered";
      set(soil, words);
      set(leaf, plant.photo ?? "No photo");
      soil.classList.toggle("is-known", Boolean(plant.reading));
      leaf.classList.toggle("is-known", Boolean(plant.photo));
    });
  }

  function announce(message) {
    clearTimeout(settleTimer);
    live.textContent = message;
  }
  /* After driving, wait until the robot has settled before speaking. */
  function announceSoon(prefix = "") {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      const here = reachPlant ? `Plant ${reachPlant.id} is in reach. ${missing(reachPlant) || `Already done. ${guide(true)}`}` : `Nothing in reach. ${guide(true) || "Every plant is checked."}`;
      live.textContent = `${prefix}${here}`;
    }, 450);
  }

  /* ---------- Input ---------- */
  function touched() {
    says = "";
    tags = [];
    effect = null;
  }

  function drive(command, holding) {
    touched();
    clearTimeout(repeatTimer);
    if (reducedMotion.matches) {
      // One clean step per press, repeated while held
      const once = () => {
        nudge(state, command);
        advance(1);
        draw();
        if (holding && active) repeatTimer = setTimeout(once, 240);
      };
      once();
      return;
    }
    if (holding) hold(state, command);
    else nudge(state, command);
    refreshText();
  }
  function letGo() {
    clearTimeout(repeatTimer);
    release(state);
  }
  function halt() {
    clearTimeout(repeatTimer);
    const running = state.motion || state.pump;
    stop(state);
    if (running) announceSoon();
    else announce("Stopped.");
    refreshText();
    draw();
  }

  const NOTHING = "Nothing in reach. Drive until the dashed ring touches a plant.";
  function act(kind) {
    const result = { soil: checkSoil, photo: photograph, pump }[kind](state);
    effect = null;
    if (!result) {
      says = NOTHING;
      announce(`Nothing in reach. ${guide(true) || "Every plant is checked."}`);
      refreshText();
      // Point at the line that explains it
      if (!reducedMotion.matches) $(".agribot-status").animate({ translate: ["0", "-5px", "5px", "0"] }, 260);
      return;
    }
    const { plant } = result;
    const look = looks[state.plants.indexOf(plant)];
    const tag = (string, delay = 0) => { tags = [{ text: string, plant, start: clock + delay, until: clock + 2.4 }]; };
    if (kind === "soil") {
      effect = { kind, plant, start: clock };
      tag(result.reading);
      says = result.reading === "Dry" ? "The sensor says Dry. It won’t start the pump, that’s your call." : "The sensor says Wet. No water needed.";
    } else if (kind === "photo") {
      effect = { kind, plant, start: clock };
      tag(result.result);
      photo = { plant, start: clock };
      set($(".agribot-shot"), `Leaf from plant ${plant.id}`);
      set($(".agribot-result"), result.result);
      const seen = { Healthy: "clean, with no marks", Powdery: "dusted with white patches", Rust: "covered in small round spots" }[result.result];
      photoCanvas.setAttribute("aria-label", `Drawing of a leaf from plant ${plant.id}, ${seen}`);
      says = `The leaf photo shows ${result.result}.`;
      drawPhoto();
    } else {
      look.rustle = 0.6;
      tags = [];
      if (result.wasDry) says = "You ran the pump. The soil is soaking it up.";
      else if (plant.watered) says = "You’ve watered this one already. It’s had plenty.";
      else says = plant.reading === "Wet" ? "That soil was already wet. It’ll cope, but it didn’t need more." : "That soil was wet before you started. Checking first saves water.";
    }

    const wasFinished = finished;
    finished = progress(state).finished;
    if (finished && !wasFinished) finish();
    else announce(`Plant ${plant.id}: ${says} ${isDone(plant) ? guide(true) : ""}`);
    if (reducedMotion.matches) settle();
    refreshText();
    draw();
  }

  const thanks = () => `${progress(state).watered} were dry and got water, because you pressed Pump.`;
  function finish() {
    announce(`${says} All six plants are checked. ${thanks()} You can start a new field.`);
    says = thanks();
    $(".agribot-finish").hidden = false;
    looks.forEach((look) => { look.rustle = 1; });
  }

  /* Pad: press and hold with a finger or mouse, or press once with the keyboard.
     A thumb can slide from one button to the next. */
  let padPointer = null;
  let padCommand = null;
  let lastPointer = -1000;
  const showPressed = (command) => {
    for (const b of pad.children) b.classList.toggle("is-down", b.dataset.drive === command);
  };
  function padTo(command) {
    if (command === padCommand) return;
    padCommand = command;
    showPressed(command);
    if (command === "stop") halt();
    else if (command) drive(command, true);
    else letGo();
  }
  pad.addEventListener("pointerdown", (e) => {
    const button = e.target.closest("[data-drive]");
    if (!button || e.button > 0 || padPointer !== null) return;
    padPointer = e.pointerId;
    pad.setPointerCapture(e.pointerId);
    padTo(button.dataset.drive);
  });
  pad.addEventListener("pointermove", (e) => {
    if (e.pointerId !== padPointer) return;
    const button = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-drive]");
    if (button && pad.contains(button)) padTo(button.dataset.drive);
  });
  const padUp = (e) => {
    if (e.pointerId !== padPointer) return;
    padPointer = null;
    lastPointer = performance.now();
    padTo(null);
  };
  pad.addEventListener("pointerup", padUp);
  pad.addEventListener("pointercancel", padUp);
  pad.addEventListener("contextmenu", (e) => e.preventDefault());
  pad.addEventListener("click", (e) => {
    const button = e.target.closest("[data-drive]");
    if (!button || performance.now() - lastPointer < 400) return; // the pointer events did it already
    if (button.dataset.drive === "stop") halt();
    else drive(button.dataset.drive, false);
  });

  $(".agribot-actions").addEventListener("click", (e) => {
    const button = e.target.closest("[data-act]");
    if (button) act(button.dataset.act);
  });

  /* Keys work while the field or any of its buttons has focus, never elsewhere. */
  const KEYS = { ArrowUp: "forward", ArrowDown: "backward", ArrowLeft: "left", ArrowRight: "right", KeyW: "forward", KeyS: "backward", KeyA: "left", KeyD: "right" };
  const ACTS = { Digit1: "soil", Digit2: "photo", Digit3: "pump", Numpad1: "soil", Numpad2: "photo", Numpad3: "pump" };
  let keysDown = [];
  const driveArea = $(".agribot-drive");
  driveArea.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (ACTS[e.code]) {
      if (!e.repeat) act(ACTS[e.code]);
      return;
    }
    const command = KEYS[e.code];
    if (!command) return;
    e.preventDefault();
    if (e.repeat) return;
    keysDown = [...keysDown.filter((c) => c !== command), command];
    showPressed(command);
    drive(command, true);
  });
  driveArea.addEventListener("keyup", (e) => {
    const command = KEYS[e.code];
    if (!command || !keysDown.includes(command)) return;
    keysDown = keysDown.filter((c) => c !== command);
    const previous = keysDown.at(-1);
    showPressed(previous);
    if (previous) drive(previous, true);
    else letGo();
  });
  driveArea.addEventListener("focusout", (e) => {
    if (!keysDown.length || driveArea.contains(e.relatedTarget)) return;
    dropKeys();
  });
  function dropKeys() {
    keysDown = [];
    padPointer = null;
    padCommand = null;
    showPressed(null);
    letGo();
  }

  function restart(focusField) {
    newField(Math.floor(Math.random() * 1e9));
    set($(".agribot-shot"), "Leaf camera");
    set($(".agribot-result"), "No photo yet");
    photoCanvas.setAttribute("aria-label", "Leaf camera, no photo yet");
    draw();
    announce(`New field. ${guide(true)}`);
    if (focusField) fieldEl.focus({ preventScroll: true }); // its button has just gone
  }
  $(".agribot-new").addEventListener("click", () => restart(false));
  $(".agribot-again").addEventListener("click", () => restart(true));

  /* ---------- Time ---------- */
  function advance(dt) {
    const event = step(state, dt);
    if (event.moved) leaveTracks();
    if (typeof event.bump === "number") {
      looks[event.bump - 1].rustle = Math.max(looks[event.bump - 1].rustle, 0.7);
      says = `Plant ${event.bump} is in the way.`;
    } else if (event.bump) {
      says = "That’s the fence.";
    } else if (event.moved && says) {
      says = "";
    }
    const now = plantInReach(state);
    if (now !== reachPlant) {
      reachPlant = now;
      reachSince = clock;
      refreshText();
    } else if (event.moved || event.stopped) {
      refreshText();
    }
    if (event.stopped) announceSoon(event.bump ? `${says} ` : "");
  }

  /* Soil soaks, leaves lift and shaking dies down */
  function relax(dt) {
    state.plants.forEach((plant, i) => {
      const look = looks[i];
      if (plant.soil === "Wet" && look.wet < 1) {
        look.wet = Math.min(1, look.wet + dt / 1.7);
        drawSoil(plant);
      }
      if (plant.soil === "Wet" && look.droop > 0) look.droop = Math.max(0, look.droop - dt / 2.2);
      look.rustle = look.rustle < 0.01 ? 0 : look.rustle * Math.exp(-dt * 3.2);
    });
    tags = tags.filter((tag) => clock < tag.until);
    if (effect && clock - effect.start > 0.6) effect = null;
  }
  /* The same end state at once, for reduced motion */
  function settle() {
    state.pump = null;
    effect = null;
    state.plants.forEach((plant, i) => {
      if (plant.soil === "Wet") Object.assign(looks[i], { wet: 1, droop: 0 });
      looks[i].rustle = 0;
    });
    drawSoil();
  }

  function frame(now) {
    frameId = requestAnimationFrame(frame);
    const busy = state.motion || state.pump || effect || tags.length || clock - reachSince < 0.3;
    evenFrame = !evenFrame;
    if (!busy && evenFrame) return; // swaying leaves are fine at half the frame rate
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    clock += dt;
    advance(dt);
    relax(dt);
    draw();
    if (photo && clock - photo.start < 0.6) drawPhoto();
  }

  function run() {
    cancelAnimationFrame(frameId);
    if (!active) return;
    if (reducedMotion.matches) {
      settle();
      draw();
      drawPhoto();
      return;
    }
    lastFrame = performance.now();
    frameId = requestAnimationFrame(frame);
  }
  reducedMotion.addEventListener("change", run);

  readColors();
  newField(FIRST_FIELD);
  draw();
  new ResizeObserver(() => {
    const box = fieldEl.getBoundingClientRect();
    if (Math.abs(box.width - view.w) < 0.5 && Math.abs(box.height - view.h) < 0.5) return;
    if (!state.touched && wantedLayout() !== state.layout) newField(state.seed);
    else resize();
    draw();
    drawPhoto();
  }).observe(fieldEl);

  return {
    resume() {
      active = true;
      run();
    },
    pause() {
      active = false;
      dropKeys();
      stop(state);
      clearTimeout(settleTimer);
      cancelAnimationFrame(frameId);
    },
    theme() {
      readColors();
      drawSoil();
      redrawTracks();
      draw();
      drawPhoto();
    },
  };
}
