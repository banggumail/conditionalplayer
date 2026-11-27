"use client";

import { useEffect, useState } from "react";
import { isCurrentWeather, matchesWeatherLocation, type WeatherState } from "@/lib/seoul-weather";
import type { SiteSettings } from "@/lib/site-settings";

export function usePlaybackWeather({ location, enabled, initialWeather = null, pollMs = 300_000, revision = 0 }: {
  location: SiteSettings["location"]; enabled: boolean; initialWeather?: WeatherState | null; pollMs?: number; revision?: number;
}) {
  const [weather, setWeather] = useState<WeatherState | null>(initialWeather);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    if (!enabled) return;
    let disposed = false, controller: AbortController | undefined, poll: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (disposed || document.hidden) return;
      controller?.abort();
      const request = new AbortController(); controller = request;
      setStatus("loading");
      try {
        const response = await fetch("/api/weather", { cache: "no-store", signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]) });
        if (!response.ok) throw new Error("Weather unavailable");
        const value: unknown = await response.json();
        if (disposed || document.hidden || request !== controller || request.signal.aborted) return;
        if (!isCurrentWeather(value) || !matchesWeatherLocation(value, location)) throw new Error("Invalid weather");
        setWeather(value); setStatus("ready");
      } catch {
        if (disposed || request !== controller || request.signal.aborted) return;
        setWeather(null); setStatus("error");
      } finally {
        if (!disposed && !document.hidden && request === controller) { clearTimeout(poll); poll = setTimeout(refresh, pollMs); }
      }
    };
    const visibility = () => {
      clearTimeout(poll); controller?.abort(); setWeather(null);
      if (!document.hidden) void refresh();
    };
    const offline = () => { clearTimeout(poll); controller?.abort(); setWeather(null); setStatus("error"); };
    void refresh();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", visibility); window.addEventListener("offline", offline);
    return () => {
      disposed = true; controller?.abort(); clearTimeout(poll);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", visibility); window.removeEventListener("offline", offline);
    };
  }, [location, enabled, pollMs, revision]);
  useEffect(() => {
    if (!weather) return;
    const timer = setTimeout(() => { setWeather(null); setStatus("error"); }, Math.max(0, Date.parse(weather.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [weather]);
  return { weather: enabled && isCurrentWeather(weather) && matchesWeatherLocation(weather, location) ? weather : null, status };
}
