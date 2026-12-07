import { Router } from "express";

import {
  createProductController,
  getAllProductsController,
  getProductByIdController,
  getProductsByCategoryController,
  getVendorProductsController,
  updateProductController,
  deleteProductController,
  restoreProductController,
} from "../controllers/productController";

import authMiddleware from "../middleware/authMiddleware";
import upload from "../middleware/uploadMiddleware";
import inventoryUpload from "../middleware/inventoryUploadMiddleware";
import {
  applyBulkProductsController,
  getBulkProductAuditHistoryController,
  getVendorBulkProductsController,
  previewBulkProductsController,
} from "../controllers/bulkProductController";

const router = Router();

router.get("/", getAllProductsController);
router.get("/category/:categoryId", getProductsByCategoryController);
router.get("/vendor", authMiddleware("vendor"), getVendorProductsController);
router.get("/vendor/bulk", authMiddleware("vendor"), getVendorBulkProductsController);
router.get("/vendor/bulk/audits", authMiddleware("vendor"), getBulkProductAuditHistoryController);
router.post("/vendor/bulk/preview", authMiddleware("vendor"), inventoryUpload, previewBulkProductsController);
router.post("/vendor/bulk/apply", authMiddleware("vendor"), applyBulkProductsController);
router.post(
  "/",
  authMiddleware("vendor"),
  upload.single("image"),
  createProductController,
);
router.put("/:id/restore", authMiddleware("vendor"), restoreProductController);
router
  .route("/:id")
  .put(
    authMiddleware("vendor"),
    upload.single("image"),
    updateProductController,
  )
  .delete(authMiddleware("vendor"), deleteProductController);

router.get("/:id", getProductByIdController);

export default router;
