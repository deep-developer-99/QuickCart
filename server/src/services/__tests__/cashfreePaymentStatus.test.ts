import assert from "node:assert/strict";
import test from "node:test";
import { classifyCashfreeOrderStatus } from "../cashfreePaymentService";

const order = { order_id: "cf-order", order_amount: 125, order_currency: "INR" };

test("a successful attempt wins even when another attempt failed", () => {
  const result = classifyCashfreeOrderStatus("cf-order", { ...order, order_status: "PAID" }, [
    { payment_status: "FAILED" },
    { payment_status: "SUCCESS", cf_payment_id: "txn-success" },
  ]);
  assert.equal(result.status, "paid");
  assert.equal(result.transactionId, "txn-success");
});

test("an active attempt prevents a prior failed attempt from being terminal", () => {
  assert.equal(classifyCashfreeOrderStatus("cf-order", { ...order, order_status: "ACTIVE" }, [
    { payment_status: "FAILED" },
    { payment_status: "PENDING" },
  ]).status, "pending");
});

test("all terminal unsuccessful attempts allow checkout retry", () => {
  assert.equal(classifyCashfreeOrderStatus("cf-order", { ...order, order_status: "ACTIVE" }, [
    { payment_status: "USER_DROPPED" },
    { payment_status: "FAILED" },
  ]).status, "failed");
});

test("an unused active provider order without transactions is unresolved, not failed", () => {
  assert.equal(classifyCashfreeOrderStatus("cf-order", { ...order, order_status: "ACTIVE" }, []).status, "pending");
});
