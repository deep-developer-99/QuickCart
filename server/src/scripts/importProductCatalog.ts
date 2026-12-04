import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import mongoose, { Types } from "mongoose";
import Category from "../models/Category";
import Product from "../models/Product";
import Vendor from "../models/Vendor";

type ManifestVariant = {
  quantity: number; unit: string; referencePrice: number; referenceMrp?: number;
  approvedSellingPrice: number | null; samplePrice?: boolean; discountPrice?: number | null;
  stock: number; inventoryVerified: boolean; sampleInventory?: boolean; isActive: boolean; approvedPrice?: boolean;
};
type ManifestProduct = {
  name: string; brand: string; description: string; categoryId: string; subCategoryId: string;
  vendorId: string; variants: ManifestVariant[]; sourceUrl: string; researchedAt: string;
  activeApproved: boolean; image?: string;
};
type Manifest = { schemaVersion: 1; importRunId: string; catalogReviewedAt: string; products: ManifestProduct[]; notes?: string; environment?: "development" | "production" };
type Cli = { manifest: string; dryRun: boolean; apply: boolean; validate: boolean; audit: boolean; verifyRun?: string; approval?: string; targetDb?: string; report?: string; rollbackPlan?: string; allowDevelopmentSamples: boolean };

const units = new Set(["g", "kg", "ml", "L", "pcs", "pc", "set", "pack", "m", "cm", "dozen", "pair"]);
const readArgs = (): Cli => {
  const args = process.argv.slice(2);
  const value = (key: string) => args.find((arg) => arg.startsWith(`--${key}=`))?.slice(key.length + 3);
  return {
    manifest: value("manifest") || path.resolve(process.cwd(), "tmp/product-catalog-manifest.json"),
    dryRun: args.includes("--dry-run") || (!args.includes("--apply") && !args.includes("--rollback-plan")),
    apply: args.includes("--apply"), approval: value("approve"), targetDb: value("target-db"),
    report: value("report"), rollbackPlan: value("rollback-plan"), validate: args.includes("--validate"), audit: args.includes("--audit"), verifyRun: value("verify-run"),
    allowDevelopmentSamples: args.includes("--allow-development-samples"),
  };
};
const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase("en").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const saveReport = (file: string, report: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + "\n", "utf8");
};
const readManifest = (file: string): { manifest: Manifest; raw: string } => {
  const raw = fs.readFileSync(file, "utf8");
  const parsed = JSON.parse(raw) as Manifest;
  if (parsed.schemaVersion !== 1 || !parsed.importRunId || !Array.isArray(parsed.products)) {
    throw new Error("Manifest must use schemaVersion 1 and include importRunId and products.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed.catalogReviewedAt || "")) throw new Error("catalogReviewedAt must be YYYY-MM-DD.");
  return { manifest: parsed, raw };
};
export const validateProductCatalogManifest = (manifest: Manifest) => {
  const problems: string[] = [];
  const identities = new Map<string, string>();
  const seenVariantSets = new Set<string>();
  for (const [index, product] of manifest.products.entries()) {
    const label = `products[${index}]`;
    if (!product.name?.trim() || !product.brand?.trim() || (product.description?.trim().length ?? 0) < 20) problems.push(`${label}: name, brand and a specific description (20+ chars) are required.`);
    if (manifest.environment === "development" && (product.activeApproved || product.variants?.some((variant) => variant.isActive))) problems.push(`${label}: development sample products and variants must remain inactive and unapproved.`);
    if (![product.categoryId, product.subCategoryId, product.vendorId].every((id) => /^[a-f\d]{24}$/i.test(id || ""))) problems.push(`${label}: categoryId, subCategoryId and vendorId must be ObjectIds.`);
    try { const source = new URL(product.sourceUrl); if (!["http:", "https:"].includes(source.protocol)) throw Error(); } catch { problems.push(`${label}: sourceUrl must be an HTTP(S) URL.`); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(product.researchedAt || "")) problems.push(`${label}: researchedAt must be YYYY-MM-DD.`);
    if (!Array.isArray(product.variants) || !product.variants.length) { problems.push(`${label}: at least one verified pack variant is required.`); continue; }
    const identity = [product.categoryId, product.subCategoryId, normalize(product.brand), normalize(product.name)].join("|");
    if (identities.has(identity)) problems.push(`${label}: duplicate normalized name and brand; first at ${identities.get(identity)}.`);
    else identities.set(identity, label);
    const variantKeys = new Set<string>();
    for (const [variantIndex, variant] of product.variants.entries()) {
      const vlabel = `${label}.variants[${variantIndex}]`;
      if (!Number.isFinite(variant.quantity) || variant.quantity <= 0 || !units.has(variant.unit)) problems.push(`${vlabel}: invalid quantity or supported unit.`);
      const key = `${variant.quantity}:${variant.unit}`;
      if (variantKeys.has(key)) problems.push(`${vlabel}: duplicate quantity/unit in product.`);
      variantKeys.add(key);
      const sampleMode = manifest.environment === "development";
      if (!(variant.referencePrice > 0) || !Number.isFinite(variant.referencePrice)) problems.push(`${vlabel}: researched reference price is required.`);
      if (sampleMode) {
        if (variant.approvedSellingPrice !== variant.referencePrice || variant.samplePrice !== true) problems.push(`${vlabel}: development samples must use the reference price with samplePrice=true; do not represent it as a commercial approval.`);
        if (variant.inventoryVerified || variant.sampleInventory !== true || !Number.isInteger(variant.stock) || variant.stock < 50 || variant.stock > 200) problems.push(`${vlabel}: development samples require sampleInventory=true, inventoryVerified=false, and deterministic sample stock from 50 to 200.`);
      } else if (!(Number.isFinite(variant.approvedSellingPrice) && Number(variant.approvedSellingPrice) > 0)) problems.push(`${vlabel}: researched reference price and separately approved selling price are required.`);
      if ((variant as ManifestVariant & { referenceMrp?: number }).referenceMrp != null && (!((variant as ManifestVariant & { referenceMrp?: number }).referenceMrp! > 0) || (variant as ManifestVariant & { referenceMrp?: number }).referenceMrp! < variant.referencePrice)) problems.push(`${vlabel}: referenceMrp must be positive and at least the reference retail price.`);
      if (variant.discountPrice != null && (!(variant.discountPrice > 0) || variant.discountPrice >= Number(variant.approvedSellingPrice))) problems.push(`${vlabel}: discountPrice must be positive and below approvedSellingPrice.`);
      if (!Number.isInteger(variant.stock) || variant.stock < 0 || (!variant.inventoryVerified && !sampleMode && variant.stock !== 0)) problems.push(`${vlabel}: stock must be a nonnegative integer and zero unless inventoryVerified is true (except explicit development samples).`);
      if (typeof variant.isActive !== "boolean") problems.push(`${vlabel}: isActive is required.`);
    }
    if (product.image !== undefined) {
      try { if (!["http:", "https:"].includes(new URL(product.image).protocol)) throw Error(); } catch { problems.push(`${label}: optional image must be an HTTP(S) URL.`); }
    }
  }
  return problems;
};

async function main() {
  const cli = readArgs();
  if (cli.validate) {
    const { manifest } = readManifest(path.resolve(cli.manifest));
    const errors = validateProductCatalogManifest(manifest);
    console.log(JSON.stringify({ valid: errors.length === 0, productCount: manifest.products.length, errors }));
    if (errors.length) process.exitCode = 1;
    return;
  }
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not configured.");
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000, readPreference: "primary" });
  try {
    const dbName = mongoose.connection.name;
    if (cli.targetDb && cli.targetDb !== dbName) throw new Error("Connected database name does not match --target-db.");
    if (cli.audit) {
      const [categories, products, vendors] = await Promise.all([Category.find({}).select("_id name parentCategory isActive").lean(), Product.collection.find({}).project({ category: 1, subCategory: 1, isActive: 1, variants: 1 }).toArray(), Vendor.find({}).select("_id isApproved isActive status").lean()]);
      const queue = categories.filter((c: any) => c.parentCategory && c.isActive).map((sub: any) => { const inSub = products.filter((product: any) => String(product.subCategory || "") === String(sub._id)); const valid = inSub.filter((product: any) => product.isActive === true && Array.isArray(product.variants) && product.variants.some((v: any) => v.isActive !== false && Number(v.price) > 0 && Number.isInteger(v.stock) && v.stock >= 0)); return { categoryId: String(sub.parentCategory), categoryName: String(categories.find((main: any) => String(main._id) === String(sub.parentCategory))?.name || ""), subCategoryId: String(sub._id), subCategoryName: sub.name, currentProductDocuments: inSub.length, currentValidProducts: valid.length, target: 35, additionalToTarget: Math.max(0, 35 - valid.length) }; });
      const output = path.resolve(process.cwd(), `tmp/product-catalog-research-queue-${new Date().toISOString().slice(0, 10)}.json`);
      saveReport(output, { generatedAt: new Date().toISOString(), readOnly: true, database: dbName, summary: { mainCategories: categories.filter((c: any) => !c.parentCategory).length, subcategories: queue.length, products: products.length, vendors: vendors.length, approvedActiveVendors: vendors.filter((v: any) => v.isApproved && v.isActive && v.status === "approved").length, additionalVerifiedProductsTo35: queue.reduce((sum, row) => sum + row.additionalToTarget, 0) }, subcategories: queue });
      console.log(JSON.stringify({ auditReport: output, database: dbName, subcategories: queue.length, products: products.length }));
      return;
    }
    if (cli.verifyRun) {
      const imported = await Product.collection.find({ catalogImportRunId: cli.verifyRun }).project({ _id: 1, name: 1, category: 1, subCategory: 1, vendor: 1, isActive: 1, variants: 1 }).toArray();
      const categoryIds = [...new Set(imported.flatMap((p: any) => [String(p.category), String(p.subCategory)]))];
      const vendorIds = [...new Set(imported.map((p: any) => String(p.vendor)))];
      const [categories, vendors] = await Promise.all([Category.find({ _id: { $in: categoryIds } }).select("_id parentCategory isActive").lean(), Vendor.find({ _id: { $in: vendorIds } }).select("_id isApproved isActive status").lean()]);
      const categoryMap = new Map(categories.map((c: any) => [String(c._id), c])); const vendorMap = new Map(vendors.map((v: any) => [String(v._id), v]));
      const problems = imported.flatMap((p: any) => { const main: any = categoryMap.get(String(p.category)); const sub: any = categoryMap.get(String(p.subCategory)); const vendor: any = vendorMap.get(String(p.vendor)); const issues: string[] = []; if (!main || main.parentCategory || main.isActive !== true || !sub || String(sub.parentCategory) !== String(p.category) || sub.isActive !== true) issues.push("category hierarchy"); if (!vendor || !vendor.isApproved || !vendor.isActive || vendor.status !== "approved") issues.push("vendor approval"); if (!Array.isArray(p.variants) || !p.variants.length || p.variants.some((v: any) => !Number.isInteger(v.stock) || v.stock < 0 || (!p.isActive && v.isActive))) issues.push("variant state"); return issues.length ? [{ productId: String(p._id), name: p.name, issues }] : []; });
      const output = path.resolve(process.cwd(), `tmp/catalog-import-verification-${cli.verifyRun}.json`);
      saveReport(output, { verifiedAt: new Date().toISOString(), readOnly: true, database: dbName, importRunId: cli.verifyRun, importedCount: imported.length, activeCount: imported.filter((p: any) => p.isActive).length, inactiveCount: imported.filter((p: any) => !p.isActive).length, passed: problems.length === 0, problems });
      console.log(JSON.stringify({ verificationReport: output, imported: imported.length, passed: problems.length === 0, problems: problems.length }));
      if (problems.length) process.exitCode = 2;
      return;
    }
    if (cli.rollbackPlan) {
      const created = await Product.collection.find({ catalogImportRunId: cli.rollbackPlan }).project({ _id: 1, name: 1, category: 1, subCategory: 1 }).toArray();
      const output = path.resolve(process.cwd(), `tmp/catalog-import-rollback-plan-${cli.rollbackPlan}.json`);
      saveReport(output, { generatedAt: new Date().toISOString(), readOnly: true, importRunId: cli.rollbackPlan, recordsEligibleForManualReview: created.map((row) => ({ _id: String(row._id), name: row.name, category: String(row.category), subCategory: row.subCategory ? String(row.subCategory) : null })), note: "This is a review plan only. No product records are deleted." });
      console.log(JSON.stringify({ rollbackPlan: output, matchingCreatedRecords: created.length }));
      return;
    }
    const { manifest, raw } = readManifest(path.resolve(cli.manifest));
    const problems = validateProductCatalogManifest(manifest);
    if (problems.length) throw new Error(JSON.stringify({ validationErrors: problems }, null, 2));
    const developmentSamples = manifest.environment === "development";
    if (developmentSamples && (cli.apply && (!cli.allowDevelopmentSamples || !cli.targetDb || !/(?:_dev|_test|_staging)$/i.test(cli.targetDb) || cli.targetDb === "quickcart"))) throw new Error("Development sample manifests may only be applied with --allow-development-samples to an explicitly named _dev, _test, or _staging database; production database names are forbidden.");
    if (developmentSamples && cli.apply && manifest.products.some((item) => item.activeApproved || item.variants.some((variant) => variant.inventoryVerified))) throw new Error("Development sample products cannot be activated or marked as inventory verified.");
    if (cli.apply && (!cli.approval || !cli.report || !cli.targetDb)) throw new Error("Apply requires --approve=<dry-run approvalHash>, --report=<dry-run report path>, and --target-db=<exact database name>.");
    if (!cli.apply && !cli.dryRun) throw new Error("Choose --dry-run or the guarded --apply workflow.");
    const categories = await Category.find({ _id: { $in: [...new Set(manifest.products.flatMap((p) => [p.categoryId, p.subCategoryId]))] } }).select("_id name parentCategory isActive").lean();
    const vendors = await Vendor.find({ _id: { $in: [...new Set(manifest.products.map((p) => p.vendorId))] } }).select("_id isApproved isActive status role").lean();
    const existingProducts = await Product.collection.find({ subCategory: { $in: [...new Set(manifest.products.map((p) => new Types.ObjectId(p.subCategoryId)))] } }, { projection: { name: 1, brand: 1, category: 1, subCategory: 1, catalogImportKey: 1 } }).toArray();
    const productsBySubcategory = new Map<string, any[]>();
    for (const product of existingProducts) { const key = String(product.subCategory || ""); productsBySubcategory.set(key, [...(productsBySubcategory.get(key) || []), product]); }
    const categoriesById = new Map(categories.map((item: any) => [String(item._id), item]));
    const vendorsById = new Map(vendors.map((item: any) => [String(item._id), item]));
    const activeVendor = (id: string) => { const vendor: any = vendorsById.get(id); return Boolean(vendor && vendor.isApproved && vendor.isActive && vendor.status === "approved" && vendor.role === "vendor"); };
    const plan: Array<{ index: number; name: string; identity: string; action: "create" | "skip" | "fail"; reason?: string; active: boolean }> = [];
    const duplicatesInBatch = new Set<string>();
    for (const [index, item] of manifest.products.entries()) {
      const main: any = categoriesById.get(item.categoryId);
      const sub: any = categoriesById.get(item.subCategoryId);
      const vendorOk = activeVendor(item.vendorId);
      const identity = [item.categoryId, item.subCategoryId, normalize(item.brand), normalize(item.name)].join("|");
      let reason: string | undefined;
      if (!main || main.parentCategory) reason = "Main category is missing or is not a main category.";
      else if (main.isActive !== true) reason = "Main category is inactive.";
      else if (!sub || String(sub.parentCategory) !== item.categoryId) reason = "Subcategory is missing or does not belong to the selected main category.";
      else if (sub.isActive !== true) reason = "Subcategory is inactive.";
      else if (!vendorOk) reason = "Vendor is not approved and active.";
      else if (duplicatesInBatch.has(identity)) reason = "Duplicate normalized product identity within manifest.";
      if (!reason) duplicatesInBatch.add(identity);
      if (reason) { plan.push({ index, name: item.name, identity, action: "fail", reason, active: false }); continue; }
      const existing = productsBySubcategory.get(item.subCategoryId) || [];
      const matches = existing.some((candidate: any) => [item.categoryId, item.subCategoryId, normalize(String(candidate.brand || "")), normalize(String(candidate.name || ""))].join("|") === identity);
      if (matches) { plan.push({ index, name: item.name, identity, action: "skip", reason: "Matching normalized brand and product name already exists under this subcategory.", active: false }); continue; }
      plan.push({ index, name: item.name, identity, action: "create", active: item.activeApproved && vendorOk && item.variants.every((v) => v.inventoryVerified) });
    }
    const failures = plan.filter((row) => row.action === "fail");
    if (failures.length) throw new Error(JSON.stringify({ preflightFailures: failures }, null, 2));
    const approvalHash = sha256(`${sha256(raw)}|${dbName}|${manifest.importRunId}`);
    const reportPath = path.resolve(cli.report || `tmp/catalog-import-dry-run-${manifest.importRunId}.json`);
    const dryReport = { generatedAt: new Date().toISOString(), mode: cli.apply ? "apply-preflight" : "dry-run", readOnly: !cli.apply, database: dbName, manifestPath: path.resolve(cli.manifest), manifestSha256: sha256(raw), importRunId: manifest.importRunId, approvalHash, totals: { proposed: plan.length, create: plan.filter((p) => p.action === "create").length, skipped: plan.filter((p) => p.action === "skip").length, failed: failures.length }, batches: Array.from({ length: Math.ceil(plan.length / 50) }, (_, i) => ({ batch: i + 1, records: plan.slice(i * 50, (i + 1) * 50) })) };
    if (!cli.apply) {
      saveReport(reportPath, dryReport);
      console.log(JSON.stringify({ dryRunReport: reportPath, ...dryReport.totals, approvalHash, database: dbName }));
      return;
    }
    const approvedReport = JSON.parse(fs.readFileSync(path.resolve(cli.report!), "utf8"));
    if (approvedReport.approvalHash !== cli.approval || approvedReport.approvalHash !== approvalHash || approvedReport.manifestSha256 !== sha256(raw) || approvedReport.database !== dbName || approvedReport.importRunId !== manifest.importRunId) throw new Error("Approval report does not match this exact manifest, run ID, and database.");
    let created = 0, skipped = 0, failed = 0;
    const outcomes: Array<{ name: string; result: string; reason?: string; id?: string }> = [];
    for (let offset = 0; offset < manifest.products.length; offset += 50) {
      for (const [index, item] of manifest.products.slice(offset, offset + 50).entries()) {
        const row = plan[offset + index];
        if (row.action === "skip") { skipped++; outcomes.push({ name: item.name, result: "skipped", reason: row.reason }); continue; }
        const catalogImportKey = sha256(row.identity);
        // A lookup failure must stop the run; treating it as "not imported" could create a duplicate.
        const imported = await Product.collection.findOne({ catalogImportKey });
        if (imported) { skipped++; outcomes.push({ name: item.name, result: "skipped", reason: "Already imported by catalog identity.", id: String(imported._id) }); continue; }
        const active = Boolean(!developmentSamples && item.activeApproved && activeVendor(item.vendorId) && item.variants.every((v) => v.inventoryVerified));
        const variants = item.variants.map((v) => ({ quantity: v.quantity, unit: v.unit, price: Number(v.approvedSellingPrice), ...(v.discountPrice != null ? { discountPrice: v.discountPrice } : {}), stock: v.inventoryVerified ? v.stock : (developmentSamples && cli.allowDevelopmentSamples ? v.stock : 0), isActive: active && v.isActive }));
        try {
          const doc = await Product.create({ name: item.name.trim(), brand: item.brand.trim(), description: item.description.trim(), category: new Types.ObjectId(item.categoryId), subCategory: new Types.ObjectId(item.subCategoryId), vendor: new Types.ObjectId(item.vendorId), variants, ...(item.image ? { image: item.image } : {}), isActive: active, catalogImportRunId: manifest.importRunId, catalogImportKey });
          created++; outcomes.push({ name: item.name, result: "created", id: String(doc._id) });
        } catch (error) { failed++; outcomes.push({ name: item.name, result: "failed", reason: error instanceof Error ? error.message : "Unknown create error" }); }
      }
      saveReport(reportPath, { ...dryReport, mode: "apply-progress", readOnly: false, progress: { processed: outcomes.length, created, skipped, failed }, outcomes });
      if (failed) break;
    }
    const finalPath = path.resolve(process.cwd(), `tmp/catalog-import-result-${manifest.importRunId}.json`);
    saveReport(finalPath, { ...dryReport, mode: "apply-result", readOnly: false, finishedAt: new Date().toISOString(), totals: { proposed: plan.length, created, skipped, failed }, outcomes, note: "Partial failures halt processing; rerun dry-run before resuming. Existing matching products are skipped." });
    console.log(JSON.stringify({ resultReport: finalPath, created, skipped, failed, processed: outcomes.length }));
    if (failed) process.exitCode = 2;
  } finally { await mongoose.disconnect(); }
}
if (require.main === module) main().catch((error) => { console.error(error instanceof Error ? error.message : "Catalog import failed."); process.exitCode = 1; });

