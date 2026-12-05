import { existsSync, lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { getDatabase, storagePaths, validVideoFilename } from "./storage.ts";
import { readUpdateJob, updateDirectory, updateInProgress } from "./server-update.ts";
import { UPLOAD_RETENTION_DAYS } from "./upload-protocol.ts";
import { pruneReadyDaySources } from "./day-hls.ts";

export const UPLOAD_RETENTION_MS = UPLOAD_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const LOG_LIMIT_BYTES = 20 * 1024 * 1024;
export const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;

type Pending = { id: string; mime: string; state: string; updated_at: string };
const extension = (row: Pending) => row.mime === "video/mp4" ? "mp4" : row.mime === "video/webm" ? "webm" : null;

export function pruneExpiredUploads(now = Date.now()) {
  const db = getDatabase(), { uploadDir } = storagePaths(), cutoff = now - UPLOAD_RETENTION_MS;
  const result = { uploads: 0, orphanFiles: 0, errors: 0 };
  const registered = (filename: string) => !!db.prepare("SELECT 1 FROM uploaded_videos WHERE filename=? UNION ALL SELECT 1 FROM day_assets WHERE filename=? LIMIT 1").get(filename, filename);
  const candidates = db.prepare("SELECT id,mime,state,updated_at FROM video_upload_sessions WHERE state IN ('uploading','finalizing') AND updated_at<=?").all(new Date(cutoff).toISOString()) as Pending[];
  for (const candidate of candidates) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = db.prepare("SELECT id,mime,state,updated_at FROM video_upload_sessions WHERE id=?").get(candidate.id) as Pending | undefined;
      const ext = row && extension(row), filename = row && `${row.id}.${ext}`;
      if (!row || !ext || !filename || !validVideoFilename(filename) || !["uploading", "finalizing"].includes(row.state) ||
          !(Date.parse(row.updated_at) <= cutoff) || registered(filename)) { db.exec("COMMIT"); continue; }
      const files = [join(uploadDir, `${filename}.resume`), join(uploadDir, filename)].filter(existsSync);
      if (files.some(file => { const info = lstatSync(file); return !info.isFile() || info.isSymbolicLink() || info.mtimeMs > cutoff; })) { db.exec("COMMIT"); continue; }
      db.prepare("DELETE FROM video_upload_sessions WHERE id=?").run(row.id);
      for (const file of files) unlinkSync(file);
      db.exec("COMMIT"); result.uploads++;
    } catch { db.exec("ROLLBACK"); result.errors++; }
  }
  // Interrupted legacy uploads and already detached sessions can leave temporary files.
  for (const entry of readdirSync(uploadDir)) {
    const match = /^(.*\.(?:mp4|webm))\.(?:resume|part)$/.exec(entry);
    if (!match || !validVideoFilename(match[1])) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      const filename = match[1], id = filename.replace(/\.(mp4|webm)$/, "");
      const file = join(uploadDir, entry), info = lstatSync(file);
      if (info.isFile() && !info.isSymbolicLink() && info.mtimeMs <= cutoff && !registered(filename) &&
          !db.prepare("SELECT 1 FROM video_upload_sessions WHERE id=?").get(id)) { unlinkSync(file); result.orphanFiles++; }
      db.exec("COMMIT");
    } catch { db.exec("ROLLBACK"); result.errors++; }
  }
  return result;
}

export function pruneUpdateLogs(now = Date.now()) {
  const directory = updateDirectory();
  if (!existsSync(directory)) return { logs: 0, errors: 0 };
  if (lstatSync(directory).isSymbolicLink()) return { logs: 0, errors: 1 };
  const logs = readdirSync(directory).filter(name => /^[a-f0-9-]{36}\.log$/.test(name)).flatMap(name => {
    const file = join(directory, name), info = lstatSync(file);
    return info.isFile() && !info.isSymbolicLink() ? [{ file, name, size: info.size, modified: info.mtimeMs }] : [];
  }).sort((a, b) => a.modified - b.modified);
  let bytes = logs.reduce((sum, log) => sum + log.size, 0), removed = 0, errors = 0;
  for (const log of logs) {
    const job = readUpdateJob();
    if (updateInProgress(job) && log.name === `${job!.id}.log`) continue;
    if (log.modified > now - LOG_RETENTION_MS && bytes <= LOG_LIMIT_BYTES) continue;
    try { unlinkSync(log.file); bytes -= log.size; removed++; } catch { errors++; }
  }
  return { logs: removed, errors };
}

export function runStorageMaintenance(now = Date.now()) {
  if (updateInProgress(readUpdateJob())) return null;
  return { uploads: pruneExpiredUploads(now), daySources: pruneReadyDaySources(), logs: pruneUpdateLogs(now) };
}
