import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, settingsSchema } from "../lib/site-settings.ts";
import { mergeSettingsSection, sectionChanged } from "../lib/settings-sections.ts";
import { createWeatherLocation } from "../lib/weather-location.ts";

test("saving Title excludes invalid or unsaved edits from other sections", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const draft = { ...saved, title: "새 제목", backgroundColor: "invalid", video: null, matchMode: "always" as const };
  const candidate = mergeSettingsSection(saved, draft, "title");
  assert.deepEqual(candidate, { ...saved, title: "새 제목" });
  assert.equal(settingsSchema.safeParse(candidate).success, true);
});

test("older settings keep their existing color on Main and Admin until changed separately", () => {
  const legacy = { ...DEFAULT_SETTINGS, backgroundColor: "#123456" } as Partial<typeof DEFAULT_SETTINGS>;
  delete legacy.adminBackgroundColor;
  const migrated = settingsSchema.parse(legacy);
  assert.equal(migrated.backgroundColor, "#123456");
  assert.equal(migrated.adminBackgroundColor, "#123456");
  const split = settingsSchema.parse({ ...migrated, adminBackgroundColor: "#654321" });
  assert.equal(split.backgroundColor, "#123456");
  assert.equal(split.adminBackgroundColor, "#654321");
  for (const adminBackgroundColor of ["red", "#fff", "", null]) {
    assert.equal(settingsSchema.safeParse({ ...migrated, adminBackgroundColor }).success, false);
  }
});

test("Color Apply saves Main and Admin together while preserving unrelated drafts", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const draft = { ...saved, backgroundColor: "#123456", adminBackgroundColor: "#654321", title: "Unsaved", rules: [] };
  const colors = mergeSettingsSection(saved, draft, "colors");
  assert.deepEqual(colors, { ...saved, backgroundColor: "#123456", adminBackgroundColor: "#654321" });
  assert.equal(settingsSchema.safeParse(colors).success, true);
  const afterSave = mergeSettingsSection(draft, colors, "colors");
  assert.equal(afterSave.title, "Unsaved");
  assert.deepEqual(afterSave.rules, []);
  assert.equal(sectionChanged(colors, afterSave, "colors"), false);
  assert.equal(sectionChanged(saved, { ...saved, backgroundColor: "#123456" }, "colors"), true);
  assert.equal(sectionChanged(saved, { ...saved, adminBackgroundColor: "#654321" }, "colors"), true);
});

test("updating the saved section preserves drafts in other sections", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const draft = { ...saved, title: "  새 제목  ", backgroundColor: "#123456", video: null };
  const response = settingsSchema.parse(mergeSettingsSection(saved, draft, "title"));
  const nextDraft = mergeSettingsSection(draft, response, "title");
  assert.equal(nextDraft.title, "새 제목");
  assert.equal(nextDraft.backgroundColor, "#123456");
  assert.equal(nextDraft.video, null);
  assert.equal(sectionChanged(response, nextDraft, "title"), false);
  assert.equal(sectionChanged(response, nextDraft, "background"), true);
  assert.equal(sectionChanged(response, nextDraft, "playback"), true);
});

test("Normal Apply excludes unready or incompatible 24/7 drafts and keeps those drafts after saving", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const draft = { ...saved, video: { ...saved.video!, name: "normal-1080.mp4", url: "https://example.com/normal-1080.mp4" }, daySchedule: Array(24).fill("unpublished") };
  const normal = mergeSettingsSection(saved, draft, "normalVideo");
  assert.deepEqual(normal.daySchedule, saved.daySchedule);
  assert.deepEqual(normal.video, saved.video);
  assert.deepEqual(mergeSettingsSection(saved, draft, "playback").video, draft.video);
  assert.equal(settingsSchema.safeParse(normal).success, true);
  const afterSave = mergeSettingsSection(draft, normal, "normalVideo");
  assert.deepEqual(afterSave.daySchedule, draft.daySchedule);
  assert.equal(sectionChanged(normal, afterSave, "normalVideo"), false);
  assert.equal(sectionChanged(normal, afterSave, "video"), true);
});

