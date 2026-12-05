import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getDatabase } from "./storage.ts";
import { weatherApiSchema, type WeatherApiStatus } from "./weather-api-schema.ts";

type KeyRow = { ciphertext: string; updated_at: string };
const readKey = () => getDatabase().prepare("SELECT ciphertext,updated_at FROM weather_api_settings WHERE id='kma'").get() as KeyRow | undefined;
function encryptionKey() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("WEATHER_KEY_SECRET_NOT_CONFIGURED");
  return createHash("sha256").update("weather-api-key:v1\0").update(secret).digest();
}

export function getWeatherApiStatus(): WeatherApiStatus {
  const row = readKey();
  const configured = row ? !!row.ciphertext : !!process.env.KMA_SERVICE_KEY?.trim();
  return { configured, source: configured ? row ? "admin" : "environment" : null, updatedAt: row?.updated_at ?? null };
}

export function getWeatherServiceKey(): string | null {
  const row = readKey();
  if (!row) return process.env.KMA_SERVICE_KEY?.trim() || null;
  if (!row.ciphertext) return null;
  const [version, nonce, tag, body, extra] = row.ciphertext.split(".");
  if (version !== "v1" || !nonce || !tag || !body || extra !== undefined) throw new Error("INVALID_WEATHER_KEY");
  const iv = Buffer.from(nonce, "base64url"), authTag = Buffer.from(tag, "base64url");
  if (iv.length !== 12 || authTag.length !== 16) throw new Error("INVALID_WEATHER_KEY");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAAD(Buffer.from("kma-service-key")); decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}

export function saveWeatherServiceKey(serviceKey: string): WeatherApiStatus {
  const input = weatherApiSchema.parse({ serviceKey });
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from("kma-service-key"));
  const encrypted = Buffer.concat([cipher.update(input.serviceKey, "utf8"), cipher.final()]);
  const ciphertext = ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
  getDatabase().prepare(`INSERT INTO weather_api_settings(id,ciphertext,updated_at) VALUES('kma',?,?)
    ON CONFLICT(id) DO UPDATE SET ciphertext=excluded.ciphertext,updated_at=excluded.updated_at`).run(ciphertext, new Date().toISOString());
  return getWeatherApiStatus();
}

export function deleteWeatherServiceKey(): WeatherApiStatus {
  // Keep an empty override so an environment key cannot silently become active again.
  getDatabase().prepare(`INSERT INTO weather_api_settings(id,ciphertext,updated_at) VALUES('kma','',?)
    ON CONFLICT(id) DO UPDATE SET ciphertext='',updated_at=excluded.updated_at`).run(new Date().toISOString());
  return getWeatherApiStatus();
}
