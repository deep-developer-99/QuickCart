import User from "../models/User";
import { Response } from "express";

import Address from "../models/Address";

import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { calculateCheckout } from "../services/checkoutService";
import {
  createOrder,
  createBuyNowOrder,
  getMyOrders,
  getOrderById,
  getVendorOrders,
  updateVendorOrderStatus,
  getVendorDashboard,
  getVendorSalesOverview,
} from "../services/orderService";
import {
  createRazorpayOrder,
  fetchRazorpayOrder,
  getRazorpayKeyId,
  verifyRazorpayPayment,
} from "../services/paymentService";
import {
  CashfreePurchaseBlockedError,
  CashfreeStatusUnavailableError,
} from "../services/cashfreePaymentReconciliationService";

export const createOrderController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }

    const { addressId, paymentMethod, donationSelected = false, items, expectedTotal } = req.body;
    if (typeof donationSelected !== "boolean") {
      res.status(400).json({ success: false, message: "Invalid donation selection" });
      return;
    }

    if (!addressId) {
      res
        .status(400)
        .json({ success: false, message: "Address ID is required" });
      return;
    }

    // This endpoint is intentionally kept for COD. Online payments use the
    // Razorpay create/verify endpoints below so an unpaid order is never created.
    if (paymentMethod !== "COD") {
      res.status(400).json({
        success: false,
        message: "Online payments must be completed through Razorpay",
      });
      return;
    }

    const order = await createOrder(req.user.id, {
      addressId,
      paymentMethod: "COD",
      donationSelected,
      ...(items !== undefined ? { cartItems: items } : {}),
      ...(expectedTotal !== undefined ? { expectedTotal: Number(expectedTotal) } : {}),
    });

    res.status(201).json({
      success: true,
      message: "Order placed successfully",
      data: { order },
    });
  } catch (error) {
    console.error("Create COD order error:", error);
    const checkoutTotalChanged = error instanceof Error && error.message.startsWith("Checkout total changed");
    const cashfreePaymentPending = error instanceof CashfreePurchaseBlockedError;
    const cashfreeStatusUnavailable = error instanceof CashfreeStatusUnavailableError;
    const checkoutStockChanged =
      error instanceof Error &&
      /insufficient stock|stock changed|no longer available/i.test(error.message);
    const status = checkoutTotalChanged || cashfreePaymentPending || checkoutStockChanged
      ? 409
      : cashfreeStatusUnavailable
        ? 503
        : 400;
    res.status(status).json({
      success: false,
      ...(checkoutTotalChanged ? { code: "CHECKOUT_TOTAL_CHANGED" } : {}),
      ...(cashfreePaymentPending ? { code: "PAYMENT_PROCESSING" } : {}),
      ...(cashfreeStatusUnavailable ? { code: "PAYMENT_STATUS_UNAVAILABLE" } : {}),
      ...(checkoutStockChanged ? { code: "CHECKOUT_STOCK_CHANGED" } : {}),
      message:
        error instanceof Error ? error.message : "Failed to create order",
    });
  }
};

export const createBuyNowOrderController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }

    const { productId, variantId, quantity, addressId, paymentMethod } = req.body;

    // Validate required fields
    if (!productId) {
      res.status(400).json({
        success: false,
        message: "Product ID is required",
      });
      return;
    }

    if (!quantity || !Number.isInteger(quantity) || quantity < 1) {
      res.status(400).json({
        success: false,
        message: "Quantity must be at least 1",
      });
      return;
    }

    if (!addressId) {
      res.status(400).json({
        success: false,
        message: "Address ID is required",
      });
      return;
    }

    // For now this endpoint handles COD.
    // Razorpay Buy Now will be handled separately.
    if (paymentMethod !== "COD") {
      res.status(400).json({
        success: false,
        message:
          "Online payments for Buy Now must be completed through the Razorpay Buy Now flow",
      });
      return;
    }

    const order = await createBuyNowOrder(req.user.id, {
      productId,
      variantId,
      quantity,
      addressId,
      paymentMethod: "COD",
    });

    res.status(201).json({
      success: true,
      message: "Buy Now order placed successfully",
      data: {
        order,
      },
    });
  } catch (error) {
    console.error("Create Buy Now order error:", error);

    const paymentPending = error instanceof CashfreePurchaseBlockedError;
    const paymentStatusUnavailable = error instanceof CashfreeStatusUnavailableError;
    res.status(paymentPending ? 409 : paymentStatusUnavailable ? 503 : 400).json({
      success: false,
      ...(paymentPending ? { code: "PAYMENT_PROCESSING" } : {}),
      ...(paymentStatusUnavailable ? { code: "PAYMENT_STATUS_UNAVAILABLE" } : {}),
      message:
        error instanceof Error
          ? error.message
          : "Failed to place Buy Now order",
    });
  }
};

