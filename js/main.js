/* Demos: each file in js/demos exports mount(element, options) and may return
   { pause, resume, theme }. They only run while they're on screen. */
const running = new Set();

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

/* Invert colours */
const root = document.documentElement;
const invert = document.getElementById("invert");

function setTheme(theme) {
  root.dataset.theme = theme;
  for (const demo of running) demo.api.theme?.();
}

// A second swap during the first one can freeze the tab, so it has to wait.
let turning = null;
invert.addEventListener("click", () => {
  if (turning) return;
  const next = root.dataset.theme === "dark" ? "light" : "dark";
  try { localStorage.setItem("portfolio-theme", next); } catch { /* private mode */ }

  if (!document.startViewTransition || reducedMotion.matches) {
    setTheme(next);
    return;
  }
  const box = invert.getBoundingClientRect();
  const x = box.left + 10;
  const y = box.top + box.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  turning = document.startViewTransition(() => setTheme(next));
  turning.finished.finally(() => { turning = null; });
  turning.ready.then(() => {
    root.animate(
      { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 450, easing: "ease-out", pseudoElement: "::view-transition-new(root)" }
    );
  }).catch(() => {});
});

/* Pause demos that are off screen or in a hidden tab */
const onScreen = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const demo = [...running].find((d) => d.el === entry.target);
    if (!demo) continue;
    demo.visible = entry.isIntersecting;
    update(demo);
  }
});
function update(demo) {
  const shouldRun = demo.visible && !document.hidden;
  if (shouldRun === demo.active) return;
  demo.active = shouldRun;
  if (shouldRun) demo.api.resume?.();
  else demo.api.pause?.();
}
document.addEventListener("visibilitychange", () => running.forEach(update));

/* Demos change height when they load. Until the visitor moves, keep the section
   from a link such as #secret in place. */
let goal = null;
const aim = () => { goal = document.getElementById(location.hash.slice(1)); };
for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
  addEventListener(type, () => { goal = null; }, { passive: true });
}
addEventListener("hashchange", aim);
aim();

async function load(el) {
  try {
    const { mount } = await import(`./demos/${el.dataset.demo}.js`);
    const api = (await mount(el, { reducedMotion })) ?? {};
    running.add({ el, api, visible: false, active: false });
    onScreen.observe(el);
    goal?.scrollIntoView({ behavior: "instant" });
  } catch (error) {
    console.error(`Demo "${el.dataset.demo}" did not load`, error);
    const wait = el.querySelector(".stage-wait");
    if (wait) wait.textContent = "This demo did not load. The code link above still works.";
  }
}

/* Load every demo right away, but none of them runs until it's visible. */
document.querySelectorAll("[data-demo]").forEach(load);

/* Find five mistakes */
const MISTAKES = {
  ph: "The pH is 8.4, but the limit is 7.5.",
  time: "Step 4 is timed 08:10, before step 3 at 08:45.",
  operator: "Nobody signed for the drying step.",
  overwrite: "3.4 was changed to 2.1 with no initials, date or reason.",
  approval: "QA approved at 09:50. The last test was at 10:05.",
};
const FINE = ["That one is fine.", "Nothing wrong there.", "No, that one is correct."];
const TOTAL = Object.keys(MISTAKES).length;

const paper = document.getElementById("paper");
const statusEl = document.getElementById("status");
const findings = document.getElementById("findings");
const gameEnd = document.getElementById("game-end");
const gameAction = document.getElementById("game-action");
const found = new Set();
let misses = 0;

function circle(button) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "ring");
  svg.setAttribute("viewBox", "0 0 100 50");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("pathLength", "1");
  path.setAttribute("d", "M62 4C30 0 3 9 3 26s26 22 52 21 43-10 42-24S72 3 44 6");
  svg.append(path);
  button.append(svg);
}

function mark(button) {
  const key = button.dataset.mistake;
  if (found.has(key)) return;
  findings.children[found.size].textContent = MISTAKES[key];
  found.add(key);
  circle(button);
}

function finish(message) {
  paper.classList.add("is-done");
  statusEl.textContent = message;
  gameEnd.hidden = false;
  gameAction.textContent = "Play again";
}

paper.addEventListener("click", (e) => {
  const button = e.target.closest("td button");
  if (!button || found.size === TOTAL) return;

  if (!button.dataset.mistake) {
    statusEl.textContent = FINE[misses++ % FINE.length];
    button.classList.remove("is-fine");
    void button.offsetWidth; // restart the shake
    button.classList.add("is-fine");
    return;
  }
  mark(button);
  if (found.size === TOTAL) finish("All five. You would do well in QA.");
  else statusEl.textContent = `${found.size} of ${TOTAL} found`;
});

gameAction.addEventListener("click", () => {
  if (found.size < TOTAL) {
    paper.querySelectorAll("[data-mistake]").forEach(mark);
    finish("Here they are.");
    return;
  }
  found.clear();
  misses = 0;
  paper.classList.remove("is-done");
  paper.querySelectorAll(".ring").forEach((el) => el.remove());
  for (const li of findings.children) li.textContent = "";
  gameEnd.hidden = true;
  gameAction.textContent = "Show me";
  statusEl.textContent = `0 of ${TOTAL} found`;
});

/* Local time in Rüsselsheim */
const clock = document.getElementById("clock");
const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
function tick() {
  clock.textContent = timeFormat.format(new Date());
}
tick();
setInterval(tick, 5000);

/* Copy email */
const copy = document.getElementById("copy");
let copyTimer = 0;
copy.addEventListener("click", async () => {
  clearTimeout(copyTimer);
  try {
    await navigator.clipboard.writeText("akashscherian@gmail.com");
    copy.textContent = "Copied";
  } catch {
    copy.textContent = "Could not copy, please select it above";
  }
  copyTimer = setTimeout(() => { copy.textContent = "Copy email"; }, 2500);
});
