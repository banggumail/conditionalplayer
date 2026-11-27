import { getSiteSettings } from "@/lib/settings-store";
import { dayPlaylist, DayError } from "@/lib/day-store";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  try {
    const { settings } = await getSiteSettings(), url = new URL(request.url);
    if (!settings.daySchedule.some(Boolean)) return new Response(null, { status: 404, headers });
    if (url.searchParams.get("revision") !== settings.daySchedule.join(".")) return new Response(null, { status: 409, headers });
    const playlist = dayPlaylist(settings.daySchedule);
    if (url.searchParams.get("format") === "json") return Response.json(playlist.timeline, { headers });
    return new Response(playlist.text, { headers: { ...headers, "Content-Type": "application/vnd.apple.mpegurl" } });
  } catch (error) { return Response.json({ error: error instanceof DayError ? error.message : "재생목록을 불러올 수 없습니다." }, { status: error instanceof DayError ? error.status : 503, headers }); }
}
