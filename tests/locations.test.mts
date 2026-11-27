import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWeatherLocation, DEFAULT_WEATHER_LOCATION, weatherLocationSchema, type RegionOption } from "../lib/weather-location.ts";
import { fetchRegionOptions, resolveWeatherLocation } from "../lib/weather-regions.ts";
import { baseTime, isCurrentWeather, matchesWeatherLocation, parseObservation, fetchSeoulWeather } from "../lib/seoul-weather.ts";
import { fetchSkyWeather, parsePublicSkyForecast } from "../lib/sky-weather.ts";
import { getCurrentWeather } from "../lib/current-weather.ts";
import { DEFAULT_SETTINGS, settingsSchema, shouldPlay } from "../lib/site-settings.ts";
import { mergeSettingsSection } from "../lib/settings-sections.ts";
import { closeDatabase, writeSettingsRow, readSettingsRow } from "../lib/storage.ts";
import { getSiteSettings, saveSiteSettings } from "../lib/settings-store.ts";

const directory = await mkdtemp(join(tmpdir(), "locations-weather-test-"));
const previousPaths = { data: process.env.DATA_DIR, uploads: process.env.UPLOAD_DIR };
process.env.DATA_DIR = join(directory, "data"); process.env.UPLOAD_DIR = join(directory, "uploads");
after(async () => {
  closeDatabase();
  for (const [key, value] of [["DATA_DIR", previousPaths.data], ["UPLOAD_DIR", previousPaths.uploads]]) {
    if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
  }
  await rm(directory, { recursive: true, force: true });
});

const seoul: RegionOption = { code: "1100000000", name: "서울특별시", nx: 60, ny: 127 };
const mapo: RegionOption = { code: "1144000000", name: "마포구", nx: 59, ny: 127 };
const seogyo: RegionOption = { code: "1144066000", name: "서교동", nx: 59, ny: 126 };
const hapjeong: RegionOption = { code: "1144068000", name: "합정동", nx: 59, ny: 126 };
const busan: RegionOption = { code: "2600000000", name: "부산광역시", nx: 98, ny: 76 };
const selected = createWeatherLocation(seoul, mapo, seogyo);
const another = createWeatherLocation(busan);
const now = Date.parse("2026-11-26T12:20:00+09:00");

function observation(nx: number, ny: number, date = "20261126", time = "1200", pty = "3", temperature = "-1") {
  return { response: { header: { resultCode: "00" }, body: { items: { item: [
    { category: "PTY", obsrValue: pty, baseDate: date, baseTime: time, nx, ny },
    { category: "T1H", obsrValue: temperature, baseDate: date, baseTime: time, nx, ny },
  ] } } } };
}

