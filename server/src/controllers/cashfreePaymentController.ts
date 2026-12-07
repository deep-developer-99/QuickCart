import crypto from "crypto";
import { Response } from "express";
import { Types } from "mongoose";
import Address from "../models/Address";
import Product from "../models/Product";
import User from "../models/User";
import CashfreePaymentAttempt, {
  ICashfreePaymentAttempt,
  ICashfreePaymentAttemptItem,
} from "../models/CashfreePaymentAttempt";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { calculateCheckout } from "../services/checkoutService";
import {
  createCashfreeOrder,
  fetchCashfreePaymentStatus,
  isCashfreeOrderSessionReusable,
  isCashfreeOrderTerminationConfirmed,
  terminateCashfreeOrder,
  cashfreeRetryDecision,
  CashfreePaymentMethod,
} from "../services/cashfreePaymentService";
import {
  acquireCashfreeCheckoutLock,
  cashfreeAttemptPurchaseIdentity,
  cashfreeCheckoutLockKey,
  cashfreePurchaseIdentity,
  reconcileCashfreeAttempt,
  releaseCashfreeCheckoutLock,
} from "../services/cashfreePaymentReconciliationService";

const getShippingAmount = (subtotal: number) =>
  subtotal > 0 && subtotal <= 99 ? 40 : 0;
const allowedMethods: CashfreePaymentMethod[] = [
  "UPI_GPAY",
  "UPI_PHONEPE",
  "UPI_PAYTM",
  "UPI_OTHER",
  "CARD",
  "WALLET",
];
const toSnapshotItem = (
  product: any,
  quantity: number,
  variant?: any,
  priceOverride?: number,
  discountedPriceOverride?: number,
): ICashfreePaymentAttemptItem => ({
  product: new Types.ObjectId(product._id.toString()),
  ...(variant ? { variantId: new Types.ObjectId(variant._id.toString()), variantQuantity: variant.quantity, variantUnit: variant.unit } : {}),
  vendor: new Types.ObjectId(product.vendor.toString()),
  name: String(product.name),
  image: String(product.image || ""),
  price: Number(priceOverride ?? variant?.price),
  discountPrice: variant?.discountPrice == null ? undefined : Number(variant.discountPrice),
  discountedPrice: Number(discountedPriceOverride ?? (variant?.discountPrice != null && variant.discountPrice < variant.price ? variant.discountPrice : variant?.price)),
  quantity,
});

const sameCashfreeCheckoutSnapshot = (
  previous: ICashfreePaymentAttemptItem[],
  current: ICashfreePaymentAttemptItem[],
) => {
  const normalize = (items: ICashfreePaymentAttemptItem[]) =>
    items
      .map((item) => ({
        product: item.product.toString(),
        variantId: item.variantId?.toString() || "",
        variantQuantity: item.variantQuantity ?? null,
        variantUnit: item.variantUnit || "",
        vendor: item.vendor.toString(),
        name: item.name,
        price: Number(item.price.toFixed(2)),
        discountPrice:
          item.discountPrice == null
            ? null
            : Number(item.discountPrice.toFixed(2)),
        discountedPrice: Number(item.discountedPrice.toFixed(2)),
        quantity: item.quantity,
      }))
      .sort((a, b) =>
        `${a.product}:${a.variantId}`.localeCompare(
          `${b.product}:${b.variantId}`,
        ),
      );
  return JSON.stringify(normalize(previous)) === JSON.stringify(normalize(current));
};

const sendStatus = (res: Response, data: any) => {
  const code =
    data.status === "pending" || data.status === "paid_needs_review"
      ? 202
      : 200;
  const paymentCode =
    data.status === "pending"
      ? "PAYMENT_PROCESSING"
      : data.status === "paid" || data.status === "paid_needs_review"
        ? "PAYMENT_ALREADY_SUCCESSFUL"
        : data.status === "unpaid" || data.status === "failed"
          ? data.status === "unpaid" &&
            data.providerStatus === "NO_PAYMENT_ATTEMPTS" &&
            data.canResume &&
            data.paymentSessionId
            ? "PAYMENT_SESSION_REUSABLE"
            : "PAYMENT_RETRY_ALLOWED"
          : "PAYMENT_STATUS_UNAVAILABLE";
  res.status(code).json({
    success: true,
    message: data.message || `Cashfree payment ${data.status}`,
    data: { ...data, ...cashfreeRetryDecision(data), code: paymentCode },
  });
};

