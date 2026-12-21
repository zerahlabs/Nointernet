// Canonicalization must match ingest/canonical.py exactly. Shared fixtures keep both sides honest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { canonicalize } from "../worker/index.js";

const fixtures = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/canonical.json", import.meta.url)), "utf8"),
);

test("canonicalize matches the shared fixtures", () => {
  for (const c of fixtures) {
    assert.equal(canonicalize(c.input), c.expected, `input: ${c.input}`);
  }
});

test("canonicalize is idempotent", () => {
  for (const c of fixtures) {
    assert.equal(canonicalize(c.expected), c.expected);
  }
});
