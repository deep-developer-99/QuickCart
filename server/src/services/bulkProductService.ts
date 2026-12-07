import crypto from "node:crypto";
import mongoose, { Types } from "mongoose";

import Category from "../models/Category";
import Product from "../models/Product";
import ProductBulkAudit from "../models/ProductBulkAudit";
import { PRODUCT_UNITS } from "../models/Product";
import { createPaginationMeta, getPagination } from "../utils/pagination";

export type BulkActor = { id: string; role: "admin" | "vendor" };
export type BulkVariantChange = {
  variantId: string;
  stock?: number;
  isActive?: boolean;
  inventoryVerified?: boolean;
  inventoryEvidenceReference?: string;
};
export type BulkProductChange = {
  productId: string;
  isActive?: boolean;
  confirmVendorAuthorization?: boolean;
  vendorAuthorizationReference?: string;
  variants?: BulkVariantChange[];
};
export type BulkChangeRequest = {
  operations: BulkProductChange[];
  authorizationReference?: string;
};

const MAX_APPROVAL_BATCH_PRODUCTS = 6000;
const WRITE_BATCH_SIZE = 100;
const MAX_QUERY_IDS = 500;
const WRITE_CONCURRENCY = 10;
const units = new Set<string>(PRODUCT_UNITS);
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isObjectId = (value: unknown): value is string => typeof value === "string" && mongoose.isValidObjectId(value);

const projection = "+vendorAuthorizationConfirmed +vendorAuthorizationConfirmedAt +vendorAuthorizationConfirmedBy +vendorAuthorizationReference +variants.inventoryVerified +variants.inventoryVerifiedAt +variants.inventoryVerifiedBy +variants.inventoryEvidenceReference";

export const parseBooleanFilter = (value: unknown): boolean | undefined => {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  if (value === undefined || value === null || value === "") return undefined;
  throw httpError(400, "Activation filter must be true or false.");
};

export const buildBulkProductFilter = async (actor: BulkActor, input: Record<string, unknown>) => {
  const filter: Record<string, unknown> = {};
  if (actor.role === "vendor") filter.vendor = new Types.ObjectId(actor.id);
  else if (typeof input.vendorId === "string" && input.vendorId.trim()) {
    if (!isObjectId(input.vendorId)) throw httpError(400, "Select a valid vendor.");
    filter.vendor = new Types.ObjectId(input.vendorId);
  }

  const categoryId = typeof input.categoryId === "string" ? input.categoryId.trim() : "";
  const subCategoryId = typeof input.subCategoryId === "string" ? input.subCategoryId.trim() : "";
  if (categoryId) {
    if (!isObjectId(categoryId)) throw httpError(400, "Select a valid main category.");
    filter.category = new Types.ObjectId(categoryId);
  }
  if (subCategoryId) {
    if (!isObjectId(subCategoryId)) throw httpError(400, "Select a valid subcategory.");
    filter.subCategory = new Types.ObjectId(subCategoryId);
  }
  if (subCategoryId && categoryId) {
    const child = await Category.findOne({ _id: subCategoryId, parentCategory: categoryId }).select("_id").lean();
    if (!child) throw httpError(400, "The selected subcategory does not belong to the selected main category.");
  }
  const active = parseBooleanFilter(input.isActive);
  if (active !== undefined) filter.isActive = active;
  const search = typeof input.search === "string" ? input.search.trim().slice(0, 100) : "";
  if (search) filter.$or = [
    { name: { $regex: escapeRegex(search), $options: "i" } },
    { brand: { $regex: escapeRegex(search), $options: "i" } },
  ];
  if (input.productIds !== undefined) {
    const ids = Array.isArray(input.productIds) ? input.productIds : String(input.productIds).split(",").map((id) => id.trim()).filter(Boolean);
    if (!ids.length || ids.length > MAX_QUERY_IDS || ids.some((id) => !isObjectId(id))) throw httpError(400, `Provide 1–${MAX_QUERY_IDS} valid product IDs.`);
    filter._id = { $in: ids.map((id) => new Types.ObjectId(id)) };
  }
  return filter;
};

