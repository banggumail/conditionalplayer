import { createHmac, createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { readAdminAccount } from "./storage.ts";

const derive = promisify(scrypt);
export const SESSION_COOKIE = "video_admin_session";
export const SESSION_SECONDS = 8 * 60 * 60;
export type AdminCredentials = { username: string; passwordHash: string; secret: string };

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const parts = /^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/.exec(hash);
  if (!parts || password.length > 128) return false;
  const result = await derive(password, parts[1], 64) as Buffer;
  return timingSafeEqual(result, Buffer.from(parts[2], "hex"));
}

export function getCredentials(): AdminCredentials | null {
  const account = readAdminAccount();
  const passwordHash = account?.password_hash ?? process.env.ADMIN_PASSWORD_HASH;
  const secret = process.env.SESSION_SECRET;
  if (!passwordHash || !/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash) || !secret || secret.length < 32) return null;
  return { username: account?.username ?? process.env.ADMIN_USERNAME ?? "admin", passwordHash, secret };
}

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

export function allowedOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin || request.headers.get("Sec-Fetch-Site") === "cross-site") return false;
  try {
    const expected = new URL(process.env.APP_ORIGIN || new URL(request.url).origin);
    const actual = new URL(origin);
    if (actual.origin === expected.origin) return true;
    const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
    return loopback.has(expected.hostname) && loopback.has(actual.hostname) &&
      expected.protocol === actual.protocol && expected.port === actual.port;
  } catch { return false; }
}
