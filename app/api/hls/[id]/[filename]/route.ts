import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { dayDirectory, dayRow } from "@/lib/day-store";
import { parseByteRange } from "@/lib/media";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; filename: string }> };
async function serve(request: Request, context: Context, head = false) {
  try {
    const { id, filename } = await context.params;
    if (filename !== "index.m3u8" && !/^segment-\d{5}\.ts$/.test(filename)) return new Response(null, { status: 404 });
    if (dayRow(id).state !== "ready") return new Response(null, { status: 404 });
    const path = join(dayDirectory(id), filename), file = await stat(path);
    if (!file.isFile()) return new Response(null, { status: 404 });
    const headers = new Headers({ "Content-Type": filename.endsWith(".ts") ? "video/mp2t" : "application/vnd.apple.mpegurl",
      "Content-Length": String(file.size), "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable" });
    let range;
    try { range = parseByteRange(request.headers.get("Range"), file.size); }
    catch { return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${file.size}` } }); }
    if (range) {
      headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`);
      headers.set("Content-Length", String(range.length));
    }
    const stream = head ? null : Readable.toWeb(createReadStream(path, range ? { start: range.offset, end: range.offset + range.length - 1 } : undefined)) as ReadableStream<Uint8Array>;
    return new Response(stream, { status: range ? 206 : 200, headers });
  } catch { return new Response(null, { status: 404 }); }
}
export const GET = (request: Request, context: Context) => serve(request, context);
export const HEAD = (request: Request, context: Context) => serve(request, context, true);
