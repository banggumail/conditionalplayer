"use client";
import { useState } from "react";
import { useAdminScrollbar } from "../use-admin-scrollbar";

export default function LoginForm({ backgroundColor, accountUpdated }: { backgroundColor: string; accountUpdated: boolean }) {
  useAdminScrollbar(backgroundColor);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "로그인하지 못했습니다.");
      window.location.assign("/admin");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "로그인하지 못했습니다."); }
    finally { setBusy(false); }
  }

  return <main className="admin-shell admin-login" style={{ backgroundColor }}>
    <section className="admin-card login-card">
      <h1>ADMIN</h1>
      {accountUpdated && <p className="admin-notice" role="status">계정을 변경했습니다. 새 정보로 로그인해주세요.</p>}
      <form onSubmit={submit}>
        <label className="admin-field"><span>ID</span><input className="admin-title-input" autoComplete="username" value={username} required maxLength={64} disabled={busy} onChange={event => setUsername(event.target.value)} /></label>
        <label className="admin-field"><span>Password</span><input className="admin-title-input" type="password" autoComplete="current-password" value={password} required maxLength={128} disabled={busy} onChange={event => setPassword(event.target.value)} /></label>
        <button className="admin-primary" type="submit" disabled={busy}>{busy ? "Logging in…" : "Login"}</button>
        {error && <p className="admin-error" role="alert">{error}</p>}
      </form>
    </section>
  </main>;
}
