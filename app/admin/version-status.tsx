"use client";

import { useEffect, useRef, useState } from "react";
import type { UpdateStatus } from "@/lib/update-check";
import { updateProgress, type UpdateJob } from "@/lib/update-progress";

type ServerStatus = UpdateStatus & { commit: string; automatic: { enabled: boolean; reason: string | null }; job: UpdateJob | null };
const pendingKey = "conditionalplayer-update";
const active = (job: UpdateJob | null | undefined) => !!job && !["completed", "failed"].includes(job.phase);
const previewSteps: Pick<UpdateJob, "phase" | "message">[] = [
  { phase: "queued", message: "업데이트를 준비하고 있습니다." },
  { phase: "preparing", message: "새 코드를 확인하고 있습니다." },
  { phase: "backing-up", message: "현재 버전과 설정을 백업하고 있습니다." },
  { phase: "installing", message: "필요한 파일을 설치하고 있습니다." },
  { phase: "building", message: "새 버전을 빌드하고 있습니다. 잠시 기다려주세요." },
  { phase: "restarting", message: "서버를 다시 시작하고 있습니다." },
  { phase: "completed", message: "업데이트가 완료되었습니다." },
];

function UpdateDialog({ busy, job, error, enabled, reason, latestVersion, notesUrl, onClose, onUpdate }: {
  busy: boolean; job: UpdateJob | null; error: string; enabled: boolean; reason?: string | null;
  latestVersion?: string; notesUrl: string;
  onClose: () => void; onUpdate: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const progress = updateProgress(job);
  return <dialog ref={dialog} className="admin-card update-dialog" aria-labelledby="update-heading" onCancel={event => { event.preventDefault(); onClose(); }}>
    <h2 id="update-heading">{busy ? "Updating…" : "Update"}</h2>
    <p className="update-intro">{busy ? "완료되면 자동으로 다시 연결됩니다." : <>최신 버전 ({latestVersion || "버전 확인 불가"})로 Update 할까요?</>}</p>
    {!busy && <p className="update-notes"><a href={notesUrl} target="_blank" rel="noopener noreferrer">update 내용 보기</a></p>}
    <ul className="update-summary">
      <li>업데이트 중에는 영상 재생과 관리자 접속이 잠시 중단됩니다.</li>
      <li>업로드한 영상과 저장된 설정은 유지됩니다.</li>
      <li>업데이트에 실패하면 이전 버전으로 자동 복구됩니다.</li>
    </ul>
    {busy && <p className="admin-help update-wait-notice">창을 열어두고 기다려주세요. 업데이트 시간은 시스템 성능과 네트워크 환경에 따라 달라질 수 있습니다.</p>}
    {(busy || job?.phase === "failed" || job?.phase === "completed") && <div className="update-progress" aria-live="polite">
      <div className="update-progress-label"><span>진행률</span><strong>{progress}%</strong></div>
      <progress value={progress} max={100} aria-label="업데이트 진행률" />
      <p className="admin-help">진행률은 단계별로 표시되며 잠시 멈춰 보일 수 있습니다.</p>
    </div>}
    {job && <p role="status">{job.message}</p>}
    {!enabled && reason && <p className="admin-help">{reason}</p>}
    {error && <p className="admin-error" role="alert">{error}</p>}
    <div className="section-save-buttons">
      <button className="update-confirm-button" type="button" disabled={busy || !enabled} onClick={onUpdate}>{busy ? "Updating…" : "Update"}</button>
      <button className="update-cancel-button" type="button" onClick={onClose}>{busy ? "Close" : "Cancel"}</button>
    </div>
  </dialog>;
}

export default function VersionStatus() {
  const [update, setUpdate] = useState<ServerStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const [previewStep, setPreviewStep] = useState(-1);
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const lastCheck = useRef(0);
  const version = process.env.APP_BUILD_VERSION || "1.0.0";
  const preview = process.env.NODE_ENV === "development";
  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    try { pending.current = localStorage.getItem(pendingKey); } catch { /* Storage is optional. */ }
    if (pending.current) { setAttemptId(pending.current); setWaiting(true); setOpen(true); }
    let running = false;
    async function refresh() {
      if (running || (document.hidden && !pending.current) || (!pending.current && Date.now() - lastCheck.current < 300_000)) return;
      running = true;
      lastCheck.current = Date.now();
      try {
        const response = await fetch("/api/admin/updates", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
        if (response.status === 401 && pending.current) {
          setError("로그인 세션이 만료되었습니다. 관리자 페이지에 다시 로그인해주세요.");
          setWaiting(false); pending.current = null;
          try { localStorage.removeItem(pendingKey); } catch { /* Optional. */ }
        }
        if (response.ok) {
          const next: ServerStatus = await response.json();
          if (controller.signal.aborted) return;
          setUpdate(current => next.status === "unavailable" && current ? { ...current, ...next, status: current.status } : next);
          if (active(next.job)) {
            pending.current = next.job!.id; setAttemptId(next.job!.id); setWaiting(true);
            try { localStorage.setItem(pendingKey, next.job!.id); } catch { /* Optional. */ }
          } else if (next.job?.id === pending.current) {
            pending.current = null; setWaiting(false);
            try { localStorage.removeItem(pendingKey); } catch { /* Optional. */ }
            if (next.job?.phase === "completed") window.location.reload();
            else if (next.job?.phase === "failed") { setError(next.job.message); setOpen(true); }
          }
        }
      } catch { /* Keep the last known result while disconnected. */ }
      finally { running = false; }
    }
    void refresh();
    const timer = setInterval(refresh, 5000);
    const visible = () => { lastCheck.current = 0; void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [preview]);

  useEffect(() => {
    if (!preview || previewStep < 0) return;
    const timer = setTimeout(() => {
      if (previewStep === previewSteps.length - 1) {
        setPreviewStep(-1); setOpen(false);
      } else setPreviewStep(current => current + 1);
    }, 1200);
    return () => clearTimeout(timer);
  }, [preview, previewStep]);

  async function install() {
    if (starting || waiting) return;
    setStarting(true); setError("");
    setAttemptId(null);
    setUpdate(current => current ? { ...current, job: null } : current);
    try {
      const response = await fetch("/api/admin/updates", { method: "POST", signal: AbortSignal.timeout(15_000) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "업데이트를 시작하지 못했습니다.");
      pending.current = result.job.id; setAttemptId(result.job.id); setWaiting(true);
      setUpdate(current => current ? { ...current, job: result.job } : current);
      try { localStorage.setItem(pendingKey, result.job.id); } catch { /* Optional. */ }
    } catch (failure) { setError(failure instanceof Error ? failure.message : "서버 연결을 확인해주세요."); }
    finally { lastCheck.current = 0; setStarting(false); }
  }

  const previewJob: UpdateJob | null = previewStep < 0 ? null : { id: "preview", ...previewSteps[previewStep], updatedAt: 0 };
  const busy = starting || waiting || (preview && previewStep >= 0);
  // Server status retains the last job across restarts. Terminal history belongs
  // in the dialog only when this client is following that specific attempt.
  const currentJob = update?.job && (active(update.job) || update.job.id === attemptId) ? update.job : null;
  return <>
    <span className="app-version">Version {version}
      {(preview || update?.status === "available" || busy) && <button type="button" className="app-update" onClick={() => { setError(""); if (!busy) setAttemptId(null); setOpen(true); }}>{busy ? "Updating…" : preview ? "Preview Update" : "Update"}</button>}
    </span>
    {open && <UpdateDialog busy={busy} job={preview ? previewJob : currentJob} error={error} enabled={preview || (update?.automatic.enabled ?? false)}
      latestVersion={preview ? version : update?.latestVersion}
      notesUrl={update?.notesUrl || "https://github.com/banggumail/conditionalplayer/blob/main/CHANGELOG.md"}
      reason={preview ? null : update?.automatic.reason} onClose={() => { setOpen(false); setPreviewStep(-1); }}
      onUpdate={() => { if (preview) setPreviewStep(0); else void install(); }} />}
  </>;
}
