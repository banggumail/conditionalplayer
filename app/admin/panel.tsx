"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  describePlaybackRouting, matchesPlaybackConditions, normalVideos, playbackSource, selectedNormalVideo, settingsSchema,
  type NormalPlaybackCondition, type SiteSettings, type SettingsSnapshot, type VideoAsset,
} from "@/lib/site-settings.ts";
import { describeWeather, type WeatherState } from "@/lib/seoul-weather.ts";
import AccountSettings from "./account-settings";
import VersionStatus from "./version-status";
import WeatherApiSettings from "./weather-api-settings";
import type { WeatherApiStatus } from "@/lib/weather-api-schema";
import BrowserPreview from "./browser-preview";
import DeleteVideoDialog from "./delete-video-dialog";
import VideoLibraryDetails from "./video-library-details";
import NormalPlaybackConditions from "./normal-playback-conditions";
import LocationSelector from "./location-selector";
import { useAdminScrollbar } from "./use-admin-scrollbar";
import { mergeSettingsSection, sectionChanged, sectionValues, type SettingsSection } from "@/lib/settings-sections";
import { useVideoUploads, type UploadJob } from "./use-video-uploads";
import { UPLOAD_RETENTION_DAYS, type UploadSession } from "@/lib/upload-protocol";
import EntryTextSettings from "./entry-text-settings";
import FaviconSettings from "./favicon-settings";
import { useFavicon } from "../use-favicon";
import type { DayState } from "@/lib/day-protocol";
import { dayDraftSchedule } from "@/lib/day-protocol";
import DaySlots from "./day-slots";
import { usePlaybackWeather } from "../use-playback-weather";
import { landingWeatherMessage } from "@/lib/landing-weather";
import { playbackStatusParts } from "@/lib/playback-status";
import { useCurrentKoreanHour } from "../use-server-clock";
import { videoActivityMessage, type VideoActivity } from "@/lib/video-activity.ts";

function fileSize(size: number) { return size ? `${(size / 1024 / 1024).toFixed(1)} MB` : ""; }
function transferSize(size: number) { return size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : fileSize(size); }
function uploadPercent(status: UploadJob) { return status.total ? Math.min(100, Math.floor(status.loaded / status.total * 100)) : 0; }

