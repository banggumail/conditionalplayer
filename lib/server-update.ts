import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { UPDATE_PHASE_PROGRESS, updateProgress, type UpdateJob, type UpdatePhase } from "./update-progress.ts";
export type { UpdateJob } from "./update-progress.ts";

export const updateInProgress = (job: UpdateJob | null) => !!job && !["completed", "failed"].includes(job.phase);
export const updateDirectory = () => join(resolve(process.env.DATA_DIR || "data"), "updates");

export function writeUpdateFile(name: string, value: unknown) {
  const directory = updateDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${name}-${randomUUID()}`);
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  renameSync(temporary, join(directory, name));
}

export function readUpdateFile<T>(name: string): T | null {
  try { return JSON.parse(readFileSync(join(updateDirectory(), name), "utf8")) as T; }
  catch { return null; }
}

export const readUpdateJob = () => readUpdateFile<UpdateJob>("status.json");

export function reportUpdate(id: string, phase: UpdatePhase, message: string, progress?: number): UpdateJob {
  const previous = readUpdateJob();
  const value = phase === "failed" && previous?.id === id ? updateProgress(previous) : progress ?? UPDATE_PHASE_PROGRESS[phase];
  const job: UpdateJob = { id, phase, message, updatedAt: Date.now(), progress: value };
  job.progress = updateProgress(job);
  writeUpdateFile("status.json", job);
  return job;
}

export function updateSupport() {
  const heartbeat = readUpdateFile<{ token: string; at: number }>("supervisor.json");
  const enabled = process.env.AUTO_UPDATE_ENABLED !== "0" && !!process.env.APP_UPDATE_SUPERVISOR &&
    heartbeat?.token === process.env.APP_UPDATE_SUPERVISOR && Date.now() - heartbeat.at < 15_000;
  return { enabled, reason: enabled ? null : "자동 업데이트는 npm start로 실행한 운영 서버에서 사용할 수 있습니다. 현재 서버의 실행 설정을 확인해주세요." };
}

export function queueServerUpdate(baseCommit: string) {
  if (!updateSupport().enabled) throw new Error("UPDATE_DISABLED");
  if (updateInProgress(readUpdateJob())) throw new Error("UPDATE_BUSY");
  const job: UpdateJob = { id: randomUUID(), phase: "queued", progress: 0, message: "업데이트를 준비하고 있습니다.", updatedAt: Date.now() };
  mkdirSync(updateDirectory(), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(join(updateDirectory(), "request.json"), JSON.stringify({ ...job, baseCommit, token: process.env.APP_UPDATE_SUPERVISOR }), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("UPDATE_BUSY");
    throw error;
  }
  writeUpdateFile("status.json", job);
  return job;
}
