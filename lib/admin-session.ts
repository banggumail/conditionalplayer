// Dependency-free session verification is also used while npm replaces node_modules.
import { createHmac, createHash, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "video_admin_session";
export const SESSION_SECONDS = 8 * 60 * 60;
export type AdminCredentials = { username: string; passwordHash: string; secret: string };

const credentialVersion = (credentials: AdminCredentials) => createHash("sha256").update(credentials.passwordHash).digest("hex");

export function createSession(credentials: AdminCredentials, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({
    username: credentials.username, issued: now, expires: now + SESSION_SECONDS * 1000,
    version: credentialVersion(credentials),
  })).toString("base64url");
  return `${body}.${createHmac("sha256", credentials.secret).update(body).digest("base64url")}`;
}

export function verifySession(token: string | undefined, credentials: AdminCredentials, now = Date.now()): boolean {
  if (!token || token.length > 2048) return false;
  try {
    const [body, signature, extra] = token.split(".");
    if (!body || !signature || extra !== undefined) return false;
    const expected = createHmac("sha256", credentials.secret).update(body).digest();
    const received = Buffer.from(signature, "base64url");
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) return false;
    const value = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return value.username === credentials.username && value.version === credentialVersion(credentials) &&
      Number.isSafeInteger(value.issued) && Number.isSafeInteger(value.expires) &&
      value.issued <= now && now < value.expires && value.expires - value.issued === SESSION_SECONDS * 1000;
  } catch { return false; }
}