export default function AdminPanel({ initialSnapshot, initialVideos, initialUploads, initialDayState, initialWeather, initialWeatherApiStatus, username }: {
  initialSnapshot: SettingsSnapshot; initialVideos: VideoAsset[]; initialUploads: UploadSession[]; initialDayState: DayState; initialWeather: WeatherState | null; initialWeatherApiStatus: WeatherApiStatus; username: string;
}) {
  const [saved, setSaved] = useState(initialSnapshot);
  const [draft, setDraft] = useState<SiteSettings>(() => {
    const settings = initialSnapshot.settings;
    const defaultPlaybackSource = settings.defaultPlaybackSource ?? (settings.playbackSources.normal && settings.playbackSources.day
      ? settings.weatherEnabled ? settings.conditionSource === "normal" ? "day" : "normal" : settings.conditionSource
      : settings.playbackSources.normal ? "normal" : "day");
    return { ...settings, defaultPlaybackSource,
      alwaysEnabled: settings.alwaysEnabled,
      weatherEnabled: settings.weatherEnabled,
      playbackSources: { normal: true, day: true },
      normalPlaybackConditions: normalConditions(settings),
      daySchedule: dayDraftSchedule(initialDayState, settings.daySchedule) };
  });
  const [videos, setVideos] = useState(initialVideos);
  const [dayState, setDayState] = useState(initialDayState);
  const dayStateRef = useRef(initialDayState);
  const pendingDayUploads = useRef(new Map<string, { name: string; hour: number }>(initialDayState.slots.flatMap(slot => {
    const asset = slot.asset;
    return asset && asset.state !== "error" && (asset.state !== "ready" || initialSnapshot.settings.daySchedule[slot.hour] !== asset.id)
      ? [[asset.id, { name: asset.video.name, hour: slot.hour }] as const] : [];
  })));
  const [videoFeedback, setVideoFeedback] = useState<{ message: string; error?: boolean } | null>(null);
  const onVideoActivity = useCallback((activity: VideoActivity) => {
    setVideoFeedback({ message: videoActivityMessage(activity), error: activity.phase === "failed" });
  }, []);
  const finishDayUploads = useCallback((state: DayState, schedule: (string | null)[]) => {
    for (const [id, upload] of pendingDayUploads.current) {
      const slot = state.slots[upload.hour];
      const asset = slot?.versions.find(asset => asset.id === id) ?? (slot?.asset?.id === id ? slot.asset : null);
      if (schedule[upload.hour] !== id || asset?.state !== "ready") continue;
      pendingDayUploads.current.delete(id);
      onVideoActivity({ name: upload.name, phase: "complete" });
    }
  }, [onVideoActivity]);
  const updateDayState = useCallback((state: DayState) => {
    dayStateRef.current = state;
    setDayState(state);
    finishDayUploads(state, saved.settings.daySchedule);
  }, [finishDayUploads, saved.settings.daySchedule]);
  const registerDayUpload = useCallback((video: VideoAsset, hour: number) => {
    const id = video.url.split("/").pop()!.replace(/\.mp4$/, "");
    pendingDayUploads.current.set(id, { name: video.name, hour });
    onVideoActivity({ name: video.name, phase: "uploading" });
  }, [onVideoActivity]);
  const [dayBusy, setDayBusy] = useState(false);
  const [faviconBusy, setFaviconBusy] = useState(false);
  useFavicon(saved.settings.favicon);
  const updateDaySchedule = useCallback((daySchedule: (string | null)[]) => {
    setDraft(current => current.daySchedule.join() === daySchedule.join() ? current : { ...current, daySchedule });
  }, []);
  const updateDaySnapshot = useCallback((snapshot: SettingsSnapshot, removed: string, name: string) => {
    pendingDayUploads.current.delete(removed);
    setSaved(snapshot); setDraft(current => ({ ...current, daySchedule: current.daySchedule.map(id => id === removed ? null : id) }));
    onVideoActivity({ name, phase: "deleted" });
  }, [onVideoActivity]);
  const [deletingVideo, setDeletingVideo] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<VideoAsset | null>(null);
  const [weatherKeyRevision, setWeatherKeyRevision] = useState(0);
  const { weather, status: weatherStatus } = usePlaybackWeather({ location: saved.settings.location, enabled: true, initialWeather, pollMs: 60_000, revision: weatherKeyRevision });
  const uploads = useVideoUploads(initialUploads,
    video => {
      setVideos(current => [video, ...current.filter(item => item.url !== video.url)]);
      onVideoActivity({ name: video.name, phase: "complete" });
    },
    id => setVideos(current => current.filter(video => !video.url.startsWith(`/api/media/${id}.`))), "normal", onVideoActivity);
  const uploadStatuses = uploads.jobs, uploading = uploads.uploading;
  const activeUpload = uploadStatuses.find(status => ["preparing", "uploading", "saving"].includes(status.phase));
  const [saving, setSaving] = useState<SettingsSection | null>(null);
  const [failedVideoSave, setFailedVideoSave] = useState("");
  const [errors, setErrors] = useState<Partial<Record<SettingsSection, string>>>({});
  const [notices, setNotices] = useState<Partial<Record<SettingsSection, string>>>({});
  const [toolbarError, setToolbarError] = useState("");
  const [previewError, setPreviewError] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const retryInput = useRef<HTMLInputElement>(null);
  const retryTarget = useRef<string | null>(null);
  const busy = uploading || dayBusy || faviconBusy || saving !== null || deletingVideo !== null;

  useEffect(() => { document.title = saved.settings.title; }, [saved.settings.title]);

  useEffect(() => {
    if (!videoFeedback) return;
    const timer = setTimeout(() => setVideoFeedback(current => current === videoFeedback ? null : current), 10_000);
    return () => clearTimeout(timer);
  }, [videoFeedback]);

  useEffect(() => {
    const key = JSON.stringify(sectionValues(draft, "video"));
    if (busy || key === failedVideoSave || !sectionChanged(saved.settings, draft, "video")) return;
    const timer = setTimeout(async () => {
      const parsed = settingsSchema.safeParse(mergeSettingsSection(saved.settings, draft, "video"));
      if (!parsed.success) {
        setFailedVideoSave(key);
        setVideoFeedback({ message: parsed.error.issues[0]?.message ?? "영상 설정을 확인해주세요.", error: true });
        return;
      }
      setSaving("video");
      try {
        const response = await fetch("/api/admin/settings", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ settings: parsed.data, version: saved.version }),
        });
        const body = await response.json() as SettingsSnapshot & { error?: string };
        if (!response.ok) throw new Error(body.error || "영상 변경사항을 저장하지 못했습니다.");
        setSaved(body);
        // Processing can finish for another slot while this request is in flight.
        setDraft(current => ({ ...current,
          daySchedule: current.daySchedule.join() === draft.daySchedule.join() ? body.settings.daySchedule : current.daySchedule,
          normalVideoLoops: JSON.stringify(current.normalVideoLoops) === JSON.stringify(draft.normalVideoLoops)
            ? body.settings.normalVideoLoops : current.normalVideoLoops,
        }));
        setFailedVideoSave("");
        finishDayUploads(dayStateRef.current, body.settings.daySchedule);
      } catch (failure) {
        setFailedVideoSave(key);
        setVideoFeedback({ message: failure instanceof Error ? failure.message : "영상 변경사항을 저장하지 못했습니다.", error: true });
      } finally { setSaving(null); }
    }, 300);
    return () => clearTimeout(timer);
  }, [busy, draft, saved, failedVideoSave, finishDayUploads]);

  function change(update: Partial<SiteSettings>) {
    setDraft(current => ({ ...current, ...update }));
    if ("entryTexts" in update) clearFeedback("text");
    if ("title" in update) clearFeedback("title");
    if ("landingPageEnabled" in update || "landingFontSize" in update) clearFeedback("landing");
    if ("video" in update || "daySchedule" in update || "normalVideoLoops" in update || "normalVideos" in update || "normalVideoConditions" in update) clearFeedback("video");
    if ("video" in update || "normalVideoLoops" in update || "normalVideos" in update || "normalVideoConditions" in update) clearFeedback("normalVideo");
    if ("backgroundColor" in update || "adminBackgroundColor" in update) clearFeedback("colors");
    if ("favicon" in update) clearFeedback("favicon");
    if ("video" in update || "normalVideos" in update || "normalVideoConditions" in update || "normalPlaybackConditions" in update || "rules" in update || "matchMode" in update || "playbackSources" in update || "conditionSource" in update || "defaultPlaybackSource" in update || "alwaysEnabled" in update || "weatherEnabled" in update) clearFeedback("playback");
    if ("location" in update) clearFeedback("location");
  }

  function clearFeedback(section: SettingsSection) {
    if (section === "video") setFailedVideoSave("");
    if (section === "video" || section === "normalVideo") setVideoFeedback(null);
    setErrors(current => ({ ...current, [section]: "" }));
    setNotices(current => ({ ...current, [section]: "" }));
  }

  function showError(section: SettingsSection, message: string) {
    if (section === "video" || section === "normalVideo") { setVideoFeedback({ message, error: true }); return; }
    setErrors(current => ({ ...current, [section]: message }));
  }

  function normalConditions(settings: SiteSettings): NormalPlaybackCondition[] {
    return settings.normalPlaybackConditions ?? (settings.rules.length ? settings.rules : [{ type: "precipitation" as const, value: "snow" as const }])
      .map(rule => ({ rule, video: settings.video }));
  }

  function retryUpload(id: string) {
    if (!uploads.retry(id)) { retryTarget.current = id; retryInput.current?.click(); }
  }

  async function deleteVideo(video: VideoAsset, password: string) {
    if (busy) return;
    setDeletingVideo(video.url); clearFeedback("video"); clearFeedback("normalVideo"); clearFeedback("playback");
    try {
      const response = await fetch("/api/admin/videos", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: video.url, version: saved.version, password }),
      });
      const body = await response.json() as { snapshot: SettingsSnapshot; videos: VideoAsset[]; error?: string };
      if (!response.ok) throw new Error(body.error || "영상을 삭제하지 못했습니다.");
      setVideos(body.videos); setSaved(body.snapshot);
      uploads.forgetVideo(video.url);
      setDraft(current => {
        const normalVideoLoops = { ...current.normalVideoLoops };
        delete normalVideoLoops[video.url];
        const selected = normalVideos(current).filter(item => item.url !== video.url);
        const normalVideoConditions = { ...current.normalVideoConditions };
        delete normalVideoConditions[video.url];
        return { ...current, normalVideoLoops, normalVideoConditions, normalVideos: selected, video: current.video?.url === video.url ? null : current.video,
          normalPlaybackConditions: current.normalPlaybackConditions?.map(condition => condition.video?.url === video.url ? { ...condition, video: null } : condition) ?? null };
      });
      setPreviewError(false);
      onVideoActivity({ name: video.name, phase: "deleted" });
      setDeleteTarget(null);
    }
    finally { setDeletingVideo(null); }
  }

  async function deleteFavicon(password: string) {
    if (busy) throw new Error("다른 저장 작업이 끝난 후 다시 삭제해주세요.");
    if (!draft.favicon) throw new Error("삭제할 Favicon이 없습니다. 화면을 새로고침해주세요.");
    setSaving("favicon"); clearFeedback("favicon");
    try {
      const response = await fetch("/api/admin/favicon", { method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: draft.favicon.id, version: saved.version, password }) });
      const body = await response.json() as SettingsSnapshot & { error?: string; cleanupWarning?: string };
      if (!response.ok) throw new Error(body.error || "Favicon을 삭제하지 못했습니다.");
      setSaved(body); setDraft(current => ({ ...current, favicon: null }));
      if (body.cleanupWarning) showError("favicon", body.cleanupWarning);
    } finally { setSaving(null); }
  }

  async function save(section: SettingsSection, event?: React.SyntheticEvent, overrides: Partial<SiteSettings> = {}) {
    event?.preventDefault();
    if (busy) return;
    if (section === "playback" && draft.weatherEnabled) {
      const conditions = normalConditions(draft);
      if (conditions.some(condition => condition.rule.type === "temperature" && !Number.isFinite(condition.rule.value))) {
        showError(section, "기준 온도를 숫자로 입력해주세요."); return;
      }
      if (conditions.some(condition => condition.source !== "day" && !condition.video)) {
        showError(section, "Normal을 선택한 조건에서 재생할 영상을 선택해주세요."); return;
      }
    }
    const parsed = settingsSchema.safeParse(mergeSettingsSection(saved.settings, { ...draft, ...overrides }, section));
    if (!parsed.success) { showError(section, parsed.error.issues[0]?.message ?? "설정을 확인해주세요."); return; }
    setSaving(section); clearFeedback(section);
    try {
      const response = await fetch("/api/admin/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: parsed.data, version: saved.version }),
      });
      const body = await response.json() as SettingsSnapshot & { error?: string };
      if (!response.ok) throw new Error(body.error || "저장하지 못했습니다.");
      setSaved(body);
      setDraft(current => mergeSettingsSection(current, body.settings, section));
      if (section !== "video" && section !== "normalVideo") {
        setNotices(current => ({ ...current, [section]: section === "favicon" ? "" : "저장했습니다. 메인 페이지에 10초 안에 반영됩니다." }));
      }
    } catch (failure) { showError(section, failure instanceof Error ? failure.message : "저장하지 못했습니다."); }
    finally { setSaving(null); }
  }

  function sectionActions(section: SettingsSection, label: string) {
    const dirty = sectionChanged(saved.settings, draft, section);
    const action = "Apply";
    return <div className="section-save-panel">
      <div className={`section-save-buttons${section === "playback" ? " playback-save-row" : ""}`}>
        {section === "playback" && (saving === section || dirty || notices.playback) && <span className="playback-save-feedback" data-pending={dirty && saving !== section} role="status">
          {saving === section ? "저장 중…" : dirty ? "변경된 사항을 Apply버튼을 눌러 적용합니다." : "저장됨 · 메인 페이지에 10초 안에 반영됩니다."}
        </span>}
        <button className="admin-save-button" type="submit"
          disabled={busy || !dirty} aria-label={`${action} ${label.toLowerCase()}`}>{saving === section ? "Applying…" : action}</button>
      </div>
      {section !== "playback" && errors[section] && <p className="admin-error" role="alert">{errors[section]}</p>}
      {section !== "playback" && section !== "favicon" && notices[section] && <p className="admin-notice" role="status">{notices[section]}</p>}
    </div>;
  }

  const validWeather = weather;
  const { hour: playbackHour } = useCurrentKoreanHour();
  const weatherLabel = validWeather ? describeWeather(validWeather) : null;
  const weatherPending = weatherStatus === "loading" || (weatherStatus === "ready" && !weatherLabel);
  const mainMatches = matchesPlaybackConditions(saved.settings, validWeather);
  const previewSource = playbackSource(draft, validWeather);
  const previewNormalVideo = selectedNormalVideo(draft, validWeather);
  const pendingPlayback = mergeSettingsSection(saved.settings, draft, "playback");
  const backgroundColor = /^#[0-9a-f]{6}$/i.test(draft.adminBackgroundColor) ? draft.adminBackgroundColor : saved.settings.adminBackgroundColor;
  useAdminScrollbar(backgroundColor);
  const channels = backgroundColor.slice(1).match(/.{2}/g)!.map(value => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  const theme = { backgroundColor, "--admin-exterior-text": luminance <= 0.179 ? "#f5f5f5" : "#172134" } as CSSProperties;
  const videoChoices = [...videos];
  for (const video of [...normalVideos(saved.settings), ...normalVideos(draft), ...(saved.settings.normalPlaybackConditions ?? []).flatMap(condition => condition.video ? [condition.video] : []),
    ...(draft.normalPlaybackConditions ?? []).flatMap(condition => condition.video ? [condition.video] : [])]) {
    if (video && !videoChoices.some(item => item.url === video.url)) videoChoices.push(video);
  }
  const uploadedUrls = new Set(uploadStatuses.map(status => status.video?.url));
  const videoRows = [
    ...uploadStatuses.map(status => ({ key: `upload-${status.id}`, video: status.video ?? null, status })),
    ...videoChoices.filter(video => !uploadedUrls.has(video.url) && !uploads.pendingStopIds.some(id => video.url.startsWith(`/api/media/${id}.`))).map(video => ({ key: video.url, video, status: undefined })),
  ];

  return (
    <main className="admin-shell" style={theme} aria-label="관리자 설정">
      {deleteTarget && <DeleteVideoDialog video={deleteTarget} busy={deletingVideo !== null} onDelete={deleteVideo} onCancel={() => setDeleteTarget(null)} />}
      <div className="admin-container">
        <header className="admin-toolbar">
          <div className="toolbar-weather" aria-label="현재 지역 날씨" aria-live="polite" aria-busy={weatherPending}>
            {weatherPending ? <span>Loading...</span> : weatherStatus === "ready" && validWeather ? <>
              <span className="toolbar-weather-item">
                <span className="playback-indicator" data-playing={mainMatches} role="img"
                  aria-label={mainMatches ? "메인 재생 조건 충족" : "메인 재생 조건 대기"}
                  title={describePlaybackRouting(saved.settings)} />
                <time dateTime={validWeather.observedAt}>관측 {new Intl.DateTimeFormat("ko-KR", {
                  timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
                }).format(new Date(validWeather.observedAt))}</time>
              </span>
              <span className="toolbar-weather-item"><span aria-hidden="true">|</span><span className="toolbar-location">{validWeather.location}</span></span>
              <span className="toolbar-weather-item"><span aria-hidden="true">|</span><strong className="toolbar-temperature">{validWeather.temperatureC}°C</strong></span>
              <span className="toolbar-weather-item"><span aria-hidden="true">|</span><span className="toolbar-condition" title={validWeather.precipitationType === 0 && validWeather.skyForecastAt ? `하늘 상태: 기상청 ${validWeather.skySource === "kma-public" ? "동네예보" : "초단기예보"} · ${new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(validWeather.skyForecastAt))} 기준` : undefined}>{weatherLabel}</span></span>
            </> : <span>날씨 정보를 불러올 수 없습니다.</span>}
          </div>
          <div className="admin-toolbar-actions">
            <a className="admin-secondary-link" href="/" target="_blank" rel="noopener noreferrer">Main</a>
            <button type="button" className="admin-secondary-link admin-logout-button" onClick={async () => {
              const response = await fetch("/api/admin/logout", { method: "POST" });
              if (response.ok) window.location.assign("/admin/login");
              else setToolbarError("로그아웃하지 못했습니다. 다시 시도해주세요.");
            }}>Logout</button>
          </div>
        </header>
        {toolbarError && <p className="admin-error" role="alert">{toolbarError}</p>}
        <div className="admin-grid">
          <div className="admin-editors">
            <section className="admin-card preview-card">
              <div className="preview-title"><h2>Preview</h2></div>
              <BrowserPreview settings={draft} weather={validWeather} onVideoError={() => setPreviewError(true)} onVideoReady={() => setPreviewError(false)} />
              {previewError && previewSource && <p className="admin-error" role="alert">영상을 불러올 수 없습니다. 업로드 상태와 영상 형식을 확인해주세요.</p>}
              <p className="preview-playback-status" role="status">재생 소스: {previewSource === "normal" ? previewNormalVideo ? `Normal · ${previewNormalVideo.name}` : "배경 · 조건을 충족하는 Normal 영상 없음" : previewSource === "day" ? "24/7" : "배경"}</p>
              <p className="preview-caption">* PC는 1920 × 1080, Mobile은 iPhone 14 Safari의 세로·가로 화면을 함께 표시합니다. 텍스트를 클릭해 진행하며, Refresh로 처음부터 확인하고 Sound On/Off로 소리를 켜거나 끌 수 있습니다.</p>
            </section>
            <form onSubmit={event => void save("title", event)} className="admin-card title-card" aria-labelledby="title-heading">
              <h2 id="title-heading">Title</h2>
              <label className="admin-field title-field"><span className="sr-only">Title</span>
                <input className="admin-title-input" type="text" value={draft.title} maxLength={100} required disabled={busy}
                  placeholder="탭에 표시할 제목" onChange={event => change({ title: event.target.value })} />
              </label>
              {sectionActions("title", "Title")}
            </form>

            <div className="appearance-row">
              <FaviconSettings icon={draft.favicon} disabled={busy} onChange={favicon => change({ favicon })} onBusy={setFaviconBusy}
                onDelete={deleteFavicon}
                actions={<form onSubmit={event => void save("favicon", event)}>{sectionActions("favicon", "Favicon")}</form>} />
              <form className="admin-card color-card" aria-labelledby="background-heading" onSubmit={event => void save("colors", event)}>
                <h2 id="background-heading">Color</h2>
                <div className="color-controls">
                  {([
                    { label: "Main", field: "backgroundColor" },
                    { label: "Admin", field: "adminBackgroundColor" },
                  ] as const).map(({ label, field }) => <label className="color-choice" key={field}>
                    <span>{label}</span>
                    <input type="color" aria-label={`${label} 배경색 선택`} value={/^#[0-9a-f]{6}$/i.test(draft[field]) ? draft[field] : saved.settings[field]} disabled={busy}
                      onChange={event => change({ [field]: event.target.value })} />
                  </label>)}
                </div>
                {sectionActions("colors", "Color")}
              </form>
            </div>

            <form onSubmit={event => void save("landing", event)} className="admin-card landing-card" aria-labelledby="landing-heading">
              <div className="admin-section-heading">
                <h2 id="landing-heading">Landing page</h2>
                <label className="landing-toggle">
                  <input type="checkbox" aria-label="Landing page" checked={draft.landingPageEnabled} disabled={busy}
                    onChange={event => change({ landingPageEnabled: event.target.checked })} />
                  <span>{draft.landingPageEnabled ? "On" : "Off"}</span>
                </label>
              </div>
              <label className="landing-font-size">Font size
                <input type="number" aria-label="Landing page Font size" min={8} max={240} step={1} required disabled={busy}
                  value={draft.landingFontSize || ""} onChange={event => change({ landingFontSize: Number(event.target.value) })} /> px
              </label>
              <p className="landing-weather-message" aria-live="polite">{landingWeatherMessage(validWeather, weatherStatus === "loading")}</p>
              <p className="preview-caption">접속 시 날씨 문구를 먼저 표시합니다. 클릭하면 Text 안내와 영상으로 이어집니다.</p>
              {sectionActions("landing", "Landing page")}
            </form>

            <form className="admin-card location-card location-settings-form" aria-labelledby="location-heading"
              onSubmit={event => void save("location", event)}>
              <h2 id="location-heading">Location</h2>
              <p className="admin-help">날씨가 관측되는 위치를 설정합니다.</p>
              <LocationSelector location={draft.location} disabled={busy} onChange={location => change({ location })} />
              {sectionActions("location", "Location")}
            </form>

            <EntryTextSettings texts={draft.entryTexts} disabled={busy} onChange={entryTexts => change({ entryTexts })}
              onSubmit={event => void save("text", event)} actions={sectionActions("text", "Text")} />
          </div>
          <aside className="admin-videos-column">
            <section className="admin-card" aria-labelledby="rules-heading">
              <h2 id="rules-heading">Playback Condition</h2>
              <div className="playback-status" role={errors.playback ? "alert" : "status"}>
                <div className="playback-status-sentences">
                  {playbackStatusParts(pendingPlayback, playbackHour, dayState).map((parts, index) => <p key={index}>
                    {parts.map((part, partIndex) => part.changing ? <span className="playback-status-change" key={partIndex}>{part.text}</span> : part.text)}
                  </p>)}
                </div>
                {errors.playback && <p className="playback-status-error">{errors.playback}</p>}
              </div>
              <form className="playback-conditions-form" aria-label="날씨 조건 설정" onSubmit={event => void save("playback", event)}>
                <div className="condition-routing-row">
                  <div className="admin-field condition-source-field">
                    <label className="always-control">
                      <input type="checkbox" aria-label="Always" checked={draft.alwaysEnabled} disabled={busy}
                        onChange={event => change({ alwaysEnabled: event.target.checked })} />Always
                    </label>
                    <select aria-label="Always 재생 소스" value={draft.defaultPlaybackSource ?? "normal"} disabled={busy || !draft.alwaysEnabled}
                      onChange={event => change({ defaultPlaybackSource: event.target.value as "normal" | "day" })}>
                      <option value="normal">Normal</option><option value="day">24/7</option>
                    </select>
                  </div>
                  <label className="admin-field condition-source-field">
                    <span className="sr-only">Normal 영상</span>
                    <select aria-label="Normal 영상 선택" value={draft.video?.url ?? ""} disabled={busy || !draft.alwaysEnabled || draft.defaultPlaybackSource !== "normal"}
                      onChange={event => change({ video: videoChoices.find(video => video.url === event.target.value) ?? null, normalVideos: [], normalVideoConditions: {} })}>
                      <option value="">영상을 선택해주세요</option>
                      {videoChoices.map(video => <option key={video.url} value={video.url}>{video.name}</option>)}
                    </select>
                  </label>
                </div>
                <label className="playback-condition-option"><input type="checkbox" aria-label="Conditional" checked={draft.weatherEnabled} disabled={busy}
                  onChange={event => change({ weatherEnabled: event.target.checked })} />Conditional</label>
                {draft.weatherEnabled && <NormalPlaybackConditions conditions={normalConditions(draft)} videos={videoChoices} disabled={busy}
                  onChange={normalPlaybackConditions => change({ normalPlaybackConditions })} />}
                {sectionActions("playback", "Conditions")}
              </form>
            </section>
            <section className="admin-card" aria-labelledby="video-heading">
              <h2 id="video-heading">Videos</h2>
              <section className="video-source-section" aria-labelledby="normal-videos-heading">
              <h3 id="normal-videos-heading">Normal</h3>
              <p className="video-source-note">* 권장 설정: MP4 · H.264</p>
              <input ref={uploadInput} className="upload-input" type="file" accept="video/mp4,video/webm,.mp4,.webm" disabled={busy} hidden multiple
                onChange={event => { clearFeedback("video"); clearFeedback("normalVideo"); uploads.addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
              <input ref={retryInput} className="upload-input" type="file" accept="video/mp4,video/webm,.mp4,.webm" hidden
                onChange={event => { const file = event.target.files?.[0], id = retryTarget.current; if (file && id) uploads.retry(id, file); event.target.value = ""; }} />
              <ul className="video-library" aria-label="영상 목록" aria-live="polite">
                {videoRows.map(({ key, video, status }) => {
                  const name = video?.name ?? status!.name;
                  return <li className="video-library-row" data-phase={status?.phase ?? "complete"} key={key}>
                    <div className="video-library-row-main">
                      <div className="video-library-choice">
                        {video ? <VideoLibraryDetails key={video.url} video={video} /> : <span className="video-library-details"><strong className="video-file-name" title={name}>{name}</strong>
                          <span className="video-metadata">{`${transferSize(status!.loaded)} / ${transferSize(status!.total)}`}</span>
                        </span>}
                      </div>
                      {video && <label className="video-loop-control">
                        <input type="checkbox" aria-label={`Loop ${name}`} checked={draft.normalVideoLoops[video.url] ?? true} disabled={busy}
                          onChange={event => change({ normalVideoLoops: { ...draft.normalVideoLoops, [video.url]: event.target.checked } })} />
                        Loop
                      </label>}
                      {video ? <button type="button" className="video-delete-button" aria-label={`Delete ${name}`} disabled={busy || !/^\/(?:api\/media|videos)\//.test(video.url)}
                        onClick={() => setDeleteTarget(video)}>{deletingVideo === video.url ? "Deleting…" : "Delete"}</button>
                        : <div className="upload-row-actions">
                          <span className="upload-status-label">{status!.phase === "queued" ? "Queued" : status!.phase === "error" ? "Upload failed" : `Uploading ${uploadPercent(status!)}%`}</span>
                          <div className="upload-row-buttons">
                            {status!.phase === "error" && <button type="button" className="upload-retry-button" aria-label={`Retry ${name}`} title="저장된 지점부터 이어서 업로드" onClick={() => retryUpload(status!.id)}>↻ Retry</button>}
                            <button type="button" className="upload-stop-button" aria-label={`Stop ${name}`} onClick={() => uploads.stop(status!.id)}>Stop</button>
                          </div>
                        </div>}

                    </div>
                    {status && !video && <div className="upload-status" data-phase={status.phase}>
                      <progress className="upload-progress" value={uploadPercent(status)} max="100" aria-label={`${name} 업로드 전송 진행률`} />
                      {status.error && <p className="upload-file-error">{status.error}</p>}
                    </div>}
                  </li>;
                })}
                <li className="video-library-row video-library-upload-row">
                  <div className="video-library-row-main">
                    <span className="video-file-name">n/a</span>
              <button className="video-upload-button admin-action-button" type="button" disabled={busy} title="MP4 · WebM · 여러 파일 선택 가능"
                onClick={() => uploadInput.current?.click()}>{uploading ? `Uploading ${activeUpload ? uploadStatuses.indexOf(activeUpload) + 1 : 1}/${uploadStatuses.length}` : "Upload"}</button>
                  </div>
                </li>
              </ul>
              {uploads.cleanupWarning && <p className="upload-file-error" role="status">{uploads.cleanupWarning}</p>}
              <p className="admin-help">* Loop를 해제하면 한 번 재생 후 마지막 장면을 유지합니다. 새로고침하면 다시 재생됩니다.</p>
              </section>
              <section className="video-source-section" aria-labelledby="day-videos-heading">
                <h3 id="day-videos-heading">24/7</h3>
                <p className="video-source-note">* 권장 설정: MP4 · H.264 / 오디오 AAC · 48kHz · 스테레오 2채널 1트랙<br />
                  <span className="video-source-matching-note">* 24/7의 모든 영상은 해상도·프레임레이트·오디오 유무·샘플레이트·채널 수를 동일하게 맞춰주세요.</span><br />
                  * 영상 및 오디오 비트레이트는 달라도 됩니다.<br />
                  * 일부 영상만 소리가 없으면 무음 AAC 트랙을 포함해주세요.<br />
                  * HLS 분할 처리로 Normal보다 업로드 완료까지 시간이 더 걸릴 수 있습니다.<br />
                  * HLS 처리 완료 후 서버의 원본 파일은 자동 삭제됩니다. 원본은 별도로 보관해주세요.</p>
                <DaySlots initialState={initialDayState} initialUploads={initialUploads} snapshot={saved} busy={busy} visible
                  onSchedule={updateDaySchedule} onBusy={setDayBusy} onSnapshot={updateDaySnapshot} onState={updateDayState}
                  onUploaded={registerDayUpload} onActivity={onVideoActivity} />
                <p className="admin-help">비어 있는 시간대에는 배경만 표시됩니다.</p>
              </section>
              <p className="admin-help">* 중단된 업로드의 임시 파일과 기록은 마지막 활동 후 {UPLOAD_RETENTION_DAYS}일이 지나면 자동 삭제됩니다.</p>
              {videoFeedback && <p className={videoFeedback.error ? "admin-error" : "admin-notice"}
                role={videoFeedback.error ? "alert" : "status"}>{videoFeedback.message}</p>}
              {failedVideoSave && <button type="button" className="admin-action-button" aria-label="영상 변경 다시 저장" disabled={busy}
                onClick={() => clearFeedback("video")}>다시 저장</button>}
            </section>
          </aside>
          <div className="admin-account-column">
            <AccountSettings initialUsername={username} />
            <WeatherApiSettings initialStatus={initialWeatherApiStatus} onSaved={() => setWeatherKeyRevision(current => current + 1)} />
            <footer className="app-credits" aria-label="웹앱 크레딧">
              <span>Concept by 손주영</span>
              <span>Developed by 2b</span>
              <span>AI-assisted development with OpenAI GPT</span>
              <span className="app-credit-links">
                <a href="https://github.com/banggumail/conditionalplayer/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">MIT License</a>
                <span aria-hidden="true">·</span>
                <a href="https://github.com/banggumail/conditionalplayer" target="_blank" rel="noopener noreferrer">GitHub</a>
              </span>
              <VersionStatus />
            </footer>
          </div>
        </div>
      </div>
    </main>
  );
}
