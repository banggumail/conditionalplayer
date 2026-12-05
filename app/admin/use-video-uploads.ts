"use client";
import { useEffect, useRef, useState } from "react";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { UPLOAD_CHUNK_BYTES, type UploadSession } from "@/lib/upload-protocol";
import type { VideoAsset } from "@/lib/site-settings.ts";
import type { VideoActivity } from "@/lib/video-activity.ts";

export type UploadJob = {
  id: string; sessionId?: string; name: string; total: number; lastModified: number; fingerprint?: string;
  loaded: number; confirmed: number; phase: "queued" | "preparing" | "uploading" | "saving" | "complete" | "error";
  error?: string; video?: VideoAsset;
  dayHour?: number;
};
class RequestError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const STOP_STORAGE = "video-admin-stopped-uploads";
const networkMessage = () => navigator.onLine
  ? "연결이 끊겼거나 서버에 연결할 수 없습니다. 연결 상태를 확인한 뒤 Retry를 눌러주세요."
  : "인터넷 연결이 끊겼습니다. 연결 복구 후 Retry를 눌러주세요.";
async function json<T>(url: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000), ...options }); }
  catch { throw new Error(networkMessage()); }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new RequestError(response.status, response.status === 401 ? "로그인이 만료되었습니다. 다시 로그인한 뒤 같은 파일을 선택해주세요." : body.error || `서버 오류 (${response.status}). Retry를 눌러주세요.`);
  return body;
}
async function fingerprint(file: File, dayHour?: number) {
  const hash = sha256.create().update(new TextEncoder().encode(JSON.stringify([file.name, file.size, file.lastModified])));
  if (dayHour !== undefined) hash.update(new TextEncoder().encode(`:day:${dayHour}`));
  hash.update(new Uint8Array(await file.slice(0, 65536).arrayBuffer()));
  hash.update(new Uint8Array(await file.slice(Math.max(0, file.size - 65536)).arrayBuffer()));
  return bytesToHex(hash.digest());
}

