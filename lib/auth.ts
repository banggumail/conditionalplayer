import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { readAdminAccount } from "./storage.ts";
import type { AdminCredentials } from "./admin-session.ts";
export { SESSION_COOKIE, SESSION_SECONDS, createSession, verifySession, type AdminCredentials } from "./admin-session.ts";

const derive = promisify(scrypt);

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
