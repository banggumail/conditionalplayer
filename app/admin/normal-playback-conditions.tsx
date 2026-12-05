"use client";

import { useState } from "react";
import { precipitationLabels, type NormalPlaybackCondition, type PlaybackRule, type VideoAsset } from "@/lib/site-settings.ts";
import PasswordDeleteButton from "./password-delete-button";

export default function NormalPlaybackConditions({ conditions, videos, disabled, onChange }: {
  conditions: NormalPlaybackCondition[]; videos: VideoAsset[]; disabled: boolean;
  onChange: (conditions: NormalPlaybackCondition[]) => void;
}) {
  const [temperatures, setTemperatures] = useState<Record<number, string>>({});
  function updateRule(index: number, rule: PlaybackRule) {
    onChange(conditions.map((condition, i) => i === index ? { ...condition, rule } : condition));
  }
  return <fieldset className="condition-controls normal-playback-conditions" disabled={disabled} aria-label="조건별 재생 설정">
    <div className="condition-list">{conditions.map(({ rule, video, source = "normal" }, index) => {
      const label = `조건 ${index + 1}`;
      return <div className="normal-playback-condition" key={index}>
        <div className="normal-condition-heading">
          <strong>Condition {index + 1}</strong>
          <PasswordDeleteButton className="delete-condition" title="Delete condition" description={`Condition ${index + 1}을 삭제합니다.`}
            aria-label={`Delete condition ${index + 1}`} disabled={disabled || conditions.length <= 1}
            onDelete={() => { setTemperatures({}); onChange(conditions.filter((_, i) => i !== index)); }} />
        </div>
        <div className="normal-condition-controls">
          <div className="condition-row">
            <select aria-label={`${label} 종류`} value={rule.type} onChange={event => {
              setTemperatures({});
              updateRule(index, event.target.value === "temperature" ? { type: "temperature", operator: "lte", value: 10 }
                : { type: "precipitation", value: "snow" });
            }}><option value="temperature">기온</option><option value="precipitation">날씨</option></select>
            {rule.type === "temperature" ? <>
              <label className="threshold-field"><input type="number" aria-label={`${label} 기준 온도`} min={-100} max={70} step="0.1" required
                value={temperatures[index] ?? (Number.isFinite(rule.value) ? rule.value : "")}
                onChange={event => {
                  setTemperatures(values => ({ ...values, [index]: event.target.value }));
                  updateRule(index, { ...rule, value: event.target.valueAsNumber });
                }} /><span>°C</span></label>
              <select aria-label={`${label} 온도 비교`} value={rule.operator}
                onChange={event => updateRule(index, { ...rule, operator: event.target.value as "lte" | "gte" })}>
                <option value="lte">이하</option><option value="gte">이상</option>
              </select>
            </> : <select className="weather-select" aria-label={`${label} 날씨`} value={rule.value}
              onChange={event => updateRule(index, { ...rule, value: event.target.value as keyof typeof precipitationLabels })}>
              {rule.value === "dry" && <option value="dry" hidden>강수 없음 (기존 설정)</option>}
              {Object.entries(precipitationLabels).filter(([value]) => value !== "dry").map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>}
          </div>
          <div className="normal-condition-target">
            <label className="admin-field"><span className="sr-only">재생할 영상</span>
              <select aria-label={`${label} 재생 소스`} value={source}
                onChange={event => onChange(conditions.map((condition, i) => i === index ? {
                  ...condition, source: event.target.value as "normal" | "day",
                } : condition))}>
                <option value="normal">Normal</option><option value="day">24/7</option>
              </select>
            </label>
            <label className="admin-field"><span className="sr-only">Normal 영상</span>
              <select aria-label={`${label} Normal 영상`} value={video?.url ?? ""} required={source === "normal"} disabled={disabled || source !== "normal"}
                onChange={event => onChange(conditions.map((condition, i) => i === index ? {
                  ...condition, video: videos.find(item => item.url === event.target.value) ?? null,
                } : condition))}>
                <option value="">영상을 선택해주세요</option>
                {videos.map(item => <option key={item.url} value={item.url}>{item.name}</option>)}
              </select>
            </label>
          </div>
        </div>
      </div>;
    })}</div>
    <button type="button" className="add-condition admin-action-button" aria-label="Add condition" disabled={disabled || conditions.length >= 10}
      onClick={() => onChange([...conditions, { rule: { type: "temperature", operator: "lte", value: 10 }, video: null }])}>＋ Add condition</button>
  </fieldset>;
}
