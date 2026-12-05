"use client";

import type { VideoAsset } from "@/lib/site-settings";
import VideoMetadata from "./video-metadata";

export default function VideoLibraryDetails({ video }: { video: VideoAsset }) {
  return <span className="video-library-details">
    <strong className="video-file-name" title={video.name}>{video.name}</strong>
    <VideoMetadata size={video.size} uploadedAt={video.uploadedAt} videoUrl={video.url}
      dateFallback={video.url.startsWith("/videos/") ? "기본 영상" : "업로드 날짜 없음"} />
  </span>;
}
