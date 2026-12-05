"use client";

import { useState } from "react";
import { weatherApiSchema, type WeatherApiStatus } from "@/lib/weather-api-schema";
import PasswordDeleteButton from "./password-delete-button";

export default function WeatherApiSettings({ initialStatus, onSaved }: { initialStatus: WeatherApiStatus; onSaved: () => void }) {
  const [status, setStatus] = useState(initialStatus);
  const [serviceKey, setServiceKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setError(""); setNotice("");
    const parsed = weatherApiSchema.safeParse({ serviceKey });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "API Key를 확인해주세요."); return; }
    setSaving(true);
    try {
      const response = await fetch("/api/admin/weather-api", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(parsed.data) });
      const body = await response.json() as WeatherApiStatus & { error?: string };
      if (!response.ok) throw new Error(body.error || "API Key를 저장하지 못했습니다.");
      setStatus(body); setServiceKey("");
      setNotice("저장했습니다. 새 API Key로 날씨를 다시 조회합니다."); onSaved();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "API Key를 저장하지 못했습니다."); }
    finally { setSaving(false); }
  }

  async function remove(password: string) {
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/weather-api", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
      const body = await response.json() as WeatherApiStatus & { error?: string };
      if (!response.ok) throw new Error(body.error || "API Key를 삭제하지 못했습니다.");
      setStatus(body); setServiceKey(""); setNotice("API Key를 삭제했습니다."); onSaved();
    } finally { setSaving(false); }
  }

  return <section className="admin-card weather-api-settings" aria-labelledby="weather-api-heading">
    <div className="admin-section-heading weather-api-header">
      <h2 id="weather-api-heading">API Key</h2>
      <p id="weather-api-status" className="weather-api-status" data-configured={status.configured} role="status">{status.configured ? "API Key 등록됨" : "API Key 미등록"}</p>
    </div>
    <form onSubmit={event => void save(event)}>
      <label className="admin-field"><span>API Key</span>
        <input className="admin-title-input" type="password" autoComplete="off" spellCheck={false} maxLength={2048} required disabled={saving}
          placeholder="새 API Key 입력" value={serviceKey} aria-describedby="weather-api-status weather-api-help" onChange={event => { setServiceKey(event.target.value); setError(""); setNotice(""); }} />
      </label>
      <div className="section-save-buttons weather-api-actions">
        <button className="admin-save-button" type="submit" disabled={saving || !serviceKey.trim()} aria-label="Apply weather API key">{saving ? "Applying…" : "Apply"}</button>
        <PasswordDeleteButton title="Delete API Key" description="등록된 API Key를 삭제합니다." verify={false}
          aria-label="Delete weather API key" disabled={saving || !status.configured} onDelete={remove} />
      </div>
      {error && <p className="admin-error" role="alert">{error}</p>}
      {notice && <p className="admin-notice" role="status">{notice}</p>}
      <div id="weather-api-help">
        {!status.configured && <p className="admin-help">API Key를 발급받아 입력한 뒤 Apply를 눌러주세요.</p>}
        <a className="admin-secondary-link weather-api-issue-link" href="https://www.data.go.kr/data/15084084/openapi.do" target="_blank" rel="noopener noreferrer">API Key 발급받기</a>
        <p className="admin-help">* 공공데이터포털에서 기상청 날씨 API를 신청하고 인증키를 발급받을 수 있습니다.</p>
      </div>
    </form>
  </section>;
}
