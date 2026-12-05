import { statfsSync } from "node:fs";
import { getDatabase, storagePaths } from "./storage.ts";

export class UploadSpaceError extends Error {
  readonly status = 507;
  constructor() { super("서버 저장 공간이 부족합니다. 불필요한 영상을 삭제한 뒤 다시 업로드해주세요."); }
}

export function reservedUploadBytes(): number {
  const row = getDatabase().prepare("SELECT COALESCE(SUM(CAST(MAX(size-offset,0) AS REAL)),0) AS remaining FROM video_upload_sessions WHERE state<>'complete'").get();
  return Number(row?.remaining ?? 0);
}

export function availableUploadBytes(): number {
  const disk = statfsSync(storagePaths().uploadDir);
  return disk.bavail * disk.bsize;
}

export function assertUploadSpace(requiredBytes = 0, availableBytes = availableUploadBytes()): void {
  const configured = Number(process.env.UPLOAD_MIN_FREE_MB ?? "1024");
  const reserve = Number.isFinite(configured) && configured >= 0 ? configured * 1024 * 1024 : 1024 ** 3;
  if (!Number.isFinite(requiredBytes) || requiredBytes < 0 || !Number.isFinite(availableBytes) || availableBytes < reserve + requiredBytes) throw new UploadSpaceError();
}
