import { AdminError, assertAdmin, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { checkForUpdate, getUpdateStatus } from "@/lib/update-check";
import { queueServerUpdate, readUpdateJob, updateSupport } from "@/lib/server-update";
import { getDatabase } from "@/lib/storage";

export const dynamic = "force-dynamic";

function options() {
  return {
    repository: process.env.GITHUB_REPOSITORY || "banggumail/conditionalplayer",
    branch: process.env.GITHUB_BRANCH || "main",
    commit: process.env.APP_BUILD_COMMIT || "",
    token: process.env.GITHUB_UPDATE_TOKEN,
  };
}

export async function GET() {
  try {
    await assertAdmin();
    const status = await getUpdateStatus(options());
    return Response.json({ ...status, commit: process.env.APP_BUILD_COMMIT || "", automatic: updateSupport(), job: readUpdateJob() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return adminErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    if (!updateSupport().enabled) throw new AdminError(409, updateSupport().reason!);
    const db = getDatabase();
    if (db.prepare("SELECT 1 FROM day_assets WHERE state IN ('queued','processing') LIMIT 1").get() ||
        db.prepare("SELECT 1 FROM video_upload_sessions WHERE state<>'complete' AND updated_at>? LIMIT 1").get(new Date(Date.now() - 120_000).toISOString())) {
      throw new AdminError(409, "영상 업로드 또는 HLS 처리가 진행 중입니다. 완료 후 다시 시도해주세요.");
    }
    const latest = await checkForUpdate(options());
    if (latest.status !== "available") throw new AdminError(409, latest.status === "current" ? "이미 최신 버전입니다." : "업데이트를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.");
    return Response.json({ job: queueServerUpdate(options().commit) }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.message === "UPDATE_BUSY") return adminErrorResponse(new AdminError(409, "업데이트가 이미 진행 중입니다."));
    return adminErrorResponse(error);
  }
}
