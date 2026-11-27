import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/admin-access";
import { getSiteSettings } from "@/lib/settings-store";
import AdminPanel from "./panel";
import { getCredentials } from "@/lib/auth.ts";
import { listVideoLibrary } from "@/lib/video-library";
import { listUploadSessions } from "@/lib/resumable-upload";
import { getWeatherApiStatus } from "@/lib/weather-api-settings";
import { getDayState } from "@/lib/day-store";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  if (!await isAdmin()) redirect("/admin/login");
  const snapshot = await getSiteSettings();
  return <AdminPanel initialSnapshot={snapshot} initialVideos={listVideoLibrary()} initialUploads={listUploadSessions()} initialDayState={getDayState()} initialWeather={null} initialWeatherApiStatus={getWeatherApiStatus()} username={getCredentials()!.username} />;
}
