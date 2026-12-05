import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createSession, SESSION_COOKIE } from "../lib/admin-session.ts";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const serverSource = `import {createServer} from 'node:http'; import {readFileSync} from 'node:fs';
const version=readFileSync('version.txt','utf8');
const server=createServer((request,response)=>{response.setHeader('Content-Type','application/json');response.end(JSON.stringify({settings:{title:version},version:1,pid:process.pid}));});
server.listen(Number(process.env.PORT),'127.0.0.1'); process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;

for (const failure of [null, "build", "boot"] as const) test(`production launcher ${failure ? `recovers and restarts after ${failure} failure` : "installs and reloads its updated supervisor"}`, { timeout: 30_000 }, async () => {
  const fail = failure !== null;
  const root = mkdtempSync(join(tmpdir(), "update-supervisor-")), remote = `${root}-remote.git`, bin = `${root}-bin`;
  const credentials = { username: "admin", passwordHash: `scrypt:${"a".repeat(32)}:${"b".repeat(128)}`, secret: "test-secret".repeat(8) };
  let child: ReturnType<typeof spawn> | undefined, logs = "";
  try {
    const gitBinary = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const git = (...args: string[]) => execFileSync(gitBinary, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    for (const dir of ["scripts", "lib", "data", "uploads", "node_modules/next/dist/bin", ".next"]) mkdirSync(join(root, dir), { recursive: true });
    for (const file of ["scripts/run.mjs", "scripts/serve.mjs", "scripts/update-engine.mjs", "scripts/update-status-server.mjs", "lib/server-update.ts", "lib/update-progress.ts", "lib/admin-session.ts"]) copyFileSync(new URL(`../${file}`, import.meta.url), join(root, file));
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    writeFileSync(join(root, ".gitignore"), "data/\nuploads/\nnode_modules/\n.next/\n.env.local\n.update-backup/\n");
    writeFileSync(join(root, "scripts/setup.mjs"), "import {fileURLToPath} from 'node:url'; export const projectRoot=fileURLToPath(new URL('../',import.meta.url)); export function setup(){};");
    writeFileSync(join(root, "lib/storage.ts"), "export function closeDatabase(){};");
    writeFileSync(join(root, "lib/storage-maintenance.ts"), "import {appendFileSync} from 'node:fs'; export const MAINTENANCE_INTERVAL_MS=100; export function runStorageMaintenance(){appendFileSync('data/maintenance-runs.txt',(process.env.APP_UPDATE_TRIAL||'normal')+'\\n');return null;}");
    copyFileSync(new URL("../lib/update-log.ts", import.meta.url), join(root, "lib/update-log.ts"));
    writeFileSync(join(root, "scripts/hls-worker.mjs"), "setInterval(()=>{},1000);process.on('SIGTERM',()=>process.exit(0));");
    writeFileSync(join(root, "version.txt"), "old");
    git("init", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid");
    git("add", "."); git("commit", "-m", "old"); const base = git("rev-parse", "HEAD");
    writeFileSync(join(root, "version.txt"), "new");
    if (failure === "boot") writeFileSync(join(root, "scripts/serve.mjs"), `throw new Error('fixture startup failure');\n${readFileSync(join(root, "scripts/serve.mjs"), "utf8")}`);
    git("commit", "-am", "new"); git("clone", "--bare", root, remote); git("reset", "--hard", base);
    git("remote", "add", "origin", "https://github.com/banggumail/conditionalplayer.git");
    writeFileSync(join(root, "node_modules/next/package.json"), '{"type":"module"}');
    writeFileSync(join(root, "node_modules/next/dist/bin/next"), serverSource);
    writeFileSync(join(root, ".next/BUILD_ID"), "old");
    writeFileSync(join(root, ".env.local"), "TEST_ONLY=1\n"); writeFileSync(join(root, "uploads/video.mp4"), "media");
    mkdirSync(bin);
    const executable = (name: string, script: string) => writeFileSync(join(bin, name), `#!${process.execPath}\n${script}`, { mode: 0o755 });
    executable("git", `import {spawnSync} from 'node:child_process'; const a=process.argv.slice(2);if(a[0]==='fetch')a.splice(0,a.length,'fetch','--no-tags',process.env.FIXTURE_REMOTE,'main');const r=spawnSync(process.env.REAL_GIT,a,{stdio:'inherit'});process.exit(r.status??1);`);
    executable("npm", `import {mkdirSync,writeFileSync} from 'node:fs';import {join} from 'node:path';
await new Promise(resolve=>setTimeout(resolve,500));
if(process.argv[2]==='ci'){mkdirSync('node_modules/next/dist/bin',{recursive:true});writeFileSync('node_modules/next/package.json','{"type":"module"}');writeFileSync('node_modules/next/dist/bin/next',${JSON.stringify(serverSource)});}
else{if(process.env.FIXTURE_FAIL==='1')process.exit(1);mkdirSync('.next',{recursive:true});writeFileSync('.next/BUILD_ID','new');}`);
    // Executable fixtures live outside the checkout and use .mjs wrappers
    // so Git can be exercised without contacting GitHub.
    for (const name of ["git", "npm"]) {
      const content = readFileSync(join(bin, name), "utf8");
      writeFileSync(join(bin, `${name}.mjs`), content, { mode: 0o755 });
      writeFileSync(join(bin, name), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, `${name}.mjs`)}' "$@"\n`, { mode: 0o755 });
    }
    const socket = createServer(); await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
    const port = (socket.address() as { port: number }).port; await new Promise<void>(resolve => socket.close(() => resolve()));
    child = spawn(process.execPath, ["scripts/run.mjs", "start"], { cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DATA_DIR: join(root, "data"), UPLOAD_DIR: join(root, "uploads"), PORT: String(port), HOST: "127.0.0.1", SESSION_SECRET: credentials.secret, ADMIN_PASSWORD_HASH: credentials.passwordHash, AUTO_UPDATE_ENABLED: "1", GITHUB_REPOSITORY: "banggumail/conditionalplayer", GITHUB_BRANCH: "main", REAL_GIT: gitBinary, FIXTURE_REMOTE: remote, FIXTURE_FAIL: failure === "build" ? "1" : "0" }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.on("data", bytes => logs += bytes); child.stderr?.on("data", bytes => logs += bytes);
    const waitFor = async <T,>(fn: () => Promise<T | false> | T | false): Promise<T> => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) { try { const result = await fn(); if (result) return result as T; } catch { /* Restart in progress. */ } await delay(100); }
      throw new Error(`Supervisor did not finish: ${logs.slice(-2000)}`);
    };
    const heartbeat = () => JSON.parse(readFileSync(join(root, "data/updates/supervisor.json"), "utf8"));
    const first = await waitFor(() => heartbeat());
    await waitFor(async () => { const response = await fetch(`http://127.0.0.1:${port}/api/settings`); return response.ok; });
    const job = { id: randomUUID(), phase: "queued", message: "test", updatedAt: Date.now() };
    writeFileSync(join(root, "data/updates/status.json"), JSON.stringify(job));
    writeFileSync(join(root, "data/updates/request.json"), JSON.stringify({ ...job, token: first.token, baseCommit: base }));
    const observed = new Set<number>();
    const unauthenticatedResponses: number[] = [];
    await waitFor(async () => {
      const current = heartbeat();
      if (current.token !== first.token) return current;
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/admin/updates`, {
          headers: { Cookie: `${SESSION_COOKIE}=${createSession(credentials)}` }, signal: AbortSignal.timeout(1000),
        });
        const status = await response.json();
        if (response.ok && status.job?.id === job.id && typeof status.job.progress === "number") {
          observed.add(status.job.progress);
          unauthenticatedResponses.push((await fetch(`http://127.0.0.1:${port}/api/admin/updates`)).status);
        }
      } catch { /* Port hands over between the app and its status server. */ }
      return false;
    });
    assert.ok(unauthenticatedResponses.length > 0);
    assert.ok(unauthenticatedResponses.every(status => status === 401));
    assert.ok(observed.has(25), "Progress remains authenticated and reachable while dependencies are replaced");
    assert.ok(observed.has(65), "Progress remains reachable during the build");
    const status = JSON.parse(readFileSync(join(root, "data/updates/status.json"), "utf8"));
    assert.equal(status.phase, fail ? "failed" : "completed");
    assert.equal(status.progress, fail ? failure === "build" ? 65 : 95 : 100);
    const response = await waitFor(async () => { const r = await fetch(`http://127.0.0.1:${port}/api/settings`); return r.ok && await r.json(); });
    assert.equal(response.settings.title, fail ? "old" : "new");
    assert.equal(readFileSync(join(root, "uploads/video.mp4"), "utf8"), "media");
    const maintenanceRuns = readFileSync(join(root, "data/maintenance-runs.txt"), "utf8").trim().split("\n");
    assert.ok(maintenanceRuns.length >= 2, "Maintenance must run at startup and on its recurring timer");
    assert.ok(maintenanceRuns.every(run => run === "normal"), "Trial startups must not perform destructive maintenance before update health checks");
  } finally {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>(resolve => { const timer = setTimeout(() => { child?.kill("SIGKILL"); resolve(); }, 5000); child!.once("exit", () => { clearTimeout(timer); resolve(); }); });
    }
    for (const directory of [root, remote, bin]) rmSync(directory, { recursive: true, force: true });
  }
});
