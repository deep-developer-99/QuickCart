# Bulk subcategory Postman workflow

Import `QuickCart-Admin-Bulk-Subcategories.postman_collection.json` and `QuickCart-Local.postman_environment.json`. The committed environment keeps the admin email, password, and token empty.

## Review and validate

1. Set the environment's `baseUrl`, then supply admin credentials locally. Select the existing **main category ObjectId** in `parentCategoryId`.
2. Run **Admin Login**. The existing `token` response cookie is decoded into `adminToken`; the collection uses Bearer authentication.
3. Run **2. Get Main Categories**. Requests use a page size of 50, which is the backend maximum. Set `page` to each returned current page until `hasNextPage` is false; select the real parent ID from the results.
4. Run **Get Existing Subcategories** with the selected parent and page through all results. No `isActive` filter is sent, so active and inactive records are included. Run **Get Existing Active Subcategory Count** to store the server-reported total active count.
5. Set `bulkSubcategoryBody` to the reviewed body for this one parent. Use only missing, relevant categories. `image` is optional; omit it, use `null`, or use a blank string for no image. Non-empty images must be HTTPS URLs from a server-permitted host. The collection variable starts with an empty array by design.
6. Run **Bulk Subcategory Validation (Dry-Run)**. Inspect every `proposed`, `skipped`, and `failed` row, including inactive-name conflicts and request duplicates. The request checks the API response structure and fails the dry-run check if any item failed. A successful HTTP status alone does not authorize creation.
7. Only after the exact plan has been explicitly approved, enter `APPROVE` in `creationApproved`. Keep `bulkSubcategoryBody` unchanged, then run **Bulk Subcategory Creation**. Its pre-request script blocks the request unless the prior dry-run passed and the body is byte-for-byte unchanged. The approval marker is cleared after the response. Review created, skipped, and failed results; the API supports partial success and safe retries.
8. Run **Verify Public Catalog and Parent Relationships**. It confirms the selected parent, final active count, and that submitted active names appear under that parent.

Run one parent category at a time. For more than 50 rows, update `page` and repeat the relevant GET. Repeat the existing-subcategory request until all pages have been reviewed. Do not mark inactive subcategories active merely to resolve a name conflict.

## Payload examples

The collection's **Payload Examples** folder contains dry-run-only shapes for image-less entries, entries with a permitted HTTPS Cloudinary source, mixed requests, duplicates, invalid parent testing, and dry-run validation. Example names and the Cloudinary demo URL illustrate request shape only; never copy them into reviewed catalog data. Invalid-parent tests should use a clearly invalid ID in an isolated dry-run request and expect HTTP 400.

Example image-less body:

```json
{
  "parentCategory": "{{parentCategoryId}}",
  "subcategories": [
    { "name": "Fresh Produce", "description": "Fresh fruits and vegetables for everyday meals.", "isActive": true }
  ]
}
```

## Image and readiness behavior

Image-less records do not trigger URL validation, DNS lookup, downloads, or Cloudinary calls. For supplied images, the API retains HTTPS enforcement, exact trusted-host allowlisting, SSRF and DNS checks, supported image format and 5 MB limits, download validation, and Cloudinary upload. `res.cloudinary.com` is permitted by default. Other hosts require an exact hostname in `SUBCATEGORY_IMAGE_ALLOWED_HOSTS` on the backend.

The bulk API returns HTTP 503 until the category hierarchy readiness guard confirms the scoped unique index and normalized hierarchy fields. The endpoint does not run migrations or modify indexes. Run `npm run migrate:category-hierarchy -- --dry-run` separately to inspect readiness; never use `--apply` to bypass a failed check.

The legacy `npm run seed:categories` command refuses to run against a non-empty database. It is not a catalog population workflow.


## Automated dry-run for all 20 categories

Files for this workflow:

- Collection: `QuickCart-Admin-Bulk-Subcategories.postman_collection.json`
- Environment: `QuickCart-Local.postman_environment.json`
- Runner data: `category-subcategory-runner-data.json`
- Human-readable catalog: `category-subcategory-catalog-report.md`

### Locally excluded inventory and catalog artifacts

The migration inventory and the category-specific catalog files are intentionally kept out of Git because they contain database-specific IDs and request payloads. The files already present in this checkout remain available locally. Before moving to another machine, preserve them in an access-controlled project backup; a fresh clone will not contain them.

