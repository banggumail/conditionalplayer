"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { videoTechnicalLabels, type VideoTechnicalMetadata } from "@/lib/video-metadata";

const uploadDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function durationLabel(duration: number) {
  const seconds = Math.floor(duration);
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
  const remainder = String(seconds % 60).padStart(2, "0");
  return seconds >= 3600 ? `${String(Math.floor(seconds / 3600)).padStart(2, "0")}:${minutes}:${remainder}` : `${minutes}:${remainder}`;
}

export default function VideoMetadata({ size, width, height, duration, uploadedAt, resolutionStatus, dateFallback, durationTitle, loop, status, videoUrl, day = false }: {
  size: number; width?: number | null; height?: number | null; duration?: number | null; uploadedAt?: string;
  resolutionStatus?: string; dateFallback?: string; durationTitle?: string; loop?: boolean; status?: string;
  videoUrl?: string; day?: boolean;
}) {
  const container = useRef<HTMLSpanElement>(null);
  const [inspection, setInspection] = useState<{ url: string; metadata?: VideoTechnicalMetadata; error?: boolean } | null>(null);
  useEffect(() => {
    if (!videoUrl) return;
    const controller = new AbortController();
    void fetch(`/api/admin/videos/metadata?url=${encodeURIComponent(videoUrl)}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Metadata unavailable");
        return response.json() as Promise<VideoTechnicalMetadata>;
      }).then(metadata => { if (!controller.signal.aborted) setInspection({ url: videoUrl, metadata }); })
      .catch(() => { if (!controller.signal.aborted) setInspection({ url: videoUrl, error: true }); });
    return () => controller.abort();
  }, [videoUrl]);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    let active = true;
    const fit = () => {
      if (!active) return;
      for (const line of element.querySelectorAll<HTMLElement>(".video-metadata-line")) {
        const content = line.firstElementChild as HTMLElement | null;
        if (!content) continue;
        content.style.transform = "";
        const available = line.clientWidth, natural = content.getBoundingClientRect().width;
        if (available > 0 && natural > available) content.style.transform = `scale(${Math.max(0, available - .5) / natural})`;
      }
    };
    fit();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(element);
    window.addEventListener("resize", fit);
    void document.fonts?.ready.then(fit);
    return () => { active = false; observer?.disconnect(); window.removeEventListener("resize", fit); };
  });
  const current = inspection?.url === videoUrl ? inspection : null;
  const metadata = current?.metadata;
  const videoWidth = metadata?.width ?? width, videoHeight = metadata?.height ?? height;
  const videoDuration = duration ?? metadata?.duration;
  const labels = metadata ? videoTechnicalLabels(metadata) : [];
  if (day && metadata?.source === "original") labels[0] = `${metadata.format} → HLS`;
  return <span className="video-metadata" ref={container}>
    {(videoWidth && videoHeight || resolutionStatus || labels.length > 0 || videoUrl) && <span className="video-metadata-line">
    <span className="video-technical-metadata" title={metadata?.source === "hls" ? "HLS에서 확인한 정보입니다. 오디오 비트레이트는 영상 조각의 추정값이며 원본과 다를 수 있습니다." : undefined}>
      {videoWidth && videoHeight ? <span>{videoWidth} × {videoHeight}</span> : resolutionStatus ? <span>{resolutionStatus}</span> : null}
      {labels.map((label, index) => <span key={index}>{label}</span>)}
      {videoUrl && !metadata && <span>{current?.error ? "미디어 정보 확인 불가" : "미디어 정보 확인 중…"}</span>}
    </span>
    </span>}
    <span className="video-metadata-line"><span className="video-file-metadata">
    <span>{(size / 1024 / 1024).toFixed(1)} MB</span>
    {videoDuration !== undefined && videoDuration !== null && Number.isFinite(videoDuration) && videoDuration > 0 && <span className="video-duration" title={durationTitle}>Duration {durationLabel(videoDuration)}{loop && " ↻"}</span>}
    {uploadedAt ? <time dateTime={uploadedAt} title="업로드 날짜 · 한국 시간 (KST)">Uploaded {uploadDate.format(new Date(uploadedAt))}</time> : dateFallback ? <span>{dateFallback}</span> : null}
    {status && <span className="video-processing-status">{status}</span>}
    </span></span>
  </span>;
}
