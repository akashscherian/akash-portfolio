import { test } from "node:test";
import assert from "node:assert/strict";
import { RULES, audit, breakSomething, cleanData, load, parseTime, startData, summarize, unreadableTimes, withChange } from "../js/logic/pharmaudit.js";

const change = (table, row, field, to) => withChange(cleanData(), { table, row, field, to });
const failing = (data, id) => audit(data).find((r) => r.rule.id === id).findings;
const summary = (data) => summarize(audit(data));

// One wrong cell per rule, and the cells its findings should point at
const ONE_MISTAKE = {
  "RULE-001": ["batch_records", 1, "operator_id", "", ["1 operator_id"]],
  "RULE-002": ["batch_parameters", 6, "unit", "", ["6 unit"]],
  "RULE-003": ["audit_logs", 0, "action", "", ["0 action"]],
  "RULE-004": ["batch_records", 2, "batch_id", "B-101", ["0 batch_id", "2 batch_id"]],
  "RULE-005": ["batch_parameters", 4, "record_id", "M-1", ["0 record_id", "4 record_id"]],
  "RULE-006": ["audit_logs", 3, "log_id", "L-2", ["1 log_id", "3 log_id"]],
  "RULE-007": ["batch_parameters", 3, "batch_id", "B-999", ["3 batch_id"]],
  "RULE-008": ["audit_logs", 2, "batch_id", "B-999", ["2 batch_id"]],
  "RULE-009": ["batch_records", 0, "end_timestamp", "2026-03-02 06:00", ["0 end_timestamp"]],
  "RULE-010": ["batch_parameters", 5, "recorded_at", "2026-03-04 13:01", ["5 recorded_at"]],
  "RULE-011": ["batch_records", 0, "status", "DONE", ["0 status"]],
  "RULE-012": ["batch_parameters", 0, "status", "GOOD", ["0 status"]],
  "RULE-013": ["batch_parameters", 0, "value", "900", ["0 value"]],
  "RULE-014": ["batch_parameters", 1, "value", "15", ["1 value"]],
};

test("the clean data passes all 14 rules", () => {
  const results = audit(cleanData());
  assert.equal(results.length, 14);
  for (const { rule, checked, findings } of results) {
    assert.ok(checked > 0, `${rule.id} checked nothing`);
    assert.deepEqual(findings, [], rule.id);
  }
  assert.equal(summary(cleanData()).score, 100);
});

for (const { id } of RULES) {
  test(`${id} catches its mistake and points at the cell`, () => {
    const [table, row, field, to, cells] = ONE_MISTAKE[id];
    const findings = failing(change(table, row, field, to), id);
    assert.deepEqual(findings.map((f) => `${f.row} ${f.fields[0]}`), cells);
    for (const { table: where, what, fix } of findings) {
      assert.equal(where, table);
      assert.ok(what && fix);
      assert.doesNotMatch(what + fix, /undefined|null|NaN/);
    }
  });
}

test("limits are inclusive", () => {
  for (const [row, id, inside, outside] of [
    [0, "RULE-013", ["-80", "250"], ["-80.1", "250.1"]],
    [1, "RULE-014", ["0", "14"], ["-0.1", "14.1"]],
  ]) {
    for (const v of inside) assert.equal(failing(change("batch_parameters", row, "value", v), id).length, 0, v);
    for (const v of outside) assert.equal(failing(change("batch_parameters", row, "value", v), id).length, 1, v);
  }
  assert.equal(failing(change("batch_parameters", 0, "recorded_at", "2026-03-02 08:00"), "RULE-010").length, 0);
  assert.equal(failing(change("batch_records", 0, "end_timestamp", "2026-03-02 08:00"), "RULE-009").length, 1, "same moment");
});

test("ranges only apply to their own type, and status words are case sensitive", () => {
  assert.equal(summary(change("batch_parameters", 2, "value", "900")).findings.length, 0, "pressure has no range rule");
  assert.equal(failing(change("batch_parameters", 0, "status", "pass"), "RULE-012").length, 1);
});

