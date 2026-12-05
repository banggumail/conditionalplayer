import { test } from "node:test";
import assert from "node:assert/strict";
import { checkForUpdate, createUpdateChecker } from "../lib/update-check.ts";

const options = { repository: "banggumail/conditionalplayer", branch: "main", commit: "a".repeat(40) };
function mock(status: string, ahead_by: number): typeof fetch {
  return async url => String(url).includes("/contents/")
    ? Response.json({ version: "1.2.0" }) : Response.json({ status, ahead_by });
}

test("update checks distinguish upstream changes from local unpushed commits", async () => {
  for (const status of ["ahead", "diverged"]) assert.equal((await checkForUpdate(options, mock(status, 1))).status, "available");
  for (const status of ["behind", "identical"]) assert.deepEqual(await checkForUpdate(options, mock(status, 0)), { status: "current" });
});

test("only GitHub receives credentials and branch names are encoded", async () => {
  let calls = 0;
  const result = await checkForUpdate({ ...options, branch: "release/next", token: "test-token" }, async (url, init) => {
    calls++;
    assert.equal(url, calls === 1
      ? `https://api.github.com/repos/banggumail/conditionalplayer/compare/${options.commit}...release%2Fnext`
      : "https://api.github.com/repos/banggumail/conditionalplayer/contents/package.json?ref=release%2Fnext");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal);
    if (calls === 2) {
      assert.equal(new Headers(init?.headers).get("accept"), "application/vnd.github.raw+json");
      return Response.json({ version: "1.2.0", html_url: "https://untrusted.example/" });
    }
    return Response.json({ status: "ahead", ahead_by: 2, html_url: "https://untrusted.example/" });
  });
  assert.equal(calls, 2);
  assert.equal(result.url, `https://github.com/banggumail/conditionalplayer/compare/${options.commit}...release%2Fnext`);
  assert.equal(result.latestVersion, "1.2.0");
  assert.equal(result.notesUrl, "https://github.com/banggumail/conditionalplayer/blob/release%2Fnext/CHANGELOG.md");
  for (const override of [{ repository: "https://bad.example/repo" }, { commit: "" }, { branch: "" }]) {
    assert.equal((await checkForUpdate({ ...options, ...override }, async () => { throw new Error("must not request"); })).status, "unavailable");
  }
});

test("version lookup failures retain a confirmed update without inventing the target version", async () => {
  for (const body of [{}, { version: 123 }, { version: "1.2" }, { version: "<script>" }, null]) {
    const result = await checkForUpdate(options, async url => String(url).includes("/contents/")
      ? Response.json(body) : Response.json({ status: "ahead", ahead_by: 1 }));
    assert.equal(result.status, "available");
    assert.equal(result.latestVersion, undefined);
    assert.equal(result.notesUrl, "https://github.com/banggumail/conditionalplayer/blob/main/CHANGELOG.md");
  }
  for (const failure of ["offline", "invalid-json", "not-found"]) {
    const result = await checkForUpdate(options, async url => {
      if (!String(url).includes("/contents/")) return Response.json({ status: "ahead", ahead_by: 1 });
      if (failure === "offline") throw new Error("offline");
      return new Response(failure === "invalid-json" ? "invalid" : null, { status: failure === "not-found" ? 404 : 200 });
    });
    assert.equal(result.status, "available");
    assert.equal(result.latestVersion, undefined);
  }
});

test("authentication failures, rate limits, invalid responses and offline checks do not claim current", async () => {
  for (const status of [401, 403, 404, 429, 500]) assert.deepEqual(await checkForUpdate(options, async () => new Response(null, { status })), { status: "unavailable" });
  for (const body of [{}, { status: "unknown", ahead_by: 1 }, { status: "ahead", ahead_by: -1 }]) {
    assert.equal((await checkForUpdate(options, async () => Response.json(body))).status, "unavailable");
  }
  assert.equal((await checkForUpdate(options, async () => { throw new Error("offline"); })).status, "unavailable");
});

test("concurrent requests share one check and the result expires after five minutes", async () => {
  let calls = 0, now = 0;
  const check = createUpdateChecker(async () => { calls++; return { status: "available", url: "https://github.com/banggumail/conditionalplayer" }; }, () => now);
  await Promise.all([check(options), check(options), check(options)]);
  assert.equal(calls, 1);
  now = 299_999; await check(options); assert.equal(calls, 1);
  now = 300_001; await check(options); assert.equal(calls, 2);
});
