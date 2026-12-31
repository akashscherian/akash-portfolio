import { createTeacher, fitText } from "../logic/hero.js";

const TRACKING = -0.035; // letter-spacing of the h1, in em
const LINE = 0.86; // line-height of the h1

const SAY = {
  name: "A small neural network is learning to draw my name, right now, in your browser.",
  nameDone: "A small neural network just learned to draw my name, right here in your browser.",
  word: "The same network is now learning your word, starting from what it already knew.",
  wordDone: "The same network just learned your word, starting from what it already knew.",
};

const CONTROLS = `
  <div class="hero-net-about">
    <p class="hero-net-say"></p>
    <p class="hero-net-numbers"><span>Step <b data-step>0</b></span><span>Error <b data-error>0.0000</b></span></p>
  </div>
  <form class="hero-net-form" autocomplete="off">
    <label for="hero-net-word">Teach it another word</label>
    <input class="field" id="hero-net-word" type="text" maxlength="14" spellcheck="false" enterkeyhint="go">
    <button class="btn" type="submit">Teach</button>
    <button class="text-button" type="button" data-again>Start over</button>
  </form>
  <span class="vh" role="status"></span>`;

export async function mount(root, { reducedMotion }) {
  const h1 = root.querySelector("h1");
  const lines = h1.innerText.split("\n").map((line) => line.trim()).filter(Boolean);

  const box = document.createElement("div");
  box.className = "hero-net-picture";
  h1.replaceWith(box);
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  box.append(h1, canvas);

  const controls = document.createElement("div");
  controls.className = "hero-net-controls";
  controls.innerHTML = CONTROLS;
  const slot = document.querySelector(".hero-net-slot") ?? root;
  slot.append(controls);

  const say = controls.querySelector(".hero-net-say");
  const stepText = controls.querySelector("[data-step]");
  const errorText = controls.querySelector("[data-error]");
  const input = controls.querySelector("input");
  const status = controls.querySelector("[role=status]");
  say.textContent = SAY.name;

  await document.fonts.load("800 condensed 100px Archivo").catch(() => {});

  /* ---- The picture to learn ---- */
  const sketch = document.createElement("canvas");
  const pen = sketch.getContext("2d", { willReadFrequently: true });
  let word = ""; // empty means the name
  let size = null; // { width, height, cols, rows, detail }

  function setType(px) {
    pen.font = `800 condensed ${px}px Archivo, system-ui, sans-serif`;
    if ("letterSpacing" in pen) pen.letterSpacing = `${TRACKING * px}px`;
  }

  // Browsers that ignore the condensed width or the tracking in canvas get squeezed to match the h1
  function squeeze() {
    setType(100);
    const range = document.createRange();
    range.selectNodeContents(h1.firstChild);
    const onPage = range.getBoundingClientRect().width / parseFloat(getComputedStyle(h1).fontSize);
    const ratio = onPage / (pen.measureText(lines[0]).width / 100);
    return Math.abs(ratio - 1) > 0.01 && ratio > 0.4 && ratio < 1.6 ? ratio : 1;
  }

  function measure() {
    const width = box.clientWidth;
    const height = h1.offsetHeight;
    if (!width || !height) return null;
    const rows = Math.round(Math.min(70, Math.max(60, height / 4)));
    return { width, height, rows, cols: Math.round((width / height) * rows), detail: height > 180 ? 3 : 2 };
  }

  /* Draws the text three times too large and averages it down to one brightness per cell */
  function drawTarget() {
    const { width, height, detail } = size;
    const cols = size.cols * detail;
    const rows = size.rows * detail;
    const over = 3;
    const narrow = squeeze();
    let type;
    if (word) {
      setType(100);
      type = fitText(word, width, height, (text) => {
        const m = pen.measureText(text);
        return { width: (m.width / 100) * narrow, up: m.actualBoundingBoxAscent / 100, down: m.actualBoundingBoxDescent / 100 };
      }, LINE);
    } else {
      // Exactly where the browser puts the h1
      const px = parseFloat(getComputedStyle(h1).fontSize);
      setType(px);
      const m = pen.measureText("H");
      const first = (LINE * px + m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
      type = { size: px, lines: lines.map((text, i) => ({ text, y: first + i * LINE * px })) };
    }

    sketch.width = cols * over;
    sketch.height = rows * over;
    pen.scale((sketch.width / width) * narrow, sketch.height / height);
    setType(type.size);
    for (const { text, y } of type.lines) pen.fillText(text, 0, y);

    const { data } = pen.getImageData(0, 0, sketch.width, sketch.height);
    const target = new Uint8Array(cols * rows);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        let sum = 0;
        for (let y = 0; y < over; y++) {
          for (let x = 0; x < over; x++) sum += data[((row * over + y) * sketch.width + col * over + x) * 4 + 3];
        }
        target[row * cols + col] = Math.round(sum / over ** 2);
      }
    }
    return target;
  }

  /* ---- Showing it ---- */
  let painter = createPainter(canvas);
  const view = {
    from: null, to: null, mix: 1, // two pictures and how far we are between them
    dots: 1, dotsFrom: 1, dotsTo: 1, // 1 shows full halftone dots, 0 only the outline
    x: 0, y: 0, near: 0, // the pointer
  };
  let mixTime = 80;
  let lastFrameAt = 0;
  let pointer = null;
  let raf = 0;
  let last = 0;
  let active = false;

  const paint = () => { if (view.to) painter.paint(view); };

  function animate(now) {
    raf = 0;
    const dt = Math.min(now - (last || now - 16), 50);
    last = now;
    if (view.mix < 1) {
      view.mix = Math.min(1, view.mix + dt / mixTime);
      view.dots = view.dotsFrom + (view.dotsTo - view.dotsFrom) * view.mix;
    }
    if (pointer) {
      const follow = 1 - Math.exp(-dt / 70);
      view.x += (pointer.x - view.x) * follow;
      view.y += (pointer.y - view.y) * follow;
      const idle = now - pointer.at > 90;
      view.near += ((idle ? 0 : 1) - view.near) * (1 - Math.exp(-dt / (idle ? 260 : 90)));
      if (idle && view.near < 0.004) {
        view.near = 0;
        pointer = null;
      }
    }
    paint();
    wake();
  }
  function wake() {
    if (!active || raf) return;
    if (view.mix < 1 || pointer) raf = requestAnimationFrame(animate);
    else last = 0;
  }

  function show(picture, cols, rows, dots, time) {
    const to = { picture, cols, rows };
    Object.assign(view, { from: view.to ? onScreenNow(view, cols, rows) : to, to, mix: 0, dotsFrom: view.dots, dotsTo: dots });
    mixTime = time;
    painter.load(view);
    if (reducedMotion.matches || !active) {
      view.mix = 1;
      view.dots = dots;
      paint();
    }
    wake();
  }

  function resizeCanvas() {
    const scale = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(size.width * scale);
    canvas.height = Math.round(size.height * scale);
    painter.setSize(scale, Math.min(7.5, Math.max(3.6, size.height / 42)));
    paint();
  }

  /* ---- The network ---- */
  let run = 0;
  let network = createNetwork(onFrame);

  function learn({ fresh = false } = {}) {
    status.textContent = "";
    say.textContent = word ? SAY.word : SAY.name;
    const target = drawTarget();
    network.send({
      type: "learn", id: ++run, cols: size.cols, rows: size.rows, detail: size.detail, target, fresh,
      seed: fresh ? (Math.random() * 1e9) | 0 : 1, paced: !reducedMotion.matches,
    });
    return target;
  }

  function onFrame({ id, cols, rows, step, error, done, picture }) {
    if (id !== run) return; // from before the last change
    stepText.textContent = step;
    errorText.textContent = error.toFixed(4);
    if (done) {
      say.textContent = word ? SAY.wordDone : SAY.nameDone;
      status.textContent = "Finished";
    }
    if (reducedMotion.matches && !done) return;
    const now = performance.now();
    const gap = Math.min(200, Math.max(60, now - lastFrameAt));
    lastFrameAt = now;
    // The surer the network gets, the more the dots close up into solid letters
    const dots = done ? 0 : Math.min(1, Math.max(0, Math.log10(error / 0.0015) / 1.1));
    show(picture, cols, rows, dots, step === 0 ? 320 : done ? 420 : gap * 1.15);
    root.classList.add("is-live");
  }

  controls.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    word = input.value.normalize("NFC").replace(/\s+/g, " ").trim();
    learn();
    showName();
  });
  controls.querySelector("[data-again]").addEventListener("click", () => {
    word = "";
    input.value = "";
    learn({ fresh: true });
    showName();
  });

  // The form sits further down the page than the name, so bring the name back to watch it change
  function showName() {
    if (matchMedia("(pointer: coarse)").matches) input.blur(); // puts the phone keyboard away
    const { top, bottom } = root.getBoundingClientRect();
    if (top >= 0 && bottom <= innerHeight) return;
    root.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "instant" : "smooth" });
  }

  box.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || reducedMotion.matches || !view.to) return;
    const area = canvas.getBoundingClientRect();
    const at = { x: event.clientX - area.left, y: event.clientY - area.top, at: performance.now() };
    if (!pointer) Object.assign(view, { x: at.x, y: at.y });
    pointer = at;
    wake();
  });

  canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => {
    painter = createPainter(canvas);
    resizeCanvas();
    if (view.to) painter.load(view);
    paint();
  });

  size = measure();
  resizeCanvas();
  const first = learn({ fresh: true });
  if (!reducedMotion.matches) {
    // Begin with the h1 as it stands, so it dissolves into noise instead of blinking out
    const name = { picture: first, cols: size.cols * size.detail, rows: size.rows * size.detail };
    Object.assign(view, { from: name, to: name, dots: 0 });
    painter.load(view);
  }

  let settle = 0;
  new ResizeObserver(() => {
    const next = measure();
    if (!next || (next.width === size.width && next.height === size.height)) return;
    size = next;
    resizeCanvas();
    clearTimeout(settle);
    settle = setTimeout(learn, 160);
  }).observe(box);

  /* Runs while the name or its controls are on screen. The page reports on the name. */
  let nameSeen = false;
  let slotSeen = false;
  function update() {
    const run = (nameSeen || slotSeen) && !document.hidden;
    if (run === active) return;
    active = run;
    network.send({ type: run ? "resume" : "pause" });
    if (run) return wake();
    cancelAnimationFrame(raf);
    raf = last = 0;
  }
  new IntersectionObserver((entries) => {
    slotSeen = entries.at(-1).isIntersecting;
    update();
  }).observe(controls);
  document.addEventListener("visibilitychange", update);

  return {
    pause() {
      nameSeen = false;
      update();
    },
    resume() {
      nameSeen = true;
      update();
    },
    theme() {
      painter.colours();
      paint();
    },
  };
}

