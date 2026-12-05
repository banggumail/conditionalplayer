import type { VideoAsset } from "./site-settings.ts";

export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
export const UPLOAD_RETENTION_DAYS = 7;
export type UploadSession = {
  id: string; name: string; mime: "video/mp4" | "video/webm"; size: number; lastModified: number;
  fingerprint: string; offset: number; phase: "uploading" | "finalizing" | "complete"; video?: VideoAsset;
  dayHour?: number;
};