export const getBulkProducts = async (actor: BulkActor, input: Record<string, unknown>) => {
  const filter = await buildBulkProductFilter(actor, input);
  const pagination = getPagination(input.page, input.limit);
  const [rows, totalItems] = await Promise.all([
    Product.find(filter).select(projection).populate("category", "name")
      .populate("subCategory", "name parentCategory")
      .populate("vendor", "name shopName")
      .sort({ createdAt: -1, _id: -1 }).skip(pagination.skip).limit(pagination.limit).lean(),
    Product.countDocuments(filter),
  ]);
  return {
    data: rows.map((row: any) => ({
      ...row,
      vendorAuthorizationConfirmed: row.vendorAuthorizationConfirmed === true,
      variants: (row.variants || []).map((variant: any) => ({
        ...variant,
        inventoryVerified: variant.inventoryVerified === true,
      })),
    })),
    pagination: createPaginationMeta(pagination.page, pagination.limit, totalItems),
  };
};

export const getBulkProductAuditHistory = async (actor: BulkActor, input: Record<string, unknown>) => {
  const pagination = getPagination(input.page, input.limit);
  const filter = actor.role === "vendor" ? { vendorId: new Types.ObjectId(actor.id) } : {};
  const [data, totalItems] = await Promise.all([
    ProductBulkAudit.find(filter).sort({ createdAt: -1, _id: -1 }).skip(pagination.skip).limit(pagination.limit).lean(),
    ProductBulkAudit.countDocuments(filter),
  ]);
  return { data, pagination: createPaginationMeta(pagination.page, pagination.limit, totalItems) };
};

const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === ",") { row.push(cell.trim()); cell = ""; }
    else if (char === "\n") { row.push(cell.trim().replace(/\r$/, "")); if (row.some(Boolean)) rows.push(row); row = []; cell = ""; }
    else cell += char;
  }
  if (quoted) throw httpError(400, "The CSV contains an unclosed quoted field.");
  row.push(cell.trim().replace(/\r$/, ""));
  if (row.some(Boolean)) rows.push(row);
  return rows;
};

const parseCsvBoolean = (value: string | undefined): boolean | undefined => {
  if (value === undefined || value === "") return undefined;
  if (["true", "1", "yes"].includes(value.toLowerCase())) return true;
  if (["false", "0", "no"].includes(value.toLowerCase())) return false;
  throw httpError(400, `Invalid boolean value: ${value}`);
};

const groupInventoryRows = (rows: Record<string, unknown>[]): BulkProductChange[] => {
  const grouped = new Map<string, BulkProductChange>();
  for (const row of rows) {
    const productId = String(row.productId ?? row.product_id ?? "").trim();
    const variantId = String(row.variantId ?? row.variant_id ?? "").trim();
    if (!isObjectId(productId) || !isObjectId(variantId)) throw httpError(400, "Each inventory row needs valid productId and variantId values.");
    const product = grouped.get(productId) || { productId, variants: [] };
    const stockRaw = row.stock;
    const stock = stockRaw === undefined || stockRaw === "" ? undefined : Number(stockRaw);
    if (stock !== undefined && (!Number.isInteger(stock) || stock < 0)) throw httpError(400, "Inventory stock must be a nonnegative whole number.");
    const inventoryVerified = typeof row.inventoryVerified === "boolean" ? row.inventoryVerified : parseCsvBoolean(row.inventoryVerified === undefined ? undefined : String(row.inventoryVerified));
    const variantIsActive = typeof row.variantIsActive === "boolean" ? row.variantIsActive : parseCsvBoolean(row.variantIsActive === undefined ? undefined : String(row.variantIsActive));
    const productIsActive = typeof row.productIsActive === "boolean" ? row.productIsActive : parseCsvBoolean(row.productIsActive === undefined ? undefined : String(row.productIsActive));
    product.isActive = productIsActive ?? product.isActive;
    const change: BulkVariantChange = {
      variantId,
      ...(stock !== undefined ? { stock } : {}),
      ...(inventoryVerified !== undefined ? { inventoryVerified } : {}),
      ...(row.inventoryEvidenceReference ? { inventoryEvidenceReference: String(row.inventoryEvidenceReference).trim() } : {}),
      ...(variantIsActive !== undefined ? { isActive: variantIsActive } : {}),
    };
    (product.variants as BulkVariantChange[]).push(change);
    grouped.set(productId, product);
  }
  return [...grouped.values()];
};

