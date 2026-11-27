import { fetchSeoulWeather, type WeatherState } from "./seoul-weather.ts";
import { fetchSkyWeather } from "./sky-weather.ts";
import { DEFAULT_WEATHER_LOCATION, type WeatherLocation } from "./weather-location.ts";
import { createHash } from "node:crypto";
import { getWeatherServiceKey } from "./weather-api-settings.ts";

const cached = new Map<string, { value: WeatherState; until: number }>();

export async function getCurrentWeather(location: WeatherLocation = DEFAULT_WEATHER_LOCATION): Promise<WeatherState> {
  const serviceKey = getWeatherServiceKey();
  if (!serviceKey) throw new Error("weather_not_configured");
  const now = Date.now();
  const key = `${createHash("sha256").update(serviceKey).digest("hex")}:${location.code}:${location.nx}:${location.ny}:${location.name}`;
  const existing = cached.get(key);
  if (existing && now < existing.until) return existing.value;
  try {
    const [observation, sky] = await Promise.allSettled([
      fetchSeoulWeather(serviceKey, now, fetch, location), fetchSkyWeather(serviceKey, now, fetch, location),
    ]);
    if (observation.status === "rejected") throw observation.reason;
    // Sky is display-only. Missing forecasts must not invalidate the observed playback conditions.
    const value = { ...observation.value, ...(sky.status === "fulfilled" ? sky.value : {}) };
    if (cached.size >= 32) cached.delete(cached.keys().next().value!);
    cached.set(key, { value, until: Math.min(Date.now() + (sky.status === "fulfilled" ? 5 : 1) * 60_000, Date.parse(value.expiresAt)) });
    return value;
  } catch {
    cached.delete(key);
    throw new Error("weather_unavailable");
  }
}
