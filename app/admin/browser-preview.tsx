"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DEFAULT_SITE_TITLE, playbackSource, selectedNormalVideo, type SiteSettings } from "@/lib/site-settings.ts";
import Image from "next/image";
import { faviconUrl } from "@/lib/favicon-protocol";
import AudiencePlayback from "../audience-playback";
import DayPreview from "./day-preview";
import NormalVideo from "../normal-video";
import type { WeatherState } from "@/lib/seoul-weather";
import { landingWeatherMessage } from "@/lib/landing-weather";

const subscribeToAddress = () => () => {};
// iPhone 14: 1170 × 2532 physical pixels at 3×, or 390 × 844 CSS pixels.
// https://support.apple.com/en-us/111850
const IPHONE_WIDTH = 390, IPHONE_HEIGHT = 844, DEVICE_BEZEL = 12;

function PreviewFrame({ width, height, label, frameClass, contentClass, children }: {
  width: number; height: number; label: string; frameClass: string; contentClass: string; children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setScale(Math.min(1, entry.contentRect.width / width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);
  return <div ref={frame} className={`preview-scaled-frame ${frameClass}`} aria-label={label} style={{ aspectRatio: `${width} / ${height}` }}>
    <div className={`preview-scaled-content ${contentClass}`} style={{ width, height, transform: `scale(${scale})` }}>{children}</div>
  </div>;
}

function SafariIcon({ name }: { name: "back" | "forward" | "share" | "bookmarks" | "tabs" | "reload" | "lock" }) {
  const paths = {
    back: "m14 4-8 8 8 8", forward: "m10 4 8 8-8 8",
    share: "M8 9H5v12h14V9h-3M12 16V2m-4 4 4-4 4 4",
    bookmarks: "M12 5C9 3 5 3 2 4v15c3-1 7-1 10 1 3-2 7-2 10-1V4c-3-1-7-1-10 1Zm0 0v15",
    tabs: "M8 2h14v14H8ZM2 8v14h14v-3",
    reload: "M20 10a8 8 0 1 0 0 5M20 3v7h-7",
    lock: "M6 10h12v11H6Zm3 0V6a3 3 0 0 1 6 0v4",
  };
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d={paths[name]} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function SafariPreview({ landscape, address, onRefresh, children }: {
  landscape: boolean; address: string; onRefresh: () => void; children: ReactNode;
}) {
  const width = landscape ? IPHONE_HEIGHT : IPHONE_WIDTH;
  const height = landscape ? IPHONE_WIDTH : IPHONE_HEIGHT;
  const orientation = landscape ? "가로" : "세로";
  const addressBar = <div className="safari-address-bar">
    <span className="safari-text-size" aria-hidden="true">aA</span>
    <span className="safari-url"><SafariIcon name="lock" /><span>{address}</span></span>
    <button type="button" className="safari-reload" aria-label={`Reload ${landscape ? "landscape" : "portrait"} preview`} onClick={onRefresh}><SafariIcon name="reload" /></button>
  </div>;
  return <figure className={`mobile-preview-item ${landscape ? "is-landscape" : "is-portrait"}`}>
    <figcaption>iPhone 14 · Safari · {orientation} <span>{width} × {height}</span></figcaption>
    <PreviewFrame width={width + DEVICE_BEZEL * 2} height={height + DEVICE_BEZEL * 2}
      label={`iPhone 14 Safari ${orientation} 화면 미리보기 (${width} × ${height})`} frameClass="mobile-preview-frame"
      contentClass={`safari-device ${landscape ? "safari-landscape" : "safari-portrait"}`}>
      <div className="safari-screen" data-screen-width={width} data-screen-height={height}>
        <div className="safari-notch" aria-hidden="true" />
        {landscape ? <div className="safari-top-toolbar">{addressBar}</div> : <div className="safari-status-bar" aria-hidden="true">
          <span>9:41</span><span className="safari-status-icons"><span>▮▮▮</span><svg viewBox="0 0 24 24" fill="none"><path d="M2 8a15 15 0 0 1 20 0M6 12a9 9 0 0 1 12 0M10 16a3 3 0 0 1 4 0" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" /></svg><span className="safari-battery" /></span>
        </div>}
        {children}
        {!landscape && <div className="safari-bottom-toolbar">
          {addressBar}
          <div className="safari-navigation" aria-hidden="true"><SafariIcon name="back" /><SafariIcon name="forward" /><SafariIcon name="share" /><SafariIcon name="bookmarks" /><SafariIcon name="tabs" /></div>
        </div>}
        <div className="safari-home-area" aria-hidden="true"><span /></div>
      </div>
    </PreviewFrame>
  </figure>;
}

export default function BrowserPreview({ settings, weather, onVideoError, onVideoReady }: {
  settings: SiteSettings; weather: WeatherState | null; onVideoError: () => void; onVideoReady: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const address = useSyncExternalStore(subscribeToAddress, () => `${window.location.host}/`, () => "메인 페이지");
  const [mode, setMode] = useState<"pc" | "mobile">("pc");
  const [reloadKey, setReloadKey] = useState(0);
  const [muted, setMuted] = useState(true);
  const refresh = () => setReloadKey(current => current + 1);
  function toggleSound() {
    const next = !muted;
    // The landscape copy stays muted so the two mobile views never double audio.
    const video = container.current?.querySelector("video");
    if (video) {
      video.muted = next;
      video.volume = 1;
      if (!next && video.dataset.playing === "true") {
        void video.play().catch(() => { video.muted = true; setMuted(true); });
      }
    }
    setMuted(next);
  }
  const background = /^#[0-9a-f]{6}$/i.test(settings.backgroundColor) ? settings.backgroundColor : "#ffffff";
  const source = playbackSource(settings, weather);
  const normalVideo = selectedNormalVideo(settings, weather);
  const rgb = background.match(/[a-f0-9]{2}/gi)!.map(value => parseInt(value, 16));
  const darkBackground = (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 < 145;
  function page(forceMuted = false) {
    return <div className="browser-page-preview" data-playback-source={source ?? "background"} style={{ backgroundColor: background, color: darkBackground ? "#f5f5f5" : "#171717" }}>
      <AudiencePlayback key={`${reloadKey}:${settings.landingPageEnabled}:${JSON.stringify(settings.entryTexts)}`} texts={settings.entryTexts}
        landingFontSize={settings.landingFontSize}
        landingText={settings.landingPageEnabled ? landingWeatherMessage(weather, false) : undefined} muted={forceMuted || muted} muteBeforeInteraction={false}>
        {source === "day" ? <DayPreview key={reloadKey} schedule={settings.daySchedule} onReady={onVideoReady} onError={onVideoError} />
          : source === "normal" && normalVideo ? <NormalVideo key={`${normalVideo.url}-${reloadKey}`} src={normalVideo.url} loop={settings.normalVideoLoops[normalVideo.url] ?? true}
            onError={onVideoError} onReady={onVideoReady} label="선택된 Normal 영상 미리보기" />
          : <span className="browser-empty-video" aria-label={source === "normal" ? "선택된 영상이 없거나 영상별 조건을 충족하지 않습니다." : "조건에 따라 배경을 표시합니다."} />}
      </AudiencePlayback>
    </div>;
  }
  return <div ref={container} className="browser-preview-container" data-preview-mode={mode}>
    <div className="preview-controls" role="group" aria-label="Preview controls">
      <div className="preview-device-controls" role="group" aria-label="Preview device">
        <button type="button" aria-label="PC preview" aria-pressed={mode === "pc"} onClick={() => setMode("pc")}>PC</button>
        <button type="button" aria-label="Mobile preview" aria-pressed={mode === "mobile"} onClick={() => setMode("mobile")}>Mobile</button>
      </div>
      <button type="button" onClick={refresh} aria-label="Refresh preview">Refresh</button>
      <button type="button" onClick={toggleSound} aria-label="Preview sound" aria-pressed={!muted}
        title={muted ? "소리 켜기" : "소리 끄기"}>{muted ? "Sound On" : "Sound Off"}</button>
    </div>
    {mode === "pc" ? <PreviewFrame width={1920} height={1080} label="1920 × 1080 데스크톱 화면 미리보기" frameClass="browser-preview-frame" contentClass="browser-preview">
      <div className="browser-tab-strip">
        <div className="browser-window-controls" aria-hidden="true"><i /><i /><i /></div>
        <div className="browser-tab">
          {settings.favicon ? <Image className="browser-tab-icon" unoptimized src={faviconUrl(settings.favicon, 16)} width={16} height={16} alt="" /> : <span className="browser-tab-icon" aria-hidden="true" />}
          <span className="browser-tab-text">{settings.title.trim() || DEFAULT_SITE_TITLE}</span><span className="browser-tab-close" aria-hidden="true">×</span>
        </div>
        <span className="browser-new-tab" aria-hidden="true">＋</span>
      </div>
      <div className="browser-toolbar">
        <svg className="browser-navigation" viewBox="0 0 40 18" fill="none" aria-hidden="true"><path d="M10 4 5 9l5 5M5 9h10M29 4l5 5-5 5M34 9H24" stroke="currentColor" strokeWidth="1.5" /></svg>
        <button type="button" className="browser-reload" aria-label="Reload preview" onClick={refresh}><SafariIcon name="reload" /></button>
        <div className="browser-address"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 5h12M2 11h12" stroke="currentColor" /><circle cx="5" cy="5" r="2" fill="currentColor" /><circle cx="11" cy="11" r="2" fill="currentColor" /></svg><span>{address}</span></div>
        <span className="browser-menu" aria-hidden="true">⋮</span>
      </div>
      {page()}
    </PreviewFrame> : <PreviewFrame width={1920} height={1080} label="iPhone 14 Safari 세로·가로 화면 미리보기" frameClass="mobile-preview-stage" contentClass="mobile-preview-list">
      <p className="mobile-preview-note">세로 화면의 안내 문구는 90° 회전합니다. 소리는 세로 화면에서 재생됩니다.</p>
      <SafariPreview landscape={false} address={address} onRefresh={refresh}>{page()}</SafariPreview>
      <SafariPreview landscape address={address} onRefresh={refresh}>{page(true)}</SafariPreview>
    </PreviewFrame>}
  </div>;
}
