"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { koreanDaySeconds } from "@/lib/day-protocol";

export function useServerClock() {
  const anchor = useRef<{ server: number; local: number } | null>(null);
  const [synced, setSynced] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const sync = async () => {
      if (document.hidden) return;
      const start = performance.now();
      try {
        const response = await fetch("/api/clock", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
        const body = await response.json() as { now: number };
        if (!response.ok || !Number.isFinite(body.now) || controller.signal.aborted) return;
        const end = performance.now();
        anchor.current = { server: body.now + (end - start) / 2, local: end }; setSynced(true);
      } catch { /* Keep the monotonic anchor during temporary network loss. */ }
    };
    void sync(); const timer = setInterval(sync, 30_000);
    document.addEventListener("visibilitychange", sync);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", sync); };
  }, []);
  const now = useCallback(() => anchor.current ? anchor.current.server + performance.now() - anchor.current.local : NaN, []);
  return { synced, now };
}

export function useCurrentKoreanHour() {
  const { synced, now } = useServerClock();
  const [hour, setHour] = useState<number | null>(null);
  useEffect(() => {
    if (!synced) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (document.hidden) return;
      const seconds = koreanDaySeconds(now());
      setHour(Math.floor(seconds / 3600));
      timer = setTimeout(tick, Math.max(25, Math.min(1000, (3600 - seconds % 3600) * 1000)));
    };
    const visibility = () => { clearTimeout(timer); tick(); };
    timer = setTimeout(tick, 0);
    document.addEventListener("visibilitychange", visibility);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); };
  }, [synced, now]);
  return { hour, synced, now };
}
