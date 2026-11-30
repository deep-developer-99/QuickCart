import assert from "node:assert/strict";
import test from "node:test";
import { Types } from "mongoose";
import MobileSearchSection from "../../models/MobileSearchSection";
import Product from "../../models/Product";
import { getPublicMobileSearchSections } from "../mobileSearchSectionService";

const restoreMethod = (target: object, key: string, value: unknown) => {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  return () => previous ? Object.defineProperty(target, key, previous) : Reflect.deleteProperty(target, key);
};

test("mobile search section schema uniquely limits active slots to two", () => {
  const slotIndex = MobileSearchSection.schema.indexes().find(([keys]) => keys.activeSlot === 1);
  assert.ok(slotIndex);
  assert.equal(slotIndex[1].unique, true);
  assert.deepEqual(slotIndex[1].partialFilterExpression, { activeSlot: { $gte: 0 } });
  assert.deepEqual(MobileSearchSection.schema.path("activeSlot")?.options.enum, [0, 1]);
  assert.ok(MobileSearchSection.schema.indexes().some(([keys, options]) => keys.subCategory === 1 && options.unique === true));
});

test("public mobile search feed is ordered, bounded to two sections and three eligible products each", async () => {
  const parentId = new Types.ObjectId("64b000000000000000000001");
  const subId = new Types.ObjectId("64b000000000000000000002");
  let sectionLimit = 0;
  const productFilters: Array<Record<string, unknown>> = [];
  const productLimits: number[] = [];
  const restoreSections = restoreMethod(MobileSearchSection, "find", () => ({
    sort() { return this; },
    limit(value: number) { sectionLimit = value; return this; },
    populate() { return this; },
    lean: async () => [{
      _id: new Types.ObjectId(), subCategory: { _id: subId, name: "Baby Care", isActive: true, parentCategory: { _id: parentId, name: "Personal Care", isActive: true } }, displayOrder: 0,
    }],
  }));
  const restoreProducts = restoreMethod(Product, "find", (filter: Record<string, unknown>) => {
    productFilters.push(filter);
    return {
      select() { return this; },
      sort() { return this; },
      limit(value: number) { productLimits.push(value); return this; },
      lean: async () => [{ _id: "p1" }, { _id: "p2" }, { _id: "p3" }],
    };
  });
  try {
    const result = await getPublicMobileSearchSections();
    assert.equal(sectionLimit, 2);
    assert.equal(result.length, 1);
    assert.equal(result[0].subCategoryId, subId.toString());
    assert.equal(result[0].categoryId, parentId.toString());
    assert.equal(result[0].products.length, 3);
    assert.deepEqual(productLimits, [3]);
    assert.equal((productFilters[0].category as Types.ObjectId).toString(), parentId.toString());
    assert.deepEqual(productFilters[0].variants, { $elemMatch: { isActive: true, stock: { $gt: 0 } } });
  } finally { restoreProducts(); restoreSections(); }
});
