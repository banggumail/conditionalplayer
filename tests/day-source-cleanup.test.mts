import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync, symlinkSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { closeDatabase, findVideo, getDatabase, storagePaths } from "../lib/storage.ts";
import { dayDirectory, dayRow, getDayState } from "../lib/day-store.ts";
import { pruneReadyDaySources } from "../lib/day-hls.ts";
import { runStorageMaintenance } from "../lib/storage-maintenance.ts";

const root = mkdtempSync(join(tmpdir(), "day-source-cleanup-"));
const previous = { data: process.env.DATA_DIR, uploads: process.env.UPLOAD_DIR };
process.env.DATA_DIR = join(root, "data"); process.env.UPLOAD_DIR = join(root, "uploads");
beforeEach(() => {
  getDatabase().exec("DELETE FROM day_slot_drafts; DELETE FROM day_assets; DELETE FROM uploaded_videos;");
  rmSync(storagePaths().uploadDir, { recursive: true, force: true }); mkdirSync(storagePaths().uploadDir);
});
after(() => {
  closeDatabase();
  for (const [key, value] of [["DATA_DIR", previous.data], ["UPLOAD_DIR", previous.uploads]]) {
    if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

function asset(state: string | null = "ready") {
  const id = randomUUID(), filename = `${id}.mp4`, source = join(storagePaths().uploadDir, filename);
  writeFileSync(source, "original source");
  const db = getDatabase();
  db.prepare("INSERT INTO uploaded_videos(filename,original_name,mime,size,sha256,uploaded_at) VALUES(?,?,?,?,?,?)")
    .run(filename, "original.mp4", "video/mp4", 15, "checksum", "2026-12-05T00:00:00.000Z");
  const directory = dayDirectory(id);
  if (state !== null) {
    const segments = Array.from({ length: 600 }, (_, index) => ({ file: `segment-${String(index).padStart(5, "0")}.ts`, duration: 6 }));
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "index.m3u8"), `#EXTM3U\n${segments.map(segment => `#EXTINF:6,\n${segment.file}\n`).join("")}#EXT-X-ENDLIST\n`);
    for (const segment of segments) writeFileSync(join(directory, segment.file), "segment data");
    db.prepare("INSERT INTO day_assets(id,hour,filename,state,segments,updated_at) VALUES(?,0,?,?,?,?)")
      .run(id, filename, state, JSON.stringify(segments), Date.now());
    db.prepare("INSERT INTO day_slot_drafts(hour,asset_id) VALUES(0,?) ON CONFLICT(hour) DO UPDATE SET asset_id=excluded.asset_id").run(id);
  }
  return { id, filename, source, directory };
}

test("scheduled maintenance removes existing ready sources while retaining metadata, HLS and all other videos", () => {
  const ready = asset(), others = [asset("queued"), asset("processing"), asset("error"), asset(null)];
  const before = findVideo(ready.filename);
  const result = runStorageMaintenance()!;
  assert.deepEqual(result.daySources, { files: 1, bytes: 15, errors: 0 });
  assert.equal(existsSync(ready.source), false);
  assert.deepEqual(findVideo(ready.filename), before);
  assert.equal(dayRow(ready.id).state, "ready");
  assert.ok(getDayState().slots[0].versions.some(value => value.id === ready.id));
  assert.ok(existsSync(join(ready.directory, "segment-00300.ts")));
  for (const other of others) assert.equal(readFileSync(other.source, "utf8"), "original source");
  assert.deepEqual(pruneReadyDaySources(), { files: 0, bytes: 0, errors: 0 });
});

test("missing or empty middle segments protect the original until every HLS segment is restored", () => {
  for (const empty of [false, true]) {
    const ready = asset(), middle = join(ready.directory, "segment-00300.ts");
    if (empty) writeFileSync(middle, ""); else rmSync(middle);
    assert.equal(pruneReadyDaySources(ready.id).errors, 1);
    assert.ok(existsSync(ready.source)); assert.equal(dayRow(ready.id).state, "ready");
    writeFileSync(middle, "restored segment");
    assert.equal(pruneReadyDaySources(ready.id).files, 1);
    assert.equal(existsSync(ready.source), false);
  }
});

test("invalid or mismatched playlists preserve the original", () => {
  for (const mismatch of [false, true]) {
    const ready = asset(), playlist = join(ready.directory, "index.m3u8");
    if (mismatch) getDatabase().prepare("UPDATE day_assets SET segments='[]' WHERE id=?").run(ready.id);
    else writeFileSync(playlist, "#EXTM3U\n#EXTINF:6,\nsegment-00000.ts\n");
    assert.equal(pruneReadyDaySources(ready.id).errors, 1);
    assert.ok(existsSync(ready.source));
  }
});

test("cleanup rejects symlinked sources, HLS directories, playlists and segments", () => {
  for (const kind of ["source", "directory", "playlist", "segment"]) {
    const ready = asset();
    const path = kind === "source" ? ready.source : kind === "directory" ? ready.directory
      : join(ready.directory, kind === "playlist" ? "index.m3u8" : "segment-00300.ts");
    const target = `${path}.preserved`;
    renameSync(path, target); symlinkSync(target, path);
    assert.equal(pruneReadyDaySources(ready.id).errors, 1);
    assert.ok(existsSync(ready.source)); assert.ok(existsSync(target));
    assert.equal(dayRow(ready.id).state, "ready");
  }
});
