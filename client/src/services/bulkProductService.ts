import api from "./api";
import { invalidatePublicCache } from "./queryCache";

export type BulkMode = "admin" | "vendor";
export type BulkProductFilters = {
  page?: number;
  limit?: number;
  search?: string;
  vendorId?: string;
  categoryId?: string;
  subCategoryId?: string;
  isActive?: "true" | "false";
};

const endpoint = (mode: BulkMode) => mode === "admin" ? "/admin/products/bulk" : "/products/vendor/bulk";

export const getBulkProducts = async (mode: BulkMode, filters: BulkProductFilters = {}) =>
  (await api.get(endpoint(mode), { params: filters })).data;

export const previewBulkProductChanges = async (mode: BulkMode, request: Record<string, unknown>) => {
  const response = await api.post(`${endpoint(mode)}/preview`, request);
  return response.data;
};

export const previewBulkInventoryFile = async (mode: BulkMode, file: File, confirmations: { confirmInventory: boolean; confirmVendorAuthorization: boolean; authorizationReference?: string }) => {
  const form = new FormData();
  form.append("file", file);
  form.append("confirmInventory", String(confirmations.confirmInventory));
  form.append("confirmVendorAuthorization", String(confirmations.confirmVendorAuthorization));
  if (confirmations.authorizationReference) form.append("authorizationReference", confirmations.authorizationReference);
  return (await api.post(`${endpoint(mode)}/preview`, form)).data;
};

export const applyBulkProductChanges = async (mode: BulkMode, request: Record<string, unknown>) => {
  const response = await api.post(`${endpoint(mode)}/apply`, request);
  if (response.data?.totals?.updated > 0) {
    invalidatePublicCache(["Products", "Categories", "HomepageSections", "SearchResults"]);
  }
  return response.data;
};
