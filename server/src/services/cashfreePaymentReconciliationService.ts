import crypto from "crypto";
import { Types } from "mongoose";
import CashfreeCheckoutLock from "../models/CashfreeCheckoutLock";
import CashfreePaymentAttempt, {
  ICashfreePaymentAttemptItem,
} from "../models/CashfreePaymentAttempt";
import { finalizePaidCashfreeAttempt } from "./cashfreeOrderFinalizationService";
import {
  CashfreeApiError,
  fetchCashfreePaymentStatus,
  terminateCashfreeOrder,
} from "./cashfreePaymentService";

export interface CashfreePurchaseLine {
  productId: string;
  variantId: string;
  quantity: number;
}

export const cashfreePurchaseIdentity = (items: CashfreePurchaseLine[]) =>
  JSON.stringify(
    items
      .map((item) => ({
        productId: item.productId,
        variantId: item.variantId || "",
        quantity: item.quantity,
      }))
      .sort((a, b) =>
        `${a.productId}:${a.variantId}`.localeCompare(
          `${b.productId}:${b.variantId}`,
        ),
      ),
  );

export const cashfreeAttemptPurchaseIdentity = (
  items: ICashfreePaymentAttemptItem[],
) =>
  cashfreePurchaseIdentity(
    items.map((item) => ({
      productId: item.product.toString(),
      variantId: item.variantId?.toString() || "",
      quantity: item.quantity,
    })),
  );

export const cashfreeCheckoutLockKey = (
  userId: string,
  checkoutMode: "cart" | "buyNow",
  items: CashfreePurchaseLine[],
) =>
  crypto
    .createHash("sha256")
    .update(`${userId}:${checkoutMode}:${cashfreePurchaseIdentity(items)}`)
    .digest("hex");

export const acquireCashfreeCheckoutLock = async (key: string) => {
  await CashfreeCheckoutLock.init();
  const token = crypto.randomUUID();
  try {
    const lock = await CashfreeCheckoutLock.findOneAndUpdate(
      { key, expiresAt: { $lte: new Date() } },
      { $set: { token, expiresAt: new Date(Date.now() + 120_000) } },
      { upsert: true, new: true },
    );
    return lock?.token === token ? { key, token } : undefined;
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) return undefined;
    throw error;
  }
};

export const releaseCashfreeCheckoutLock = async (
  lock: { key: string; token: string },
) => {
  await CashfreeCheckoutLock.deleteOne(lock);
};

export const reconcileCashfreeAttempt = async (
  paymentId: string,
  ownerUserId: string,
) => {
  const attempt = await CashfreePaymentAttempt.findOne({
    _id: paymentId,
    user: ownerUserId,
  }).select("+paymentSessionId");
  if (!attempt) throw new Error("Cashfree payment session not found");
  if (attempt.order && attempt.fulfillmentStatus === "fulfilled") {
    return {
      status: "paid",
      paymentId: attempt._id.toString(),
      providerOrderId: attempt.cashfreeOrderId,
      amount: attempt.amount,
      transactionId: attempt.paymentId,
      order: attempt.order.toString(),
      canResume: false,
    };
  }
  if (attempt.status === "paid" && attempt.paymentId) {
    const finalized = await finalizePaidCashfreeAttempt(
      attempt._id.toString(),
      attempt.paymentId,
    );
    if (finalized.status === "fulfilled")
      return {
        status: "paid",
        paymentId: attempt._id.toString(),
        providerOrderId: attempt.cashfreeOrderId,
        amount: attempt.amount,
        transactionId: attempt.paymentId,
        order: finalized.order,
        canResume: false,
      };
    return {
      status: "paid_needs_review",
      paymentId: attempt._id.toString(),
      providerOrderId: attempt.cashfreeOrderId,
      amount: attempt.amount,
      transactionId: attempt.paymentId,
      message: "Payment confirmed, but the order requires review.",
      canResume: false,
    };
  }

  let provider;
  try {
    provider = await fetchCashfreePaymentStatus(attempt.cashfreeOrderId);
  } catch (error) {
    if (!(error instanceof CashfreeApiError) || error.statusCode !== 404) {
      throw error;
    }
    attempt.status = "failed";
    attempt.lastProviderStatus = "ORDER_NOT_FOUND";
    await attempt.save();
    return {
      status: "failed",
      paymentId: attempt._id.toString(),
      providerOrderId: attempt.cashfreeOrderId,
      amount: attempt.amount,
      providerStatus: "ORDER_NOT_FOUND",
      canResume: false,
    };
  }
  if (provider.orderId !== attempt.cashfreeOrderId)
    throw new Error("Cashfree order ID does not match the stored payment attempt");
  if (provider.currency && provider.currency !== "INR")
    throw new Error("Cashfree returned an unexpected currency");
  if (
    provider.amount !== undefined &&
    Math.abs(provider.amount - attempt.amount) >= 0.01
  )
    throw new Error("Cashfree payment amount does not match the checkout amount");

  attempt.lastProviderStatus = provider.rawStatus;
  if (!attempt.paymentSessionId && provider.paymentSessionId) {
    attempt.paymentSessionId = provider.paymentSessionId;
  }
  if (provider.status === "pending") {
    attempt.status = "pending";
    await attempt.save();
    return {
      status: "pending",
      paymentId: attempt._id.toString(),
      providerOrderId: attempt.cashfreeOrderId,
      amount: attempt.amount,
      transactionId: provider.transactionId,
      providerStatus: provider.rawStatus,
      orderStatus: provider.orderStatus,
      canResume: provider.canResume,
      paymentSessionId: attempt.paymentSessionId,
    };
  }
  if (provider.status === "unpaid") {
    attempt.status = "failed";
    await attempt.save();
    return {
      status: "unpaid",
      paymentId: attempt._id.toString(),
      providerOrderId: attempt.cashfreeOrderId,
      amount: attempt.amount,
      providerStatus: provider.rawStatus,
      orderStatus: provider.orderStatus,
      canResume: provider.canResume,
      paymentSessionId: attempt.paymentSessionId,
    };
  }
  if (provider.status === "failed") {
    attempt.status = "failed";
    await attempt.save();
    return {
      status: "failed",
      paymentId: attempt._id.toString(),
      providerOrderId: attempt.cashfreeOrderId,
      amount: attempt.amount,
      transactionId: provider.transactionId,
      providerStatus: provider.rawStatus,
      orderStatus: provider.orderStatus,
      canResume: provider.canResume,
      paymentSessionId: attempt.paymentSessionId,
    };
  }

  attempt.status = "paid";
  attempt.paymentId = provider.transactionId;
  await attempt.save();
  const finalized = await finalizePaidCashfreeAttempt(
    attempt._id.toString(),
    provider.transactionId,
  );
  if (finalized.status === "fulfilled")
    return {
      status: "paid",
      paymentId: attempt._id.toString(),
      providerOrderId: attempt.cashfreeOrderId,
      amount: attempt.amount,
      transactionId: provider.transactionId,
      order: finalized.order,
      canResume: false,
    };
  return {
    status: "paid_needs_review",
    paymentId: attempt._id.toString(),
    providerOrderId: attempt.cashfreeOrderId,
    amount: attempt.amount,
    transactionId: provider.transactionId,
    message: "Payment confirmed, but the order requires review.",
    canResume: false,
  };
};

