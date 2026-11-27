import { baseTime, type SkyCondition } from "./seoul-weather.ts";
import { DEFAULT_WEATHER_LOCATION, type WeatherLocation } from "./weather-location.ts";

const HOUR_MS = 60 * 60_000;
type Base = { date: string; time: string };
export type SkyForecast = {
  sky: SkyCondition; skyForecastAt: string;
  skySource?: "kma-ultrashort" | "kma-public"; skyIssuedAt?: string;
};

export function skyBaseTime(now: number, hoursBack = 0): Base {
  // HH30 forecasts become available after HH45. Before then, use the previous release.
  const base = baseTime(now - 45 * 60_000, hoursBack);
  return { date: base.date, time: `${base.time.slice(0, 2)}30` };
}

export function parseSkyForecast(payload: unknown, now: number, base: Base, location: WeatherLocation = DEFAULT_WEATHER_LOCATION): SkyForecast {
  const data = payload as {
    response?: { header?: { resultCode?: string }; body?: { items?: { item?: Array<{
      category: string; fcstValue: string; fcstDate: string; fcstTime: string;
      baseDate: string; baseTime: string; nx: number; ny: number;
    }> } } };
  };
  if (data?.response?.header?.resultCode !== "00") throw new Error("KMA_SKY_ERROR");
  const items = data.response.body?.items?.item;
  const labels: Record<string, SkyCondition> = { "1": "clear", "3": "cloudy", "4": "overcast" };
  const candidates = (Array.isArray(items) ? items : []).flatMap(row => {
    if (row.category !== "SKY" || !Object.hasOwn(labels, row.fcstValue) ||
        Number(row.nx) !== location.nx || Number(row.ny) !== location.ny ||
        row.baseDate !== base.date || row.baseTime !== base.time ||
        !/^\d{8}$/.test(row.fcstDate) || !/^\d{4}$/.test(row.fcstTime)) return [];
    const date = row.fcstDate, time = row.fcstTime;
    const at = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:00+09:00`);
    if (!Number.isFinite(at) || Math.abs(at - now) > HOUR_MS) return [];
    return [{ at, sky: labels[row.fcstValue] }];
  }).sort((a, b) => Math.abs(a.at - now) - Math.abs(b.at - now) || b.at - a.at);
  const nearest = candidates[0];
  if (!nearest) throw new Error("NO_CURRENT_SKY");
  return { sky: nearest.sky, skyForecastAt: new Date(nearest.at).toISOString(), skySource: "kma-ultrashort" };
}

async function fetchUltraSky(key: string, now: number, fetcher: typeof fetch, location: WeatherLocation): Promise<SkyForecast> {
  for (const hoursBack of [0, 1]) {
    const base = skyBaseTime(now, hoursBack);
    const url = new URL("https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getUltraSrtFcst");
    url.search = new URLSearchParams({
      serviceKey: key, pageNo: "1", numOfRows: "1000", dataType: "JSON",
      base_date: base.date, base_time: base.time, nx: String(location.nx), ny: String(location.ny),
    }).toString();
    const response = await fetcher(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("KMA_SKY_UNAVAILABLE");
    const payload = await response.json() as { response?: { header?: { resultCode?: string } } };
    if (payload?.response?.header?.resultCode === "03" && hoursBack === 0) continue;
    return parseSkyForecast(payload, now, base, location);
  }
  throw new Error("NO_SKY_FORECAST");
}

export function parsePublicSkyForecast(xml: string, now: number, location: WeatherLocation = DEFAULT_WEATHER_LOCATION): SkyForecast {
  // Read only numeric fields from KMA's fixed XML format; never expand entities or DTDs.
  if (xml.length > 1_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("INVALID_PUBLIC_SKY");
  const number = (block: string, tag: string) => block.match(new RegExp(`<${tag}>\\s*(\\d+)\\s*</${tag}>`))?.[1];
  const header = xml.match(/<header>\s*([\s\S]*?)<\/header>/)?.[1] ?? "";
  const stamp = number(header, "tm") ?? "";
  if (number(header, "x") !== String(location.nx) || number(header, "y") !== String(location.ny) ||
      !/^\d{12}$/.test(stamp)) throw new Error("INVALID_PUBLIC_SKY");
  const issuedAt = Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:00+09:00`);
  if (!Number.isFinite(issuedAt) || issuedAt > now || now - issuedAt > 4 * HOUR_MS) throw new Error("STALE_PUBLIC_SKY");
  const midnight = Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T00:00:00+09:00`);
  const labels: Record<string, SkyCondition> = { "1": "clear", "3": "cloudy", "4": "overcast" };
  const candidates = [...xml.matchAll(/<data\b[^>]*>([\s\S]*?)<\/data>/g)].flatMap(([, block]) => {
    const sky = number(block, "sky") ?? "", day = Number(number(block, "day")), hour = Number(number(block, "hour"));
    if (!Object.hasOwn(labels, sky) || !Number.isInteger(day) || day < 0 || day > 2 ||
        !Number.isInteger(hour) || hour < 1 || hour > 24) return [];
    const at = midnight + (day * 24 + hour) * HOUR_MS;
    if (at < issuedAt || at < now - HOUR_MS || at > now + 4 * HOUR_MS) return [];
    return [{ at, sky: labels[sky] }];
  }).sort((a, b) => Math.abs(a.at - now) - Math.abs(b.at - now) || b.at - a.at);
  const nearest = candidates[0];
  if (!nearest) throw new Error("NO_CURRENT_PUBLIC_SKY");
  return { sky: nearest.sky, skyForecastAt: new Date(nearest.at).toISOString(), skySource: "kma-public", skyIssuedAt: new Date(issuedAt).toISOString() };
}

export async function fetchSkyWeather(key: string, now = Date.now(), fetcher = fetch, location: WeatherLocation = DEFAULT_WEATHER_LOCATION): Promise<SkyForecast> {
  try { return await fetchUltraSky(key, now, fetcher, location); }
  catch {
    // Public, unauthenticated KMA grid forecasts are a display-only fallback.
    const url = new URL("https://www.kma.go.kr/wid/queryDFS.jsp");
    url.search = new URLSearchParams({ gridx: String(location.nx), gridy: String(location.ny) }).toString();
    const response = await fetcher(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("KMA_PUBLIC_SKY_UNAVAILABLE");
    return parsePublicSkyForecast(await response.text(), now, location);
  }
}