export const parseInventoryUpload = (buffer: Buffer, filename: string): BulkChangeRequest => {
  if (buffer.length > 2 * 1024 * 1024) throw httpError(413, "Inventory file must be 2 MB or smaller.");
  const extension = filename.toLowerCase().slice(filename.lastIndexOf("."));
  const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
  if (extension === ".json") {
    let parsed: any;
    try { parsed = JSON.parse(text); } catch { throw httpError(400, "Inventory JSON is not valid."); }
    if (Array.isArray(parsed)) return { operations: groupInventoryRows(parsed) };
    if (Array.isArray(parsed?.operations)) return parsed as BulkChangeRequest;
    if (Array.isArray(parsed?.inventory)) return { operations: groupInventoryRows(parsed.inventory), authorizationReference: parsed.authorizationReference };
    throw httpError(400, "JSON must contain an operations or inventory array.");
  }
  if (extension !== ".csv") throw httpError(400, "Upload a CSV or JSON inventory file.");
  const rows = parseCsv(text);
  if (rows.length < 2) throw httpError(400, "CSV needs a header and at least one inventory row.");
  const headers = rows[0].map((header) => header.trim());
  for (const required of ["productId", "variantId", "stock"]) if (!headers.includes(required)) throw httpError(400, `CSV is missing required column ${required}.`);
  return { operations: groupInventoryRows(rows.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])))) };
};

type PlannedVariant = {
  _id: Types.ObjectId;
  quantity: number;
  unit: string;
  price: number;
  discountPrice?: number;
  stock: number;
  isActive: boolean;
  inventoryVerified: boolean;
  inventoryVerifiedAt?: Date;
  inventoryVerifiedBy?: Types.ObjectId;
  inventoryEvidenceReference?: string;
};
type PlannedProduct = {
  productId: Types.ObjectId;
  vendorId: Types.ObjectId;
  beforeUpdatedAt: Date;
  nextIsActive: boolean;
  nextAuthorizationConfirmed: boolean;
  nextAuthorizationAt?: Date;
  nextAuthorizationBy?: Types.ObjectId;
  nextAuthorizationReference?: string;
  variants: PlannedVariant[];
  changedFields: string[];
};

