"use client";

import { useEffect, useRef, useState } from "react";
import { useVideoPlayback } from "./audience-playback";

export default function NormalVideo({ src, label, loop = true, onReady, onError }: {
  src: string; label: string; loop?: boolean; onReady?: () => void; onError?: () => void;
}) {
  const { video: ref, session } = useVideoPlayback();
  const localCompleted = useRef(new Map<string, number>());
  const completed = session?.completedNormal ?? localCompleted;
  const looping = useRef(loop);
  const callbacks = useRef({ onReady, onError });
  useEffect(() => { callbacks.current = { onReady, onError }; }, [onReady, onError]);
  useEffect(() => {
    looping.current = loop;
    if (ref.current) ref.current.loop = loop;
  }, [loop, ref]);
  const [playingSource, setPlayingSource] = useState<string | null>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let disposed = false;
    const finish = () => {
      if (!completed.current.has(src)) completed.current.set(src, Number.isFinite(video.duration) ? video.duration : video.currentTime);
      video.dataset.held = "true";
      setPlayingSource(null);
    };
    const restoreFrame = () => {
      const position = completed.current.get(src);
      if (position === undefined) return;
      if (video.readyState && Number.isFinite(video.duration)) video.currentTime = Math.min(position, video.duration);
      video.dataset.held = "true";
    };
    const play = async () => {
      if (disposed) return;
      const reachedEnd = !looping.current && (video.ended ||
        (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime >= video.duration));
      if (completed.current.has(src) || reachedEnd) { finish(); return; }
      if (document.hidden || (session && !session.allowed.current)) return;
      try { await video.play(); } catch (error) { if (!disposed) session?.blocked(error); }
    };
    const visibility = () => { if (document.hidden) video.pause(); else void play(); };
    const ready = () => { callbacks.current.onReady?.(); restoreFrame(); };
    const played = () => {
      if (completed.current.has(src)) { video.pause(); restoreFrame(); return; }
      video.dataset.held = "false"; setPlayingSource(src);
    };
    const paused = () => { setPlayingSource(null); void play(); };
    const ended = () => { if (!looping.current || completed.current.has(src)) finish(); };
    const failed = () => { video.dataset.held = "false"; setPlayingSource(null); callbacks.current.onError?.(); };
    video.dataset.held = "false";
    video.loop = looping.current;
    video.src = src;
    video.load();
    if (session) session.start.current = play;
    video.addEventListener("loadedmetadata", ready);
    video.addEventListener("playing", played);
    video.addEventListener("pause", paused);
    video.addEventListener("ended", ended);
    video.addEventListener("error", failed);
    video.addEventListener("canplay", play);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pointerdown", play); window.addEventListener("keydown", play); window.addEventListener("online", play);
    void play();
    return () => {
      disposed = true;
      if (session?.start.current === play) session.start.current = null;
      video.removeEventListener("loadedmetadata", ready); video.removeEventListener("playing", played);
      video.removeEventListener("pause", paused); video.removeEventListener("ended", ended); video.removeEventListener("error", failed);
      video.pause(); video.removeEventListener("canplay", play);
      video.removeAttribute("src"); video.load(); video.dataset.held = "false";
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pointerdown", play); window.removeEventListener("keydown", play); window.removeEventListener("online", play);
    };
  }, [src, ref, session, completed]);
  if (session) return null;
  return <video ref={ref} muted loop={loop} playsInline preload="metadata" controls={false} tabIndex={-1} disablePictureInPicture disableRemotePlayback
    data-playing={playingSource === src} aria-label={label} />;
}