/* What is on screen, even halfway between two pictures, at the resolution of the next one */
function onScreenNow({ from, to, mix }, cols, rows) {
  const picture = new Uint8Array(cols * rows);
  const read = (source, col, row) => {
    const c = Math.min(source.cols - 1, ((col + 0.5) * source.cols / cols) | 0);
    const r = Math.min(source.rows - 1, ((row + 0.5) * source.rows / rows) | 0);
    return source.picture[r * source.cols + c];
  };
  for (let row = 0, i = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++, i++) {
      const now = read(to, col, row);
      picture[i] = mix < 1 ? now * mix + read(from, col, row) * (1 - mix) : now;
    }
  }
  return { picture, cols, rows };
}

/* A Worker if possible. If it can't start, the same code runs here in short slices. */
function createNetwork(onFrame) {
  const sent = [];
  let worker = null;
  let teacher = null;
  const useThisThread = () => {
    if (teacher) return;
    worker = null;
    teacher = createTeacher(onFrame, { slice: 8 });
    for (const message of sent) teacher.receive(message);
  };
  try {
    worker = new Worker(new URL("./hero-worker.js", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event) => {
      sent.length = 0;
      onFrame(event.data);
    });
    worker.addEventListener("error", useThisThread, { once: true });
  } catch {
    useThisThread();
  }
  return {
    send(message) {
      if (teacher) return teacher.receive(message);
      sent.push(message);
      worker.postMessage(message);
    },
  };
}

