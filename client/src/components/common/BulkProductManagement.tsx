import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { getCategories, getSubcategories } from "../../services/productService";
import { getAdminVendors } from "../../services/adminService";
import {
  applyBulkProductChanges,
  getBulkProducts,
  previewBulkInventoryFile,
  previewBulkProductChanges,
  type BulkMode,
  type BulkProductFilters,
} from "../../services/bulkProductService";
import type { Category } from "../../types/product";
import "./BulkProductManagement.css";

type BulkVariant = { _id: string; quantity: number; unit: string; price: number; stock: number; isActive: boolean; inventoryVerified: boolean };
type BulkProduct = { _id: string; name: string; brand?: string; category: Category | string; subCategory?: Category | string | null; vendor: any; isActive: boolean; vendorAuthorizationConfirmed: boolean; variants: BulkVariant[] };
type Operation = { productId: string; isActive?: boolean; confirmVendorAuthorization?: boolean; vendorAuthorizationReference?: string; variants?: Array<{ variantId: string; stock?: number; isActive?: boolean; inventoryVerified?: boolean; inventoryEvidenceReference?: string }> };
type PendingPreview = { operations: Operation[]; approvalHash: string | null; totals: { requested: number; eligible: number; skipped: number; failed: number }; failures: Array<{ productId: string; message: string }>; preview: Array<{ productId: string; active: boolean; variants: Array<{ variantId: string; stock: number; isActive: boolean; inventoryVerified: boolean }> }> };
type Props = { mode: BulkMode };

const pageSize = 25;
const errorMessage = (error: unknown) => axios.isAxiosError(error) ? error.response?.data?.message || error.message : error instanceof Error ? error.message : "Bulk operation failed.";

