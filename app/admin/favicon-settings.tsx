"use client";
import Image from "next/image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FAVICON_MAX_BYTES, faviconSchema, faviconUrl, type FaviconAsset } from "@/lib/favicon-protocol";
import PasswordDeleteButton from "./password-delete-button";

export default function FaviconSettings({ icon, disabled, onChange, onDelete, onBusy, actions }: {
  icon: FaviconAsset | null; disabled: boolean; onChange: (icon: FaviconAsset) => void;
  onDelete: (password: string) => Promise<void>; onBusy: (busy: boolean) => void; actions: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null), controller = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false), [error, setError] = useState("");
  const callbacks = useRef({ onChange, onBusy });
  useEffect(() => { callbacks.current = { onChange, onBusy }; }, [onChange, onBusy]);
  useEffect(() => () => { controller.current?.abort(); }, []);
  async function upload(file: File) {
    setError("");
    if (file.size > FAVICON_MAX_BYTES) { setError("32MB 이하의 이미지를 선택해주세요."); return; }
    controller.current?.abort(); const request = new AbortController(); controller.current = request;
    setUploading(true); callbacks.current.onBusy(true);
    try {
      const response = await fetch("/api/admin/favicon", { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
        body: file, signal: AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "아이콘을 변환하지 못했습니다.");
      const result = faviconSchema.parse(body);
      if (!request.signal.aborted) callbacks.current.onChange(result);
    } catch (failure) { if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : "이미지를 업로드하지 못했습니다."); }
    finally { if (!request.signal.aborted) { setUploading(false); callbacks.current.onBusy(false); } }
  }
  return <section className="admin-card favicon-card" aria-labelledby="favicon-heading">
    <h2 id="favicon-heading">Favicon <span className="favicon-size-note">48px</span></h2>
    <input ref={input} hidden type="file" accept="image/*,.ico,.heic,.heif,.tif,.tiff,.bmp,.psd" disabled={disabled || uploading}
      onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = ""; }} />
    <div className="favicon-editor">
      <div className="favicon-preview-tile" title={icon?.name ?? "favicon 없음"} aria-label={icon ? undefined : "favicon 없음"}>
        {icon && <Image unoptimized src={faviconUrl(icon, 48)} width={48} height={48} alt="48 × 48 favicon 미리보기" />}
      </div>
      <div className="favicon-controls">
        <button className="video-upload-button admin-action-button" type="button" disabled={disabled || uploading} onClick={() => input.current?.click()}>{uploading ? "Rendering…" : "Upload"}</button>
        <PasswordDeleteButton title="Delete favicon" description="등록된 Favicon과 이미지 파일을 삭제합니다." verify={false} disabled={disabled || uploading || !icon} aria-label="Delete favicon"
          onDelete={async password => { setError(""); await onDelete(password); }} />
        {actions}
        {icon && <p className="favicon-file-name" title={icon.name}>{icon.name}</p>}
      </div>
    </div>
    {error && <p className="admin-error" role="alert">{error}</p>}
  </section>;
}
