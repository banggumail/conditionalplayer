export type VideoProbe = {
  format?: { format_name?: string; duration?: string };
  streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number;
    avg_frame_rate?: string; sample_rate?: string; channels?: number; channel_layout?: string; bit_rate?: string }>;
};
export type VideoTechnicalMetadata = {
  width: number | null; height: number | null; duration: number | null; format: string;
  videoCodec: string | null; frameRate: number | null; source: "original" | "hls";
  audio: Array<{ codec: string | null; sampleRate: number | null; channels: number | null;
    layout: string | null; bitrate: number | null }>;
};
const positive = (value: unknown) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;

export function parseVideoMetadata(probe: VideoProbe, source: VideoTechnicalMetadata["source"] = "original"): VideoTechnicalMetadata {
  const video = probe.streams?.find(stream => stream.codec_type === "video");
  if (!video) throw new Error("영상 스트림을 찾을 수 없습니다.");
  const formats = probe.format?.format_name?.split(",") ?? [];
  const [numerator, denominator] = (video.avg_frame_rate ?? "").split("/").map(Number);
  return { width: positive(video.width), height: positive(video.height), duration: positive(probe.format?.duration),
    format: formats.includes("mp4") ? "MP4" : formats.includes("webm") ? "WebM" : formats.includes("mpegts") ? "MPEG-TS" : formats[0] ?? "형식 확인 불가",
    videoCodec: video.codec_name ?? null, frameRate: positive(numerator / denominator), source,
    audio: (probe.streams ?? []).filter(stream => stream.codec_type === "audio").map(stream => ({
      codec: stream.codec_name ?? null, sampleRate: positive(stream.sample_rate), channels: positive(stream.channels),
      layout: stream.channel_layout ?? null, bitrate: positive(stream.bit_rate),
    })) };
}

export function videoTechnicalLabels(metadata: VideoTechnicalMetadata): string[] {
  const codec = (value: string | null) => value === "h264" ? "H.264" : value === "hevc" ? "H.265" : value?.toUpperCase() ?? "코덱 확인 불가";
  const labels = [metadata.source === "hls" ? "MP4 → HLS" : metadata.format, codec(metadata.videoCodec)];
  if (metadata.frameRate) labels.push(`${Number(metadata.frameRate.toFixed(3))} fps`);
  if (!metadata.audio.length) return [...labels, "No audio"];
  metadata.audio.forEach((audio, index) => {
    const channels = audio.channels === 2 ? "Stereo 2ch" : audio.channels === 1 ? "Mono 1ch"
      : audio.channels ? `${audio.layout ? `${audio.layout} ` : ""}${audio.channels}ch` : "채널 확인 불가";
    labels.push((metadata.audio.length > 1 ? `Track ${index + 1}: ` : "") + [codec(audio.codec),
      audio.sampleRate ? `${audio.sampleRate / 1000} kHz` : "샘플레이트 확인 불가", channels,
      audio.bitrate ? `${metadata.source === "hls" ? "≈" : ""}${Math.round(audio.bitrate / 1000)} kbps` : "비트레이트 확인 불가"].join(" · "));
  });
  labels.push(`${metadata.audio.length} ${metadata.audio.length === 1 ? "track" : "tracks"}`);
  return labels;
}
