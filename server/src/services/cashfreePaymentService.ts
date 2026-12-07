import crypto from "crypto";
import { assertExternalIntegrationsEnabled } from "../config/stagingSafety";

export type CashfreePaymentMethod =
  | "UPI_GPAY"
  | "UPI_PHONEPE"
  | "UPI_PAYTM"
  | "UPI_OTHER"
  | "CARD"
  | "WALLET";

export interface CreateCashfreeOrderInput {
  orderId: string;
  amount: number;
  customerId: string;
  customerName: string;
  customerEmail?: string;
  customerPhone: string;
  paymentMethod: CashfreePaymentMethod;
}

export interface CashfreeOrderSession {
  orderId: string;
  paymentSessionId: string;
  amount: number;
  currency: "INR";
  environment: "SANDBOX" | "PRODUCTION";
}

export interface CashfreePaymentStatus {
  status: "paid" | "pending" | "failed" | "unpaid";
  orderId: string;
  amount?: number;
  currency?: string;
  transactionId?: string;
  rawStatus?: string;
  orderStatus?: string;
  canResume?: boolean;
  paymentSessionId?: string;
}

export type CashfreeRetryMode =
  | "reuse_session"
  | "create_new_session"
  | "blocked";

export const cashfreeRetryDecision = (status: {
  status: string;
  orderStatus?: string;
  canResume?: boolean;
  paymentSessionId?: string;
}): { canRetry: boolean; retryMode: CashfreeRetryMode } => {
  if (
    status.status === "pending" ||
    status.status === "paid" ||
    status.status === "paid_needs_review"
  ) {
    return { canRetry: false, retryMode: "blocked" };
  }
  if (status.status === "unpaid" && status.canResume !== true) {
    return { canRetry: false, retryMode: "blocked" };
  }
  if (status.status !== "failed" && status.status !== "unpaid") {
    return { canRetry: false, retryMode: "blocked" };
  }
  if (
    status.canResume === true &&
    status.orderStatus === "ACTIVE" &&
    status.paymentSessionId
  ) {
    return { canRetry: true, retryMode: "reuse_session" };
  }
  return { canRetry: true, retryMode: "create_new_session" };
};

export const isCashfreeOrderTerminationConfirmed = (
  status: CashfreePaymentStatus,
) =>
  status.status === "failed" &&
  status.canResume === false &&
  ["TERMINATED", "EXPIRED"].includes(
    String(status.orderStatus || "").toUpperCase(),
  );

export const isCashfreeOrderSessionReusable = (
  status: {
    status: string;
    orderStatus?: string;
    canResume?: boolean;
  },
) =>
  ["unpaid", "failed"].includes(status.status) &&
  status.orderStatus === "ACTIVE" &&
  status.canResume === true;

export class CashfreeApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "CashfreeApiError";
  }
}

