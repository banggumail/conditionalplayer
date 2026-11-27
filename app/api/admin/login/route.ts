import { cookies } from "next/headers";
import { AdminError, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { SESSION_COOKIE, SESSION_SECONDS, getCredentials, verifyPassword, createSession } from "@/lib/auth.ts";
import { consumeLoginAttempt } from "@/lib/storage.ts";
import { readUpload } from "@/lib/media.ts";
import { rememberDisplayPassword } from "@/lib/password-display";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const credentials = getCredentials();
    if (!credentials) throw new AdminError(503, "관리자 계정을 준비해야 합니다. 서버에서 npm run setup을 실행해주세요.");
    let value;
    try { value = JSON.parse(new TextDecoder().decode(await readUpload(request, 2048))); }
    catch { throw new AdminError(400, "로그인 정보를 확인해주세요."); }
    if (typeof value?.username !== "string" || typeof value?.password !== "string" || value.username.length > 64 || value.password.length > 128) {
      throw new AdminError(400, "로그인 정보를 확인해주세요.");
    }
    if (!consumeLoginAttempt()) throw new AdminError(429, "로그인 시도가 많습니다. 1분 후 다시 시도해주세요.");
    const valid = await verifyPassword(value.password, credentials.passwordHash);
    if (!valid || value.username !== credentials.username) throw new AdminError(401, "아이디 또는 비밀번호가 올바르지 않습니다.");
    await rememberDisplayPassword(value.password, credentials).catch(() => false);
    (await cookies()).set(SESSION_COOKIE, createSession(credentials), {
      httpOnly: true, sameSite: "strict", path: "/", maxAge: SESSION_SECONDS,
      secure: process.env.APP_ORIGIN?.startsWith("https://") ?? false,
    });
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return adminErrorResponse(error); }
}
