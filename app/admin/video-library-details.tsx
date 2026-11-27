"use client";

import { useState } from "react";
import type { VideoAsset } from "@/lib/site-settings";
import VideoMetadata from "./video-metadata";

export default function VideoLibraryDetails({ video }: { video: VideoAsset }) {
  const [metadata, setMetadata] = useState<{ width?: number; height?: number; duration?: number; resolutionStatus?: string }>({ resolutionStatus: "해상도 확인 중…" });

  return <span className="video-library-details">
    <strong className="video-file-name" title={video.name}>{video.name}</strong>
    <VideoMetadata size={video.size} uploadedAt={video.uploadedAt} {...metadata} dateFallback={video.url.startsWith("/videos/") ? "기본 영상" : "업로드 날짜 없음"} />
    <video hidden preload="metadata" src={video.url} muted playsInline aria-hidden="true"
      onLoadedMetadata={event => {
        const { videoWidth, videoHeight, duration } = event.currentTarget;
        setMetadata({ width: videoWidth, height: videoHeight, duration, resolutionStatus: videoWidth && videoHeight ? undefined : "해상도 확인 불가" });
      }}
      onError={() => setMetadata({ resolutionStatus: "해상도 확인 불가" })} />
  </span>;
}
