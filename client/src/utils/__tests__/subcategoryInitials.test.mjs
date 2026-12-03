import assert from "node:assert/strict";
import test from "node:test";
import { subcategoryInitials } from "../subcategoryInitials.ts";

test("subcategory placeholder uses the first two trimmed characters", () => {
  assert.equal(subcategoryInitials("Milk"), "MI");
  assert.equal(subcategoryInitials("Fresh Fruits"), "FR");
  assert.equal(subcategoryInitials("  Paneer  "), "PA");
});

test("subcategory placeholder handles single-character and invalid names", () => {
  assert.equal(subcategoryInitials("x"), "X");
  assert.equal(subcategoryInitials("   "), "??");
  assert.equal(subcategoryInitials(null), "??");
  assert.equal(subcategoryInitials(42), "??");
});
