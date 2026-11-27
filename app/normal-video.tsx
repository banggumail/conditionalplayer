"use client";

import { useEffect, useRef, useState } from "react";

export default function NormalVideo({ src, label, onReady, onError }: {
  src: string; label: string; onReady?: () => void; onError?: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playingSource, setPlayingSource] = useState<string | null>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let disposed = false;
    const play = async () => {
      if (disposed || document.hidden) return;
      try { await video.play(); } catch { /* Browser-blocked autoplay retries on input or canplay. */ }
    };
    const visibility = () => { if (document.hidden) video.pause(); else void play(); };
    video.addEventListener("canplay", play);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pointerdown", play); window.addEventListener("keydown", play); window.addEventListener("online", play);
    void play();
    return () => {
      disposed = true; video.pause(); video.removeEventListener("canplay", play);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pointerdown", play); window.removeEventListener("keydown", play); window.removeEventListener("online", play);
    };
  }, [src]);
  return <video ref={ref} src={src} muted loop playsInline preload="metadata" controls={false} disablePictureInPicture disableRemotePlayback
    data-playing={playingSource === src} aria-label={label} onLoadedMetadata={onReady}
    onPlaying={() => setPlayingSource(src)} onPause={() => setPlayingSource(null)} onError={() => { setPlayingSource(null); onError?.(); }} />;
}
