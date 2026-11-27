import { test, after } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase } from "../lib/storage.ts";
import assert from "node:assert/strict";
import { describeWeather, parseObservation, baseTime, WEATHER_LOCATION } from "../lib/seoul-weather.ts";
import { skyBaseTime, parseSkyForecast, parsePublicSkyForecast, fetchSkyWeather } from "../lib/sky-weather.ts";
import { getCurrentWeather } from "../lib/current-weather.ts";

const directory = await mkdtemp(join(tmpdir(), "sky-weather-test-"));
const previousPaths = { data: process.env.DATA_DIR, uploads: process.env.UPLOAD_DIR };
process.env.DATA_DIR = join(directory, "data"); process.env.UPLOAD_DIR = join(directory, "uploads");
after(async () => {
  closeDatabase();
  for (const [key, value] of [["DATA_DIR", previousPaths.data], ["UPLOAD_DIR", previousPaths.uploads]]) {
    if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
  }
  await rm(directory, { recursive: true, force: true });
});

const now = Date.parse("2026-11-26T12:20:00+09:00");
const base = { date: "20261126", time: "1130" };
function forecast(code = "1", time = "1200") {
  return { response: { header: { resultCode: "00" }, body: { items: { item: [{
    category: "SKY", fcstValue: code, fcstDate: "20261126", fcstTime: time,
    baseDate: base.date, baseTime: base.time, nx: 59, ny: 126,
  }] } } } };
}

test("sky release selection respects HH45 publication and Korean midnight", () => {
  assert.deepEqual(skyBaseTime(Date.parse("2026-11-26T12:44:00+09:00")), base);
  assert.deepEqual(skyBaseTime(Date.parse("2026-11-26T12:45:00+09:00")), { date: "20261126", time: "1230" });
  assert.deepEqual(skyBaseTime(Date.parse("2026-01-01T00:20:00+09:00")), { date: "20251231", time: "2330" });
});

test("sky uses the nearest valid forecast and rejects wrong locations, distant times and invalid codes", () => {
  const payload = forecast("3", "1300");
  payload.response.body.items.item.push(...forecast("1").response.body.items.item);
  assert.equal(parseSkyForecast(payload, now, base).sky, "clear");
  for (const code of ["2", "999", ""]) assert.throws(() => parseSkyForecast(forecast(code), now, base));
  assert.throws(() => parseSkyForecast(forecast("1", "1400"), now, base));
  const wrongGrid = forecast(); wrongGrid.response.body.items.item[0].nx = 61;
  assert.throws(() => parseSkyForecast(wrongGrid, now, base));
  assert.throws(() => parseSkyForecast(forecast(), now, { ...base, time: "1030" }));
});

test("observed precipitation overrides sky; missing or old sky is never assumed clear", () => {
  const state = {
    temperatureC: 0, precipitationType: 0, snowing: false, source: "KMA" as const, location: WEATHER_LOCATION,
    observedAt: new Date(now).toISOString(), expiresAt: new Date(now + 90 * 60_000).toISOString(),
  };
  for (const [code, label] of [["1", "맑음"], ["3", "구름 많음"], ["4", "흐림"]]) {
    assert.equal(describeWeather({ ...state, ...parseSkyForecast(forecast(code), now, base) }, now), label);
  }
  const sky = parseSkyForecast(forecast(), now, base);
  for (const [precipitationType, label] of [[1, "비"], [2, "비/눈"], [3, "눈"], [5, "비"], [6, "비/눈"], [7, "눈"]] as const) {
    assert.equal(describeWeather({ ...state, ...sky, precipitationType }, now), label);
  }
  assert.equal(describeWeather(state, now), null);
  assert.equal(describeWeather({ ...state, ...sky }, now + 2 * 60 * 60_000), null);
});

function publicForecast(stamp = "202611261100", hour = "15", day = "0", sky = "3") {
  return `<?xml version="1.0"?><wid><header><tm>${stamp}</tm><x>59</x><y>126</y></header><body><data seq="0"><hour>${hour}</hour><day>${day}</day><sky>${sky}</sky></data></body></wid>`;
}

