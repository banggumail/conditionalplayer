import { z } from "zod";
import { describeWeather, isCurrentWeather, matchesWeatherLocation, type WeatherState } from "./seoul-weather.ts";
import { DEFAULT_WEATHER_LOCATION, weatherLocationSchema } from "./weather-location.ts";
import { faviconSchema } from "./favicon-protocol.ts";

export const DEFAULT_SITE_TITLE = "C/P";
export const precipitationLabels = {
  snow: "눈", rain: "비", mixed: "눈,비", clear: "맑음", cloudy: "구름", dry: "강수 없음",
} as const;

export const ruleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("temperature"), operator: z.enum(["lte", "gte"]), value: z.number().min(-100).max(70) }).strict(),
  z.object({ type: z.literal("precipitation"), value: z.enum(["snow", "rain", "mixed", "clear", "cloudy", "dry"]) }).strict(),
]);
export const videoSchema = z.object({
  url: z.string().max(2048).refine(url => /^\/videos\/[^/?#]+\.(mp4|webm)$/i.test(url) ||
    /^\/api\/media\/[a-f0-9-]{36}\.(mp4|webm)$/.test(url) || /^https:\/\//.test(url), "올바른 영상 주소가 아닙니다."),
  name: z.string().trim().min(1).max(160),
  size: z.number().int().nonnegative(),
  mime: z.enum(["video/mp4", "video/webm"]),
  uploadedAt: z.string().datetime().optional(),
}).strict();
const entryTextSpanSchema = z.object({
  text: z.string().min(1).max(1000),
  bold: z.boolean().optional(), italic: z.boolean().optional(), underline: z.boolean().optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
}).strict();
export const entryTextSchema = z.object({
  content: z.string().min(1, "텍스트 내용을 입력해주세요.").max(1000, "텍스트는 1,000자 이하로 입력해주세요.")
    .refine(content => content.trim().length > 0, "텍스트 내용을 입력해주세요."),
  fontSize: z.number().int().min(12, "폰트 크기는 12px 이상으로 설정해주세요.").max(240, "폰트 크기는 240px 이하로 설정해주세요."),
  spans: z.array(entryTextSpanSchema).min(1).max(1000).optional(),
}).strict().superRefine((text, ctx) => {
  if (text.spans && text.spans.map(span => span.text).join("") !== text.content) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["spans"], message: "텍스트 내용과 서식이 일치하지 않습니다." });
  }
});
export type EntryText = z.infer<typeof entryTextSchema>;
export const normalVideoConditionSchema = z.object({
  matchMode: z.enum(["always", "all", "any"]),
  rules: z.array(ruleSchema).max(10),
}).strict().refine(condition => condition.matchMode === "always" || condition.rules.length > 0,
  "영상별 재생 조건을 하나 이상 추가해주세요.");
export type NormalVideoCondition = z.infer<typeof normalVideoConditionSchema>;
export const normalPlaybackConditionSchema = z.object({
  rule: ruleSchema, source: z.enum(["normal", "day"]).optional(), video: videoSchema.nullable(),
}).strict();
export type NormalPlaybackCondition = z.infer<typeof normalPlaybackConditionSchema>;
export const DEFAULT_ENTRY_TEXTS: EntryText[] = [
  { content: "text 1", fontSize: 14 },
  { content: "text 2", fontSize: 14 },
];

