import { DEFAULT_WEATHER_LOCATION, type WeatherLocation } from "./weather-location.ts";

// Defaults retained for settings created before location selection was introduced.
export const SEOUL_GRID = { nx: 59, ny: 126 } as const;
export const WEATHER_LOCATION = DEFAULT_WEATHER_LOCATION.name;
export const MAX_AGE_MS = 90 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const KST_OFFSET = 9 * HOUR_MS;

export type SkyCondition = "clear" | "cloudy" | "overcast";

export type WeatherState = {
  snowing: boolean;
  observedAt: string;
  expiresAt: string;
  precipitationType: number;
  temperatureC: number | null;
  sky?: SkyCondition;
  skyForecastAt?: string;
  skySource?: "kma-ultrashort" | "kma-public";
  skyIssuedAt?: string;
  source: "KMA";
  location: string;
  locationCode?: string;
  grid?: { nx: number; ny: number };
};

export function matchesWeatherLocation(weather: WeatherState, location: WeatherLocation): boolean {
  return weather.location === location.name && (weather.locationCode ?? DEFAULT_WEATHER_LOCATION.code) === location.code &&
    (weather.grid?.nx ?? SEOUL_GRID.nx) === location.nx && (weather.grid?.ny ?? SEOUL_GRID.ny) === location.ny;
}

export function describeWeather(weather: WeatherState, now = Date.now()): string | null {
  const precipitation: Record<number, string> = { 1: "비", 2: "비/눈", 3: "눈", 5: "비", 6: "비/눈", 7: "눈" };
  if (precipitation[weather.precipitationType]) return precipitation[weather.precipitationType];
  const forecastAt = Date.parse(weather.skyForecastAt ?? "");
  const issuedAt = Date.parse(weather.skyIssuedAt ?? "");
  const usable = weather.skySource === "kma-public"
    ? issuedAt <= now && now - issuedAt <= 4 * HOUR_MS && forecastAt >= now - HOUR_MS && forecastAt <= now + 4 * HOUR_MS
    : Math.abs(forecastAt - now) <= HOUR_MS;
  if (weather.sky && usable) {
    return { clear: "맑음", cloudy: "구름 많음", overcast: "흐림" }[weather.sky] ?? null;
  }
  return null;
}

export function baseTime(now: number, hoursBack = 0) {
  const date = new Date(now + KST_OFFSET - hoursBack * HOUR_MS);
  const stamp = date.toISOString();
  return {
    date: stamp.slice(0, 10).replaceAll("-", ""),
    time: `${stamp.slice(11, 13)}00`,
  };
}

export function parseObservation(payload: unknown, now: number, location: WeatherLocation = DEFAULT_WEATHER_LOCATION): WeatherState {
  const data = payload as {
    response?: {
      header?: { resultCode?: string };
      body?: { items?: { item?: Array<{
        category: string; obsrValue: string; baseDate: string; baseTime: string; nx: number; ny: number;
      }> } };
    };
  };
  if (data?.response?.header?.resultCode !== "00") throw new Error("KMA_ERROR");
  const items = data.response.body?.items?.item;
  const item = Array.isArray(items) ? items.find(row => row.category === "PTY") : null;
  if (!item || Number(item.nx) !== location.nx || Number(item.ny) !== location.ny ||
      !/^\d{8}$/.test(item.baseDate) || !/^\d{4}$/.test(item.baseTime) ||
      !/^(0|1|2|3|5|6|7)$/.test(String(item.obsrValue))) throw new Error("INVALID_OBSERVATION");
  const date = item.baseDate;
  const time = item.baseTime;
  const observed = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:00+09:00`);
  if (!Number.isFinite(observed) || observed > now || now - observed >= MAX_AGE_MS) {
    throw new Error("STALE_OBSERVATION");
  }
  const precipitationType = Number(item.obsrValue);
  const temperatureItem = Array.isArray(items) ? items.find(row => row.category === "T1H") : null;
  const temperature = temperatureItem?.obsrValue?.trim() ? Number(temperatureItem.obsrValue) : NaN;
  const temperatureC = temperatureItem && temperatureItem.baseDate === date && temperatureItem.baseTime === time &&
    Number(temperatureItem.nx) === location.nx && Number(temperatureItem.ny) === location.ny &&
    Number.isFinite(temperature) && temperature >= -100 && temperature <= 70 ? temperature : null;
  return {
    snowing: precipitationType === 3 || precipitationType === 7,
    observedAt: new Date(observed).toISOString(),
    expiresAt: new Date(observed + MAX_AGE_MS).toISOString(),
    precipitationType,
    temperatureC,
    source: "KMA",
    location: location.name,
    locationCode: location.code,
    grid: { nx: location.nx, ny: location.ny },
  };
}

export function isCurrentWeather(state: unknown, now = Date.now()): state is WeatherState {
  const value = state as Partial<WeatherState> | null;
  if (!value || value.source !== "KMA" || typeof value.location !== "string" || !value.location || value.location.length > 160 ||
      typeof value.snowing !== "boolean" || ![0, 1, 2, 3, 5, 6, 7].includes(value.precipitationType ?? -1) ||
      value.snowing !== [3, 7].includes(value.precipitationType ?? -1)) return false;
  if (value.grid) {
    if (!Number.isInteger(value.grid.nx) || value.grid.nx < 1 || value.grid.nx > 149 ||
        !Number.isInteger(value.grid.ny) || value.grid.ny < 1 || value.grid.ny > 253 || !/^\d{10}$/.test(value.locationCode ?? "")) return false;
  } else if (value.location !== WEATHER_LOCATION) return false;
  const observed = Date.parse(value.observedAt ?? "");
  const expires = Date.parse(value.expiresAt ?? "");
  return observed <= now && now < expires && expires - observed === MAX_AGE_MS;
}

export function isPlaybackAllowed(state: unknown, now = Date.now()): state is WeatherState {
  return isCurrentWeather(state, now) && state.snowing;
}

export async function fetchSeoulWeather(key: string, now = Date.now(), fetcher = fetch, location: WeatherLocation = DEFAULT_WEATHER_LOCATION) {
  for (const hoursBack of [0, 1]) {
    const base = baseTime(now, hoursBack);
    const url = new URL("https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst");
    url.search = new URLSearchParams({
      serviceKey: key, pageNo: "1", numOfRows: "100", dataType: "JSON",
      base_date: base.date, base_time: base.time,
      nx: String(location.nx), ny: String(location.ny),
    }).toString();
    const response = await fetcher(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("KMA_UNAVAILABLE");
    const payload = await response.json() as { response?: { header?: { resultCode?: string } } };
    if (payload?.response?.header?.resultCode === "03" && hoursBack === 0) continue;
    return parseObservation(payload, now, location);
  }
  throw new Error("NO_OBSERVATION");
}
