import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startUpdateStatusServer } from "../scripts/update-status-server.mjs";
import type { UpdateJob } from "../lib/update-progress.ts";
import { createSession, SESSION_COOKIE } from "../lib/admin-session.ts";

test("the temporary status server requires the current administrator session and exposes no private data", async () => {
  const directory = mkdtempSync(join(tmpdir(), "update-status-test-"));
  const account = { username: "operator", passwordHash: `scrypt:${"a".repeat(32)}:${"b".repeat(128)}`, secret: "secret".repeat(12) };
  const database = new DatabaseSync(join(directory, "app.sqlite"));
  database.exec("CREATE TABLE admin_account(id TEXT,username TEXT,password_hash TEXT)");
  database.prepare("INSERT INTO admin_account VALUES('main',?,?)").run(account.username, account.passwordHash);
  let phase: UpdateJob["phase"] = "installing";
  let progress = 25;
  const status = await startUpdateStatusServer({ port: 0, host: "127.0.0.1", commit: "a".repeat(40),
    environment: { NODE_ENV: "test", DATA_DIR: directory, SESSION_SECRET: account.secret, ADMIN_USERNAME: "old-admin", ADMIN_PASSWORD_HASH: "unused" },
    getJob: () => ({ id: "job", phase, progress, message: "Updating", updatedAt: Date.now() }),
  });
  try {
    const base = `http://127.0.0.1:${(status.server.address() as { port: number }).port}`;
    const headers = { Cookie: `${SESSION_COOKIE}=${createSession(account)}` };
    const get = (options = {}) => fetch(`${base}/api/admin/updates`, options);
    assert.equal((await get()).status, 401);
    assert.equal((await get({ headers: { Cookie: `${SESSION_COOKIE}=invalid` } })).status, 401);
    assert.equal((await get({ headers: { Cookie: `${SESSION_COOKIE}=${createSession(account, Date.now() - 9 * 60 * 60_000)}` } })).status, 401);
    const response = await get({ headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.job.progress, 25);
    assert.ok(!JSON.stringify(body).includes(account.secret));
    assert.ok(!JSON.stringify(body).includes(account.passwordHash));
    phase = "building"; progress = 65;
    assert.equal((await (await get({ headers })).json()).job.progress, 65);
    assert.equal((await get({ method: "POST", headers })).status, 409);
    const unavailable = await fetch(`${base}/api/settings`);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("retry-after"), "5");
    database.prepare("UPDATE admin_account SET password_hash=?").run(`scrypt:${"c".repeat(32)}:${"d".repeat(128)}`);
    assert.equal((await get({ headers })).status, 401, "Account changes revoke old progress sessions");
  } finally {
    await status.close(); database.close(); rmSync(directory, { recursive: true, force: true });
  }
});
