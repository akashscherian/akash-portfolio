import { FIELD_WORDS, RULES, TABLES, audit, breakSomething, cleanData, name, startData, summarize, unreadableTimes, withChange } from "../logic/pharmaudit.js";

// Column widths are percentages
const VIEWS = {
  batch_records: {
    tab: "Batches", row: "batch", columns: [
      ["batch_id", "ID", 11], ["product_code", "Product", 13], ["operator_id", "Operator", 13],
      ["start_timestamp", "Started", 23], ["end_timestamp", "Ended", 23], ["status", "Status", 17]],
  },
  batch_parameters: {
    tab: "Measurements", row: "measurement", columns: [
      ["record_id", "ID", 8], ["batch_id", "Batch", 10], ["operator_id", "Operator", 11], ["parameter_name", "Type", 17],
      ["value", "Value", 9], ["unit", "Unit", 8], ["recorded_at", "Time", 21], ["status", "Status", 16]],
  },
  audit_logs: {
    tab: "Log", row: "log entry", columns: [
      ["log_id", "ID", 11], ["batch_id", "Batch", 14], ["operator_id", "Operator", 15],
      ["action", "What happened", 32], ["performed_at", "Time", 28]],
  },
};
const NAMES = Object.keys(VIEWS);
const STRIKE_MS = 360;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}
const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
// A word joiner after each hyphen keeps IDs like B-101 on one line
const unbroken = (text) => text.replace(/(\w-)(?=\w)/g, "$1\u2060");
const cellKey = (table, row, field) => `${table} ${row} ${field}`;