test("missing values: blank and n/a count as missing, and are left to the completeness rule", () => {
  for (const blank of ["", "n/a", "NULL"]) {
    const { findings } = summary(change("audit_logs", 0, "batch_id", blank));
    assert.deepEqual(findings.map((f) => f.rule.id), ["RULE-003"], blank);
  }
  // Spaces are text, not a missing value, so the original reports them twice
  const spaces = summary(change("audit_logs", 0, "batch_id", "  ")).findings;
  assert.deepEqual(spaces.map((f) => f.rule.id), ["RULE-003", "RULE-008"]);
});

test("text in the number column counts as a missing number", () => {
  const data = change("batch_parameters", 0, "value", "22,4");
  assert.equal(load(data).batch_parameters[0].value, null);
  assert.match(failing(data, "RULE-002")[0].what, /“22,4”.*isn’t a number/);
  assert.equal(failing(data, "RULE-013").length, 0);
});

test("two rows with no ID are duplicates of each other", () => {
  let data = change("audit_logs", 0, "log_id", "");
  assert.equal(failing(data, "RULE-006").length, 0);
  data = withChange(data, { table: "audit_logs", row: 1, field: "log_id", to: "" });
  assert.equal(failing(data, "RULE-006").length, 2);
});

test("a time that can't be read is skipped by the rules but pointed out", () => {
  const data = change("batch_records", 0, "end_timestamp", "tomorrow");
  assert.equal(summary(data).findings.length, 0);
  assert.equal(audit(data)[8].checked, 3, "still counted as checked");
  assert.match(unreadableTimes(data)[0].what, /Batch B-101.*“tomorrow”/);
  assert.equal(unreadableTimes(cleanData()).length, 0);
});

test("times follow Python's fromisoformat", () => {
  for (const text of ["2026-03-02", "20260302", "2026-03-02T08:00:00", "2026-03-02 08:00Z", "2026-03-02 08:00+01:00", "2028-02-29 09:00"]) {
    assert.ok(parseTime(text), text);
  }
  for (const text of [null, "", "2026-3-2", "02.03.2026", "2026-02-30", "2026-03-02 24:00", "2026-03-02 8:00", "2026-03-02 "]) {
    assert.equal(parseTime(text), null, String(text));
  }
  assert.equal(parseTime("2026-03-02 08:00+01:00").at, parseTime("2026-03-02 07:00Z").at);
  // One time with a zone and one without can't be compared, so the row is skipped
  assert.equal(failing(change("batch_records", 0, "end_timestamp", "2026-03-01 08:00Z"), "RULE-009").length, 0);
});

test("one wrong batch ID sets off several rules", () => {
  const ids = new Set(summary(change("batch_records", 2, "batch_id", "B-101")).findings.map((f) => f.rule.id));
  assert.deepEqual([...ids].sort(), ["RULE-004", "RULE-007", "RULE-008", "RULE-010"]);
});

test("the score is the report's: whole percent of passed checks, rounded down", () => {
  const { checked, passed, score, findings } = summary(startData());
  assert.equal(findings.length, 2);
  assert.equal(passed, checked - 2);
  assert.equal(score, Math.floor((100 * passed) / checked));
  assert.deepEqual(findings.map((f) => f.rule.severity), ["critical", "major"], "worst first");
});

// Same sequence every run
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("Break something always trips the rule it aims at, until nothing is left to break", () => {
  const aimed = new Set();
  for (let seed = 0; seed < 25; seed++) {
    const random = seeded(seed);
    let data = seed % 2 ? startData() : cleanData();
    let steps = 0;
    for (let next; (next = breakSomething(data, random)); steps++) {
      assert.ok(steps < 200, "never ends");
      const { rule, table, row, field, from, to } = next;
      assert.equal(data[table][row][field], from);
      assert.notEqual(from, to);
      data = withChange(data, next);
      assert.ok(failing(data, rule).some((f) => f.row === row && f.fields.includes(field)), `${rule} missed ${field} = "${to}"`);
      aimed.add(rule);
    }
    assert.ok(steps >= 14);
  }
  assert.equal(aimed.size, 14, "every rule gets its turn");
});
