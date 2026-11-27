import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hashPassword } from "../lib/auth.ts";
import { encryptDisplayPassword, decryptDisplayPassword, rememberDisplayPassword, getDisplayPassword } from "../lib/password-display.ts";
import { getDatabase, closeDatabase, readAdminAccount, writeAdminAccount, readPasswordDisplay, writePasswordDisplay, writeSettingsRow, readSettingsRow } from "../lib/storage.ts";

const directory = await mkdtemp(join(tmpdir(), "password-display-test-"));
const oldData = process.env.DATA_DIR, oldUploads = process.env.UPLOAD_DIR;
process.env.DATA_DIR = join(directory, "data"); process.env.UPLOAD_DIR = join(directory, "uploads");
after(async () => {
  closeDatabase();
  if (oldData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = oldData;
  if (oldUploads === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = oldUploads;
  await rm(directory, { recursive: true, force: true });
});
const password = "test-password-display";
const credentials = { username: "test-admin", passwordHash: hashPassword(password), secret: "a".repeat(64) };

test("password display is randomized authenticated encryption bound to the password hash and server secret", () => {
  const encrypted = encryptDisplayPassword(password, credentials);
  assert.notEqual(encrypted, encryptDisplayPassword(password, credentials));
  assert.ok(!encrypted.includes(password));
  assert.equal(decryptDisplayPassword(encrypted, credentials), password);
  assert.equal(decryptDisplayPassword(encrypted, { ...credentials, secret: "b".repeat(64) }), null);
  assert.equal(decryptDisplayPassword(encrypted, { ...credentials, passwordHash: hashPassword("another-password") }), null);
  const parts = encrypted.split("."); parts[2] = Buffer.alloc(16).toString("base64url");
  assert.equal(decryptDisplayPassword(parts.join("."), credentials), null);
  assert.equal(decryptDisplayPassword("bad", credentials), null);
});

test("only a verified password is remembered; encrypted display survives reopening and ID changes", async () => {
  writeAdminAccount(credentials.username, credentials.passwordHash);
  assert.equal(await rememberDisplayPassword("wrong", credentials), false);
  assert.equal(readPasswordDisplay(), null);
  assert.equal(await rememberDisplayPassword(password, credentials), true);
  assert.ok(!readPasswordDisplay()!.ciphertext.includes(password));
  closeDatabase();
  assert.equal(await getDisplayPassword(credentials), password);
  const renamed = { ...credentials, username: "renamed-admin" };
  writeAdminAccount(renamed.username, renamed.passwordHash, credentials);
  assert.equal(await getDisplayPassword(renamed), password);
});

test("password changes invalidate old display data and stale verified credentials cannot overwrite it", async () => {
  const next = { ...credentials, username: "renamed-admin", passwordHash: hashPassword("updated-test-password") };
  writeAdminAccount(next.username, next.passwordHash);
  assert.equal(readPasswordDisplay(), null);
  assert.equal(await rememberDisplayPassword(password, credentials), false);
  assert.equal(await rememberDisplayPassword("updated-test-password", next), true);
  assert.equal(await getDisplayPassword(credentials), null);
  assert.equal(await getDisplayPassword(next), "updated-test-password");
  writePasswordDisplay("tampered", next);
  assert.equal(await getDisplayPassword(next), null);
});

test("version 2 databases migrate without changing account credentials or site settings", () => {
  const account = readAdminAccount();
  const settings = writeSettingsRow('{"title":"preserved"}', 0);
  getDatabase().exec("DROP TABLE admin_password_display; PRAGMA user_version=2;");
  closeDatabase();
  assert.deepEqual(readAdminAccount(), account);
  assert.deepEqual(readSettingsRow(), settings);
  assert.equal(getDatabase().prepare("PRAGMA user_version").get()!.user_version, 6);
  assert.equal(readPasswordDisplay(), null);
});