const normalizeRequest = (request: BulkChangeRequest): Array<BulkProductChange & { variants: BulkVariantChange[] }> => {
  if (!Array.isArray(request.operations) || request.operations.length === 0) throw httpError(400, "Select at least one product operation.");
  if (request.operations.length > MAX_APPROVAL_BATCH_PRODUCTS) throw httpError(413, `Process no more than ${MAX_APPROVAL_BATCH_PRODUCTS} products per approved operation.`);
  if (request.authorizationReference !== undefined && (typeof request.authorizationReference !== "string" || request.authorizationReference.length > 240)) throw httpError(400, "Authorization reference must be 240 characters or fewer.");
  const seen = new Set<string>();
  const operations = request.operations.map((op) => ({ ...op, productId: typeof op.productId === "string" ? op.productId.toLowerCase() : op.productId, variants: (op.variants || []).map((variant) => ({ ...variant, variantId: typeof variant.variantId === "string" ? variant.variantId.toLowerCase() : variant.variantId })) }));
  for (const op of operations) {
    if (!isObjectId(op.productId)) throw httpError(400, "Each product operation needs a valid productId.");
    if (seen.has(op.productId)) throw httpError(400, "A product may appear only once in each batch.");
    seen.add(op.productId);
    if (op.isActive !== undefined && typeof op.isActive !== "boolean") throw httpError(400, "Product activation state must be true or false.");
    if (op.confirmVendorAuthorization !== undefined && typeof op.confirmVendorAuthorization !== "boolean") throw httpError(400, "Vendor authorization confirmation must be true or false.");
    if (op.vendorAuthorizationReference !== undefined && (typeof op.vendorAuthorizationReference !== "string" || op.vendorAuthorizationReference.length > 240)) throw httpError(400, "Vendor authorization reference must be 240 characters or fewer.");
    const variantIds = new Set<string>();
    for (const variant of op.variants) {
      if (!isObjectId(variant.variantId)) throw httpError(400, "Each variant operation needs a valid variantId.");
      if (variantIds.has(variant.variantId)) throw httpError(400, "A variant may appear only once per product batch.");
      variantIds.add(variant.variantId);
      if (variant.stock !== undefined && (!Number.isInteger(variant.stock) || variant.stock < 0)) throw httpError(400, "Variant stock must be a nonnegative whole number.");
      if (variant.isActive !== undefined && typeof variant.isActive !== "boolean") throw httpError(400, "Variant activation state must be true or false.");
      if (variant.inventoryVerified !== undefined && typeof variant.inventoryVerified !== "boolean") throw httpError(400, "Inventory verification must be true or false.");
      if (variant.inventoryEvidenceReference !== undefined && (typeof variant.inventoryEvidenceReference !== "string" || variant.inventoryEvidenceReference.length > 240)) throw httpError(400, "Inventory evidence reference must be 240 characters or fewer.");
    }
    if (op.vendorAuthorizationReference && op.vendorAuthorizationReference.length > 240) throw httpError(400, "Vendor authorization reference is too long.");
  }
  return operations;
};

const currentSnapshot = (product: any) => ({
  productId: String(product._id),
  vendorId: String(product.vendor),
  updatedAt: product.updatedAt?.toISOString?.() || "",
  isActive: product.isActive === true,
  vendorAuthorizationConfirmed: product.vendorAuthorizationConfirmed === true,
  variants: (product.variants || []).map((v: any) => ({
    id: String(v._id), quantity: v.quantity, unit: v.unit, price: v.price, discountPrice: v.discountPrice ?? null,
    stock: v.stock, isActive: v.isActive === true, inventoryVerified: v.inventoryVerified === true,
  })),
});