export const classifyCashfreeOrderStatus = (
  orderId: string,
  order: any,
  payments: any[],
): CashfreePaymentStatus => {
  const attempts = Array.isArray(payments) ? payments : [];
  const successful = attempts.find((payment) => String(payment.payment_status).toUpperCase() === "SUCCESS");
  const statuses = attempts.map((payment) => String(payment.payment_status || "").toUpperCase());
  const orderStatus = String(order.order_status || "").toUpperCase();
  const latest = attempts[0];
  const hasPendingAttempt = statuses.some((status) => ["PENDING", "ACTIVE", "INITIATED"].includes(status));
  const pendingAttempt = attempts.find((payment) =>
    ["PENDING", "ACTIVE", "INITIATED"].includes(
      String(payment.payment_status || "").toUpperCase(),
    ),
  );
  const allAttemptsTerminalUnsuccessful =
    statuses.length > 0 &&
    statuses.every((status) =>
      [
        "FAILED",
        "USER_DROPPED",
        "CANCELLED",
        "EXPIRED",
        "NOT_ATTEMPTED",
        "VOID",
      ].includes(status),
    );
  const result = (
    status: CashfreePaymentStatus["status"],
    transactionId?: string,
    rawStatus?: string,
    transaction?: any,
  ): CashfreePaymentStatus => ({
    status,
    orderId: String(order.order_id || orderId),
    amount: Number(transaction?.payment_amount ?? order.order_amount),
    currency: String(
      transaction?.payment_currency ?? order.order_currency ?? "INR",
    ),
    transactionId,
    rawStatus: rawStatus || orderStatus || "PENDING",
    orderStatus,
    canResume:
      orderStatus === "ACTIVE" &&
      (attempts.length === 0 || allAttemptsTerminalUnsuccessful),
    paymentSessionId: order.payment_session_id
      ? String(order.payment_session_id)
      : undefined,
  });
  if (successful) {
    const id = String(successful.cf_payment_id || successful.payment_id || "") || undefined;
    if (id) return result("paid", id, String(successful.payment_status), successful);
    return result("pending", undefined, String(successful.payment_status), successful);
  }
  if (hasPendingAttempt) {
    return result(
      "pending",
      pendingAttempt?.cf_payment_id
        ? String(pendingAttempt.cf_payment_id)
        : undefined,
      String(pendingAttempt?.payment_status || orderStatus || "PENDING"),
      pendingAttempt,
    );
  }
  if (orderStatus === "TERMINATION_REQUESTED") {
    return result("pending", latest?.cf_payment_id ? String(latest.cf_payment_id) : undefined, String(latest?.payment_status || orderStatus), latest);
  }
  if (orderStatus === "ACTIVE" && attempts.length === 0) {
    return result("unpaid", undefined, "NO_PAYMENT_ATTEMPTS");
  }
  if (
    (allAttemptsTerminalUnsuccessful &&
      ["ACTIVE", "TERMINATED", "EXPIRED"].includes(orderStatus)) ||
    (statuses.length === 0 && ["TERMINATED", "EXPIRED"].includes(orderStatus))
  ) {
    return result("failed", latest?.cf_payment_id ? String(latest.cf_payment_id) : undefined, String(latest?.payment_status || orderStatus), latest);
  }
  if (orderStatus === "PAID") {
    return result("pending", undefined, orderStatus);
  }
  return result("pending", latest?.cf_payment_id ? String(latest.cf_payment_id) : undefined, String(latest?.payment_status || orderStatus || "PENDING"));
};

const getConfig = () => {
  assertExternalIntegrationsEnabled("Cashfree payments");
  const appId = process.env.CASHFREE_APP_ID?.trim();
  const secretKey = process.env.CASHFREE_SECRET_KEY?.trim();
  const environment = (process.env.CASHFREE_ENV || "sandbox")
    .trim()
    .toLowerCase();
  const apiVersion = (process.env.CASHFREE_API_VERSION || "2025-01-01").trim();

  if (!appId || !secretKey) {
    throw new Error(
      "Cashfree configuration is incomplete. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY.",
    );
  }
  if (environment !== "sandbox" && environment !== "production") {
    throw new Error("CASHFREE_ENV must be sandbox or production.");
  }
  return {
    appId,
    secretKey,
    apiVersion,
    environment:
      environment === "sandbox"
        ? ("SANDBOX" as const)
        : ("PRODUCTION" as const),
    baseUrl:
      environment === "sandbox"
        ? "https://sandbox.cashfree.com/pg"
        : "https://api.cashfree.com/pg",
  };
};

const cashfreeRequest = async <T>(
  path: string,
  init: RequestInit = {},
): Promise<T> => {
  const config = getConfig();
  const response = await fetch(`${config.baseUrl}${path}`, {
    ...init,
    signal: AbortSignal.timeout(15000),
    headers: {
      "x-client-id": config.appId,
      "x-client-secret": config.secretKey,
      "x-api-version": config.apiVersion,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });

  const text = await response.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { message: text };
  }
  if (!response.ok) {
    const message =
      data.message || data.type || `Cashfree API failed (${response.status})`;
    // Do not log or return secrets. Keep provider response details limited to a useful message.
    throw new CashfreeApiError(
      `Cashfree API error: ${message}`,
      response.status,
    );
  }
  return data as T;
};

