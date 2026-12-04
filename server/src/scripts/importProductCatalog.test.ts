import assert from "node:assert/strict";
import test from "node:test";
import { validateProductCatalogManifest } from "./importProductCatalog";

const product = (overrides: Record<string, unknown> = {}) => ({
  name: "Example Brand Original Product",
  brand: "Example Brand",
  description: "A specific product description supported by the research source.",
  categoryId: "64b000000000000000000001",
  subCategoryId: "64b000000000000000000002",
  vendorId: "64b000000000000000000003",
  variants: [{ quantity: 500, unit: "g", referencePrice: 80, approvedSellingPrice: 75, stock: 0, inventoryVerified: false, isActive: true, approvedPrice: true }],
  sourceUrl: "https://example.com/product",
  researchedAt: "2026-12-03",
  activeApproved: false,
  ...overrides,
});

test("catalog manifest validation accepts sourced products with approved prices and zero unverified inventory", () => {
  assert.deepEqual(validateProductCatalogManifest({ schemaVersion: 1, importRunId: "review-run-20261203", catalogReviewedAt: "2026-12-03", products: [product()] } as any), []);
});

test("catalog manifest validation rejects unsupported units, unverified stock, and missing approved price", () => {
  const problems = validateProductCatalogManifest({ schemaVersion: 1, importRunId: "review-run-20261203", catalogReviewedAt: "2026-12-03", products: [product({ variants: [{ quantity: 1, unit: "box", referencePrice: 10, approvedSellingPrice: null, stock: 3, inventoryVerified: false, isActive: true }] })] } as any);
  assert.ok(problems.some((problem) => problem.includes("supported unit")));
  assert.ok(problems.some((problem) => problem.includes("approved selling price")));
  assert.ok(problems.some((problem) => problem.includes("stock must")));
});

test("development sample products use reference price transparently and deterministic unverified stock", () => {
  const sample = product({ activeApproved: false, variants: [{ quantity: 750, unit: "ml", referencePrice: 38, approvedSellingPrice: 38, samplePrice: true, stock: 117, inventoryVerified: false, sampleInventory: true, isActive: false }] });
  assert.deepEqual(validateProductCatalogManifest({ schemaVersion: 1, importRunId: "development-sample-20261203", catalogReviewedAt: "2026-12-03", environment: "development", products: [sample] } as any), []);
  const unsafe = product({ activeApproved: true, variants: [{ quantity: 750, unit: "ml", referencePrice: 38, approvedSellingPrice: 38, samplePrice: true, stock: 117, inventoryVerified: false, sampleInventory: true, isActive: true }] });
  assert.ok(validateProductCatalogManifest({ schemaVersion: 1, importRunId: "development-sample-20261203", catalogReviewedAt: "2026-12-03", environment: "development", products: [unsafe] } as any).some((issue) => issue.includes("must remain inactive")));
});

test("catalog manifest validation detects normalized product and variant duplicates", () => {
  const first = product();
  const second = product({ name: "  EXAMPLE   BRAND original product " });
  const problems = validateProductCatalogManifest({ schemaVersion: 1, importRunId: "review-run-20261203", catalogReviewedAt: "2026-12-03", products: [first, second] } as any);
  assert.ok(problems.some((problem) => problem.includes("duplicate normalized name and brand")));
});

