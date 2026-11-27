import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { verifyPassword, type AdminCredentials } from "./auth.ts";
import { readPasswordDisplay, writePasswordDisplay } from "./storage.ts";

const encryptionKey = (secret: string) => createHash("sha256").update("admin-password-display:v1\0").update(secret).digest();

export function encryptDisplayPassword(password: string, credentials: AdminCredentials): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(credentials.secret), iv);
  cipher.setAAD(Buffer.from(credentials.passwordHash));
  const encrypted = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptDisplayPassword(value: string, credentials: AdminCredentials): string | null {
  if (value.length > 2048) return null;
  try {
    const [version, iv, tag, body, extra] = value.split(".");
    if (version !== "v1" || !iv || !tag || !body || extra !== undefined) return null;
    const nonce = Buffer.from(iv, "base64url"), authTag = Buffer.from(tag, "base64url");
    if (nonce.length !== 12 || authTag.length !== 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(credentials.secret), nonce);
    decipher.setAAD(Buffer.from(credentials.passwordHash)); decipher.setAuthTag(authTag);
    const password = Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
    return password.length > 0 && password.length <= 128 ? password : null;
  } catch { return null; }
}

export async function rememberDisplayPassword(password: string, credentials: AdminCredentials): Promise<boolean> {
  if (!await verifyPassword(password, credentials.passwordHash)) return false;
  return writePasswordDisplay(encryptDisplayPassword(password, credentials), credentials);
}

export async function getDisplayPassword(credentials: AdminCredentials): Promise<string | null> {
  const stored = readPasswordDisplay();
  if (!stored || stored.password_hash !== credentials.passwordHash) return null;
  const password = decryptDisplayPassword(stored.ciphertext, credentials);
  return password && await verifyPassword(password, credentials.passwordHash) ? password : null;
}
