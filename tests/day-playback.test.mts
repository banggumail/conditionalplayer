import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, settingsSchema, shouldPlay, playbackSource } from "../lib/site-settings.ts";
import { koreanDaySeconds, dayPlaybackPosition, dayDraftSchedule, type DayAsset, type DayState } from "../lib/day-protocol.ts";
import { mergeSettingsSection } from "../lib/settings-sections.ts";

const now = Date.parse("2026-11-27T14:23:17+09:00");
const weather = { source: "KMA", location: DEFAULT_SETTINGS.location.name, grid: { nx: 59, ny: 126 },
  locationCode: DEFAULT_SETTINGS.location.code, observedAt: new Date(now - 60_000).toISOString(), expiresAt: new Date(now + 89 * 60_000).toISOString(),
  temperatureC: -1, precipitationType: 3, snowing: true };

test("checkbox combinations and the chosen matching source decide Normal, 24/7 or background", () => {
  const clear = { ...weather, precipitationType: 0, snowing: false };
  for (const playbackMode of ["normal", "day"] as const) {
    for (const normal of [false, true]) for (const day of [false, true]) {
      for (const conditionSource of ["normal", "day"] as const) {
        const settings = { ...structuredClone(DEFAULT_SETTINGS), playbackMode, playbackSources: { normal, day }, conditionSource, daySchedule: Array(24).fill("a") };
        const matched = normal && day ? conditionSource : normal ? "normal" : day ? "day" : null;
        const unmatched = normal && day ? conditionSource === "normal" ? "day" : "normal" : null;
        assert.equal(playbackSource(settings, weather, now), matched);
        assert.equal(playbackSource(settings, { ...weather, precipitationType: 7 }, now), matched);
        assert.equal(playbackSource(settings, clear, now), unmatched);
        assert.equal(playbackSource(settings, null, now), unmatched);
        assert.equal(playbackSource(settings, weather, Date.parse(weather.expiresAt)), unmatched);
        assert.equal(playbackSource(settings, { ...weather, locationCode: "wrong" }, now), unmatched);
        assert.equal(shouldPlay(settings, weather, now), matched !== null);
        assert.equal(shouldPlay(settings, null, now), unmatched !== null);
        const unconditional = { ...settings, weatherEnabled: false };
        const always = normal && day ? conditionSource : normal ? "normal" : day ? "day" : null;
        for (const observation of [weather, clear, null]) assert.equal(playbackSource(unconditional, observation, now), always);
        assert.equal(playbackSource(unconditional, weather, Date.parse(weather.expiresAt)), always);
        assert.equal(shouldPlay(unconditional, null, now), always !== null);
      }
    }
  }
});

test("legacy ON keeps automatic switching and OFF keeps unconditional 24/7 without changing stored videos", () => {
  const legacy = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
  delete legacy.weatherEnabled; delete legacy.playbackMode; delete legacy.daySchedule;
  delete legacy.playbackSources; delete legacy.conditionSource;
  const enabled = settingsSchema.parse(legacy);
  assert.deepEqual(enabled.playbackSources, { normal: true, day: true });
  assert.equal(enabled.conditionSource, "normal");
  const always = settingsSchema.parse({ ...legacy, matchMode: "always" });
  assert.equal(always.weatherEnabled, false);
  assert.deepEqual(always.playbackSources, { normal: false, day: true });
  assert.deepEqual(always.video, DEFAULT_SETTINGS.video);
  const disabled = settingsSchema.parse({ ...legacy, weatherEnabled: false, rules: [] });
  assert.equal(playbackSource(disabled, weather, now), "day");
  const explicit = settingsSchema.parse({ ...legacy, weatherEnabled: false, playbackSources: { normal: false, day: true } });
  assert.equal(explicit.weatherEnabled, false);
  assert.equal(playbackSource(explicit, weather, now), "day");
  assert.equal(playbackSource(explicit, null, now), "day");
});

