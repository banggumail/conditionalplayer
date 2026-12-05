// Full upload/worker/playlist HTTP check in an isolated database, upload folder and Next.js instance.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { createSession, hashPassword, SESSION_COOKIE } from '../lib/auth.ts';
import sharp from 'sharp';

const root = await mkdtemp(join(tmpdir(), 'day-http-check-'));
const dist = `work/day-http-next-${randomUUID()}`;
const originalNextEnv = await readFile('next-env.d.ts', 'utf8');
const reservation = createServer();
await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const base = `http://127.0.0.1:${port}`;
const password = 'isolated-day-test-password';
const credentials = { username: 'day-test', passwordHash: hashPassword(password), secret: 'day-integration-secret'.repeat(4) };
const env = { ...process.env, DATA_DIR: join(root, 'data'), UPLOAD_DIR: join(root, 'uploads'),
  ADMIN_USERNAME: credentials.username, ADMIN_PASSWORD_HASH: credentials.passwordHash, SESSION_SECRET: credentials.secret,
  APP_ORIGIN: base, HOST: '127.0.0.1', PORT: String(port), NEXT_DIST_DIR: dist, KMA_SERVICE_KEY: '', SNOW_VIDEO_URL: '',
  GITHUB_REPOSITORY: 'invalid-test-repository' };
