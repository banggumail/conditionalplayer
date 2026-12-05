import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, normalVideos, selectedNormalVideo, settingsSchema, shouldPlay, playbackSource, matchesPlaybackConditions, type SiteSettings } from "../lib/site-settings.ts";
import { MAX_AGE_MS, WEATHER_LOCATION, type WeatherState } from "../lib/seoul-weather.ts";
import { mergeSettingsSection, sectionChanged } from "../lib/settings-sections.ts";

const now = Date.parse("2026-12-05T12:20:00+09:00");
const first = { ...DEFAULT_SETTINGS.video!, url: "https://example.com/snow.mp4", name: "snow.mp4" };
const second = { ...first, url: "https://example.com/rain.mp4", name: "rain.mp4" };
function weather(temperatureC: number | null, precipitationType: number): WeatherState {
  const observed = now - 20 * 60_000;
  return { temperatureC, precipitationType, snowing: [3, 7].includes(precipitationType), source: "KMA", location: WEATHER_LOCATION,
    observedAt: new Date(observed).toISOString(), expiresAt: new Date(observed + MAX_AGE_MS).toISOString() };
}
function settings(): SiteSettings {
  return { ...structuredClone(DEFAULT_SETTINGS), weatherEnabled: false, video: first, normalVideos: [first, second],
    normalVideoConditions: {
      [first.url]: { matchMode: "all", rules: [{ type: "precipitation", value: "snow" }, { type: "temperature", operator: "lte", value: 0 }] },
      [second.url]: { matchMode: "any", rules: [{ type: "precipitation", value: "rain" }, { type: "temperature", operator: "gte", value: 20 }] },
    } };
}

test("old single-video settings survive migration and an empty selection plays nothing", () => {
  const legacy = { ...DEFAULT_SETTINGS } as Partial<SiteSettings>;
  delete legacy.normalVideos;
  delete legacy.normalVideoConditions;
  const migrated = settingsSchema.parse(legacy);
  assert.deepEqual(normalVideos(migrated), [legacy.video]);
  assert.deepEqual(migrated.normalVideoConditions, {});
  assert.deepEqual(normalVideos({ ...migrated, video: null }), []);
  assert.equal(selectedNormalVideo({ ...migrated, video: null }, null, now), null);
});

test("each selected video uses its own AND/OR rules and the public player respects them", () => {
  const config = settings();
  assert.deepEqual(selectedNormalVideo(config, weather(0, 3), now), first);
  assert.deepEqual(selectedNormalVideo(config, weather(10, 1), now), second);
  assert.deepEqual(selectedNormalVideo(config, weather(20, 0), now), second);
  assert.equal(selectedNormalVideo(config, weather(10, 0), now), null);
  assert.equal(selectedNormalVideo(config, weather(null, 3), now), null);
  assert.equal(shouldPlay(config, weather(10, 1), now), true);
  assert.equal(shouldPlay(config, weather(10, 0), now), false);
  // Common source routing still applies before the per-video rules.
  assert.equal(shouldPlay({ ...config, weatherEnabled: true, playbackSources: { normal: true, day: false } }, weather(10, 1), now), false);
});

test("overlapping matches follow saved priority and an unconditional video can be a fallback", () => {
  const config = settings();
  config.normalVideoConditions[second.url] = { matchMode: "always", rules: [] };
  assert.deepEqual(selectedNormalVideo(config, weather(0, 3), now), first);
  assert.deepEqual(selectedNormalVideo(config, weather(10, 0), now), second);
  assert.deepEqual(selectedNormalVideo({ ...config, normalVideos: [second, first] }, weather(0, 3), now), second);
  assert.deepEqual(selectedNormalVideo(config, null, now), second);
});

test("conditional videos reject missing, stale, and wrong-location weather", () => {
  const config = settings(), snow = weather(0, 3);
  assert.equal(selectedNormalVideo(config, null, now), null);
  assert.equal(selectedNormalVideo(config, snow, Date.parse(snow.expiresAt)), null);
  assert.equal(selectedNormalVideo(config, { ...snow, locationCode: "wrong" }, now), null);
});

test("Playback Apply saves selections and conditions without publishing other drafts", () => {
  const saved = structuredClone(DEFAULT_SETTINGS), draft = { ...settings(), title: "Unsaved", daySchedule: Array(24).fill("unready") };
  const applied = mergeSettingsSection(saved, draft, "playback");
  assert.deepEqual(applied.normalVideos, [first, second]);
  assert.deepEqual(applied.normalVideoConditions, draft.normalVideoConditions);
  assert.equal(applied.title, saved.title);
  assert.deepEqual(applied.daySchedule, saved.daySchedule);
  assert.equal(settingsSchema.safeParse(applied).success, true);
  assert.equal(sectionChanged(saved, draft, "playback"), true);
  assert.deepEqual(mergeSettingsSection(saved, draft, "title").normalVideos, []);
});

