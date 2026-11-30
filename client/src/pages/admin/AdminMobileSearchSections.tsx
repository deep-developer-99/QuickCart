import axios from "axios";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createAdminMobileSearchSection, deleteAdminMobileSearchSection, getAdminMobileSearchSections, reorderAdminMobileSearchSections, setAdminMobileSearchSectionStatus } from "../../services/mobileSearchSectionService";
import type { AdminMobileSearchData, AdminMobileSearchSection } from "../../types/mobileSearchSection";
import "./AdminMobileSearchSections.css";

const errorText = (error: unknown) => axios.isAxiosError(error) ? error.response?.data?.message || "The request could not be completed." : error instanceof Error ? error.message : "The request could not be completed.";

export default function AdminMobileSearchSections() {
  const [data, setData] = useState<AdminMobileSearchData>({ subcategories: [], sections: [] });
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let mounted = true;
    getAdminMobileSearchSections().then(response => {
      if (!response.success) throw new Error("Could not load mobile search sections.");
      if (mounted) { setData(response.data); setError(""); }
    }).catch(e => { if (mounted) setError(errorText(e)); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);
  const refresh = useCallback(async () => {
    setError("");
    try { const response = await getAdminMobileSearchSections(); if (!response.success) throw new Error("Could not load mobile search sections."); setData(response.data); }
    catch (e) { setError(errorText(e)); }
  }, []);
  const activeCount = data.sections.filter(section => section.isActive).length;
  const selectedIds = useMemo(() => new Set(data.sections.map(section => section.subCategory?._id)), [data.sections]);
  const commit = async (action: () => Promise<{ success: boolean; data: AdminMobileSearchData }>, success: string) => {
    setBusy(true); setError(""); setFeedback("");
    try { const response = await action(); if (!response.success) throw new Error("Could not save mobile search sections."); setData(response.data); setFeedback(success); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const add = () => { if (!selected || busy) return; void commit(() => createAdminMobileSearchSection(selected, activeCount < 2), "Section added."); setSelected(""); };
  const move = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction; if (nextIndex < 0 || nextIndex >= data.sections.length || busy) return;
    const ordered = [...data.sections]; [ordered[index], ordered[nextIndex]] = [ordered[nextIndex], ordered[index]];
    void commit(() => reorderAdminMobileSearchSections(ordered.map(section => section._id)), "Display order saved.");
  };
  const remove = (section: AdminMobileSearchSection) => {
    if (busy || !window.confirm(`Remove ${section.subCategory?.name || "this section"} from mobile search?`)) return;
    void commit(() => deleteAdminMobileSearchSection(section._id), "Section removed.");
  };

  return <main className="admin-mobile-search-sections">
    <header><div><span className="amss-eyebrow">MOBILE APP</span><h1>Search Product Sections</h1><p>Choose up to two subcategories to feature when the mobile search is empty. Each section shows up to three eligible products.</p></div></header>
    <section className="amss-stats"><article><span>Configured sections</span><strong>{data.sections.length}</strong></article><article><span>Active sections</span><strong>{activeCount} / 2</strong></article></section>
    {error && <div className="amss-message error" role="alert">{error}<button onClick={() => void refresh()} disabled={loading}>Retry</button></div>}
    {feedback && <div className="amss-message" role="status">{feedback}</div>}
    {loading ? <p className="amss-empty">Loading mobile search settings…</p> : <div className="amss-grid">
      <section className="amss-card"><h2>Add a subcategory section</h2><p>Select an active subcategory with active, in-stock products.</p>
        <div className="amss-add"><select value={selected} onChange={event => setSelected(event.target.value)} disabled={busy}><option value="">Choose a subcategory</option>{data.subcategories.filter(item => !selectedIds.has(item._id)).map(item => <option key={item._id} value={item._id}>{item.name} · {item.parentCategory.name}</option>)}</select><button onClick={add} disabled={!selected || busy}>{activeCount < 2 ? "Add active section" : "Add inactive section"}</button></div>
        {activeCount >= 2 && <small>Both active slots are in use. New sections are saved inactive until a slot is available.</small>}
      </section>
      <section className="amss-card"><h2>Configured sections</h2>{data.sections.length ? <ol className="amss-list">{data.sections.map((section, index) => <li key={section._id}>
        <span className="amss-order">{index + 1}</span>{section.subCategory?.image ? <img src={section.subCategory.image} alt="" /> : <span className="amss-image-placeholder">▧</span>}
        <div className="amss-details"><strong>{section.subCategory?.name || "Unavailable subcategory"}</strong><small>{section.subCategory?.parentCategory?.name || "Parent category unavailable"}</small></div>
        <div className="amss-reorder"><button aria-label="Move up" onClick={() => move(index, -1)} disabled={busy || index === 0}>↑</button><button aria-label="Move down" onClick={() => move(index, 1)} disabled={busy || index === data.sections.length - 1}>↓</button></div>
        <label className="amss-toggle"><input type="checkbox" checked={section.isActive} disabled={busy || (!section.isActive && activeCount >= 2)} onChange={event => void commit(() => setAdminMobileSearchSectionStatus(section._id, event.target.checked), "Section status saved.")} /><span>{section.isActive ? "Active" : "Inactive"}</span></label>
        <button className="amss-remove" onClick={() => remove(section)} disabled={busy}>Remove</button>
      </li>)}</ol> : <p className="amss-empty">No search product sections configured.</p>}</section>
    </div>}
  </main>;
}
