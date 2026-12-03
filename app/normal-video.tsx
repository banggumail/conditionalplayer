"use client";

import { useEffect, useRef, useState } from "react";
import { useVideoPlayback } from "./audience-playback";

export default function NormalVideo({ src, label, onReady, onError }: {
  src: string; label: string; onReady?: () => void; onError?: () => void;
}) {
  const { video: ref, session } = useVideoPlayback();
  const callbacks = useRef({ onReady, onError });
  useEffect(() => { callbacks.current = { onReady, onError }; }, [onReady, onError]);
  const [playingSource, setPlayingSource] = useState<string | null>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let disposed = false;
    const play = async () => {
      if (disposed || document.hidden || (session && !session.allowed.current)) return;
      try { await video.play(); } catch (error) { if (!disposed) session?.blocked(error); }
    };
    const visibility = () => { if (document.hidden) video.pause(); else void play(); };
    const ready = () => callbacks.current.onReady?.();
    const played = () => setPlayingSource(src);
    const paused = () => { setPlayingSource(null); void play(); };
    const failed = () => { setPlayingSource(null); callbacks.current.onError?.(); };
    video.loop = true;
    video.src = src;
    video.load();
    if (session) session.start.current = play;
    video.addEventListener("loadedmetadata", ready);
    video.addEventListener("playing", played);
    video.addEventListener("pause", paused);
    video.addEventListener("error", failed);
    video.addEventListener("canplay", play);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pointerdown", play); window.addEventListener("keydown", play); window.addEventListener("online", play);
    void play();
    return () => {
      disposed = true;
      if (session?.start.current === play) session.start.current = null;
      video.removeEventListener("loadedmetadata", ready); video.removeEventListener("playing", played);
      video.removeEventListener("pause", paused); video.removeEventListener("error", failed);
      video.pause(); video.removeEventListener("canplay", play);
      video.removeAttribute("src"); video.load();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pointerdown", play); window.removeEventListener("keydown", play); window.removeEventListener("online", play);
    };
  }, [src, ref, session]);
  if (session) return null;
  return <video ref={ref} muted loop playsInline preload="metadata" controls={false} tabIndex={-1} disablePictureInPicture disableRemotePlayback
    data-playing={playingSource === src} aria-label={label} />;
}
