import { AdminError, adminErrorResponse, assertAdmin, assertSameOrigin } from "@/lib/admin-access";
import { readUpload } from "@/lib/media";
import { FAVICON_MAX_BYTES } from "@/lib/favicon-protocol";
import { createFavicon, FaviconError } from "@/lib/favicon-store";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    let name: string;
    try { name = decodeURIComponent(request.headers.get("X-File-Name") || "image").trim(); }
    catch { throw new AdminError(400, "이미지 파일명을 확인해주세요."); }
    if (!name || name.length > 160 || /[/\\\u0000-\u001f]/.test(name)) throw new AdminError(400, "이미지 파일명을 확인해주세요.");
    const icon = await createFavicon(await readUpload(request, FAVICON_MAX_BYTES), name);
    return Response.json(icon, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof FaviconError) return adminErrorResponse(new AdminError(error.status, error.message));
    if (error instanceof Error && error.message === "UPLOAD_TOO_LARGE") return adminErrorResponse(new AdminError(413, "32MB 이하의 이미지를 선택해주세요."));
    if (error instanceof Error && error.message === "EMPTY_UPLOAD") return adminErrorResponse(new AdminError(400, "이미지를 선택해주세요."));
    return adminErrorResponse(error);
  }
}
