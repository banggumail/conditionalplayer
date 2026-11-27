import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { findVideo, storagePaths } from "@/lib/storage.ts";
import { parseByteRange } from "@/lib/media.ts";

export const dynamic = "force-dynamic";

async function serve(request: Request, context: { params: Promise<{ filename: string }> }, headOnly = false) {
  const { filename } = await context.params;
  const object = findVideo(filename);
  if (!object) return new Response(null, { status: 404 });
  const filePath = join(storagePaths().uploadDir, filename);
  const file = await stat(filePath).catch(() => null);
  if (!file?.isFile() || file.size !== object.size) return new Response(null, { status: 404 });
  const etag = `"${object.sha256}"`;
  const headers = new Headers({
    "Content-Type": object.mime,
    "Content-Length": String(object.size),
    "Accept-Ranges": "bytes", "ETag": etag,
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  });
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  let range;
  try {
    const ifRange = request.headers.get("If-Range");
    range = headOnly || (ifRange && ifRange !== etag) ? null : parseByteRange(request.headers.get("Range"), object.size);
  }
  catch { return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${object.size}` } }); }
  if (range) {
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
    headers.set("Content-Length", String(range.length));
  }
  if (headOnly) return new Response(null, { headers });
  const stream = createReadStream(filePath, range ? { start: range.offset, end: range.offset + range.length - 1 } : undefined);
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
}

export const GET = (request: Request, context: { params: Promise<{ filename: string }> }) => serve(request, context);
export const HEAD = (request: Request, context: { params: Promise<{ filename: string }> }) => serve(request, context, true);
