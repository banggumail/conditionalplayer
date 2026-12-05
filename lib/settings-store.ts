import { getDatabase, readSettingsRow, writeSettingsRow } from "./storage.ts";
import { assertVideoAvailable, VideoLibraryError } from "./video-library.ts";
import { DEFAULT_SETTINGS, settingsSchema, type SiteSettings, type SettingsSnapshot } from "./site-settings.ts";
import { readyDayAssets } from "./day-store.ts";
import { assertFaviconAvailable } from "./favicon-store.ts";

export async function getSiteSettings(): Promise<SettingsSnapshot> {
  const row = readSettingsRow();
  if (!row) {
    const settings = structuredClone(DEFAULT_SETTINGS);
    if (process.env.SNOW_VIDEO_URL && /^(https:\/\/|\/videos\/)/.test(process.env.SNOW_VIDEO_URL)) {
      settings.video = { url: process.env.SNOW_VIDEO_URL, name: "기존 영상", size: 0, mime: "video/mp4" };
    }
    try { assertVideoAvailable(settings.video); }
    catch (error) { if (error instanceof VideoLibraryError) settings.video = null; else throw error; }
    return { settings, version: 0, updatedAt: null };
  }
  return { settings: settingsSchema.parse(JSON.parse(row.config)), version: row.version, updatedAt: row.updated_at };
}

export async function saveSiteSettings(settings: SiteSettings, version: number): Promise<SettingsSnapshot | null> {
  const db = getDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    assertVideoAvailable(settings.video);
    for (const video of settings.normalVideos) assertVideoAvailable(video);
    for (const condition of settings.normalPlaybackConditions ?? []) assertVideoAvailable(condition.video);
    assertFaviconAvailable(settings.favicon);
    if (settings.daySchedule.some(Boolean)) readyDayAssets(settings.daySchedule);
    const row = writeSettingsRow(JSON.stringify(settings), version);
    db.exec("COMMIT");
    return row ? { settings, version: row.version, updatedAt: row.updated_at } : null;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
