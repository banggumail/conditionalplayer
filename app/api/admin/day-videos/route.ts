import { z } from "zod";
import { AdminError, assertAdmin, assertAdminPassword, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { getDayState, selectDayDraft, retryDayAsset, deleteDayAsset } from "@/lib/day-store";
import { readUpload } from "@/lib/media.ts";
import { getSiteSettings } from "@/lib/settings-store";

export const dynamic = "force-dynamic";
const mutation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("select"), hour: z.number().int().min(0).max(23), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("retry"), id: z.string().uuid() }).strict(),
]);
const deletion = z.object({ id: z.string().uuid(), version: z.number().int().nonnegative(), password: z.string().min(1).max(128) }).strict();
const json = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });
async function input(request: Request) {
  try { return JSON.parse(new TextDecoder().decode(await readUpload(request, 4096))); }
  catch { throw new AdminError(400, "요청 내용을 확인해주세요."); }
}
export async function GET() {
  try { await assertAdmin(); return json(getDayState()); }
  catch (error) { return adminErrorResponse(error); }
}
export async function POST(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const parsed = mutation.safeParse(await input(request));
    if (!parsed.success) throw new AdminError(400, "시간대와 영상을 확인해주세요.");
    if (parsed.data.action === "select") selectDayDraft(parsed.data.hour, parsed.data.id);
    else retryDayAsset(parsed.data.id);
    return json(getDayState());
  } catch (error) { return adminErrorResponse(error); }
}
export async function DELETE(request: Request) {
  try {
    await assertAdmin(); assertSameOrigin(request);
    const parsed = deletion.safeParse(await input(request));
    if (!parsed.success) throw new AdminError(400, "삭제할 영상과 비밀번호를 확인해주세요.");
    await assertAdminPassword(parsed.data.password);
    const snapshot = deleteDayAsset(parsed.data.id, parsed.data.version, await getSiteSettings());
    return json({ ...getDayState(), snapshot });
  } catch (error) { return adminErrorResponse(error); }
}