const planChanges = async (actor: BulkActor, request: BulkChangeRequest) => {
  if (!isObjectId(actor.id)) throw httpError(401, "Authenticated account ID is invalid.");
  const operations = normalizeRequest(request);
  const failures: Array<{ productId: string; message: string }> = [];
  const planned: PlannedProduct[] = [];
  const currentStates: unknown[] = [];
  const ownerFilter = actor.role === "vendor" ? { vendor: new Types.ObjectId(actor.id) } : {};
  const products = await Product.find({ _id: { $in: operations.map((op) => new Types.ObjectId(op.productId)) }, ...ownerFilter }).select(projection);
  const productsById = new Map(products.map((product: any) => [String(product._id), product]));
  const activationRequested = operations.some((op) => op.isActive === true || op.variants.some((variant) => variant.isActive === true));
  const categoryIds = activationRequested ? [...new Set(products.flatMap((product: any) => [String(product.category), ...(product.subCategory ? [String(product.subCategory)] : [])]))] : [];
  const categories = categoryIds.length ? await Category.find({ _id: { $in: categoryIds } }).select("_id parentCategory isActive").lean() : [];
  const categoriesById = new Map(categories.map((category: any) => [String(category._id), category]));
  for (const op of operations) {
    const product: any = productsById.get(op.productId);
    if (!product) { failures.push({ productId: op.productId, message: actor.role === "vendor" ? "Product not found in your vendor catalog." : "Product not found." }); continue; }
    currentStates.push(currentSnapshot(product));
    const changedFields: string[] = [];
    const isPurchaseStateChange = op.isActive === true || op.variants.some((v) => v.isActive === true || (v.stock ?? 0) > 0);
    const confirmAuthorization = op.confirmVendorAuthorization === true;
    let authorizationConfirmed = product.vendorAuthorizationConfirmed === true;
    let authorizationAt = product.vendorAuthorizationConfirmedAt;
    let authorizationBy = product.vendorAuthorizationConfirmedBy;
    let authorizationReference = product.vendorAuthorizationReference;
    if (confirmAuthorization) {
      if (actor.role === "admin" && !(op.vendorAuthorizationReference || request.authorizationReference || "").trim()) {
        failures.push({ productId: op.productId, message: "Admin draft activation requires a documented vendor authorization reference." });
        continue;
      }
      authorizationConfirmed = true;
      authorizationAt = new Date();
      authorizationBy = new Types.ObjectId(actor.id);
      authorizationReference = (op.vendorAuthorizationReference || request.authorizationReference || "").trim() || undefined;
      changedFields.push("vendorAuthorizationConfirmed");
    }
    if (isPurchaseStateChange && !authorizationConfirmed) {
      failures.push({ productId: op.productId, message: "Confirm vendor authorization before setting stock or enabling products for purchase." });
      continue;
    }

    const variants: PlannedVariant[] = product.variants.map((variant: any) => ({
      _id: variant._id,
      quantity: variant.quantity,
      unit: variant.unit,
      price: variant.price,
      ...(variant.discountPrice != null ? { discountPrice: variant.discountPrice } : {}),
      stock: variant.stock,
      isActive: variant.isActive === true,
      inventoryVerified: variant.inventoryVerified === true,
      ...(variant.inventoryVerifiedAt ? { inventoryVerifiedAt: variant.inventoryVerifiedAt } : {}),
      ...(variant.inventoryVerifiedBy ? { inventoryVerifiedBy: variant.inventoryVerifiedBy } : {}),
      ...(variant.inventoryEvidenceReference ? { inventoryEvidenceReference: variant.inventoryEvidenceReference } : {}),
    }));
    for (const change of op.variants) {
      const variant = variants.find((item) => String(item._id) === change.variantId);
      if (!variant) { failures.push({ productId: op.productId, message: `Variant ${change.variantId} does not belong to this product.` }); break; }
      if (change.stock !== undefined) {
        variant.stock = change.stock;
        changedFields.push(`variant:${change.variantId}:stock`);
        if (change.stock > 0 && (change.inventoryVerified !== true || !change.inventoryEvidenceReference?.trim())) {
          failures.push({ productId: op.productId, message: `Variant ${change.variantId} needs an explicit verified-inventory confirmation and evidence reference before stock can be positive.` });
          break;
        }
        if (change.stock === 0 && change.inventoryVerified !== true) {
          variant.inventoryVerified = false;
          variant.inventoryVerifiedAt = undefined;
          variant.inventoryVerifiedBy = undefined;
          variant.inventoryEvidenceReference = undefined;
        }
      }
      if (change.inventoryVerified === true) {
        if (!change.inventoryEvidenceReference?.trim()) { failures.push({ productId: op.productId, message: `Variant ${change.variantId} needs an inventory evidence reference.` }); break; }
        variant.inventoryVerified = true;
        variant.inventoryVerifiedAt = new Date();
        variant.inventoryVerifiedBy = new Types.ObjectId(actor.id);
        variant.inventoryEvidenceReference = change.inventoryEvidenceReference.trim();
        changedFields.push(`variant:${change.variantId}:inventoryVerified`);
      } else if (change.inventoryVerified === false) {
        variant.inventoryVerified = false;
        variant.inventoryVerifiedAt = undefined;
        variant.inventoryVerifiedBy = undefined;
        variant.inventoryEvidenceReference = undefined;
        changedFields.push(`variant:${change.variantId}:inventoryVerified`);
      }
      if (change.isActive !== undefined) {
        variant.isActive = change.isActive;
        changedFields.push(`variant:${change.variantId}:isActive`);
      }
      if (variant.isActive && (!(variant.price > 0) || (variant.discountPrice != null && (variant.discountPrice <= 0 || variant.discountPrice >= variant.price)))) {
        failures.push({ productId: op.productId, message: `Variant ${change.variantId} has an invalid selling price.` });
        break;
      }
      if (variant.isActive && (!variant.inventoryVerified || variant.stock <= 0)) {
        failures.push({ productId: op.productId, message: `Variant ${change.variantId} needs verified positive stock before activation.` });
        break;
      }
    }
    if (failures.some((failure) => failure.productId === op.productId)) continue;
    const nextIsActive = op.isActive === undefined ? product.isActive === true : op.isActive;
    if (op.isActive !== undefined) changedFields.push("isActive");
    if (op.isActive === true) {
      const main: any = categoriesById.get(String(product.category));
      const sub: any = product.subCategory ? categoriesById.get(String(product.subCategory)) : null;
      if (!main || main.parentCategory != null || main.isActive !== true || (product.subCategory && (!sub || String(sub.parentCategory) !== String(product.category) || sub.isActive !== true))) {
        failures.push({ productId: op.productId, message: "Product activation requires an active main category and a valid active subcategory relationship." });
        continue;
      }
    }
    if (op.isActive === true && (!authorizationConfirmed || !variants.some((variant) => variant.isActive && variant.inventoryVerified && variant.stock > 0 && variant.price > 0))) {
      failures.push({ productId: op.productId, message: "Product activation requires confirmed vendor authorization and at least one active, verified, positively stocked variant with a valid price." });
      continue;
    }
    planned.push({
      productId: product._id,
      vendorId: product.vendor,
      beforeUpdatedAt: product.updatedAt,
      nextIsActive,
      nextAuthorizationConfirmed: authorizationConfirmed,
      ...(authorizationAt ? { nextAuthorizationAt: authorizationAt } : {}),
      ...(authorizationBy ? { nextAuthorizationBy: authorizationBy } : {}),
      ...(authorizationReference ? { nextAuthorizationReference: authorizationReference } : {}),
      variants,
      changedFields: [...new Set(changedFields)],
    });
  }
  const key = process.env.BULK_PRODUCT_APPROVAL_SECRET || process.env.JWT_SECRET;
  if (!key) throw httpError(503, "Bulk approval signing is not configured.");
  const approvalPayload = JSON.stringify({
    database: mongoose.connection.name,
    actorId: actor.id,
    role: actor.role,
    authorizationReference: request.authorizationReference || "",
    operations,
    currentStates,
    planned: planned.map((item) => ({ productId: String(item.productId), changedFields: item.changedFields })),
  });
  const approvalHash = failures.length ? null : crypto.createHmac("sha256", key).update(approvalPayload).digest("hex");
  return { operations, planned, failures, approvalHash };
};

