import { Response } from "express";
import type { AuthenticatedRequest } from "../middleware/authMiddleware";
import {
  applyBulkProductChanges,
  getBulkProductAuditHistory,
  getBulkProducts,
  parseInventoryUpload,
  previewBulkProductChanges,
  type BulkActor,
  type BulkChangeRequest,
} from "../services/bulkProductService";

const actorFrom = (request: AuthenticatedRequest): BulkActor => {
  if (!request.user || (request.user.role !== "admin" && request.user.role !== "vendor")) {
    throw Object.assign(new Error("Authentication required."), { statusCode: 401 });
  }
  return { id: request.user.id, role: request.user.role };
};

const sendError = (response: Response, error: unknown, fallback: string) => {
  const candidate = error as { statusCode?: number; message?: string };
  const status = candidate.statusCode || 500;
  response.status(status).json({ success: false, message: candidate.message || fallback });
};

const readRequest = (request: AuthenticatedRequest): BulkChangeRequest => {
  if (request.file) {
    const parsed = parseInventoryUpload(request.file.buffer, request.file.originalname);
    const confirmVendorAuthorization = request.body?.confirmVendorAuthorization === "true";
    const confirmInventory = request.body?.confirmInventory === "true";
    const authorizationReference = String(request.body?.authorizationReference || parsed.authorizationReference || "").trim();
    return {
      ...parsed,
      ...(authorizationReference ? { authorizationReference } : {}),
      operations: parsed.operations.map((operation) => ({
        ...operation,
        ...(confirmVendorAuthorization ? { confirmVendorAuthorization: true } : {}),
        ...(authorizationReference ? { vendorAuthorizationReference: authorizationReference } : {}),
        variants: (operation.variants || []).map((variant) => ({
          ...variant,
          ...(variant.inventoryVerified === true ? { inventoryVerified: confirmInventory } : {}),
        })),
      })),
    };
  }
  return request.body as BulkChangeRequest;
};

export const getAdminBulkProductsController = async (request: AuthenticatedRequest, response: Response) => {
  try { response.status(200).json({ success: true, ...(await getBulkProducts(actorFrom(request), request.query)) }); }
  catch (error) { sendError(response, error, "Failed to load bulk product inventory."); }
};

export const getVendorBulkProductsController = async (request: AuthenticatedRequest, response: Response) => {
  try { response.status(200).json({ success: true, ...(await getBulkProducts(actorFrom(request), request.query)) }); }
  catch (error) { sendError(response, error, "Failed to load vendor bulk product inventory."); }
};

export const getBulkProductAuditHistoryController = async (request: AuthenticatedRequest, response: Response) => {
  try { response.status(200).json({ success: true, ...(await getBulkProductAuditHistory(actorFrom(request), request.query)) }); }
  catch (error) { sendError(response, error, "Failed to load bulk product audit history."); }
};

export const previewBulkProductsController = async (request: AuthenticatedRequest, response: Response) => {
  try {
    const preview = await previewBulkProductChanges(actorFrom(request), readRequest(request));
    response.status(preview.success ? 200 : 422).json(preview);
  } catch (error) { sendError(response, error, "Failed to validate the bulk product preview."); }
};

export const applyBulkProductsController = async (request: AuthenticatedRequest, response: Response) => {
  try {
    const result = await applyBulkProductChanges(actorFrom(request), request.body);
    response.status(result.success ? 200 : 207).json(result);
  } catch (error) { sendError(response, error, "Failed to apply the approved bulk product changes."); }
};