const BulkProductManagement = ({ mode }: Props) => {
  const [products, setProducts] = useState<BulkProduct[]>([]);
  const productCache = useRef(new Map<string, BulkProduct>());
  const [categories, setCategories] = useState<Category[]>([]);
  const [subcategories, setSubcategories] = useState<Category[]>([]);
  const [vendors, setVendors] = useState<Array<{ _id: string; name?: string; shopName?: string }>>([]);
  const [filters, setFilters] = useState<BulkProductFilters>({ page: 1, limit: pageSize });
  const [pageCount, setPageCount] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatchingCount, setAllMatchingCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<PendingPreview | null>(null);
  const [previewRequest, setPreviewRequest] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [inventoryFile, setInventoryFile] = useState<File | null>(null);
  const [stockValue, setStockValue] = useState("");
  const [inventoryEvidenceReference, setInventoryEvidenceReference] = useState("");
  const [confirmInventory, setConfirmInventory] = useState(false);
  const [confirmVendorAuthorization, setConfirmVendorAuthorization] = useState(false);
  const [authorizationReference, setAuthorizationReference] = useState("");
  const [lastResult, setLastResult] = useState<any>(null);

  const fetchProducts = useCallback(async (nextFilters = filters) => {
    setLoading(true);
    setError("");
    try {
      const response = await getBulkProducts(mode, nextFilters);
      const rows = response.data || [];
      for (const row of rows as BulkProduct[]) productCache.current.set(row._id, row);
      setProducts(rows);
      setPageCount(response.pagination?.totalPages || 1);
      setTotalItems(response.pagination?.totalItems || 0);
    } catch (caught) { setError(errorMessage(caught)); }
    finally { setLoading(false); }
  }, [filters, mode]);

  useEffect(() => { void fetchProducts(); }, [fetchProducts]);
  useEffect(() => {
    getCategories().then((response) => setCategories(response.data || [])).catch(() => setCategories([]));
    if (mode === "admin") getAdminVendors(1, 100).then((response) => setVendors(response.data || [])).catch(() => setVendors([]));
  }, [mode]);
  useEffect(() => {
    const categoryId = filters.categoryId;
    if (!categoryId) { setSubcategories([]); return; }
    getSubcategories(categoryId).then((response) => setSubcategories(response.data || [])).catch(() => setSubcategories([]));
  }, [filters.categoryId]);

  const visibleIds = useMemo(() => products.map((product) => product._id), [products]);
  const selectedCount = selected.size;
  const updateFilter = (key: keyof BulkProductFilters, value: string) => {
    setSelected(new Set()); setAllMatchingCount(null);
    setFilters((current) => ({ ...current, [key]: value || undefined, page: 1 }));
  };
  const toggleOne = (id: string) => setSelected((current) => {
    const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); setAllMatchingCount(null); return next;
  });
  const selectVisible = () => setSelected((current) => {
    const next = new Set(current); for (const id of visibleIds) next.add(id); setAllMatchingCount(null); return next;
  });
  const clearSelection = () => { setSelected(new Set()); setAllMatchingCount(null); };

  const selectAllMatching = async () => {
    setSelectingAll(true); setError("");
    try {
      const ids = new Set<string>();
      let page = 1, pages = 1;
      do {
        const response = await getBulkProducts(mode, { ...filters, page, limit: 100 });
        for (const product of response.data as BulkProduct[]) { ids.add(product._id); productCache.current.set(product._id, product); }
        pages = response.pagination?.totalPages || 1;
        page += 1;
      } while (page <= pages);
      setSelected(ids); setAllMatchingCount(ids.size);
      setNotice(`Selected all ${ids.size} products matching the current filters.`);
    } catch (caught) { setError(errorMessage(caught)); }
    finally { setSelectingAll(false); }
  };

  const startPreview = async (request: Record<string, unknown>) => {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await previewBulkProductChanges(mode, request);
      setPreview(result); setPreviewRequest({ ...request, operations: result.operations || request.operations });
    } catch (caught) { setError(errorMessage(caught)); }
    finally { setBusy(false); }
  };

  const makeOperations = (action: "stock" | "activate" | "deactivate" | "activateVariants" | "deactivateVariants") => {
    if (!selected.size) throw new Error("Select products first.");
    if (selected.size > 6000) throw new Error("Process at most 6,000 products in one approval batch.");
    if (action === "stock" && !stockValue.trim()) throw new Error("Enter a stock quantity before previewing a stock update.");
    if ((action === "activate" || action === "activateVariants" || (action === "stock" && Number(stockValue) > 0)) && !confirmVendorAuthorization) throw new Error("Confirm vendor authorization before enabling stock or product availability.");
    if (action === "stock" && (!Number.isInteger(Number(stockValue)) || Number(stockValue) < 0)) throw new Error("Enter a nonnegative whole-number stock quantity.");
    if (action === "stock" && Number(stockValue) > 0 && (!confirmInventory || !inventoryEvidenceReference.trim())) throw new Error("Confirm inventory and enter its evidence reference before applying positive stock.");
    const byId = new Map(products.map((product) => [product._id, product]));
    const operations: Operation[] = [...selected].map((productId) => {
      const product = productCache.current.get(productId) || byId.get(productId);
      if (!product) throw new Error("The selected product is not loaded. Refresh the current filter selection.");
      const operation: Operation = { productId };
      if (["activate", "activateVariants", "stock"].includes(action) && confirmVendorAuthorization) {
        operation.confirmVendorAuthorization = true;
        if (authorizationReference.trim()) operation.vendorAuthorizationReference = authorizationReference.trim();
      }
      if (action === "activate") {
        operation.isActive = true;
        operation.variants = product.variants.map((variant) => ({ variantId: variant._id, isActive: variant.stock > 0 && variant.inventoryVerified }));
      } else if (action === "deactivate") {
        operation.isActive = false;
        operation.variants = product.variants.map((variant) => ({ variantId: variant._id, isActive: false }));
      } else if (action === "activateVariants") {
        operation.variants = product.variants.map((variant) => ({ variantId: variant._id, isActive: true }));
      } else if (action === "deactivateVariants") {
        operation.variants = product.variants.map((variant) => ({ variantId: variant._id, isActive: false }));
      } else {
        const stock = Number(stockValue);
        operation.variants = product.variants.map((variant) => ({
          variantId: variant._id,
          stock,
          inventoryVerified: stock > 0 ? true : false,
          ...(stock > 0 ? { inventoryEvidenceReference: inventoryEvidenceReference.trim() } : {}),
          ...(stock === 0 ? { isActive: false } : {}),
        }));
      }
      return operation;
    });
    return operations;
  };

  const beginAction = (action: "stock" | "activate" | "deactivate" | "activateVariants" | "deactivateVariants") => {
    try { void startPreview({ operations: makeOperations(action), authorizationReference: authorizationReference.trim() || undefined }); }
    catch (caught) { setError(errorMessage(caught)); }
  };

  const previewFile = async () => {
    if (!inventoryFile) { setError("Choose a CSV or JSON inventory file."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const validated = await previewBulkInventoryFile(mode, inventoryFile, { confirmInventory, confirmVendorAuthorization, authorizationReference: authorizationReference.trim() || undefined });
      setPreview(validated); setPreviewRequest({ operations: validated.operations || [], authorizationReference: authorizationReference.trim() || undefined });
    } catch (caught) { setError(errorMessage(caught)); }
    finally { setBusy(false); }
  };

  const applyPreview = async () => {
    if (!preview?.approvalHash || !previewRequest) return;
    setBusy(true); setError("");
    try {
      const result = await applyBulkProductChanges(mode, { ...previewRequest, approvalHash: preview.approvalHash });
      setLastResult(result);
      setNotice(`Bulk operation finished: ${result.totals.updated} updated, ${result.totals.skipped} skipped, ${result.totals.failed} failed.`);
      setPreview(null); setPreviewRequest(null); clearSelection(); setInventoryFile(null); setConfirmInventory(false); setConfirmVendorAuthorization(false);
      await fetchProducts();
    } catch (caught) { setError(errorMessage(caught)); }
    finally { setBusy(false); }
  };

  const downloadAudit = () => {
    if (!lastResult) return;
    const blob = new Blob([JSON.stringify(lastResult, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = `bulk-product-audit-${lastResult.auditId || Date.now()}.json`; anchor.click(); URL.revokeObjectURL(url);
  };

  return (
    <section className="bulk-product-management" aria-labelledby="bulk-product-title">
      <div className="bulk-product-heading">
        <div><h2 id="bulk-product-title">Bulk Product Management</h2><p>Preview, approve and audit stock and activation updates. Positive stock requires inventory evidence.</p></div>
        <span className="bulk-product-count">{totalItems.toLocaleString()} matching products</span>
      </div>
      <div className="bulk-product-filters">
        <label>Search<input value={filters.search || ""} onChange={(event) => updateFilter("search", event.target.value)} placeholder="Product or brand" /></label>
        {mode === "admin" && <label>Vendor<select value={filters.vendorId || ""} onChange={(event) => updateFilter("vendorId", event.target.value)}><option value="">All vendors</option>{vendors.map((vendor) => <option key={vendor._id} value={vendor._id}>{vendor.shopName || vendor.name || vendor._id}</option>)}</select></label>}
        <label>Main category<select value={filters.categoryId || ""} onChange={(event) => updateFilter("categoryId", event.target.value)}><option value="">All categories</option>{categories.map((category) => <option key={category._id} value={category._id}>{category.name}</option>)}</select></label>
        <label>Subcategory<select value={filters.subCategoryId || ""} disabled={!filters.categoryId} onChange={(event) => updateFilter("subCategoryId", event.target.value)}><option value="">All subcategories</option>{subcategories.map((category) => <option key={category._id} value={category._id}>{category.name}</option>)}</select></label>
        <label>Status<select value={filters.isActive || ""} onChange={(event) => updateFilter("isActive", event.target.value)}><option value="">All</option><option value="true">Active</option><option value="false">Inactive</option></select></label>
      </div>
      <div className="bulk-product-toolbar">
        <button type="button" onClick={selectVisible} disabled={!products.length}>Select visible</button>
        <button type="button" onClick={() => void selectAllMatching()} disabled={selectingAll || !totalItems}>{selectingAll ? "Selecting…" : "Select all matching"}</button>
        <button type="button" onClick={clearSelection} disabled={!selectedCount}>Clear selection</button>
        <span>{selectedCount.toLocaleString()} selected{allMatchingCount !== null ? " (all matching)" : ""}</span>
      </div>
      <div className="bulk-product-authorization">
        <label className="bulk-product-check"><input type="checkbox" checked={confirmVendorAuthorization} onChange={(event) => setConfirmVendorAuthorization(event.target.checked)} /> I confirm authorization for the assigned catalog before enabling products or positive stock.</label>
        {mode === "admin" && <label>Vendor authorization reference<input value={authorizationReference} onChange={(event) => setAuthorizationReference(event.target.value)} placeholder="Required for admin activation" /></label>}
        <label className="bulk-product-check"><input type="checkbox" checked={confirmInventory} onChange={(event) => setConfirmInventory(event.target.checked)} /> I confirm submitted stock against inventory evidence.</label>
        <label>Inventory evidence reference<input value={inventoryEvidenceReference} onChange={(event) => setInventoryEvidenceReference(event.target.value)} placeholder="Count sheet, receipt, or internal reference" /></label>
      </div>
      <div className="bulk-product-actions">
        <label>Set stock for all variants<input type="number" min="0" step="1" value={stockValue} onChange={(event) => setStockValue(event.target.value)} /></label>
        <button type="button" onClick={() => beginAction("stock")} disabled={!selectedCount || busy}>Preview stock update</button>
        <button type="button" onClick={() => beginAction("activate")} disabled={!selectedCount || busy}>Preview activation</button>
        <button type="button" onClick={() => beginAction("deactivate")} disabled={!selectedCount || busy}>Preview deactivation</button>
        <button type="button" onClick={() => beginAction("activateVariants")} disabled={!selectedCount || busy}>Preview variant activation</button>
        <button type="button" onClick={() => beginAction("deactivateVariants")} disabled={!selectedCount || busy}>Preview variant deactivation</button>
      </div>
      <div className="bulk-product-upload"><label>Import verified stock (CSV/JSON)<input type="file" accept=".csv,.json,application/json,text/csv" onChange={(event) => setInventoryFile(event.target.files?.[0] || null)} /></label><button type="button" onClick={() => void previewFile()} disabled={!inventoryFile || busy}>Preview inventory file</button><small>Files must include productId, variantId and stock. Each approval is limited to 6,000 products; writes run in 100-product batches at up to 10 concurrent updates.</small></div>
      {error && <div className="bulk-product-message error" role="alert">{error}</div>}
      {notice && <div className="bulk-product-message success" role="status">{notice}</div>}
      {lastResult && <button className="bulk-product-audit-download" type="button" onClick={downloadAudit}>Download last audit report</button>}
      {loading ? <div className="bulk-product-loading">Loading products…</div> : products.length === 0 ? <div className="bulk-product-empty">No products match these filters.</div> : (
        <div className="bulk-product-table-wrap"><table className="bulk-product-table"><thead><tr><th>Select</th><th>Product</th><th>Category</th><th>Vendor</th><th>Status</th><th>Variants / stock</th></tr></thead><tbody>{products.map((product) => <tr key={product._id}>
          <td><input aria-label={`Select ${product.name}`} type="checkbox" checked={selected.has(product._id)} onChange={() => toggleOne(product._id)} /></td>
          <td><strong>{product.name}</strong>{product.brand && <small>{product.brand}</small>}</td>
          <td>{typeof product.category === "object" ? product.category.name : "—"}{typeof product.subCategory === "object" && product.subCategory ? <small>{product.subCategory.name}</small> : null}</td>
          <td>{typeof product.vendor === "object" ? product.vendor.shopName || product.vendor.name : "—"}</td>
          <td><span className={product.isActive ? "bulk-status active" : "bulk-status inactive"}>{product.isActive ? "Active" : "Inactive"}</span></td>
          <td>{product.variants.map((variant) => <small key={variant._id}>{variant.quantity} {variant.unit} · ₹{variant.price} · stock {variant.stock} · {variant.inventoryVerified ? "verified" : "unverified"}</small>)}</td>
        </tr>)}</tbody></table></div>
      )}
      <div className="bulk-product-pagination"><button type="button" disabled={(filters.page || 1) <= 1 || loading} onClick={() => setFilters((current) => ({ ...current, page: Math.max(1, (current.page || 1) - 1) }))}>Previous</button><span>Page {filters.page || 1} of {pageCount}</span><button type="button" disabled={(filters.page || 1) >= pageCount || loading} onClick={() => setFilters((current) => ({ ...current, page: (current.page || 1) + 1 }))}>Next</button></div>
      {preview && <div className="bulk-product-modal-backdrop" role="presentation"><section className="bulk-product-preview-modal" role="dialog" aria-modal="true" aria-labelledby="bulk-preview-title"><h3 id="bulk-preview-title">Review bulk changes</h3><p>Review the full preview before explicit approval. Nothing changes until you confirm this batch.</p><div className="bulk-preview-totals"><span>{preview.totals.eligible} eligible</span><span>{preview.totals.skipped} skipped</span><span>{preview.totals.failed} failed</span></div>{preview.failures?.length > 0 && <ul className="bulk-preview-errors">{preview.failures.slice(0, 12).map((failure, index) => <li key={`${failure.productId}-${index}`}>{failure.productId}: {failure.message}</li>)}</ul>}<div className="bulk-preview-sample">{preview.preview?.slice(0, 10).map((item) => <div key={item.productId}>{item.productId} · {item.variants.length} variants · {item.active ? "active" : "inactive"}</div>)}</div>{preview.approvalHash && <p className="bulk-preview-hash">Approval hash: <code>{preview.approvalHash}</code></p>}<div className="bulk-preview-actions"><button type="button" onClick={() => { setPreview(null); setPreviewRequest(null); }} disabled={busy}>Cancel</button><button type="button" onClick={() => void applyPreview()} disabled={busy || !preview.approvalHash || preview.totals.failed > 0}>{busy ? "Applying…" : "Approve and apply"}</button></div></section></div>}
    </section>
  );
};

export default BulkProductManagement;