export const getCheckoutSummaryController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const donationSelected = req.body?.donationSelected === true || req.query.donationSelected === "true";
    const checkout = await calculateCheckout(req.user.id, donationSelected, req.body?.items);
    res.status(200).json({
      success: true,
      data: {
        subtotal: checkout.subtotal,
        shippingAmount: checkout.shippingAmount,
        donationAmount: checkout.donationAmount,
        totalAmount: checkout.totalAmount,
        items: checkout.items.map((item) => ({
          productId: item.product._id.toString(),
          variantId: item.variantId.toString(),
          name: item.product.name,
          image: item.product.image,
          variantQuantity: item.variantQuantity,
          variantUnit: item.variantUnit,
          quantity: item.quantity,
          price: item.price,
          discountPrice: item.discountPrice,
          sellingPrice: item.discountedPrice,
          itemTotal: item.itemTotal,
        })),
      },
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error instanceof Error ? error.message : "Unable to calculate checkout total",
    });
  }
};

export const createRazorpayOrderController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }

    const { addressId, donationSelected = false, items, expectedTotal } = req.body;
    if (typeof donationSelected !== "boolean") {
      res.status(400).json({ success: false, message: "Invalid donation selection" });
      return;
    }

    if (!addressId) {
      res
        .status(400)
        .json({ success: false, message: "Address ID is required" });
      return;
    }

    // Validate the address and cart before opening Razorpay Checkout.
    const address = await Address.findOne({
      _id: addressId,
      user: req.user.id,
    });

    if (!address) {
      res.status(400).json({
        success: false,
        message: "Address not found",
      });
      return;
    }

    const checkout = await calculateCheckout(req.user.id, donationSelected, items);
    if (expectedTotal !== undefined && (!Number.isFinite(Number(expectedTotal)) || Math.abs(checkout.totalAmount - Number(expectedTotal)) > 0.009)) {
      res.status(409).json({ success: false, code: "CHECKOUT_TOTAL_CHANGED", message: "Checkout total changed. Review the latest prices and try again." });
      return;
    }

    const razorpayOrder = await createRazorpayOrder(
      checkout.totalAmount,
      `qc_${Date.now()}_${req.user.id.slice(-8)}`,
      req.user.id,
    );

    await User.updateOne({ _id: req.user.id }, { $addToSet: { pendingRazorpayOrders: razorpayOrder.id } });
    res.status(200).json({
      success: true,
      data: {
        keyId: getRazorpayKeyId(),
        razorpayOrderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
      },
    });
  } catch (error) {
    console.error("Create Razorpay order error:", error);
    res.status(400).json({
      success: false,
      message:
        error instanceof Error
          ? error.message
          : "Failed to create Razorpay order",
    });
  }
};