test("missing selected videos show background and single-hour schedules remain valid", () => {
  const schedule = Array(24).fill(null); schedule[14] = "video";
  const settings = { ...structuredClone(DEFAULT_SETTINGS), video: null, daySchedule: schedule };
  assert.equal(shouldPlay(settings, weather, now), false);
  assert.equal(shouldPlay(settings, null, now), true);
  assert.equal(shouldPlay({ ...settings, playbackSources: { normal: false, day: true } }, weather, now), true);
  assert.equal(shouldPlay({ ...settings, playbackSources: { normal: false, day: true } }, null, now), false);
  assert.equal(shouldPlay({ ...settings, daySchedule: Array(24).fill(null) }, null, now), false);
});

test("partial drafts keep published videos while replacements process and exclude unfinished new slots", () => {
  const asset = (id: string, hour: number, state: DayAsset["state"]): DayAsset => ({ id, hour, state, width: 160, height: 90, duration: 7,
    fps: "1.000000", audio: "none", progress: 0, error: null, video: { url: `/api/media/${id}.mp4`, name: id, size: 100, mime: "video/mp4" } });
  const old = asset("old", 14, "ready"), replacement = asset("replacement", 14, "processing"), pending = asset("pending", 15, "queued");
  const state: DayState = { workerOnline: true, slots: Array.from({ length: 24 }, (_, hour) => ({ hour, asset: null, versions: [] })) };
  state.slots[14] = { hour: 14, asset: replacement, versions: [replacement, old] };
  state.slots[15] = { hour: 15, asset: pending, versions: [pending] };
  const published = Array(24).fill(null); published[14] = old.id;
  assert.deepEqual(dayDraftSchedule(state, published), published);
  state.slots[14].asset = { ...replacement, state: "ready" };
  assert.equal(dayDraftSchedule(state, published)[14], replacement.id);
  assert.equal(dayDraftSchedule(state, published)[15], null);
});

test("slot selection follows Korean wall time, resets at midnight, and uses actual HLS offsets", () => {
  const durations = Array.from({ length: 24 }, (_, index) => 3600 + (index % 2 ? .1 : -.1));
  let sum = 0; const offsets = durations.map(duration => { const start = sum; sum += duration; return start; });
  assert.equal(koreanDaySeconds(now), 14 * 3600 + 23 * 60 + 17);
  assert.ok(Math.abs(dayPlaybackPosition(now, { offsets, durations }) - offsets[14] - 1397) < .001);
  assert.equal(dayPlaybackPosition(Date.parse("2026-11-28T00:00:00+09:00"), { offsets, durations }), 0);
  // Weather waiting does not pause the clock: resuming at 15:00 targets the 15:00 slot.
  assert.equal(dayPlaybackPosition(Date.parse("2026-11-27T15:00:00+09:00"), { offsets, durations }), offsets[15]);
});

test("saving conditions keeps both video lists separate and Apply saves both lists together", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const draft = { ...saved, playbackSources: { normal: false, day: false }, conditionSource: "day" as const, weatherEnabled: false, playbackMode: "day" as const, daySchedule: Array(24).fill("a") };
  const conditions = mergeSettingsSection(saved, draft, "playback");
  assert.deepEqual(conditions.playbackSources, draft.playbackSources);
  assert.equal(conditions.conditionSource, "day");
  assert.equal(conditions.weatherEnabled, false); assert.equal(conditions.playbackMode, "normal");
  assert.deepEqual(conditions.daySchedule, saved.daySchedule);
  const video = mergeSettingsSection(saved, draft, "video");
  assert.deepEqual(video.playbackSources, saved.playbackSources);
  assert.equal(video.conditionSource, "normal");
  assert.equal(video.weatherEnabled, true); assert.equal(video.playbackMode, saved.playbackMode);
  assert.deepEqual(video.daySchedule, draft.daySchedule);
});
