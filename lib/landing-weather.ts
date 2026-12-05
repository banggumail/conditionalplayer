import { describeWeather, isCurrentWeather, type WeatherState } from "./seoul-weather.ts";
import { landingCity } from "./landing-city.ts";

export function landingWeatherText(weather: WeatherState | null, now = Date.now()): string | null {
  if (!isCurrentWeather(weather, now)) return null;
  const label = describeWeather(weather, now);
  const location = landingCity(weather.location).korean;
  if (label === "비") return `지금 ${location}에는 비가 내립니다.`;
  if (label === "눈") return `지금 ${location}에는 눈이 내립니다.`;
  if (label === "비/눈") return `지금 ${location}에는 비와 눈이 함께 내립니다.`;
  if (!label) return null;
  const last = location.codePointAt(location.length - 1)!;
  const hasFinal = last >= 0xac00 && last <= 0xd7a3 ? (last - 0xac00) % 28 !== 0 : /[013678]$/.test(location);
  const topic = hasFinal ? "은" : "는";
  const descriptions: Record<string, string> = { "맑음": "맑습니다", "구름 많음": "구름이 많습니다", "흐림": "흐립니다" };
  const description = descriptions[label];
  return description ? `지금 ${location}${topic} ${description}.` : null;
}

export function landingWeatherMessage(weather: WeatherState | null, loading: boolean): string {
  const now = Date.now();
  const korean = landingWeatherText(weather, now);
  if (korean && weather) {
    const descriptions: Record<string, string> = {
      "비": "It is raining", "눈": "It is snowing", "비/눈": "It is raining and snowing",
      "맑음": "It is clear", "구름 많음": "It is mostly cloudy", "흐림": "It is overcast",
    };
    const english = descriptions[describeWeather(weather, now)!];
    return `${korean}\n${english} in ${landingCity(weather.location).english} now.`;
  }
  return loading ? "날씨 정보를 불러오는 중입니다.\nLoading weather information."
    : "날씨 정보를 불러올 수 없습니다.\nWeather information is unavailable.";
}
