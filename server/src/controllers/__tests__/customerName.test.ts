import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import jwt from "jsonwebtoken";
import User from "../../models/User";
import { updateCustomerNameController } from "../authController";
import app from "../../app";

const mock = (target: object, name: string, implementation: unknown) => {
  const original = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { configurable: true, writable: true, value: implementation });
  return () => original ? Object.defineProperty(target, name, original) : Reflect.deleteProperty(target, name);
};

const response = () => ({
  statusCode: 200,
  body: null as unknown,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; return this; },
});

const request = (body: unknown) => ({
  body,
  user: { id: "authenticated-user-id", role: "user" },
});

test("updates only the authenticated customer's name and normalizes Unicode whitespace", async () => {
  let query: unknown;
  let update: unknown;
  const restore = mock(User, "findOneAndUpdate", async (...args: unknown[]) => {
    [query, update] = args;
    return { _id: { toString: () => "authenticated-user-id" }, name: "Élodie O’Connor-Smith", email: "e@example.test", phone: "+33123456789", profileImage: "https://example.test/photo.jpg", role: "user" };
  });
  try {
    const res = response();
    await updateCustomerNameController(request({ name: "  Élodie   O’Connor-Smith  " }) as never, res as never);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(query, { _id: "authenticated-user-id", isActive: { $ne: false } });
    assert.deepEqual(update, { $set: { name: "Élodie O’Connor-Smith" } });
    assert.deepEqual((res.body as { data: object }).data, {
      id: "authenticated-user-id", name: "Élodie O’Connor-Smith", email: "e@example.test",
      phone: "+33123456789", profileImage: "https://example.test/photo.jpg", role: "user",
    });
  } finally { restore(); }
});

test("supports a single-word name with an optional empty last name", async () => {
  const restore = mock(User, "findOneAndUpdate", async () => ({
    _id: { toString: () => "authenticated-user-id" }, name: "Rahul", email: "e@example.test", role: "user",
  }));
  try {
    const res = response();
    await updateCustomerNameController(request({ name: "Rahul" }) as never, res as never);
    assert.equal(res.statusCode, 200);
    assert.equal((res.body as { data: { name: string } }).data.name, "Rahul");
  } finally { restore(); }
});

test("rejects blank or invalid names and disallowed profile fields without writing", async () => {
  let writes = 0;
  const restore = mock(User, "findOneAndUpdate", async () => { writes += 1; return null; });
  try {
    for (const body of [
      { name: "   " },
      { name: "Rahul@ Sharma" },
      { name: "Rahul Sharma", role: "admin" },
    ]) {
      const res = response();
      await updateCustomerNameController(request(body) as never, res as never);
      assert.equal(res.statusCode, 400);
    }
    assert.equal(writes, 0);
  } finally { restore(); }
});

test("requires user authentication", async () => {
  const res = response();
  await updateCustomerNameController({ body: { name: "Rahul" } } as never, res as never);
  assert.equal(res.statusCode, 401);
});

test("registers PUT /api/auth/profile/name and rejects an unauthenticated request as JSON", async () => {
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/profile/name`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Test Name" }),
    });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/i);
    assert.deepEqual(await response.json(), { success: false, message: "Authentication required" });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("authenticated HTTP name update returns updated data and leaves other profile fields intact", async () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "customer-name-test-secret";
  let update: unknown;
  const restoreFind = mock(User, "findById", () => ({
    select: async () => ({ _id: { toString: () => "authenticated-user-id" }, isActive: true }),
  }));
  const restoreUpdate = mock(User, "findOneAndUpdate", async (...args: unknown[]) => {
    [, update] = args;
    return {
      _id: { toString: () => "authenticated-user-id" }, name: "Rahul Sharma",
      email: "rahul@example.test", phone: "+919999999999",
      profileImage: "https://example.test/avatar.jpg", role: "user",
    };
  });
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const token = jwt.sign({ id: "authenticated-user-id", role: "user" }, process.env.JWT_SECRET);
    const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/profile/name`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: "  Rahul   Sharma " }),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/i);
    const body = await response.json() as { success: boolean; data: Record<string, unknown> };
    assert.equal(body.success, true);
    assert.deepEqual(body.data, {
      id: "authenticated-user-id", name: "Rahul Sharma", email: "rahul@example.test",
      phone: "+919999999999", profileImage: "https://example.test/avatar.jpg", role: "user",
    });
    assert.deepEqual(update, { $set: { name: "Rahul Sharma" } });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    restoreUpdate();
    restoreFind();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
