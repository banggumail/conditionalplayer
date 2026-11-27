// Exercises password-confirmed deletion against the running local server using only its own fixture.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createSession, getCredentials, SESSION_COOKIE, verifyPassword } from "../lib/auth.ts";
import { getDisplayPassword } from "../lib/password-display.ts";

const base = process.env.TEST_BASE_URL || `http://127.0.0.1:${process.env.PORT || 5173}`;
const credentials = getCredentials();
assert.ok(credentials, "Administrator credentials must be configured");
let password = process.env.ADMIN_TEST_PASSWORD || await getDisplayPassword(credentials);
if (!password) {
  const initial = await readFile(join(process.env.DATA_DIR || "data", "initial-admin-password.txt"), "utf8");
  password = initial.match(/^Password: (.+)$/m)?.[1];
}
assert.ok(password && await verifyPassword(password, credentials.passwordHash), "A valid admin test password is required");
const cookie = `${SESSION_COOKIE}=${createSession(credentials)}`;
const headers = { Cookie: cookie, Origin: base, "Content-Type": "application/json" };
const request = (path, options = {}) => fetch(`${base}${path}`, { ...options, signal: AbortSignal.timeout(20_000) });
const original = await (await request("/api/settings")).json();
const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
const checksum = createHash("sha256").update(bytes).digest("hex");
const created = await request("/api/admin/uploads", { method: "POST", headers,
  body: JSON.stringify({ name: "delete-password-test.mp4", size: bytes.length, lastModified: 0,
    fingerprint: createHash("sha256").update(randomUUID()).digest("hex") }) });
assert.equal(created.status, 201);
const session = await created.json();
let complete = false, removed = false;
try {
  const chunk = await request(`/api/admin/uploads/${session.id}`, { method: "PATCH",
    headers: { ...headers, "Content-Type": "application/octet-stream", "Upload-Offset": "0", "Upload-Checksum": checksum }, body: bytes });
  assert.equal(chunk.status, 200);
  const finalized = await request(`/api/admin/uploads/${session.id}`, { method: "POST", headers });
  assert.equal(finalized.status, 200);
  complete = true;
  const { video } = await finalized.json();
  const deletion = { url: video.url, version: original.version };
  const remove = (body, customHeaders = headers) => request("/api/admin/videos", { method: "DELETE", headers: customHeaders, body: JSON.stringify(body) });
  assert.equal((await remove({ ...deletion, password }, { ...headers, Cookie: "" })).status, 401);
  assert.equal((await remove({ ...deletion, password }, { ...headers, Origin: "https://untrusted.example" })).status, 403);
  assert.equal((await remove(deletion)).status, 400);
  assert.equal((await remove({ ...deletion, password: "" })).status, 400);
  const wrong = await remove({ ...deletion, password: `${password}x`.slice(-128) });
  assert.equal(wrong.status, 400);
  assert.match((await wrong.json()).error, /비밀번호가 올바르지/);
  assert.equal((await request(video.url)).status, 200, "Failed verification must preserve the video");
  assert.deepEqual(await (await request("/api/settings")).json(), original, "Failed verification must preserve settings");
  assert.equal((await request(`/api/admin/uploads/${session.id}`, { method: "DELETE", headers })).status, 409,
    "Stop must not bypass password verification for completed videos");
  assert.equal((await remove({ ...deletion, version: original.version + 1, password })).status, 409);
  assert.equal((await request(video.url)).status, 200, "Stale requests must preserve the video");
  const deleted = await remove({ ...deletion, password });
  assert.equal(deleted.status, 200);
  removed = true;
  const result = await deleted.json();
  assert.ok(!result.videos.some(item => item.url === video.url));
  assert.deepEqual(result.snapshot, original, "Deleting an inactive fixture must preserve published settings");
  assert.equal((await request(video.url)).status, 404);
  assert.equal((await request(`/api/admin/uploads/${session.id}`, { headers })).status, 404);
  console.log("Passed: missing/wrong passwords, authentication, origin, stale version, Stop bypass, verified deletion, fixture cleanup.");
} finally {
  if (!removed) {
    const path = complete ? "/api/admin/videos" : `/api/admin/uploads/${session.id}`;
    const response = await request(path, { method: "DELETE", headers,
      ...(complete ? { body: JSON.stringify({ url: `/api/media/${session.id}.mp4`, version: original.version, password }) } : {}) });
    assert.ok(response.ok, "Test fixture cleanup failed");
  }
}