test("invalid selections and per-video conditions are rejected before saving", () => {
  const config = settings();
  assert.equal(settingsSchema.safeParse(config).success, true);
  for (const invalid of [
    { ...config, normalVideos: [first, first] },
    { ...config, normalVideos: [{ ...first, url: "javascript:alert(1)" }] },
    { ...config, normalVideoConditions: { [first.url]: { matchMode: "all", rules: [] } } },
    { ...config, normalVideoConditions: { [first.url]: { matchMode: "any", rules: [{ type: "temperature", operator: "lte", value: NaN }] } } },
  ]) assert.equal(settingsSchema.safeParse(invalid).success, false);
});

test("Normal-only conditions select their own videos independently of the old common AND rules", () => {
  const config: SiteSettings = { ...settings(), weatherEnabled: true, playbackSources: { normal: true, day: false },
    rules: [{ type: "precipitation", value: "snow" }], matchMode: "all",
    normalPlaybackConditions: [
      { rule: { type: "precipitation", value: "snow" }, video: first },
      { rule: { type: "precipitation", value: "rain" }, video: second },
    ] };
  assert.equal(settingsSchema.safeParse(config).success, true);
  assert.deepEqual(selectedNormalVideo(config, weather(0, 3), now), first);
  assert.deepEqual(selectedNormalVideo(config, weather(10, 1), now), second);
  assert.equal(playbackSource(config, weather(10, 1), now), "normal");
  assert.equal(shouldPlay(config, weather(10, 1), now), true);
  assert.equal(playbackSource(config, weather(10, 0), now), null);
  for (const invalid of [null, { ...weather(0, 3), locationCode: "wrong" }]) {
    assert.equal(playbackSource(config, invalid, now), null);
    assert.equal(selectedNormalVideo(config, invalid, now), null);
  }
  const snow = weather(0, 3);
  assert.equal(selectedNormalVideo(config, snow, Date.parse(snow.expiresAt)), null);
  config.normalPlaybackConditions![1].rule = { type: "temperature", operator: "lte", value: 0 };
  assert.deepEqual(selectedNormalVideo(config, snow, now), first, "First matching condition wins");
  config.normalPlaybackConditions![0].video = null;
  assert.deepEqual(selectedNormalVideo(config, snow, now), second, "A deleted target cannot shadow another matching condition");
  assert.deepEqual(selectedNormalVideo({ ...config, weatherEnabled: false }, null, now), first);
  const applied = mergeSettingsSection(DEFAULT_SETTINGS, config, "playback");
  assert.deepEqual(applied.normalPlaybackConditions, config.normalPlaybackConditions);
  assert.equal(mergeSettingsSection(DEFAULT_SETTINGS, config, "normalVideo").normalPlaybackConditions, null);
});

test("the default source always plays unless a configured condition selects another Normal video", () => {
  const config: SiteSettings = { ...settings(), weatherEnabled: true, defaultPlaybackSource: "day",
    normalPlaybackConditions: [{ rule: { type: "precipitation", value: "rain" }, video: second }],
    daySchedule: Array(24).fill("ready") };
  assert.equal(playbackSource(config, weather(10, 1), now), "normal");
  assert.deepEqual(selectedNormalVideo(config, weather(10, 1), now), second);
  for (const unmatched of [null, weather(10, 0), { ...weather(10, 1), locationCode: "wrong" }]) {
    assert.equal(playbackSource(config, unmatched, now), "day");
    assert.equal(selectedNormalVideo(config, unmatched, now), null);
    assert.equal(shouldPlay(config, unmatched, now), true);
  }
  const normalDefault = { ...config, defaultPlaybackSource: "normal" as const };
  assert.equal(playbackSource(normalDefault, null, now), "normal");
  assert.deepEqual(selectedNormalVideo(normalDefault, null, now), first);
  assert.deepEqual(selectedNormalVideo(normalDefault, weather(10, 1), now), second);
  assert.deepEqual(selectedNormalVideo({ ...normalDefault, weatherEnabled: false }, weather(10, 1), now), first);
  assert.equal(playbackSource({ ...config, weatherEnabled: false }, weather(10, 1), now), "day");
  const snow = weather(10, 1);
  assert.equal(playbackSource(config, snow, Date.parse(snow.expiresAt)), "day");
  const applied = settingsSchema.parse(mergeSettingsSection(DEFAULT_SETTINGS, config, "playback"));
  assert.equal(applied.defaultPlaybackSource, "day");
  assert.deepEqual(applied.normalPlaybackConditions, config.normalPlaybackConditions);
  assert.equal(mergeSettingsSection(DEFAULT_SETTINGS, config, "normalVideo").defaultPlaybackSource, null);
  assert.equal(settingsSchema.safeParse({ ...config, defaultPlaybackSource: "invalid" }).success, false);
});

