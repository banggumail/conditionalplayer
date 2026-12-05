import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, type SiteSettings, type PlaybackRule } from "../lib/site-settings.ts";
import { playbackStatusSentences, NO_PLAYBACK_DESCRIPTION, NO_VIDEO_DESCRIPTION } from "../lib/playback-status.ts";
import type { DayAsset, DayState } from "../lib/day-protocol.ts";

const normal = { ...DEFAULT_SETTINGS.video!, name: "default.mp4" };
const hourly: DayAsset = { id: "00000000-0000-4000-8000-000000000001", hour: 12, state: "ready", video: { ...normal, name: "noon.mp4" },
  width: 1920, height: 1080, duration: 3600, fps: "30", audio: "aac", progress: 100, error: null };
const state: DayState = { workerOnline: true, slots: Array.from({ length: 24 }, (_, hour) => ({ hour,
  asset: hour === 12 ? hourly : null, versions: hour === 12 ? [hourly] : [] })) };
function settings(): SiteSettings {
  const daySchedule = Array(24).fill(null); daySchedule[12] = hourly.id;
  return { ...structuredClone(DEFAULT_SETTINGS), defaultPlaybackSource: "normal", video: normal, daySchedule,
    alwaysEnabled: true, weatherEnabled: false, normalPlaybackConditions: [] };
}

test("disabled and Always-only states use the requested sentences", () => {
  assert.deepEqual(playbackStatusSentences({ ...settings(), alwaysEnabled: false }, 12, state), [NO_PLAYBACK_DESCRIPTION, NO_VIDEO_DESCRIPTION]);
  assert.equal(NO_PLAYBACK_DESCRIPTION, "Always/Conditional 을 선택하고 재생할 영상을 선택할 수 있습니다.");
  assert.equal(NO_VIDEO_DESCRIPTION, "재생할 영상이 없습니다.");
  assert.deepEqual(playbackStatusSentences(settings(), 12, state), ["default.mp4가 항상 재생됩니다."]);
  assert.deepEqual(playbackStatusSentences({ ...settings(), video: null }, 12, state),
    ["항상 재생할 Normal 영상을 선택해주세요.", "재생할 영상이 없습니다."]);
});

test("24/7 descriptions show the current file or the no-video message for an empty hour", () => {
  const config = { ...settings(), defaultPlaybackSource: "day" as const };
  assert.deepEqual(playbackStatusSentences(config, 12, state), ["시간 별로 저장된 영상 (noon.mp4)가 항상 재생됩니다."]);
  assert.deepEqual(playbackStatusSentences(config, 13, state), ["현재 시간대에는 재생할 영상이 없습니다."]);
  assert.deepEqual(playbackStatusSentences({ ...config, daySchedule: Array(24).fill(null) }, null, state), ["현재 시간대에는 재생할 영상이 없습니다."]);
  assert.deepEqual(playbackStatusSentences({ ...config, weatherEnabled: true, normalPlaybackConditions: [
    { rule: { type: "precipitation", value: "rain" }, source: "normal", video: normal },
  ] }, 13, state), ["비가 내릴 때 default.mp4가 재생됩니다.", "현재 시간대에는 재생할 영상이 없습니다."]);
  assert.deepEqual(playbackStatusSentences(config, null, state), ["시간 별로 저장된 영상 (현재 시간 확인 중)가 항상 재생됩니다."]);
  const updated = structuredClone(state);
  updated.slots[12].asset!.video.name = "updated-noon.mp4";
  assert.match(playbackStatusSentences(config, 12, updated)[0], /updated-noon.mp4/);
  const replacement = { ...hourly, id: "00000000-0000-4000-8000-000000000002", state: "processing" as const, video: { ...normal, name: "replacement.mp4" } };
  const processing = structuredClone(state);
  processing.slots[12] = { hour: 12, asset: replacement, versions: [replacement, hourly] };
  assert.match(playbackStatusSentences(config, 12, processing)[0], /noon.mp4/);
  assert.doesNotMatch(playbackStatusSentences(config, 12, processing)[0], /replacement.mp4/);
});

test("weather and temperature conditions describe when their selected videos play", () => {
  const cases: [PlaybackRule, string][] = [
    [{ type: "precipitation", value: "snow" }, "눈이 내릴 때"],
    [{ type: "precipitation", value: "rain" }, "비가 내릴 때"],
    [{ type: "precipitation", value: "mixed" }, "비와 눈이 함께 내릴 때"],
    [{ type: "precipitation", value: "clear" }, "날씨가 맑을 때"],
    [{ type: "precipitation", value: "cloudy" }, "구름이 많거나 흐릴 때"],
    [{ type: "temperature", operator: "lte", value: -2.5 }, "기온이 -2.5°C 이하일 때"],
    [{ type: "temperature", operator: "gte", value: 10 }, "기온이 10°C 이상일 때"],
  ];
  for (const [rule, phrase] of cases) {
    const config: SiteSettings = { ...settings(), alwaysEnabled: false, weatherEnabled: true, normalPlaybackConditions: [{ rule, source: "normal", video: normal }] };
    assert.deepEqual(playbackStatusSentences(config, 12, state), [
      `${phrase} default.mp4가 재생됩니다.`, "설정된 조건에 해당하지 않으면 아무것도 표시하지 않습니다.",
    ]);
    config.normalPlaybackConditions![0].video = null;
    assert.equal(playbackStatusSentences(config, 12, state)[0], `${phrase} 재생할 영상을 선택해주세요.`);
  }
});

test("conditional 24/7 and Always fallback are described without claiming unconditional playback", () => {
  const config: SiteSettings = { ...settings(), weatherEnabled: true, normalPlaybackConditions: [
    { rule: { type: "precipitation", value: "rain" }, source: "day", video: null },
  ] };
  assert.deepEqual(playbackStatusSentences(config, 12, state), [
    "비가 내릴 때 시간 별로 저장된 영상 (noon.mp4)가 재생됩니다.", "설정된 조건에 해당하지 않으면 default.mp4가 재생됩니다.",
  ]);
  config.normalPlaybackConditions![0].rule = { type: "temperature", operator: "lte", value: NaN };
  const sentences = playbackStatusSentences(config, 12, state);
  assert.match(sentences[0], /기준 온도를 입력/);
  assert.doesNotMatch(sentences.join(), /NaN/);
});
