import {
  LIMITS, PROTOCOLS, WINDOW_SECONDS, SCANNER, FLOODER,
  alertText, contents, createTraffic, runSecurityAnalysis, serviceName, tally, trim,
} from "../logic/packets.js";

const ROWS = 8;
const PORT_CELLS = 30; // 10 across, the limit after the second row
const DOTS_ACROSS = 50; // 50 across and 10 to a row of port cells, so both limits sit at the same height
const DOTS = 1500;

const NEWS = {
  intro: ["All quiet. Go on, attack it.", "Each mark is one packet. The two rules below watch the last 10 seconds, the same 10 you see."],
  scan: [`${SCANNER} is trying ports`, "It knocks on one port after another to find out which ones answer."],
  flood: [`${FLOODER} won’t stop sending`, "One machine is firing packets at another as fast as it can."],
  over: ["Quiet again", "The attack is more than 10 seconds old, so the rules no longer see it."],
};
const CAUGHT = {
  scan: "It went from port to port, looking for a way in. The rule: more than 20 ports from one address.",
  traffic: "It buried one machine in packets. The rule: more than 1,000 packets from one address.",
};

const TEMPLATE = `
<div class="packets">
  <div class="packets-live">
    <div class="packets-news">
      <p class="packets-headline" data-ref="headline"></p>
      <p class="packets-why" data-ref="why"></p>
    </div>
    <div class="packets-controls">
      <button type="button" class="btn is-main" data-ref="scan">Start a port scan</button>
      <button type="button" class="btn" data-ref="flood">Flood it</button>
      <button type="button" class="btn" data-ref="pause">Pause</button>
      <button type="button" class="btn" data-ref="clear">Clear</button>
    </div>
    <div class="packets-score">
      <fieldset class="packets-lanes" data-ref="lanes"><legend class="vh">Protocols to show</legend></fieldset>
      <canvas class="packets-paper" data-ref="paper" role="img" aria-label="Simulated packets moving from right to left in six lanes, one per protocol. The number next to each protocol is its count for the last 10 seconds."></canvas>
      <p class="packets-axis"><span>10 seconds ago</span><span data-ref="edge">now</span></p>
    </div>
    <div class="packets-gauges">
      <div class="packets-gauge">
        <p class="packets-most"><span>Most ports reached<b data-ref="portsFrom"></b></span><strong data-ref="portsCount"></strong></p>
        <div class="packets-tank" data-ref="ports" aria-hidden="true"><p class="packets-limit">Limit: 20 ports</p></div>
      </div>
      <div class="packets-gauge">
        <p class="packets-most"><span>Most packets sent<b data-ref="sentFrom"></b></span><strong data-ref="sentCount"></strong></p>
        <div class="packets-tank" aria-hidden="true"><canvas class="packets-dots" data-ref="dots"></canvas><p class="packets-limit" data-ref="dotsLimit">Limit: 1,000 packets</p></div>
      </div>
    </div>
  </div>
  <div class="packets-reader">
    <table class="packets-table">
      <caption data-ref="caption"></caption>
      <thead><tr>
        <th scope="col" class="packets-time">Time</th><th scope="col" class="packets-from">From</th><th scope="col" class="packets-extra">To</th>
        <th scope="col" class="packets-number">Port</th><th scope="col">Protocol</th>
        <th scope="col" class="packets-number packets-extra">Size</th><th scope="col">Encrypted</th>
      </tr></thead>
      <tbody data-ref="rows"></tbody>
    </table>
    <div class="packets-detail">
      <div data-ref="empty">
        <p class="packets-title">Pick a packet to read it</p>
        <p>Choose a row, or a mark in the lanes.</p>
        <dl class="packets-key">
          <div><dt>HTTPS</dt><dd>Solid: encrypted</dd></div>
          <div><dt>HTTP</dt><dd>Hollow: readable</dd></div>
          <div><dt>DNS</dt><dd>Question, then answer</dd></div>
          <div><dt>TCP</dt><dd>Higher mark, higher port</dd></div>
          <div><dt>UDP</dt><dd>Dashed: mostly video</dd></div>
          <div><dt>ICMP</dt><dd>Crosses: pings</dd></div>
        </dl>
      </div>
      <div data-ref="detail" class="is-away">
        <p class="packets-title" data-ref="title"></p>
        <dl>
          <div><dt>From</dt><dd data-ref="from"></dd></div>
          <div><dt>To</dt><dd data-ref="to"></dd></div>
          <div><dt>Encrypted</dt><dd data-ref="encrypted"></dd></div>
          <div><dt>Inside</dt><dd data-ref="inside"></dd></div>
        </dl>
      </div>
    </div>
  </div>
  <p class="vh" aria-live="polite" data-ref="live"></p>
</div>`;

