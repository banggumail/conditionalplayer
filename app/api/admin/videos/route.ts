import { z } from "zod";
import { AdminError, assertAdmin, assertAdminPassword, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { getSiteSettings } from "@/lib/settings-store";
import { deleteLibraryVideo, listVideoLibrary, VideoLibraryError } from "@/lib/video-library";
import { readUpload } from "@/lib/media.ts";

export const dynamic = "force-dynamic";
const deleteSchema = z.object({ url: z.string().max(2048), version: z.number().int().nonnegative(),
  password: z.string().min(1, "관리자 비밀번호를 입력해주세요.").max(128) }).strict();

export async function GET() {
  try {
    await assertAdmin();
    return Response.json({ videos: listVideoLibrary() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return adminErrorResponse(error); }
}

export async function DELETE(request: Request) {
  try {
    await assertAdmin();
    assertSameOrigin(request);
    const parsed = deleteSchema.safeParse(JSON.parse(new TextDecoder().decode(await readUpload(request, 4096))));
    if (!parsed.success) throw new AdminError(400, "삭제할 영상과 관리자 비밀번호를 확인해주세요.");
    await assertAdminPassword(parsed.data.password);
    const snapshot = deleteLibraryVideo(parsed.data.url, parsed.data.version, await getSiteSettings());
    return Response.json({ snapshot, videos: listVideoLibrary() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof VideoLibraryError) return adminErrorResponse(new AdminError(error.status, error.message));
    if (error instanceof SyntaxError || (error instanceof Error && ["UPLOAD_TOO_LARGE", "EMPTY_UPLOAD"].includes(error.message))) {
      return adminErrorResponse(new AdminError(400, "삭제 요청을 확인해주세요."));
    }
    return adminErrorResponse(error);
  }
}
