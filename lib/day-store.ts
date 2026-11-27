import { existsSync, lstatSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { findVideo, getDatabase, readSettingsRow, storagePaths, writeSettingsRow } from "./storage.ts";
import type { StoredVideo } from "./storage.ts";
import type { DayAsset, DayState, DayTimeline, HlsSegment } from "./day-protocol.ts";
import type { SettingsSnapshot, SiteSettings } from "./site-settings.ts";

export class DayError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export const isDayId = (id: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
export const dayDirectory = (id: string) => {
  if (!isDayId(id)) throw new DayError(400, "영상 주소를 확인해주세요.");
  return join(storagePaths().uploadDir, "hls", id);
};
export type DayRow = {
  id: string; hour: number; filename: string; state: DayAsset["state"]; width: number | null; height: number | null;
  duration: number | null; fps: string | null; audio: string | null; segments: string | null; progress: number;
  error: string | null; owner: string | null; updated_at: number;
};
export function dayRow(id: string): DayRow {
  if (!isDayId(id)) throw new DayError(400, "영상 주소를 확인해주세요.");
  const row = getDatabase().prepare("SELECT * FROM day_assets WHERE id=?").get(id) as DayRow | undefined;
  if (!row) throw new DayError(404, "24시간 영상을 찾을 수 없습니다.");
  return row;
}
export function dayAsset(row: DayRow): DayAsset {
  const source = findVideo(row.filename);
  if (!source) throw new DayError(404, "원본 영상 기록을 찾을 수 없습니다.");
  return { id: row.id, hour: row.hour, state: row.state, width: row.width, height: row.height, duration: row.duration,
    fps: row.fps, audio: row.audio, progress: row.progress, error: row.error,
    video: { url: `/api/media/${row.filename}`, name: source.original_name, mime: source.mime, size: source.size, uploadedAt: source.uploaded_at } };
}

// Called inside upload finalization's transaction: queue and slot assignment are durable together.
export function registerDayUpload(id: string, hour: number, source: StoredVideo) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || source.mime !== "video/mp4") throw new DayError(400, "시간대와 MP4 파일을 확인해주세요.");
  getDatabase().prepare("INSERT INTO day_assets(id,hour,filename,state,updated_at) VALUES(?,?,?,'queued',?) ON CONFLICT(id) DO NOTHING")
    .run(id, hour, source.filename, Date.now());
  selectDayDraft(hour, id);
}
export function selectDayDraft(hour: number, id: string) {
  const row = dayRow(id);
  if (row.hour !== hour) throw new DayError(400, "영상의 시간대가 일치하지 않습니다.");
  getDatabase().prepare("INSERT INTO day_slot_drafts(hour,asset_id) VALUES(?,?) ON CONFLICT(hour) DO UPDATE SET asset_id=excluded.asset_id").run(hour, id);
}
export function getDayState(): DayState {
  const rows = getDatabase().prepare("SELECT * FROM day_assets ORDER BY updated_at DESC,id").all() as DayRow[];
  const assets = rows.filter(row => !!findVideo(row.filename)).map(dayAsset);
  const drafts = getDatabase().prepare("SELECT hour,asset_id FROM day_slot_drafts").all() as { hour: number; asset_id: string }[];
  const heartbeat = getDatabase().prepare("SELECT heartbeat FROM hls_worker WHERE id='main'").get()?.heartbeat as number | undefined;
  return { workerOnline: heartbeat !== undefined && Date.now() - heartbeat < 15_000,
    slots: Array.from({ length: 24 }, (_, hour) => ({ hour,
      asset: assets.find(asset => asset.id === drafts.find(draft => draft.hour === hour)?.asset_id) ?? null,
      versions: assets.filter(asset => asset.hour === hour),
    })) };
}
export function retryDayAsset(id: string) {
  const row = dayRow(id);
  if (row.state === "processing") throw new DayError(409, "현재 HLS를 처리 중입니다.");
  if (row.state !== "error") return;
  getDatabase().prepare("UPDATE day_assets SET state='queued',progress=0,error=NULL,owner=NULL,updated_at=? WHERE id=?").run(Date.now(), id);
}

