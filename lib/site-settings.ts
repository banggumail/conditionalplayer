import { z } from "zod";
import { isCurrentWeather, matchesWeatherLocation, type WeatherState } from "./seoul-weather.ts";
import { DEFAULT_WEATHER_LOCATION, weatherLocationSchema } from "./weather-location.ts";
import { faviconSchema } from "./favicon-protocol.ts";

export const DEFAULT_SITE_TITLE = "C/P";
export const precipitationLabels = {
  snow: "눈이 올 때", rain: "비가 올 때", mixed: "비와 눈이 섞여 올 때", dry: "강수가 없을 때",
} as const;

export const ruleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("temperature"), operator: z.enum(["lte", "gte"]), value: z.number().min(-100).max(70) }).strict(),
  z.object({ type: z.literal("precipitation"), value: z.enum(["snow", "rain", "mixed", "dry"]) }).strict(),
]);
export const videoSchema = z.object({
  url: z.string().max(2048).refine(url => /^\/videos\/[^/?#]+\.(mp4|webm)$/i.test(url) ||
    /^\/api\/media\/[a-f0-9-]{36}\.(mp4|webm)$/.test(url) || /^https:\/\//.test(url), "올바른 영상 주소가 아닙니다."),
  name: z.string().trim().min(1).max(160),
  size: z.number().int().nonnegative(),
  mime: z.enum(["video/mp4", "video/webm"]),
  uploadedAt: z.string().datetime().optional(),
}).strict();
export const entryTextSchema = z.object({
  content: z.string().trim().min(1, "텍스트 내용을 입력해주세요.").max(1000, "텍스트는 1,000자 이하로 입력해주세요."),
  fontSize: z.number().int().min(12, "폰트 크기는 12px 이상으로 설정해주세요.").max(240, "폰트 크기는 240px 이하로 설정해주세요."),
}).strict();
export type EntryText = z.infer<typeof entryTextSchema>;
export const DEFAULT_ENTRY_TEXTS: EntryText[] = [
  { content: "text 1", fontSize: 18 },
  { content: "text 2", fontSize: 18 },
];

export const settingsSchema = z.object({
  entryTexts: z.array(entryTextSchema).default(() => structuredClone(DEFAULT_ENTRY_TEXTS)),
  title: z.string().trim().min(1, "탭 제목을 입력해주세요.").max(100, "탭 제목은 100자 이하로 입력해주세요.").default(DEFAULT_SITE_TITLE),
  backgroundColor: z.string().regex(/^#[0-9a-f]{6}$/i, "배경색은 #RRGGBB 형식으로 입력해주세요."),
  noiseOpacity: z.number().int().min(0).max(100).default(18),
  favicon: faviconSchema.nullable().default(null),
  video: videoSchema.nullable(),
  normalVideoLoops: z.record(videoSchema.shape.url, z.boolean()).default({}),
  // Retained for reading older saved settings; routing is now controlled by conditions.
  playbackMode: z.enum(["normal", "day"]).default("normal"),
  daySchedule: z.array(z.string().uuid().nullable()).length(24).default(() => Array(24).fill(null)),
  weatherEnabled: z.boolean().optional(),
  playbackSources: z.object({ normal: z.boolean(), day: z.boolean() }).strict().optional(),
  conditionSource: z.enum(["normal", "day"]).default("normal"),
  matchMode: z.enum(["all", "any", "always"]),
  rules: z.array(ruleSchema).max(10),
  location: weatherLocationSchema.default(DEFAULT_WEATHER_LOCATION),
}).strict().superRefine((settings, ctx) => {
  const sourcesEnabled = settings.playbackSources ? settings.playbackSources.normal || settings.playbackSources.day : true;
  const enabled = (settings.weatherEnabled ?? settings.matchMode !== "always") && sourcesEnabled;
  if (enabled && settings.rules.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["rules"], message: "재생 조건을 하나 이상 추가해주세요." });
  }
}).transform(settings => {
  const legacyEnabled = settings.weatherEnabled ?? settings.matchMode !== "always";
  const playbackSources = settings.playbackSources ?? { normal: legacyEnabled, day: true };
  return { ...settings, playbackSources, weatherEnabled: legacyEnabled };
});

export type PlaybackRule = z.infer<typeof ruleSchema>;
export type VideoAsset = z.infer<typeof videoSchema>;
export type SiteSettings = z.infer<typeof settingsSchema>;
export type SettingsSnapshot = { settings: SiteSettings; version: number; updatedAt: string | null };

export const DEFAULT_SETTINGS: SiteSettings = {
  title: DEFAULT_SITE_TITLE,
  entryTexts: structuredClone(DEFAULT_ENTRY_TEXTS),
  backgroundColor: "#ffffff",
  noiseOpacity: 18,
  normalVideoLoops: {},
  favicon: null,
  video: { url: "/videos/sample-720p.mp4", name: "sample-720p.mp4", size: 641502, mime: "video/mp4" },
  playbackMode: "normal",
  daySchedule: Array(24).fill(null),
  weatherEnabled: true,
  playbackSources: { normal: true, day: true },
  conditionSource: "normal",
  matchMode: "all",
  rules: [{ type: "precipitation", value: "snow" }],
  location: structuredClone(DEFAULT_WEATHER_LOCATION),
};

function matchesRule(rule: PlaybackRule, weather: WeatherState): boolean {
  if (rule.type === "temperature") {
    const temperature = weather.temperatureC;
    if (typeof temperature !== "number" || !Number.isFinite(temperature)) return false;
    return rule.operator === "lte" ? temperature <= rule.value : temperature >= rule.value;
  }
  const codes = { snow: [3, 7], rain: [1, 5], mixed: [2, 6], dry: [0] };
  return codes[rule.value].includes(weather.precipitationType);
}

export function matchesPlaybackConditions(settings: SiteSettings, weather: unknown, now = Date.now()): boolean {
  if (!settings.weatherEnabled || (!settings.playbackSources.normal && !settings.playbackSources.day)) return false;
  if (!isCurrentWeather(weather, now) || !matchesWeatherLocation(weather, settings.location) || !settings.rules.length) return false;
  return settings.matchMode === "any"
    ? settings.rules.some(rule => matchesRule(rule, weather))
    : settings.rules.every(rule => matchesRule(rule, weather));
}

export function playbackSource(settings: SiteSettings, weather: unknown, now = Date.now()): "normal" | "day" | null {
  const { normal, day } = settings.playbackSources;
  if (!normal && !day) return null;
  if (!settings.weatherEnabled) return normal && day ? settings.conditionSource : normal ? "normal" : "day";
  const matches = matchesPlaybackConditions(settings, weather, now);
  if (normal && day) return matches ? settings.conditionSource : settings.conditionSource === "normal" ? "day" : "normal";
  return matches ? normal ? "normal" : "day" : null;
}

export function shouldPlay(settings: SiteSettings, weather: unknown, now = Date.now()): boolean {
  const source = playbackSource(settings, weather, now);
  return source === "normal" ? !!settings.video : source === "day" && settings.daySchedule.some(Boolean);
}

export function describeRule(rule: PlaybackRule): string {
  return rule.type === "temperature"
    ? `기온 ${rule.value}°C ${rule.operator === "lte" ? "이하" : "이상"}`
    : precipitationLabels[rule.value];
}

export function describeConditions(settings: SiteSettings): string {
  if (!settings.playbackSources.normal && !settings.playbackSources.day) return "재생 대상을 선택해주세요.";
  if (!settings.weatherEnabled) return "조건 없이 항상 재생";
  return settings.rules.map(describeRule).join(settings.matchMode === "any" ? " 또는 " : " 그리고 ");
}

export function describePlaybackRouting(settings: SiteSettings): string {
  const { normal, day } = settings.playbackSources;
  if (!normal && !day) return "재생 대상 없음 · 배경만 표시";
  if (!settings.weatherEnabled) return `조건 없이 항상 ${normal && day ? settings.conditionSource === "normal" ? "Normal" : "24/7" : normal ? "Normal" : "24/7"} 재생`;
  if (normal && day) return settings.conditionSource === "normal" ? "조건 충족: Normal · 미충족: 24/7" : "조건 충족: 24/7 · 미충족: Normal";
  return `조건 충족: ${normal ? "Normal" : "24/7"} · 미충족: 배경`;
}