To recreate the migration inventory after a database review, from `D:\QuickCart\server` run:

```powershell
npm run migrate:category-hierarchy -- --dry-run
```

This read-only dry run writes `server\tmp\category-hierarchy-migration-plan.json` (or the path set by `CATEGORY_HIERARCHY_MIGRATION_PLAN`). It does not recreate the proposed catalog. There is no checked-in generator for `category-subcategory-catalog-review.json`, `category-subcategory-catalog-report.md`, or `category-subcategory-runner-data.json`; they are reviewed, database-specific artifacts. To reconstruct them, use a fresh inventory, verify each parent ObjectId and current children against the live database, rebuild the proposals from the approved catalog, and rebuild each Runner row's `bulkSubcategoryBody` as a JSON string. Do not reuse stale IDs or blindly replay an old Runner file. Validate JSON syntax locally and run the mocked Postman behavior suite before importing a rebuilt Runner file.

The iteration data has 20 rows. Each row includes `categoryName`, `parentCategoryId`, `expectedExistingCount`, `expectedExistingActiveCount`, `expectedExistingInactiveCount`, `expectedFinalActiveCount`, `expectedAdditionCount`, and `bulkSubcategoryBody`. `bulkSubcategoryBody` is a JSON string, as required by Postman's raw JSON request body variable. The Runner preflight parses it and checks its parent ID, batch size, descriptions, active flag, and missing image field.

### Postman steps

1. Import the collection file above using **Import → File**.
2. Import `QuickCart-Local.postman_environment.json` and select **QuickCart Local (fill locally)** in the environment selector.
3. Set `baseUrl` to the API base URL. Enter `adminEmail` and `adminPassword` locally; do not export or share the environment with secrets.
4. Select the **QuickCart Admin - Bulk Subcategories** collection and run **Admin Login** once. Confirm it succeeds; the token cookie is stored as `adminToken`.
5. Open the collection's **Collection Runner - Dry Run All Categories** folder and choose **Run**. Select the folder, not the whole collection. This folder contains only the Runner preflight GET and Runner dry-run POST; it does not contain the creation request.
6. In the Runner configuration, choose **JSON** as the data file type and upload `category-subcategory-runner-data.json`. Confirm Postman detects 20 iterations. Leave iteration order unchanged and keep execution sequential.
7. Click **Run Collection**. For each data row, preflight verifies the parent ObjectId exists in the current main category list, fetches all/active/inactive children for that parent, checks all child totals reconcile and the all-child count matches the catalog, sets the request body from that data row, then advances to `POST /api/admin/subcategories/bulk?dryRun=true`.
8. Inspect each iteration's Postman test results. The dry-run tests account for every requested entry as proposed, skipped, or failed, require `created=0`, require no failures, verify all proposed names belong to the submitted body, and verify proposed entries are active and image-less. The backend's dry-run route itself checks hierarchy readiness and returns HTTP 503 if it is not ready. Each iteration logs one `QUICKCART_DRY_RUN_SUMMARY` JSON line and the final iteration prints `QUICKCART_DRY_RUN_ALL_CATEGORIES` with totals and all 20 results in the Postman Console (open **View → Show Postman Console**). Review `proposedNames`, `skippedEntries`, `failedEntries`, and `dryRunPassed` for each category.

A preflight count or parent mismatch halts that iteration before any POST. Stop the run if the database changed and review the catalog. A GET preflight does not expose a dedicated readiness endpoint; readiness is authoritatively checked inside the existing bulk endpoint during each dry run. The collection does not run the migration.

### Separate creation workflow (approval required)

Actual creation is deliberately outside the Runner folder. Do not select **Bulk Subcategory Creation** as part of the dry-run run. Creation uses the existing `POST /api/admin/subcategories/bulk` request, not the dry-run URL. Its pre-request guard still requires all three: `creationApproved=APPROVE`, a clean prior dry-run, and an unchanged body matching `dryRunValidatedBody`. After complete catalog approval and reviewed successful dry runs, process approved categories separately using the gated request. This workflow has not been executed and no database writes have been made.

### Local backend check

The local Postman environment defaults to `http://localhost:5000`. If your backend is not already running, from a terminal run:

```powershell
cd D:\QuickCart\server
npm run dev
```

Then set `baseUrl` to `http://localhost:5000`, run Admin Login, and execute the folder as described above. Do not run a migration or seed command for this workflow.


## Actual creation Runner (after catalog approval)

The separate folder **Collection Runner - Create All Approved Subcategories** reuses `category-subcategory-runner-data.json`. The existing **Collection Runner - Dry Run All Categories** contains no write request.

### Explicit approval

After reviewing and approving the full catalog, set the selected environment variable `catalogCreationApproved` to exactly `APPROVE`. It is blank in the exported environment. The workflow never sets it automatically. Each iteration checks this approval together with the current parent ObjectId, iteration index, Web Crypto SHA-256 digest, and fresh dry-run result.

### Execute the creation workflow

1. Reimport the updated `QuickCart-Admin-Bulk-Subcategories.postman_collection.json` and `QuickCart-Local.postman_environment.json`. Select **QuickCart Local (fill locally)**. Keep `runnerCreateStop` locked if your imported environment already shows `true`; follow the recovery steps below before changing it.
2. Set `baseUrl`, enter credentials locally, and run **Admin Login**. Do not export or share credentials.
3. Run **Collection Runner - Dry Run All Categories** using `category-subcategory-runner-data.json`. Confirm all 20 iterations pass and review `QUICKCART_DRY_RUN_ALL_CATEGORIES` in the Postman Console.
4. Only after explicit catalog approval, set `catalogCreationApproved` to `APPROVE` and save the selected environment.
5. Select **Collection Runner - Create All Approved Subcategories**, click **Run**, upload the same file as a JSON data file, confirm 20 iterations and sequential execution, then click **Run Collection**.
6. Each iteration loads the exact compact body string, verifies the active parent and current all/active/inactive child totals, performs a new dry-run request, and requires every submitted item to be proposed with zero skips and failures. It then assigns that exact string to the request body directly and creates through the existing bulk endpoint.
7. The safety lock remains `true` from before create dispatch until all created names, parent links, and final counts pass post-create verification. A partial response, validation failure, timeout, or verification failure leaves the lock enabled and stops later writes. Review `QUICKCART_CREATE_ALL_CATEGORIES_SUMMARY` after all 20 succeed; it reports requested, proposed, created, skipped, failed, per-category final counts, and verification status.

### Recover safely after a failed or uncertain run

Do not reset `runnerCreateStop` just to rerun the folder. While the lock is set, use read-only authenticated GET requests first:

1. `GET {{baseUrl}}/api/admin/categories?page=1&limit=50` to confirm the 20 current parent IDs.
2. For each parent in the iteration JSON, fetch all children with `GET {{baseUrl}}/api/admin/subcategories?parentCategory=<ObjectId>&page=1&limit=50`, plus the active and inactive filters `&isActive=true` and `&isActive=false`.
3. Compare the original 13 records by ObjectId, name, status, and parent against `category-subcategory-catalog-review.json`. Compare every proposed name in that parent’s `bulkSubcategoryBody` against the live result. Record current total, active, and inactive counts for all 20 categories.
4. If any new records exist, do not rerun the original data file. Reconcile which proposed names are present, prepare a reviewed continuation body containing only missing names, and update that category’s expected counts. Obtain approval for that continuation before running it. Existing successful categories should be excluded.
5. Only if you confirm by live reads that no proposed records were created, all 13 original records and statuses are intact, and every category matches the original baseline may you set `runnerCreateStop` back to `false` and reset the per-iteration state (`iterationPreflightPassed=false`, `iterationDryRunPassed=false`, `iterationApproval` blank, `iterationCreationResponseVerified=false`). Keep `catalogCreationApproved=APPROVE` only if the catalog approval remains current.

The exported environment starts with `runnerCreateStop=false` only for a fresh, reconciled setup. Do not import that default over an existing environment whose lock is `true` until you have completed the read-only reconciliation. If you cannot establish the outcome of a request, leave the lock set and share the GET results for a reviewed continuation; do not blindly retry.

The mock behavioral suite is run with:

```powershell
node --test D:\QuickCart\server\postman	ests\category-subcategory-runner.test.cjs
```

This suite uses mocked Postman objects and API responses; it never sends requests to the database. No migration or seed command is part of this workflow.
