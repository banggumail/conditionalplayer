"use client";

import type { ReactNode } from "react";
import { koreanDaySeconds } from "@/lib/day-protocol";
import { useCurrentKoreanHour } from "./use-server-clock";
import HlsVideo from "./hls-video";

export default function HourlyVideo({ schedule, enabled, label, onReady, onError, empty = null }: {
  schedule: (string | null)[]; enabled: boolean; label: string; empty?: ReactNode;
  onReady?: () => void; onError?: () => void;
}) {
  const { hour, synced, now } = useCurrentKoreanHour();
  const id = hour === null ? null : schedule[hour];
  return id ? <HlsVideo key={id} src={`/api/hls/${id}/index.m3u8`} enabled={enabled && synced}
    getPosition={() => koreanDaySeconds(now()) % 3600} label={label} onReady={onReady} onError={onError} /> : empty;
}
