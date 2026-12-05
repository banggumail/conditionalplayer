import { assertAdmin, assertSameOrigin, AdminError } from "@/lib/admin-access";
import { appendUploadChunk, completeUploadSession, getUploadSession, removePendingSession, touchUploadSession, UploadError } from "@/lib/resumable-upload";
import { UPLOAD_CHUNK_BYTES } from "@/lib/upload-protocol";
import { readUpload } from "@/lib/media.ts";
import { uploadErrorResponse } from "@/lib/upload-api";
type Context = { params: Promise<{ id: string }> };
export const dynamic = "force-dynamic";
const json = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });

export async function GET(_request: Request, context: Context) {
  try { await assertAdmin(); return json(getUploadSession((await context.params).id)); }
  catch (error) { return uploadErrorResponse(error); }
}
export async function PATCH(request: Request, context: Context) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const offsetHeader = request.headers.get("Upload-Offset"), checksum = request.headers.get("Upload-Checksum") ?? "";
    const offset = Number(offsetHeader);
    if (!offsetHeader || !/^\d+$/.test(offsetHeader) || !Number.isSafeInteger(offset) || !/^[a-f0-9]{64}$/.test(checksum)) throw new AdminError(400, "전송 위치와 체크섬을 확인해주세요.");
    const { id } = await context.params;
    touchUploadSession(id);
    const bytes = await readUpload(request, UPLOAD_CHUNK_BYTES);
    return json(appendUploadChunk(id, offset, bytes, checksum));
  } catch (error) { return uploadErrorResponse(error); }
}
export async function POST(request: Request, context: Context) {
  try { await assertAdmin(); assertSameOrigin(request); return json(await completeUploadSession((await context.params).id)); }
  catch (error) { return uploadErrorResponse(error); }
}
export async function DELETE(request: Request, context: Context) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const { id } = await context.params;
    try {
      const session = getUploadSession(id);
      if (session.video) throw new AdminError(409, "완료된 영상은 Delete를 누르고 관리자 비밀번호를 입력해 삭제해주세요.");
      removePendingSession(id);
    } catch (error) { if (!(error instanceof UploadError && error.status === 404)) throw error; }
    return json({ ok: true });
  } catch (error) { return uploadErrorResponse(error); }
}
