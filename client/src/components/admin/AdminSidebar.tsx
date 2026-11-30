import ManagementNavigation from "../management/ManagementNavigation";
import { NavLink, useNavigate } from "react-router-dom";
import { logout, LogoutServiceError } from "../../services/authService";

import "./AdminSidebar.css";

const AdminSidebar = () => {
  const navigate = useNavigate();

  const handleLogout = async () => {
    try {
      await logout();
      navigate("/admin/login", { replace: true });
    } catch (error) {
      console.error("Admin logout error:", error);
      if (error instanceof LogoutServiceError && error.backendLoggedOut) navigate("/admin/login", { replace: true });
    }
  };

  const navItems = [
    { to: "/admin/dashboard", label: "Dashboard", icon: "▦" },
    { to: "/admin/users", label: "Manage Users", icon: "👥" },
    { to: "/admin/vendors", label: "Manage Vendors", icon: "🏪" },
    { to: "/admin/products", label: "Manage Products", icon: "📦" },
    { to: "/admin/categories", label: "Categories", icon: "🗂️" },
    { to: "/admin/subcategories", label: "Subcategories", icon: "↳" },
    { to: "/admin/homepage-sections", label: "Homepage Sections", icon: "▦" },
    { to: "/admin/mobile-search-sections", label: "Mobile Search Sections", icon: "🔎" },
    { to: "/admin/mobile-category-navigation", label: "Mobile Category Navigation", icon: "📱" },
    { to: "/admin/banners", label: "Banners", icon: "🖼️" },
    { to: "/admin/mobile-banners", label: "Mobile App Banners", icon: "📱" },
    { to: "/admin/offers", label: "Offers & Notifications", icon: "🎁" },
    { to: "/admin/orders", label: "Manage Orders", icon: "🛒" },
    { to: "/admin/theme", label: "Theme Settings", icon: "🎨" },
    { to: "/admin/promotional-banners", label: "Promotional Banners", icon: "📣" },
    { to: "/admin/footer", label: "Footer Management", icon: "🧾" },
    { to: "/admin/search-suggestions", label: "Search Suggestions", icon: "🔎" },
  ];

  return (
    <ManagementNavigation
      role="admin"
      brand={
        <div className="admin-sidebar-brand">
          <div className="admin-sidebar-logo">⚡</div>
          <div>
            <strong>QuickCart</strong>
            <span>Admin Panel</span>
          </div>
        </div>
      }
    >

      <div className="admin-sidebar-menu">
        <div className="admin-sidebar-divider" />

        <p className="admin-sidebar-label">MENU</p>

        <nav className="admin-sidebar-nav">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/admin/dashboard"}
              className={({ isActive }) =>
                `admin-sidebar-link${isActive ? " active" : ""}`
              }
            >
              <span className="admin-sidebar-icon">{item.icon}</span>
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
      </div>

      <div className="admin-sidebar-bottom">
        <div className="admin-account">
          <span className="admin-account-dot" />
          <div>
            <strong>Admin account</strong>
            <span>Currently logged in</span>
          </div>
        </div>

        <button
          type="button"
          className="admin-sidebar-logout"
          onClick={handleLogout}
        >
          <span>↪</span>
          Logout
        </button>
      </div>
    </ManagementNavigation>
  );
};

export default AdminSidebar;
