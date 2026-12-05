import { AdminError, assertAdmin, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { saveVideoUpload } from "@/lib/video-upload";
import { UploadSpaceError } from "@/lib/upload-space";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await assertAdmin();
    assertSameOrigin(request);
    let name: string;
    try { name = decodeURIComponent(request.headers.get("X-File-Name") ?? "video.mp4"); }
    catch { throw new AdminError(400, "파일 이름을 확인해주세요."); }
    name = name.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 160) || "video.mp4";
    const video = await saveVideoUpload(request, name);
    return Response.json({ video }, {
      status: 201, headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof UploadSpaceError) return adminErrorResponse(new AdminError(error.status, error.message));
    if (error instanceof Error && error.message === "INVALID_VIDEO") return adminErrorResponse(new AdminError(415, "MP4 또는 WebM 영상 파일을 선택해주세요."));
    if (error instanceof Error && error.message === "EMPTY_UPLOAD") return adminErrorResponse(new AdminError(400, "빈 파일은 업로드할 수 없습니다."));
    if (["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException)?.code || "")) return adminErrorResponse(new AdminError(507, "서버의 저장 공간이 부족합니다."));
    return adminErrorResponse(error);
  }
}
