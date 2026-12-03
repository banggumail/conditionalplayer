"use client";

import { useEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import { useVideoPlayback } from "./audience-playback";

export default function HlsVideo({ src, enabled, getPosition, loop = false, label, onReady, onError }: {
  src: string; enabled: boolean; getPosition?: () => number; loop?: boolean; label: string;
  onReady?: () => void; onError?: () => void;
}) {
  const { video: ref, session } = useVideoPlayback();
  const [playingSource, setPlayingSource] = useState<string | null>(null);
  const callbacks = useRef({ getPosition, onReady, onError });
  useEffect(() => { callbacks.current = { getPosition, onReady, onError }; }, [getPosition, onReady, onError]);

  useEffect(() => {
    const video = ref.current;
    if (!video || !enabled) return;
    let disposed = false, hls: Hls | undefined, retryTimer: ReturnType<typeof setTimeout> | undefined, networkRetries = 0, mediaRetries = 0;
    const target = () => Math.max(0, callbacks.current.getPosition?.() ?? 0);
    const seek = () => {
      if (!video.readyState || !callbacks.current.getPosition) return;
      const position = Math.min(target(), Number.isFinite(video.duration) ? Math.max(0, video.duration - .05) : target());
      if (Math.abs(video.currentTime - position) > 1) video.currentTime = position;
    };
    const play = async () => {
      if (disposed || document.hidden || (session && !session.allowed.current)) return;
      seek();
      try { await video.play(); } catch (error) { if (!disposed) session?.blocked(error); }
    };
    const ready = () => { callbacks.current.onReady?.(); seek(); void play(); };
    const failed = () => { setPlayingSource(null); callbacks.current.onError?.(); };
    const played = () => { if (!disposed) { networkRetries = 0; setPlayingSource(src); } };
    const paused = () => { if (!disposed) { setPlayingSource(null); void play(); } };
    const stalled = () => { if (!disposed) seek(); };
    const ended = () => {
      if (!callbacks.current.getPosition) return;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { seek(); void play(); }, 150);
    };
    const visibility = () => {
      if (document.hidden) { video.pause(); hls?.stopLoad(); }
      else { hls?.startLoad(target()); void play(); }
    };
    video.loop = loop;
    if (session) session.start.current = play;
    video.addEventListener("loadedmetadata", ready);
    video.addEventListener("canplay", ready);
    video.addEventListener("playing", played);
    video.addEventListener("pause", paused);
    video.addEventListener("ended", ended);
    video.addEventListener("error", failed);
    video.addEventListener("stalled", stalled);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pointerdown", play);
    window.addEventListener("online", visibility);
    const syncTimer = setInterval(() => { if (!document.hidden) { seek(); if (video.paused) void play(); } }, 5000);

    void (async () => {
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = src; video.load();
      } else {
        const { default: HlsClass } = await import("hls.js");
        if (disposed) return;
        if (!HlsClass.isSupported()) { failed(); return; }
        hls = new HlsClass({ startPosition: target(), maxBufferLength: 24, maxMaxBufferLength: 48, backBufferLength: 12 });
        hls.on(HlsClass.Events.ERROR, (_event, data) => {
          if (!data.fatal || disposed) return;
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR && networkRetries++ < 3) {
            clearTimeout(retryTimer); retryTimer = setTimeout(() => hls?.startLoad(target()), 1000);
          } else if (data.type === HlsClass.ErrorTypes.MEDIA_ERROR && mediaRetries++ < 1) hls?.recoverMediaError();
          else failed();
        });
        hls.loadSource(src); hls.attachMedia(video);
      }
    })().catch(() => { if (!disposed) failed(); });

    return () => {
      disposed = true; clearInterval(syncTimer); clearTimeout(retryTimer);
      if (session?.start.current === play) session.start.current = null;
      video.removeEventListener("loadedmetadata", ready); video.removeEventListener("canplay", ready);
      video.removeEventListener("playing", played); video.removeEventListener("pause", paused);
      video.removeEventListener("ended", ended); video.removeEventListener("error", failed);
      video.removeEventListener("stalled", stalled);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pointerdown", play); window.removeEventListener("online", visibility);
      video.pause(); hls?.destroy(); video.removeAttribute("src"); video.load();
    };
  }, [src, enabled, loop, ref, session]);

  if (session) return null;
  return <video ref={ref} muted loop={loop} playsInline preload="metadata" controls={false} tabIndex={-1} disablePictureInPicture disableRemotePlayback
    data-playing={enabled && playingSource === src} aria-label={label} />;
}
