import crypto from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyCashfreeOrderStatus,
  cashfreeRetryDecision,
  fetchCashfreePaymentStatus,
  isCashfreeOrderSessionReusable,
  isCashfreeOrderTerminationConfirmed,
  verifyCashfreeWebhookSignature,
} from "../cashfreePaymentService";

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
  const result = classifyCashfreeOrderStatus("cf-order", { ...order, order_status: "ACTIVE" }, [
    { payment_status: "USER_DROPPED" },
    { payment_status: "FAILED" },
  ]);
  assert.equal(result.status, "failed");
  assert.equal(result.canResume, true);

  const notAttempted = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "ACTIVE" },
    [{ payment_status: "NOT_ATTEMPTED" }],
  );
  assert.equal(notAttempted.status, "failed");
  assert.equal(notAttempted.canResume, true);
});

test("an active provider order with no transactions is unpaid and immediately retryable", () => {
  const result = classifyCashfreeOrderStatus("cf-order", { ...order, order_status: "ACTIVE" }, []);
  assert.equal(result.status, "unpaid");
  assert.equal(result.canResume, true);
  assert.equal(result.rawStatus, "NO_PAYMENT_ATTEMPTS");
});

test("mocked Cashfree status reconciliation fetches order and payments concurrently", async () => {
  const originalFetch = globalThis.fetch;
  const originalConfig = {
    appId: process.env.CASHFREE_APP_ID,
    secretKey: process.env.CASHFREE_SECRET_KEY,
    environment: process.env.CASHFREE_ENV,
  };
  let inFlight = 0;
  let maxInFlight = 0;
  process.env.CASHFREE_APP_ID = "test-app";
  process.env.CASHFREE_SECRET_KEY = "test-secret";
  process.env.CASHFREE_ENV = "sandbox";
  globalThis.fetch = async (input) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    const url = String(input);
    const body = url.endsWith("/payments")
      ? []
      : {
          ...order,
          order_status: "ACTIVE",
          payment_session_id: "mock-session",
        };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const startedAt = performance.now();
  try {
    const result = await fetchCashfreePaymentStatus("cf-order");
    const elapsedMs = performance.now() - startedAt;
    assert.equal(result.status, "unpaid");
    assert.equal(result.canResume, true);
    assert.equal(maxInFlight, 2);
    console.log(`Mocked Cashfree status reconciliation: ${elapsedMs.toFixed(1)} ms`);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      CASHFREE_APP_ID: originalConfig.appId,
      CASHFREE_SECRET_KEY: originalConfig.secretKey,
      CASHFREE_ENV: originalConfig.environment,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("a termination request does not override an in-flight transaction", () => {
  const result = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "TERMINATION_REQUESTED" },
    [{ payment_status: "PENDING" }],
  );
  assert.equal(result.status, "pending");
  assert.equal(result.canResume, false);
});

test("a termination request is not final even if all existing attempts failed", () => {
  const result = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "TERMINATION_REQUESTED" },
    [{ payment_status: "FAILED" }],
  );
  assert.equal(result.status, "pending");
  assert.equal(result.canResume, false);
});

test("a termination request without transactions is not confirmed termination", () => {
  const result = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "TERMINATION_REQUESTED" },
    [],
  );
  assert.equal(result.status, "pending");
  assert.equal(result.canResume, false);
});

test("a terminated order with an in-flight transaction remains unresolved", () => {
  assert.equal(
    classifyCashfreeOrderStatus(
      "cf-order",
      { ...order, order_status: "TERMINATED" },
      [{ payment_status: "ACTIVE" }],
    ).status,
    "pending",
  );
});

test("a terminal order with no transactions allows retry", () => {
  assert.equal(
    classifyCashfreeOrderStatus(
      "cf-order",
      { ...order, order_status: "EXPIRED" },
      [],
    ).status,
    "failed",
  );
});

