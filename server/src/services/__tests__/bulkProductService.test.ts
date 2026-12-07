import assert from "node:assert/strict";
import test from "node:test";
import Category from "../../models/Category";
import Product from "../../models/Product";
import { buildBulkProductFilter, parseInventoryUpload, previewBulkProductChanges } from "../bulkProductService";

const restoreMethod = (target: object, key: string, value: unknown) => {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  return () => previous ? Object.defineProperty(target, key, previous) : Reflect.deleteProperty(target, key);
};

const productId = "64b000000000000000000001";
const variantId = "64b000000000000000000002";
const vendorId = "64b000000000000000000003";
const categoryId = "64b000000000000000000004";
const subCategoryId = "64b000000000000000000005";

const query = (value: unknown) => {
  const result: any = Promise.resolve(value);
  result.select = () => result;
  result.lean = () => result;
  return result;
};

test("inventory CSV groups rows by product and validates whole-number stock", () => {
  const request = parseInventoryUpload(Buffer.from("productId,variantId,stock,inventoryVerified,inventoryEvidenceReference\n" +
    `${productId},${variantId},4,true,cycle-count-17\n`), "inventory.csv");
  assert.equal(request.operations.length, 1);
  assert.deepEqual(request.operations[0].variants, [{ variantId, stock: 4, inventoryVerified: true, inventoryEvidenceReference: "cycle-count-17" }]);
  assert.throws(() => parseInventoryUpload(Buffer.from(`productId,variantId,stock\n${productId},${variantId},-1\n`), "inventory.csv"), /nonnegative whole number/i);
});

test("vendor list filters cannot be broadened to another vendor", async () => {
  const filter = await buildBulkProductFilter({ id: vendorId, role: "vendor" }, { vendorId: "64b000000000000000000099", isActive: "false" });
  assert.equal(String(filter.vendor), vendorId);
  assert.equal(filter.isActive, false);
});

test("activation preview rejects missing vendor authorization and inventory evidence", async () => {
  const product = {
    _id: productId, vendor: vendorId, updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    isActive: false, category: categoryId, subCategory: subCategoryId,
    variants: [{ _id: variantId, quantity: 500, unit: "g", price: 50, stock: 0, isActive: false }],
  };
  const restoreFind = restoreMethod(Product, "find", () => query([product]));
  const restoreCategories = restoreMethod(Category, "find", () => query([
    { _id: categoryId, parentCategory: null, isActive: true },
    { _id: subCategoryId, parentCategory: categoryId, isActive: true },
  ]));
  const previousSecret = process.env.BULK_PRODUCT_APPROVAL_SECRET;
  process.env.BULK_PRODUCT_APPROVAL_SECRET = "test-only-signing-key";
  try {
    const result = await previewBulkProductChanges({ id: vendorId, role: "vendor" }, { operations: [{
      productId, isActive: true, confirmVendorAuthorization: true,
      variants: [{ variantId, stock: 4, isActive: true, inventoryVerified: true }],
    }] });
    assert.equal(result.approvalHash, null);
    assert.equal(result.totals.failed, 1);
    assert.match(result.failures[0].message, /evidence reference/i);
    const verified = await previewBulkProductChanges({ id: vendorId, role: "vendor" }, { operations: [{
      productId, isActive: true, confirmVendorAuthorization: true,
      variants: [{ variantId, stock: 4, isActive: true, inventoryVerified: true, inventoryEvidenceReference: "cycle-count-17" }],
    }] });
    assert.equal(verified.totals.eligible, 1);
    assert.equal(verified.totals.failed, 0);
    assert.match(verified.approvalHash || "", /^[a-f0-9]{64}$/);
  } finally {
    restoreFind(); restoreCategories();
    if (previousSecret === undefined) delete process.env.BULK_PRODUCT_APPROVAL_SECRET;
    else process.env.BULK_PRODUCT_APPROVAL_SECRET = previousSecret;
  }
});

test("deactivating variants is allowed without changing their product owner", async () => {
  const product = {
    _id: productId, vendor: vendorId, updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    isActive: true, category: categoryId, subCategory: subCategoryId, vendorAuthorizationConfirmed: true,
    variants: [{ _id: variantId, quantity: 500, unit: "g", price: 50, stock: 2, isActive: true, inventoryVerified: true }],
  };
  const restoreFind = restoreMethod(Product, "find", () => query([product]));
  const previousSecret = process.env.BULK_PRODUCT_APPROVAL_SECRET;
  process.env.BULK_PRODUCT_APPROVAL_SECRET = "test-only-signing-key";
  try {
    const result = await previewBulkProductChanges({ id: vendorId, role: "vendor" }, { operations: [{ productId, variants: [{ variantId, isActive: false }] }] });
    assert.equal(result.totals.eligible, 1);
    assert.ok(result.approvalHash);
  } finally {
    restoreFind();
    if (previousSecret === undefined) delete process.env.BULK_PRODUCT_APPROVAL_SECRET;
    else process.env.BULK_PRODUCT_APPROVAL_SECRET = previousSecret;
  }
});
