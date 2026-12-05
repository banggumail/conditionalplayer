import { open, rename, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { detectVideoType } from "./media.ts";
import { getDatabase, storagePaths, type StoredVideo } from "./storage.ts";
import { assertUploadSpace, reservedUploadBytes } from "./upload-space.ts";

// Keep only the current incoming chunk and a 12-byte signature in memory.
export async function saveVideoUpload(request: Request, name: string) {
  if (!request.body) throw new Error("EMPTY_UPLOAD");
  const mime: StoredVideo["mime"] | null = /\.mp4$/i.test(name) ? "video/mp4" : /\.webm$/i.test(name) ? "video/webm" : null;
  if (!mime) throw new Error("INVALID_VIDEO");
  getDatabase();
  const declared = Number(request.headers.get("Content-Length") || 0);
  assertUploadSpace(reservedUploadBytes() + (Number.isFinite(declared) && declared > 0 ? declared : 0));
  const filename = `${randomUUID()}.${mime === "video/mp4" ? "mp4" : "webm"}`;
  const path = join(storagePaths().uploadDir, filename), temporaryPath = `${path}.part`;
  const reader = request.body.getReader();
  let file: Awaited<ReturnType<typeof open>> | undefined;
  let created = false, published = false, completed = false;
  let size = 0, prefixLength = 0;
  const prefix = new Uint8Array(12), hash = createHash("sha256");
  try {
    file = await open(temporaryPath, "wx", 0o600); created = true;
    while (true) {
      request.signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.length) continue;
      assertUploadSpace(reservedUploadBytes() + value.byteLength);
      if (prefixLength < prefix.length) {
        const take = Math.min(value.length, prefix.length - prefixLength);
        prefix.set(value.subarray(0, take), prefixLength); prefixLength += take;
        if (prefixLength === prefix.length && detectVideoType(prefix) !== mime) throw new Error("INVALID_VIDEO");
      }
      hash.update(value); size += value.byteLength;
      let offset = 0;
      while (offset < value.byteLength) {
        const { bytesWritten } = await file.write(value, offset, value.byteLength - offset);
        if (!bytesWritten) throw new Error("VIDEO_WRITE_FAILED");
        offset += bytesWritten;
      }
    }
    if (!size) throw new Error("EMPTY_UPLOAD");
    if (detectVideoType(prefix.subarray(0, prefixLength)) !== mime) throw new Error("INVALID_VIDEO");
    request.signal.throwIfAborted();
    await file.sync(); await file.close(); file = undefined;
    await rename(temporaryPath, path); published = true;
    const uploadedAt = new Date().toISOString();
    getDatabase().prepare("INSERT INTO uploaded_videos(filename,original_name,mime,size,sha256,uploaded_at) VALUES(?,?,?,?,?,?)")
      .run(filename, name, mime, size, hash.digest("hex"), uploadedAt);
    completed = true;
    return { url: `/api/media/${filename}`, name, mime, size, uploadedAt };
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
    try { await file?.close(); }
    finally {
      if (created && !completed) await unlink(published ? path : temporaryPath).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      });
    }
  }
}