test("public KMA forecasts provide real sky data when the authenticated forecast is unavailable", async () => {
  const requests: URL[] = [];
  const fetcher = (async (input: URL | RequestInfo) => {
    const url = new URL(String(input)); requests.push(url);
    return url.hostname === "apis.data.go.kr" ? new Response(null, { status: 403 }) : new Response(publicForecast());
  }) as typeof fetch;
  const result = await fetchSkyWeather("test-key", now, fetcher);
  assert.equal(result.sky, "cloudy");
  assert.equal(result.skySource, "kma-public");
  assert.equal(result.skyForecastAt, "2026-11-26T06:00:00.000Z");
  assert.equal(requests[1].hostname, "www.kma.go.kr");
  assert.equal(requests[1].searchParams.get("gridx"), "59");
  assert.equal(requests[1].searchParams.get("gridy"), "126");
  assert.equal(requests[1].searchParams.has("serviceKey"), false);
  const state = { ...parseObservation({ response: { header: { resultCode: "00" }, body: { items: { item: [
    { category: "PTY", obsrValue: "0", baseDate: "20261126", baseTime: "1200", nx: 59, ny: 126 },
  ] } } } }, now), ...result };
  assert.equal(describeWeather(state, now), "구름 많음");
  assert.equal(describeWeather(state, now + 5 * 60 * 60_000), null);
});

test("public forecasts handle midnight and reject stale, future, wrong-grid and malformed data", () => {
  const midnight = Date.parse("2026-01-01T00:20:00+09:00");
  assert.equal(parsePublicSkyForecast(publicForecast("202512312300", "3", "1", "1"), midnight).skyForecastAt, "2025-12-31T18:00:00.000Z");
  assert.equal(parsePublicSkyForecast(publicForecast("202512312300", "24", "0", "4"), midnight).sky, "overcast");
  assert.throws(() => parsePublicSkyForecast(publicForecast("202611260500"), now));
  assert.throws(() => parsePublicSkyForecast(publicForecast("202611261400"), now));
  assert.throws(() => parsePublicSkyForecast(publicForecast().replace("<x>59</x>", "<x>61</x>"), now));
  assert.throws(() => parsePublicSkyForecast(publicForecast("202611261100", "15", "1"), now));
  assert.throws(() => parsePublicSkyForecast(publicForecast("202611261100", "15", "0", "999"), now));
  assert.throws(() => parsePublicSkyForecast("<!DOCTYPE wid>" + publicForecast(), now));
  assert.throws(() => parsePublicSkyForecast("<html>error</html>", now));
});

test("sky retries an unavailable release and preserves the observation service's grid and key encoding", async () => {
  const requests: URL[] = [];
  const mockFetch = (async (input: URL | RequestInfo) => {
    requests.push(new URL(String(input)));
    if (requests.length === 1) return Response.json({ response: { header: { resultCode: "03" } } });
    const payload = forecast("4"); payload.response.body.items.item[0].baseTime = "1030";
    return Response.json(payload);
  }) as typeof fetch;
  assert.equal((await fetchSkyWeather("test+key/with=symbols", now, mockFetch)).sky, "overcast");
  assert.equal(requests[0].searchParams.get("base_time"), "1130");
  assert.equal(requests[1].searchParams.get("base_time"), "1030");
  assert.equal(requests[0].searchParams.get("serviceKey"), "test+key/with=symbols");
  assert.equal(requests[0].searchParams.get("nx"), "59");
  assert.equal(requests[0].searchParams.get("ny"), "126");
});

test("sky API failure preserves current observations and snow playback data", async () => {
  const originalFetch = globalThis.fetch, originalKey = process.env.KMA_SERVICE_KEY;
  process.env.KMA_SERVICE_KEY = "test";
  const current = baseTime(Date.now());
  const payload = { response: { header: { resultCode: "00" }, body: { items: { item: [
    { category: "PTY", obsrValue: "3", baseDate: current.date, baseTime: current.time, nx: 59, ny: 126 },
    { category: "T1H", obsrValue: "-2.5", baseDate: current.date, baseTime: current.time, nx: 59, ny: 126 },
  ] } } } };
  globalThis.fetch = (async input => String(input).includes("getUltraSrtFcst") ? new Response(null, { status: 503 }) : Response.json(payload)) as typeof fetch;
  try {
    const result = await getCurrentWeather();
    assert.deepEqual(result, parseObservation(payload, Date.now()));
    assert.equal(result.snowing, true);
    assert.equal(result.temperatureC, -2.5);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.KMA_SERVICE_KEY;
    else process.env.KMA_SERVICE_KEY = originalKey;
  }
});
