"use client";

import { useEffect, useRef, useState } from "react";
import type { VideoAsset } from "@/lib/site-settings";

export default function DeleteVideoDialog({ video, busy, onDelete, onCancel, notice }: {
  video: VideoAsset; busy: boolean; notice?: string;
  onDelete: (video: VideoAsset, password: string) => Promise<void>;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
    passwordInput.current?.focus();
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    // Portal events still bubble through the React tree into the Videos form.
    event.stopPropagation();
    if (busy || !password) return;
    setError("");
    try { await onDelete(video, password); }
    catch (failure) {
      setError(failure instanceof Error ? failure.message : "영상을 삭제하지 못했습니다.");
      setPassword("");
      requestAnimationFrame(() => passwordInput.current?.focus());
    }
  }

  return <dialog ref={dialog} className="admin-card video-delete-dialog" aria-labelledby="delete-video-heading" aria-describedby="delete-video-description"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <form onSubmit={event => void submit(event)} aria-busy={busy}>
      <h2 id="delete-video-heading">Delete video</h2>
      <p id="delete-video-description"><strong>{video.name}</strong> 영상을 삭제하려면 관리자 비밀번호를 입력해주세요. 삭제한 영상은 복구할 수 없습니다.</p>
      {notice && <p className="admin-help">{notice}</p>}
      <label className="admin-field"><span>Password</span>
        <input ref={passwordInput} className="admin-title-input" type="password" autoComplete="current-password"
          value={password} required maxLength={128} disabled={busy} aria-invalid={!!error} aria-describedby={error ? "delete-video-error" : undefined}
          onChange={event => { setPassword(event.target.value); setError(""); }} />
      </label>
      {error && <p id="delete-video-error" className="admin-error" role="alert">{error}</p>}
      <div className="section-save-buttons">
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        <button className="video-delete-button" type="submit" disabled={busy || !password}>{busy ? "Deleting…" : "Delete"}</button>
      </div>
    </form>
  </dialog>;
}
