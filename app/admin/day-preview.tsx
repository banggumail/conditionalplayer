"use client";
import HourlyVideo from "../hourly-video";

export default function DayPreview({ schedule, onReady, onError }: { schedule: (string | null)[]; onReady: () => void; onError: () => void }) {
  return <HourlyVideo schedule={schedule} enabled label="현재 시간대 24시간 영상 미리보기" onReady={onReady} onError={onError}
    empty={<span className="browser-empty-video" aria-label="현재 시간대 영상이 없거나 서버 시각 동기화 중입니다." />} />;
}
