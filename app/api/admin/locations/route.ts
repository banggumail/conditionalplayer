import { z } from "zod";
import { AdminError, assertAdmin, adminErrorResponse } from "@/lib/admin-access";
import { getRegionOptions } from "@/lib/weather-regions";

export const dynamic = "force-dynamic";
const schema = z.object({
  level: z.enum(["province", "city", "district"]),
  province: z.string().regex(/^\d{10}$/).optional(), city: z.string().regex(/^\d{10}$/).optional(),
}).strict();

export async function GET(request: Request) {
  try {
    await assertAdmin();
    const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) throw new AdminError(400, "올바른 지역을 선택해주세요.");
    const { level, province, city } = parsed.data;
    if ((level !== "province" && !province) || (level === "district" && !city)) throw new AdminError(400, "상위 지역을 선택해주세요.");
    const regions = await getRegionOptions(level, province, city);
    return Response.json({ regions }, { headers: { "Cache-Control": "private, max-age=3600" } });
  } catch (error) {
    return adminErrorResponse(error instanceof AdminError ? error : new AdminError(503, "지역 목록을 불러오지 못했습니다. 다시 시도해주세요."));
  }
}
