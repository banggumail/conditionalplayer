"use client";

import { useEffect, useRef, useState, type ButtonHTMLAttributes } from "react";
import { createPortal } from "react-dom";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "onSubmit" | "type"> & {
  title: string; description: string; verify?: boolean;
  onDelete: (password: string) => void | Promise<void>;
};

function DeleteDialog({ title, description, verify, onDelete, onClose }: Pick<Props, "title" | "description" | "verify" | "onDelete"> & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState(""), [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialog.current?.showModal(); input.current?.focus(); }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault(); event.stopPropagation();
    if (busy || !password) return;
    setBusy(true); setError("");
    try {
      if (verify) {
        const response = await fetch("/api/admin/verify-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "비밀번호를 확인하지 못했습니다.");
      }
      await onDelete(password); onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "삭제하지 못했습니다.");
      setPassword(""); input.current?.focus();
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="admin-card video-delete-dialog" aria-labelledby="password-delete-heading" aria-describedby="password-delete-description"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={event => void submit(event)} aria-busy={busy}>
      <h2 id="password-delete-heading">{title}</h2>
      <p id="password-delete-description">{description} 관리자 비밀번호를 입력해주세요.</p>
      <label className="admin-field"><span>Password</span>
        <input ref={input} className="admin-title-input" type="password" autoComplete="current-password" required maxLength={128}
          value={password} disabled={busy} aria-invalid={!!error} aria-describedby={error ? "password-delete-error" : undefined}
          onChange={event => { setPassword(event.target.value); setError(""); }} />
      </label>
      {error && <p id="password-delete-error" className="admin-error" role="alert">{error}</p>}
      <div className="section-save-buttons">
        <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="video-delete-button" type="submit" disabled={busy || !password}>{busy ? "Deleting…" : "Delete"}</button>
      </div>
    </form>
  </dialog>;
}

export default function PasswordDeleteButton({ title, description, verify = true, onDelete, children = "Delete", className = "video-delete-button", ...props }: Props) {
  const [host, setHost] = useState<Element | null>(null);
  return <>
    <button {...props} type="button" className={className} onClick={event => setHost(event.currentTarget.closest(".admin-shell") ?? document.body)}>{children}</button>
    {host && createPortal(<DeleteDialog title={title} description={description} verify={verify} onDelete={onDelete} onClose={() => setHost(null)} />, host)}
  </>;
}