export function mount(root, { reducedMotion }) {
  let data = startData();
  let results = audit(data);
  let known = null; // finding keys from the last draw, to spot new ones
  let announced = 0; // number of problems last spoken
  let pending = null; // a break waiting for its strike to finish
  const cells = new Map();

  /* ---------- Build ---------- */

  const number = el("span", { className: "pharmaudit-number" });
  const noun = el("span", { className: "pharmaudit-noun" });
  const score = el("strong");
  const checks = el("span");
  const breakButton = el("button", { type: "button", className: "btn is-main", onclick: breakIt }, "Break something");
  const fixButton = el("button", { type: "button", className: "btn", onclick: fixAll }, "Fix everything");

  const tabs = NAMES.map((table, i) => {
    const badge = el("span", { className: "pharmaudit-badge" });
    const tab = el("button", { type: "button", role: "tab", id: `pharmaudit-tab-${i}`, "aria-controls": `pharmaudit-panel-${i}`, onclick: () => show(table) }, VIEWS[table].tab, badge);
    return { table, tab, badge, panel: buildPanel(table, i) };
  });
  const tablist = el("div", { className: "pharmaudit-tabs", role: "tablist", "aria-label": "Tables" }, ...tabs.map((t) => t.tab));
  tablist.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = tabs.at((tabs.findIndex((t) => t.tab === e.target) + step) % tabs.length);
    show(next.table);
    next.tab.focus();
  });

  const message = el("p", { className: "pharmaudit-message", role: "status" },
    "Two mistakes are already in here. Click any cell to change it, or break something yourself.");
  const problems = el("ul", { className: "pharmaudit-list" });
  const passing = el("h4", { className: "pharmaudit-head" });
  const rules = RULES.map((rule) => {
    const state = el("span", { className: "pharmaudit-state" });
    return { state, row: el("li", {}, el("span", {}, rule.plain), state) };
  });

  root.replaceChildren(el("div", { className: "pharmaudit" }, el("div", { className: "pharmaudit-layout" },
    el("div", { className: "pharmaudit-top" },
      el("p", { className: "pharmaudit-count" }, number, noun),
      el("p", { className: "pharmaudit-score" }, score, checks),
      el("div", { className: "pharmaudit-actions" }, breakButton, fixButton)),
    el("div", { className: "pharmaudit-tables" },
      tablist,
      el("div", { className: "pharmaudit-panels" }, ...tabs.map((t) => t.panel)),
      message),
    el("div", { className: "pharmaudit-problems" },
      el("h4", { className: "pharmaudit-head" }, "What’s wrong and how to fix it"),
      problems),
    el("div", { className: "pharmaudit-rules" }, passing, el("ul", {}, ...rules.map((r) => r.row))))));

  function buildPanel(table, i) {
    const { row: rowName, tab, columns } = VIEWS[table];
    const body = data[table].map((_, row) => el("tr", {}, ...columns.map(([field, label], c) => {
      const input = el("input", {
        type: "text", spellcheck: false, autocomplete: "off", autocapitalize: "off", maxLength: 40, placeholder: "blank",
        "aria-label": `${label}, ${rowName} ${row + 1}`,
      });
      input.addEventListener("input", () => edit(table, row, field, input.value));
      input.addEventListener("change", announceEdit);
      const cell = c ? el("td", {}, input) : el("th", { scope: "row" }, input);
      cells.set(cellKey(table, row, field), { cell, input });
      return cell;
    })));
    return el("div", { className: "pharmaudit-panel", role: "tabpanel", id: `pharmaudit-panel-${i}`, "aria-labelledby": `pharmaudit-tab-${i}` },
      el("table", {},
        el("caption", { className: "vh" }, `${tab}. Every cell can be edited.`),
        el("colgroup", {}, ...columns.map(([, , width]) => el("col", { style: `width: ${width}%` }))),
        el("thead", {}, el("tr", {}, ...columns.map(([, label]) => el("th", { scope: "col" }, label)))),
        el("tbody", {}, ...body)));
  }

  /* ---------- Draw ---------- */

  function draw() {
    results = audit(data);
    const { findings, checked, passed, score: percent } = summarize(results);
    const skipped = unreadableTimes(data);

    if (known && number.textContent !== String(findings.length) && !reducedMotion.matches) {
      number.animate([{ transform: "translateY(-0.14em)" }, { transform: "none" }], { duration: 220, easing: "ease-out" });
    }
    number.textContent = findings.length;
    noun.textContent = findings.length === 1 ? "problem" : "problems";
    score.textContent = `Quality score ${percent}%`;
    checks.textContent = `${passed} of ${checked} checks passed`;

    for (const { table, badge } of tabs) {
      const n = findings.filter((f) => f.table === table).length;
      badge.replaceChildren(el("span", { className: "vh" }, ", "), String(n), el("span", { className: "vh" }, n === 1 ? " problem" : " problems"));
      badge.classList.toggle("is-empty", !n);
    }

    passing.textContent = `${results.filter((r) => !r.findings.length).length} of ${RULES.length} rules pass`;
    results.forEach((result, i) => {
      const n = result.findings.length;
      rules[i].row.classList.toggle("is-failing", n > 0);
      rules[i].state.textContent = n ? count(n, "problem") : "pass";
    });

    // Findings, and which cells they belong to
    const notes = new Map();
    const keys = new Set();
    const items = [...findings, ...skipped].map((finding, i) => {
      const { rule, table, row, fields, what, fix } = finding;
      const id = `pharmaudit-finding-${i}`;
      for (const field of fields) {
        const key = cellKey(table, row, field);
        notes.set(key, [...(notes.get(key) ?? []), { id, bad: Boolean(rule) }]);
      }
      const key = [rule?.id ?? "skipped", table, row, fields[0], finding.batch].join(" ");
      keys.add(key);
      const severity = rule?.severity ?? "skipped";
      return el("li", { className: known && !known.has(key) ? "is-new" : "" },
        el("button", { type: "button", onclick: () => jump(finding) },
          el("span", { className: `pharmaudit-severity is-${severity}` }, severity[0].toUpperCase() + severity.slice(1)),
          el("span", { className: "pharmaudit-what", id }, unbroken(what)),
          el("span", { className: "pharmaudit-fix" }, fix)));
    });
    known = keys;
    if (!findings.length) items.unshift(el("li", { className: "pharmaudit-none" }, skipped.length ? "All 14 rules pass, but they skipped something." : "Nothing is wrong. All 14 rules pass."));
    problems.replaceChildren(...items);

    for (const [key, { cell, input }] of cells) {
      const [table, row, field] = key.split(" ");
      const value = data[table][row][field];
      if (input.value !== value) input.value = value;
      const linked = notes.get(key) ?? [];
      const bad = linked.some((n) => n.bad);
      cell.classList.toggle("is-bad", bad);
      cell.classList.toggle("is-skipped", linked.length > 0 && !bad);
      if (bad) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
      if (linked.length) input.setAttribute("aria-describedby", linked.map((n) => n.id).join(" "));
      else input.removeAttribute("aria-describedby");
    }
    return findings.length;
  }

  function show(table) {
    for (const t of tabs) {
      const on = t.table === table;
      t.tab.setAttribute("aria-selected", on);
      t.tab.tabIndex = on ? 0 : -1;
      t.panel.classList.toggle("is-shown", on);
    }
  }

  // Scrolls the table sideways, never the page
  function revealAcross(cell) {
    const panel = cell.closest(".pharmaudit-panel");
    const pinned = cell.parentElement.firstElementChild.offsetWidth;
    if (!cell.previousElementSibling) panel.scrollLeft = 0;
    else if (cell.offsetLeft - pinned < panel.scrollLeft || cell.offsetLeft + cell.offsetWidth > panel.scrollLeft + panel.clientWidth) {
      panel.scrollLeft = cell.offsetLeft - pinned - 24;
    }
  }

  /* ---------- Actions ---------- */

  function say(text) {
    message.textContent = unbroken(text);
    announced = summarize(results).findings.length;
  }

  function settle() {
    if (!pending) return;
    const { finish, timer } = pending;
    clearTimeout(timer);
    pending = null;
    finish();
  }

  function edit(table, row, field, to) {
    settle();
    data = withChange(data, { table, row, field, to });
    draw();
  }

  function announceEdit() {
    const n = summarize(results).findings.length;
    if (!n) say("All 14 rules pass.");
    else if (n < announced) say(`Fixed. ${count(n, "problem")} left.`);
    else if (n > announced) say(`The rules caught that. ${count(n, "problem")} now.`);
    else say(`Still ${count(n, "problem")}.`);
  }

  function breakIt() {
    settle();
    const change = breakSomething(data);
    if (!change) {
      say("There is nothing left to break. Fix everything and start again.");
      return;
    }
    const { table, row, field, from, to } = change;
    const { cell } = cells.get(cellKey(table, row, field));
    const finish = () => {
      cell.classList.remove("is-struck");
      const before = results;
      const cellName = field === TABLES[table].key ? `${TABLES[table].noun} ID` : `${name(data, table, row)}: ${FIELD_WORDS[field]}`;
      data = withChange(data, change);
      draw();
      const extra = results.map((r, i) => r.findings.length - before[i].findings.length).filter((n) => n > 0);
      const total = extra.reduce((a, b) => a + b, 0);
      const caught = extra.length === 1 ? "One rule caught it" : `${extra.length} rules caught it`;
      say(`${cellName} ${from} ${to ? `became ${to}` : "was erased"}. ${caught}${total > 1 ? `, with ${total} new problems` : ""}.`);
      const first = problems.querySelector(".is-new");
      if (first) problems.scrollTop = first.offsetTop;
    };
    show(table);
    revealAcross(cell);
    if (reducedMotion.matches) {
      finish();
      return;
    }
    cell.style.setProperty("--chars", from.length);
    cell.classList.add("is-struck");
    pending = { finish, timer: setTimeout(settle, STRIKE_MS) };
  }

  function fixAll() {
    settle();
    data = cleanData();
    draw();
    say("Everything is clean again. All 14 rules pass.");
  }

  function jump({ table, row, fields }) {
    settle();
    const { cell, input } = cells.get(cellKey(table, row, fields[0]));
    show(table);
    revealAcross(cell);
    input.focus({ preventScroll: true });
    input.select();
    cell.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  announced = draw();
  show("batch_parameters");
  return { pause: settle };
}
