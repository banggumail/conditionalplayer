import type { SiteSettings } from "./site-settings.ts";

export type SettingsSection = "title" | "landing" | "text" | "video" | "normalVideo" | "background" | "colors" | "noise" | "favicon" | "location" | "playback";

export function sectionValues(settings: SiteSettings, section: SettingsSection) {
  switch (section) {
    case "landing": return { landingPageEnabled: settings.landingPageEnabled, landingFontSize: settings.landingFontSize };
    case "text": return { entryTexts: settings.entryTexts };
    case "title": return { title: settings.title };
    case "video": return { daySchedule: settings.daySchedule, normalVideoLoops: settings.normalVideoLoops };
    case "normalVideo": return { normalVideoLoops: settings.normalVideoLoops };
    case "background": return { backgroundColor: settings.backgroundColor };
    case "colors": return { backgroundColor: settings.backgroundColor, adminBackgroundColor: settings.adminBackgroundColor };
    case "noise": return { noiseOpacity: settings.noiseOpacity };
    case "favicon": return { favicon: settings.favicon };
    case "location": return { location: settings.location };
    case "playback": return { matchMode: settings.matchMode, rules: settings.rules, weatherEnabled: settings.weatherEnabled,
      video: settings.video, normalVideos: settings.normalVideos, normalVideoConditions: settings.normalVideoConditions, normalPlaybackConditions: settings.normalPlaybackConditions,
      playbackSources: settings.playbackSources, conditionSource: settings.conditionSource, defaultPlaybackSource: settings.defaultPlaybackSource, alwaysEnabled: settings.alwaysEnabled };
  }
}

export function mergeSettingsSection(base: SiteSettings, source: SiteSettings, section: SettingsSection): SiteSettings {
  return { ...base, ...sectionValues(source, section) };
}

export function sectionChanged(saved: SiteSettings, draft: SiteSettings, section: SettingsSection): boolean {
  return JSON.stringify(sectionValues(saved, section)) !== JSON.stringify(sectionValues(draft, section));
}
