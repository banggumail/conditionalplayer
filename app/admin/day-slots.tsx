"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DayAsset, DayState } from "@/lib/day-protocol";
import { dayDraftSchedule, hourLabel } from "@/lib/day-protocol";
import type { SettingsSnapshot, VideoAsset } from "@/lib/site-settings";
import type { VideoActivity } from "@/lib/video-activity.ts";
import type { UploadSession } from "@/lib/upload-protocol";
import { useVideoUploads } from "./use-video-uploads";
import DeleteVideoDialog from "./delete-video-dialog";
import VideoMetadata from "./video-metadata";
import { useCurrentKoreanHour } from "../use-server-clock";

export default function DaySlots({ initialState, initialUploads, snapshot, busy, visible, onSchedule, onBusy, onSnapshot, onState, onUploaded, onActivity }: {
  initialState: DayState; initialUploads: UploadSession[]; snapshot: SettingsSnapshot; busy: boolean; visible: boolean;
  onSchedule: (schedule: (string | null)[]) => void; onBusy: (busy: boolean) => void;
  onSnapshot: (snapshot: SettingsSnapshot, removed: string, name: string) => void;
  onState?: (state: DayState) => void;
  onUploaded?: (video: VideoAsset, hour: number) => void;
  onActivity?: (activity: VideoActivity) => void;
}) {
  const [state, setState] = useState(initialState), [error, setError] = useState("");
  const { hour: currentHour } = useCurrentKoreanHour();
  const [deletion, setDeletion] = useState<DayAsset | null>(null);
  const [deleting, setDeleting] = useState(false), [working, setWorking] = useState(false);
  const input = useRef<HTMLInputElement>(null), retryInput = useRef<HTMLInputElement>(null);
  const selectedHour = useRef<number>(0), retryTarget = useRef<string | null>(null);
  const assetStates = useRef(new Map(initialState.slots.flatMap(slot => slot.versions.map(asset => [asset.id, asset.state] as const))));
  const handlers = useRef({ onSchedule, onBusy, onSnapshot, onState, onUploaded, onActivity, published: snapshot.settings.daySchedule });
  useEffect(() => { handlers.current = { onSchedule, onBusy, onSnapshot, onState, onUploaded, onActivity, published: snapshot.settings.daySchedule }; }, [onSchedule, onBusy, onSnapshot, onState, onUploaded, onActivity, snapshot.settings.daySchedule]);
  const applyState = useCallback((next: DayState) => {
    for (const slot of next.slots) for (const asset of slot.versions) {
      if (asset.state === "error" && assetStates.current.get(asset.id) !== "error") {
        handlers.current.onActivity?.({ name: asset.video.name, phase: "failed" });
      }
      assetStates.current.set(asset.id, asset.state);
    }
    setState(next);
    handlers.current.onState?.(next);
    handlers.current.onSchedule(dayDraftSchedule(next, handlers.current.published));
  }, []);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/day-videos", { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "시간대 영상을 불러오지 못했습니다.");
      applyState(body);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "목록을 불러오지 못했습니다."); }
  }, [applyState]);
  const uploads = useVideoUploads(initialUploads, (video, hour) => {
    if (hour !== undefined) handlers.current.onUploaded?.(video, hour);
    void refresh();
  }, () => { void refresh(); }, "day", activity => handlers.current.onActivity?.(activity));
  useEffect(() => {
    if (!visible) return;
    const tick = () => { if (!document.hidden) void refresh(); };
    const initial = setTimeout(tick, 0), timer = setInterval(tick, 3000);
    return () => { clearTimeout(initial); clearInterval(timer); };
  }, [refresh, visible]);
  useEffect(() => { handlers.current.onBusy(uploads.uploading || deleting || working); }, [uploads.uploading, deleting, working]);

  async function mutate(action: "retry" | "select", asset: DayAsset) {
    setWorking(true); setError("");
    try {
      const response = await fetch("/api/admin/day-videos", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "select" ? { action, hour: asset.hour, id: asset.id } : { action, id: asset.id }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "처리하지 못했습니다.");
      if (action === "retry") handlers.current.onUploaded?.(asset.video, asset.hour);
      applyState(body);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "처리하지 못했습니다."); }
    finally { setWorking(false); }
  }
  async function remove(password: string) {
    if (!deletion) return;
    setDeleting(true);
    try {
      const response = await fetch("/api/admin/day-videos", { method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletion.id, version: snapshot.version, password }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "삭제하지 못했습니다.");
      handlers.current.onSnapshot(body.snapshot, deletion.id, deletion.video.name); applyState(body);
      uploads.forgetVideo(deletion.video.url); setDeletion(null);
    } finally { setDeleting(false); }
  }
  return <div className="day-slots-panel">
    <p className="day-slots-summary" role="status"><span>KST (UTC+09:00)</span><span className="day-worker-status" data-online={state.workerOnline}>{state.workerOnline ? "HLS worker online" : "HLS worker offline"}</span></p>
    {!state.workerOnline && <p className="admin-help">HLS 작업자가 연결되지 않았습니다. 서버의 npm run worker 실행 상태를 확인해주세요.</p>}
    <input ref={input} hidden type="file" accept="video/mp4,.mp4" onChange={event => {
      const file = event.target.files?.[0]; if (file) { setError(""); uploads.addFiles([file], selectedHour.current); } event.target.value = "";
    }} />
    <input ref={retryInput} hidden type="file" accept="video/mp4,.mp4" onChange={event => {
      const file = event.target.files?.[0]; if (file && retryTarget.current) uploads.retry(retryTarget.current, file); event.target.value = "";
    }} />
    <div className="day-slot-list" role="list" aria-label="24/7 업로드 시간대">
      {state.slots.map(slot => {
        const asset = slot.asset, job = uploads.jobs.find(value => value.dayHour === slot.hour && value.phase !== "complete");
        const current = slot.hour === currentHour;
        const percent = job ? Math.min(100, Math.floor(job.loaded / job.total * 100)) : asset?.progress ?? 0;
        const size = job?.total ?? asset?.video.size;
        const loop = !!asset?.duration && asset.duration < 3600;
        const waitingForSave = asset?.state === "ready" && snapshot.settings.daySchedule[slot.hour] !== asset.id;
        const description = asset?.duration ? `원본 ${Math.floor(asset.duration / 60)}분 ${Math.floor(asset.duration % 60)}초 · ${loop ? "60분까지 자동 반복" : asset.duration > 3600 ? "처음 60분 사용" : "60분 재생"}` : undefined;
        const status = job ? job.phase === "error" ? "Upload failed" : `${job.phase === "queued" ? "Queued" : "Uploading"} ${percent}%`
          : waitingForSave ? "Uploading 100%" : asset && asset.state !== "ready" ? asset.state === "processing" ? `HLS ${Math.floor(percent)}%` : asset.state === "queued" ? "HLS queued" : "Upload failed" : "";
        return <section className="day-slot" role="listitem" key={slot.hour} data-state={job?.phase ?? asset?.state ?? "empty"} data-current={current}
          aria-current={current ? "time" : undefined} aria-label={hourLabel(slot.hour)}>
          <div className="day-slot-heading"><strong className="day-slot-time" title={current ? "현재 시간대 (KST)" : undefined}>{hourLabel(slot.hour)}</strong></div>
          <div className="day-slot-details">
            <span className="video-file-name" title={job?.name ?? asset?.video.name}>{job?.name ?? asset?.video.name ?? "n/a"}</span>
            {size !== undefined && <VideoMetadata size={size} width={asset?.width} height={asset?.height} duration={asset?.duration}
              videoUrl={asset?.state === "ready" ? asset.video.url : undefined} day
              durationTitle={description} loop={loop} uploadedAt={asset?.video.uploadedAt} status={status} />}
          </div>
          {(job || asset?.state === "processing" || waitingForSave) && <progress value={percent} max="100" aria-label={`${slot.hour}시 진행률`} />}
          {(job?.error || asset?.error) && <p className="upload-file-error">{job?.error || asset?.error}</p>}
          <div className="day-slot-actions">
            {job ? <>
              {job.phase === "error" && <button type="button" onClick={() => { if (!uploads.retry(job.id)) { retryTarget.current = job.id; retryInput.current?.click(); } }}>Retry</button>}
              <button type="button" className="upload-stop-button" onClick={() => uploads.stop(job.id)}>Stop</button>
            </> : <>
              {!asset && <button type="button" className="video-upload-button admin-action-button" disabled={busy || working || deleting} aria-label={`Upload ${hourLabel(slot.hour)}`} onClick={() => { selectedHour.current = slot.hour; input.current?.click(); }}>Upload</button>}
              {asset?.state === "error" && <button type="button" disabled={busy} onClick={() => void mutate("retry", asset)}>Retry HLS</button>}
              {asset && <button type="button" className="video-delete-button" disabled={busy || asset.state === "processing"} onClick={() => setDeletion(asset)}>Delete</button>}
            </>}
          </div>
          {slot.versions.length > 1 && <details className="day-slot-history"><summary>Versions ({slot.versions.length})</summary>
            {slot.versions.filter(value => value.id !== asset?.id).map(value => <div key={value.id}>
              <span><span className="day-slot-file-name">{value.video.name}</span> · {value.state}</span>
              {value.state === "ready" && <VideoMetadata size={value.video.size} width={value.width} height={value.height} duration={value.duration}
                uploadedAt={value.video.uploadedAt} videoUrl={value.video.url} day />}
              {value.state === "ready" && <button type="button" disabled={busy} onClick={() => void mutate("select", value)}>Use</button>}
              <button type="button" className="video-delete-button" disabled={busy || value.state === "processing"} onClick={() => setDeletion(value)}>Delete</button>
            </div>)}
          </details>}
        </section>;
      })}
    </div>
    {error && <p className="admin-error" role="alert">{error}</p>}
    {uploads.cleanupWarning && <p className="admin-error" role="alert">{uploads.cleanupWarning}</p>}
    {deletion && createPortal(<DeleteVideoDialog video={deletion.video} busy={deleting} onCancel={() => setDeletion(null)} onDelete={(_video, password) => remove(password)}
      notice={snapshot.settings.daySchedule.includes(deletion.id) ? "적용 중인 시간대에서도 제거됩니다. 해당 시간대에 24/7 영상이 선택되면 배경이 표시됩니다." : undefined} />, document.querySelector(".admin-shell") ?? document.body)}
  </div>;
}
