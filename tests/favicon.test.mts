import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { renderFavicon, packIco } from "../lib/favicon-render.ts";
import { createFavicon, deleteFavicon, readFavicon, assertFaviconAvailable, FaviconError } from "../lib/favicon-store.ts";
import { EMPTY_FAVICON_URL, FAVICON_MAX_BYTES, FAVICON_FILES, faviconLinks } from "../lib/favicon-protocol.ts";
import { closeDatabase, getDatabase, readSettingsRow } from "../lib/storage.ts";
import { DEFAULT_SETTINGS } from "../lib/site-settings.ts";
import { getSiteSettings, saveSiteSettings } from "../lib/settings-store.ts";
import { mergeSettingsSection } from "../lib/settings-sections.ts";

const root = await mkdtemp(join(tmpdir(), "favicon-test-"));
const previous = { data: process.env.DATA_DIR, uploads: process.env.UPLOAD_DIR };
process.env.DATA_DIR = join(root, "data"); process.env.UPLOAD_DIR = join(root, "uploads");
after(async () => {
  closeDatabase();
  if (previous.data === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous.data;
  if (previous.uploads === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = previous.uploads;
  await rm(root, { recursive: true, force: true });
});

test("Delete clears the applied favicon from the database and removes applied and draft files while preserving unrelated data", async () => {
  const icon = async (color: string) => createFavicon(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="${color}"/></svg>`), `${color}.svg`);
  const currentIcon = await icon("#00ff00"), draftIcon = await icon("#0000ff"), otherIcon = await icon("#ffff00");
  const initial = await getSiteSettings();
  const saved = (await saveSiteSettings({ ...initial.settings, favicon: currentIcon }, initial.version))!;
  const deleted = deleteFavicon(draftIcon.id, saved.version, saved);
  assert.equal(deleted.settings.favicon, null);
  assert.equal(deleted.settings.title, saved.settings.title);
  assert.equal(deleted.version, saved.version + 1);
  assert.equal(JSON.parse(readSettingsRow()!.config).favicon, null);
  for (const removed of [currentIcon, draftIcon]) {
    assert.equal(existsSync(join(process.env.UPLOAD_DIR!, "favicons", removed.id)), false);
    await assert.rejects(readFavicon(removed.id, "32.png"), error => error instanceof FaviconError && error.status === 404);
  }
  assert.ok((await readFavicon(otherIcon.id, "32.png")).length);
  closeDatabase();
  assert.equal((await getSiteSettings()).settings.favicon, null);
  assert.equal(deleteFavicon(draftIcon.id, deleted.version, deleted).version, deleted.version);
});

test("stale versions and database failures preserve favicon settings and restore moved files", async () => {
  const icon = await createFavicon(await source().png().toBuffer(), "preserved.png");
  const current = await getSiteSettings();
  const saved = (await saveSiteSettings({ ...current.settings, favicon: icon }, current.version))!;
  assert.throws(() => deleteFavicon(icon.id, saved.version - 1, saved), error => error instanceof FaviconError && error.status === 409);
  assertFaviconAvailable(icon);
  getDatabase().exec("CREATE TRIGGER fail_favicon_delete BEFORE UPDATE ON site_settings BEGIN SELECT RAISE(ABORT,'test failure'); END;");
  try { assert.throws(() => deleteFavicon(icon.id, saved.version, saved), /test failure/); }
  finally { getDatabase().exec("DROP TRIGGER fail_favicon_delete"); }
  assertFaviconAvailable(icon);
  assert.equal((await getSiteSettings()).settings.favicon!.id, icon.id);
  assert.throws(() => deleteFavicon("../outside", saved.version, saved), error => error instanceof FaviconError && error.status === 400);
  deleteFavicon(icon.id, saved.version, saved);
});
const source = () => sharp({ create: { width: 120, height: 60, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } });

test("common image formats render to exact icon sizes with transparent padding, stripped metadata and valid ICO entries", async () => {
  const inputs = [await source().png().toBuffer(), await source().jpeg().toBuffer(), await source().webp().toBuffer(), await source().gif().toBuffer(),
    await source().tiff().toBuffer(), await source().avif().toBuffer(), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="red"/></svg>')];
  for (const bytes of inputs) {
    const files = await renderFavicon(bytes);
    for (const size of [16, 32, 48, 180] as const) {
      const png = files[`${size}.png`], info = await sharp(png).metadata();
      assert.equal(info.width, size); assert.equal(info.height, size); assert.equal(info.hasAlpha, true);
      assert.equal(info.exif, undefined); assert.equal(info.icc, undefined);
      const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      assert.equal(data[3], 0, "Non-square inputs must keep their content with transparent padding");
      assert.equal(data[(Math.floor(size / 2) * size + Math.floor(size / 2)) * 4 + 3], 255);
    }
    const ico = files["favicon.ico"];
    assert.equal(ico.readUInt16LE(2), 1); assert.equal(ico.readUInt16LE(4), 3);
    for (let index = 0; index < 3; index++) {
      const at = 6 + index * 16, size = ico[at], offset = ico.readUInt32LE(at + 12), length = ico.readUInt32LE(at + 8);
      assert.deepEqual(ico.subarray(offset, offset + length), files[`${size}.png` as "16.png"]);
    }
  }
});

test("EXIF orientation is applied and BMP/ICO uploads are decoded before conversion", async () => {
  const oriented = await source().jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const result = await renderFavicon(oriented), raw = await sharp(result["32.png"]).raw().toBuffer();
  assert.equal(raw[(16 * 32) * 4 + 3], 0, "Orientation 6 should create transparent padding on the left");
  assert.equal(raw[(16 * 32 + 16) * 4 + 3], 255);
  const bmp = Buffer.alloc(54 + 8 * 8 * 3);
  bmp.write("BM"); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(8, 18); bmp.writeInt32LE(8, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  for (let at = 54; at < bmp.length; at += 3) bmp[at + 2] = 255;
  assert.equal((await sharp((await renderFavicon(bmp))["32.png"]).metadata()).width, 32);
  const ico = packIco([{ size: 32, png: result["32.png"] }]);
  assert.equal((await sharp((await renderFavicon(ico))["16.png"]).metadata()).width, 16);
});

test("isolated conversion stores only immutable icon outputs and Apply changes only favicon", async () => {
  const icon = await createFavicon(await source().png().toBuffer(), "테스트 이미지.png");
  assertFaviconAvailable(icon);
  for (const file of FAVICON_FILES) assert.ok((await readFavicon(icon.id, file)).length > 0);
  const duplicate = await createFavicon(await source().png().toBuffer(), "again.png");
  assert.equal(duplicate.id, icon.id);
  assert.equal(faviconLinks(icon).find(link => link.rel === "icon")!.sizes, "32x32");
  const original = (await saveSiteSettings({ ...DEFAULT_SETTINGS, video: null }, (await getSiteSettings()).version))!;
  const draft = { ...original.settings, favicon: icon, title: "unsaved", backgroundColor: "invalid" };
  const saved = (await saveSiteSettings(mergeSettingsSection(original.settings, draft, "favicon"), original.version))!;
  assert.equal(saved.settings.title, original.settings.title); assert.equal(saved.settings.backgroundColor, original.settings.backgroundColor);
  closeDatabase(); assert.deepEqual((await getSiteSettings()).settings.favicon, icon);
  await assert.rejects(createFavicon(Buffer.from("invalid image"), "bad.png"), error => error instanceof FaviconError && error.status === 422);
  assert.deepEqual((await getSiteSettings()).settings.favicon, icon, "Failed image uploads must preserve the applied favicon");
  await assert.rejects(createFavicon(new Uint8Array(FAVICON_MAX_BYTES + 1), "large.png"), error => error instanceof FaviconError && error.status === 413);
  await assert.rejects(readFavicon("../secret", "32.png"), error => error instanceof FaviconError && error.status === 404);
  await assert.rejects(readFavicon(icon.id, "../32.png"), error => error instanceof FaviconError && error.status === 404);
  const cleared = (await saveSiteSettings(mergeSettingsSection(saved.settings, { ...saved.settings, favicon: null }, "favicon"), saved.version))!;
  assert.equal(cleared.settings.favicon, null);
  assert.equal(cleared.settings.title, original.settings.title);
  assert.equal(faviconLinks(cleared.settings.favicon)[0].href, EMPTY_FAVICON_URL);
  const blank = Buffer.from(EMPTY_FAVICON_URL.split(",")[1], "base64");
  const pixels = await sharp(blank).ensureAlpha().raw().toBuffer();
  for (let at = 3; at < pixels.length; at += 4) assert.equal(pixels[at], 0, "Deleted favicon must be fully transparent");
});
