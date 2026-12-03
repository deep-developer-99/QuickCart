import axios from "axios";
import { useCallback, useEffect, useMemo, useState } from "react";
import SubcategoryImage from "../../components/user/SubcategoryImage";
import { createAdminMobileSearchSection, deleteAdminMobileSearchSection, getAdminMobileSearchSections, reorderAdminMobileSearchSections, setAdminMobileSearchSectionStatus, updateAdminMobileSearchSection } from "../../services/mobileSearchSectionService";
import type { AdminMobileSearchData, AdminMobileSearchSection } from "../../types/mobileSearchSection";
import { getCategoryCatalog } from "../../services/productService";
import type { CategoryCatalogItem } from "../../types/product";
import "./AdminMobileSearchSections.css";

const errorText = (error: unknown) => axios.isAxiosError(error) ? error.response?.data?.message || "The request could not be completed." : error instanceof Error ? error.message : "The request could not be completed.";

export default function AdminMobileSearchSections() {
  const [data, setData] = useState<AdminMobileSearchData>({ subcategories: [], sections: [] });
  const [categories, setCategories] = useState<CategoryCatalogItem[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [selectedSubcategoryId, setSelectedSubcategoryId] = useState("");
  const [editingSection, setEditingSection] = useState<AdminMobileSearchSection | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let mounted = true;
    Promise.all([getAdminMobileSearchSections(), getCategoryCatalog()]).then(([response, categoryResponse]) => {
      if (!response.success || !categoryResponse.success) throw new Error("Could not load mobile search settings.");
      if (mounted) { setData(response.data); setCategories(categoryResponse.data.filter(category => category.isActive)); setError(""); }
    }).catch(e => { if (mounted) setError(errorText(e)); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);
  const refresh = useCallback(async () => {
    setError("");
    try {
      const [response, categoryResponse] = await Promise.all([getAdminMobileSearchSections(), getCategoryCatalog()]);
      if (!response.success || !categoryResponse.success) throw new Error("Could not load mobile search settings.");
      setData(response.data);
      setCategories(categoryResponse.data.filter(category => category.isActive));
    }
    catch (e) { setError(errorText(e)); }
  }, []);
  const activeCount = data.sections.filter(section => section.isActive).length;
  const commit = async (action: () => Promise<{ success: boolean; data: AdminMobileSearchData }>, success: string) => {
    setBusy(true); setError(""); setFeedback("");
    try { const response = await action(); if (!response.success) throw new Error("Could not save mobile search sections."); setData(response.data); setFeedback(success); return true; }
    catch (e) { setError(errorText(e)); return false; }
    finally { setBusy(false); }
  };
  const eligibleSubcategoryIds = useMemo(() => new Set(data.subcategories.map(item => item._id)), [data.subcategories]);
  const selectedCategory = categories.find(category => category._id === selectedCategoryId);
  const availableSubcategories = (selectedCategory?.subcategories ?? []).filter(subcategory =>
    eligibleSubcategoryIds.has(subcategory._id) &&
    (!data.sections.some(section => section.subCategory?._id === subcategory._id) || editingSection?.subCategory?._id === subcategory._id),
  );
  const selectMainCategory = (categoryId: string) => {
    setSelectedCategoryId(categoryId);
    setSelectedSubcategoryId("");
  };
  const resetSelection = () => {
    setSelectedCategoryId("");
    setSelectedSubcategoryId("");
    setEditingSection(null);
  };
  const add = async () => {
    if (!selectedCategoryId || !selectedSubcategoryId || busy || activeCount >= 2) return;
    const saved = await commit(() => createAdminMobileSearchSection(selectedSubcategoryId, true), "Section added.");
    if (saved) resetSelection();
  };
  const beginEdit = (section: AdminMobileSearchSection) => {
    const parentCategoryId = section.subCategory?.parentCategory?._id;
    if (!parentCategoryId || !section.subCategory) return;
    setEditingSection(section);
    setSelectedCategoryId(parentCategoryId);
    setSelectedSubcategoryId(section.subCategory._id);
    setError("");
    setFeedback("");
  };
  const saveEdit = async () => {
    if (!editingSection || !selectedCategoryId || !selectedSubcategoryId || busy) return;
    const saved = await commit(() => updateAdminMobileSearchSection(editingSection._id, selectedSubcategoryId, editingSection.isActive, editingSection.displayOrder), "Section updated.");
    if (saved) resetSelection();
  };
  const move = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction; if (nextIndex < 0 || nextIndex >= data.sections.length || busy) return;
    const ordered = [...data.sections]; [ordered[index], ordered[nextIndex]] = [ordered[nextIndex], ordered[index]];
    void commit(() => reorderAdminMobileSearchSections(ordered.map(section => section._id)), "Display order saved.");
  };
  const remove = (section: AdminMobileSearchSection) => {
    if (busy || !window.confirm(`Remove ${section.subCategory?.name || "this section"} from mobile search?`)) return;
    void commit(() => deleteAdminMobileSearchSection(section._id), "Section removed.");
    if (editingSection?._id === section._id) resetSelection();
  };

  return <main className="admin-mobile-search-sections">
    <header><div><span className="amss-eyebrow">MOBILE APP</span><h1>Search Product Sections</h1><p>Choose up to two subcategories to feature when the mobile search is empty. Each section shows up to three eligible products.</p></div></header>
    <section className="amss-stats"><article><span>Configured sections</span><strong>{data.sections.length}</strong></article><article><span>Active sections</span><strong>{activeCount} / 2</strong></article></section>
    {error && <div className="amss-message error" role="alert">{error}<button onClick={() => void refresh()} disabled={loading}>Retry</button></div>}
    {feedback && <div className="amss-message" role="status">{feedback}</div>}
    {loading ? <p className="amss-empty">Loading mobile search settings…</p> : <div className="amss-grid">
      <section className="amss-card"><h2>{editingSection ? "Edit search section" : "Add a subcategory section"}</h2><p>Select an active subcategory with active, in-stock products.</p>
        <div className="amss-add">
          <div className="amss-selector-row">
            <label className="amss-field">Main Category
              <select value={selectedCategoryId} onChange={event => selectMainCategory(event.target.value)} disabled={busy} title={selectedCategory?.name}>
                <option value="">Select main category</option>
                {categories.map(category => <option key={category._id} value={category._id}>{category.name}</option>)}
              </select>
            </label>
            <label className="amss-field">Subcategory
              <select value={selectedSubcategoryId} onChange={event => setSelectedSubcategoryId(event.target.value)} disabled={!selectedCategoryId || busy} title={availableSubcategories.find(item => item._id === selectedSubcategoryId)?.name}>
                <option value="">Select subcategory</option>
                {availableSubcategories.map(subcategory => <option key={subcategory._id} value={subcategory._id}>{subcategory.name}</option>)}
              </select>
            </label>
          </div>
          <div className="amss-form-actions">
            <button onClick={() => void (editingSection ? saveEdit() : add())} disabled={!selectedCategoryId || !selectedSubcategoryId || busy || (!editingSection && activeCount >= 2)}>{editingSection ? "Save Changes" : "Add active section"}</button>
            {editingSection && <button className="amss-cancel" onClick={resetSelection} disabled={busy}>Cancel</button>}
            {!editingSection && activeCount >= 2 && <small>Both active slots are in use. Deactivate a section before adding another.</small>}
          </div>
        </div>
      </section>
      <section className="amss-card"><h2>Configured sections</h2>{data.sections.length ? <ol className="amss-list">{data.sections.map((section, index) => <li key={section._id}>
        <span className="amss-order">{index + 1}</span>{section.subCategory ? <SubcategoryImage name={section.subCategory.name} image={section.subCategory.image} className="amss-image-placeholder" lazy={false} optimize={false} /> : <span className="amss-image-placeholder">??</span>}
        <div className="amss-details"><strong>{section.subCategory?.name || "Unavailable subcategory"}</strong><small>{section.subCategory?.parentCategory?.name || "Parent category unavailable"}</small></div>
        <button className="amss-edit" onClick={() => beginEdit(section)} disabled={busy || !section.subCategory?.parentCategory?._id}>Edit</button>
        <div className="amss-reorder"><button aria-label="Move up" onClick={() => move(index, -1)} disabled={busy || index === 0}>↑</button><button aria-label="Move down" onClick={() => move(index, 1)} disabled={busy || index === data.sections.length - 1}>↓</button></div>
        <label className="amss-toggle"><input type="checkbox" checked={section.isActive} disabled={busy || (!section.isActive && activeCount >= 2)} onChange={event => void commit(() => setAdminMobileSearchSectionStatus(section._id, event.target.checked), "Section status saved.")} /><span>{section.isActive ? "Active" : "Inactive"}</span></label>
        <button className="amss-remove" onClick={() => remove(section)} disabled={busy}>Remove</button>
      </li>)}</ol> : <p className="amss-empty">No search product sections configured.</p>}</section>
    </div>}
  </main>;
}
