import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExposureMatrix } from "../dist/analysis/exposure.js";

const reader = { async read() { return { status: "unavailable", reason: "fixture" }; } };
const entry = (surface, path = "example.txt", extra = {}) => ({ surface, path, kind: "file", ...extra });
const inventory = (surface, entries = [], extra = {}) => ({
  surface, entries, skippedByPolicy: [], skippedUnintentionally: [], reader, ...extra,
});
const matrix = (inventories, requested = inventories.map(i => i.surface)) =>
  buildExposureMatrix(inventories, requested);
const a = "a".repeat(64);
const b = "b".repeat(64);

test("unrequested surfaces have unknown presence", () => {
  const row = matrix([inventory("local", [entry("local")])]).rows[0];
  assert.deepEqual(row.present, { local: "present", staged: "unknown", committed: "unknown", artifact: "unknown" });
  assert.equal(row.notes.length, 0);
});

test("missing requested inventory stays unknown and is disclosed", () => {
  const report = matrix([inventory("local", [entry("local")])], ["local", "artifact"]);
  assert.equal(report.rows[0].present.artifact, "unknown");
  assert.ok(report.unchecked.artifact.unavailableReason);
});

test("unavailable archive cannot establish absence", () => {
  const row = matrix([inventory("committed", [entry("committed")]),
    inventory("artifact", [], { unavailableReason: "unavailable" })]).rows[0];
  assert.equal(row.present.artifact, "unknown");
  assert.equal(row.notes.length, 0);
});

test("known missing committed path is distinct from an unknown one", () => {
  const row = matrix([inventory("committed"), inventory("artifact", [entry("artifact")])]).rows[0];
  assert.equal(row.present.committed, "absent");
  assert.match(row.notes.join(" "), /absent from the inspected committed snapshot/);
});

test("partial inventory cannot prove absence", () => {
  const row = matrix([inventory("committed", [], { skippedUnintentionally: [{ path: "x", reason: "read error" }] }),
    inventory("artifact", [entry("artifact")])]).rows[0];
  assert.equal(row.present.committed, "unknown");
  assert.match(row.notes.join(" "), /Inconclusive/);
});

test("policy-excluded subtree is unknown only within its scope", () => {
  const report = matrix([inventory("local", [], {
    skippedByPolicy: [{ path: "cache", scope: "subtree", reason: "policy" }],
  }), inventory("artifact", [entry("artifact", "cache/file"), entry("artifact", "elsewhere")])]);
  assert.equal(report.rows.find(r => r.path === "cache/file").present.local, "unknown");
  assert.equal(report.rows.find(r => r.path === "elsewhere").present.local, "absent");
});

test("known symlink remains present even when its content is excluded", () => {
  const row = matrix([inventory("local", [entry("local", "link", { kind: "symlink" })], {
    skippedByPolicy: [{ path: "link", reason: "not followed" }],
  })]).rows[0];
  assert.equal(row.present.local, "present");
});

test("equal and differing byte digests produce distinct relations without exporting digests", () => {
  const report = matrix([inventory("local", [entry("local", "example.txt", { contentHash: a })]),
    inventory("committed", [entry("committed", "example.txt", { contentHash: a })]),
    inventory("artifact", [entry("artifact", "example.txt", { contentHash: b })])]);
  assert.deepEqual(report.rows[0].comparisons, [
    { from: "local", to: "committed", relation: "same" },
    { from: "local", to: "artifact", relation: "different" },
    { from: "committed", to: "artifact", relation: "different" },
  ]);
  assert.match(report.rows[0].notes.join(" "), /bytes differ/);
  assert.ok(!JSON.stringify(report).includes(a));
  assert.ok(!JSON.stringify(report).includes(b));
});

test("missing or non-SHA-256 digest remains unknown", () => {
  const report = matrix([inventory("committed", [entry("committed", "example.txt", { contentHash: "a".repeat(40) })]),
    inventory("artifact", [entry("artifact")])]);
  assert.equal(report.rows[0].comparisons[0].relation, "unknown");
});

test("duplicate records never silently select a content digest", () => {
  const report = matrix([inventory("committed", [entry("committed", "example.txt", { contentHash: a }),
    entry("committed", "example.txt", { contentHash: b })]),
    inventory("artifact", [entry("artifact", "example.txt", { contentHash: a })])]);
  assert.equal(report.rows[0].comparisons[0].relation, "unknown");
});

test("local-only requires confirmed absence on every other surface", () => {
  const row = matrix([inventory("local", [entry("local")]), inventory("staged"),
    inventory("committed"), inventory("artifact")]).rows[0];
  assert.match(row.notes.join(" "), /Present only/);
});
