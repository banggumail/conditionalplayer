import sharp from "sharp";
import { spawn } from "node:child_process";
import type { FaviconFile } from "./favicon-protocol.ts";

const MAX_PIXELS = 64_000_000;
const options = { limitInputPixels: MAX_PIXELS, pages: 1, failOn: "error" as const };

function isHeic(bytes: Buffer) {
  return bytes.toString("ascii", 4, 8) === "ftyp" && /heic|heix|hevc|hevx|heim|heis/.test(bytes.toString("ascii", 8, Math.min(bytes.length, 64)));
}

function icoPng(bytes: Buffer): Buffer | null {
  if (bytes.length < 6 || bytes.readUInt32LE(0) !== 65536) return null;
  const count = bytes.readUInt16LE(4);
  if (!count || count > 256 || 6 + count * 16 > bytes.length) throw new Error("INVALID_IMAGE");
  const entries = Array.from({ length: count }, (_, index) => {
    const at = 6 + index * 16;
    return { area: (bytes[at] || 256) * (bytes[at + 1] || 256), size: bytes.readUInt32LE(at + 8), offset: bytes.readUInt32LE(at + 12) };
  }).sort((a, b) => b.area - a.area);
  for (const entry of entries) {
    if (entry.offset < 6 + count * 16 || entry.offset + entry.size > bytes.length) throw new Error("INVALID_IMAGE");
    const image = bytes.subarray(entry.offset, entry.offset + entry.size);
    if (image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return image;
  }
  return null;
}

async function decodeLegacyImage(input: Buffer, format: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-max_alloc", "134217728", "-threads", "1",
      "-protocol_whitelist", "pipe", "-f", format, "-i", "pipe:0", "-frames:v", "1", "-vf", "scale=180:180:force_original_aspect_ratio=decrease",
      "-f", "image2pipe", "-c:v", "png", "pipe:1"], { stdio: ["pipe", "pipe", "ignore"], signal: AbortSignal.timeout(10_000) });
    const chunks: Buffer[] = []; let size = 0;
    child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 1_000_000) child.kill(); else chunks.push(chunk); });
    child.stdin.on("error", () => {}); child.stdin.end(input);
    child.once("error", reject);
    child.once("close", code => code === 0 && size > 0 && size <= 1_000_000 ? resolve(Buffer.concat(chunks)) : reject(new Error("INVALID_IMAGE")));
  });
}

export function packIco(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const at = 6 + index * 16;
    header[at] = size; header[at + 1] = size;
    header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8); header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(image => image.png)]);
}

export async function renderFavicon(input: Buffer): Promise<Record<FaviconFile, Buffer>> {
  let bytes = input;
  if (isHeic(bytes)) {
    // Header inspection rejects oversized HEICs before full software decoding when available.
    const info = await sharp(bytes, { ...options, limitInputPixels: false }).metadata().catch(() => null);
    if (info?.width && info.height && info.width * info.height > MAX_PIXELS) throw new Error("IMAGE_TOO_LARGE");
    const { default: convert } = await import("heic-convert");
    bytes = Buffer.from(await convert({ buffer: bytes, format: "PNG" }));
  } else if (bytes.length >= 6 && bytes.readUInt32LE(0) === 65536) {
    bytes = icoPng(bytes) ?? await decodeLegacyImage(bytes, "ico");
  } else if (bytes.toString("ascii", 0, 2) === "BM") bytes = await decodeLegacyImage(bytes, "bmp_pipe");
  else if (bytes.toString("ascii", 0, 4) === "8BPS") bytes = await decodeLegacyImage(bytes, "psd_pipe");

  const base = await sharp(bytes, options).autoOrient().resize(180, 180, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toColourspace("srgb").ensureAlpha().png({ compressionLevel: 9 }).timeout({ seconds: 15 }).toBuffer();
  const files = {} as Record<FaviconFile, Buffer>;
  // Keep peak memory small on Raspberry Pi; only tiny normalized images are resized below.
  for (const size of [16, 32, 48, 180] as const) files[`${size}.png`] = await sharp(base).resize(size, size).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  files["favicon.ico"] = packIco([16, 32, 48].map(size => ({ size, png: files[`${size}.png` as FaviconFile] })));
  return files;
}
