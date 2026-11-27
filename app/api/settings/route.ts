import { getSiteSettings } from "@/lib/settings-store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await getSiteSettings(), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "설정을 불러올 수 없습니다." }, { status: 503 });
  }
}
