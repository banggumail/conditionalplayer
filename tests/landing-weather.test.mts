import { test } from "node:test";
import assert from "node:assert/strict";
import { landingWeatherText, landingWeatherMessage } from "../lib/landing-weather.ts";
import { MAX_AGE_MS, type WeatherState } from "../lib/seoul-weather.ts";
import { DEFAULT_SETTINGS, settingsSchema } from "../lib/site-settings.ts";
import { mergeSettingsSection, sectionChanged } from "../lib/settings-sections.ts";
import { landingCity } from "../lib/landing-city.ts";

const now = Date.now();
function weather(overrides: Partial<WeatherState> = {}): WeatherState {
  return { source: "KMA", snowing: false, location: "서울", locationCode: "1100000000", grid: { nx: 60, ny: 127 },
    observedAt: new Date(now - 60_000).toISOString(), expiresAt: new Date(now - 60_000 + MAX_AGE_MS).toISOString(),
    precipitationType: 0, temperatureC: 10, sky: "clear", skyForecastAt: new Date(now).toISOString(), ...overrides };
}

test("landing describes API locations and all supported weather conditions as Korean sentences", () => {
  for (const [precipitationType, expected] of [[1, "비가 내립니다."], [5, "비가 내립니다."], [3, "눈이 내립니다."], [7, "눈이 내립니다."], [2, "비와 눈이 함께 내립니다."], [6, "비와 눈이 함께 내립니다."]] as const) {
    assert.equal(landingWeatherText(weather({ precipitationType, snowing: [3, 7].includes(precipitationType) }), now), `지금 서울에는 ${expected}`);
  }
  assert.equal(landingWeatherText(weather(), now), "지금 서울은 맑습니다.");
  assert.equal(landingWeatherText(weather({ location: "제주", sky: "cloudy" }), now), "지금 제주는 구름이 많습니다.");
  assert.equal(landingWeatherText(weather({ location: "부산광역시 해운대구", sky: "overcast" }), now), "지금 부산은 흐립니다.");
});

test("landing never invents clear weather when observations or forecasts are missing or expired", () => {
  assert.equal(landingWeatherText(null, now), null);
  assert.equal(landingWeatherText(weather({ sky: undefined }), now), null);
  assert.equal(landingWeatherText(weather({ skyForecastAt: new Date(now - 7_200_000).toISOString() }), now), null);
  assert.equal(landingWeatherText(weather(), now + MAX_AGE_MS), null);
  assert.equal(landingWeatherMessage(null, true), "날씨 정보를 불러오는 중입니다.\nLoading weather information.");
  assert.equal(landingWeatherMessage(null, false), "날씨 정보를 불러올 수 없습니다.\nWeather information is unavailable.");
});

test("landing shows Korean followed by English for every weather condition using the API location", () => {
  const cases = [
    { precipitationType: 1, english: "It is raining" },
    { precipitationType: 5, english: "It is raining" },
    { precipitationType: 3, english: "It is snowing" },
    { precipitationType: 7, english: "It is snowing" },
    { precipitationType: 2, english: "It is raining and snowing" },
    { precipitationType: 6, english: "It is raining and snowing" },
    { precipitationType: 0, sky: "clear" as const, english: "It is clear" },
    { precipitationType: 0, sky: "cloudy" as const, english: "It is mostly cloudy" },
    { precipitationType: 0, sky: "overcast" as const, english: "It is overcast" },
  ];
  for (const { english, ...condition } of cases) {
    const current = weather({ ...condition, snowing: [3, 7].includes(condition.precipitationType), location: "부산광역시 해운대구" });
    assert.equal(landingWeatherMessage(current, false), `${landingWeatherText(current)}\n${english} in Busan now.`);
  }
});

