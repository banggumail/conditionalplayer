import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, DEFAULT_SITE_TITLE, settingsSchema, shouldPlay, type SiteSettings } from "../lib/site-settings.ts";
import { WEATHER_LOCATION, MAX_AGE_MS, type WeatherState } from "../lib/seoul-weather.ts";

const now = Date.parse("2026-11-26T12:20:00+09:00");
function weather(temperatureC: number | null, precipitationType = 0): WeatherState {
  const observed = now - 20 * 60_000;
  return { temperatureC, precipitationType, snowing: [3, 7].includes(precipitationType),
    observedAt: new Date(observed).toISOString(), expiresAt: new Date(observed + MAX_AGE_MS).toISOString(),
    source: "KMA", location: WEATHER_LOCATION };
}
function settings(update: Partial<SiteSettings> = {}): SiteSettings { return { ...structuredClone(DEFAULT_SETTINGS), ...update }; }

test("tab titles reject blank input and old settings retain the original title", () => {
  const { title: _, ...oldSettings } = DEFAULT_SETTINGS;
  assert.equal(settingsSchema.parse(oldSettings).title, DEFAULT_SITE_TITLE);
  assert.equal(settingsSchema.parse(settings({ title: "  새로운 제목  " })).title, "새로운 제목");
  assert.equal(settingsSchema.safeParse(settings({ title: "   " })).success, false);
  assert.equal(settingsSchema.safeParse(settings({ title: "가".repeat(101) })).success, false);
});

test("temperature thresholds include equality, negative values, and zero", () => {
  const below = settings({ rules: [{ type: "temperature", operator: "lte", value: 10 }] });
  const above = settings({ rules: [{ type: "temperature", operator: "gte", value: 10 }] });
  for (const [value, low, high] of [[-2, true, false], [0, true, false], [10, true, true], [10.1, false, true]] as const) {
    assert.equal(shouldPlay(below, weather(value), now), low);
    assert.equal(shouldPlay(above, weather(value), now), high);
  }
  assert.equal(shouldPlay(below, weather(null), now), false);
});

test("AND requires both temperature and rain; OR requires either condition", () => {
  const rules: SiteSettings["rules"] = [{ type: "temperature", operator: "lte", value: 10 }, { type: "precipitation", value: "rain" }];
  assert.equal(shouldPlay(settings({ rules, matchMode: "all" }), weather(10, 1), now), true);
  assert.equal(shouldPlay(settings({ rules, matchMode: "all" }), weather(15, 1), now), false);
  assert.equal(shouldPlay(settings({ rules, matchMode: "all" }), weather(5, 0), now), false);
  assert.equal(shouldPlay(settings({ rules, matchMode: "any" }), weather(15, 1), now), true);
  assert.equal(shouldPlay(settings({ rules, matchMode: "any" }), weather(5, 0), now), true);
  assert.equal(shouldPlay(settings({ rules, matchMode: "any" }), weather(15, 0), now), false);
});

test("rain, snow, mixed precipitation, and dry conditions remain distinct", () => {
  const groups = { snow: [3, 7], rain: [1, 5], mixed: [2, 6], dry: [0] } as const;
  for (const [value, expected] of Object.entries(groups)) {
    const config = settings({ rules: [{ type: "precipitation", value: value as keyof typeof groups }] });
    for (const code of [0, 1, 2, 3, 5, 6, 7]) assert.equal(shouldPlay(config, weather(10, code), now), (expected as readonly number[]).includes(code));
  }
});

test("clear and cloudy weather rules use current sky data and never override precipitation", () => {
  const clear = settings({ rules: [{ type: "precipitation", value: "clear" }] });
  const cloudy = settings({ rules: [{ type: "precipitation", value: "cloudy" }] });
  const current = { ...weather(10), skyForecastAt: new Date(now).toISOString() };
  for (const [sky, expectedClear, expectedCloudy] of [["clear", true, false], ["cloudy", false, true], ["overcast", false, true]] as const) {
    const observation = { ...current, sky };
    assert.equal(shouldPlay(clear, observation, now), expectedClear);
    assert.equal(shouldPlay(cloudy, observation, now), expectedCloudy);
    for (const precipitationType of [1, 2, 3, 5, 6, 7]) {
      const precipitation = { ...observation, precipitationType, snowing: [3, 7].includes(precipitationType) };
      assert.equal(shouldPlay(clear, precipitation, now), false);
      assert.equal(shouldPlay(cloudy, precipitation, now), false);
    }
    const staleSky = { ...observation, skyForecastAt: new Date(now - 2 * 60 * 60_000).toISOString() };
    assert.equal(shouldPlay(clear, staleSky, now), false);
    assert.equal(shouldPlay(cloudy, staleSky, now), false);
  }
  assert.equal(shouldPlay(clear, weather(10), now), false);
  assert.equal(shouldPlay(cloudy, weather(10), now), false);
  assert.equal(settingsSchema.safeParse(clear).success, true);
  assert.equal(settingsSchema.safeParse(cloudy).success, true);
});

test("missing weather falls back to 24/7, while disabling Condition always plays the selected source", () => {
  const snow = weather(0, 3);
  assert.equal(shouldPlay(settings(), snow, now), true);
  assert.equal(shouldPlay(settings(), snow, Date.parse(snow.expiresAt)), false);
  assert.equal(shouldPlay(settings(), null, now), false);
  assert.equal(shouldPlay(settings({ weatherEnabled: false }), null, now), true);
  assert.equal(shouldPlay(settings({ weatherEnabled: false, video: null }), null, now), false);
});

test("server validation rejects invalid colors, rules, executable URLs, and excessive rule lists", () => {
  assert.equal(settingsSchema.safeParse(settings()).success, true);
  for (const config of [settings({ backgroundColor: "red" }), settings({ rules: [] }),
    settings({ rules: [{ type: "temperature", operator: "lte", value: NaN }] }),
    settings({ rules: Array.from({ length: 11 }, () => ({ type: "precipitation" as const, value: "snow" as const })) }),
    settings({ video: { ...DEFAULT_SETTINGS.video!, url: "javascript:alert(1)" } }),
  ]) assert.equal(settingsSchema.safeParse(config).success, false);
  assert.equal(settingsSchema.safeParse(settings({ weatherEnabled: false, rules: [] })).success, true);
});