test("legacy settings keep their original address without rewriting stored settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "video-location-test-"));
  const previousData = process.env.DATA_DIR, previousUploads = process.env.UPLOAD_DIR;
  process.env.DATA_DIR = join(root, "data"); process.env.UPLOAD_DIR = join(root, "uploads");
  try {
    const { location: _, ...legacy } = { ...DEFAULT_SETTINGS, video: null };
    const config = JSON.stringify(legacy);
    writeSettingsRow(config, 0);
    const original = await getSiteSettings();
    assert.deepEqual(original.settings.location, DEFAULT_WEATHER_LOCATION);
    assert.equal(readSettingsRow()!.config, config);
    const candidate = mergeSettingsSection(original.settings, { ...original.settings, location: another, title: "unsaved" }, "location");
    assert.equal(candidate.title, original.settings.title);
    await saveSiteSettings(candidate, original.version);
    closeDatabase();
    assert.deepEqual((await getSiteSettings()).settings.location, another);
  } finally {
    closeDatabase();
    if (previousData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previousData;
    if (previousUploads === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = previousUploads;
    await rm(root, { recursive: true, force: true });
  }
});

test("province, city and district selections use the selected region's own grid", () => {
  assert.equal(createWeatherLocation(seoul).code, seoul.code);
  assert.equal(createWeatherLocation(seoul, mapo).ny, 127);
  assert.equal(selected.ny, 126);
  assert.equal(selected.name, "서울특별시 마포구 서교동");
  assert.equal(weatherLocationSchema.safeParse({ ...selected, code: seoul.code }).success, false);
  assert.equal(weatherLocationSchema.safeParse({ ...selected, city: null }).success, false);
  assert.equal(weatherLocationSchema.safeParse({ ...selected, nx: 0 }).success, false);
  const { location: _, ...old } = DEFAULT_SETTINGS;
  assert.deepEqual(settingsSchema.parse(old).location, DEFAULT_WEATHER_LOCATION);
});

test("location names and grids are resolved against the official administrative hierarchy", async () => {
  const load = async (level: string, province?: string, city?: string) => {
    if (level === "province") return [seoul, busan];
    if (level === "city" && province === seoul.code) return [mapo];
    if (level === "district" && province === seoul.code && city === mapo.code) return [seogyo];
    return [];
  };
  assert.deepEqual(await resolveWeatherLocation(selected, load), selected);
  assert.deepEqual(await resolveWeatherLocation(another, load), another);
  await assert.rejects(resolveWeatherLocation({ ...selected, nx: 60 }, load), /INVALID_LOCATION/);
  await assert.rejects(resolveWeatherLocation({ ...selected, name: "wrong label" }, load), /INVALID_LOCATION/);
  await assert.rejects(resolveWeatherLocation({ ...selected, province: another.province }, load), /INVALID_LOCATION/);
});

test("location directory requests use the required parents and reject malformed provider data", async () => {
  const requests: URL[] = [];
  const fetcher = (async (input: URL | RequestInfo) => {
    requests.push(new URL(String(input)));
    return Response.json([{ code: seogyo.code, name: seogyo.name, x: "59", y: "126" }]);
  }) as typeof fetch;
  assert.deepEqual(await fetchRegionOptions("district", seoul.code, mapo.code, fetcher), [seogyo]);
  assert.equal(requests[0].searchParams.get("type"), "DONG");
  assert.equal(requests[0].searchParams.get("wideCode"), seoul.code);
  assert.equal(requests[0].searchParams.get("cityCode"), mapo.code);
  await assert.rejects(fetchRegionOptions("province", "", "", (async () => Response.json([{ code: "bad", name: "bad", x: 0, y: 0 }])) as typeof fetch));
});

test("observations and conditional playback reject other locations even when they share a grid", () => {
  const weather = parseObservation(observation(59, 126), now, selected);
  assert.equal(isCurrentWeather(weather, now), true);
  assert.equal(matchesWeatherLocation(weather, selected), true);
  assert.equal(shouldPlay({ ...DEFAULT_SETTINGS, location: selected }, weather, now), true);
  assert.equal(shouldPlay({ ...DEFAULT_SETTINGS, location: another }, weather, now), false);
  assert.equal(shouldPlay({ ...DEFAULT_SETTINGS, location: createWeatherLocation(seoul, mapo, hapjeong) }, weather, now), false);
  assert.throws(() => parseObservation(observation(59, 126), now, another));
  const candidate = mergeSettingsSection(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, location: another }, "title");
  assert.deepEqual(candidate.location, DEFAULT_SETTINGS.location);
});

test("observation and sky requests both use the chosen grid instead of the default Seoul grid", async () => {
  const requests: URL[] = [];
  const xml = '<wid><header><tm>202611261100</tm><x>98</x><y>76</y></header><body><data><hour>15</hour><day>0</day><sky>3</sky></data></body></wid>';
  const fetcher = (async (input: URL | RequestInfo) => {
    const url = new URL(String(input)); requests.push(url);
    if (url.pathname.endsWith("getUltraSrtNcst")) return Response.json(observation(98, 76));
    if (url.hostname === "apis.data.go.kr") return new Response(null, { status: 403 });
    return new Response(xml);
  }) as typeof fetch;
  const weather = await fetchSeoulWeather("test", now, fetcher, another);
  const sky = await fetchSkyWeather("test", now, fetcher, another);
  assert.equal(weather.location, another.name);
  assert.equal(weather.locationCode, another.code);
  assert.equal(sky.sky, "cloudy");
  assert.equal(requests[0].searchParams.get("nx"), "98");
  assert.equal(requests[1].searchParams.get("ny"), "76");
  assert.equal(requests[2].searchParams.get("gridx"), "98");
  assert.equal(requests[2].searchParams.get("gridy"), "76");
  assert.throws(() => parsePublicSkyForecast(xml, now));
});

test("weather caches stay separate across location changes", async () => {
  const previousFetch = globalThis.fetch, previousKey = process.env.KMA_SERVICE_KEY;
  process.env.KMA_SERVICE_KEY = "test";
  let observationCalls = 0;
  globalThis.fetch = (async (input: URL | RequestInfo) => {
    const url = new URL(String(input));
    if (!url.pathname.endsWith("getUltraSrtNcst")) return new Response(null, { status: 503 });
    observationCalls++;
    const base = baseTime(Date.now()), nx = Number(url.searchParams.get("nx")), ny = Number(url.searchParams.get("ny"));
    return Response.json(observation(nx, ny, base.date, base.time, "3", nx === 98 ? "-5" : "-1"));
  }) as typeof fetch;
  try {
    const first = await getCurrentWeather(selected), second = await getCurrentWeather(another), again = await getCurrentWeather(selected);
    assert.equal(first.temperatureC, -1); assert.equal(second.temperatureC, -5);
    assert.equal(first.locationCode, selected.code); assert.equal(second.locationCode, another.code);
    assert.deepEqual(again, first); assert.equal(observationCalls, 2);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.KMA_SERVICE_KEY; else process.env.KMA_SERVICE_KEY = previousKey;
  }
});