export const settingsSchema = z.object({
  landingPageEnabled: z.boolean().default(true),
  landingFontSize: z.number().int().min(8, "폰트 크기는 8px 이상으로 설정해주세요.").max(240, "폰트 크기는 240px 이하로 설정해주세요.").default(14),
  entryTexts: z.array(entryTextSchema).default(() => structuredClone(DEFAULT_ENTRY_TEXTS)),
  title: z.string().trim().min(1, "탭 제목을 입력해주세요.").max(100, "탭 제목은 100자 이하로 입력해주세요.").default(DEFAULT_SITE_TITLE),
  backgroundColor: z.string().regex(/^#[0-9a-f]{6}$/i, "배경색은 #RRGGBB 형식으로 입력해주세요."),
  adminBackgroundColor: z.string().regex(/^#[0-9a-f]{6}$/i, "관리자 배경색은 #RRGGBB 형식으로 입력해주세요.").optional(),
  noiseOpacity: z.number().int().min(0).max(100).default(18),
  favicon: faviconSchema.nullable().default(null),
  video: videoSchema.nullable(),
  normalVideos: z.array(videoSchema).max(100).refine(videos => new Set(videos.map(video => video.url)).size === videos.length,
    "같은 영상을 중복 선택할 수 없습니다.").default([]),
  normalVideoConditions: z.record(videoSchema.shape.url, normalVideoConditionSchema).default({}),
  normalPlaybackConditions: z.array(normalPlaybackConditionSchema).max(10).nullable().default(null),
  normalVideoLoops: z.record(videoSchema.shape.url, z.boolean()).default({}),
  // Retained for reading older saved settings; routing is now controlled by conditions.
  playbackMode: z.enum(["normal", "day"]).default("normal"),
  daySchedule: z.array(z.string().uuid().nullable()).length(24).default(() => Array(24).fill(null)),
  weatherEnabled: z.boolean().optional(),
  playbackSources: z.object({ normal: z.boolean(), day: z.boolean() }).strict().optional(),
  conditionSource: z.enum(["normal", "day"]).default("normal"),
  defaultPlaybackSource: z.enum(["none", "normal", "day"]).nullable().default(null),
  alwaysEnabled: z.boolean().default(true),
  matchMode: z.enum(["all", "any", "always"]),
  rules: z.array(ruleSchema).max(10),
  location: weatherLocationSchema.default(DEFAULT_WEATHER_LOCATION),
}).strict().superRefine((settings, ctx) => {
  const sourcesEnabled = settings.playbackSources ? settings.playbackSources.normal || settings.playbackSources.day : true;
  const enabled = settings.defaultPlaybackSource !== "none" && (settings.weatherEnabled ?? settings.matchMode !== "always") && sourcesEnabled;
  const normalOnly = settings.defaultPlaybackSource !== null || (settings.playbackSources?.normal && !settings.playbackSources.day);
  if (enabled && (normalOnly && settings.normalPlaybackConditions !== null ? settings.normalPlaybackConditions.length === 0 : settings.rules.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["rules"], message: "재생 조건을 하나 이상 추가해주세요." });
  }
}).transform(settings => {
  const legacyEnabled = settings.weatherEnabled ?? settings.matchMode !== "always";
  const playbackSources = settings.defaultPlaybackSource !== null ? { normal: true, day: true }
    : settings.playbackSources ?? { normal: legacyEnabled, day: true };
  return { ...settings, adminBackgroundColor: settings.adminBackgroundColor ?? settings.backgroundColor, playbackSources,
    defaultPlaybackSource: settings.defaultPlaybackSource === "none" ? "normal" as const : settings.defaultPlaybackSource,
    alwaysEnabled: settings.defaultPlaybackSource === "none" ? false : settings.alwaysEnabled,
    weatherEnabled: settings.defaultPlaybackSource === "none" ? false : legacyEnabled };
});

export type PlaybackRule = z.infer<typeof ruleSchema>;
export type VideoAsset = z.infer<typeof videoSchema>;
export type SiteSettings = z.infer<typeof settingsSchema>;
export type SettingsSnapshot = { settings: SiteSettings; version: number; updatedAt: string | null };

export const DEFAULT_SETTINGS: SiteSettings = {
  landingPageEnabled: true,
  landingFontSize: 14,
  title: DEFAULT_SITE_TITLE,
  entryTexts: structuredClone(DEFAULT_ENTRY_TEXTS),
  backgroundColor: "#ffffff",
  adminBackgroundColor: "#ffffff",
  noiseOpacity: 18,
  normalVideoLoops: {},
  normalVideos: [],
  normalVideoConditions: {},
  normalPlaybackConditions: null,
  favicon: null,
  video: { url: "/videos/sample-720p.mp4", name: "sample-720p.mp4", size: 641502, mime: "video/mp4" },
  playbackMode: "normal",
  daySchedule: Array(24).fill(null),
  weatherEnabled: true,
  playbackSources: { normal: true, day: true },
  conditionSource: "normal",
  defaultPlaybackSource: null,
  alwaysEnabled: true,
  matchMode: "all",
  rules: [{ type: "precipitation", value: "snow" }],
  location: structuredClone(DEFAULT_WEATHER_LOCATION),
};

function matchesRule(rule: PlaybackRule, weather: WeatherState, now: number): boolean {
  if (rule.type === "temperature") {
    const temperature = weather.temperatureC;
    if (typeof temperature !== "number" || !Number.isFinite(temperature)) return false;
    return rule.operator === "lte" ? temperature <= rule.value : temperature >= rule.value;
  }
  if (rule.value === "clear" || rule.value === "cloudy") {
    const description = describeWeather(weather, now);
    return rule.value === "clear" ? description === "맑음" : description === "구름 많음" || description === "흐림";
  }
  const codes = { snow: [3, 7], rain: [1, 5], mixed: [2, 6], dry: [0] };
  return codes[rule.value].includes(weather.precipitationType);
}

export function matchesPlaybackConditions(settings: SiteSettings, weather: unknown, now = Date.now()): boolean {
  if (settings.defaultPlaybackSource !== null) return !!matchingPlaybackCondition(settings, weather, now);
  if (!settings.weatherEnabled || (!settings.playbackSources.normal && !settings.playbackSources.day)) return false;
  if (settings.playbackSources.normal && !settings.playbackSources.day && settings.normalPlaybackConditions !== null) {
    return !!matchingPlaybackCondition(settings, weather, now);
  }
  if (!isCurrentWeather(weather, now) || !matchesWeatherLocation(weather, settings.location) || !settings.rules.length) return false;
  return settings.matchMode === "any"
    ? settings.rules.some(rule => matchesRule(rule, weather, now))
    : settings.rules.every(rule => matchesRule(rule, weather, now));
}

export function playbackSource(settings: SiteSettings, weather: unknown, now = Date.now()): "normal" | "day" | null {
  if (settings.defaultPlaybackSource !== null) {
    const condition = matchingPlaybackCondition(settings, weather, now);
    return condition ? condition.source ?? "normal" : settings.alwaysEnabled ? settings.defaultPlaybackSource : null;
  }
  const { normal, day } = settings.playbackSources;
  if (!normal && !day) return null;
  if (!settings.weatherEnabled) return normal && day ? settings.conditionSource : normal ? "normal" : "day";
  if (normal && !day && settings.normalPlaybackConditions !== null) {
    const condition = matchingPlaybackCondition(settings, weather, now);
    return condition ? condition.source ?? "normal" : null;
  }
  const matches = matchesPlaybackConditions(settings, weather, now);
  if (normal && day) return matches ? settings.conditionSource : settings.conditionSource === "normal" ? "day" : "normal";
  return matches ? normal ? "normal" : "day" : null;
}

export function shouldPlay(settings: SiteSettings, weather: unknown, now = Date.now()): boolean {
  const source = playbackSource(settings, weather, now);
  return source === "normal" ? !!selectedNormalVideo(settings, weather, now) : source === "day" && settings.daySchedule.some(Boolean);
}

// Empty lists retain the single-video settings used by older installations.
export function normalVideos(settings: SiteSettings): VideoAsset[] {
  return settings.normalVideos.length ? settings.normalVideos : settings.video ? [settings.video] : [];
}

export function selectedNormalVideo(settings: SiteSettings, weather: unknown, now = Date.now()): VideoAsset | null {
  if (settings.defaultPlaybackSource !== null) {
    const condition = matchingPlaybackCondition(settings, weather, now);
    return condition ? condition.source === "day" ? null : condition.video
      : settings.alwaysEnabled && settings.defaultPlaybackSource === "normal" ? settings.video : null;
  }
  if (settings.playbackSources.normal && !settings.playbackSources.day && settings.normalPlaybackConditions !== null) {
    if (!settings.weatherEnabled) return settings.video;
    const condition = matchingPlaybackCondition(settings, weather, now);
    return condition?.source === "day" ? null : condition?.video ?? null;
  }
  return normalVideos(settings).find(video => {
    const condition = settings.normalVideoConditions[video.url];
    if (!condition || condition.matchMode === "always") return true;
    if (!isCurrentWeather(weather, now) || !matchesWeatherLocation(weather, settings.location) || !condition.rules.length) return false;
    return condition.matchMode === "any" ? condition.rules.some(rule => matchesRule(rule, weather, now))
      : condition.rules.every(rule => matchesRule(rule, weather, now));
  }) ?? null;
}

function matchingPlaybackCondition(settings: SiteSettings, weather: unknown, now: number): NormalPlaybackCondition | null {
  if (!settings.weatherEnabled || !isCurrentWeather(weather, now) || !matchesWeatherLocation(weather, settings.location)) return null;
  return settings.normalPlaybackConditions?.find(condition => (condition.source === "day" || condition.video) && matchesRule(condition.rule, weather, now)) ?? null;
}

export function describeRule(rule: PlaybackRule): string {
  return rule.type === "temperature"
    ? `기온 ${rule.value}°C ${rule.operator === "lte" ? "이하" : "이상"}`
    : precipitationLabels[rule.value];
}

export function describeConditions(settings: SiteSettings): string {
  if (settings.defaultPlaybackSource === null && !settings.playbackSources.normal && !settings.playbackSources.day) return "재생 대상을 선택해주세요.";
  if (!settings.weatherEnabled) return settings.defaultPlaybackSource !== null && !settings.alwaysEnabled ? "영상 재생 안 함" : "조건 없이 항상 재생";
  if ((settings.defaultPlaybackSource !== null || (settings.playbackSources.normal && !settings.playbackSources.day)) && settings.normalPlaybackConditions !== null) {
    return settings.normalPlaybackConditions.map(condition => `${describeRule(condition.rule)} → ${condition.source === "day" ? "24/7" : condition.video?.name ?? "영상 미선택"}`).join(" · ");
  }
  return settings.rules.map(describeRule).join(settings.matchMode === "any" ? " 또는 " : " 그리고 ");
}

export function describePlaybackRouting(settings: SiteSettings): string {
  if (settings.defaultPlaybackSource !== null) {
    if (!settings.alwaysEnabled) return settings.weatherEnabled ? "Always 꺼짐 · 조건 충족 시 지정한 영상 재생" : "Always 꺼짐 · 영상 없이 배경만 표시";
    const label = settings.defaultPlaybackSource === "normal" ? "Normal" : "24/7";
    return settings.weatherEnabled ? `기본 재생: ${label} · 조건 충족: 지정한 영상` : `조건 없이 항상 ${label} 재생`;
  }
  const { normal, day } = settings.playbackSources;
  if (!normal && !day) return "재생 대상 없음 · 배경만 표시";
  if (!settings.weatherEnabled) return `조건 없이 항상 ${normal && day ? settings.conditionSource === "normal" ? "Normal" : "24/7" : normal ? "Normal" : "24/7"} 재생`;
  if (normal && day) return settings.conditionSource === "normal" ? "조건 충족: Normal · 미충족: 24/7" : "조건 충족: 24/7 · 미충족: Normal";
  return `조건 충족: ${normal ? "Normal" : "24/7"} · 미충족: 배경`;
}