test("playback mode and conditions save together without changing other sections", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const draft = { ...saved, title: "다른 미저장 제목", matchMode: "any" as const,
    rules: [{ type: "temperature" as const, operator: "gte" as const, value: 10 }] };
  const result = mergeSettingsSection(saved, draft, "playback");
  assert.equal(result.title, saved.title);
  assert.equal(result.matchMode, "any");
  assert.deepEqual(result.rules, draft.rules);
  const reset = mergeSettingsSection(draft, saved, "playback");
  assert.equal(reset.title, "다른 미저장 제목");
  assert.deepEqual(reset.rules, saved.rules);
});

test("location saves exclude unfinished condition and other section edits", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const location = createWeatherLocation({ code: "2600000000", name: "부산광역시", nx: 98, ny: 76 });
  const draft = { ...saved, location, backgroundColor: "invalid", matchMode: "all" as const, rules: [] };
  const candidate = mergeSettingsSection(saved, draft, "location");
  assert.deepEqual(candidate, { ...saved, location });
  assert.equal(settingsSchema.safeParse(candidate).success, true);
  const afterSave = mergeSettingsSection(draft, candidate, "location");
  assert.deepEqual(afterSave.rules, []);
  assert.equal(afterSave.backgroundColor, "invalid");
  assert.equal(sectionChanged(candidate, afterSave, "location"), false);
  assert.equal(sectionChanged(candidate, afterSave, "playback"), true);
});

test("condition saves and resets preserve a separate unsaved location", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const location = createWeatherLocation({ code: "2600000000", name: "부산광역시", nx: 98, ny: 76 });
  const draft = { ...saved, location, matchMode: "always" as const, rules: [] };
  const candidate = mergeSettingsSection(saved, draft, "playback");
  assert.deepEqual(candidate.location, saved.location);
  assert.equal(candidate.matchMode, "always");
  const afterSave = mergeSettingsSection(draft, candidate, "playback");
  assert.deepEqual(afterSave.location, location);
  const resetLocation = mergeSettingsSection(afterSave, saved, "location");
  assert.deepEqual(resetLocation.location, saved.location);
  assert.equal(resetLocation.matchMode, "always");
});

test("noise and color save independently while preserving drafts in other sections", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const draft = { ...saved, noiseOpacity: 55, backgroundColor: "invalid", title: "Unsaved title" };
  const candidate = mergeSettingsSection(saved, draft, "noise");
  assert.deepEqual(candidate, { ...saved, noiseOpacity: 55 });
  assert.equal(settingsSchema.safeParse(candidate).success, true);
  const nextDraft = mergeSettingsSection(draft, candidate, "noise");
  assert.equal(nextDraft.backgroundColor, "invalid");
  assert.equal(sectionChanged(candidate, nextDraft, "noise"), false);
  const color = mergeSettingsSection(saved, { ...draft, backgroundColor: "#123456" }, "background");
  assert.equal(color.noiseOpacity, saved.noiseOpacity);
  assert.equal(color.backgroundColor, "#123456");
});

test("Normal Loop settings default to repeating, validate per-video flags, and save with Normal Apply", () => {
  const legacy = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
  delete legacy.normalVideoLoops;
  assert.deepEqual(settingsSchema.parse(legacy).normalVideoLoops, {});
  const saved = structuredClone(DEFAULT_SETTINGS);
  const normalVideoLoops = { "https://example.com/a.mp4": false, "https://example.com/b.mp4": true };
  const draft = { ...saved, normalVideoLoops, title: "Unsaved", daySchedule: Array(24).fill("not-ready") };
  const normal = mergeSettingsSection(saved, draft, "normalVideo");
  assert.deepEqual(normal.normalVideoLoops, normalVideoLoops);
  assert.equal(normal.title, saved.title);
  assert.deepEqual(normal.daySchedule, saved.daySchedule);
  assert.equal(settingsSchema.safeParse(normal).success, true);
  assert.equal(sectionChanged(saved, draft, "normalVideo"), true);
  assert.deepEqual(mergeSettingsSection(saved, draft, "title").normalVideoLoops, {});
  assert.equal(settingsSchema.safeParse({ ...saved, normalVideoLoops: { "/api/media/../../bad": false } }).success, false);
  assert.equal(settingsSchema.safeParse({ ...saved, normalVideoLoops: { "https://example.com/a.mp4": "false" } }).success, false);
});