const number = (value) => value.toLocaleString("en-US");
const clock = (time) => `${Math.floor(time / 60)}:${(time % 60).toFixed(3).padStart(6, "0")}`;
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

export function mount(root, { reducedMotion }) {
  root.innerHTML = TEMPLATE;
  const ui = {};
  for (const el of root.querySelectorAll("[data-ref]")) ui[el.dataset.ref] = el;
  const live = root.querySelector(".packets-live");

  /* State */
  const traffic = createTraffic(Math.random() * 2 ** 32);
  const shown = new Set(PROTOCOLS);
  let now = 3 * WINDOW_SECONDS; // start with full lanes
  let packets = traffic.until(now);
  trim(packets, now);
  let sources = new Map();
  let alerts = [];
  let story = "intro";
  let onScreen = false;
  let paused = false;
  let selected = null;
  let holding = false; // the table stands still under a pointer or the keyboard focus

  /* Lanes: the labels are the protocol filter */
  const lanes = PROTOCOLS.map((protocol) => {
    const label = document.createElement("label");
    label.className = "packets-lane";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = true;
    const name = document.createElement("span");
    name.textContent = protocol;
    const count = document.createElement("span");
    count.className = "packets-count";
    label.append(box, name, count);
    ui.lanes.append(label);
    box.addEventListener("change", () => {
      if (box.checked) shown.add(protocol);
      else shown.delete(protocol);
      if (selected && !shown.has(selected.protocol)) select(null);
      drawTable();
      paint();
    });
    return { protocol, count };
  });

  /* Table: a fixed set of rows whose text changes */
  const rows = Array.from({ length: ROWS }, () => {
    const tr = document.createElement("tr");
    const button = document.createElement("button");
    button.type = "button";
    button.innerHTML = '<span class="vh">Read packet from </span><span></span>';
    const cells = ["packets-time", "", "packets-extra", "packets-number", "", "packets-number packets-extra", ""].map((name) => {
      const td = document.createElement("td");
      if (name) td.className = name;
      tr.append(td);
      return td;
    });
    cells[0].append(button);
    cells[0] = button.lastChild;
    ui.rows.append(tr);
    return { tr, button, cells, packet: null };
  });

  function drawTable() {
    const list = [];
    let from = packets.length - 1;
    // A packet picked in the lanes may be far down, so start the table a little above it
    if (selected && !rows.some((row) => row.packet === selected)) {
      from = packets.indexOf(selected);
      for (let newer = 0; newer < 2 && from < packets.length - 1;) if (shown.has(packets[++from].protocol)) newer++;
    } else if (selected) {
      from = packets.indexOf(rows.find((row) => row.packet)?.packet);
    }
    for (let i = from; i >= 0 && list.length < ROWS; i--) if (shown.has(packets[i].protocol)) list.push(packets[i]);

    rows.forEach((row, i) => {
      const p = list[i] ?? null;
      row.packet = p;
      row.button.hidden = !p;
      row.tr.classList.toggle("is-picked", !!p && p === selected);
      row.button.setAttribute("aria-pressed", !!p && p === selected);
      const text = p
        ? [clock(p.time), p.source, p.target, p.dstPort ? String(p.dstPort) : "none", p.protocol, number(p.size), p.encrypted ? "Yes" : "No"]
        : ["", "", "", "", "", "", ""];
      text.forEach((value, column) => setText(row.cells[column], value));
    });
  }
  function drawCaption() {
    setText(ui.caption, holding || paused ? "Newest packets, on hold" : "Newest packets");
  }

  function select(packet) {
    selected = packet;
    if (packet) paused = true;
    drawTable();
    ui.empty.classList.toggle("is-away", !!packet);
    ui.detail.classList.toggle("is-away", !packet);
    if (packet) {
      const p = packet;
      const port = (value) => {
        const service = serviceName(value);
        return value ? `, port ${value}${service && ` (${service})`}` : "";
      };
      const shell = p.dstPort === 22 || p.srcPort === 22;
      ui.title.textContent = `${p.protocol} packet, ${number(p.size)} bytes${p.flag && `, ${p.flag}`}`;
      ui.from.textContent = p.source + port(p.srcPort);
      ui.to.textContent = p.target + port(p.dstPort);
      ui.encrypted.textContent = p.encrypted ? "Yes. The check goes by port 443."
        : shell && !p.flag ? "Marked no. The check only knows port 443, so it misses remote shells."
        : "No. The check goes by port 443.";
      ui.inside.textContent = contents(p);
      ui.live.textContent = `Paused on a ${ui.title.textContent}, from ${p.source} to ${p.target}.`;
    }
    update();
  }

  /* The two gauges */
  const cells = Array.from({ length: PORT_CELLS }, (_, i) => {
    const cell = document.createElement("span");
    cell.style.gridArea = `${[4, 3, 1][Math.floor(i / 10)]} / ${(i % 10) + 1}`; // fills from the bottom up
    ui.ports.append(cell);
    return cell;
  });
  let slots = [];
  let portsFrom = null;
  let sentFrom = null;
  let sentCount = -1;

  /* The leader keeps its place until someone passes it */
  function leader(current, value) {
    let best = sources.has(current) ? current : null;
    for (const [source, entry] of sources) if (best === null || value(entry) > value(sources.get(best))) best = source;
    return best;
  }
  function drawGauges() {
    const nextFrom = leader(portsFrom, (entry) => entry.ports.size);
    const ports = sources.get(nextFrom)?.ports ?? new Set();
    if (nextFrom !== portsFrom) slots = [];
    portsFrom = nextFrom;
    // A port that drops out is replaced by the last one, so the filled cells stay together
    for (let i = slots.length - 1; i >= 0; i--) {
      if (ports.has(slots[i])) continue;
      const last = slots.pop();
      if (i < slots.length) slots[i] = last;
    }
    for (const port of ports) if (slots.length < PORT_CELLS && !slots.includes(port)) slots.push(port);
    cells.forEach((cell, i) => {
      const filled = i < slots.length;
      if (cell.classList.contains("is-on") !== filled) cell.classList.toggle("is-on", filled);
      setText(cell, filled ? (slots[i] ? String(slots[i]) : "ping") : "");
    });
    setText(ui.portsFrom, portsFrom ?? "nobody yet");
    setText(ui.portsCount, String(ports.size));

    sentFrom = leader(sentFrom, (entry) => entry.count);
    const count = sources.get(sentFrom)?.count ?? 0;
    setText(ui.sentFrom, sentFrom ?? "nobody yet");
    setText(ui.sentCount, number(count));
    if (count !== sentCount) {
      sentCount = count;
      paintDots();
    }
  }

  /* Rules and headline */
  function analyse() {
    sources = tally(packets);
    const before = alerts;
    const isNew = (alert) => !before.some((old) => old.type === alert.type);
    // Newest warning first
    alerts = runSecurityAnalysis(packets, sources);
    alerts.sort((a, b) => isNew(b) - isNew(a)
      || before.findIndex((old) => old.type === a.type) - before.findIndex((old) => old.type === b.type));

    if (alerts.some(isNew)) ui.live.textContent = `Warning. ${alertText(alerts[0])}. ${CAUGHT[alerts[0].type]}`;
    if (alerts.length) story = alerts[0].type;
    else if (before.length) {
      story = "over";
      ui.live.textContent = "The warning is over.";
    }
    drawNews();
  }
  let newsKey = "";
  function drawNews() {
    const [first, second] = alerts;
    let [headline, why] = NEWS[story] ?? [];
    let key = story;
    if (first) {
      headline = alertText(first);
      why = second ? `Two rules fired. ${alertText(second)}.` : CAUGHT[first.type];
      key = `alarm ${first.type}`;
    } else if (traffic.attacking("scan") || traffic.attacking("flood")) {
      key = traffic.attacking("scan") ? "scan" : "flood";
      [headline, why] = NEWS[key];
    }
    setText(ui.headline, headline);
    setText(ui.why, why);
    live.classList.toggle("is-alarm", !!first);
    if (key !== newsKey && newsKey && !reducedMotion.matches) {
      ui.headline.animate({ translate: ["0 0.35em", "0 0"], opacity: [0, 1] }, { duration: 200, easing: "ease-out" });
    }
    newsKey = key;
  }

  /* Canvas */
  const paper = ui.paper.getContext("2d");
  const dots = ui.dots.getContext("2d");
  let ink = {};
  let unit = 1;
  const EDGE = 8; // room for a whole mark at the right edge

  function readInk() {
    const style = getComputedStyle(root);
    for (const name of ["fg", "bg", "soft", "line"]) ink[name] = style.getPropertyValue(`--${name}`).trim();
  }
  function fit(canvas) {
    const width = Math.round(canvas.clientWidth * unit);
    const height = Math.round(canvas.clientHeight * unit);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }
  /* Positions are whole device pixels measured from time zero, so marks stay sharp and keep their distance */
  const perSecond = () => (ui.paper.width - EDGE * unit) / WINDOW_SECONDS;
  const xOf = (time) => ui.paper.width - EDGE * unit + Math.round(time * perSecond()) - Math.round(now * perSecond());

  const small = () => (ui.paper.clientWidth < 420 ? 0.7 : 1); // narrower marks on phones
  const px = (value) => Math.max(1, Math.round(value * unit));
  const block = (x, y, width, height) => paper.fillRect(Math.round(x - width / 2), Math.round(y - height / 2), width, Math.round(height));
  const heightOf = (p, lane) => lane * (0.16 + 0.62 * Math.sqrt(p.size / 1460));
  /* Low ports at the bottom of the lane, high ports at the top. A scan climbs. */
  const portHeight = (port) => (Math.log(Math.max(port, 21)) - Math.log(21)) / (Math.log(65535) - Math.log(21));

  const marks = {
    HTTPS(p, x, y, lane, grow) { // solid: sealed
      block(x, y, px(3), Math.min(lane, heightOf(p, lane) * grow));
    },
    HTTP(p, x, y, lane, grow, color) { // hollow: anyone can read it
      const height = Math.min(lane, heightOf(p, lane) * grow);
      const across = px(7 * small());
      block(x, y, across, height);
      paper.fillStyle = ink.bg;
      block(x, y, across - 2 * px(1.5), height - 2 * px(1.5));
      paper.fillStyle = color;
    },
    DNS(p, x, y, lane, grow, color) { // question above, answer below
      const answer = p.srcPort === 53;
      const middle = y + (answer ? 1 : -1) * lane * 0.17;
      const diamond = (r) => {
        paper.beginPath();
        paper.moveTo(x, middle - r);
        paper.lineTo(x + r, middle);
        paper.lineTo(x, middle + r);
        paper.lineTo(x - r, middle);
        paper.fill();
      };
      diamond(5 * unit * grow * small());
      if (!answer) return;
      paper.fillStyle = ink.bg;
      diamond(2.8 * unit * grow * small());
      paper.fillStyle = color;
    },
    TCP(p, x, y, lane, grow) { // height shows the port
      const height = lane * 0.24;
      block(x, y + (0.5 - portHeight(p.dstPort)) * (lane * 0.92 - height), px(p.flag ? 4 : 2), height * grow);
    },
    UDP(p, x, y, lane, grow) { // cut into dashes afterwards
      block(x, y, px(2), Math.min(lane, heightOf(p, lane) * grow));
    },
    ICMP(p, x, y, lane, grow, color) {
      const r = 4.5 * unit * grow * small();
      paper.strokeStyle = color;
      paper.lineWidth = 1.75 * unit;
      paper.beginPath();
      paper.moveTo(x - r, y - r);
      paper.lineTo(x + r, y + r);
      paper.moveTo(x + r, y - r);
      paper.lineTo(x - r, y + r);
      paper.stroke();
    },
  };

  function paint() {
    const { width, height } = ui.paper;
    if (!width) return;
    const lane = height / PROTOCOLS.length;
    const culprits = new Set(alerts.map((alert) => alert.source));
    paper.fillStyle = ink.bg;
    paper.fillRect(0, 0, width, height);

    // One line a second, moving with the marks
    paper.fillStyle = ink.line;
    for (let second = Math.ceil(now - WINDOW_SECONDS); second <= now; second++) paper.fillRect(xOf(second), 0, px(1), height);

    PROTOCOLS.forEach((protocol, i) => {
      const middle = Math.round((i + 0.5) * lane);
      if (shown.has(protocol)) {
        paper.fillStyle = ink.line;
        paper.fillRect(0, middle, width, px(1));
        // Everyone else first, so a culprit is never covered
        for (const guilty of culprits.size ? [false, true] : [false]) {
          const color = culprits.size && !guilty ? ink.soft : ink.fg;
          paper.fillStyle = color;
          for (const p of packets) {
            if (p.protocol !== protocol || culprits.has(p.source) !== guilty) continue;
            const age = now - p.time;
            const grow = age < 0.2 && !reducedMotion.matches ? 1 + 4 * (0.2 - age) : 1;
            marks[protocol](p, xOf(p.time), middle, lane, grow, color);
          }
        }
        if (protocol === "UDP") {
          paper.fillStyle = ink.bg;
          const dash = px(2);
          for (let y = Math.round(i * lane) + dash; y < (i + 1) * lane; y += 2 * dash) paper.fillRect(0, y, width, dash);
        }
      }
      if (i) {
        paper.fillStyle = ink.line;
        paper.fillRect(0, Math.round(i * lane), width, px(1));
      }
    });

    if (selected) {
      const x = xOf(selected.time);
      const top = Math.round(PROTOCOLS.indexOf(selected.protocol) * lane);
      paper.fillStyle = ink.fg;
      paper.fillRect(x, 0, px(1), top + px(2));
      paper.fillRect(x, top + Math.round(lane) - px(2), px(1), height);
      paper.strokeStyle = ink.fg;
      paper.lineWidth = px(2);
      paper.strokeRect(x - px(9), top + px(3), px(18), Math.round(lane) - px(5));
    }
  }

  function paintDots() {
    const { width, height } = ui.dots;
    if (!width) return;
    const limitTop = ui.dotsLimit.offsetTop * unit;
    const limitHeight = ui.dotsLimit.offsetHeight * unit;
    const pitchX = width / DOTS_ACROSS;
    const rowsBelow = LIMITS.packets / DOTS_ACROSS;
    const rowsAbove = DOTS / DOTS_ACROSS - rowsBelow;
    const pitchY = (height - limitTop - limitHeight) / rowsBelow;
    const dotWidth = Math.max(1, Math.floor(pitchX - unit * 1.5));
    const dotHeight = Math.max(1, Math.floor(pitchY - unit));
    dots.clearRect(0, 0, width, height);
    for (let i = 0; i < DOTS; i++) {
      const row = Math.floor(i / DOTS_ACROSS);
      const bottom = row < rowsBelow ? height - row * pitchY : limitTop - (row - rowsBelow) * (limitTop / rowsAbove);
      const x = Math.round((i % DOTS_ACROSS) * pitchX);
      if (i < sentCount) {
        dots.fillStyle = ink.fg;
        dots.fillRect(x, Math.round(bottom) - dotHeight, dotWidth, dotHeight);
      } else {
        dots.fillStyle = ink.line;
        dots.fillRect(x, Math.round(bottom) - px(1), dotWidth, px(1));
      }
    }
  }

  /* Clock */
  let frameId = 0;
  let last = 0;
  let slowDue = 0;
  let tableDue = 0;

  function advance(seconds) {
    now += seconds;
    const due = traffic.until(now);
    for (const packet of due) packets.push(packet);
    if (trim(packets, now) || due.length) analyse();
  }
  function drawCounts() {
    const counts = {};
    for (const { protocol } of packets) counts[protocol] = (counts[protocol] ?? 0) + 1;
    for (const { protocol, count } of lanes) setText(count, number(counts[protocol] ?? 0));
  }
  function drawButtons() {
    for (const [type, idle, busy] of [["scan", "Start a port scan", "Scanning…"], ["flood", "Flood it", "Flooding…"]]) {
      const active = traffic.attacking(type);
      setText(ui[type], active ? busy : idle);
      ui[type].setAttribute("aria-disabled", active);
    }
    setText(ui.pause, reducedMotion.matches ? "Step 1 second" : paused ? "Resume" : "Pause");
    setText(ui.edge, paused ? "paused" : "now");
  }
  function drawAll() {
    drawNews();
    drawGauges();
    drawCounts();
    drawTable();
    drawCaption();
    drawButtons();
    paint();
  }

  function frame(time) {
    frameId = requestAnimationFrame(frame);
    advance(Math.min((time - last) / 1000, 0.1));
    last = time;
    paint();
    const slow = time >= slowDue;
    // The gauges follow an attack packet by packet, and are calmer the rest of the time
    if (slow || traffic.attacking("scan") || traffic.attacking("flood") || alerts.length) drawGauges();
    if (slow) {
      slowDue = time + 250;
      drawCounts();
      drawButtons();
    }
    if (time >= tableDue && !holding) {
      tableDue = time + 500;
      drawTable();
    }
  }
  function update() {
    const run = onScreen && !paused && !reducedMotion.matches;
    if (run && !frameId) {
      last = performance.now();
      frameId = requestAnimationFrame(frame);
    } else if (!run && frameId) {
      cancelAnimationFrame(frameId);
      frameId = 0;
    }
    drawButtons();
    drawCaption();
    if (!run) paint();
  }
  /* Without motion, jump ahead and show the result */
  function jump(seconds) {
    for (let i = 0; i < seconds * 20; i++) advance(0.05);
    drawAll();
  }

  /* Controls */
  function attack(type) {
    if (traffic.attacking(type)) return;
    paused = false;
    if (selected) select(null);
    traffic.attack(type, now);
    if (reducedMotion.matches) jump(3.2);
    drawNews();
    update();
  }
  ui.scan.addEventListener("click", () => attack("scan"));
  ui.flood.addEventListener("click", () => attack("flood"));
  ui.pause.addEventListener("click", () => {
    if (reducedMotion.matches) {
      paused = false;
      if (selected) select(null);
      jump(1);
      return;
    }
    paused = !paused;
    if (!paused && selected) select(null);
    drawTable();
    update();
  });
  ui.clear.addEventListener("click", () => {
    traffic.stopAttacks();
    packets = [];
    sources = new Map();
    alerts = [];
    story = "intro";
    ui.live.textContent = "Cleared.";
    if (selected) select(null);
    drawAll();
  });

  ui.rows.addEventListener("click", (event) => {
    const row = rows.find(({ tr }) => tr.contains(event.target));
    if (row?.packet) select(row.packet === selected ? null : row.packet);
  });
  const hold = (value) => {
    holding = value;
    tableDue = performance.now() + 300; // a tap still lands on the row it was aimed at
    drawCaption();
  };
  ui.rows.addEventListener("pointerenter", () => hold(true));
  ui.rows.addEventListener("pointerleave", () => hold(ui.rows.contains(document.activeElement)));
  ui.rows.addEventListener("focusin", () => hold(true));
  ui.rows.addEventListener("focusout", (event) => {
    if (!ui.rows.contains(event.relatedTarget)) hold(ui.rows.matches(":hover"));
  });

  ui.paper.addEventListener("click", (event) => {
    const x = event.offsetX * unit;
    const protocol = PROTOCOLS[Math.floor(event.offsetY / ui.paper.clientHeight * PROTOCOLS.length)];
    let best = null;
    let distance = 16 * unit;
    for (const p of packets) {
      const away = Math.abs(xOf(p.time) - x);
      if (p.protocol === protocol && shown.has(protocol) && away < distance) [best, distance] = [p, away];
    }
    if (best) select(best === selected ? null : best);
  });

  /* Size and colour */
  new ResizeObserver(() => {
    unit = Math.min(devicePixelRatio || 1, 2);
    fit(ui.paper);
    fit(ui.dots);
    paint();
    paintDots();
  }).observe(live);
  function theme() {
    readInk();
    paint();
    paintDots();
  }
  reducedMotion.addEventListener?.("change", update);

  readInk();
  analyse();
  drawAll();

  return {
    pause() { onScreen = false; update(); },
    resume() { onScreen = true; update(); },
    theme,
  };
}
