import { z } from "zod";
import { AdminError, assertAdmin, assertAdminPassword, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { readUpload } from "@/lib/media.ts";
import { weatherApiSchema } from "@/lib/weather-api-schema";
import { deleteWeatherServiceKey, getWeatherApiStatus, saveWeatherServiceKey } from "@/lib/weather-api-settings";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await assertAdmin();
    return Response.json(getWeatherApiStatus(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return adminErrorResponse(error); }
}

export async function PUT(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const input = JSON.parse(new TextDecoder().decode(await readUpload(request, 16_384)));
    const parsed = weatherApiSchema.safeParse(input);
    if (!parsed.success) throw new AdminError(400, parsed.error.issues[0]?.message ?? "API Key를 확인해주세요.");
    return Response.json(saveWeatherServiceKey(parsed.data.serviceKey), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && ["UPLOAD_TOO_LARGE", "EMPTY_UPLOAD"].includes(error.message))) {
      return adminErrorResponse(new AdminError(400, "API Key를 확인해주세요."));
    }
    return adminErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const input = JSON.parse(new TextDecoder().decode(await readUpload(request, 4096)));
    const parsed = z.object({ password: z.string().min(1).max(128) }).strict().safeParse(input);
    if (!parsed.success) throw new AdminError(400, "관리자 비밀번호를 입력해주세요.");
    await assertAdminPassword(parsed.data.password);
    return Response.json(deleteWeatherServiceKey(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && ["UPLOAD_TOO_LARGE", "EMPTY_UPLOAD"].includes(error.message))) {
      return adminErrorResponse(new AdminError(400, "삭제 요청을 확인해주세요."));
    }
    return adminErrorResponse(error);
  }
}
