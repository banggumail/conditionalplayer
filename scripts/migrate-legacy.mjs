import { readFile, copyFile, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, basename } from "node:path";
import { setup } from "./setup.mjs";
import { getDatabase, readSettingsRow, importVideo } from "../lib/storage.ts";
import { settingsSchema } from "../lib/site-settings.ts";

const { envPath, dataDir } = setup();
const backup = join(dataDir, "migration-backup");
if (existsSync('.dev.vars')) {
  const { writeFile } = await import('node:fs/promises');
  let env = await readFile(envPath, 'utf8');
  const old = await readFile('.dev.vars', 'utf8');
  for (const key of ['KMA_SERVICE_KEY', 'SNOW_VIDEO_URL']) {
    const line = old.split(/\r?\n/).find(line => line.startsWith(key + '='));
    if (line && !new RegExp(`^${key}=.+$`, 'm').test(env)) {
      env = env.replace(new RegExp(`^${key}=.*\\n?`, 'm'), '');
      env += line + '\n';
    }
  }
  await writeFile(envPath, env, { mode: 0o600 });
  await copyFile('.dev.vars', join(backup, 'legacy.dev.vars'));
  await rename('.dev.vars', join(backup, 'original.dev.vars'));
}
const snapshot = JSON.parse(await readFile(join(backup, 'settings.snapshot.json'), 'utf8'));
const settings = settingsSchema.parse(snapshot.settings);
const videos = JSON.parse(await readFile(join(backup, 'uploads.json'), 'utf8'));
for (const video of videos) {
  const filename = basename(video.key);
  const bytes = await readFile(join(backup, 'videos', filename));
  const metadata = JSON.parse(video.custom_metadata || '{}');
  const http = JSON.parse(video.http_metadata || '{}');
  let name = metadata.originalName || filename;
  try { name = decodeURIComponent(name); } catch { /* Preserve original text. */ }
  await importVideo(filename, bytes, name, http.contentType === 'video/webm' ? 'video/webm' : 'video/mp4');
}
if (!readSettingsRow()) {
  getDatabase().prepare("INSERT INTO site_settings(id,config,version,updated_at) VALUES('main',?,?,?)")
    .run(JSON.stringify(settings), snapshot.version || 1, snapshot.updatedAt || new Date().toISOString());
}
console.log(JSON.stringify({ migratedVideos: videos.length, settingsPreserved: true, secretValuesPrinted: false }));
