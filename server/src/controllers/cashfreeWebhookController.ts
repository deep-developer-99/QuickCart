import type { Request, Response } from "express";
import CashfreePaymentAttempt from "../models/CashfreePaymentAttempt";
import { reconcileCashfreeAttempt } from "../services/cashfreePaymentReconciliationService";
import { verifyCashfreeWebhookSignature } from "../services/cashfreePaymentService";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const cashfreeWebhookController = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const rawBody = req.body;
  if (!Buffer.isBuffer(rawBody)) {
    res.status(400).json({ success: false, message: "Invalid webhook body" });
    return;
  }

  const signature = req.get("x-webhook-signature") || "";
  const timestamp = req.get("x-webhook-timestamp") || "";
  try {
    if (!verifyCashfreeWebhookSignature(rawBody, timestamp, signature)) {
      res.status(401).json({ success: false, message: "Invalid webhook signature" });
      return;
    }

    let event: unknown;
    try {
      event = JSON.parse(rawBody.toString("utf8")) as unknown;
    } catch {
      res.status(400).json({ success: false, message: "Invalid webhook payload" });
      return;
    }

    const data = isRecord(event) && isRecord(event.data) ? event.data : {};
    const order = isRecord(data.order) ? data.order : {};
    const payment = isRecord(data.payment) ? data.payment : {};
    const orderId = order.order_id;
    if (typeof orderId !== "string" || !orderId) {
      res.status(400).json({ success: false, message: "Webhook order ID is required" });
      return;
    }

    const attempt = await CashfreePaymentAttempt.findOne({
      cashfreeOrderId: orderId,
    }).select("user");
    if (!attempt) {
      res.status(200).json({ success: true, ignored: true });
      return;
    }

    const result = await reconcileCashfreeAttempt(
      attempt._id.toString(),
      attempt.user.toString(),
    );
    if (
      String(payment.payment_status || "").toUpperCase() === "SUCCESS" &&
      result.status !== "paid" &&
      result.status !== "paid_needs_review"
    ) {
      res.status(503).json({
        success: false,
        message: "Cashfree has not confirmed the payment yet",
      });
      return;
    }

    res.status(200).json({ success: true });
  } catch (error) {
    console.error(
      "Cashfree webhook processing failed:",
      error instanceof Error ? error.name : "UnknownError",
    );
    res.status(503).json({
      success: false,
      message: "Unable to process Cashfree webhook",
    });
  }
};
