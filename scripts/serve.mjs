import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { setup, projectRoot } from './setup.mjs';
import { closeDatabase } from '../lib/storage.ts';
import { readUpdateFile, readUpdateJob, writeUpdateFile, updateDirectory, updateInProgress, reportUpdate } from '../lib/server-update.ts';
import { commandRunner, performUpdate, recoverUpdate } from './update-engine.mjs';
import { startUpdateStatusServer } from './update-status-server.mjs';
import { runStorageMaintenance, MAINTENANCE_INTERVAL_MS } from '../lib/storage-maintenance.ts';
import { appendUpdateLog } from '../lib/update-log.ts';

const command = process.argv[2];
if (!['dev', 'start'].includes(command)) throw new Error('Expected dev or start.');
process.chdir(projectRoot);
if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const trial = process.env.APP_UPDATE_TRIAL === '1' && process.env.APP_MANAGED_START === '1';
const recovery = command === 'start' && !trial ? await recoverUpdate(projectRoot) : false;
if (recovery) {
  const job = readUpdateJob();
  if (job) reportUpdate(job.id, recovery === 'completed' ? 'completed' : 'failed',
    recovery === 'completed' ? '업데이트가 완료되었습니다.' : '중단된 업데이트를 이전 버전으로 복구했습니다.');
  if (recovery === true) process.exit(75);
}
setup(); closeDatabase();
const automatic = command === 'start' && !trial && process.env.AUTO_UPDATE_ENABLED !== '0' && process.env.APP_MANAGED_START === '1';
const token = automatic ? randomUUID() : '';
if (automatic) process.env.APP_UPDATE_SUPERVISOR = token;
else delete process.env.APP_UPDATE_SUPERVISOR;
const require = createRequire(import.meta.url);
let next, worker, candidate, workerRestart, statusServer, stopping = false, updating = false, polling = false, timer, maintenanceTimer;
process.once('exit', () => { next?.kill('SIGKILL'); worker?.kill('SIGKILL'); candidate?.kill('SIGTERM'); });
const commands = new AbortController();
function report(id, phase, message, progress) { reportUpdate(id, phase, message, progress); }
async function closeStatusServer() {
  const current = statusServer; statusServer = undefined;
  if (current) await current.close();
}
async function showUpdateStatus(commit) {
  await stopServices();
  if (!statusServer) statusServer = await startUpdateStatusServer({ port: Number(process.env.PORT || '5173'), host: process.env.HOST || '0.0.0.0', commit });
}

function startWorker() {
  worker = spawn(process.execPath, ['scripts/hls-worker.mjs'], { stdio: 'inherit', env: process.env });
  worker.once('error', () => console.error('HLS worker could not be started.'));
  worker.once('exit', () => {
    if (trial && !stopping) void shutdown(1);
    else if (!stopping && !updating) workerRestart = setTimeout(startWorker, 5000);
  });
}
function startServices() {
  next = spawn(process.execPath, [require.resolve('next/dist/bin/next'), command,
    '--hostname', process.env.HOST || '0.0.0.0', '--port', process.env.PORT || '5173',
    ...(command === 'dev' ? ['--webpack'] : []), ...process.argv.slice(3)], { stdio: 'inherit', env: process.env });
  next.once('error', () => { if (!updating) void shutdown(1); });
  next.once('exit', code => { if (!stopping && !updating) void shutdown(code ?? 1); });
  startWorker();
}
async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    const force = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.once('exit', () => { clearTimeout(force); resolve(); });
    child.kill('SIGTERM');
  });
}
async function stopServices() {
  clearTimeout(workerRestart);
  await Promise.all([stopChild(candidate), stopChild(next), stopChild(worker)]);
}
function startCandidate() {
  // Run the new supervisor too, so a broken startup script triggers rollback.
  candidate = spawn(process.execPath, ['scripts/serve.mjs', 'start'], {
    stdio: 'inherit', env: { ...process.env, APP_UPDATE_TRIAL: '1' },
  });
  candidate.once('error', () => {});
}
async function shutdown(code = 0) {
  stopping = true; clearInterval(timer); clearInterval(maintenanceTimer);
  await stopServices(); await closeStatusServer(); process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (updating) {
    stopping = true; commands.abort(); clearInterval(timer); clearInterval(maintenanceTimer); void stopServices().then(closeStatusServer).then(() => process.exit(1));
  } else void shutdown();
});

