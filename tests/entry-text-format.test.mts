import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entryTextColor, entryTextDocument, entryTextFromDocument } from "../lib/entry-text-format.ts";
import { settingsSchema, DEFAULT_SETTINGS, type EntryText } from "../lib/site-settings.ts";
import { getSiteSettings, saveSiteSettings } from "../lib/settings-store.ts";
import { closeDatabase } from "../lib/storage.ts";

const root = await mkdtemp(join(tmpdir(), "entry-text-format-"));
const previous = { data: process.env.DATA_DIR, uploads: process.env.UPLOAD_DIR };
process.env.DATA_DIR = join(root, "data"); process.env.UPLOAD_DIR = join(root, "uploads");
after(async () => {
  closeDatabase();
  for (const [key, value] of [["DATA_DIR", previous.data], ["UPLOAD_DIR", previous.uploads]]) {
    if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
  }
  await rm(root, { recursive: true, force: true });
});

test("plain text round trips preserve Korean, emoji, blank lines and literal HTML", () => {
  for (const content of ["", "첫 줄\n둘째 줄", "  앞뒤 공백  ", "\n\n줄\n\n", "👨‍👩‍👧‍👦 <script>alert(1)</script>"]) {
    assert.deepEqual(entryTextFromDocument(entryTextDocument({ content })), { content });
  }
});

test("rich text round trips keep inline marks isolated and normalize safe colors", () => {
  const text = { content: "Hello 안녕\n다음 줄", spans: [
    { text: "Hello ", bold: true }, { text: "안녕", italic: true, underline: true, color: "#cc3300" }, { text: "\n다음 줄" },
  ] };
  assert.deepEqual(entryTextFromDocument(entryTextDocument(text)), text);
  assert.equal(entryTextColor("rgb(204, 51, 0)"), "#cc3300");
  assert.equal(entryTextColor("#F00"), "#ff0000");
  for (const color of ["url(javascript:alert(1))", "red; background: url(x)", "rgb(256,0,0)", null]) assert.equal(entryTextColor(color), undefined);
  assert.deepEqual(entryTextFromDocument({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "first" }, { type: "hardBreak" }, { type: "text", text: "second" },
  ] }] }), { content: "first\nsecond" });
});

test("saved inline formatting survives database reopening alongside legacy plain text", async () => {
  const entryTexts: EntryText[] = [{ content: "강조 문구", fontSize: 48,
    spans: [{ text: "강조", bold: true, italic: true, underline: true, color: "#3366cc" }, { text: " 문구" }] },
  { content: "기존 일반 텍스트", fontSize: 14 }];
  const settings = settingsSchema.parse({ ...DEFAULT_SETTINGS, video: null, entryTexts });
  assert.ok(await saveSiteSettings(settings, 0));
  closeDatabase();
  assert.deepEqual((await getSiteSettings()).settings.entryTexts, entryTexts);
});
