"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  describeConditions, describePlaybackRouting, matchesPlaybackConditions, playbackSource, precipitationLabels, settingsSchema,
  type PlaybackRule, type SiteSettings, type SettingsSnapshot, type VideoAsset,
} from "@/lib/site-settings.ts";
import { describeWeather, type WeatherState } from "@/lib/seoul-weather.ts";
import AccountSettings from "./account-settings";
import VersionStatus from "./version-status";
import WeatherApiSettings from "./weather-api-settings";
import type { WeatherApiStatus } from "@/lib/weather-api-schema";
import BrowserPreview from "./browser-preview";
import DeleteVideoDialog from "./delete-video-dialog";
import VideoLibraryDetails from "./video-library-details";
import LocationSelector from "./location-selector";
import { useAdminScrollbar } from "./use-admin-scrollbar";
import { mergeSettingsSection, sectionChanged, type SettingsSection } from "@/lib/settings-sections";
import { useVideoUploads, type UploadJob } from "./use-video-uploads";
import type { UploadSession } from "@/lib/upload-protocol";
import EntryTextSettings from "./entry-text-settings";
import FaviconSettings from "./favicon-settings";
import { useFavicon } from "../use-favicon";
import type { DayState } from "@/lib/day-protocol";
import { dayDraftSchedule } from "@/lib/day-protocol";
import DaySlots from "./day-slots";
import { usePlaybackWeather } from "../use-playback-weather";

function fileSize(size: number) { return size ? `${(size / 1024 / 1024).toFixed(1)} MB` : ""; }
function transferSize(size: number) { return size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : fileSize(size); }
function uploadPercent(status: UploadJob) { return status.total ? Math.min(100, Math.floor(status.loaded / status.total * 100)) : 0; }