test("active orders with no in-flight transactions can reuse their existing session", () => {
  const noAttempt = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "ACTIVE", payment_session_id: "session" },
    [],
  );
  assert.equal(isCashfreeOrderSessionReusable(noAttempt), true);

  const dropped = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "ACTIVE", payment_session_id: "session" },
    [{ payment_status: "USER_DROPPED" }],
  );
  assert.equal(dropped.canResume, true);
  assert.equal(isCashfreeOrderSessionReusable(dropped), true);

  const pending = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "ACTIVE", payment_session_id: "session" },
    [{ payment_status: "PENDING" }],
  );
  assert.equal(isCashfreeOrderSessionReusable(pending), false);
});

test("retry decisions distinguish session reuse, new sessions, and blocked transactions", () => {
  assert.deepEqual(
    cashfreeRetryDecision({
      status: "unpaid",
      orderStatus: "ACTIVE",
      canResume: true,
      paymentSessionId: "session",
    }),
    { canRetry: true, retryMode: "reuse_session" },
  );
  assert.deepEqual(
    cashfreeRetryDecision({ status: "failed", orderStatus: "TERMINATED" }),
    { canRetry: true, retryMode: "create_new_session" },
  );
  assert.deepEqual(
    cashfreeRetryDecision({ status: "pending", canResume: false }),
    { canRetry: false, retryMode: "blocked" },
  );
});

test("Cashfree webhook signatures are checked against the exact raw body", () => {
  const originalConfig = {
    appId: process.env.CASHFREE_APP_ID,
    secretKey: process.env.CASHFREE_SECRET_KEY,
    environment: process.env.CASHFREE_ENV,
  };
  const secret = "webhook-test-secret";
  process.env.CASHFREE_APP_ID = "test-app";
  process.env.CASHFREE_SECRET_KEY = secret;
  process.env.CASHFREE_ENV = "sandbox";
  const timestamp = "1700000000000";
  const rawBody = Buffer.from('{"type":"PAYMENT_SUCCESS_WEBHOOK"}');
  const signature = crypto
    .createHmac("sha256", secret)
    .update(timestamp)
    .update(rawBody)
    .digest("base64");

  try {
    assert.equal(
      verifyCashfreeWebhookSignature(rawBody, timestamp, signature),
      true,
    );
    assert.equal(
      verifyCashfreeWebhookSignature(
        Buffer.from('{"type":"PAYMENT_FAILED_WEBHOOK"}'),
        timestamp,
        signature,
      ),
      false,
    );
  } finally {
    for (const [key, value] of Object.entries({
      CASHFREE_APP_ID: originalConfig.appId,
      CASHFREE_SECRET_KEY: originalConfig.secretKey,
      CASHFREE_ENV: originalConfig.environment,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("only verified terminal Cashfree order states count as terminated", () => {
  const active = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "ACTIVE" },
    [{ payment_status: "USER_DROPPED" }],
  );
  const terminationRequested = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "TERMINATION_REQUESTED" },
    [{ payment_status: "FAILED" }],
  );
  const terminated = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "TERMINATED" },
    [{ payment_status: "USER_DROPPED" }],
  );

  assert.equal(isCashfreeOrderTerminationConfirmed(active), false);
  assert.equal(isCashfreeOrderTerminationConfirmed(terminationRequested), false);
  assert.equal(isCashfreeOrderTerminationConfirmed(terminated), true);
});

test("an order marked paid without a successful payment record remains pending", () => {
  assert.equal(
    classifyCashfreeOrderStatus(
      "cf-order",
      { ...order, order_status: "PAID" },
      [{ payment_status: "PENDING" }],
    ).status,
    "pending",
  );
});

test("a success record without a transaction ID is not finalized", () => {
  assert.equal(
    classifyCashfreeOrderStatus(
      "cf-order",
      { ...order, order_status: "PAID" },
      [{ payment_status: "SUCCESS" }],
    ).status,
    "pending",
  );
});

test("success takes precedence over a later pending transaction", () => {
  const result = classifyCashfreeOrderStatus(
    "cf-order",
    { ...order, order_status: "ACTIVE" },
    [
      { payment_status: "PENDING" },
      { payment_status: "SUCCESS", cf_payment_id: "txn-success" },
    ],
  );
  assert.equal(result.status, "paid");
  assert.equal(result.transactionId, "txn-success");
});
