import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { findVideo, getDatabase, listVideos, readSettingsRow, storagePaths, validVideoFilename, writeSettingsRow } from "./storage.ts";
import type { SettingsSnapshot, VideoAsset } from "./site-settings.ts";

export class VideoLibraryError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function localVideo(url: string) {
  if (url.startsWith("/api/media/")) {
    const filename = url.slice("/api/media/".length);
    if (validVideoFilename(filename)) return { path: join(storagePaths().uploadDir, filename), filename, uploaded: true };
  }
  if (url.startsWith("/videos/")) {
    let filename: string;
    try { filename = decodeURIComponent(url.slice("/videos/".length)); } catch { return null; }
    if (/^[^/\\\u0000-\u001f?#]+\.(mp4|webm)$/i.test(filename)) {
      return { path: join(resolve("public/videos"), filename), filename, uploaded: false };
    }
  }
  return null;
}

function regularFile(path: string) {
  try { const file = lstatSync(path); return file.isFile() ? file : null; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export function listVideoLibrary(): VideoAsset[] {
  const uploaded = listVideos().filter(video => !getDatabase().prepare("SELECT 1 FROM day_assets WHERE filename=?").get(video.filename))
    .map(video => ({ url: `/api/media/${video.filename}`, name: video.original_name, mime: video.mime, size: video.size, uploadedAt: video.uploaded_at }));
  const directory = resolve("public/videos");
  let files: string[];
  try { files = readdirSync(directory).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return uploaded; throw error; }
  const local: VideoAsset[] = [];
  for (const name of files) {
    const video = localVideo(`/videos/${encodeURIComponent(name)}`);
    if (!video) continue;
    const file = regularFile(video.path);
    if (file) local.push({ url: `/videos/${encodeURIComponent(name)}`, name, size: file.size, mime: /\.webm$/i.test(name) ? "video/webm" : "video/mp4" });
  }
  return [...uploaded, ...local];
}

export function assertVideoAvailable(video: VideoAsset | null) {
  if (!video || /^https:\/\//.test(video.url)) return;
  const local = localVideo(video.url);
  const file = local && regularFile(local.path);
  const metadata = local?.uploaded ? findVideo(local.filename) : null;
  if (!local || !file || (local.uploaded && (!metadata || metadata.size !== file.size))) {
    throw new VideoLibraryError(400, "영상을 찾을 수 없습니다. 목록을 새로고침한 뒤 선택해주세요.");
  }
}

// File removal and settings/metadata writes run without an async gap under the same database lock.
export function deleteLibraryVideo(url: string, expectedVersion: number, snapshot: SettingsSnapshot): SettingsSnapshot {
  const local = localVideo(url);
  if (!local) throw new VideoLibraryError(400, "삭제할 영상 주소를 확인해주세요.");
  const db = getDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const version = readSettingsRow()?.version ?? 0;
    if (local.uploaded && db.prepare("SELECT 1 FROM day_assets WHERE filename=?").get(local.filename)) throw new VideoLibraryError(409, "24시간 영상은 해당 시간대 슬롯에서 비밀번호를 확인한 뒤 삭제해주세요.");
    if (version !== expectedVersion || snapshot.version !== version) {
      throw new VideoLibraryError(409, "다른 창에서 설정이 변경되었습니다. 페이지를 새로고침한 뒤 다시 삭제해주세요.");
    }
    let file;
    try { file = lstatSync(local.path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (file && !file.isFile()) throw new VideoLibraryError(400, "일반 영상 파일만 삭제할 수 있습니다.");
    if (local.uploaded ? !findVideo(local.filename) : !file) throw new VideoLibraryError(404, "이미 삭제되었거나 존재하지 않는 영상입니다.");
    const selected = snapshot.settings.video && localVideo(snapshot.settings.video.url)?.path === local.path;
    const normalVideoLoops = Object.fromEntries(Object.entries(snapshot.settings.normalVideoLoops)
      .filter(([videoUrl]) => localVideo(videoUrl)?.path !== local.path));
    const normalVideos = snapshot.settings.normalVideos.filter(video => localVideo(video.url)?.path !== local.path);
    const normalVideoConditions = Object.fromEntries(Object.entries(snapshot.settings.normalVideoConditions)
      .filter(([videoUrl]) => localVideo(videoUrl)?.path !== local.path));
    const normalPlaybackConditions = snapshot.settings.normalPlaybackConditions?.map(condition =>
      condition.video && localVideo(condition.video.url)?.path === local.path ? { ...condition, video: null } : condition) ?? null;
    let next = snapshot;
    if (selected || normalVideos.length !== snapshot.settings.normalVideos.length ||
      JSON.stringify(normalPlaybackConditions) !== JSON.stringify(snapshot.settings.normalPlaybackConditions) ||
      Object.keys(normalVideoConditions).length !== Object.keys(snapshot.settings.normalVideoConditions).length ||
      Object.keys(normalVideoLoops).length !== Object.keys(snapshot.settings.normalVideoLoops).length) {
      const settings = { ...snapshot.settings, video: selected ? normalVideos[0] ?? null : snapshot.settings.video,
        normalVideos, normalVideoConditions, normalVideoLoops, normalPlaybackConditions };
      const row = writeSettingsRow(JSON.stringify(settings), version)!;
      next = { settings, version: row.version, updatedAt: row.updated_at };
    }
    if (local.uploaded) {
      db.prepare("DELETE FROM uploaded_videos WHERE filename=?").run(local.filename);
      db.prepare("DELETE FROM video_upload_sessions WHERE id=?").run(local.filename.replace(/\.(mp4|webm)$/, ""));
    }
    if (file) unlinkSync(local.path);
    db.exec("COMMIT");
    return next;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