export function readyDayAssets(schedule: SiteSettings["daySchedule"]): DayRow[] {
  if (schedule.length !== 24 || !schedule.some(Boolean)) throw new DayError(400, "시간대 영상을 1개 이상 업로드하고 HLS 처리를 완료해주세요.");
  const rows = schedule.flatMap((id, hour) => {
    if (!id) return [];
    const row = dayRow(id);
    if (row.hour !== hour || row.state !== "ready" || !row.segments || !row.duration) throw new DayError(400, `${String(hour).padStart(2, "0")}시 영상의 HLS 처리가 완료되지 않았습니다.`);
    const segments = JSON.parse(row.segments) as HlsSegment[];
    if (!segments.length || !existsSync(join(dayDirectory(row.id), "index.m3u8")) || !existsSync(join(dayDirectory(row.id), segments[0].file)) || !existsSync(join(dayDirectory(row.id), segments.at(-1)!.file))) {
      throw new DayError(400, `${hour}시 HLS 파일을 확인하고 다시 처리해주세요.`);
    }
    return [row];
  });
  const signature = (row: DayRow) => `${row.width}x${row.height}:${row.fps}:${row.audio}`;
  if (rows.some(row => signature(row) !== signature(rows[0]))) throw new DayError(400, "24/7 시간대 영상들의 해상도, 프레임레이트와 음성 구성을 동일하게 맞춰주세요. 재인코딩은 수행하지 않습니다.");
  return rows;
}

const playlistCache = new Map<string, { rows: DayRow[]; timeline: DayTimeline; text: string }>();
export function dayPlaylist(schedule: SiteSettings["daySchedule"]) {
  const revision = schedule.join(".");
  const cached = playlistCache.get(revision);
  if (cached) return cached;
  const rows = readyDayAssets(schedule), offsets: number[] = [], durations: number[] = [];
  let elapsed = 0, target = 1;
  const blocks = schedule.flatMap((id, hour) => {
    offsets.push(elapsed);
    if (!id) { durations.push(0); return []; }
    const row = rows.find(row => row.hour === hour)!;
    const segments = JSON.parse(row.segments!) as HlsSegment[];
    const duration = segments.reduce((sum, segment) => sum + segment.duration, 0);
    durations.push(duration); elapsed += duration;
    for (const segment of segments) target = Math.max(target, Math.ceil(segment.duration));
    return [`${elapsed > duration ? "#EXT-X-DISCONTINUITY\n" : ""}${segments.map(segment => `#EXTINF:${segment.duration.toFixed(6)},\n/api/hls/${row.id}/${segment.file}`).join("\n")}`];
  });
  const text = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${target}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n${blocks.join("\n")}\n#EXT-X-ENDLIST\n`;
  const result = { rows, text, timeline: { offsets, durations, duration: elapsed, revision } };
  if (playlistCache.size >= 4) playlistCache.delete(playlistCache.keys().next().value!);
  playlistCache.set(revision, result);
  return result;
}

export function deleteDayAsset(id: string, version: number, snapshot: SettingsSnapshot): SettingsSnapshot {
  const db = getDatabase(), moved: [string, string][] = [];
  let next = snapshot;
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = dayRow(id);
    if ((readSettingsRow()?.version ?? 0) !== version || snapshot.version !== version) throw new DayError(409, "다른 창에서 설정이 변경되었습니다. 새로고침 후 다시 삭제해주세요.");
    if (row.state === "processing") throw new DayError(409, "HLS 처리 완료 후 삭제해주세요.");
    const published = snapshot.settings.daySchedule.includes(id);
    if (published) {
      const settings = { ...snapshot.settings, daySchedule: snapshot.settings.daySchedule.map(value => value === id ? null : value) };
      const saved = writeSettingsRow(JSON.stringify(settings), version)!;
      next = { settings, version: saved.version, updatedAt: saved.updated_at };
    }
    for (const path of [dayDirectory(id), join(storagePaths().uploadDir, row.filename)]) {
      if (existsSync(path)) {
        if (lstatSync(path).isSymbolicLink()) throw new DayError(400, "영상 저장 경로를 확인해주세요.");
        const temporary = `${path}.delete-${randomUUID()}`;
        renameSync(path, temporary); moved.push([path, temporary]);
      }
    }
    db.prepare("DELETE FROM day_slot_drafts WHERE asset_id=?").run(id);
    db.prepare("DELETE FROM day_assets WHERE id=?").run(id);
    db.prepare("DELETE FROM uploaded_videos WHERE filename=?").run(row.filename);
    db.prepare("DELETE FROM video_upload_sessions WHERE id=?").run(id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    for (const [path, temporary] of moved.reverse()) renameSync(temporary, path);
    throw error;
  }
  for (const [, temporary] of moved) { try { rmSync(temporary, { recursive: true, force: true }); } catch { /* A detached trash path cannot be served. */ } }
  playlistCache.clear();
  return next;
}
