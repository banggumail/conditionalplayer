"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULT_SITE_TITLE, playbackSource, type SiteSettings } from "@/lib/site-settings.ts";
import Image from "next/image";
import { faviconUrl } from "@/lib/favicon-protocol";
import AudiencePlayback from "../audience-playback";
import DayPreview from "./day-preview";
import NormalVideo from "../normal-video";
import type { WeatherState } from "@/lib/seoul-weather";

const subscribeToAddress = () => () => {};

export default function BrowserPreview({ settings, weather, onVideoError, onVideoReady }: {
  settings: SiteSettings; weather: WeatherState | null; onVideoError: () => void; onVideoReady: () => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const address = useSyncExternalStore(subscribeToAddress, () => `${window.location.host}/`, () => "메인 페이지");
  const [reloadKey, setReloadKey] = useState(0);
  const [muted, setMuted] = useState(true);
  const refresh = () => setReloadKey(current => current + 1);
  function toggleSound() {
    const next = !muted;
    const video = frame.current?.querySelector("video");
    if (video) {
      video.muted = next;
      video.volume = 1;
      // Request audible playback directly from this button's user gesture.
      if (!next && video.dataset.playing === "true") {
        void video.play().catch(() => { video.muted = true; setMuted(true); });
      }
    }
    setMuted(next);
  }
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / 1920));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const background = /^#[0-9a-f]{6}$/i.test(settings.backgroundColor) ? settings.backgroundColor : "#ffffff";
  const source = playbackSource(settings, weather);
  const rgb = background.match(/[a-f0-9]{2}/gi)!.map(value => parseInt(value, 16));
  const darkBackground = (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 < 145;

  return <div className="browser-preview-container">
    <div className="preview-controls" role="group" aria-label="Preview controls">
      <button type="button" onClick={refresh} aria-label="Refresh preview">Refresh</button>
      <button type="button" onClick={toggleSound} aria-label="Preview sound" aria-pressed={!muted}
        title={muted ? "소리 켜기" : "소리 끄기"}>{muted ? "Sound On" : "Sound Off"}</button>
    </div>
    <div ref={frame} className="browser-preview-frame" aria-label="1920 × 1080 데스크톱 화면 미리보기">
    <div className="browser-preview" style={{ transform: `scale(${scale})` }}>
    <div className="browser-tab-strip">
      <div className="browser-window-controls" aria-hidden="true"><i /><i /><i /></div>
      <div className="browser-tab">
        {settings.favicon ? <Image className="browser-tab-icon" unoptimized src={faviconUrl(settings.favicon, 16)} width={16} height={16} alt="" />
          : <span className="browser-tab-icon" aria-hidden="true" />}
        <span className="browser-tab-text">{settings.title.trim() || DEFAULT_SITE_TITLE}</span>
        <span className="browser-tab-close" aria-hidden="true">×</span>
      </div>
      <span className="browser-new-tab" aria-hidden="true">＋</span>
    </div>
    <div className="browser-toolbar">
      <svg className="browser-navigation" viewBox="0 0 40 18" fill="none" aria-hidden="true"><path d="M10 4 5 9l5 5M5 9h10M29 4l5 5-5 5M34 9H24" stroke="currentColor" strokeWidth="1.5" /></svg>
      <button type="button" className="browser-reload" aria-label="Reload preview" onClick={refresh}>
        <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M14 7a5.5 5.5 0 1 0 .25 3M14 3v4h-4" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>
      <div className="browser-address">
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 5h12M2 11h12" stroke="currentColor" /><circle cx="5" cy="5" r="2" fill="currentColor" /><circle cx="11" cy="11" r="2" fill="currentColor" /></svg>
        <span>{address}</span>
      </div>
      <span className="browser-menu" aria-hidden="true">⋮</span>
    </div>
    <div className="browser-page-preview" data-playback-source={source ?? "background"} style={{ backgroundColor: background, color: darkBackground ? "#f5f5f5" : "#171717" }}>
      <AudiencePlayback key={`${reloadKey}:${JSON.stringify(settings.entryTexts)}`} texts={settings.entryTexts} muted={muted} muteBeforeInteraction={false}>
      {source === "day" ? <DayPreview key={reloadKey} schedule={settings.daySchedule} onReady={onVideoReady} onError={onVideoError} />
        : source === "normal" && settings.video ? <NormalVideo key={`${settings.video.url}-${reloadKey}`} src={settings.video.url} loop={settings.normalVideoLoops[settings.video.url] ?? true}
          onError={onVideoError} onReady={onVideoReady} label="선택된 Normal 영상 미리보기" />
        : <span className="browser-empty-video" aria-label={source === "normal" ? "Normal 영상을 선택해주세요." : "조건에 따라 배경을 표시합니다."} />}
      </AudiencePlayback>
    </div>
    </div>
    </div>
  </div>;
}
