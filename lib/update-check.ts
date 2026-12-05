export type UpdateStatus = {
  status: "available" | "current" | "unavailable";
  url?: string;
  latestVersion?: string;
  notesUrl?: string;
};

type UpdateOptions = { repository: string; branch: string; commit: string; token?: string };

export async function checkForUpdate(options: UpdateOptions, request: typeof fetch = fetch): Promise<UpdateStatus> {
  const { repository, branch, commit, token } = options;
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repository) || !branch || !/^[a-f0-9]{40}$/.test(commit)) {
    return { status: "unavailable" };
  }
  const comparison = `${commit}...${encodeURIComponent(branch)}`;
  try {
    const response = await request(`https://api.github.com/repos/${repository}/compare/${comparison}`, {
      headers: {
        Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      cache: "no-store", signal: AbortSignal.timeout(5000), redirect: "error",
    });
    if (!response.ok) return { status: "unavailable" };
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("status" in result) || !("ahead_by" in result)) return { status: "unavailable" };
    const { status, ahead_by: ahead } = result;
    if (!["ahead", "behind", "identical", "diverged"].includes(String(status)) || typeof ahead !== "number" || !Number.isSafeInteger(ahead) || ahead < 0) return { status: "unavailable" };
    if (!(ahead > 0 && (status === "ahead" || status === "diverged"))) return { status: "current" };
    const update: UpdateStatus = {
      status: "available", url: `https://github.com/${repository}/compare/${comparison}`,
      notesUrl: `https://github.com/${repository}/blob/${encodeURIComponent(branch)}/CHANGELOG.md`,
    };
    try {
      const manifest = await request(`https://api.github.com/repos/${repository}/contents/package.json?ref=${encodeURIComponent(branch)}`, {
        headers: {
          Accept: "application/vnd.github.raw+json", "X-GitHub-Api-Version": "2026-03-10",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        cache: "no-store", signal: AbortSignal.timeout(5000), redirect: "error",
      });
      if (manifest.ok) {
        const data: unknown = await manifest.json();
        if (data && typeof data === "object" && "version" in data && typeof data.version === "string" && /^\d+\.\d+\.\d+$/.test(data.version)) {
          update.latestVersion = data.version;
        }
      }
    } catch { /* An unavailable version label must not hide a confirmed update. */ }
    return update;
  } catch { return { status: "unavailable" }; }
}

export function createUpdateChecker(check: typeof checkForUpdate = checkForUpdate, now = Date.now) {
  let cached: { key: string; expires: number; result: UpdateStatus } | undefined;
  let pending: { key: string; request: Promise<UpdateStatus> } | undefined;
  return async (options: UpdateOptions): Promise<UpdateStatus> => {
    const key = JSON.stringify(options);
    if (cached?.key === key && cached.expires > now()) return cached.result;
    if (pending?.key === key) return pending.request;
    const request = check(options).then(result => {
      cached = { key, expires: now() + 300_000, result };
      return result;
    });
    pending = { key, request };
    try { return await request; } finally { if (pending?.request === request) pending = undefined; }
  };
}

export const getUpdateStatus = createUpdateChecker();
