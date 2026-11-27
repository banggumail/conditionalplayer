import { cookies } from "next/headers";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { AdminError, assertAdmin, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { getCredentials, verifyPassword, hashPassword, SESSION_COOKIE } from "@/lib/auth.ts";
import { writeAdminAccount, storagePaths, consumeLoginAttempt } from "@/lib/storage.ts";
import { accountSettingsSchema } from "@/lib/account-settings";
import { readUpload } from "@/lib/media.ts";
import { rememberDisplayPassword } from "@/lib/password-display";

export async function PUT(request: Request) {
  try {
    await assertAdmin();
    assertSameOrigin(request);
    let input;
    try { input = JSON.parse(new TextDecoder().decode(await readUpload(request, 4096))); }
    catch { throw new AdminError(400, "계정 정보를 확인해주세요."); }
    const parsed = accountSettingsSchema.safeParse(input);
    if (!parsed.success) throw new AdminError(400, parsed.error.issues[0]?.message ?? "계정 정보를 확인해주세요.");
    const credentials = getCredentials()!;
    if (!consumeLoginAttempt()) throw new AdminError(429, "시도가 많습니다. 1분 후 다시 시도해주세요.");
    const { username, currentPassword, newPassword } = parsed.data;
    if (!await verifyPassword(currentPassword, credentials.passwordHash)) throw new AdminError(400, "현재 비밀번호가 올바르지 않습니다.");
    if (username === credentials.username && !newPassword) throw new AdminError(400, "변경할 아이디 또는 새 비밀번호를 입력해주세요.");
    const hash = newPassword ? hashPassword(newPassword) : credentials.passwordHash;
    if (!writeAdminAccount(username, hash, credentials)) {
      throw new AdminError(409, "계정이 다른 곳에서 변경되었습니다. 다시 로그인해주세요.");
    }
    await rememberDisplayPassword(newPassword || currentPassword, { ...credentials, username, passwordHash: hash }).catch(() => false);
    (await cookies()).set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "strict", path: "/", maxAge: 0,
      secure: process.env.APP_ORIGIN?.startsWith("https://") ?? false });
    await unlink(join(storagePaths().dataDir, "initial-admin-password.txt")).catch(() => {});
    return Response.json({ ok: true, username }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return adminErrorResponse(error); }
}
