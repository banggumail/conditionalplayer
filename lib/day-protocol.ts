import type { VideoAsset } from "./site-settings.ts";

export type DayAsset = {
  id: string; hour: number; state: "queued" | "processing" | "ready" | "error";
  video: VideoAsset; width: number | null; height: number | null; duration: number | null;
  fps: string | null; audio: string | null; progress: number; error: string | null;
};
export type DaySlot = { hour: number; asset: DayAsset | null; versions: DayAsset[] };
export type DayState = { slots: DaySlot[]; workerOnline: boolean };
export type HlsSegment = { file: string; duration: number };
export type DayTimeline = { offsets: number[]; durations: number[]; duration: number; revision: string };
export const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00–${String(hour + 1).padStart(2, "0")}:00`;

export function dayDraftSchedule(state: DayState, published: (string | null)[]): (string | null)[] {
  return state.slots.map(slot => slot.asset?.state === "ready" ? slot.asset.id
    : slot.versions.find(asset => asset.id === published[slot.hour] && asset.state === "ready")?.id ?? null);
}

export function koreanDaySeconds(now: number): number {
  return ((now / 1000 + 9 * 3600) % 86400 + 86400) % 86400;
}

export function dayPlaybackPosition(now: number, timeline: Pick<DayTimeline, "offsets" | "durations">): number {
  const seconds = koreanDaySeconds(now), hour = Math.floor(seconds / 3600);
  return timeline.offsets[hour] + Math.min(seconds - hour * 3600, Math.max(0, timeline.durations[hour] - .05));
}
