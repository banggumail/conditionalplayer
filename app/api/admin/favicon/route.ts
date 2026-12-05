import { z } from "zod";
import { AdminError, adminErrorResponse, assertAdmin, assertAdminPassword, assertSameOrigin } from "@/lib/admin-access";
import { readUpload } from "@/lib/media";
import { FAVICON_MAX_BYTES } from "@/lib/favicon-protocol";
import { createFavicon, deleteFavicon, FaviconError } from "@/lib/favicon-store";
import { getSiteSettings } from "@/lib/settings-store";
import { getDatabase } from "@/lib/storage";
import { assertUploadSpace, reservedUploadBytes, UploadSpaceError } from "@/lib/upload-space";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    getDatabase(); assertUploadSpace(reservedUploadBytes() + 1_000_000);
    let name: string;
    try { name = decodeURIComponent(request.headers.get("X-File-Name") || "image").trim(); }
    catch { throw new AdminError(400, "이미지 파일명을 확인해주세요."); }
    if (!name || name.length > 160 || /[/\\\u0000-\u001f]/.test(name)) throw new AdminError(400, "이미지 파일명을 확인해주세요.");
    const icon = await createFavicon(await readUpload(request, FAVICON_MAX_BYTES), name);
    return Response.json(icon, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof UploadSpaceError) return adminErrorResponse(new AdminError(error.status, error.message));
    if (error instanceof FaviconError) return adminErrorResponse(new AdminError(error.status, error.message));
    if (error instanceof Error && error.message === "UPLOAD_TOO_LARGE") return adminErrorResponse(new AdminError(413, "32MB 이하의 이미지를 선택해주세요."));
    if (error instanceof Error && error.message === "EMPTY_UPLOAD") return adminErrorResponse(new AdminError(400, "이미지를 선택해주세요."));
    return adminErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const input = JSON.parse(new TextDecoder().decode(await readUpload(request, 4096)));
    const parsed = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), version: z.number().int().nonnegative(), password: z.string().min(1).max(128) }).strict().safeParse(input);
    if (!parsed.success) throw new AdminError(400, "삭제할 Favicon과 관리자 비밀번호를 확인해주세요.");
    await assertAdminPassword(parsed.data.password);
    return Response.json(deleteFavicon(parsed.data.id, parsed.data.version, await getSiteSettings()), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof FaviconError) return adminErrorResponse(new AdminError(error.status, error.message));
    if (error instanceof SyntaxError || (error instanceof Error && ["UPLOAD_TOO_LARGE", "EMPTY_UPLOAD"].includes(error.message))) {
      return adminErrorResponse(new AdminError(400, "삭제 요청을 확인해주세요."));
    }
    return adminErrorResponse(error);
  }
}
