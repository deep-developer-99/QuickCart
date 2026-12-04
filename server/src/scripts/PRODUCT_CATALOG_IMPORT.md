# Product catalog manifest and importer

The reusable input contract is [productCatalogManifest.schema.json](./productCatalogManifest.schema.json). Prepare a local JSON file at `server/tmp/product-catalog-manifest.json`; keep it out of Git because it contains database ObjectIds and category-specific catalog data.

A blank working template is kept in ignored `server/tmp/product-catalog-manifest.template.json`. It intentionally has no product rows. Refresh the category count and subcategory research backlog with `npx tsx src/scripts/importProductCatalog.ts --audit`; check a manifest locally, without database access, using `npx tsx src/scripts/importProductCatalog.ts --validate --manifest=tmp/product-catalog-manifest.json`. Normal manifests require explicitly approved QuickCart selling prices. Development sample manifests use explicit flags described below.

Each manifest product needs a source URL and research date, a specific description, actual brand (use an explicit designation such as `Unbranded` for loose goods), actual category/subcategory/vendor ObjectIds, and real pack variants. Record retailer reference prices separately from QuickCart commercial decisions. In normal mode, stock is zero unless vendor inventory is verified; products and variants remain inactive unless activation is explicitly approved and the assigned vendor is approved and active.

For isolated frontend/demo data only, a manifest may set `environment: "development"`. Each sample variant must set `samplePrice: true`, use the observed `referencePrice` as `approvedSellingPrice` solely as a displayed sample, set `sampleInventory: true`, keep `inventoryVerified: false`, and use deterministic sample stock from 50–200. Products must have `activeApproved: false`. The importer keeps sample products and variants inactive. Applying sample data additionally requires `--allow-development-samples` and a target database ending in `_dev`, `_test`, or `_staging`; production database names, including `quickcart`, are rejected. Never use sample data as production inventory or price approval.

Research work is resumable and local. Keep the latest read-only inventory in `server/tmp/product-catalog-research-queue-<date>.json`, the merged category queue in `server/tmp/product-catalog-research-queue.json`, progress in `server/tmp/product-catalog-research-checkpoint.json`, each researched category/subcategory batch in its own `server/tmp/product-catalog-batch-*.json`, and the combined review manifest in `server/tmp/product-catalog-manifest.development.json`. Each batch records its category ObjectIds, sources, current valid-product count, research count and shortfall. Resume from the checkpoint's next subcategory and merge reviewed batches without replacing them. These files are ignored by Git and should be regenerated/refreshed using `--audit` plus permitted retailer research; never infer missing IDs or product facts.

## Safe workflow

Run from `D:\QuickCart\server`:

```powershell
npx tsx src/scripts/importProductCatalog.ts --dry-run --manifest=tmp/product-catalog-manifest.json
```

Review `tmp/catalog-import-dry-run-<runId>.json`. The report contains the exact database name, manifest SHA-256, normalized duplicate checks, hierarchy/vendor checks, and an `approvalHash`. No writes occur in this mode.

Only after reviewing the report and approving the exact manifest and database, apply it with all three explicit values from that report:

```powershell
npx tsx src/scripts/importProductCatalog.ts --apply --manifest=tmp/product-catalog-manifest.json --report=tmp/catalog-import-dry-run-<runId>.json --approve=<approvalHash> --target-db=<exact database name>
```

The apply mode reruns hierarchy/vendor/duplicate preflight and requires the approval hash, manifest hash, run ID, and selected database to match. It processes batches of 50 sequentially, does not retry a failed product, writes progress/result reports under ignored `server/tmp`, and stops at the end of the first batch containing a failed record. A later run skips exact normalized duplicates and records already carrying the same import identity. Review the result report before attempting any continuation.

After an approved run, perform read-only verification with `npx tsx src/scripts/importProductCatalog.ts --verify-run=<importRunId>`. The report checks imported counts, category hierarchy, vendor approval, and inventory/activation state.

Verify a completed import with a fresh read-only audit. A rollback plan is only a report of IDs created by a run; it never deletes records:

```powershell
npx tsx src/scripts/importProductCatalog.ts --rollback-plan=<importRunId>
```

Never run the importer with a guessed approval value. Do not use competitor reference prices as approved selling prices. The importer does not discover or invent catalog facts; research and commercial approval must be complete in the manifest first.

