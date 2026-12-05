"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { type WeatherState } from "@/lib/seoul-weather.ts";
import { playbackSource, selectedNormalVideo, settingsSchema, type SettingsSnapshot } from "@/lib/site-settings.ts";
import { useFavicon } from "./use-favicon";
import AudiencePlayback from "./audience-playback";
import DayVideo from "./day-video";
import NormalVideo from "./normal-video";
import { usePlaybackWeather } from "./use-playback-weather";
import { landingWeatherMessage } from "@/lib/landing-weather";

const SETTINGS_POLL_MS = 10_000;

export default function SnowVideo({ initialSnapshot, initialWeather }: {
  initialSnapshot: SettingsSnapshot; initialWeather: WeatherState | null;
}) {
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const settings = snapshot.settings;
  useFavicon(settings.favicon);
  const { weather: conditions, status: weatherStatus } = usePlaybackWeather({ location: settings.location,
    enabled: settings.landingPageEnabled || (settings.weatherEnabled && (settings.playbackSources.normal || settings.playbackSources.day)) ||
      (settings.playbackSources.normal && Object.values(settings.normalVideoConditions).some(condition => condition.matchMode !== "always")), initialWeather });
  const source = playbackSource(settings, conditions);
  const normalVideo = selectedNormalVideo(settings, conditions);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const sourceKey = source === "normal" ? `normal:${normalVideo?.url ?? ""}` : source === "day" ? `day:${settings.daySchedule.join(".")}` : "background";
  const message = mediaError === sourceKey ? "영상을 불러올 수 없습니다. 잠시 후 다시 시도해주세요."
    : source === "normal" ? normalVideo ? "선택된 Normal 영상을 재생합니다." : "선택된 영상이 없거나 영상별 조건을 충족하지 않아 배경을 표시합니다."
    : source === "day" ? "현재 시간대의 24/7 영상을 재생합니다. 해당 시간대에 영상이 없으면 배경을 표시합니다." : "재생 조건에 따라 배경을 표시합니다.";
  const temperatureStatus = !settings.playbackSources.normal && !settings.playbackSources.day ? "재생 대상이 선택되지 않았습니다." : !settings.weatherEnabled ? "날씨 조건을 적용하지 않습니다."
    : weatherStatus === "loading" ? "기온을 확인하고 있습니다." : "기온을 불러올 수 없습니다.";

  useEffect(() => { document.title = settings.title; }, [settings.title]);

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function refreshSettings() {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
        if (!response.ok) return;
        const result = await response.json() as SettingsSnapshot;
        const parsed = settingsSchema.safeParse(result.settings);
        if (parsed.success && Number.isSafeInteger(result.version) && !controller.signal.aborted) {
          setSnapshot(current => current.version === result.version ? current : { ...result, settings: parsed.data });
        }
      } catch { /* Keep the last saved settings when an update cannot be fetched. */ }
      finally { inFlight = false; }
    }
    const timer = setInterval(refreshSettings, SETTINGS_POLL_MS);
    document.addEventListener("visibilitychange", refreshSettings);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", refreshSettings); };
  }, []);

  const rgb = settings.backgroundColor.match(/[a-f0-9]{2}/gi)?.map(value => parseInt(value, 16)) ?? [255, 255, 255];
  const darkBackground = (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 < 145;
  const theme = {
    backgroundColor: settings.backgroundColor, color: darkBackground ? "#f5f5f5" : "#171717",
    "--screen-muted": darkBackground ? "#d1d5db" : "#666666",
  } as CSSProperties;

  return (
    <main className="screen" style={theme} aria-label="날씨에 따라 재생되는 영상" data-playback-source={source ?? "background"} onContextMenu={event => event.preventDefault()}>
      <header className="sr-only" aria-live="polite">
        <p className="address">{settings.location.name}</p>
        <p className="temperature">현재 기온 {typeof conditions?.temperatureC === "number"
          ? <strong>{conditions.temperatureC.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}°C</strong>
          : <span className="temperature-status">{temperatureStatus}</span>}</p>
        {conditions && <p className="observation-time">기상청 · {new Intl.DateTimeFormat("ko-KR", {
          timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
        }).format(new Date(conditions.observedAt))} 관측</p>}
      </header>
      <AudiencePlayback texts={settings.entryTexts} landingFontSize={settings.landingFontSize}
        landingText={settings.landingPageEnabled ? landingWeatherMessage(conditions, weatherStatus === "loading") : undefined}>
      {source === "normal" ? normalVideo && <NormalVideo key={normalVideo.url} src={normalVideo.url} loop={settings.normalVideoLoops[normalVideo.url] ?? true}
        label="선택된 Normal 영상" onReady={() => setMediaError(null)} onError={() => setMediaError(sourceKey)} />
        : source === "day" && <DayVideo schedule={settings.daySchedule} enabled onReady={() => setMediaError(null)} onError={() => setMediaError(sourceKey)} />}
      </AudiencePlayback>
      <p className="sr-only" role="status" aria-live="polite">{message}</p>
      <footer className="sr-only">날씨 자료: <a href="https://www.data.go.kr/data/15084084/openapi.do">기상청 초단기실황</a>.
        주소 주변 지역의 대표 관측값입니다.</footer>
    </main>
  );
}
