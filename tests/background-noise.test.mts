import { test } from "node:test";
import assert from "node:assert/strict";
import { backgroundNoiseBlend, backgroundNoiseImage } from "../lib/background-noise.ts";
import { DEFAULT_SETTINGS, settingsSchema } from "../lib/site-settings.ts";

test("older settings preserve the previous noise strength and invalid strengths are rejected", () => {
  const legacy = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
  delete legacy.noiseOpacity;
  assert.equal(settingsSchema.parse(legacy).noiseOpacity, 18);
  for (const value of [0, 18, 100]) assert.equal(settingsSchema.parse({ ...DEFAULT_SETTINGS, noiseOpacity: value }).noiseOpacity, value);
  for (const value of [-1, 101, 1.5, NaN, Infinity, "18", null]) {
    assert.equal(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, noiseOpacity: value }).success, false);
  }
});

test("zero disables the texture and nonzero strengths use the selected opacity without animation", () => {
  assert.equal(backgroundNoiseImage(0), "none");
  for (const value of [1, 18, 55, 100]) {
    const svg = decodeURIComponent(backgroundNoiseImage(value));
    assert.ok(svg.includes(`opacity='${value / 100}'`));
    assert.ok(!svg.includes("<animate"));
  }
});

test("poster-style blending uses light grain on dark backgrounds and dark grain on light backgrounds", () => {
  for (const color of ["#000000", "#1C1C1C", "#2A46A2"]) {
    assert.equal(backgroundNoiseBlend(color), "screen");
    assert.ok(decodeURIComponent(backgroundNoiseImage(32, color)).includes("flood-color='#ffffff'"));
  }
  for (const color of ["#ffffff", "#F8F8F6", "#bbbebf"]) {
    assert.equal(backgroundNoiseBlend(color), "multiply");
    assert.ok(decodeURIComponent(backgroundNoiseImage(28, color)).includes("flood-color='#060606'"));
  }
});
