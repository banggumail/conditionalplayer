export const UPDATE_PHASE_PROGRESS = {
  queued: 0,
  preparing: 5,
  "backing-up": 15,
  installing: 25,
  building: 65,
  restarting: 95,
  completed: 100,
  failed: 0,
} as const;

export type UpdatePhase = keyof typeof UPDATE_PHASE_PROGRESS;
export type UpdateJob = { id: string; phase: UpdatePhase; message: string; updatedAt: number; progress?: number };

// Percentages are confirmed stage milestones, not elapsed-time estimates.
// Legacy status files without a percentage still have a useful display value.
export function updateProgress(job: UpdateJob | null | undefined): number {
  if (!job) return 0;
  if (job.phase === "completed") return 100;
  const value = typeof job.progress === "number" && Number.isFinite(job.progress)
    ? job.progress : UPDATE_PHASE_PROGRESS[job.phase] ?? 0;
  return Math.max(0, Math.min(99, Math.round(value)));
}