function readColours(canvas) {
  const style = getComputedStyle(canvas);
  const parse = (colour) => colour.match(/[\d.]+/g).slice(0, 3).map((v) => v / 255);
  return { ink: parse(style.color), paper: parse(style.backgroundColor) };
}

/* Halftone, the way printers do it: compare the brightness with a fine wavy screen and ink
   every pixel where the brightness is higher. Greys turn into dots, solid areas join up, and
   clear edges stay clean. */
const VERTEX = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D before, after;
uniform vec2 size;
uniform float mixed, dots, pitch, reach;
uniform vec3 ink, paper, pointer;
out vec4 colour;
float soften(sampler2D picture, vec2 uv) {
  vec2 step = 0.65 / vec2(textureSize(picture, 0));
  return 0.25 * (texture(picture, uv + step).r + texture(picture, uv - step).r
    + texture(picture, uv + vec2(step.x, -step.y)).r + texture(picture, uv + vec2(-step.x, step.y)).r);
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 away = p - pointer.xy;
  float near = pointer.z * exp(-dot(away, away) / (reach * reach));
  p -= away * near * 0.22;
  vec2 uv = p / size;
  float light = mix(soften(before, uv), soften(after, uv), mixed);
  light = mix(light, 0.5, near * 0.62);
  vec2 q = vec2(p.x + p.y, p.x - p.y) * 0.70710678 * 6.2831853 / pitch;
  float screen = 0.5 + 0.235 * (cos(q.x) + cos(q.y)) * max(dots, near);
  float d = light - screen;
  float on = clamp(d / max(fwidth(d), 0.0001) + 0.5, 0.0, 1.0);
  colour = vec4(mix(paper, ink, on), 1.0);
}`;

function createPainter(canvas) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false });
  return gl ? glPainter(canvas, gl) : squarePainter(canvas);
}

function glPainter(canvas, gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(program, "at");
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  const spot = new Proxy({}, { get: (_, name) => gl.getUniformLocation(program, name) });
  const where = Object.fromEntries(["size", "mixed", "dots", "pitch", "reach", "ink", "paper", "pointer"].map((n) => [n, spot[n]]));
  const textures = ["before", "after"].map((name, unit) => {
    gl.uniform1i(spot[name], unit);
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  });
  let scale = 1;

  const painter = {
    colours() {
      const { ink, paper } = readColours(canvas);
      gl.uniform3fv(where.ink, ink);
      gl.uniform3fv(where.paper, paper);
    },
    setSize(newScale, pitch) {
      scale = newScale;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(where.size, canvas.width, canvas.height);
      gl.uniform1f(where.pitch, pitch * scale);
      gl.uniform1f(where.reach, 62 * scale);
    },
    load({ from, to }) {
      [from, to].forEach(({ picture, cols, rows }, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, cols, rows, 0, gl.RED, gl.UNSIGNED_BYTE, picture);
      });
    },
    paint({ mix, dots, x, y, near }) {
      gl.uniform1f(where.mixed, mix);
      gl.uniform1f(where.dots, dots);
      gl.uniform3f(where.pointer, x * scale, y * scale, near);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
  painter.colours();
  return painter;
}

/* Without WebGL: one square per cell, sized by brightness */
function squarePainter(canvas) {
  const ctx = canvas.getContext("2d");
  let colours = readColours(canvas);
  const css = (rgb) => `rgb(${rgb.map((v) => Math.round(v * 255)).join(" ")})`;
  return {
    colours() { colours = readColours(canvas); },
    setSize() {},
    load() {},
    paint(view) {
      const cols = Math.round(canvas.clientWidth / 4);
      const rows = Math.round(canvas.clientHeight / 4);
      const { picture } = onScreenNow(view, cols, rows);
      ctx.fillStyle = css(colours.paper);
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = css(colours.ink);
      const w = canvas.width / cols;
      const h = canvas.height / rows;
      for (let row = 0, i = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++, i++) {
          const light = picture[i] / 255;
          if (light < 0.06) continue;
          if (light > 0.85) { // whole pixels, so solid letters have no seams
            const x = Math.floor(col * w);
            const y = Math.floor(row * h);
            ctx.fillRect(x, y, Math.ceil((col + 1) * w) - x, Math.ceil((row + 1) * h) - y);
            continue;
          }
          const side = Math.sqrt(light);
          ctx.fillRect((col + (1 - side) / 2) * w, (row + (1 - side) / 2) * h, w * side, h * side);
        }
      }
    },
  };
}