async function healthy() {
  const deadline = Date.now() + 90_000;
  let successes = 0;
  while (!stopping && Date.now() < deadline) {
    if (!candidate || candidate.exitCode !== null || candidate.signalCode !== null) return false;
    try {
      const response = await fetch(`http://127.0.0.1:${process.env.PORT || '5173'}/api/settings`, { signal: AbortSignal.timeout(3000) });
      const value = await response.json();
      if (response.ok && value.settings && typeof value.version === 'number') {
        if (++successes >= 2) return true;
      } else successes = 0;
    } catch { /* New server is still starting. */ }
    await delay(500);
  }
  return false;
}

async function poll() {
  if (polling || stopping) return;
  polling = true;
  try {
    if (updating) return;
    const request = readUpdateFile('request.json');
    if (!request) return;
    unlinkSync(join(updateDirectory(), 'request.json'));
    if (request.token !== token || !/^[a-f0-9-]{36}$/.test(request.id) || Date.now() - request.updatedAt > 60_000) {
      const job = readUpdateJob();
      if (updateInProgress(job)) report(job.id, 'failed', '서버가 다시 시작되었습니다. 업데이트를 다시 요청해주세요.');
      return;
    }
    updating = true;
    mkdirSync(updateDirectory(), { recursive: true, mode: 0o700 });
    const log = join(updateDirectory(), `${request.id}.log`);
    const run = commandRunner(projectRoot, bytes => appendUpdateLog(log, bytes), commands.signal);
    const result = await performUpdate({ root: projectRoot, dataDir: process.env.DATA_DIR || 'data',
      repository: process.env.GITHUB_REPOSITORY || 'banggumail/conditionalplayer', branch: process.env.GITHUB_BRANCH || 'main',
      baseCommit: request.baseCommit, run, stop: () => showUpdateStatus(request.baseCommit),
      start: async () => { await closeStatusServer(); startCandidate(); }, healthy,
      report: (phase, message, progress) => report(request.id, phase, message, progress) });
    if (result.error) appendUpdateLog(log, `\n${result.error.message}\n`);
    if (result.restart) { await stopServices(); await closeStatusServer(); process.exit(75); }
    updating = false;
  } catch (error) {
    console.error('Automatic update failed:', error.message);
    if (updating) { await stopServices(); await closeStatusServer(); process.exit(1); }
  } finally { polling = false; }
}

function maintainStorage() {
  if (trial || stopping || updating) return;
  try {
    const result = runStorageMaintenance();
    if (result && Object.values(result).some(value => Object.values(value).some(count => count > 0))) console.log('Storage maintenance:', JSON.stringify(result));
  } catch { console.error('Storage maintenance could not finish; it will retry at the next scheduled run.'); }
  finally { closeDatabase(); }
}

if (automatic) {
  const job = readUpdateJob();
  if (updateInProgress(job)) report(job.id, 'failed', '서버가 다시 시작되었습니다. 업데이트를 다시 요청해주세요.');
  writeUpdateFile('supervisor.json', { token, at: Date.now() });
  let lastHeartbeat = Date.now();
  timer = setInterval(() => {
    if (Date.now() - lastHeartbeat >= 5000) {
      writeUpdateFile('supervisor.json', { token, at: Date.now() });
      lastHeartbeat = Date.now();
    }
    void poll();
  }, 1000);
}
if (!trial) {
  maintainStorage();
  maintenanceTimer = setInterval(maintainStorage, MAINTENANCE_INTERVAL_MS);
  maintenanceTimer.unref();
}
startServices();
