/* PharmAudit's 14 rules, ported from config/validation_rules.yaml and src/rule_engine.py.
   Data is { batch_records, batch_parameters, audit_logs }, each a list of rows, each cell the text as typed. */

export const TABLES = {
  batch_records: { noun: "Batch", key: "batch_id" },
  batch_parameters: { noun: "Measurement", key: "record_id" },
  audit_logs: { noun: "Log entry", key: "log_id" },
};

const TEMPERATURE = "TEMPERATURE";
const PH = "PH";

export const RULES = [
  { id: "RULE-001", check: "completeness", table: "batch_records", severity: "critical",
    fields: ["batch_id", "product_code", "operator_id", "start_timestamp", "end_timestamp", "status"],
    plain: "Batches have no blank cells" },
  { id: "RULE-002", check: "completeness", table: "batch_parameters", severity: "critical",
    fields: ["record_id", "batch_id", "operator_id", "parameter_name", "value", "unit", "recorded_at", "status"],
    plain: "Measurements have no blank cells" },
  { id: "RULE-003", check: "completeness", table: "audit_logs", severity: "critical",
    fields: ["log_id", "batch_id", "operator_id", "action", "performed_at"],
    plain: "Log entries have no blank cells" },
  { id: "RULE-004", check: "uniqueness", table: "batch_records", severity: "critical", field: "batch_id",
    plain: "Each batch ID is used once" },
  { id: "RULE-005", check: "uniqueness", table: "batch_parameters", severity: "critical", field: "record_id",
    plain: "Each measurement ID is used once" },
  { id: "RULE-006", check: "uniqueness", table: "audit_logs", severity: "critical", field: "log_id",
    plain: "Each log ID is used once" },
  { id: "RULE-007", check: "referential_integrity", table: "batch_parameters", severity: "critical", field: "batch_id",
    plain: "Measurements belong to a real batch" },
  { id: "RULE-008", check: "referential_integrity", table: "audit_logs", severity: "major", field: "batch_id",
    plain: "Log entries belong to a real batch" },
  { id: "RULE-009", check: "timestamp_sequence", table: "batch_records", severity: "critical",
    start: "start_timestamp", end: "end_timestamp",
    plain: "Batches end after they start" },
  { id: "RULE-010", check: "timestamp_within_batch", table: "batch_parameters", severity: "major", field: "recorded_at",
    start: "start_timestamp", end: "end_timestamp",
    plain: "Measurements fall within their batch" },
  { id: "RULE-011", check: "value_in_set", table: "batch_records", severity: "major", field: "status",
    allowed: ["IN_PROGRESS", "COMPLETED", "FAILED", "QUARANTINED", "RELEASED"],
    plain: "Batch status is an allowed word" },
  { id: "RULE-012", check: "value_in_set", table: "batch_parameters", severity: "major", field: "status",
    allowed: ["PASS", "FAIL", "PENDING", "REVIEWED"],
    plain: "Measurement status is an allowed word" },
  { id: "RULE-013", check: "numeric_range", table: "batch_parameters", severity: "major", field: "value",
    only: TEMPERATURE, min: -80, max: 250,
    plain: "Temperature is from -80 to 250\u00a0°C" },
  { id: "RULE-014", check: "numeric_range", table: "batch_parameters", severity: "minor", field: "value",
    only: PH, min: 0, max: 14,
    plain: "pH is from 0 to 14" },
];

/* ---------- Reading cells the way the original loads a CSV ---------- */

// pandas reads these as "no value"
const NO_VALUE = new Set(["", "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND", "1.#QNAN",
  "<NA>", "N/A", "NA", "NULL", "NaN", "None", "n/a", "nan", "null"]);
const NUMBER = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;

function read(field, text) {
  if (NO_VALUE.has(text)) return null;
  if (field !== "value") return text;
  return NUMBER.test(text) ? Number(text) : null; // text in the number column becomes a missing number
}

export function load(data) {
  return Object.fromEntries(Object.entries(data).map(([table, rows]) => [
    table,
    rows.map((row) => Object.fromEntries(Object.entries(row).map(([field, text]) => [field, read(field, text)]))),
  ]));
}