const headers = { Cookie: `${SESSION_COOKIE}=${createSession(credentials)}`, Origin: base, 'Content-Type': 'application/json' };
let logs = '', server, worker;
const start = (args) => {
  const child = spawn(process.execPath, args, { env, cwd: resolve('.'), stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { logs = (logs + data).slice(-16_000); });
  return child;
};
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    const force = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => { clearTimeout(force); resolve(); });
    child.kill('SIGTERM');
  });
}
const request = (path, options = {}) => fetch(`${base}${path}`, { ...options, signal: AbortSignal.timeout(30_000) });
async function waitFor(fn, label, seconds = 60) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; } catch { /* Service or worker is still starting. */ }
    await delay(200);
  }
  throw new Error(`Timed out: ${label}`);
}
const json = async (path, options = {}) => {
  const response = await request(path, { headers, ...options });
  const body = await response.json();
  assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function upload(hour, bytes, name = `${String(hour).padStart(2, '0')}.mp4`) {
  const session = await json('/api/admin/uploads', { method: 'POST', body: JSON.stringify({ name, size: bytes.length, lastModified: 0, fingerprint: hash(randomUUID()), dayHour: hour }) });
  assert.equal(session.dayHour, hour);
  for (let offset = 0; offset < bytes.length; offset += 4 * 1024 * 1024) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + 4 * 1024 * 1024));
    const response = await request(`/api/admin/uploads/${session.id}`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(offset), 'Upload-Checksum': hash(chunk) }, body: chunk });
    assert.equal(response.status, 200);
  }
  await json(`/api/admin/uploads/${session.id}`, { method: 'POST' });
  return session.id;
}
async function ffmpeg(args) {
  await new Promise((resolve, reject) => {
    const child = spawn(env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', ...args], { stdio: 'ignore' });
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error('FFmpeg fixture failed')));
  });
}
let snapshot;
async function publish(update) {
  snapshot = await json('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ settings: { ...snapshot.settings, ...update }, version: snapshot.version }) });
}
try {
  server = start(['node_modules/next/dist/bin/next', 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', String(port)]);
  worker = start(['scripts/hls-worker.mjs']);
  await waitFor(async () => (await request('/api/clock')).ok, 'test server startup');
  assert.equal((await request('/api/admin/day-videos')).status, 401);
  assert.equal((await request('/api/admin/updates')).status, 401);
  assert.equal((await request('/api/admin/updates', { method: 'POST' })).status, 401);
  assert.equal((await request('/api/admin/updates', { method: 'POST', headers: { ...headers, Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await request('/api/admin/updates', { method: 'POST', headers })).status, 409);
  const updateResponse = await request('/api/admin/updates', { headers });
  assert.equal(updateResponse.status, 200);
  assert.equal(updateResponse.headers.get('cache-control'), 'no-store');
  const updateStatus = await updateResponse.json();
  assert.equal(updateStatus.status, 'unavailable');
  assert.equal(updateStatus.automatic.enabled, false);
  assert.equal((await request('/api/admin/day-videos', { method: 'POST', headers: { ...headers, Origin: 'https://untrusted.example' }, body: '{}' })).status, 403);
  const clock = await json('/api/clock'); assert.ok(Math.abs(clock.now - Date.now()) < 5000);
  await waitFor(async () => (await json('/api/admin/day-videos')).workerOnline, 'worker heartbeat');
  snapshot = await json('/api/settings');
  assert.equal(snapshot.settings.video, null);
  await publish({ title: 'Fresh server settings' });
  await publish({ video: null, playbackSources: { normal: false, day: false } });
  assert.equal((await request('/api/admin/favicon', { method: 'POST', body: 'image' })).status, 401);
  assert.equal((await request('/api/admin/favicon', { method: 'POST', headers: { ...headers, Origin: 'https://untrusted.example' }, body: 'image' })).status, 403);
  const image = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="500"><rect width="1000" height="500" fill="tomato"/></svg>');
  const icon = await json('/api/admin/favicon', { method: 'POST', headers: { ...headers, 'Content-Type': 'image/svg+xml', 'X-File-Name': encodeURIComponent('테스트.svg') }, body: image });
  assert.equal(icon.name, '테스트.svg');
  const iconBase = `/api/favicon/${icon.id}`;
  for (const size of [16, 32, 48, 180]) {
    const response = await request(`${iconBase}/${size}.png`); assert.equal(response.status, 200);
    assert.ok(response.headers.get('cache-control').includes('immutable'));
    const info = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    assert.equal(info.width, size); assert.equal(info.height, size);
  }
  const ico = Buffer.from(await (await request(`${iconBase}/favicon.ico`)).arrayBuffer());
  assert.equal(ico.readUInt16LE(4), 3);
  await publish({ favicon: icon });
  const faviconHtml = await (await request('/')).text();
  assert.ok(faviconHtml.includes(`${iconBase}/32.png`));
  assert.ok(!faviconHtml.includes('feTurbulence'));
  const appearance = await (await request('/admin', { headers })).text();
  assert.ok(appearance.includes('class="appearance-row"'));
  assert.ok(appearance.indexOf('id="favicon-heading"') < appearance.indexOf('id="background-heading"'));
  assert.ok(appearance.includes('aria-label="Apply favicon"'));
  assert.ok(!appearance.includes('noise-opacity') && !appearance.includes('노이즈 농도'));
  assert.equal((await request('/api/admin/favicon', { method: 'POST', headers: { ...headers, 'X-File-Name': 'bad.png' }, body: 'invalid image' })).status, 422);
  assert.equal((await json('/api/settings')).settings.favicon.id, icon.id);
  assert.equal((await request(`/api/favicon/${icon.id}/unknown.svg`)).status, 404);
  assert.ok(appearance.includes('aria-label="Delete favicon"'));
  await publish({ favicon: null });
  assert.equal((await json('/api/settings')).settings.favicon, null);
  const clearedFaviconHtml = await (await request('/')).text();
  assert.ok(clearedFaviconHtml.includes('href="data:image/png;base64,'));
  assert.ok(!clearedFaviconHtml.includes('/favicon.svg'));
  const clearedFaviconAdmin = await (await request('/admin', { headers })).text();
  assert.ok(clearedFaviconAdmin.includes('aria-label="favicon 없음"'));
  await publish({ favicon: icon });
  assert.equal((await request('/api/admin/settings', { method: 'PUT', headers, body: JSON.stringify({ settings: { ...snapshot.settings, daySchedule: ['invalid', ...Array(23).fill(null)] }, version: snapshot.version }) })).status, 400);
  assert.equal((await request('/api/admin/uploads', { method: 'POST', headers, body: JSON.stringify({ name: 'bad.webm', size: 10, lastModified: 0, fingerprint: hash('webm'), dayHour: 0 }) })).status, 415);

  const source = join(root, 'one-hour.mp4');
  await ffmpeg(['-f', 'lavfi', '-i', 'color=c=navy:s=160x90:r=1', '-t', '3600', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '2', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', source]);
  const short = join(root, 'short.mp4');
  await ffmpeg(['-i', source, '-t', '7', '-c', 'copy', short]);
  const looped = await upload(0, await readFile(short), 'short-loop.mp4');
  const loopState = await waitFor(async () => { const state = await json('/api/admin/day-videos'); return state.slots[0].asset?.state === 'ready' ? state : null; }, 'short clip looping');
  assert.equal(loopState.slots[0].asset.duration, 7);
  const loopPlaylist = await (await request(`/api/hls/${looped}/index.m3u8`)).text();
  const loopDuration = [...loopPlaylist.matchAll(/#EXTINF:([\d.]+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
  assert.ok(Math.abs(loopDuration - 3600) <= .3);
  const singleSchedule = Array(24).fill(null); singleSchedule[0] = looped;
  await publish({ playbackMode: 'day', daySchedule: singleSchedule });
  assert.deepEqual((await json('/api/settings')).settings.daySchedule, singleSchedule);
  const singlePath = `/api/day-playlist?revision=${encodeURIComponent(singleSchedule.join('.'))}`;
  const singleTimeline = await json(`${singlePath}&format=json`);
  assert.equal(singleTimeline.durations[0], loopDuration);
  assert.equal(singleTimeline.durations[1], 0);
  assert.equal(singleTimeline.offsets.length, 24);
  assert.equal((await request(singlePath)).status, 200);
  assert.equal((await request('/')).status, 200);
  await publish({ playbackMode: 'normal' });
  const invalid = await upload(0, Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]), 'broken.mp4');
  await waitFor(async () => (await json('/api/admin/day-videos')).slots[0].asset?.state === 'error', 'invalid MP4 rejection');
  assert.equal((await request(`/api/hls/${invalid}/index.m3u8`)).status, 404);
  assert.equal((await request(`/api/media/${invalid}.mp4`)).status, 200, 'Failed HLS must retain its source for retry');

  const bytes = await readFile(source), ids = [];
  for (let hour = 0; hour < 23; hour++) ids.push(await upload(hour, bytes));
  await stop(worker);
  ids.push(await upload(23, bytes));
  assert.equal((await json('/api/admin/day-videos')).slots[23].asset.state, 'queued');
  worker = start(['scripts/hls-worker.mjs']);
  const ready = await waitFor(async () => {
    const state = await json('/api/admin/day-videos');
    return state.slots.every(slot => slot.asset?.state === 'ready') ? state : null;
  }, '24 real hourly HLS jobs');
  for (const slot of ready.slots) { assert.equal(slot.asset.width, 160); assert.equal(slot.asset.height, 90); }
  const normal = await json('/api/admin/videos'); assert.ok(!normal.videos.some(video => ids.some(id => video.url.includes(id))));
  for (const id of ids) assert.equal((await request(`/api/media/${id}.mp4`)).status, 404, 'Ready HLS must no longer retain its source');
  assert.equal(ready.slots[0].asset.video.size, bytes.length);
  const admin = await (await request('/admin', { headers })).text();
  assert.equal((admin.match(/aria-label="Upload \d{2}:00/g) || []).length, 0);
  assert.ok(!admin.includes('aria-label="24/7 모드"'));
  assert.ok(admin.includes('id="normal-videos-heading">Normal</h3>'));
  assert.ok(admin.includes('id="day-videos-heading">24/7</h3>'));
  assert.ok(admin.includes('aria-label="Apply conditions"'));
  assert.ok(admin.includes('HLS 처리 완료 후 서버의 원본 파일은 자동 삭제됩니다.'));
  assert.ok((await (await request('/')).text()).includes('data-playback-source="background"'));
  assert.ok(admin.indexOf('class="preview-title"') < admin.indexOf('id="title-heading"'));
  assert.ok(admin.includes('class="admin-videos-column"'));
  assert.ok(!admin.includes('role="switch"'));
  assert.ok(admin.includes('aria-label="Always"'));
  assert.ok(admin.includes('aria-label="Always 재생 소스"'));
  assert.ok(admin.includes('aria-label="Conditional"'));
  assert.ok(!admin.includes('>Replace<') && !admin.includes('>Preview</button>'));
  assert.ok(admin.includes('class="day-slot-list" role="list"'));
  assert.equal((admin.match(/class="day-slot" role="listitem"/g) || []).length, 24);
  assert.ok(admin.includes('class="condition-controls normal-playback-conditions"'));
  assert.ok(!admin.includes('<option value="always"'));

  await publish({ playbackMode: 'day', daySchedule: ids, playbackSources: { normal: false, day: false } });
  const revision = ids.join('.'), path = `/api/day-playlist?revision=${encodeURIComponent(revision)}`;
  const playlist = await (await request(path)).text();
  assert.equal((playlist.match(/#EXTINF:/g) || []).length, 14400);
  assert.equal((playlist.match(/#EXT-X-DISCONTINUITY/g) || []).length, 23);
  const timeline = await json(`${path}&format=json`); assert.equal(timeline.offsets[14], 14 * 3600); assert.equal(timeline.duration, 86400);
  const segment = await request(`/api/hls/${ids[0]}/segment-00000.ts`); assert.equal(segment.status, 200); assert.equal(segment.headers.get('content-type'), 'video/mp2t');
  const segmentBytes = Buffer.from(await segment.arrayBuffer());
  const probe = await new Promise((resolve, reject) => {
    const child = spawn(env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', 'pipe:0'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let result = ''; child.stdout.on('data', data => { result += data; }); child.stdin.end(segmentBytes);
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve(JSON.parse(result)) : reject(new Error('HLS segment probe failed')));
  });
  assert.equal(probe.streams[0].codec_name, 'h264'); assert.equal(probe.streams[0].width, 160); assert.equal(probe.streams[0].height, 90);
  const partial = await request(`/api/hls/${ids[0]}/segment-00000.ts`, { headers: { Range: 'bytes=0-63' } }); assert.equal(partial.status, 206); assert.equal((await partial.arrayBuffer()).byteLength, 64);
  assert.equal((await request(`/api/admin/uploads/${ids[0]}`, { method: 'DELETE', headers })).status, 409);
  const deleteBody = { id: ids[0], version: snapshot.version, password };
  assert.equal((await request('/api/admin/day-videos', { method: 'DELETE', headers, body: JSON.stringify({ ...deleteBody, password: 'wrong' }) })).status, 400);
  assert.equal((await request('/api/admin/videos', { method: 'DELETE', headers, body: JSON.stringify({ url: `/api/media/${ids[0]}.mp4`, version: snapshot.version, password }) })).status, 409);
  await publish({ playbackSources: { normal: true, day: true }, conditionSource: 'day', matchMode: 'all' });
  const enabledHtml = await (await request('/admin', { headers })).text();
  assert.match(enabledHtml, /aria-label="Always"[^>]*checked/);
  assert.match(enabledHtml, /aria-label="Conditional"[^>]*checked/);
  assert.ok(enabledHtml.includes('aria-label="조건 1 재생 소스"'));
  assert.ok(enabledHtml.includes('data-playback-source="normal"'));
  assert.ok(!enabledHtml.includes('class="condition-controls" disabled=""'));
  await publish({ playbackSources: { normal: false, day: true } });
  const singleSourceHtml = await (await request('/admin', { headers })).text();
  assert.ok(singleSourceHtml.includes('aria-label="Always 재생 소스"'));
  assert.ok((await (await request('/')).text()).includes('data-playback-source="background"'));
  const normal1080 = join(root, 'normal-1080.mp4');
  await ffmpeg(['-f', 'lavfi', '-i', 'color=c=navy:s=1920x1080:r=1', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', normal1080]);
  const normalBytes = await readFile(normal1080);
  const normalId = await upload(undefined, normalBytes, 'normal-1080.mp4');
  const normalUpload = await json(`/api/admin/uploads/${normalId}`);
  assert.ok(normalUpload.video);
  assert.equal(hash(new Uint8Array(await (await request(normalUpload.video.url)).arrayBuffer())), hash(normalBytes));
  await publish({ video: normalUpload.video, playbackSources: { normal: true, day: true }, weatherEnabled: false, conditionSource: 'normal' });
  const alwaysNormal = await (await request('/')).text();
  assert.ok(alwaysNormal.includes('data-playback-source="normal"'));
  // The shared video element receives its source after client hydration.
  assert.ok(alwaysNormal.includes(normalUpload.video.url));
  assert.ok(alwaysNormal.includes('aria-label="관람 영상"'));
  const alwaysAdmin = await (await request('/admin', { headers })).text();
  assert.ok(alwaysAdmin.includes('aria-label="Conditional"'));
  assert.ok(alwaysAdmin.includes('aria-label="Normal 영상 선택"'));
  assert.ok(!alwaysAdmin.includes('class="condition-controls normal-playback-conditions"'));
  await publish({ conditionSource: 'day' });
  assert.ok((await (await request('/')).text()).includes('data-playback-source="day"'));
  await publish({ playbackSources: { normal: true, day: false }, weatherEnabled: true });
  assert.ok((await (await request('/')).text()).includes('data-playback-source="background"'));
  await publish({ playbackSources: { normal: false, day: false } });

  const replacement = await upload(0, bytes, 'replacement.mp4');
  assert.equal((await json('/api/settings')).settings.daySchedule[0], ids[0], 'Replacing a draft must preserve published playback');
  await waitFor(async () => (await json('/api/admin/day-videos')).slots[0].asset?.state === 'ready', 'replacement ready');
  const previous = ids[0]; ids[0] = replacement;
  await publish({ daySchedule: ids });
  const removed = await json('/api/admin/day-videos', { method: 'DELETE', body: JSON.stringify({ id: previous, version: snapshot.version, password }) });
  snapshot = removed.snapshot;
  assert.equal((await request(`/api/hls/${previous}/segment-00000.ts`)).status, 404);
  assert.equal((await request(`/api/hls/${replacement}/segment-00000.ts`)).status, 200);
  await publish({ playbackMode: 'normal' });
  assert.deepEqual(snapshot.settings.daySchedule, ids, 'Normal mode must preserve the day schedule');
  assert.equal((await request('/api/day-playlist?revision=old')).status, 409);
  const activeDeletion = await json('/api/admin/day-videos', { method: 'DELETE', body: JSON.stringify({ id: replacement, version: snapshot.version, password }) });
  snapshot = activeDeletion.snapshot;
  assert.equal(snapshot.settings.daySchedule[0], null);
  assert.ok(snapshot.settings.daySchedule[1]);
  assert.equal((await request(`/api/hls/${replacement}/segment-00000.ts`)).status, 404);
  await publish({ daySchedule: Array(24).fill(null) });
  assert.equal((await request('/api/day-playlist?revision=old')).status, 404);
  console.log(JSON.stringify({ status: 'passed', hours: 24, segments: 14400, checks: ['favicon conversion, previews and Apply', 'favicon auth and cache handling', 'background noise removal', 'Normal 1080p resumable upload', 'single-video Apply', 'empty-hour timeline', 'real hourly uploads', 'H.264 validation', 'short clip looping', 'invalid MP4 rejection', 'worker restart recovery', 'ready source cleanup and failed source retention', 'unchanged resolution and source metadata', '24/7 list rendering', 'checkbox routing and matching source selection', 'Condition checkbox disables weather gating', 'continuous HLS timeline', 'range requests', 'password deletion', 'applied slot deletion', 'draft replacement', 'condition routing independent of legacy mode'], isolation: 'Temporary database and upload directory; user data untouched.' }));
} catch (error) {
  console.error(logs.slice(-4000)); throw error;
} finally {
  await stop(worker); await stop(server);
  const config = JSON.parse(await readFile('tsconfig.json', 'utf8'));
  const filtered = config.include.filter(value => !value.startsWith(dist + '/'));
  if (filtered.length !== config.include.length) { config.include = filtered; await writeFile('tsconfig.json', JSON.stringify(config, null, 2) + '\n'); }
  if ((await readFile('next-env.d.ts', 'utf8')).includes(dist)) await writeFile('next-env.d.ts', originalNextEnv);
  await rm(root, { recursive: true, force: true });
  await rm(resolve(dist), { recursive: true, force: true });
}
