import { AdminError, assertAdmin, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { readUpload } from "@/lib/media.ts";
import { weatherApiSchema } from "@/lib/weather-api-schema";
import { getWeatherApiStatus, saveWeatherServiceKey } from "@/lib/weather-api-settings";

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