const paymentMethodsFor = (
  method: CashfreePaymentMethod,
): string | undefined => {
  if (method === "CARD") return "cc,dc";
  if (method.startsWith("UPI_")) return "upi";
  // Do not send an undocumented wallet filter; available wallet methods are controlled by Cashfree merchant configuration.
  return undefined;
};

const idempotencyKeyFor = (orderId: string) => {
  const bytes = crypto.createHash("sha256").update(orderId).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export const createCashfreeOrder = async (
  input: CreateCashfreeOrderInput,
): Promise<CashfreeOrderSession> => {
  const config = getConfig();
  const phone = input.customerPhone.replace(/\D/g, "").slice(-10);
  if (!/^\d{10}$/.test(phone))
    throw new Error(
      "A valid 10-digit customer phone number is required for Cashfree.",
    );

  const paymentMethods = paymentMethodsFor(input.paymentMethod);
  const body: Record<string, any> = {
    order_id: input.orderId,
    order_amount: Number(input.amount.toFixed(2)),
    order_currency: "INR",
    customer_details: {
      customer_id:
        input.customerId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 50) ||
        `user_${crypto.randomBytes(4).toString("hex")}`,
      customer_name:
        input.customerName
          .replace(/[^a-zA-Z0-9 .'-]/g, " ")
          .trim()
          .slice(0, 100) || "QuickCart Customer",
      customer_phone: phone,
      ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
    },
    order_note: "QuickCart mobile order",
  };
  if (paymentMethods) body.order_meta = { payment_methods: paymentMethods };

  const result = await cashfreeRequest<any>("/orders", {
    method: "POST",
    // Derive a stable UUID from the server-generated order ID so a retry is
    // safe when the first provider request succeeded but its response was lost.
    headers: { "x-idempotency-key": idempotencyKeyFor(input.orderId) },
    body: JSON.stringify(body),
  });
  if (!result.order_id || !result.payment_session_id) {
    throw new Error(
      "Cashfree did not return an order ID and payment session ID.",
    );
  }
  return {
    orderId: String(result.order_id),
    paymentSessionId: String(result.payment_session_id),
    amount: Number(result.order_amount ?? input.amount),
    currency: "INR",
    environment: config.environment,
  };
};

export const fetchCashfreePaymentStatus = async (
  orderId: string,
): Promise<CashfreePaymentStatus> => {
  const [order, payments] = await Promise.all([
    cashfreeRequest<any>(`/orders/${encodeURIComponent(orderId)}`, {
      method: "GET",
    }),
    cashfreeRequest<any[]>(
      `/orders/${encodeURIComponent(orderId)}/payments`,
      { method: "GET" },
    ),
  ]);
  return classifyCashfreeOrderStatus(orderId, order, payments);
};

export const terminateCashfreeOrder = async (
  orderId: string,
): Promise<void> => {
  await cashfreeRequest(`/orders/${encodeURIComponent(orderId)}`, {
    method: "PATCH",
    headers: { "x-idempotency-key": idempotencyKeyFor(`${orderId}:terminate`) },
    body: JSON.stringify({ order_status: "TERMINATED" }),
  });
};

export const verifyCashfreeWebhookSignature = (
  rawBody: Buffer,
  timestamp: string,
  signature: string,
): boolean => {
  if (!timestamp || !signature) return false;
  const expected = crypto
    .createHmac("sha256", getConfig().secretKey)
    .update(timestamp)
    .update(rawBody)
    .digest();
  const received = Buffer.from(signature, "base64");
  return (
    received.length === expected.length &&
    crypto.timingSafeEqual(received, expected)
  );
};
