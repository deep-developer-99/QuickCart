import { Request, Response } from "express";
import mongoose from "mongoose";

import { AuthenticatedRequest } from "../middleware/authMiddleware";
import {
  createProduct,
  getAllProducts,
  getVendorProducts,
  getVendorProductById,
  getProductById,
  getProductsByCategory,
  updateProduct,
  deleteProduct,
  restoreProduct,
} from "../services/productService";
import {
  deleteImageFromCloudinary,
  uploadImageToCloudinary,
} from "../services/cloudinaryService";

const readVariants = (value: unknown) => {
  if (value === undefined || value === "") return undefined;
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(parsed)) throw new Error("Variants must be a list");
  return parsed;
};

export const createProductController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Authentication required",
      });
      return;
    }

    const variants = readVariants(req.body.variants);
    if (!variants?.length) throw new Error("Add at least one product variant.");
    const uploadedImage = req.file
      ? await uploadImageToCloudinary(req.file.buffer, "quickcart/products")
      : undefined;

    try {
      const product = await createProduct(
        {
          name: String(req.body.name ?? "").trim(),
          brand: String(req.body.brand ?? "").trim() || undefined,
          description: String(req.body.description ?? "").trim(),
          ...(uploadedImage ? { image: uploadedImage.secure_url, imagePublicId: uploadedImage.public_id } : {}),
          variants,
          category: String(req.body.category ?? ""),
          subCategory: String(req.body.subCategory ?? "").trim() || null,
        },
        req.user.id,
      );

      res.status(201).json({
        success: true,
        message: "Product created successfully",
        data: product,
      });
    } catch (error) {
      if (uploadedImage) await deleteImageFromCloudinary(uploadedImage.public_id).catch(() => {
        console.error("Failed to clean up uploaded product image.");
      });
      throw error;
    }
  } catch (error) {
    console.error("Create product error:", error);

    res.status(400).json({
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to create product",
    });
  }
};

export const getAllProductsController = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { search, category, subCategory } = req.query;

    const products = await getAllProducts(
      search as string | undefined,
      category as string | undefined,
      req.query.page,
      req.query.limit,
      subCategory as string | undefined,
      typeof req.query.sort === 'string' ? req.query.sort as 'priceLow' | 'priceHigh' | 'az' | 'za' : undefined,
    );

    res.status(200).json({
      success: true,
      ...products,
    });
  } catch (error) {
    console.error("Get products error:", error);

    const statusCode = (error as { statusCode?: number })?.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      message: error instanceof Error ? error.message : "Failed to fetch products",
    });
  }
};

export const getProductByIdController = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { id } = req.params as { id: string };

    if (!id || !mongoose.isObjectIdOrHexString(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid product ID",
      });
      return;
    }

    const product = await getProductById(id);

    if (!product) {
      res.status(404).json({
        success: false,
        message: "Product not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: product,
    });
  } catch (error) {
    console.error(
      "Get product error:",
      error instanceof Error ? error.message : "Unknown error",
    );

    res.status(500).json({
      success: false,
      message: "Failed to fetch product",
    });
  }
};

export const getProductsByCategoryController = async (
  req: Request,
  res: Response,
): Promise<void> => {
  try {
    const { categoryId } = req.params as { categoryId: string };

    const products = await getProductsByCategory(
      categoryId,
      req.query.page,
      req.query.limit,
      typeof req.query.subCategory === "string" ? req.query.subCategory : undefined,
      typeof req.query.sort === "string" ? req.query.sort as "priceLow" | "priceHigh" | "az" | "za" : undefined,
    );

    res.status(200).json({
      success: true,
      ...products,
    });
  } catch (error) {
    console.error("Get products through category error:", error);

    res.status(404).json({
      success: false,
      message: error instanceof Error ? error.message : "Product not found",
    });
  }
};

export const getVendorProductsController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Authentication required",
      });
      return;
    }

    const products = await getVendorProducts(req.user.id, req.query.page, req.query.limit);

    res.status(200).json({
      success: true,
      ...products,
    });
  } catch (error) {
    console.error("Get vendor products error:", error);

    res.status(500).json({
      success: false,
      message: "Failed to fetch vendor products",
    });
  }
};

export const updateProductController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  let uploadedImagePublicId: string | undefined;

  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Authentication required",
      });
      return;
    }

    const { id } = req.params as { id: string };

    const existingProduct = await getVendorProductById(id, req.user.id);

    let image = existingProduct.image;
    let imagePublicId = existingProduct.imagePublicId;

    if (req.file) {
      const uploadedImage = await uploadImageToCloudinary(
        req.file.buffer,
        "quickcart/products",
      );

      uploadedImagePublicId = uploadedImage.public_id;
      image = uploadedImage.secure_url;
      imagePublicId = uploadedImage.public_id;
    }

    const variants = readVariants(req.body.variants);
    if (!variants?.length) throw new Error("Keep at least one valid product variant.");

    const product = await updateProduct(id, req.user.id, {
      name:
        req.body.name !== undefined ? String(req.body.name).trim() : undefined,
      brand: req.body.brand !== undefined ? String(req.body.brand).trim() : undefined,
      description:
        req.body.description !== undefined
          ? String(req.body.description).trim()
          : undefined,
      ...(req.file ? { image, imagePublicId } : {}),
      variants,
      category:
        req.body.category !== undefined ? String(req.body.category) : undefined,
      ...(Object.prototype.hasOwnProperty.call(req.body, "subCategory")
        ? { subCategory: String(req.body.subCategory ?? "").trim() || null }
        : {}),
    });

    if (req.file && existingProduct.imagePublicId) {
      await deleteImageFromCloudinary(existingProduct.imagePublicId).catch(
        (error) => {
          console.error("Failed to delete old product image:", error);
        },
      );
    }

    res.status(200).json({
      success: true,
      message: "Product updated successfully",
      data: product,
    });
  } catch (error) {
    if (uploadedImagePublicId) {
      await deleteImageFromCloudinary(uploadedImagePublicId).catch(() => {
        console.error("Failed to clean up new product image.");
      });
    }

    console.error("Update product error:", error);

    res.status(400).json({
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to update product",
    });
  }
};

export const deleteProductController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Authentication required",
      });
      return;
    }

    const { id } = req.params as { id: string };

    await deleteProduct(id, req.user.id);

    res.status(200).json({
      success: true,
      message: "Product deleted successfully",
    });
  } catch (error) {
    console.error("Delete product error:", error);

    res.status(400).json({
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to delete product",
    });
  }
};

export const restoreProductController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({
        success: false,
        message: "Authentication required",
      });
      return;
    }

    const { id } = req.params as { id: string };

    const product = await restoreProduct(id, req.user.id);

    res.status(200).json({
      success: true,
      message: "Product restored successfully",
      data: product,
    });
  } catch (error) {
    console.error("Restore product error:", error);

    res.status(400).json({
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to restore product",
    });
  }
};
