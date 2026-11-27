import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, createSession, verifySession, allowedOrigin, SESSION_SECONDS } from "../lib/auth.ts";
import { accountSettingsSchema } from "../lib/account-settings.ts";

test("account settings allow a four-character password and username-only updates", () => {
  const input = { username: "admin", currentPassword: "1234", newPassword: "5678", confirmPassword: "5678" };
  assert.equal(accountSettingsSchema.safeParse(input).success, true);
  assert.equal(accountSettingsSchema.safeParse({ ...input, newPassword: "", confirmPassword: "" }).success, true);
  assert.equal(accountSettingsSchema.safeParse({ ...input, newPassword: "123", confirmPassword: "123" }).success, false);
  assert.equal(accountSettingsSchema.safeParse({ ...input, confirmPassword: "different" }).success, false);
  assert.equal(accountSettingsSchema.safeParse({ ...input, username: "a b" }).success, false);
  assert.equal(accountSettingsSchema.safeParse({ ...input, currentPassword: "" }).success, false);
});

test("passwords use salted hashes and reject wrong or malformed credentials", async () => {
  const hash = hashPassword("test-password-for-auth");
  assert.notEqual(hash, hashPassword("test-password-for-auth"));
  assert.equal(await verifyPassword("test-password-for-auth", hash), true);
  assert.equal(await verifyPassword("wrong-password", hash), false);
  assert.equal(await verifyPassword("x", "invalid"), false);
  assert.equal(await verifyPassword("x".repeat(129), hash), false);
});

test("sessions reject tampering, expiry, future issuance and credential changes", () => {
  const credentials = { username: "admin", passwordHash: hashPassword("test-password-for-auth"), secret: "a".repeat(64) };
  const now = 1_000_000;
  const token = createSession(credentials, now);
  assert.equal(verifySession(token, credentials, now), true);
  assert.equal(verifySession(token, credentials, now + SESSION_SECONDS * 1000), false);
  assert.equal(verifySession(token, credentials, now - 1), false);
  assert.equal(verifySession(token + ".extra", credentials, now), false);
  assert.equal(verifySession("forged." + token.split(".")[1], credentials, now), false);
  assert.equal(verifySession(token, { ...credentials, secret: "b".repeat(64) }, now), false);
  assert.equal(verifySession(token, { ...credentials, passwordHash: hashPassword("changed-password") }, now), false);
  assert.equal(verifySession(undefined, credentials, now), false);
});

test("write origins allow the configured server and reject untrusted sites", () => {
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = "https://test.example";
  const request = (origin: string, extra = {}) => new Request("http://127.0.0.1/api/admin/settings", { headers: { Origin: origin, ...extra } });
  try {
    assert.equal(allowedOrigin(request("https://test.example")), true);
    assert.equal(allowedOrigin(request("https://evil.example")), false);
    assert.equal(allowedOrigin(request("https://test.example", { "Sec-Fetch-Site": "cross-site" })), false);
    assert.equal(allowedOrigin(new Request("https://test.example")), false);
    process.env.APP_ORIGIN = "http://localhost:5173";
    assert.equal(allowedOrigin(request("http://127.0.0.1:5173")), true);
    assert.equal(allowedOrigin(request("http://127.0.0.1:9999")), false);
  } finally {
    if (previous === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous;
  }
});