interface CashfreeCancellationStatus {
  status: "paid" | "pending" | "failed" | "unpaid" | "paid_needs_review";
  paymentId: string;
  providerOrderId: string;
  amount: number;
  transactionId?: string;
  providerStatus?: string;
  orderStatus?: string;
  order?: string;
  canResume?: boolean;
  paymentSessionId?: string;
  cancelled?: boolean;
  message?: string;
}

export const reconcileCashfreeCancellationController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  let checkoutLock: { key: string; token: string } | undefined;
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const { paymentId } = req.body as { paymentId?: string };
    if (!paymentId || !Types.ObjectId.isValid(paymentId)) {
      res.status(400).json({
        success: false,
        message: "A valid payment ID is required",
      });
      return;
    }

    const attempt = await CashfreePaymentAttempt.findOne({
      _id: paymentId,
      user: req.user.id,
    }).select("checkoutMode itemsSnapshot cashfreeOrderId");
    if (!attempt) {
      res.status(404).json({
        success: false,
        code: "PAYMENT_NOT_FOUND",
        message: "Cashfree payment session not found",
      });
      return;
    }

    const items = attempt.itemsSnapshot.map((item) => ({
      productId: item.product.toString(),
      variantId: item.variantId?.toString() || "",
      quantity: item.quantity,
    }));
    checkoutLock = await acquireCashfreeCheckoutLock(
      cashfreeCheckoutLockKey(req.user.id, attempt.checkoutMode, items),
    );
    if (!checkoutLock) {
      res.status(409).json({
        success: false,
        code: "PAYMENT_REQUEST_IN_PROGRESS",
        message: "Another payment request for this purchase is being processed.",
        data: { canRetry: false, retryMode: "blocked" },
      });
      return;
    }

    await CashfreePaymentAttempt.updateOne(
      { _id: paymentId, user: req.user.id },
      { $set: { checkoutCancelledAt: new Date() } },
    );

    let status: CashfreeCancellationStatus =
      (await reconcileCashfreeAttempt(
        paymentId,
        req.user.id,
      )) as CashfreeCancellationStatus;
    if (
      status.status === "pending" &&
      status.orderStatus === "TERMINATION_REQUESTED" &&
      ["USER_DROPPED", "FAILED", "CANCELLED", "EXPIRED", "NOT_ATTEMPTED", "VOID", "TERMINATION_REQUESTED"].includes(
        String(status.providerStatus || "").toUpperCase(),
      )
    ) {
      // A prior request may still be settling at Cashfree. Poll only when the
      // provider's payment attempt is already terminal; never terminate or
      // downgrade a genuinely pending bank transaction.
      let afterTermination = status;
      for (let check = 0; check < 4; check += 1) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        const latest = await fetchCashfreePaymentStatus(attempt.cashfreeOrderId);
        if (latest.status === "paid") {
          status = (await reconcileCashfreeAttempt(paymentId, req.user.id)) as CashfreeCancellationStatus;
          break;
        }
        if (isCashfreeOrderTerminationConfirmed(latest)) {
          await CashfreePaymentAttempt.updateOne(
            { _id: paymentId, user: req.user.id },
            { $set: { status: "failed", lastProviderStatus: latest.rawStatus, checkoutCancelledAt: new Date() } },
          );
          status = {
            status: "failed",
            paymentId,
            providerOrderId: latest.orderId,
            amount: latest.amount ?? status.amount,
            transactionId: latest.transactionId,
            providerStatus: latest.rawStatus,
            orderStatus: latest.orderStatus,
            canResume: false,
            cancelled: true,
            message: "Payment was cancelled. You can try again.",
          };
          break;
        }
        afterTermination = {
          ...status,
          providerStatus: latest.rawStatus,
          orderStatus: latest.orderStatus,
          transactionId: latest.transactionId,
        };
      }
      if (status.status === "pending") status = afterTermination;
    }

    if (status.status === "unpaid" || status.status === "failed") {
      status = {
        ...status,
        cancelled: true,
        message: "Payment was cancelled. You can try again.",
      };
    } else if (status.status === "pending") {
      status = {
        ...status,
        cancelled: true,
        message: "Cashfree is still confirming the payment status.",
      };
    }
    sendStatus(res, status);
  } catch (error) {
    console.error(
      "Reconcile Cashfree cancellation error:",
      error instanceof Error ? error.message : "Unknown error",
    );
    res.status(502).json({
      success: false,
      code: "PAYMENT_STATUS_UNAVAILABLE",
      message: "Unable to check payment status right now",
    });
  } finally {
    if (checkoutLock) {
      try {
        await releaseCashfreeCheckoutLock(checkoutLock);
      } catch (error) {
        console.error(
          "Release Cashfree cancellation lock error:",
          error instanceof Error ? error.message : "Unknown error",
        );
      }
    }
  }
};

