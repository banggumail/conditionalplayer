"use client";

import { useEffect, useRef, useState } from "react";
import type { UpdateStatus } from "@/lib/update-check";
import { updateProgress, type UpdateJob } from "@/lib/update-progress";

type ServerStatus = UpdateStatus & { commit: string; automatic: { enabled: boolean; reason: string | null }; job: UpdateJob | null };
const pendingKey = "conditionalplayer-update";
const active = (job: UpdateJob | null | undefined) => !!job && !["completed", "failed"].includes(job.phase);

function UpdateDialog({ busy, job, error, enabled, reason, onClose, onUpdate }: {
  busy: boolean; job: UpdateJob | null; error: string; enabled: boolean; reason?: string | null;
  onClose: () => void; onUpdate: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const progress = updateProgress(job);
  return <dialog ref={dialog} className="admin-card update-dialog" aria-labelledby="update-heading" onCancel={event => { event.preventDefault(); onClose(); }}>
    <h2 id="update-heading">{busy ? "업데이트 중" : "업데이트"}</h2>
    <p className="update-intro">{busy ? "완료되면 자동으로 다시 연결됩니다." : "최신 버전으로 업데이트할까요?"}</p>
    <dl className="update-summary">
      <div><dt>일시 중단</dt><dd>영상 재생 · 관리자 접속</dd></div>
      <div><dt>유지</dt><dd>업로드한 영상 · 저장된 설정</dd></div>
      <div><dt>실패 시</dt><dd>이전 버전으로 자동 복구</dd></div>
    </dl>
    {busy && <p className="admin-help">창을 열어두고 기다려주세요. 라즈베리파이는 몇 분 이상 걸릴 수 있습니다.</p>}
    {(busy || job?.phase === "failed" || job?.phase === "completed") && <div className="update-progress" aria-live="polite">
      <div className="update-progress-label"><span>진행률</span><strong>{progress}%</strong></div>
      <progress value={progress} max={100} aria-label="업데이트 진행률" />
      <p className="admin-help">진행률은 단계별로 표시되며 잠시 멈춰 보일 수 있습니다.</p>
    </div>}
    {job && <p role="status">{job.message}</p>}
    {!enabled && reason && <p className="admin-help">{reason}</p>}
    {error && <p className="admin-error" role="alert">{error}</p>}
    <div className="section-save-buttons">
      <button type="button" onClick={onClose}>{busy ? "닫기" : "취소"}</button>
      <button type="button" disabled={busy || !enabled} onClick={onUpdate}>{busy ? "업데이트 중…" : "업데이트"}</button>
    </div>
  </dialog>;
}

export default function VersionStatus() {
  const [update, setUpdate] = useState<ServerStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<string | null>(null);
  const lastCheck = useRef(0);
  const version = process.env.APP_BUILD_VERSION || "1.0.0";
  useEffect(() => {
    const controller = new AbortController();
    try { pending.current = localStorage.getItem(pendingKey); } catch { /* Storage is optional. */ }
    if (pending.current) { setWaiting(true); setOpen(true); }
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
          setUpdate(current => next.status === "unavailable" && current ? { ...next, status: current.status, url: current.url } : next);
          if (active(next.job)) {
            pending.current = next.job!.id; setWaiting(true);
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
  }, []);

  async function install() {
    if (starting || waiting) return;
    setStarting(true); setError("");
    setUpdate(current => current ? { ...current, job: null } : current);
    try {
      const response = await fetch("/api/admin/updates", { method: "POST", signal: AbortSignal.timeout(15_000) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "업데이트를 시작하지 못했습니다.");
      pending.current = result.job.id; setWaiting(true);
      setUpdate(current => current ? { ...current, job: result.job } : current);
      try { localStorage.setItem(pendingKey, result.job.id); } catch { /* Optional. */ }
    } catch (failure) { setError(failure instanceof Error ? failure.message : "서버 연결을 확인해주세요."); }
    finally { lastCheck.current = 0; setStarting(false); }
  }

  const busy = starting || waiting;
  return <>
    <span className="app-version">Version {version}
      {(update?.status === "available" || busy) && <button type="button" className="app-update" onClick={() => { setError(""); setOpen(true); }}>{busy ? "Updating…" : "Update"}</button>}
    </span>
    {open && <UpdateDialog busy={busy} job={update?.job ?? null} error={error} enabled={update?.automatic.enabled ?? false}
      reason={update?.automatic.reason} onClose={() => setOpen(false)} onUpdate={() => void install()} />}
  </>;
}
