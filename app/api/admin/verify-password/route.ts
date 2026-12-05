import { z } from "zod";
import { AdminError, assertAdmin, assertAdminPassword, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { readUpload } from "@/lib/media.ts";

export const dynamic = "force-dynamic";
const schema = z.object({ password: z.string().min(1).max(128) }).strict();

export async function POST(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const input = JSON.parse(new TextDecoder().decode(await readUpload(request, 4096)));
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new AdminError(400, "관리자 비밀번호를 입력해주세요.");
    await assertAdminPassword(parsed.data.password);
    return Response.json({ verified: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && ["UPLOAD_TOO_LARGE", "EMPTY_UPLOAD"].includes(error.message))) {
      return adminErrorResponse(new AdminError(400, "관리자 비밀번호를 확인해주세요."));
    }
    return adminErrorResponse(error);
  }
}
