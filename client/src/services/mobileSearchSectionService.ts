import api from "./api";
import type { AdminMobileSearchData } from "../types/mobileSearchSection";

const path = "/admin/mobile-search-sections";
export const getAdminMobileSearchSections = async () => (await api.get<{ success: boolean; data: AdminMobileSearchData }>(path)).data;
export const createAdminMobileSearchSection = async (subCategoryId: string, isActive: boolean) => (await api.post(path, { subCategoryId, isActive })).data as { success: boolean; data: AdminMobileSearchData };
export const updateAdminMobileSearchSection = async (id: string, subCategoryId: string, isActive: boolean, displayOrder: number) => (await api.put(`${path}/${id}`, { subCategoryId, isActive, displayOrder })).data as { success: boolean; data: AdminMobileSearchData };
export const setAdminMobileSearchSectionStatus = async (id: string, isActive: boolean) => (await api.patch(`${path}/${id}/status`, { isActive })).data as { success: boolean; data: AdminMobileSearchData };
export const reorderAdminMobileSearchSections = async (ids: string[]) => (await api.put(`${path}/reorder`, { ids })).data as { success: boolean; data: AdminMobileSearchData };
export const deleteAdminMobileSearchSection = async (id: string) => (await api.delete(`${path}/${id}`)).data as { success: boolean; data: AdminMobileSearchData };
