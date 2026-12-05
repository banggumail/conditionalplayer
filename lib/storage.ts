import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { writeFile, readFile, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export function storagePaths() {
  const dataDir = resolve(process.env.DATA_DIR || "data");
  const uploadDir = resolve(process.env.UPLOAD_DIR || "uploads");
  return { dataDir, uploadDir, databasePath: join(dataDir, "app.sqlite") };
}

const shared = globalThis as typeof globalThis & { __videoDatabases?: Map<string, DatabaseSync> };
const databases = shared.__videoDatabases ??= new Map();

export function getDatabase(): DatabaseSync {
  const { dataDir, uploadDir, databasePath } = storagePaths();
  const existing = databases.get(databasePath);
  if (existing) return existing;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
  const version = db.prepare("PRAGMA user_version").get()?.user_version as number;
  if (version > 7) { db.close(); throw new Error("Database version is newer than this application."); }
  if (version < 1) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS site_settings (
      id TEXT PRIMARY KEY, config TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS uploaded_videos (
      filename TEXT PRIMARY KEY, original_name TEXT NOT NULL, mime TEXT NOT NULL,
      size INTEGER NOT NULL, sha256 TEXT NOT NULL, uploaded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_login_attempts (
      id TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL
    );
    PRAGMA user_version=1;
    COMMIT;
  `);
  if (version < 2) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS admin_account (
      id TEXT PRIMARY KEY, username TEXT NOT NULL, password_hash TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    PRAGMA user_version=2;
    COMMIT;
  `);
  if (version < 3) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS admin_password_display (
      id TEXT PRIMARY KEY, password_hash TEXT NOT NULL, ciphertext TEXT NOT NULL
    );
    PRAGMA user_version=3;
    COMMIT;
  `);
  if (version < 4) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS video_upload_sessions (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
      last_modified INTEGER NOT NULL, fingerprint TEXT NOT NULL UNIQUE, offset INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'uploading', updated_at TEXT NOT NULL
    );
    PRAGMA user_version=4;
    COMMIT;
  `);
  if (version < 5) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS weather_api_settings (
      id TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    PRAGMA user_version=5;
    COMMIT;
  `);
  if (version < 6) {
    const columns = db.prepare("PRAGMA table_info(video_upload_sessions)").all();
    db.exec(`BEGIN IMMEDIATE;
      ${columns.some(column => column.name === "day_hour") ? "" : "ALTER TABLE video_upload_sessions ADD COLUMN day_hour INTEGER;"}
      CREATE TABLE IF NOT EXISTS day_assets (
        id TEXT PRIMARY KEY, hour INTEGER NOT NULL CHECK(hour BETWEEN 0 AND 23), filename TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL DEFAULT 'queued', width INTEGER, height INTEGER, duration REAL, fps TEXT, audio TEXT,
        segments TEXT, progress REAL NOT NULL DEFAULT 0, error TEXT, owner TEXT, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS day_slot_drafts (hour INTEGER PRIMARY KEY CHECK(hour BETWEEN 0 AND 23), asset_id TEXT NOT NULL REFERENCES day_assets(id));
      CREATE TABLE IF NOT EXISTS hls_worker (id TEXT PRIMARY KEY, owner TEXT NOT NULL, heartbeat INTEGER NOT NULL);
      PRAGMA user_version=6; COMMIT;`);
  }
  if (version < 7) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS video_technical_metadata (
      filename TEXT PRIMARY KEY REFERENCES uploaded_videos(filename) ON DELETE CASCADE,
      metadata TEXT NOT NULL
    );
    PRAGMA user_version=7;
    COMMIT;
  `);
  databases.set(databasePath, db);
  return db;
}

export function closeDatabase() {
  const path = storagePaths().databasePath;
  const db = databases.get(path);
  if (db) { db.close(); databases.delete(path); }
}

export type SettingsRow = { config: string; version: number; updated_at: string };
export function readSettingsRow(): SettingsRow | null {
  return getDatabase().prepare("SELECT config, version, updated_at FROM site_settings WHERE id='main'").get() as SettingsRow | undefined ?? null;
}

export function writeSettingsRow(config: string, version: number): SettingsRow | null {
  const updated = new Date().toISOString();
  const db = getDatabase();
  const row = version === 0
    ? db.prepare("INSERT INTO site_settings(id,config,version,updated_at) VALUES('main',?,1,?) ON CONFLICT(id) DO NOTHING RETURNING config,version,updated_at").get(config, updated)
    : db.prepare("UPDATE site_settings SET config=?,version=version+1,updated_at=? WHERE id='main' AND version=? RETURNING config,version,updated_at").get(config, updated, version);
  return row as SettingsRow | undefined ?? null;
}

export const validVideoFilename = (filename: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(mp4|webm)$/.test(filename);
export type StoredVideo = { filename: string; original_name: string; mime: "video/mp4" | "video/webm"; size: number; sha256: string; uploaded_at: string };

export function findVideo(filename: string): StoredVideo | null {
  if (!validVideoFilename(filename)) return null;
  return getDatabase().prepare("SELECT * FROM uploaded_videos WHERE filename=?").get(filename) as StoredVideo | undefined ?? null;
}

export function listVideos(): StoredVideo[] {
  return getDatabase().prepare("SELECT * FROM uploaded_videos ORDER BY uploaded_at DESC, filename").all() as StoredVideo[];
}

export async function importVideo(filename: string, bytes: Uint8Array, name: string, mime: StoredVideo["mime"]) {
  if (!validVideoFilename(filename)) throw new Error("Invalid video filename");
  const db = getDatabase();
  const path = join(storagePaths().uploadDir, filename);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let created = false;
  try { await writeFile(path, bytes, { flag: "wx", mode: 0o600 }); created = true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (createHash("sha256").update(await readFile(path)).digest("hex") !== sha256) throw new Error("Existing upload differs from imported file");
  }
  try {
    db.prepare("INSERT INTO uploaded_videos(filename,original_name,mime,size,sha256,uploaded_at) VALUES(?,?,?,?,?,?) ON CONFLICT(filename) DO NOTHING")
      .run(filename, name, mime, bytes.length, sha256, new Date().toISOString());
  } catch (error) { if (created) await unlink(path); throw error; }
  return { url: `/api/media/${filename}`, name, mime, size: bytes.length, uploadedAt: findVideo(filename)!.uploaded_at };
}

export async function saveVideo(bytes: Uint8Array, name: string, mime: StoredVideo["mime"]) {
  return importVideo(`${randomUUID()}.${mime === "video/mp4" ? "mp4" : "webm"}`, bytes, name, mime);
}

export function consumeLoginAttempt(now = Date.now()): boolean {
  const row = getDatabase().prepare(`
    INSERT INTO admin_login_attempts(id,count,window_start) VALUES('admin',1,?)
    ON CONFLICT(id) DO UPDATE SET
      count=CASE WHEN window_start<=? THEN 1 ELSE count+1 END,
      window_start=CASE WHEN window_start<=? THEN excluded.window_start ELSE window_start END
    RETURNING count
  `).get(now, now - 60_000, now - 60_000);
  return Number(row?.count) <= 10;
}

export type AdminAccount = { username: string; password_hash: string; updated_at: string };

export function readAdminAccount(): AdminAccount | null {
  return getDatabase().prepare("SELECT username,password_hash,updated_at FROM admin_account WHERE id='main'").get() as AdminAccount | undefined ?? null;
}

export function writeAdminAccount(username: string, passwordHash: string, expected?: { username: string; passwordHash: string }): AdminAccount | null {
  const statement = `INSERT INTO admin_account(id,username,password_hash,updated_at) VALUES('main',?,?,?)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username,password_hash=excluded.password_hash,updated_at=excluded.updated_at
    ${expected ? "WHERE admin_account.username=? AND admin_account.password_hash=?" : ""}
    RETURNING username,password_hash,updated_at`;
  const values = [username, passwordHash, new Date().toISOString()];
  if (expected) values.push(expected.username, expected.passwordHash);
  const db = getDatabase();
  const account = db.prepare(statement).get(...values) as AdminAccount | undefined ?? null;
  if (account) db.prepare("DELETE FROM admin_password_display WHERE password_hash<>?").run(account.password_hash);
  return account;
}

export function readPasswordDisplay(): { password_hash: string; ciphertext: string } | null {
  return getDatabase().prepare("SELECT password_hash,ciphertext FROM admin_password_display WHERE id='main'").get() as { password_hash: string; ciphertext: string } | undefined ?? null;
}

export function writePasswordDisplay(ciphertext: string, expected: { username: string; passwordHash: string }): boolean {
  const row = getDatabase().prepare(`
    INSERT INTO admin_password_display(id,password_hash,ciphertext)
    SELECT 'main',?,? WHERE EXISTS(SELECT 1 FROM admin_account WHERE id='main' AND username=? AND password_hash=?)
      OR NOT EXISTS(SELECT 1 FROM admin_account WHERE id='main')
    ON CONFLICT(id) DO UPDATE SET password_hash=excluded.password_hash,ciphertext=excluded.ciphertext
    RETURNING id
  `).get(expected.passwordHash, ciphertext, expected.username, expected.passwordHash);
  return !!row;
}
