import { cookies } from "next/headers";
import { SESSION_COOKIE, getCredentials, verifySession, allowedOrigin } from "./auth.ts";
import { verifyPassword } from "./auth.ts";
import { consumeLoginAttempt } from "./storage.ts";
import { DayError } from "./day-store.ts";
import { readUpdateJob, updateInProgress } from "./server-update.ts";

export class AdminError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function isAdmin(): Promise<boolean> {
  const credentials = getCredentials();
  if (!credentials) return false;
  return verifySession((await cookies()).get(SESSION_COOKIE)?.value, credentials);
}

export async function assertAdmin() {
  if (!await isAdmin()) throw new AdminError(401, "관리자로 로그인해주세요.");
}

export function assertSameOrigin(request: Request) {
  if (!allowedOrigin(request)) {
    throw new AdminError(403, "허용되지 않은 요청입니다. 관리자 페이지에서 다시 시도해주세요.");
  }
  if (updateInProgress(readUpdateJob())) throw new AdminError(503, "서버 업데이트 중입니다. 완료 후 다시 시도해주세요.");
}

export function adminErrorResponse(error: unknown) {
  const status = error instanceof AdminError || error instanceof DayError ? error.status : 500;
  const message = error instanceof AdminError || error instanceof DayError ? error.message : "저장하지 못했습니다. 잠시 후 다시 시도해주세요.";
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function assertAdminPassword(password: string) {
  const credentials = getCredentials();
  if (!credentials) throw new AdminError(401, "다시 로그인해주세요.");
  if (!consumeLoginAttempt()) throw new AdminError(429, "시도가 많습니다. 1분 후 다시 시도해주세요.");
  if (!await verifyPassword(password, credentials.passwordHash)) throw new AdminError(400, "비밀번호가 올바르지 않습니다.");
  const current = getCredentials();
  if (current?.passwordHash !== credentials.passwordHash || current?.username !== credentials.username) throw new AdminError(401, "관리자 계정이 변경되었습니다. 다시 로그인해주세요.");
}
