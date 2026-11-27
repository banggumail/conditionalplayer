"use client";

import { useEffect, useRef, useState } from "react";
import { accountSettingsSchema } from "@/lib/account-settings";

type AccountTarget = "username" | "password";

export default function AccountSettings({ initialUsername }: { initialUsername: string }) {
  const [username, setUsername] = useState(initialUsername);
  const [editingUsername, setEditingUsername] = useState(false);
  const usernameInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [passwordLoaded, setPasswordLoaded] = useState(false);
  const [hasStoredPassword, setHasStoredPassword] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [editingPassword, setEditingPassword] = useState(false);
  const newPasswordInput = useRef<HTMLInputElement>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState<AccountTarget | null>(null);
  const [errors, setErrors] = useState<Partial<Record<AccountTarget, string>>>({});
  const busy = saving !== null;

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/admin/account/password", { cache: "no-store", signal: controller.signal });
        const body = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok && typeof body.password === "string" && body.password.length) {
          setCurrentPassword(body.password); setHasStoredPassword(true);
        }
      } catch { /* A legacy account can still enter its current password manually. */ }
      finally { if (!controller.signal.aborted) setPasswordLoaded(true); }
    })();
    return () => controller.abort();
  }, []);

  function clearError(target: AccountTarget) { setErrors(current => ({ ...current, [target]: "" })); }

  async function save(event: React.SyntheticEvent, target: AccountTarget) {
    event.preventDefault();
    if (busy || !passwordLoaded) return;
    if ((target === "username" && !editingUsername) || (target === "password" && !editingPassword)) return;
    clearError(target);
    const parsed = accountSettingsSchema.safeParse({
      username: target === "username" ? username : initialUsername, currentPassword,
      newPassword: target === "password" ? newPassword : "", confirmPassword: target === "password" ? confirmPassword : "",
    });
    if (!parsed.success) {
      setErrors(current => ({ ...current, [target]: parsed.error.issues[0]?.message ?? "입력을 확인해주세요." }));
      if (!currentPassword) passwordInput.current?.focus();
      return;
    }
    setSaving(target);
    try {
      const response = await fetch("/api/admin/account", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(parsed.data) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "계정을 변경하지 못했습니다.");
      setShowCurrentPassword(false);
      window.location.assign("/admin/login?accountUpdated=1");
    } catch (failure) { setErrors(current => ({ ...current, [target]: failure instanceof Error ? failure.message : "계정을 변경하지 못했습니다." })); }
    finally { setSaving(null); }
  }

  return <section className="admin-card account-settings" aria-labelledby="account-heading">
    <h2 id="account-heading">Account</h2>
    <form className="account-username-form" aria-label="ID settings" onSubmit={event => void save(event, "username")}>
      <div className="admin-field">
        <label htmlFor="account-username">ID</label>
        <div className="account-input-row">
          <input ref={usernameInput} id="account-username" className="admin-title-input" autoComplete="username" value={username}
            readOnly={!editingUsername} required maxLength={64} disabled={busy} onChange={event => { setUsername(event.target.value); clearError("username"); }} />
          <div className="account-username-actions">
            {editingUsername ? <>
              <button className="admin-save-button" type="submit" disabled={busy || !passwordLoaded || username === initialUsername} aria-label="Apply username">{saving === "username" ? "Applying…" : "Apply"}</button>
              <button className="account-action-cancel" type="button" disabled={busy} aria-label="Cancel username change"
                onClick={() => { setUsername(initialUsername); setEditingUsername(false); clearError("username"); }}>Cancel</button>
            </> : <button className="admin-action-button" type="button" disabled={busy} aria-label="Change username" aria-controls="account-username" onClick={() => {
              clearError("username"); setEditingUsername(true); usernameInput.current?.focus(); usernameInput.current?.select();
            }}>Change</button>}
          </div>
        </div>
      </div>
      {errors.username && <p className="admin-error" role="alert">{errors.username}</p>}
    </form>
    <form className="account-password-form" aria-label="Password settings" onSubmit={event => void save(event, "password")}>
      <div className="admin-field account-password-display">
        <label htmlFor="account-current-password">Password</label>
        <div className="account-input-row">
          <input ref={passwordInput} id="account-current-password" className="admin-title-input" type={showCurrentPassword ? "text" : "password"}
            autoComplete="current-password" placeholder={passwordLoaded ? "****" : "Loading..."} value={currentPassword}
            readOnly={hasStoredPassword} required maxLength={128} disabled={busy || !passwordLoaded}
            onChange={event => { setCurrentPassword(event.target.value); if (!event.target.value) setShowCurrentPassword(false); }} />
          <button type="button" disabled={busy || !currentPassword} aria-pressed={showCurrentPassword}
            aria-label={showCurrentPassword ? "Hide password" : "Show password"}
            onClick={() => setShowCurrentPassword(value => !value)}>{showCurrentPassword ? "Hide" : "Show"}</button>
        </div>
      </div>
      {passwordLoaded && !hasStoredPassword && <p className="admin-help account-password-hint">다시 로그인하면 비밀번호가 자동으로 입력됩니다.</p>}
      {editingPassword && <div className="account-password-editor">
        <label className="admin-field"><span>New Password</span><input ref={newPasswordInput} id="account-new-password" className="admin-title-input" type="password" autoComplete="new-password"
          value={newPassword} required minLength={4} maxLength={128} disabled={busy} onChange={event => { setNewPassword(event.target.value); clearError("password"); }} /></label>
        <label className="admin-field"><span>Confirm Password</span><input id="account-confirm-password" className="admin-title-input" type="password" autoComplete="new-password"
          value={confirmPassword} required minLength={4} maxLength={128} disabled={busy} onChange={event => { setConfirmPassword(event.target.value); clearError("password"); }} /></label>
      </div>}
      <div className="account-password-actions">
        {editingPassword ? <>
          <button className="admin-save-button" type="submit" disabled={busy || !passwordLoaded || !newPassword || !confirmPassword} aria-label="Apply password">{saving === "password" ? "Applying…" : "Apply"}</button>
          <button className="account-action-cancel" type="button" disabled={busy} aria-label="Cancel password change" onClick={() => {
            setNewPassword(""); setConfirmPassword(""); setEditingPassword(false); clearError("password");
          }}>Cancel</button>
        </> : <button className="admin-action-button" type="button" disabled={busy} aria-label="Change password" aria-expanded={editingPassword} aria-controls="account-new-password account-confirm-password" onClick={() => {
          clearError("password"); setEditingPassword(true);
          requestAnimationFrame(() => newPasswordInput.current?.focus());
        }}>Change</button>}
      </div>
      {errors.password && <p className="admin-error" role="alert">{errors.password}</p>}
    </form>
  </section>;
}
