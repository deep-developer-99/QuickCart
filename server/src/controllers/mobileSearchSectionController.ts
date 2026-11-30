import { Request, Response } from "express";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { createMobileSearchSection, deleteMobileSearchSection, getAdminMobileSearchSections, getPublicMobileSearchSections, reorderMobileSearchSections, setMobileSearchSectionStatus, updateMobileSearchSection } from "../services/mobileSearchSectionService";

const fail = (res: Response, error: unknown, fallback: string) => {
  const value = error as { statusCode?: number; message?: string };
  res.status(value.statusCode || 500).json({ success: false, message: value.message || fallback });
};

export const getPublicMobileSearchSectionsController = async (_req: Request, res: Response) => {
  try { res.json({ success: true, data: await getPublicMobileSearchSections() }); }
  catch (error) { fail(res, error, "Failed to load mobile search sections."); }
};
export const getAdminMobileSearchSectionsController = async (_req: AuthenticatedRequest, res: Response) => {
  try { res.json({ success: true, data: await getAdminMobileSearchSections() }); }
  catch (error) { fail(res, error, "Failed to load mobile search section settings."); }
};
export const createAdminMobileSearchSectionController = async (req: AuthenticatedRequest, res: Response) => {
  try { res.status(201).json({ success: true, data: await createMobileSearchSection(req.body) }); }
  catch (error) { fail(res, error, "Failed to create mobile search section."); }
};
export const updateAdminMobileSearchSectionController = async (req: AuthenticatedRequest, res: Response) => {
  try { res.json({ success: true, data: await updateMobileSearchSection(String(req.params.id), req.body) }); }
  catch (error) { fail(res, error, "Failed to update mobile search section."); }
};
export const setAdminMobileSearchSectionStatusController = async (req: AuthenticatedRequest, res: Response) => {
  try { res.json({ success: true, data: await setMobileSearchSectionStatus(String(req.params.id), req.body?.isActive) }); }
  catch (error) { fail(res, error, "Failed to update mobile search section status."); }
};
export const reorderAdminMobileSearchSectionsController = async (req: AuthenticatedRequest, res: Response) => {
  try { res.json({ success: true, data: await reorderMobileSearchSections(req.body?.ids) }); }
  catch (error) { fail(res, error, "Failed to reorder mobile search sections."); }
};
export const deleteAdminMobileSearchSectionController = async (req: AuthenticatedRequest, res: Response) => {
  try { res.json({ success: true, data: await deleteMobileSearchSection(String(req.params.id)) }); }
  catch (error) { fail(res, error, "Failed to delete mobile search section."); }
};
