import crypto from "crypto";
import Razorpay from "razorpay";
import { assertExternalIntegrationsEnabled } from "../config/stagingSafety";

const getRazorpay = () => {
  assertExternalIntegrationsEnabled("Razorpay payments");
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    throw new Error("Razorpay environment variables are missing");
  }

  return new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });
};

export const createRazorpayOrder = async (amount: number, receipt: string, userId: string) => {
  if (amount <= 0) {
    throw new Error("Invalid payment amount");
  }

  const razorpay = getRazorpay();

  return razorpay.orders.create({
    amount: Math.round(amount * 100),
    currency: "INR",
    receipt,
    notes: { quickcartUserId: userId },
  });
};

export const verifyRazorpayPayment = (
  razorpayOrderId: string,
  razorpayPaymentId: string,
  razorpaySignature: string,
) => {
  assertExternalIntegrationsEnabled("Razorpay payments");
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keySecret) {
    throw new Error("RAZORPAY_KEY_SECRET is missing");
  }

  const body = `${razorpayOrderId}|${razorpayPaymentId}`;

  const expectedSignature = crypto
    .createHmac("sha256", keySecret)
    .update(body)
    .digest("hex");

  const expectedBuffer = Buffer.from(expectedSignature, "utf8");
  const receivedBuffer = Buffer.from(razorpaySignature, "utf8");

  if (expectedBuffer.length !== receivedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
};

export const fetchRazorpayOrder = async (razorpayOrderId: string) => {
  const razorpay = getRazorpay();
  return razorpay.orders.fetch(razorpayOrderId);
};

export const getRazorpayKeyId = () => {
  assertExternalIntegrationsEnabled("Razorpay payments");
  const keyId = process.env.RAZORPAY_KEY_ID;

  if (!keyId) {
    throw new Error("RAZORPAY_KEY_ID is missing");
  }

  return keyId;
};
