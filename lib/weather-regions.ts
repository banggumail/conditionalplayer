import { createWeatherLocation, type RegionLevel, type RegionOption, type WeatherLocation } from "./weather-location.ts";

const cached = new Map<string, { regions: RegionOption[]; until: number }>();

export async function fetchRegionOptions(level: RegionLevel, provinceCode = "", cityCode = "", fetcher = fetch): Promise<RegionOption[]> {
  const url = new URL("https://www.weather.go.kr/w/rest/zone/dong.do");
  url.search = new URLSearchParams({ type: { province: "WIDE", city: "CITY", district: "DONG" }[level], wideCode: provinceCode, cityCode }).toString();
  const response = await fetcher(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("LOCATIONS_UNAVAILABLE");
  const data: unknown = await response.json();
  if (!Array.isArray(data)) throw new Error("INVALID_LOCATIONS");
  return data.map(row => {
    const nx = Number(row?.x), ny = Number(row?.y);
    if (!/^\d{10}$/.test(row?.code ?? "") || typeof row?.name !== "string" || !row.name.trim() || row.name.length > 80 ||
        !Number.isInteger(nx) || nx < 1 || nx > 149 || !Number.isInteger(ny) || ny < 1 || ny > 253) throw new Error("INVALID_LOCATIONS");
    return { code: String(row.code), name: row.name.trim(), nx, ny };
  });
}

export async function getRegionOptions(level: RegionLevel, provinceCode = "", cityCode = ""): Promise<RegionOption[]> {
  const key = `${level}:${provinceCode}:${cityCode}`;
  const existing = cached.get(key);
  if (existing && Date.now() < existing.until) return existing.regions;
  const regions = await fetchRegionOptions(level, provinceCode, cityCode);
  if (cached.size >= 512) cached.delete(cached.keys().next().value!);
  cached.set(key, { regions, until: Date.now() + 24 * 60 * 60_000 });
  return regions;
}

export async function resolveWeatherLocation(location: WeatherLocation, load = getRegionOptions): Promise<WeatherLocation> {
  const province = (await load("province")).find(region => region.code === location.province.code);
  if (!province) throw new Error("INVALID_LOCATION");
  const city = location.city ? (await load("city", province.code)).find(region => region.code === location.city!.code) : null;
  if (location.city && !city) throw new Error("INVALID_LOCATION");
  const district = location.district && city
    ? (await load("district", province.code, city.code)).find(region => region.code === location.district!.code) : null;
  if (location.district && !district) throw new Error("INVALID_LOCATION");
  const resolved = createWeatherLocation(province, city ?? null, district ?? null);
  if (resolved.code !== location.code || resolved.nx !== location.nx || resolved.ny !== location.ny || resolved.name !== location.name) throw new Error("INVALID_LOCATION");
  return resolved;
}