export const verifyRazorpayPaymentController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }

    const { addressId, razorpayPaymentId, razorpayOrderId, razorpaySignature, donationSelected = false, items } = req.body;
    if (typeof donationSelected !== "boolean") {
      res.status(400).json({ success: false, message: "Invalid donation selection" });
      return;
    }

    if (
      !addressId ||
      !razorpayPaymentId ||
      !razorpayOrderId ||
      !razorpaySignature
    ) {
      res.status(400).json({
        success: false,
        message: "Payment verification details are required",
      });
      return;
    }

    const isSignatureValid = verifyRazorpayPayment(
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    );

    if (!isSignatureValid) {
      res.status(400).json({
        success: false,
        message: "Invalid Razorpay payment signature",
      });
      return;
    }

    // Recalculate the current cart total and compare it with the Razorpay
    // order amount before creating the QuickCart order.
    const checkout = await calculateCheckout(req.user.id, donationSelected, items);
    const razorpayOrder = await fetchRazorpayOrder(razorpayOrderId);
    if (razorpayOrder.notes?.quickcartUserId !== req.user.id) {
      res.status(403).json({ success: false, message: "This payment does not belong to your current account. Contact support if payment was deducted." });
      return;
    }
    const expectedAmount = Math.round(checkout.totalAmount * 100);

    if (razorpayOrder.amount !== expectedAmount) {
      res.status(400).json({
        success: false,
        message: "Payment amount does not match the current cart total",
      });
      return;
    }

    const order = await createOrder(req.user.id, {
      addressId,
      paymentMethod: "RAZORPAY",
      paymentId: razorpayPaymentId,
      razorpayOrderId,
      donationSelected,
      cartItems: items,
    });

    await User.updateOne({ _id: req.user.id }, { $pull: { pendingRazorpayOrders: razorpayOrderId } });
    res.status(201).json({
      success: true,
      message: "Payment verified and order placed successfully",
      data: {
        order,
        paymentId: razorpayPaymentId,
        razorpayOrderId,
      },
    });
  } catch (error) {
    console.error("Verify Razorpay payment error:", error);
    res.status(400).json({
      success: false,
      message:
        error instanceof Error
          ? error.message
          : "Failed to verify Razorpay payment",
    });
  }
};

export const getMyOrdersController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }

    const orders = await getMyOrders(
      req.user.id,
      req.query.page,
      req.query.limit,
    );
    res.status(200).json({ success: true, ...orders });
  } catch (error) {
    console.error("Get my orders error:", error);
    res.status(500).json({
      success: false,
      message:
        error instanceof Error ? error.message : "Failed to fetch orders",
    });
  }
};

export const getOrderByIdController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }

    const { id } = req.params as { id: string };
    const order = await getOrderById(id, req.user.id);
    res.status(200).json({ success: true, data: order });
  } catch (error) {
    console.error("Get order error:", error);
    res.status(404).json({
      success: false,
      message: error instanceof Error ? error.message : "Order not found",
    });
  }
};

export const getVendorOrdersController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }

    const orders = await getVendorOrders(req.user.id, req.query.page, req.query.limit);
    res.status(200).json({ success: true, ...orders });
  } catch (error) {
    console.error("Get vendor orders error:", error);
    res.status(500).json({
      success: false,
      message:
        error instanceof Error
          ? error.message
          : "Failed to fetch vendor orders",
    });
  }
};

export const updateVendorOrderStatusController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }

    const { id } = req.params as { id: string };
    const { status } = req.body;

    if (!status) {
      res
        .status(400)
        .json({ success: false, message: "Order status is required" });
      return;
    }

    const order = await updateVendorOrderStatus(id, req.user.id, status);
    res.status(200).json({
      success: true,
      message: "Order status updated successfully",
      data: order,
    });
  } catch (error) {
    console.error("Update order status error:", error);
    res.status(400).json({
      success: false,
      message:
        error instanceof Error
          ? error.message
          : "Failed to update order status",
    });
  }
};

export const getVendorDashboardController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: "Unauthorized" });
      return;
    }

    const dashboard = await getVendorDashboard(req.user.id);
    res.status(200).json({ success: true, data: dashboard });
  } catch (error) {
    res.status(500).json({
      success: false,
      message:
        error instanceof Error
          ? error.message
          : "Failed to fetch vendor dashboard",
    });
  }
};

export const getVendorSalesOverviewController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: "Unauthorized" });
      return;
    }

    const rawPeriod = req.query.period;
    const period =
      rawPeriod === "90d" ? "90d" : rawPeriod === "7d" ? "7d" : "30d";

    const data = await getVendorSalesOverview(req.user.id, period);

    res.status(200).json({
      success: true,
      data: {
        period,
        data,
        // Keep the old property for backward compatibility.
        sales: data,
      },
    });
  } catch (error) {
    console.error("Get vendor sales overview error:", error);
    res.status(500).json({
      success: false,
      message:
        error instanceof Error
          ? error.message
          : "Failed to fetch vendor sales overview",
    });
  }
};
