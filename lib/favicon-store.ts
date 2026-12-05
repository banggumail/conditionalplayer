import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, renameSync, rmSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getDatabase, readSettingsRow, storagePaths, writeSettingsRow } from "./storage.ts";
import type { SettingsSnapshot } from "./site-settings.ts";
import { FAVICON_FILES, FAVICON_MAX_BYTES, type FaviconAsset, type FaviconFile } from "./favicon-protocol.ts";

export class FaviconError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const validId = (id: string) => /^[a-f0-9]{64}$/.test(id);
const directory = (id: string) => {
  if (!validId(id)) throw new FaviconError(400, "아이콘 주소를 확인해주세요.");
  return join(storagePaths().uploadDir, "favicons", id);
};

// Isolate image decoding from the web server, including HEIC's synchronous software decoder.
let processing = false;
export async function createFavicon(input: Uint8Array, name: string): Promise<FaviconAsset> {
  if (!input.length) throw new FaviconError(400, "이미지를 선택해주세요.");
  if (input.length > FAVICON_MAX_BYTES) throw new FaviconError(413, "32MB 이하의 이미지를 선택해주세요.");
  if (processing) throw new FaviconError(409, "다른 이미지 변환이 진행 중입니다. 잠시 후 다시 시도해주세요.");
  processing = true;
  try {
    const files = await new Promise<Record<FaviconFile, Buffer>>((resolveOutput, reject) => {
      const child = spawn(process.execPath, ["--max-old-space-size=512", resolve("scripts/favicon-render.mjs")], { stdio: ["pipe", "pipe", "ignore"], signal: AbortSignal.timeout(45_000) });
      const chunks: Buffer[] = []; let size = 0;
      child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 1_000_000) child.kill(); else chunks.push(chunk); });
      child.stdin.on("error", () => {}); child.stdin.end(input);
      child.once("error", () => reject(new FaviconError(422, "이미지를 변환하지 못했습니다. 파일 형식이나 크기를 확인해주세요.")));
      child.once("close", code => {
        try {
          if (code !== 0 || size > 1_000_000) throw new Error("INVALID_IMAGE");
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          resolveOutput(Object.fromEntries(FAVICON_FILES.map(file => {
            if (typeof body[file] !== "string") throw new Error("INVALID_IMAGE");
            return [file, Buffer.from(body[file], "base64")];
          })) as Record<FaviconFile, Buffer>);
        } catch { reject(new FaviconError(422, "이미지를 읽을 수 없습니다. 손상되지 않은 이미지인지 확인해주세요. PNG·JPG·WebP·SVG·GIF·AVIF·TIFF·HEIC·BMP·ICO를 지원합니다.")); }
      });
    });
    const id = createHash("sha256").update(Buffer.concat(FAVICON_FILES.map(file => files[file]))).digest("hex");
    const target = directory(id), temporary = `${target}.work-${randomUUID()}`;
    await mkdir(join(storagePaths().uploadDir, "favicons"), { recursive: true, mode: 0o700 });
    if (!existsSync(target)) {
      await mkdir(temporary, { mode: 0o700 });
      try {
        for (const file of FAVICON_FILES) await writeFile(join(temporary, file), files[file], { mode: 0o600 });
        try { await rename(temporary, target); }
        catch (error) { if (!existsSync(target)) throw error; }
      } finally { await rm(temporary, { recursive: true, force: true }); }
    }
    return { id, name, size: FAVICON_FILES.reduce((sum, file) => sum + files[file].length, 0), uploadedAt: new Date().toISOString() };
  } finally { processing = false; }
}

export function assertFaviconAvailable(icon: FaviconAsset | null) {
  if (!icon) return;
  const target = directory(icon.id);
  if (!existsSync(target) || !lstatSync(target).isDirectory() || lstatSync(target).isSymbolicLink()) throw new FaviconError(400, "변환된 favicon을 찾을 수 없습니다. 이미지를 다시 업로드해주세요.");
  for (const file of FAVICON_FILES) {
    const path = join(target, file);
    if (!existsSync(path) || !lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) throw new FaviconError(400, "변환된 favicon을 찾을 수 없습니다. 이미지를 다시 업로드해주세요.");
  }
}

export async function readFavicon(id: string, file: string) {
  if (!validId(id) || !FAVICON_FILES.includes(file as FaviconFile)) throw new FaviconError(404, "아이콘이 없습니다.");
  const target = directory(id), path = join(target, file);
  try {
    if (!lstatSync(target).isDirectory() || lstatSync(target).isSymbolicLink()) throw new Error("INVALID_DIRECTORY");
    if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) throw new Error("INVALID_FILE");
    return await readFile(path);
  } catch { throw new FaviconError(404, "아이콘이 없습니다."); }
}

export function deleteFavicon(id: string, version: number, snapshot: SettingsSnapshot): SettingsSnapshot & { cleanupWarning?: string } {
  const targets = [...new Set([id, ...(snapshot.settings.favicon ? [snapshot.settings.favicon.id] : [])])].map(directory);
  const db = getDatabase(), moved: [string, string][] = [];
  let next = snapshot;
  db.exec("BEGIN IMMEDIATE");
  try {
    if ((readSettingsRow()?.version ?? 0) !== version || snapshot.version !== version) throw new FaviconError(409, "다른 창에서 설정이 변경되었습니다. 새로고침 후 다시 삭제해주세요.");
    const parent = join(storagePaths().uploadDir, "favicons");
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new FaviconError(400, "Favicon 저장 경로를 확인해주세요.");
    for (const target of targets) {
      if (!existsSync(target)) continue;
      if (lstatSync(target).isSymbolicLink() || !lstatSync(target).isDirectory()) throw new FaviconError(400, "Favicon 저장 경로를 확인해주세요.");
      const temporary = `${target}.delete-${randomUUID()}`;
      renameSync(target, temporary); moved.push([target, temporary]);
    }
    if (snapshot.settings.favicon) {
      const settings = { ...snapshot.settings, favicon: null };
      const saved = writeSettingsRow(JSON.stringify(settings), version)!;
      next = { settings, version: saved.version, updatedAt: saved.updated_at };
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    for (const [target, temporary] of moved.reverse()) renameSync(temporary, target);
    throw error;
  }
  let cleanupWarning: string | undefined;
  for (const [, temporary] of moved) {
    try { rmSync(temporary, { recursive: true, force: true }); }
    catch { cleanupWarning = "설정에서 Favicon을 삭제했지만 일부 이미지 파일을 정리하지 못했습니다. 서버의 파일 권한을 확인해주세요."; }
  }
  return { ...next, ...(cleanupWarning ? { cleanupWarning } : {}) };
}
