// Local-only integration check. Restores the original published settings.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getCredentials, createSession, SESSION_COOKIE } from "../lib/auth.ts";
import { mergeSettingsSection } from "../lib/settings-sections.ts";

const base = process.env.TEST_BASE_URL || `http://127.0.0.1:${process.env.PORT || 5173}`;
const nativeFetch = globalThis.fetch;
const fetch = (url, options = {}) => nativeFetch(url, { ...options, signal: AbortSignal.timeout(20_000) });
const original = await (await fetch(`${base}/api/settings`)).json();
assert.ok(original.settings);
let snapshot = original;
let cookie;
const credentials = getCredentials();
assert.ok(credentials, "Administrator credentials must be configured");
let password = process.env.ADMIN_TEST_PASSWORD;
if (!password) {
  try { password = (await readFile(join(process.env.DATA_DIR || 'data', 'initial-admin-password.txt'), 'utf8')).match(/^Password: (.+)$/m)?.[1]; }
  catch { /* A changed password can be tested with ADMIN_TEST_PASSWORD. */ }
}
if (password) {
  const login = await fetch(`${base}/api/admin/login`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ username: credentials.username, password }) });
  assert.equal(login.status, 200);
  assert.ok(login.headers.get('set-cookie')?.includes('HttpOnly'));
  cookie = login.headers.get('set-cookie')?.split(';')[0];
} else cookie = `${SESSION_COOKIE}=${createSession(credentials)}`;
assert.ok(cookie);
const headers = { Cookie: cookie, Origin: base, "Content-Type": "application/json" };
const put = (body, extra = {}) => fetch(`${base}/api/admin/settings`, {
  method: "PUT", headers: { ...headers, ...extra }, body: JSON.stringify(body),
});

const unauthenticated = await fetch(`${base}/api/admin/settings`, {
  method: "PUT", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(original),
});
assert.equal(unauthenticated.status, 401);
const legacyHeaders = await fetch(`${base}/api/admin/settings`, {
  method: "PUT", headers: { Origin: base, "Content-Type": "application/json", "oai-authenticated-user-id": "local_seedy", "oai-authenticated-user-email": "seedy@sites.test" },
  body: JSON.stringify(original),
});
assert.equal(legacyHeaders.status, 401);
assert.equal((await put(original, { Origin: "https://untrusted.example" })).status, 403);
assert.equal((await put({ ...original, settings: { ...original.settings, backgroundColor: "invalid" } })).status, 400);

const bytes = await readFile(new URL("../public/videos/sample-720p.mp4", import.meta.url));
let changed = false;
try {
  const badUpload = await fetch(`${base}/api/admin/upload`, {
    method: "POST", headers: { Cookie: cookie, Origin: base, "X-File-Name": "not-a-video.mp4" }, body: "not a video",
  });
  assert.equal(badUpload.status, 415);
  const response = await fetch(`${base}/api/admin/upload`, {
    method: "POST", headers: { Cookie: cookie, Origin: base, "X-File-Name": "sample-720p.mp4", "Content-Type": "video/mp4" }, body: bytes,
  });
  const upload = await response.json();
  assert.equal(response.status, 201, JSON.stringify(upload));
  const media = await fetch(`${base}${upload.video.url}`);
  assert.equal(media.status, 200);
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), bytes);
  const range = await fetch(`${base}${upload.video.url}`, { headers: { Range: "bytes=0-63" } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("content-range"), `bytes 0-63/${bytes.length}`);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(0, 64));
  assert.equal((await fetch(`${base}${upload.video.url}`, { headers: { Range: `bytes=${bytes.length}-` } })).status, 416);
  const settings = { ...original.settings, backgroundColor: "#101820", video: upload.video,
    matchMode: "any", rules: [{ type: "temperature", operator: "gte", value: 10 }, { type: "precipitation", value: "rain" }] };
  const savedResponse = await put({ settings, version: snapshot.version });
  const saved = await savedResponse.json();
  assert.equal(savedResponse.status, 200, JSON.stringify(saved));
  snapshot = saved; changed = true;
  assert.equal((await put({ settings, version: original.version })).status, 409);
  const publicSnapshot = await (await fetch(`${base}/api/settings`)).json();
  assert.deepEqual(publicSnapshot.settings, settings);
  const html = await (await fetch(base)).text();
  assert.ok(html.includes("#101820"), "Main page must receive the saved background");
  assert.ok(html.includes(upload.video.url), "Main page must receive the uploaded video");
  const admin = await (await fetch(`${base}/admin`, { headers: { Cookie: cookie } })).text();
  assert.ok(admin.includes('id="title-heading">Title</h2>') && admin.includes("Add condition"));
  assert.ok(!admin.includes("영상과 배경, 영상이 시작되는 순간을 정하세요."));
  assert.ok(!admin.includes("변경사항 저장"));
  for (const label of ["Apply title", "Apply videos", "Apply color", "Apply location", "Apply conditions", "Change username", "Change password", "Show password", "Normal 재생", "24/7 재생", "Condition 적용"]) assert.ok(admin.includes(label), label);

  // Simulate editing several sections while saving only one of them.
  const titleDraft = { ...snapshot.settings, title: "섹션 저장 확인", backgroundColor: "invalid", video: null };
  const titleResponse = await put({ settings: mergeSettingsSection(snapshot.settings, titleDraft, "title"), version: snapshot.version });
  assert.equal(titleResponse.status, 200);
  snapshot = await titleResponse.json();
  assert.equal(snapshot.settings.title, "섹션 저장 확인");
  assert.equal(snapshot.settings.backgroundColor, settings.backgroundColor);
  assert.deepEqual(snapshot.settings.video, settings.video);
  assert.deepEqual(snapshot.settings.rules, settings.rules);
  const colorDraft = { ...snapshot.settings, title: "저장하면 안 되는 제목", backgroundColor: "#223344" };
  const colorResponse = await put({ settings: mergeSettingsSection(snapshot.settings, colorDraft, "background"), version: snapshot.version });
  assert.equal(colorResponse.status, 200);
  snapshot = await colorResponse.json();
  assert.equal(snapshot.settings.title, "섹션 저장 확인");
  assert.equal(snapshot.settings.backgroundColor, "#223344");
  const logout = await fetch(`${base}/api/admin/logout`, { method: "POST", headers: { Cookie: cookie, Origin: base } });
  assert.equal(logout.status, 200);
  assert.ok(logout.headers.get('set-cookie')?.includes('Max-Age=0'));
  console.log(JSON.stringify({ status: "passed", uploadedVideo: upload.video.url,
    checks: ["admin sign-in", "unauthorized rejection", "CSRF rejection", "validation", "upload", "media bytes", "seeking", "settings save", "version conflict", "main page propagation", "admin page"] }));
} finally {
  if (changed) {
    const restored = await put({ settings: original.settings, version: snapshot.version });
    assert.equal(restored.status, 200, "Original settings must be restored");
    console.log("Original settings restored.");
  }
}
