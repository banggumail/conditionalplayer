import { z } from "zod";
import { assertAdmin, assertSameOrigin, AdminError } from "@/lib/admin-access";
import { createUploadSession, listUploadSessions } from "@/lib/resumable-upload";
import { readUpload } from "@/lib/media.ts";
import { uploadErrorResponse } from "@/lib/upload-api";

export const dynamic = "force-dynamic";
const schema = z.object({ name: z.string().trim().min(1).max(160).regex(/^[^/\\\u0000-\u001f]+$/), size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), lastModified: z.number().int().nonnegative(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), dayHour: z.number().int().min(0).max(23).optional() }).strict();
export async function GET() {
  try { await assertAdmin(); return Response.json({ uploads: listUploadSessions() }, { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return uploadErrorResponse(error); }
}
export async function POST(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const parsed = schema.safeParse(JSON.parse(new TextDecoder().decode(await readUpload(request, 4096))));
    if (!parsed.success) throw new AdminError(400, "파일 이름과 크기를 확인해주세요.");
    return Response.json(createUploadSession(parsed.data), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return uploadErrorResponse(error); }
}
