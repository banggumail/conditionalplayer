import type { SiteSettings } from "./site-settings.ts";

export type SettingsSection = "title" | "text" | "video" | "normalVideo" | "background" | "noise" | "favicon" | "location" | "playback";

export function sectionValues(settings: SiteSettings, section: SettingsSection) {
  switch (section) {
    case "text": return { entryTexts: settings.entryTexts };
    case "title": return { title: settings.title };
    case "video": return { video: settings.video, daySchedule: settings.daySchedule, normalVideoLoops: settings.normalVideoLoops };
    case "normalVideo": return { video: settings.video, normalVideoLoops: settings.normalVideoLoops };
    case "background": return { backgroundColor: settings.backgroundColor };
    case "noise": return { noiseOpacity: settings.noiseOpacity };
    case "favicon": return { favicon: settings.favicon };
    case "location": return { location: settings.location };
    case "playback": return { matchMode: settings.matchMode, rules: settings.rules, weatherEnabled: settings.weatherEnabled,
      playbackSources: settings.playbackSources, conditionSource: settings.conditionSource };
  }
}

export function mergeSettingsSection(base: SiteSettings, source: SiteSettings, section: SettingsSection): SiteSettings {
  return { ...base, ...sectionValues(source, section) };
}

export function sectionChanged(saved: SiteSettings, draft: SiteSettings, section: SettingsSection): boolean {
  return JSON.stringify(sectionValues(saved, section)) !== JSON.stringify(sectionValues(draft, section));
}
