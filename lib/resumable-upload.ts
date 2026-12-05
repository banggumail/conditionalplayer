import { closeSync, existsSync, fsyncSync, fstatSync, lstatSync, openSync, renameSync, truncateSync, unlinkSync, writeSync } from "node:fs";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { detectVideoType } from "./media.ts";
import { findVideo, getDatabase, storagePaths } from "./storage.ts";
import { UPLOAD_CHUNK_BYTES, type UploadSession } from "./upload-protocol.ts";
import { registerDayUpload } from "./day-store.ts";
import { assertUploadSpace, reservedUploadBytes } from "./upload-space.ts";

export class UploadError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
type Row = { id: string; name: string; mime: "video/mp4" | "video/webm"; size: number; last_modified: number; fingerprint: string; offset: number; state: UploadSession["phase"]; day_hour: number | null };
const validId = (id: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
function row(id: string): Row {
  if (!validId(id)) throw new UploadError(400, "업로드 주소를 확인해주세요.");
  const value = getDatabase().prepare("SELECT * FROM video_upload_sessions WHERE id=?").get(id) as Row | undefined;
  if (!value) throw new UploadError(404, "업로드 기록이 없습니다. 같은 파일을 다시 선택해주세요.");
  return value;
}
const filename = (value: Row) => `${value.id}.${value.mime === "video/mp4" ? "mp4" : "webm"}`;
const paths = (value: Row) => { const final = join(storagePaths().uploadDir, filename(value)); return { final, partial: `${final}.resume` }; };
function snapshot(value: Row): UploadSession {
  const stored = value.state === "complete" ? findVideo(filename(value)) : null;
  return { id: value.id, name: value.name, mime: value.mime, size: value.size, lastModified: value.last_modified,
    fingerprint: value.fingerprint, offset: value.offset, phase: value.state,
    ...(value.day_hour !== null ? { dayHour: value.day_hour } : {}),
    ...(stored ? { video: { url: `/api/media/${stored.filename}`, name: stored.original_name, mime: stored.mime, size: stored.size, uploadedAt: stored.uploaded_at } } : {}) };
}

export function getUploadSession(id: string): UploadSession { return snapshot(row(id)); }
export function listUploadSessions(): UploadSession[] {
  return (getDatabase().prepare("SELECT * FROM video_upload_sessions WHERE state<>'complete' ORDER BY updated_at DESC").all() as Row[]).map(snapshot);
}
export function createUploadSession(input: { name: string; size: number; lastModified: number; fingerprint: string; dayHour?: number }): UploadSession {
  const mime = /\.mp4$/i.test(input.name) ? "video/mp4" : /\.webm$/i.test(input.name) ? "video/webm" : null;
  if (!mime) throw new UploadError(415, "MP4 또는 WebM 영상 파일을 선택해주세요.");
  if (input.dayHour !== undefined && (!Number.isInteger(input.dayHour) || input.dayHour < 0 || input.dayHour > 23 || mime !== "video/mp4")) throw new UploadError(415, "24시간 슬롯에는 MP4 파일만 업로드할 수 있습니다.");
  const db = getDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT INTO video_upload_sessions(id,name,mime,size,last_modified,fingerprint,offset,state,updated_at,day_hour) VALUES(?,?,?,?,?,?,0,'uploading',?,?) ON CONFLICT(fingerprint) DO NOTHING")
      .run(randomUUID(), input.name, mime, input.size, input.lastModified, input.fingerprint, new Date().toISOString(), input.dayHour ?? null);
    const value = db.prepare("SELECT * FROM video_upload_sessions WHERE fingerprint=?").get(input.fingerprint) as Row;
    if (value.name !== input.name || value.size !== input.size || value.last_modified !== input.lastModified || value.mime !== mime || value.day_hour !== (input.dayHour ?? null)) {
      throw new UploadError(409, "다른 파일의 업로드 기록입니다. 원래 파일을 선택해주세요.");
    }
    if (value.state !== "complete") {
      assertUploadSpace(reservedUploadBytes());
      db.prepare("UPDATE video_upload_sessions SET updated_at=? WHERE id=?").run(new Date().toISOString(), value.id);
    }
    if (value.state === "complete" && value.day_hour !== null) {
      const stored = findVideo(filename(value));
      if (stored) registerDayUpload(value.id, value.day_hour, stored);
    }
    const result = snapshot(value);
    db.exec("COMMIT"); return result;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

export function touchUploadSession(id: string) {
  row(id);
  getDatabase().prepare("UPDATE video_upload_sessions SET updated_at=? WHERE id=? AND state='uploading'").run(new Date().toISOString(), id);
}

export function appendUploadChunk(id: string, offset: number, bytes: Uint8Array, checksum: string): UploadSession {
  if (!bytes.length || bytes.length > UPLOAD_CHUNK_BYTES) throw new UploadError(400, "전송한 데이터 크기가 올바르지 않습니다.");
  if (createHash("sha256").update(bytes).digest("hex") !== checksum) throw new UploadError(422, "전송 데이터가 손상되었습니다. Retry를 눌러 다시 보내주세요.");
  const db = getDatabase(); db.exec("BEGIN IMMEDIATE");
  let fd: number | undefined, originalOffset: number | undefined, partial: string | undefined;
  try {
    const value = row(id); originalOffset = value.offset; partial = paths(value).partial;
    if (value.state !== "uploading" || value.offset !== offset) throw new UploadError(409, "서버의 저장 위치가 변경되었습니다. Retry를 눌러 이어서 업로드해주세요.");
    if (offset + bytes.length > value.size) throw new UploadError(400, "원본 파일보다 많은 데이터가 전송되었습니다.");
    assertUploadSpace(reservedUploadBytes());
    if (!offset && detectVideoType(bytes.subarray(0, 12)) !== value.mime) throw new UploadError(415, "파일 내용이 MP4 또는 WebM 형식과 일치하지 않습니다.");
    if (existsSync(partial) && !lstatSync(partial).isFile()) throw new UploadError(400, "업로드 저장 경로가 올바르지 않습니다.");
    fd = openSync(partial, existsSync(partial) ? "r+" : "wx", 0o600);
    const size = fstatSync(fd).size;
    if (size < offset) throw new UploadError(409, "임시 파일이 변경되었습니다. Stop 후 다시 업로드해주세요.");
    if (size > offset) truncateSync(partial, offset);
    let written = 0;
    while (written < bytes.length) {
      const count = writeSync(fd, bytes, written, bytes.length - written, offset + written);
      if (!count) throw new Error("VIDEO_WRITE_FAILED");
      written += count;
    }
    fsyncSync(fd);
    db.prepare("UPDATE video_upload_sessions SET offset=?,updated_at=? WHERE id=?").run(offset + written, new Date().toISOString(), id);
    db.exec("COMMIT");
    return getUploadSession(id);
  } catch (error) {
    db.exec("ROLLBACK");
    if (fd !== undefined && partial !== undefined && originalOffset !== undefined) truncateSync(partial, originalOffset);
    throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
}

const shared = globalThis as typeof globalThis & { __uploadCompletions?: Map<string, Promise<UploadSession>> };
const completions = shared.__uploadCompletions ??= new Map();
export function completeUploadSession(id: string): Promise<UploadSession> {
  const key = `${storagePaths().databasePath}:${id}`;
  const existing = completions.get(key); if (existing) return existing;
  const promise = finalize(id).finally(() => completions.delete(key));
  completions.set(key, promise); return promise;
}
async function finalize(id: string): Promise<UploadSession> {
  const value = row(id), target = paths(value);
  if (value.state === "complete") return snapshot(value);
  if (value.offset !== value.size) throw new UploadError(409, "전송이 끝나지 않았습니다. Retry를 눌러 이어서 업로드해주세요.");
  // Recover a rename interrupted before its database transaction committed.
  if (!existsSync(target.partial) && existsSync(target.final) && !findVideo(filename(value))) renameSync(target.final, target.partial);
  getDatabase().prepare("UPDATE video_upload_sessions SET state='finalizing',updated_at=? WHERE id=?").run(new Date().toISOString(), id);
  try {
    const file = lstatSync(target.partial);
    if (!file.isFile() || file.size !== value.size) throw new UploadError(409, "임시 파일의 크기가 올바르지 않습니다. Stop 후 다시 업로드해주세요.");
    const hash = createHash("sha256");
    let heartbeat = Date.now();
    for await (const chunk of createReadStream(target.partial)) {
      row(id); hash.update(chunk);
      if (Date.now() - heartbeat >= 30_000) {
        heartbeat = Date.now();
        getDatabase().prepare("UPDATE video_upload_sessions SET updated_at=? WHERE id=? AND state='finalizing'").run(new Date(heartbeat).toISOString(), id);
      }
    }
    const digest = hash.digest("hex"), db = getDatabase();
    db.exec("BEGIN IMMEDIATE"); let renamed = false;
    try {
      row(id); // Stop may have removed the session while the checksum was calculated.
      renameSync(target.partial, target.final); renamed = true;
      db.prepare("INSERT INTO uploaded_videos(filename,original_name,mime,size,sha256,uploaded_at) VALUES(?,?,?,?,?,?)")
        .run(filename(value), value.name, value.mime, value.size, digest, new Date().toISOString());
      db.prepare("UPDATE video_upload_sessions SET state='complete',updated_at=? WHERE id=?").run(new Date().toISOString(), id);
      if (value.day_hour !== null) registerDayUpload(id, value.day_hour, findVideo(filename(value))!);
      db.exec("COMMIT"); return getUploadSession(id);
    } catch (error) { db.exec("ROLLBACK"); if (renamed) renameSync(target.final, target.partial); throw error; }
  } catch (error) {
    getDatabase().prepare("UPDATE video_upload_sessions SET state='uploading' WHERE id=? AND state='finalizing'").run(id);
    throw error;
  }
}

export function removePendingSession(id: string) {
  const db = getDatabase(); db.exec("BEGIN IMMEDIATE");
  try {
    let value: Row;
    try { value = row(id); } catch (error) { if (error instanceof UploadError && error.status === 404) { db.exec("COMMIT"); return; } throw error; }
    if (value.state === "complete" && findVideo(filename(value))) throw new UploadError(409, "완료된 영상은 Delete로 제거해주세요.");
    const target = paths(value);
    for (const file of [target.partial, target.final]) {
      if (existsSync(file)) { if (!lstatSync(file).isFile()) throw new UploadError(400, "일반 파일만 삭제할 수 있습니다."); unlinkSync(file); }
    }
    db.prepare("DELETE FROM video_upload_sessions WHERE id=?").run(id); db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
