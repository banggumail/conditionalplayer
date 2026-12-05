import type { DayState } from "./day-protocol.ts";
import type { PlaybackRule, SiteSettings } from "./site-settings.ts";

export const NO_PLAYBACK_DESCRIPTION = "Always/Conditional 을 선택하고 재생할 영상을 선택할 수 있습니다.";
export const NO_VIDEO_DESCRIPTION = "재생할 영상이 없습니다.";
export type PlaybackStatusPart = { text: string; changing: boolean };
const fixed = (text: string): PlaybackStatusPart => ({ text, changing: false });
const changing = (text: string): PlaybackStatusPart => ({ text, changing: true });

function conditionParts(rule: PlaybackRule): PlaybackStatusPart[] | null {
  if (rule.type === "temperature") return Number.isFinite(rule.value)
    ? [changing("기온"), fixed("이 "), changing(`${rule.value}°C`), fixed(" "), changing(rule.operator === "lte" ? "이하" : "이상"), fixed("일 때")] : null;
  return {
    snow: [changing("눈"), fixed("이 "), changing("내릴"), fixed(" 때")],
    rain: [changing("비"), fixed("가 "), changing("내릴"), fixed(" 때")],
    mixed: [changing("비"), fixed("와 "), changing("눈"), fixed("이 "), changing("함께 내릴"), fixed(" 때")],
    clear: [changing("날씨"), fixed("가 "), changing("맑을"), fixed(" 때")],
    cloudy: [changing("구름"), fixed("이 "), changing("많거나 흐릴"), fixed(" 때")],
    dry: [changing("비"), fixed("나 "), changing("눈"), fixed("이 "), changing("내리지 않을"), fixed(" 때")],
  }[rule.value];
}

function hourlyVideoName(settings: SiteSettings, hour: number | null, state: DayState): string {
  if (hour === null) return settings.daySchedule.some(Boolean) ? "현재 시간 확인 중" : "n/a";
  const id = settings.daySchedule[hour];
  if (!id) return "n/a";
  const slot = state.slots.find(slot => slot.hour === hour);
  const asset = slot?.asset?.id === id ? slot.asset : slot?.versions.find(asset => asset.id === id);
  return asset?.video.name ?? "영상 제목 확인 중";
}

export function playbackStatusParts(settings: SiteSettings, hour: number | null, state: DayState): PlaybackStatusPart[][] {
  if (!settings.alwaysEnabled && !settings.weatherEnabled) return [[fixed(NO_PLAYBACK_DESCRIPTION)], [changing(NO_VIDEO_DESCRIPTION)]];
  const hourlyName = hourlyVideoName(settings, hour, state);
  const hourly = [fixed("시간 별로 저장된 영상 ("), changing(hourlyName), fixed(")")];
  const sentences: PlaybackStatusPart[][] = [];
  if (settings.weatherEnabled) {
    const conditions = settings.normalPlaybackConditions ?? [];
    for (const condition of conditions) {
      const phrase = conditionParts(condition.rule);
      if (!phrase) { sentences.push([changing("기준 온도를 입력하고 재생할 영상을 선택해주세요.")]); continue; }
      const video = condition.source === "day" ? hourly : condition.video ? [changing(condition.video.name)] : null;
      sentences.push(video ? [...phrase, fixed(" "), ...video, fixed("가 재생됩니다.")]
        : [...phrase, fixed(" 재생할 영상을 선택해주세요.")]);
    }
    if (!conditions.length) sentences.push([changing("재생 조건과 영상을 선택해주세요.")]);
  }
  if (settings.alwaysEnabled) {
    const source = settings.defaultPlaybackSource ?? settings.conditionSource;
    const video = source === "day" ? hourlyName === "n/a" ? null : hourly : settings.video ? [changing(settings.video.name)] : null;
    if (!video) {
      if (source === "day") sentences.push([changing("현재 시간대에는 재생할 영상이 없습니다.")]);
      else if (settings.weatherEnabled) sentences.push([changing("설정된 조건에 해당하지 않을 때 재생할 Normal 영상을 선택해주세요.")]);
      else sentences.push([fixed("항상 재생할 Normal 영상을 선택해주세요.")], [changing(NO_VIDEO_DESCRIPTION)]);
    } else sentences.push(settings.weatherEnabled ? [fixed("설정된 조건에 해당하지 않으면 "), ...video, fixed("가 재생됩니다.")]
      : [...video, fixed("가 항상 재생됩니다.")]);
  } else if (settings.weatherEnabled) sentences.push([changing("설정된 조건에 해당하지 않으면 아무것도 표시하지 않습니다.")]);
  return sentences;
}

export function playbackStatusSentences(settings: SiteSettings, hour: number | null, state: DayState): string[] {
  return playbackStatusParts(settings, hour, state).map(parts => parts.map(part => part.text).join(""));
}