export const createCashfreeSessionController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  let attempt: ICashfreePaymentAttempt | undefined;
  let checkoutLock: { key: string; token: string } | undefined;
  try {
    if (!req.user) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }
    const {
      addressId,
      checkoutMode = "cart",
      productId,
      quantity = 1,
      paymentMethod,
      items,
      expectedTotal,
    } = req.body as {
      addressId?: string;
      checkoutMode?: "cart" | "buyNow";
      productId?: string;
      variantId?: string;
      quantity?: number;
      paymentMethod?: CashfreePaymentMethod;
      items?: unknown;
      expectedTotal?: number;
    };
    if (!addressId || !Types.ObjectId.isValid(addressId)) {
      res
        .status(400)
        .json({ success: false, message: "A valid address ID is required" });
      return;
    }
    if (checkoutMode !== "cart" && checkoutMode !== "buyNow") {
      res
        .status(400)
        .json({ success: false, message: "Invalid checkout mode" });
      return;
    }
    if (!paymentMethod || !allowedMethods.includes(paymentMethod)) {
      res.status(400).json({
        success: false,
        message: "Select a supported online payment method",
      });
      return;
    }

    const address = await Address.findOne({
      _id: addressId,
      user: req.user.id,
    });
    if (!address) {
      res.status(400).json({ success: false, message: "Address not found" });
      return;
    }

    let itemsSnapshot: ICashfreePaymentAttemptItem[];
    let resolvedProductId: string | undefined;
    let resolvedQuantity: number | undefined;
    if (checkoutMode === "buyNow") {
      if (!productId || !Types.ObjectId.isValid(productId)) {
        res.status(400).json({
          success: false,
          message: "A valid product ID is required for Buy Now",
        });
        return;
      }
      const parsedQuantity = Number(quantity);
      if (
        !Number.isInteger(parsedQuantity) ||
        parsedQuantity < 1 ||
        parsedQuantity > 99
      ) {
        res.status(400).json({
          success: false,
          message: "Quantity must be between 1 and 99",
        });
        return;
      }
      const product = await Product.findOne({ _id: productId, isActive: true });
      if (!product) {
        res.status(400).json({
          success: false,
          message: "Product not found or is no longer available",
        });
        return;
      }
      const variant = req.body.variantId ? product.variants?.find((item: any) => item._id.toString() === req.body.variantId && item.isActive) : undefined;
      if (!variant) throw new Error("Select an available product variant");
      if (variant.stock < parsedQuantity) {
        res.status(409).json({
          success: false,
          code: "CHECKOUT_STOCK_CHANGED",
          message: `Insufficient stock for ${product.name}`,
        });
        return;
      }
      itemsSnapshot = [toSnapshotItem(product, parsedQuantity, variant)];
      resolvedProductId = product._id.toString();
      resolvedQuantity = parsedQuantity;
    } else {
      const checkout = await calculateCheckout(req.user.id, false, items);
      if (expectedTotal !== undefined && (!Number.isFinite(Number(expectedTotal)) || Math.abs(checkout.totalAmount - Number(expectedTotal)) > 0.009)) {
        res.status(409).json({ success: false, code: "CHECKOUT_TOTAL_CHANGED", message: "Checkout total changed. Review the latest prices and try again." });
        return;
      }
      itemsSnapshot = checkout.items.map((item) => toSnapshotItem(item.product, item.quantity, { _id: item.variantId, quantity: item.variantQuantity, unit: item.variantUnit, price: item.price, discountPrice: item.discountPrice }, item.price, item.discountedPrice));
    }

    const subtotal = itemsSnapshot.reduce(
      (sum, item) => sum + item.discountedPrice * item.quantity,
      0,
    );
    const shippingAmount = getShippingAmount(subtotal);
    const totalAmount = Number((subtotal + shippingAmount).toFixed(2));
    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      res
        .status(400)
        .json({ success: false, message: "Invalid checkout total" });
      return;
    }

    const purchaseLines = itemsSnapshot.map((item) => ({
      productId: item.product.toString(),
      variantId: item.variantId?.toString() || "",
      quantity: item.quantity,
    }));
    const identity = cashfreePurchaseIdentity(purchaseLines);
    checkoutLock = await acquireCashfreeCheckoutLock(
      cashfreeCheckoutLockKey(req.user.id, checkoutMode, purchaseLines),
    );
    if (!checkoutLock) {
      res.status(409).json({
        success: false,
        code: "PAYMENT_REQUEST_IN_PROGRESS",
        message: "Another payment request for this purchase is being processed.",
        data: { canRetry: false, retryMode: "blocked" },
      });
      return;
    }

    const unresolved = await CashfreePaymentAttempt.find({
      user: req.user.id,
      checkoutMode,
      $or: [
        { status: { $in: ["created", "pending", "failed"] } },
        { status: "paid", fulfillmentStatus: "needs_review" },
      ],
    })
      .select("+paymentSessionId")
      .sort({ createdAt: -1 });
    const matchingAttempts = unresolved.filter(
      (previous) =>
        cashfreeAttemptPurchaseIdentity(previous.itemsSnapshot) === identity,
    );

    const activeSessions: Array<{
      attempt: ICashfreePaymentAttempt;
      matchesCheckout: boolean;
      paymentSessionId?: string;
      reusableWithoutAttempt: boolean;
    }> = [];
    let processingPaymentId: string | undefined;
    let successfulPaymentId: string | undefined;
    let successfulPaymentStatus:
      | Awaited<ReturnType<typeof reconcileCashfreeAttempt>>
      | undefined;

    for (const previous of matchingAttempts) {
      const previousMatchesCheckout =
        Math.abs(previous.amount - totalAmount) < 0.01 &&
        Math.abs(previous.shippingAmount - shippingAmount) < 0.01 &&
        previous.address.toString() === addressId &&
        sameCashfreeCheckoutSnapshot(previous.itemsSnapshot, itemsSnapshot);
      if (previous.status === "paid") {
        const status = await reconcileCashfreeAttempt(
          previous._id.toString(),
          req.user.id,
        );
        successfulPaymentId = previous._id.toString();
        successfulPaymentStatus = status;
        continue;
      }

      if (
        !successfulPaymentId &&
        !processingPaymentId &&
        ["created", "failed"].includes(previous.status) &&
        !previous.paymentSessionId
      ) {
        const user = await User.findById(req.user.id).select("name email");
        const recoveredSession = await createCashfreeOrder({
          orderId: previous.cashfreeOrderId,
          amount: previous.amount,
          customerId: req.user.id,
          customerName: user?.name || address.fullName,
          customerEmail: user?.email,
          customerPhone: address.phone,
          paymentMethod: previous.selectedPaymentMethod as CashfreePaymentMethod,
        });
        previous.paymentSessionId = recoveredSession.paymentSessionId;
        await previous.save();
      }

      const previousStatus = await reconcileCashfreeAttempt(
        previous._id.toString(),
        req.user.id,
      );
      if (previousStatus.status === "paid" || previousStatus.status === "paid_needs_review") {
        successfulPaymentId = previous._id.toString();
        successfulPaymentStatus = previousStatus;
        continue;
      }
      if (previousStatus.canResume) {
        activeSessions.push({
          attempt: previous,
          matchesCheckout: previousMatchesCheckout,
          paymentSessionId:
            previousStatus.paymentSessionId || previous.paymentSessionId,
          reusableWithoutAttempt: isCashfreeOrderSessionReusable(
            {
              status: previousStatus.status,
              orderStatus: previousStatus.orderStatus,
              canResume: previousStatus.canResume,
            },
          ),
        });
      } else if (previousStatus.status === "pending") {
        processingPaymentId = previous._id.toString();
      }
    }

    const onlyActiveSession = activeSessions[0];
    const reusableSession =
      activeSessions.length === 1 &&
      onlyActiveSession &&
      !processingPaymentId &&
      !successfulPaymentId &&
      onlyActiveSession.matchesCheckout &&
      onlyActiveSession.reusableWithoutAttempt &&
      onlyActiveSession.attempt.selectedPaymentMethod === paymentMethod &&
      onlyActiveSession.paymentSessionId
        ? onlyActiveSession
        : undefined;
    let cleanupError: unknown;
    for (const sessionToClose of activeSessions) {
      if (sessionToClose === reusableSession) continue;
      const previous = sessionToClose.attempt;
      let terminatedStatus: Awaited<
        ReturnType<typeof fetchCashfreePaymentStatus>
      >;
      try {
        await terminateCashfreeOrder(previous.cashfreeOrderId);
        terminatedStatus = await fetchCashfreePaymentStatus(
          previous.cashfreeOrderId,
        );
      } catch (error) {
        cleanupError = cleanupError || error;
        continue;
      }
      if (terminatedStatus.status === "paid") {
        successfulPaymentId = previous._id.toString();
        try {
          successfulPaymentStatus = await reconcileCashfreeAttempt(
            previous._id.toString(),
            req.user.id,
          );
        } catch (error) {
          cleanupError = cleanupError || error;
        }
        continue;
      }
      if (terminatedStatus.status !== "failed" || terminatedStatus.canResume) {
        processingPaymentId =
          processingPaymentId || previous._id.toString();
        continue;
      }
      previous.status = "failed";
      previous.lastProviderStatus = terminatedStatus.rawStatus;
      await previous.save();
    }

    if (successfulPaymentId) {
      res.status(409).json({
        success: false,
        code: "PAYMENT_ALREADY_SUCCESSFUL",
        message: "Payment was already received. Do not pay again.",
        data: {
          ...(successfulPaymentStatus || {
            paymentId: successfulPaymentId,
            status: "paid",
          }),
          canRetry: false,
          retryMode: "blocked",
        },
      });
      return;
    }

    if (cleanupError) throw cleanupError;

    if (processingPaymentId) {
      res.status(409).json({
        success: false,
        code: "PAYMENT_PROCESSING",
        message: "A payment for this purchase is still being processed. Check its status before retrying.",
        data: {
          paymentId: processingPaymentId,
          status: "pending",
          canRetry: false,
          retryMode: "blocked",
        },
      });
      return;
    }

    if (reusableSession) {
      const previous = reusableSession.attempt;
      res.status(200).json({
        success: true,
        data: {
          paymentId: previous._id.toString(),
          orderId: previous.cashfreeOrderId,
          paymentSessionId: reusableSession.paymentSessionId,
          amount: previous.amount,
          currency: "INR",
          canRetry: true,
          retryMode: "reuse_session",
          code: "PAYMENT_SESSION_REUSED",
          reused: true,
          environment:
            process.env.CASHFREE_ENV?.trim().toLowerCase() === "production"
              ? "PRODUCTION"
              : "SANDBOX",
        },
      });
      return;
    }

    const cashfreeOrderId = `QC_CF_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    attempt = await CashfreePaymentAttempt.create({
      user: new Types.ObjectId(req.user.id),
      address: new Types.ObjectId(addressId),
      checkoutMode,
      product: resolvedProductId
        ? new Types.ObjectId(resolvedProductId)
        : undefined,
      quantity: resolvedQuantity,
      itemsSnapshot,
      cashfreeOrderId,
      selectedPaymentMethod: paymentMethod,
      amount: totalAmount,
      shippingAmount,
      status: "created",
      fulfillmentStatus: "pending",
    });

    try {
      const user = await User.findById(req.user.id).select("name email");
      const session = await createCashfreeOrder({
        orderId: cashfreeOrderId,
        amount: totalAmount,
        customerId: req.user.id,
        customerName: user?.name || address.fullName,
        customerEmail: user?.email,
        customerPhone: address.phone,
        paymentMethod,
      });
      attempt.paymentSessionId = session.paymentSessionId;
      await attempt.save();
      res.status(201).json({
        success: true,
        data: {
          paymentId: attempt._id.toString(),
          orderId: session.orderId,
          paymentSessionId: session.paymentSessionId,
          amount: session.amount,
          currency: session.currency,
          canRetry: true,
          retryMode: "create_new_session",
          code: "PAYMENT_RETRY_ALLOWED",
          reused: false,
          environment: session.environment,
        },
      });
    } catch (providerError) {
      // The provider may have created the order before the response timed out.
      // Keep the attempt recoverable and retry the same idempotent order ID.
      attempt.lastProviderStatus = "INITIATION_UNCONFIRMED";
      await attempt.save();
      throw providerError;
    }
  } catch (error) {
    console.error(
      "Create Cashfree session error:",
      error instanceof Error ? error.message : "Unknown error",
    );
    const checkoutStockChanged =
      error instanceof Error &&
      /insufficient stock|no longer available|valid variant/i.test(error.message);
    res.status(checkoutStockChanged ? 409 : 502).json({
      success: false,
      code: checkoutStockChanged
        ? "CHECKOUT_STOCK_CHANGED"
        : "PAYMENT_STATUS_UNAVAILABLE",
      message:
        error instanceof Error
          ? error.message
          : "Failed to create Cashfree payment session",
      ...(attempt ? { paymentId: attempt._id.toString() } : {}),
    });
  } finally {
    if (checkoutLock) {
      try {
        await releaseCashfreeCheckoutLock(checkoutLock);
      } catch (error) {
        console.error(
          "Release Cashfree checkout lock error:",
          error instanceof Error ? error.message : "Unknown error",
        );
      }
    }
  }
};

export const reconcileCashfreePurchaseController = async (
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const items = (req.body as { items?: unknown }).items;
    if (
      !Array.isArray(items) ||
      items.length === 0 ||
      items.some((item) =>
        !item ||
        typeof item !== "object" ||
        !Types.ObjectId.isValid((item as { productId?: string }).productId || "") ||
        !Types.ObjectId.isValid((item as { variantId?: string }).variantId || "") ||
        !Number.isInteger((item as { quantity?: number }).quantity) ||
        Number((item as { quantity?: number }).quantity) < 1 ||
        Number((item as { quantity?: number }).quantity) > 99
      )
    ) {
      res.status(400).json({ success: false, message: "Valid checkout items are required" });
      return;
    }
    const requestedIdentity = cashfreePurchaseIdentity(items);
    const attempts = await CashfreePaymentAttempt.find({
      user: req.user.id,
      checkoutMode: "cart",
      $or: [
        { status: { $in: ["created", "pending", "failed"] } },
        { status: "paid", fulfillmentStatus: "needs_review" },
      ],
    })
      .select("itemsSnapshot")
      .sort({ createdAt: -1 });
    const matching = attempts.filter(
      (attempt) =>
        cashfreeAttemptPurchaseIdentity(attempt.itemsSnapshot) ===
        requestedIdentity,
    );
    const data = [];
    for (const attempt of matching) {
      const itemsForReference = attempt.itemsSnapshot.map((item) => ({
          productId: item.product.toString(),
          variantId: item.variantId?.toString() || "",
          quantity: item.quantity,
        }));
      try {
        const status = await reconcileCashfreeAttempt(
          attempt._id.toString(),
          req.user.id,
        );
        data.push({
          ...status,
          ...cashfreeRetryDecision(status),
          items: itemsForReference,
        });
      } catch {
        data.push({
          status: "unavailable",
          paymentId: attempt._id.toString(),
          canRetry: false,
          retryMode: "blocked",
          items: itemsForReference,
        });
      }
    }
    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error(
      "Reconcile Cashfree purchase error:",
      error instanceof Error ? error.message : "Unknown error",
    );
    res.status(502).json({
      success: false,
      code: "PAYMENT_STATUS_UNAVAILABLE",
      message: "Unable to check payment status right now",
    });
  }
};

export const verifyCashfreePaymentController = async (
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
    const { paymentId } = req.body as { paymentId?: string };
    if (!paymentId || !Types.ObjectId.isValid(paymentId)) {
      res
        .status(400)
        .json({ success: false, message: "A valid payment ID is required" });
      return;
    }
    sendStatus(res, await reconcileCashfreeAttempt(paymentId, req.user.id));
  } catch (error) {
    console.error(
      "Verify Cashfree payment error:",
      error instanceof Error ? error.message : "Unknown error",
    );
    res.status(502).json({
      success: false,
      code: "PAYMENT_STATUS_UNAVAILABLE",
      message:
        error instanceof Error
          ? error.message
          : "Unable to verify Cashfree payment right now",
    });
  }
};

export const getCashfreePaymentStatusController = async (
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
    const paymentId = Array.isArray(req.params.paymentId)
      ? req.params.paymentId[0]
      : req.params.paymentId;
    if (!paymentId || !Types.ObjectId.isValid(paymentId)) {
      res
        .status(400)
        .json({ success: false, message: "A valid payment ID is required" });
      return;
    }
    sendStatus(res, await reconcileCashfreeAttempt(paymentId, req.user.id));
  } catch (error) {
    console.error(
      "Get Cashfree payment status error:",
      error instanceof Error ? error.message : "Unknown error",
    );
    res.status(502).json({
      success: false,
      code: "PAYMENT_STATUS_UNAVAILABLE",
      message:
        error instanceof Error
          ? error.message
          : "Unable to check Cashfree payment status",
    });
  }
};
