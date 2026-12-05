import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, getDatabase, readSettingsRow, writeSettingsRow } from "../lib/storage.ts";
import { deleteWeatherServiceKey, getWeatherApiStatus, getWeatherServiceKey, saveWeatherServiceKey } from "../lib/weather-api-settings.ts";
import { weatherApiSchema } from "../lib/weather-api-schema.ts";
import { getCurrentWeather } from "../lib/current-weather.ts";
import { baseTime } from "../lib/seoul-weather.ts";

const directory = await mkdtemp(join(tmpdir(), "weather-api-settings-test-"));
const names = ["DATA_DIR", "UPLOAD_DIR", "KMA_SERVICE_KEY", "SESSION_SECRET"];
const previous = new Map(names.map(name => [name, process.env[name]]));
process.env.DATA_DIR = join(directory, "data"); process.env.UPLOAD_DIR = join(directory, "uploads");
process.env.SESSION_SECRET = "test-weather-key-secret".repeat(3);
beforeEach(() => {
  getDatabase().exec("DELETE FROM weather_api_settings");
  delete process.env.KMA_SERVICE_KEY;
});
after(async () => {
  closeDatabase();
  for (const [name, value] of previous) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await rm(directory, { recursive: true, force: true });
});

test("missing and environment-only keys expose status without returning secrets", () => {
  assert.equal(getWeatherServiceKey(), null);
  assert.deepEqual(getWeatherApiStatus(), { configured: false, source: null, updatedAt: null });
  process.env.KMA_SERVICE_KEY = "environment-test-key";
  assert.equal(getWeatherServiceKey(), "environment-test-key");
  assert.deepEqual(getWeatherApiStatus(), { configured: true, source: "environment", updatedAt: null });
});

test("admin keys are encrypted, survive reopening, override the environment, and replace previous keys", () => {
  process.env.KMA_SERVICE_KEY = "environment-test-key";
  const key = "test+admin/key=123";
  const status = saveWeatherServiceKey(`  ${key}  `);
  assert.equal(status.configured, true); assert.equal(status.source, "admin"); assert.ok(status.updatedAt);
  assert.equal(JSON.stringify(status).includes(key), false);
  const row = getDatabase().prepare("SELECT ciphertext FROM weather_api_settings").get()!;
  assert.equal(String(row.ciphertext).includes(key), false);
  closeDatabase(); assert.equal(getWeatherServiceKey(), key);
  saveWeatherServiceKey("replacement-test-key");
  assert.equal(getWeatherServiceKey(), "replacement-test-key");
});

test("blank, oversized and malformed input cannot overwrite a saved key", () => {
  saveWeatherServiceKey("preserved-test-key");
  for (const value of ["", "  ", "bad key", "bad\nkey", "a".repeat(2049)]) {
    assert.equal(weatherApiSchema.safeParse({ serviceKey: value }).success, false);
    assert.throws(() => saveWeatherServiceKey(value));
  }
  assert.equal(getWeatherServiceKey(), "preserved-test-key");
});

test("deleting a key clears the stored secret and suppresses environment fallback across restarts", async () => {
  process.env.KMA_SERVICE_KEY = "environment-key-to-disable";
  saveWeatherServiceKey("admin-key-to-delete");
  const status = deleteWeatherServiceKey();
  assert.equal(status.configured, false);
  assert.equal(status.source, null);
  assert.equal(getDatabase().prepare("SELECT ciphertext FROM weather_api_settings WHERE id='kma'").get()!.ciphertext, "");
  assert.equal(getWeatherServiceKey(), null);
  closeDatabase();
  assert.equal(getWeatherServiceKey(), null);
  assert.equal(getWeatherApiStatus().configured, false);
  await assert.rejects(getCurrentWeather(), /weather_not_configured/);
  saveWeatherServiceKey("newly-registered-key");
  assert.equal(getWeatherServiceKey(), "newly-registered-key");
  assert.equal(getWeatherApiStatus().configured, true);
});

test("deleting an environment-only key disables its use without modifying the environment", () => {
  process.env.KMA_SERVICE_KEY = "environment-only-key";
  assert.equal(deleteWeatherServiceKey().configured, false);
  assert.equal(process.env.KMA_SERVICE_KEY, "environment-only-key");
  assert.equal(getWeatherServiceKey(), null);
});

test("tampered ciphertext is rejected without falling back to a different key", () => {
  process.env.KMA_SERVICE_KEY = "fallback-test-key";
  saveWeatherServiceKey("protected-test-key");
  const row = getDatabase().prepare("SELECT ciphertext FROM weather_api_settings WHERE id='kma'").get()!;
  const fields = String(row.ciphertext).split(".");
  fields[2] = Buffer.alloc(16).toString("base64url");
  getDatabase().prepare("UPDATE weather_api_settings SET ciphertext=? WHERE id='kma'").run(fields.join("."));
  assert.throws(() => getWeatherServiceKey());
});

test("replacing a key immediately changes upstream requests instead of reusing the previous cache", async () => {
  const originalFetch = globalThis.fetch, requests: URL[] = [];
  const current = baseTime(Date.now());
  globalThis.fetch = (async input => {
    const url = new URL(String(input)); requests.push(url);
    if (!url.pathname.endsWith("getUltraSrtNcst")) return new Response(null, { status: 503 });
    return Response.json({ response: { header: { resultCode: "00" }, body: { items: { item: [
      { category: "PTY", obsrValue: "3", baseDate: current.date, baseTime: current.time, nx: 59, ny: 126 },
      { category: "T1H", obsrValue: "-1", baseDate: current.date, baseTime: current.time, nx: 59, ny: 126 },
    ] } } } });
  }) as typeof fetch;
  try {
    saveWeatherServiceKey("cache-first-key");
    await getCurrentWeather();
    const count = requests.length;
    await getCurrentWeather(); assert.equal(requests.length, count);
    saveWeatherServiceKey("cache-second-key");
    await getCurrentWeather(); assert.ok(requests.length > count);
    const upstream = requests.filter(url => url.pathname.endsWith("getUltraSrtNcst"));
    assert.deepEqual(upstream.map(url => url.searchParams.get("serviceKey")), ["cache-first-key", "cache-second-key"]);
  } finally { globalThis.fetch = originalFetch; }
});

test("schema 4 migrates without changing existing published settings", () => {
  writeSettingsRow('{"preserved":true}', 0);
  const before = readSettingsRow();
  getDatabase().exec("DROP TABLE weather_api_settings; PRAGMA user_version=4;"); closeDatabase();
  assert.equal(getWeatherServiceKey(), null);
  assert.deepEqual(readSettingsRow(), before);
  assert.equal(getDatabase().prepare("PRAGMA user_version").get()!.user_version, 7);
});