export const previewBulkProductChanges = async (actor: BulkActor, request: BulkChangeRequest) => {
  const plan = await planChanges(actor, request);
  return {
    success: plan.failures.length === 0,
    approvalHash: plan.approvalHash,
    totals: { requested: request.operations.length, eligible: plan.planned.length, skipped: 0, failed: plan.failures.length },
    batchSize: WRITE_BATCH_SIZE,
    operations: plan.operations,
    failures: plan.failures,
    preview: plan.planned.map((item) => ({ productId: String(item.productId), vendorId: String(item.vendorId), active: item.nextIsActive, variants: item.variants.map((variant) => ({ variantId: String(variant._id), quantity: variant.quantity, unit: variant.unit, price: variant.price, stock: variant.stock, isActive: variant.isActive, inventoryVerified: variant.inventoryVerified })), changes: item.changedFields })),
  };
};

export const applyBulkProductChanges = async (actor: BulkActor, request: BulkChangeRequest & { approvalHash: string }) => {
  const plan = await planChanges(actor, request);
  if (plan.failures.length) throw httpError(409, "The batch no longer passes validation. Preview it again before applying.");
  if (!request.approvalHash || request.approvalHash !== plan.approvalHash) throw httpError(409, "Approval hash does not match this exact batch and current product state. Run a new preview.");

  const actionKinds = new Set<string>();
  for (const item of plan.planned) for (const field of item.changedFields) actionKinds.add(field.endsWith(":stock") ? "stock" : field.endsWith(":isActive") || field === "isActive" ? "activation" : "authorization");
  const action = actionKinds.size > 1 ? "mixed" : [...actionKinds][0] || "activation";
  const audit = await ProductBulkAudit.create({
    actorId: new Types.ObjectId(actor.id), actorRole: actor.role,
    ...(actor.role === "vendor" ? { vendorId: new Types.ObjectId(actor.id) } : {}),
    action, approvalHash: plan.approvalHash, status: "applying",
    totals: { requested: plan.planned.length, updated: 0, skipped: 0, failed: 0 },
    ...(request.authorizationReference ? { authorizationReference: request.authorizationReference } : {}),
    inventoryEvidenceReferences: [...new Set(plan.planned.flatMap((item) => item.variants.map((v) => v.inventoryEvidenceReference).filter((x): x is string => Boolean(x))))],
  });

  const outcomes: Array<{ productId: string; status: "updated" | "skipped" | "failed"; message?: string }> = [];
  let updated = 0, skipped = 0, failed = 0;
  for (let offset = 0; offset < plan.planned.length; offset += WRITE_BATCH_SIZE) {
    const writeBatch = plan.planned.slice(offset, offset + WRITE_BATCH_SIZE);
    for (let concurrentOffset = 0; concurrentOffset < writeBatch.length; concurrentOffset += WRITE_CONCURRENCY) {
      const concurrentBatch = writeBatch.slice(concurrentOffset, concurrentOffset + WRITE_CONCURRENCY);
      const writes = await Promise.allSettled(concurrentBatch.map(async (item) => {
        const update = await Product.updateOne({ _id: item.productId, vendor: item.vendorId, updatedAt: item.beforeUpdatedAt }, {
          $set: {
            isActive: item.nextIsActive,
            vendorAuthorizationConfirmed: item.nextAuthorizationConfirmed,
            vendorAuthorizationConfirmedAt: item.nextAuthorizationAt,
            vendorAuthorizationConfirmedBy: item.nextAuthorizationBy,
            vendorAuthorizationReference: item.nextAuthorizationReference,
            variants: item.variants.map((variant) => ({
              _id: variant._id, quantity: variant.quantity, unit: variant.unit, price: variant.price,
              ...(variant.discountPrice !== undefined ? { discountPrice: variant.discountPrice } : {}),
              stock: variant.stock, isActive: variant.isActive, inventoryVerified: variant.inventoryVerified,
              inventoryVerifiedAt: variant.inventoryVerifiedAt, inventoryVerifiedBy: variant.inventoryVerifiedBy,
              inventoryEvidenceReference: variant.inventoryEvidenceReference,
            })),
          },
        }, { runValidators: true });
        return { item, update };
      }));
      for (const [index, write] of writes.entries()) {
        if (write.status === "rejected") {
          failed += 1;
          outcomes.push({ productId: String(concurrentBatch[index].productId), status: "failed", message: write.reason instanceof Error ? write.reason.message : "Database update failed." });
        } else if (!write.value.update.matchedCount) {
          skipped += 1;
          outcomes.push({ productId: String(write.value.item.productId), status: "skipped", message: "Product changed after preview; no update was applied." });
        } else {
          updated += 1;
          outcomes.push({ productId: String(write.value.item.productId), status: "updated" });
        }
      }
    }
    await ProductBulkAudit.updateOne({ _id: audit._id }, { $set: { totals: { requested: plan.planned.length, updated, skipped, failed }, outcomes } });
  }
  const status = failed ? "partial" : skipped ? "partial" : "completed";
  await ProductBulkAudit.updateOne({ _id: audit._id }, { $set: { status, totals: { requested: plan.planned.length, updated, skipped, failed }, outcomes } });
  return {
    success: failed === 0,
    auditId: String(audit._id),
    approvalHash: plan.approvalHash,
    totals: { requested: plan.planned.length, updated, skipped, failed },
    outcomes,
  };
};

export const MAX_BULK_PRODUCT_BATCH_SIZE = WRITE_BATCH_SIZE;
