import { AdminError, assertAdmin, adminErrorResponse } from "@/lib/admin-access";
import { inspectVideo } from "@/lib/video-inspection";
import { VideoLibraryError } from "@/lib/video-library";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    await assertAdmin();
    const url = new URL(request.url).searchParams.get("url");
    if (!url || url.length > 2048) throw new AdminError(400, "영상 주소를 확인해주세요.");
    return Response.json(await inspectVideo(url), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error instanceof VideoLibraryError ? new AdminError(error.status, error.message) : error);
  }
}