export default function AdminPanel({ initialSnapshot, initialVideos, initialUploads, initialDayState, initialWeather, initialWeatherApiStatus, username }: {
  initialSnapshot: SettingsSnapshot; initialVideos: VideoAsset[]; initialUploads: UploadSession[]; initialDayState: DayState; initialWeather: WeatherState | null; initialWeatherApiStatus: WeatherApiStatus; username: string;
}) {
  const [saved, setSaved] = useState(initialSnapshot);
  const [draft, setDraft] = useState<SiteSettings>(() => ({ ...initialSnapshot.settings, daySchedule: dayDraftSchedule(initialDayState, initialSnapshot.settings.daySchedule) }));
  const [videos, setVideos] = useState(initialVideos);
  const [dayBusy, setDayBusy] = useState(false);
  const [faviconBusy, setFaviconBusy] = useState(false);
  useFavicon(saved.settings.favicon);
  const updateDaySchedule = useCallback((daySchedule: (string | null)[]) => {
    setDraft(current => current.daySchedule.join() === daySchedule.join() ? current : { ...current, daySchedule });
  }, []);
  const updateDaySnapshot = useCallback((snapshot: SettingsSnapshot, removed: string) => {
    setSaved(snapshot); setDraft(current => ({ ...current, daySchedule: current.daySchedule.map(id => id === removed ? null : id) }));
  }, []);
  const [deletingVideo, setDeletingVideo] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<VideoAsset | null>(null);
  const [weatherKeyRevision, setWeatherKeyRevision] = useState(0);
  const { weather, status: weatherStatus } = usePlaybackWeather({ location: saved.settings.location, enabled: true, initialWeather, pollMs: 60_000, revision: weatherKeyRevision });
  const uploads = useVideoUploads(initialUploads,
    video => setVideos(current => [video, ...current.filter(item => item.url !== video.url)]),
    id => setVideos(current => current.filter(video => !video.url.startsWith(`/api/media/${id}.`))));
  const uploadStatuses = uploads.jobs, uploading = uploads.uploading;
  const activeUpload = uploadStatuses.find(status => ["preparing", "uploading", "saving"].includes(status.phase));
  const [saving, setSaving] = useState<SettingsSection | null>(null);
  const [errors, setErrors] = useState<Partial<Record<SettingsSection, string>>>({});
  const [notices, setNotices] = useState<Partial<Record<SettingsSection, string>>>({});
  const [toolbarError, setToolbarError] = useState("");
  const [previewError, setPreviewError] = useState(false);
  const [thresholdDrafts, setThresholdDrafts] = useState<Record<number, string>>({});
  const uploadInput = useRef<HTMLInputElement>(null);
  const retryInput = useRef<HTMLInputElement>(null);
  const retryTarget = useRef<string | null>(null);
  const busy = uploading || dayBusy || faviconBusy || saving !== null || deletingVideo !== null;

  useEffect(() => { document.title = saved.settings.title; }, [saved.settings.title]);


  function change(update: Partial<SiteSettings>) {
    setDraft(current => ({ ...current, ...update }));
    if ("entryTexts" in update) clearFeedback("text");
    if ("title" in update) clearFeedback("title");
    if ("video" in update || "daySchedule" in update || "normalVideoLoops" in update) clearFeedback("video");
    if ("video" in update || "normalVideoLoops" in update) clearFeedback("normalVideo");
    if ("backgroundColor" in update) clearFeedback("background");
    if ("favicon" in update) clearFeedback("favicon");
    if ("rules" in update || "matchMode" in update || "playbackSources" in update || "conditionSource" in update || "weatherEnabled" in update) clearFeedback("playback");
    if ("location" in update) clearFeedback("location");
  }

  function clearFeedback(section: SettingsSection) {
    setErrors(current => ({ ...current, [section]: "" }));
    setNotices(current => ({ ...current, [section]: "" }));
  }

  function showError(section: SettingsSection, message: string) {
    setErrors(current => ({ ...current, [section]: message }));
  }

  function changePlaybackSource(source: "normal" | "day", checked: boolean) {
    const playbackSources = { ...draft.playbackSources, [source]: checked };
    change({ playbackSources,
      matchMode: draft.matchMode === "always" ? "all" : draft.matchMode,
      rules: draft.rules.length ? draft.rules : [{ type: "precipitation", value: "snow" }] });
  }

  function changeRule(index: number, rule: PlaybackRule) {
    if (draft.rules[index]?.type !== rule.type) setThresholdDrafts({});
    change({ rules: draft.rules.map((current, i) => i === index ? rule : current) });
  }

  function retryUpload(id: string) {
    if (!uploads.retry(id)) { retryTarget.current = id; retryInput.current?.click(); }
  }

  async function deleteVideo(video: VideoAsset, password: string) {
    if (busy) return;
    setDeletingVideo(video.url); clearFeedback("video"); clearFeedback("normalVideo");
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
        const removed = current.video?.url === video.url || (current.video?.url === saved.settings.video?.url && !body.snapshot.settings.video);
        return { ...current, normalVideoLoops, video: removed ? null : current.video };
      });
      setPreviewError(false);
      setNotices(current => ({ ...current, normalVideo: "영상 파일과 목록에서 삭제했습니다." }));
      setDeleteTarget(null);
    }
    finally { setDeletingVideo(null); }
  }

  async function save(section: SettingsSection, event: React.SyntheticEvent, overrides: Partial<SiteSettings> = {}) {
    event.preventDefault();
    if (busy) return;
    if (section === "playback" && draft.weatherEnabled && (draft.playbackSources.normal || draft.playbackSources.day) && draft.matchMode !== "always" && draft.rules.some((rule, index) => rule.type === "temperature" &&
      thresholdDrafts[index] !== undefined && (!thresholdDrafts[index].trim() || !Number.isFinite(Number(thresholdDrafts[index]))))) {
      showError(section, "기준 온도를 숫자로 입력해주세요."); return;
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
      if (section === "playback") setThresholdDrafts({});
      setNotices(current => ({ ...current, [section]: section === "favicon" ? "" : "저장했습니다. 메인 페이지에 10초 안에 반영됩니다." }));
    } catch (failure) { showError(section, failure instanceof Error ? failure.message : "저장하지 못했습니다."); }
    finally { setSaving(null); }
  }

  function sectionActions(section: SettingsSection, label: string) {
    const dirty = sectionChanged(saved.settings, draft, section);
    const action = "Apply";
    return <div className="section-save-panel">
      <div className="section-save-buttons">
        <button className="admin-save-button" type={section === "normalVideo" ? "button" : "submit"}
          onClick={section === "normalVideo" ? event => void save(section, event) : undefined}
          disabled={busy || !dirty} aria-label={`${action} ${label.toLowerCase()}`}>{saving === section ? "Applying…" : action}</button>
      </div>
      {errors[section] && <p className="admin-error" role="alert">{errors[section]}</p>}
      {section !== "favicon" && notices[section] && <p className="admin-notice" role="status">{notices[section]}</p>}
    </div>;
  }

  const validWeather = weather;
  const weatherLabel = validWeather ? describeWeather(validWeather) : null;
  const weatherPending = weatherStatus === "loading" || (weatherStatus === "ready" && !weatherLabel);
  const mainMatches = matchesPlaybackConditions(saved.settings, validWeather);
  const previewSource = playbackSource(draft, validWeather);
  const validHex = /^#[0-9a-f]{6}$/i.test(draft.backgroundColor);
  const backgroundColor = validHex ? draft.backgroundColor : saved.settings.backgroundColor;
  useAdminScrollbar(backgroundColor);
  const channels = backgroundColor.slice(1).match(/.{2}/g)!.map(value => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  const theme = { backgroundColor, "--admin-exterior-text": luminance <= 0.179 ? "#f5f5f5" : "#172134" } as CSSProperties;
  const videoChoices = [...videos];
  for (const video of [saved.settings.video, draft.video]) {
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
              <p className="preview-playback-status" role="status">재생 소스: {previewSource === "normal" ? "Normal" : previewSource === "day" ? "24/7" : "배경"}</p>
              <p className="preview-caption">* 1920 × 1080 화면을 축소한 미리보기입니다. 텍스트를 클릭해 진행하며, Refresh로 처음부터 확인하고 Sound On/Off로 소리를 켜거나 끌 수 있습니다.</p>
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
                onDelete={event => save("favicon", event, { favicon: null })}
                actions={<form onSubmit={event => void save("favicon", event)}>{sectionActions("favicon", "Favicon")}</form>} />
            <section className="admin-card color-card" aria-labelledby="background-heading">
              <h2 id="background-heading">Color</h2>
              <form onSubmit={event => void save("background", event)} className="color-settings-form" aria-label="배경색 설정">
              <div className="color-controls">
                <input type="color" aria-label="배경색 선택" value={validHex ? draft.backgroundColor : "#ffffff"} disabled={busy}
                  onChange={event => change({ backgroundColor: event.target.value })} />
                <label className="hex-field"><span className="sr-only">배경색 HEX 코드</span><input type="text" value={draft.backgroundColor} maxLength={7} spellCheck={false} disabled={busy}
                  onChange={event => change({ backgroundColor: event.target.value })} placeholder="#ffffff" /></label>
              </div>
              {sectionActions("background", "Color")}
              </form>

            </section>

            </div>

            <section className="admin-card" aria-labelledby="rules-heading">
              <h2 id="rules-heading">Playback Condition</h2>
              <div className="playback-source-options" role="group" aria-label="재생 대상">
                <label><input type="checkbox" aria-label="Normal 재생" checked={draft.playbackSources.normal} disabled={busy}
                  onChange={event => changePlaybackSource("normal", event.target.checked)} />Normal</label>
                <label><input type="checkbox" aria-label="24/7 재생" checked={draft.playbackSources.day} disabled={busy}
                  onChange={event => changePlaybackSource("day", event.target.checked)} />24/7</label>
              </div>
              <label className="playback-condition-option"><input type="checkbox" aria-label="Condition 적용" checked={draft.weatherEnabled} disabled={busy}
                onChange={event => change({ weatherEnabled: event.target.checked, matchMode: draft.matchMode === "always" ? "all" : draft.matchMode,
                  rules: draft.rules.length ? draft.rules : [{ type: "precipitation", value: "snow" }] })} />Condition</label>
              {draft.playbackSources.normal && draft.playbackSources.day && <label className="admin-field condition-source-field">
                <span>{draft.weatherEnabled ? "조건 충족 시 재생" : "항상 재생할 영상"}</span>
                <select aria-label={draft.weatherEnabled ? "조건 충족 시 재생" : "항상 재생할 영상"} value={draft.conditionSource} disabled={busy}
                  onChange={event => change({ conditionSource: event.target.value as SiteSettings["conditionSource"] })}>
                  <option value="normal">Normal</option><option value="day">24/7</option>
                </select>
              </label>}
              <p className="admin-help playback-routing-summary">{describePlaybackRouting(draft).split(/(Normal|24\/7)/).map((part, index) =>
                part === "Normal" || part === "24/7" ? <strong key={index}>{part}</strong> : part)}</p>
              <form className="location-settings-form" aria-label="관측 위치 설정" onSubmit={event => void save("location", event)}>
                <fieldset className="condition-controls" disabled={!draft.weatherEnabled || (!draft.playbackSources.normal && !draft.playbackSources.day) || busy}>
                <LocationSelector location={draft.location} disabled={busy} onChange={location => change({ location })} />
                {sectionActions("location", "Location")}
                </fieldset>
              </form>
              <form className="playback-conditions-form" aria-label="날씨 조건 설정" onSubmit={event => void save("playback", event)}>
                <fieldset className="condition-controls" disabled={!draft.weatherEnabled || (!draft.playbackSources.normal && !draft.playbackSources.day) || busy}>
                <label className="admin-field"><span>Conditions</span>
                  <select value={draft.matchMode === "always" ? "all" : draft.matchMode} disabled={busy} onChange={event => change({ matchMode: event.target.value as SiteSettings["matchMode"] })}>
                    <option value="all">모든 조건 충족 (AND)</option><option value="any">하나 이상 조건 충족 (OR)</option>
                  </select>
                </label>
                <>
                  <div className="condition-list">{draft.rules.map((rule, index) => <div className="condition-row" key={index}>
                    <select aria-label={`조건 ${index + 1} 종류`} value={rule.type} disabled={busy}
                      onChange={event => changeRule(index, event.target.value === "temperature" ? { type: "temperature", operator: "lte", value: 10 } : { type: "precipitation", value: "snow" })}>
                      <option value="temperature">기온</option><option value="precipitation">날씨</option>
                    </select>
                    {rule.type === "temperature" ? <>
                      <label className="threshold-field"><input aria-label={`조건 ${index + 1} 기준 온도`} type="number" step="0.1" min="-100" max="70" value={thresholdDrafts[index] ?? rule.value} disabled={busy}
                        onChange={event => {
                          setThresholdDrafts(current => ({ ...current, [index]: event.target.value }));
                          if (Number.isFinite(event.target.valueAsNumber)) changeRule(index, { ...rule, value: event.target.valueAsNumber });
                        }} /><span>°C</span></label>
                      <select aria-label={`조건 ${index + 1} 온도 비교`} value={rule.operator} disabled={busy} onChange={event => changeRule(index, { ...rule, operator: event.target.value as "lte" | "gte" })}>
                        <option value="lte">이하</option><option value="gte">이상</option>
                      </select>
                    </> : <select className="weather-select" aria-label={`조건 ${index + 1} 날씨`} value={rule.value} disabled={busy}
                      onChange={event => changeRule(index, { ...rule, value: event.target.value as keyof typeof precipitationLabels })}>
                      {Object.entries(precipitationLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                    </select>}
                    <button className="remove-condition" type="button" aria-label={`Remove condition ${index + 1}`} disabled={busy || draft.rules.length <= 1}
                      onClick={() => { setThresholdDrafts({}); change({ rules: draft.rules.filter((_, i) => i !== index) }); }}>×</button>
                  </div>)}</div>
                  <button className="add-condition admin-action-button" type="button" disabled={busy || draft.rules.length >= 10}
                    onClick={() => change({ rules: [...draft.rules, { type: "temperature", operator: "lte", value: 10 }] })}>＋ Add condition</button>
                </>
                </fieldset>
                <div className="rule-summary"><span>재생 조건</span><strong>{describeConditions(draft)}</strong></div>
                {sectionActions("playback", "Conditions")}
              </form>
            </section>
            <EntryTextSettings texts={draft.entryTexts} disabled={busy} onChange={entryTexts => change({ entryTexts })}
              onSubmit={event => void save("text", event)} actions={sectionActions("text", "Text")} />
          </div>
          <aside className="admin-videos-column">
            <form onSubmit={event => void save("video", event)} className="admin-card" aria-labelledby="video-heading">
              <h2 id="video-heading">Videos <span className="video-format-note">(H.264, MP4)</span></h2>
              <section className="video-source-section" aria-labelledby="normal-videos-heading">
              <h3 id="normal-videos-heading">Normal</h3>
              <input ref={uploadInput} className="upload-input" type="file" accept="video/mp4,video/webm,.mp4,.webm" disabled={busy} hidden multiple
                onChange={event => { clearFeedback("video"); clearFeedback("normalVideo"); uploads.addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
              <input ref={retryInput} className="upload-input" type="file" accept="video/mp4,video/webm,.mp4,.webm" hidden
                onChange={event => { const file = event.target.files?.[0], id = retryTarget.current; if (file && id) uploads.retry(id, file); event.target.value = ""; }} />
              <ul className="video-library" aria-label="영상 목록" aria-live="polite">
                {videoRows.map(({ key, video, status }) => {
                  const name = video?.name ?? status!.name;
                  return <li className="video-library-row" data-phase={status?.phase ?? "complete"} key={key}>
                    <div className="video-library-row-main">
                      <label className="video-library-choice">
                        <input type="checkbox" aria-label={`Select ${name}`} checked={!!video && draft.video?.url === video.url} disabled={busy || !video}
                          onChange={event => { if (video) { change({ video: event.target.checked ? video : null }); setPreviewError(false); } }} />
                        {video ? <VideoLibraryDetails key={video.url} video={video} /> : <span className="video-library-details"><strong className="video-file-name" title={name}>{name}</strong>
                          <span className="video-metadata">{`${transferSize(status!.loaded)} / ${transferSize(status!.total)}`}</span>
                        </span>}
                      </label>
                      {video && <label className="video-loop-control">
                        <input type="checkbox" aria-label={`Loop ${name}`} checked={draft.normalVideoLoops[video.url] ?? true} disabled={busy}
                          onChange={event => change({ normalVideoLoops: { ...draft.normalVideoLoops, [video.url]: event.target.checked } })} />
                        Loop
                      </label>}
                      {video ? <button type="button" className="video-delete-button" aria-label={`Delete ${name}`} disabled={busy || !/^\/(?:api\/media|videos)\//.test(video.url)}
                        onClick={() => setDeleteTarget(video)}>{deletingVideo === video.url ? "Deleting…" : "Delete"}</button>
                        : <div className="upload-row-actions">
                          <span className="upload-status-label">{status!.phase === "queued" ? "Queued" : status!.phase === "preparing" ? "Preparing..." : status!.phase === "uploading" ? `Uploading ${uploadPercent(status!)}%` : status!.phase === "saving" ? "Saving..." : "Upload failed"}</span>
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
                onClick={() => uploadInput.current?.click()}>{uploading ? `${activeUpload?.phase === "saving" ? "Saving..." : "Uploading"} ${activeUpload ? uploadStatuses.indexOf(activeUpload) + 1 : 1}/${uploadStatuses.length}` : "Upload"}</button>
                  </div>
                </li>
              </ul>
              {uploads.cleanupWarning && <p className="upload-file-error" role="status">{uploads.cleanupWarning}</p>}
              <p className="admin-help">Loop를 해제하면 한 번 재생 후 마지막 장면을 유지합니다. 새로고침하면 다시 재생됩니다.</p>
              {sectionActions("normalVideo", "Normal")}
              </section>
              <section className="video-source-section" aria-labelledby="day-videos-heading">
                <h3 id="day-videos-heading">24/7 <span className="day-upload-note">(HLS 분할 처리로 Normal보다 업로드 완료까지 시간이 더 걸릴 수 있습니다.)</span></h3>
                <DaySlots initialState={initialDayState} initialUploads={initialUploads} snapshot={saved} busy={busy} visible
                  onSchedule={updateDaySchedule} onBusy={setDayBusy} onSnapshot={updateDaySnapshot} />
                <p className="admin-help">비어 있는 시간대에는 배경만 표시됩니다.</p>
              </section>
              {sectionActions("video", "Videos")}
            </form>
          </aside>
          <div className="admin-account-column">
            <AccountSettings initialUsername={username} />
            <WeatherApiSettings initialStatus={initialWeatherApiStatus} onSaved={() => setWeatherKeyRevision(current => current + 1)} />
            <footer className="app-credits" aria-label="웹앱 크레딧">
              <span className="app-copyright">Copyright © 2026 손주영. All rights reserved.</span>
              <span>Developer: 2b</span>
              <VersionStatus />
            </footer>
          </div>
        </div>
      </div>
    </main>
  );
}