export function useVideoUploads(initial: UploadSession[], onComplete: (video: VideoAsset, dayHour?: number) => void, onCancelled: (id: string) => void,
  scope: "normal" | "day" = "normal", onActivity?: (activity: VideoActivity) => void) {
  const stopStorage = scope === "day" ? `${STOP_STORAGE}-day` : STOP_STORAGE;
  const [jobs, setJobs] = useState<UploadJob[]>(() => initial.filter(session => scope === "day" ? session.dayHour !== undefined : session.dayHour === undefined).map(session => ({ id: session.id, sessionId: session.id, name: session.name, total: session.size, dayHour: session.dayHour,
    lastModified: session.lastModified, fingerprint: session.fingerprint, loaded: session.offset, confirmed: session.offset, phase: "error",
    error: "이전 전송이 중단되었습니다. Retry를 누르고 같은 파일을 선택하면 이어서 업로드합니다." })));
  const jobsRef = useRef(jobs), files = useRef(new Map<string, File>()), stopped = useRef(new Set<string>());
  const active = useRef<{ id: string; xhr: XMLHttpRequest } | null>(null), running = useRef(false), mounted = useRef(true), sequence = useRef(0);
  const callbacks = useRef({ onComplete, onCancelled, onActivity });
  useEffect(() => { callbacks.current = { onComplete, onCancelled, onActivity }; }, [onComplete, onCancelled, onActivity]);
  const [uploading, setUploading] = useState(false), [cleanupWarning, setCleanupWarning] = useState("");
  const pendingStops = useRef(new Set<string>()), [pendingStopIds, setPendingStopIds] = useState<string[]>([]);

  function change(update: (current: UploadJob[]) => UploadJob[]) {
    jobsRef.current = update(jobsRef.current);
    if (mounted.current) setJobs(jobsRef.current);
  }
  function patch(id: string, update: Partial<UploadJob>) { change(current => current.map(job => job.id === id ? { ...job, ...update } : job)); }
  const isStopped = (id: string) => stopped.current.has(id) || !mounted.current;
  function persistStops() {
    try { localStorage.setItem(stopStorage, JSON.stringify([...pendingStops.current])); } catch { /* In-memory cleanup still works when storage is unavailable. */ }
    if (mounted.current) setPendingStopIds([...pendingStops.current]);
  }
  async function discardSession(id: string) {
    pendingStops.current.add(id); persistStops();
    try {
      await json(`/api/admin/uploads/${id}`, { method: "DELETE" });
      pendingStops.current.delete(id); persistStops(); callbacks.current.onCancelled(id);
      if (mounted.current && !pendingStops.current.size) setCleanupWarning("");
    } catch (error) {
      if (error instanceof RequestError && error.status === 409) {
        // Stop may arrive after finalization. Restore the completed video for password-confirmed deletion.
        try {
          const session = await json<UploadSession>(`/api/admin/uploads/${id}`);
          if (session.video) {
            pendingStops.current.delete(id); persistStops(); callbacks.current.onComplete(session.video, session.dayHour);
            if (mounted.current) setCleanupWarning("업로드가 이미 완료되었습니다. 삭제하려면 Delete를 누르고 관리자 비밀번호를 입력해주세요.");
            return;
          }
        } catch { /* Retry cleanup when the server is reachable again. */ }
      }
      if (mounted.current) setCleanupWarning("전송은 중단했습니다. 서버의 임시 데이터는 연결이 복구되면 정리합니다.");
    }
  }
  useEffect(() => {
    mounted.current = true;
    try {
      const value: unknown = JSON.parse(localStorage.getItem(stopStorage) || "[]");
      if (Array.isArray(value)) for (const id of value) if (typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)) pendingStops.current.add(id);
    } catch { /* Invalid browser storage never prevents uploading. */ }
    const hidden = pendingStops.current;
    change(current => current.filter(job => !job.sessionId || !hidden.has(job.sessionId)));
    persistStops();
    const cleanup = () => { for (const id of pendingStops.current) void discardSession(id); };
    cleanup(); window.addEventListener("online", cleanup);
    return () => { mounted.current = false; active.current?.xhr.abort(); window.removeEventListener("online", cleanup); };
    // Session restoration and cleanup run once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function sendChunk(job: UploadJob, session: UploadSession, chunk: Blob, checksum: string) {
    return new Promise<UploadSession>((resolve, reject) => {
      const xhr = new XMLHttpRequest(); active.current = { id: job.id, xhr };
      xhr.open("PATCH", `/api/admin/uploads/${session.id}`); xhr.timeout = 0;
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.setRequestHeader("Upload-Offset", String(session.offset)); xhr.setRequestHeader("Upload-Checksum", checksum);
      xhr.upload.onprogress = event => { if (!isStopped(job.id)) patch(job.id, { loaded: Math.min(job.total, session.offset + event.loaded) }); };
      xhr.onload = () => {
        let body;
        try { body = JSON.parse(xhr.responseText); } catch { reject(new Error("서버 응답을 확인할 수 없습니다. Retry를 눌러주세요.")); return; }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new RequestError(xhr.status, xhr.status === 401 ? "로그인이 만료되었습니다. 다시 로그인 후 같은 파일을 선택해주세요." : body.error || `서버 오류 (${xhr.status}). Retry를 눌러주세요.`));
      };
      xhr.onerror = () => reject(new Error(networkMessage()));
      xhr.ontimeout = () => reject(new Error("서버 응답이 지연되고 있습니다. Retry를 눌러주세요."));
      xhr.onabort = () => reject(new Error("전송을 중단했습니다."));
      if (isStopped(job.id)) { reject(new Error("전송을 중단했습니다.")); return; }
      xhr.send(chunk);
    });
  }
  async function run(job: UploadJob) {
    const file = files.current.get(job.id);
    if (!file) throw new Error("Retry를 누르고 원래 파일을 다시 선택해주세요.");
    callbacks.current.onActivity?.({ name: job.name, phase: "uploading" });
    patch(job.id, { phase: "preparing", error: undefined });
    const identity = await fingerprint(file, job.dayHour);
    if (job.fingerprint && identity !== job.fingerprint) throw new Error("원래 파일과 일치하지 않습니다. 같은 파일을 다시 선택해주세요.");
    if (isStopped(job.id)) return;
    let session: UploadSession | undefined;
    if (job.sessionId) {
      try { session = await json<UploadSession>(`/api/admin/uploads/${job.sessionId}`); }
      catch (error) { if (!(error instanceof RequestError && error.status === 404)) throw error; }
    }
    if (!session) session = await json<UploadSession>("/api/admin/uploads", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: file.name, size: file.size, lastModified: file.lastModified, fingerprint: identity, dayHour: job.dayHour }) });
    if (stopped.current.has(job.id)) { void discardSession(session.id); return; }
    if (!mounted.current) return;
    // Selecting a restored file must reuse its existing row, rather than show a second copy.
    change(current => current.filter(candidate => candidate.id === job.id || candidate.sessionId !== session!.id));
    patch(job.id, { sessionId: session.id, fingerprint: identity, loaded: session.offset, confirmed: session.offset, phase: "uploading" });
    while (session.offset < file.size) {
      if (isStopped(job.id)) return;
      const chunk = file.slice(session.offset, Math.min(file.size, session.offset + UPLOAD_CHUNK_BYTES));
      const checksum = bytesToHex(sha256(new Uint8Array(await chunk.arrayBuffer())));
      if (isStopped(job.id)) return;
      session = await sendChunk(job, session, chunk, checksum);
      if (isStopped(job.id)) return;
      patch(job.id, { loaded: session.offset, confirmed: session.offset });
    }
    if (isStopped(job.id)) return;
    patch(job.id, { phase: "saving" }); active.current = null;
    // Hashing a large completed file may take time; completion is intentionally not time limited.
    if (!session.video) session = await json<UploadSession>(`/api/admin/uploads/${session.id}`, { method: "POST", signal: undefined });
    if (stopped.current.has(job.id)) { void discardSession(session.id); return; }
    if (!mounted.current) return;
    if (!session.video) throw new Error("저장 결과를 확인하지 못했습니다. Retry를 눌러주세요.");
    patch(job.id, { phase: "complete", loaded: file.size, confirmed: file.size, video: session.video });
    files.current.delete(job.id); callbacks.current.onComplete(session.video, job.dayHour);
  }
  async function pump() {
    if (running.current || !mounted.current) return;
    running.current = true; setUploading(true);
    try {
      while (mounted.current) {
        const job = jobsRef.current.find(candidate => candidate.phase === "queued");
        if (!job) break;
        try { await run(job); }
        catch (error) {
          if (!isStopped(job.id)) {
            patch(job.id, { phase: "error", loaded: jobsRef.current.find(value => value.id === job.id)?.confirmed ?? 0,
              error: error instanceof Error ? error.message : "업로드하지 못했습니다. Retry를 눌러주세요." });
            callbacks.current.onActivity?.({ name: job.name, phase: "failed" });
          }
        } finally { active.current = null; }
      }
    } finally { running.current = false; if (mounted.current) setUploading(false); }
  }
  function addFiles(selected: File[], dayHour?: number) {
    if (!selected.length) return;
    const additions: UploadJob[] = selected.map(file => {
      const existing = jobsRef.current.find(job => job.phase === "error" && job.name === file.name && job.total === file.size && job.lastModified === file.lastModified && job.dayHour === dayHour);
      const id = existing?.id ?? `local-${Date.now()}-${++sequence.current}`;
      files.current.set(id, file); stopped.current.delete(id);
      const error = !(dayHour === undefined ? /\.(mp4|webm)$/i : /\.mp4$/i).test(file.name) ? dayHour === undefined ? "MP4 또는 WebM 파일을 선택해주세요." : "24시간 슬롯에는 H.264 MP4 파일만 사용할 수 있습니다." : !file.size ? "빈 파일은 업로드할 수 없습니다." : file.name.length > 160 ? "파일 이름을 160자 이하로 줄여주세요." : undefined;
      return { ...existing, id, dayHour, name: file.name, total: file.size, lastModified: file.lastModified, loaded: existing?.confirmed ?? 0, confirmed: existing?.confirmed ?? 0,
        phase: error ? "error" : "queued", error };
    });
    const ids = new Set(additions.map(job => job.id)); change(current => [...additions, ...current.filter(job => !ids.has(job.id))]); void pump();
  }
  function retry(id: string, file?: File): boolean {
    const job = jobsRef.current.find(value => value.id === id); if (!job) return true;
    if (file) {
      if (file.name !== job.name || file.size !== job.total || file.lastModified !== job.lastModified) { patch(id, { error: "원래 파일과 이름·크기·수정 시간이 일치하지 않습니다. 같은 파일을 선택해주세요." }); return true; }
      files.current.set(id, file);
    }
    if (!files.current.has(id)) return false;
    if (!job.total || !/\.(mp4|webm)$/i.test(job.name)) return true;
    stopped.current.delete(id); patch(id, { phase: "queued", error: undefined }); void pump(); return true;
  }
  function stop(id: string) {
    const job = jobsRef.current.find(value => value.id === id); if (!job) return;
    callbacks.current.onActivity?.({ name: job.name, phase: "cancelled" });
    stopped.current.add(id); files.current.delete(id); change(current => current.filter(value => value.id !== id));
    if (active.current?.id === id) active.current.xhr.abort();
    if (job.sessionId) void discardSession(job.sessionId);
  }
  function forgetVideo(url: string) { change(current => current.filter(job => job.video?.url !== url)); }
  return { jobs, uploading, addFiles, retry, stop, forgetVideo, cleanupWarning, pendingStopIds };
}