test("legacy n/a migrates to Always and Condition off without resuming playback", () => {
  const config = settingsSchema.parse({ ...settings(), defaultPlaybackSource: "none", weatherEnabled: true,
    normalPlaybackConditions: [{ rule: { type: "precipitation", value: "rain" }, video: second }],
    daySchedule: Array(24).fill("00000000-0000-4000-8000-000000000001") });
  for (const observation of [weather(10, 1), weather(0, 3), null]) {
    assert.equal(playbackSource(config, observation, now), null);
    assert.equal(selectedNormalVideo(config, observation, now), null);
    assert.equal(shouldPlay(config, observation, now), false);
    assert.equal(matchesPlaybackConditions(config, observation, now), false);
  }
  const applied = settingsSchema.parse(mergeSettingsSection(DEFAULT_SETTINGS, config, "playback"));
  assert.equal(applied.defaultPlaybackSource, "normal");
  assert.equal(applied.alwaysEnabled, false);
  assert.equal(applied.weatherEnabled, false);
  assert.equal(playbackSource(applied, weather(10, 1), now), null);
  assert.equal(settingsSchema.safeParse({ ...config, normalPlaybackConditions: [], rules: [] }).success, true);
  assert.deepEqual(selectedNormalVideo({ ...applied, alwaysEnabled: true }, null, now), first);
});

test("Always independently gates the selected default source while Condition can still select a matching video", () => {
  for (const defaultPlaybackSource of ["normal", "day"] as const) {
    const config: SiteSettings = { ...settings(), defaultPlaybackSource, alwaysEnabled: false, weatherEnabled: false,
      normalPlaybackConditions: [{ rule: { type: "precipitation", value: "rain" }, video: second }], daySchedule: Array(24).fill("ready") };
    assert.equal(playbackSource(config, weather(10, 1), now), null);
    assert.equal(selectedNormalVideo(config, weather(10, 1), now), null);
    assert.equal(shouldPlay(config, weather(10, 1), now), false);
    assert.equal(playbackSource({ ...config, alwaysEnabled: true }, null, now), defaultPlaybackSource);
    assert.equal(playbackSource({ ...config, weatherEnabled: true }, weather(10, 1), now), "normal");
    assert.deepEqual(selectedNormalVideo({ ...config, weatherEnabled: true }, weather(10, 1), now), second);
    assert.equal(playbackSource({ ...config, weatherEnabled: true }, weather(10, 0), now), null);
    assert.equal(playbackSource({ ...config, weatherEnabled: true }, null, now), null);
    const applied = settingsSchema.parse(mergeSettingsSection(DEFAULT_SETTINGS, config, "playback"));
    assert.equal(applied.alwaysEnabled, false);
    assert.equal(applied.defaultPlaybackSource, defaultPlaybackSource);
    assert.equal(mergeSettingsSection(DEFAULT_SETTINGS, config, "normalVideo").alwaysEnabled, true);
  }
  const legacy = { ...DEFAULT_SETTINGS } as Partial<SiteSettings>;
  delete legacy.alwaysEnabled;
  assert.equal(settingsSchema.parse(legacy).alwaysEnabled, true);
});

test("conditions can route to 24/7 or a specific Normal file, taking priority over either Always source", () => {
  const config: SiteSettings = { ...settings(), defaultPlaybackSource: "normal", alwaysEnabled: true, weatherEnabled: true,
    normalPlaybackConditions: [
      { rule: { type: "precipitation", value: "rain" }, source: "day", video: null },
      { rule: { type: "temperature", operator: "lte", value: 10 }, source: "normal", video: second },
    ], daySchedule: Array(24).fill("ready") };
  for (const defaultPlaybackSource of ["normal", "day"] as const) for (const alwaysEnabled of [true, false]) {
    const candidate = { ...config, defaultPlaybackSource, alwaysEnabled };
    assert.equal(playbackSource(candidate, weather(10, 1), now), "day");
    assert.equal(selectedNormalVideo(candidate, weather(10, 1), now), null);
    assert.equal(matchesPlaybackConditions(candidate, weather(10, 1), now), true);
    assert.equal(shouldPlay(candidate, weather(10, 1), now), true);
    assert.equal(playbackSource(candidate, weather(10, 0), now), "normal");
    assert.deepEqual(selectedNormalVideo(candidate, weather(10, 0), now), second);
    assert.equal(playbackSource(candidate, weather(20, 0), now), alwaysEnabled ? defaultPlaybackSource : null);
  }
  assert.equal(shouldPlay({ ...config, daySchedule: Array(24).fill(null) }, weather(10, 1), now), false,
    "A matching 24/7 condition with an empty schedule shows background instead of the Always Normal video");
  const parsed = settingsSchema.parse({ ...config, daySchedule: DEFAULT_SETTINGS.daySchedule });
  assert.deepEqual(parsed.normalPlaybackConditions, config.normalPlaybackConditions);
  assert.equal(settingsSchema.safeParse({ ...parsed, normalPlaybackConditions: [{ ...parsed.normalPlaybackConditions![0], source: "invalid" }] }).success, false);
});
