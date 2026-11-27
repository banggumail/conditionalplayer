import { getCurrentWeather } from "@/lib/current-weather";
import { getSiteSettings } from "@/lib/settings-store";

export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    const snapshot = await getSiteSettings();
    return Response.json(await getCurrentWeather(snapshot.settings.location), { headers });
  } catch (error) {
    const reason = error instanceof Error && error.message === "weather_not_configured"
      ? "weather_not_configured" : "weather_unavailable";
    return Response.json({ snowing: false, reason }, { status: 503, headers });
  }
}