test("landing uses only city names in Korean and English for detailed addresses across regions", () => {
  const cases = [
    ["서울특별시 마포구 서교동", "서울", "Seoul"],
    ["서울시 마포구 서교동 396-48", "서울", "Seoul"],
    ["부산광역시 해운대구 우동", "부산", "Busan"],
    ["대구광역시 수성구 범어동", "대구", "Daegu"],
    ["인천광역시 강화군 강화읍", "인천", "Incheon"],
    ["광주광역시 북구 용봉동", "광주", "Gwangju"],
    ["대전광역시 유성구 봉명동", "대전", "Daejeon"],
    ["울산광역시 남구 삼산동", "울산", "Ulsan"],
    ["세종특별자치시 조치원읍", "세종", "Sejong"],
    ["경기도 수원시장안구 영화동", "수원", "Suwon"],
    ["경기도 고양시 일산동구 백석동", "고양", "Goyang"],
    ["경기도 시흥시 정왕동", "시흥", "Siheung"],
    ["경기도 군포시 산본동", "군포", "Gunpo"],
    ["강원특별자치도 강릉시 주문진읍", "강릉", "Gangneung"],
    ["강원특별자치도 춘천시 효자동", "춘천", "Chuncheon"],
    ["충청북도 청주시상당구 성안동", "청주", "Cheongju"],
    ["충청남도 천안시서북구 불당동", "천안", "Cheonan"],
    ["전북특별자치도 전주시완산구 효자동", "전주", "Jeonju"],
    ["전라남도 목포시 상동", "목포", "Mokpo"],
    ["경상북도 포항시남구 대잠동", "포항", "Pohang"],
    ["경상남도 창원시성산구 상남동", "창원", "Changwon"],
    ["제주특별자치도 제주시 연동", "제주", "Jeju"],
    ["제주특별자치도 서귀포시 중문동", "서귀포", "Seogwipo"],
    ["경기도 가평군 가평읍", "가평", "Gapyeong"],
    ["경상북도 울릉군 울릉읍", "울릉", "Ulleung"],
    ["경기도", "경기", "Gyeonggi"],
  ];
  for (const [location, korean, english] of cases) {
    assert.deepEqual(landingCity(location), { korean, english }, location);
    const current = weather({ location, precipitationType: 1 });
    assert.equal(landingWeatherMessage(current, false), `지금 ${korean}에는 비가 내립니다.\nIt is raining in ${english} now.`);
    assert.equal(current.location, location, "Display formatting must keep the API observation location intact");
  }
});

test("Landing page defaults to On and saves independently from Title, Text and playback conditions", () => {
  const legacy = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
  delete legacy.landingPageEnabled;
  delete legacy.landingFontSize;
  assert.equal(settingsSchema.parse(legacy).landingPageEnabled, true);
  assert.equal(settingsSchema.parse(legacy).landingFontSize, 14);
  for (const landingFontSize of [8, 11, 12, 18, 72, 240]) {
    assert.equal(settingsSchema.parse({ ...DEFAULT_SETTINGS, landingFontSize }).landingFontSize, landingFontSize);
  }
  for (const landingFontSize of [0, 7, 241, 18.5, "18", null]) {
    assert.equal(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, landingFontSize }).success, false);
  }
  assert.equal(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, landingPageEnabled: "false" }).success, false);
  const saved = structuredClone(DEFAULT_SETTINGS);
  const draft = { ...saved, landingPageEnabled: false, landingFontSize: 48, title: "Unsaved", backgroundColor: "invalid", entryTexts: [] };
  const result = mergeSettingsSection(saved, draft, "landing");
  assert.deepEqual(result, { ...saved, landingPageEnabled: false, landingFontSize: 48 });
  assert.equal(settingsSchema.safeParse(result).success, true);
  assert.equal(sectionChanged(saved, draft, "landing"), true);
  assert.equal(mergeSettingsSection(saved, draft, "title").landingPageEnabled, true);
  assert.equal(mergeSettingsSection(saved, draft, "title").landingFontSize, 14);
  assert.equal(mergeSettingsSection(draft, result, "landing").title, "Unsaved");
});
