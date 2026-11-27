const uploadDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function durationLabel(duration: number) {
  const seconds = Math.floor(duration);
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
  const remainder = String(seconds % 60).padStart(2, "0");
  return seconds >= 3600 ? `${String(Math.floor(seconds / 3600)).padStart(2, "0")}:${minutes}:${remainder}` : `${minutes}:${remainder}`;
}

export default function VideoMetadata({ size, width, height, duration, uploadedAt, resolutionStatus, dateFallback, durationTitle, loop, status }: {
  size: number; width?: number | null; height?: number | null; duration?: number | null; uploadedAt?: string;
  resolutionStatus?: string; dateFallback?: string; durationTitle?: string; loop?: boolean; status?: string;
}) {
  return <span className="video-metadata">
    {width && height ? <span>{width} × {height}</span> : resolutionStatus ? <span>{resolutionStatus}</span> : null}
    <span>{(size / 1024 / 1024).toFixed(1)} MB</span>
    {duration !== undefined && duration !== null && Number.isFinite(duration) && duration > 0 && <span className="video-duration" title={durationTitle}>Duration {durationLabel(duration)}{loop && " ↻"}</span>}
    {uploadedAt ? <time dateTime={uploadedAt} title="업로드 날짜 · 한국 시간 (KST)">Uploaded {uploadDate.format(new Date(uploadedAt))}</time> : dateFallback ? <span>{dateFallback}</span> : null}
    {status && <span className="video-processing-status">{status}</span>}
  </span>;
}
