"use client";
import { useCallback, useEffect, useState } from "react";
import { dayPlaybackPosition, type DayTimeline } from "@/lib/day-protocol";
import { useServerClock } from "./use-server-clock";
import HlsVideo from "./hls-video";
import HourlyVideo from "./hourly-video";

export default function DayVideo({ schedule, enabled, onReady, onError }: {
  schedule: (string | null)[]; enabled: boolean; onReady?: () => void; onError?: () => void;
}) {
  return schedule.every(Boolean) ? <ContinuousDayVideo schedule={schedule} enabled={enabled} onReady={onReady} onError={onError} />
    : <HourlyVideo schedule={schedule} enabled={enabled} label="현재 시각에 맞춰 재생되는 24시간 영상" onReady={onReady} onError={onError} />;
}

function ContinuousDayVideo({ schedule, enabled, onReady, onError }: {
  schedule: (string | null)[]; enabled: boolean; onReady?: () => void; onError?: () => void;
}) {
  const revision = schedule.join("."), src = `/api/day-playlist?revision=${encodeURIComponent(revision)}`;
  const [timeline, setTimeline] = useState<DayTimeline | null>(null);
  const { synced, now } = useServerClock();
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`${src}&format=json`, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error("Playlist unavailable");
      return response.json() as Promise<DayTimeline>;
    }).then(value => { if (!controller.signal.aborted) setTimeline(value); }).catch(() => {});
    return () => controller.abort();
  }, [src]);
  const position = useCallback(() => timeline ? dayPlaybackPosition(now(), timeline) : 0, [timeline, now]);
  const ready = timeline?.revision === revision && synced;
  return <HlsVideo src={src} enabled={enabled && ready} getPosition={position} label="현재 시각에 맞춰 재생되는 24시간 영상" onReady={onReady} onError={onError} />;
}
