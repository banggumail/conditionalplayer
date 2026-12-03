import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, DEFAULT_ENTRY_TEXTS, settingsSchema } from "../lib/site-settings.ts";
import { mergeSettingsSection, sectionChanged } from "../lib/settings-sections.ts";

test("older settings receive text 1/text 2 and text settings validate content and font sizes", () => {
  const legacy = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
  delete legacy.entryTexts;
  assert.deepEqual(settingsSchema.parse(legacy).entryTexts, DEFAULT_ENTRY_TEXTS);
  for (const fontSize of [12, 18, 72, 240]) {
    assert.equal(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, entryTexts: [{ content: "내용\n다음 줄", fontSize }] }).success, true);
  }
  assert.deepEqual(settingsSchema.parse({ ...DEFAULT_SETTINGS, entryTexts: [] }).entryTexts, []);
  for (const entryTexts of [ [{ content: " ", fontSize: 18 }], [{ content: "x".repeat(1001), fontSize: 18 }],
    [{ content: "Valid", fontSize: 0 }], [{ content: "Valid", fontSize: 241 }], [{ content: "Valid", fontSize: 18.5 }],
    [{ content: "Valid", fontSize: "18" }]]) {
    assert.equal(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, entryTexts }).success, false);
  }
});

test("Text Apply only saves entry texts and other section saves retain saved text settings", () => {
  const saved = structuredClone(DEFAULT_SETTINGS);
  const entryTexts = [{ content: "첫 번째", fontSize: 32 }, { content: "두 번째", fontSize: 48 }, { content: "재생", fontSize: 64 }];
  const draft = { ...saved, entryTexts, title: "Unsaved", backgroundColor: "invalid" };
  const candidate = mergeSettingsSection(saved, draft, "text");
  assert.deepEqual(candidate, { ...saved, entryTexts });
  assert.equal(settingsSchema.safeParse(candidate).success, true);
  const nextDraft = mergeSettingsSection(draft, candidate, "text");
  assert.equal(nextDraft.title, "Unsaved");
  assert.equal(nextDraft.backgroundColor, "invalid");
  assert.equal(sectionChanged(candidate, nextDraft, "text"), false);
  assert.equal(sectionChanged(saved, draft, "text"), true);
  assert.deepEqual(mergeSettingsSection(saved, draft, "title").entryTexts, saved.entryTexts);
});
