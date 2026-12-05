export type VideoActivity = { name: string; phase: "uploading" | "complete" | "deleted" | "failed" | "cancelled" };

export function videoActivityMessage(activity: VideoActivity) {
  const messages = { uploading: "Uploading…", complete: "Upload complete.", deleted: "Deleted.",
    failed: "Upload failed.", cancelled: "Upload cancelled." };
  return `${activity.name} — ${messages[activity.phase]}`;
}
