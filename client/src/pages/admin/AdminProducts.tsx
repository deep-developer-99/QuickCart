import { useEffect, useState } from "react";
import axios from "axios";

import { getAdminProducts } from "../../services/adminService";
import Pagination from "../../components/common/Pagination";
import ProductImage from "../../components/user/ProductImage";
import BulkProductManagement from "../../components/common/BulkProductManagement";

import "./AdminProducts.css";

interface AdminProduct {
  _id: string;
  name: string;
  brand?: string;
  description: string;
  image?: string | null;
  variants?: Array<{ _id: string; quantity: number; unit: string; price: number; discountPrice?: number; stock: number; isActive: boolean }>;
  category:
    | {
        _id: string;
        name: string;
        image?: string;
      }
    | string;
  vendor:
    | {
        _id: string;
        name?: string;
        shopName?: string;
        email?: string;
      }
    | string;
  isActive: boolean;
  createdAt: string;
}

const AdminProducts = () => {
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);

  const fetchProducts = async (requestedPage = page) => {
    try {
      setIsLoading(true);
      setError("");

      const response = await getAdminProducts(requestedPage, 10);

      if (response?.success) {
        setProducts(response.data || []);
        setTotalPages(response.pagination?.totalPages || 1);
        if (requestedPage > (response.pagination?.totalPages || 1)) setPage(response.pagination?.totalPages || 1);
        setTotalItems(response.pagination?.totalItems || 0);
      } else {
        setError("Failed to load products.");
      }
    } catch (error: unknown) {
      console.error("Get admin products error:", error);

      if (axios.isAxiosError(error)) {
        setError(error.response?.data?.message || "Failed to load products.");
      } else {
        setError("Failed to load products.");
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchProducts();
  }, [page]);

  if (isLoading) {
    return (
      <div className="admin-products-page">
        <div className="admin-products-loading">Loading products...</div>
      </div>
    );
  }

  return (
    <div className="admin-products-page">
      <div className="admin-products-container">
        <div className="admin-page-header">
          <div>
            <h1>Manage Products</h1>
            <p>View products added by QuickCart vendors.</p>
          </div>

          <div className="admin-count">
            {totalItems} {totalItems === 1 ? "Product" : "Products"}
          </div>
        </div>

        {error && <div className="admin-page-error">{error}</div>}

        <BulkProductManagement mode="admin" />

        {products.length === 0 ? (
          <div className="admin-empty">
            <div>📦</div>
            <h3>No Products Found</h3>
            <p>There are no products available.</p>
          </div>
        ) : (
          <div className="admin-products-grid">
            {products.map((product) => {
              const category =
                typeof product.category === "object"
                  ? product.category.name
                  : "N/A";

              const vendor =
                typeof product.vendor === "object"
                  ? product.vendor.shopName || product.vendor.name
                  : "N/A";

              const activeVariants = product.variants?.filter((variant) => variant.isActive) ?? [];

              return (
                <div className="admin-product-card" key={product._id}>
                  <div className="admin-product-image-wrapper">
                    <ProductImage name={product.name} image={product.image} alt={product.name} className="admin-product-image" />

                    <span
                      className={`product-active-badge ${
                        product.isActive ? "active" : "inactive"
                      }`}
                    >
                      {product.isActive ? "Active" : "Inactive"}
                    </span>
                  </div>

                  <div className="admin-product-content">
                    <h3>{product.name}</h3>
                    {product.brand && <p className="admin-product-brand">{product.brand}</p>}

                    <p className="admin-product-description">
                      {product.description}
                    </p>

                    <div className="admin-product-price">{activeVariants.map((variant) => <p key={variant._id}>{variant.quantity} {variant.unit}: {variant.discountPrice != null && variant.discountPrice < variant.price ? <><strong>{String.fromCharCode(0x20b9)}{variant.discountPrice}</strong> <del>{String.fromCharCode(0x20b9)}{variant.price}</del></> : <strong>{String.fromCharCode(0x20b9)}{variant.price}</strong>}</p>)}</div>

                    <div className="admin-product-details">
                      {product.variants?.length ? <div className="admin-product-variants"><span>Variants</span><strong>{product.variants.filter((variant) => variant.isActive).map((variant) => `${variant.quantity} ${variant.unit}`).join(" · ")}</strong></div> : null}
                      <div>
                        <span>Category</span>
                        <strong>{category}</strong>
                      </div>

                      <div>
                        <span>Stock</span>
                        <strong>{activeVariants.reduce((sum, variant) => sum + variant.stock, 0)}</strong>
                      </div>

                      <div>
                        <span>Vendor</span>
                        <strong>{vendor}</strong>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <Pagination currentPage={page} totalPages={totalPages} totalItems={totalItems} onPageChange={setPage} />
      </div>
    </div>
  );
};

export default AdminProducts;
