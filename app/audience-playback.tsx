"use client";

import { createContext, useEffect, useCallback, useContext, useMemo, useRef, useState, type ReactNode, type RefObject, type CSSProperties } from "react";
import type { EntryText } from "@/lib/site-settings.ts";

const PlaybackContext = createContext<{
  video: RefObject<HTMLVideoElement | null>;
  allowed: RefObject<boolean>;
  start: RefObject<(() => void) | null>;
  completedNormal: RefObject<Map<string, number>>;
  blocked: (error: unknown) => void;
} | null>(null);

// Public playback keeps one media element across Normal/24/7 and hourly changes.
// Safari associates the viewer's sound permission with that element.
export function useVideoPlayback() {
  const session = useContext(PlaybackContext);
  const localVideo = useRef<HTMLVideoElement>(null);
  return { session, video: session?.video ?? localVideo };
}

function AudienceEntry({ texts, retry, onStart }: { texts: EntryText[]; retry: boolean; onStart: () => void }) {
  const [index, setIndex] = useState(() => retry ? Math.max(0, texts.length - 1) : 0);
  if (!texts.length) return <button type="button" className="audience-entry-surface"
    aria-label="화면을 클릭하거나 터치하여 소리 켜기" onClick={onStart} />;
  const text = texts[index];
  return <div className="audience-entry">
    <button type="button" className="audience-entry-text" style={{ fontSize: text.fontSize, "--entry-text-font-size": `${text.fontSize}px` } as CSSProperties}
      onClick={() => { if (index < texts.length - 1) setIndex(index + 1); else onStart(); }}>
      {text.content}
    </button>
  </div>;
}

export default function AudiencePlayback({ texts, children, muted = false, muteBeforeInteraction = true }: {
  texts: EntryText[]; children: ReactNode; muted?: boolean; muteBeforeInteraction?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const allowed = useRef(texts.length === 0);
  const previousCount = useRef(texts.length);
  const start = useRef<(() => void) | null>(null);
  const completedNormal = useRef(new Map<string, number>());
  const [playing, setPlaying] = useState(false);
  const [retry, setRetry] = useState(false);
  const blocked = useCallback((error: unknown) => {
    if (error && typeof error === "object" && "name" in error && error.name === "NotAllowedError" && allowed.current) {
      allowed.current = false;
      video.current?.pause();
      setRetry(true);
      setPlaying(false);
    }
  }, []);
  const session = useMemo(() => ({ video, allowed, start, blocked, completedNormal }), [blocked]);

  useEffect(() => {
    if (previousCount.current === texts.length) return;
    previousCount.current = texts.length;
    if (playing) return;
    allowed.current = texts.length === 0;
    if (texts.length) video.current?.pause();
    else {
      if (video.current) video.current.muted = muteBeforeInteraction || muted;
      start.current?.();
    }
  }, [texts.length, playing, muted, muteBeforeInteraction]);

  function enter() {
    allowed.current = true;
    if (video.current) { video.current.muted = muted; video.current.volume = 1; }
    // Invoke play in this click handler, before yielding the user activation.
    start.current?.();
    setPlaying(true);
  }

  return <PlaybackContext.Provider value={session}>
    <video ref={video} muted={muted || (muteBeforeInteraction && !texts.length && !playing)} playsInline preload="auto" controls={false} tabIndex={-1}
      controlsList="nodownload nofullscreen noremoteplayback noplaybackrate" disablePictureInPicture disableRemotePlayback
      aria-label="관람 영상" data-playing="false" data-held="false"
      onPlaying={event => { event.currentTarget.dataset.playing = "true"; }}
      onPause={event => { event.currentTarget.dataset.playing = "false"; }}
      onEmptied={event => { event.currentTarget.dataset.playing = "false"; event.currentTarget.dataset.held = "false"; }}
      onError={event => { event.currentTarget.dataset.playing = "false"; event.currentTarget.dataset.held = "false"; }}
      onContextMenu={event => event.preventDefault()} />
    {children}
    {!playing && <AudienceEntry key={JSON.stringify(texts)} texts={texts} retry={retry} onStart={enter} />}
  </PlaybackContext.Provider>;
}