/* Python 3.12's datetime.fromisoformat, without ISO week dates. null means it can't be read. */
const DATE_TIME = /^(\d{4})(-?)(\d\d)\2(\d\d)(?:[^](.+?)(Z|[+-].+)?)?$/u;
const CLOCK = /^(\d\d)(?:(:?)(\d\d)(?:\2(\d\d))?)?(?:[.,](\d+))?$/;

function clock(text) {
  const m = CLOCK.exec(text);
  if (!m) return null;
  const [hour, minute, second] = [m[1], m[3] ?? 0, m[4] ?? 0].map(Number);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const micros = Number((m[5] ?? "").slice(0, 6).padEnd(6, "0"));
  return BigInt((hour * 60 + minute) * 60 + second) * 1000000n + BigInt(micros);
}

export function parseTime(text) {
  const m = DATE_TIME.exec(text ?? "");
  if (!m) return null;
  const [year, month, day] = [m[1], m[3], m[4]].map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (year < 1 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const time = m[5] ? clock(m[5]) : 0n;
  if (time === null) return null;
  let offset = 0n;
  if (m[6] && m[6] !== "Z") {
    offset = clock(m[6].slice(1));
    if (offset === null) return null;
    if (m[6][0] === "-") offset = -offset;
  }
  return { at: BigInt(date.getTime()) * 1000n + time - offset, zoned: Boolean(m[6]) };
}

// Python refuses to compare a time that has a zone with one that has none, and the rule skips the row
const comparable = (a, b) => Boolean(a && b) && a.zoned === b.zoned;

/* ---------- The seven kinds of check ---------- */

const isBlank = (value) => value === null || (typeof value === "string" && value.trim() === "");

const CHECKS = {
  completeness(rule, rows) {
    const findings = rows.flatMap((row, i) =>
      rule.fields.filter((field) => isBlank(row[field])).map((field) => ({ row: i, fields: [field] })));
    return { checked: rows.length * rule.fields.length, findings };
  },

  uniqueness({ field }, rows) {
    // Every copy is reported. Rows with no value count as copies of each other, as in SQL's GROUP BY.
    const findings = [...rows.keys()].flatMap((i) => {
      const others = [...rows.keys()].filter((j) => j !== i && rows[j][field] === rows[i][field]);
      return others.length ? [{ row: i, fields: [field], others }] : [];
    });
    return { checked: rows.length, findings };
  },

  referential_integrity({ field }, rows, data) {
    const known = new Set(data.batch_records.map((batch) => batch.batch_id));
    const findings = [...rows.keys()]
      .filter((i) => rows[i][field] !== null && !known.has(rows[i][field]))
      .map((i) => ({ row: i, fields: [field] }));
    return { checked: rows.length, findings };
  },

  timestamp_sequence({ start, end }, rows) {
    let checked = 0;
    const findings = [];
    rows.forEach((row, i) => {
      if (row[start] === null || row[end] === null) return;
      checked++;
      const [from, to] = [parseTime(row[start]), parseTime(row[end])];
      // A time that can't be read is skipped but still counts as checked
      if (comparable(from, to) && to.at <= from.at) findings.push({ row: i, fields: [end, start], same: to.at === from.at });
    });
    return { checked, findings };
  },

  timestamp_within_batch({ field, start, end }, rows, data) {
    let checked = 0;
    const findings = [];
    rows.forEach((row, i) => {
      if (row.batch_id === null || row[field] === null) return;
      // With a duplicated batch ID, a measurement is compared with every batch that has it
      data.batch_records.forEach((batch, b) => {
        if (batch.batch_id !== row.batch_id || batch[start] === null || batch[end] === null) return;
        checked++;
        const [at, from, to] = [row[field], batch[start], batch[end]].map(parseTime);
        if (!to || !comparable(from, at)) return;
        if (at.at < from.at || (comparable(at, to) && at.at > to.at)) findings.push({ row: i, fields: [field], batch: b });
      });
    });
    return { checked, findings };
  },

  value_in_set({ field, allowed }, rows) {
    const filled = [...rows.keys()].filter((i) => rows[i][field] !== null);
    return {
      checked: filled.length,
      findings: filled.filter((i) => !allowed.includes(rows[i][field])).map((i) => ({ row: i, fields: [field] })),
    };
  },

  numeric_range({ field, only, min, max }, rows) {
    const measured = [...rows.keys()].filter((i) => rows[i].parameter_name === only && rows[i][field] !== null);
    return {
      checked: measured.length,
      findings: measured.filter((i) => rows[i][field] < min || rows[i][field] > max).map((i) => ({ row: i, fields: [field] })),
    };
  },
};

/* Runs all rules. Each finding gets its rule, table and a plain explanation. */
export function audit(data) {
  const loaded = load(data);
  return RULES.map((rule) => {
    const { checked, findings } = CHECKS[rule.check](rule, loaded[rule.table], loaded);
    return {
      rule,
      checked,
      findings: findings.map((finding) => {
        const full = { rule, table: rule.table, ...finding };
        return { ...full, ...EXPLAIN[rule.check](full, data) };
      }),
    };
  });
}

const RANK = { critical: 3, major: 2, minor: 1 };

/* The report's totals, order and score: int(100 * passed / max(checked, 1)) */
export function summarize(results) {
  const findings = results.flatMap((r) => r.findings)
    .sort((a, b) => RANK[b.rule.severity] - RANK[a.rule.severity] || a.rule.id.localeCompare(b.rule.id));
  const checked = results.reduce((sum, r) => sum + r.checked, 0);
  const passed = checked - findings.length;
  return { findings, checked, passed, score: Math.trunc((100 * passed) / Math.max(checked, 1)) };
}

/* Times the rules silently skip, because the original does. The page points them out. */
export function unreadableTimes(data) {
  const loaded = load(data);
  return [["batch_records", "start_timestamp"], ["batch_records", "end_timestamp"], ["batch_parameters", "recorded_at"]]
    .flatMap(([table, field]) => loaded[table].flatMap((row, i) =>
      isBlank(row[field]) || parseTime(row[field]) ? [] : [{
        table, row: i, fields: [field],
        what: `${name(data, table, i)} has the time “${row[field]}”, which can’t be read as a date.`,
        fix: "The time rules skip it, and so does the original tool. Write it like 2026-03-02 08:00.",
      }]));
}

/* ---------- Plain explanations ---------- */

export const FIELD_WORDS = {
  batch_id: "batch ID", record_id: "ID", log_id: "ID", product_code: "product", operator_id: "operator",
  start_timestamp: "start time", end_timestamp: "end time", recorded_at: "time", performed_at: "time",
  parameter_name: "type", value: "value", unit: "unit", status: "status", action: "action",
};

export function name(data, table, row) {
  const { noun, key } = TABLES[table];
  const id = data[table][row][key].trim();
  return id ? `${noun} ${id}` : `${noun} in row ${row + 1}`;
}

const list = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

const EXPLAIN = {
  completeness({ table, row, fields: [field] }, data) {
    const text = data[table][row][field].trim();
    if (text && field === "value") {
      return {
        what: `${name(data, table, row)} has “${text}” as its value, which isn’t a number, so it counts as missing.`,
        fix: text.includes(",") ? "Use a point for decimals, like 22.5." : "Type the number from the original record.",
      };
    }
    const who = field === TABLES[table].key ? `${TABLES[table].noun} in row ${row + 1}` : name(data, table, row);
    return {
      what: `${who} has no ${FIELD_WORDS[field]}.`,
      fix: "Look it up in the original record and fill it in. Don’t guess.",
    };
  },
  uniqueness({ table, row, fields: [field], others }, data) {
    const { noun } = TABLES[table];
    const rows = `row${others.length > 1 ? "s" : ""} ${list(others.map((i) => i + 1))}`;
    const id = data[table][row][field].trim();
    return {
      what: id
        ? `${noun} ID ${id} in row ${row + 1} is also used in ${rows}.`
        : `${noun} in row ${row + 1} has no ID, and nor does ${rows}, so nobody can tell them apart.`,
      fix: "Find out which one is the original and give the other its own ID.",
    };
  },
  referential_integrity({ table, row, fields: [field] }, data) {
    return {
      what: `${name(data, table, row)} points to batch “${data[table][row][field]}”, which isn’t in the batch table.`,
      fix: "Correct the batch ID, or add the batch if it really exists.",
    };
  },
  timestamp_sequence({ table, row, same }, data) {
    const batch = data[table][row];
    return {
      what: same
        ? `${name(data, table, row)} starts and ends at the same moment, ${batch.end_timestamp}.`
        : `${name(data, table, row)} ends at ${batch.end_timestamp}, before it starts at ${batch.start_timestamp}.`,
      fix: "Check both times in the original record and correct the wrong one.",
    };
  },
  timestamp_within_batch({ table, row, batch }, data) {
    const { batch_id, start_timestamp, end_timestamp } = data.batch_records[batch];
    return {
      what: `${name(data, table, row)} is timed ${data[table][row].recorded_at}, but batch ${batch_id} runs from ${start_timestamp} to ${end_timestamp}.`,
      fix: "Correct the time, or move the measurement to the batch it belongs to.",
    };
  },
  value_in_set({ rule, table, row, fields: [field] }, data) {
    return {
      what: `${name(data, table, row)} has the status “${data[table][row][field]}”, which isn’t on the list.`,
      fix: `Use one of these, spelled exactly: ${[...rule.allowed].sort().join(", ")}.`,
    };
  },
  numeric_range({ rule, table, row, fields: [field] }, data) {
    const value = data[table][row][field].trim();
    return {
      what: rule.only === PH
        ? `${name(data, table, row)} has a pH of ${value}. The limits are 0 and 14.`
        : `${name(data, table, row)} has a temperature of ${value}. The limits are -80 and 250\u00a0°C.`,
      fix: "Check the instrument’s printout. If the number is real, someone has to investigate.",
    };
  },
};

/* ---------- Made-up data ---------- */

const rowsOf = (fields, lines) => lines.map((line) => Object.fromEntries(fields.map((field, i) => [field, line[i]])));

export function cleanData() {
  return {
    batch_records: rowsOf(["batch_id", "product_code", "operator_id", "start_timestamp", "end_timestamp", "status"], [
      ["B-101", "P-20", "OP-1", "2026-03-02 08:00", "2026-03-02 14:00", "RELEASED"],
      ["B-102", "P-20", "OP-2", "2026-03-03 08:00", "2026-03-03 15:30", "COMPLETED"],
      ["B-103", "P-35", "OP-1", "2026-03-04 07:30", "2026-03-04 13:00", "COMPLETED"],
    ]),
    batch_parameters: rowsOf(["record_id", "batch_id", "operator_id", "parameter_name", "value", "unit", "recorded_at", "status"], [
      ["M-1", "B-101", "OP-1", TEMPERATURE, "22.4", "°C", "2026-03-02 09:15", "PASS"],
      ["M-2", "B-101", "OP-1", PH, "7.1", "pH", "2026-03-02 10:40", "PASS"],
      ["M-3", "B-101", "OP-2", "PRESSURE", "1.02", "bar", "2026-03-02 12:05", "PASS"],
      ["M-4", "B-102", "OP-2", TEMPERATURE, "23.1", "°C", "2026-03-03 09:30", "PASS"],
      ["M-5", "B-102", "OP-2", PH, "6.9", "pH", "2026-03-03 11:10", "REVIEWED"],
      ["M-6", "B-103", "OP-1", TEMPERATURE, "21.8", "°C", "2026-03-04 08:20", "PASS"],
      ["M-7", "B-103", "OP-3", "HUMIDITY", "48", "%", "2026-03-04 10:45", "PENDING"],
    ]),
    audit_logs: rowsOf(["log_id", "batch_id", "operator_id", "action", "performed_at"], [
      ["L-1", "B-101", "OP-1", "Batch started", "2026-03-02 08:00"],
      ["L-2", "B-101", "OP-1", "Batch finished", "2026-03-02 14:00"],
      ["L-3", "B-102", "OP-2", "Batch started", "2026-03-03 08:00"],
      ["L-4", "B-103", "OP-1", "Review approved", "2026-03-04 16:20"],
    ]),
  };
}

/* What the visitor sees first: two mistakes already in the measurements */
export function startData() {
  const data = cleanData();
  data.batch_parameters[3].value = "900";
  data.batch_parameters[6].operator_id = "";
  return data;
}

/* ---------- Break something ---------- */

const shift = (time, hours) => {
  const parsed = parseTime(time);
  return parsed && new Date(Number(parsed.at / 1000n) + hours * 3600000).toISOString().slice(0, 16).replace("T", " ");
};
const each = (rows, make) => rows.flatMap((row, i) => make(row, i).map(([field, to]) => ({ row: i, field, to })));
const blanks = (fields) => (rows) => each(rows, () => fields.map((field) => [field, ""]));
const copies = (field) => (rows) => each(rows, (row) => rows.filter((r) => r !== row && r[field].trim()).map((r) => [field, r[field]]));
const words = (field, options) => (rows) => each(rows, () => options.map((to) => [field, to]));
const readings = (type, options) => (rows) => each(rows, (row) => (row.parameter_name === type ? options(row.value).map((to) => ["value", to]) : []));

const BREAKS = {
  "RULE-001": blanks(["product_code", "operator_id", "end_timestamp", "status"]),
  "RULE-002": blanks(["operator_id", "value", "unit", "recorded_at", "status"]),
  "RULE-003": blanks(["operator_id", "action", "performed_at"]),
  "RULE-004": copies("batch_id"),
  "RULE-005": copies("record_id"),
  "RULE-006": copies("log_id"),
  "RULE-007": words("batch_id", ["B-999", "B-110", "B-1010"]),
  "RULE-008": words("batch_id", ["B-999", "B-110", "B-1010"]),
  "RULE-009": (rows) => each(rows, (row) => [-2, -24].map((hours) => ["end_timestamp", shift(row.start_timestamp, hours)])),
  "RULE-010": (rows, data) => each(rows, (row) => {
    const batch = data.batch_records.find((b) => b.batch_id === row.batch_id);
    return batch ? [["recorded_at", shift(batch.start_timestamp, -3)], ["recorded_at", shift(batch.end_timestamp, 5)]] : [];
  }),
  "RULE-011": words("status", ["DONE", "released", "OK"]),
  "RULE-012": words("status", ["GOOD", "pass", "PASSED"]),
  "RULE-013": readings(TEMPERATURE, () => ["900", "2240", "-273"]),
  "RULE-014": readings(PH, (value) => ["15", value.replace(".", "")]), // 7.1 with the point lost is 71
};

export function withChange(data, { table, row, field, to }) {
  return { ...data, [table]: data[table].map((r, i) => (i === row ? { ...r, [field]: to } : r)) };
}

const at = (finding, row, field) => finding.row === row && finding.fields.includes(field);

/* Picks one realistic mistake that its rule is sure to catch: every candidate is tried on a copy first.
   Prefers rules that still pass and cells that are still fine. null when there is nothing left to break. */
export function breakSomething(data, random = Math.random) {
  const shuffle = (items) => items.map((item) => [random(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
  const before = audit(data);
  const isBad = (table, row, field) => before.some((r) => r.rule.table === table && r.findings.some((f) => at(f, row, field)));
  const passing = shuffle(before.filter((r) => !r.findings.length));
  const failing = shuffle(before.filter((r) => r.findings.length));

  for (const { rule } of [...passing, ...failing]) {
    const { table } = rule;
    for (const { row, field, to } of shuffle(BREAKS[rule.id](data[table], data))) {
      if (to === null || to === data[table][row][field] || isBad(table, row, field)) continue;
      const change = { rule: rule.id, table, row, field, from: data[table][row][field], to };
      const after = audit(withChange(data, change)).find((r) => r.rule === rule);
      if (after.findings.some((f) => at(f, row, field))) return change;
    }
  }
  return null;
}