export class CashfreePurchaseBlockedError extends Error {
  readonly code = "PAYMENT_PROCESSING";

  constructor() {
    super("A payment for this purchase is still being processed. Check its status before continuing.");
  }
}

export class CashfreeStatusUnavailableError extends Error {
  readonly code = "PAYMENT_STATUS_UNAVAILABLE";

  constructor() {
    super("Unable to check payment status right now.");
  }
}

export const assertCashfreePurchaseResolved = async (
  userId: string,
  checkoutMode: "cart" | "buyNow",
  items: CashfreePurchaseLine[],
) => {
  const identity = cashfreePurchaseIdentity(items);
  const attempts = await CashfreePaymentAttempt.find({
    user: new Types.ObjectId(userId),
    checkoutMode,
    $or: [
      { status: { $in: ["created", "pending", "failed"] } },
      { status: "paid", fulfillmentStatus: "needs_review" },
    ],
  }).select("itemsSnapshot cashfreeOrderId");

  let purchaseBlocked = false;
  let statusUnavailable = false;
  for (const attempt of attempts) {
    if (cashfreeAttemptPurchaseIdentity(attempt.itemsSnapshot) !== identity) continue;
    let result;
    try {
      result = await reconcileCashfreeAttempt(attempt._id.toString(), userId);
    } catch {
      statusUnavailable = true;
      continue;
    }
    if (
      result.canResume &&
      (result.status === "pending" ||
        result.status === "failed" ||
        result.status === "unpaid")
    ) {
      let afterTermination;
      try {
        await terminateCashfreeOrder(attempt.cashfreeOrderId);
        afterTermination = await fetchCashfreePaymentStatus(
          attempt.cashfreeOrderId,
        );
      } catch {
        statusUnavailable = true;
        continue;
      }
      if (afterTermination.status === "paid") {
        try {
          await reconcileCashfreeAttempt(attempt._id.toString(), userId);
        } catch {
          statusUnavailable = true;
        }
        purchaseBlocked = true;
        continue;
      }
      if (afterTermination.status !== "failed" || afterTermination.canResume) {
        purchaseBlocked = true;
        continue;
      }
      await CashfreePaymentAttempt.findByIdAndUpdate(attempt._id, {
        $set: {
          status: "failed",
          lastProviderStatus: afterTermination.rawStatus,
        },
      });
      continue;
    }
    if (result.status !== "failed") purchaseBlocked = true;
  }

  if (statusUnavailable) throw new CashfreeStatusUnavailableError();
  if (purchaseBlocked) throw new CashfreePurchaseBlockedError();
};
