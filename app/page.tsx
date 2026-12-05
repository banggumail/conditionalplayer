import SnowVideo from "./snow-video";
import { getCurrentWeather } from "@/lib/current-weather";
import { getSiteSettings } from "@/lib/settings-store";

export const dynamic = "force-dynamic";

export default async function Home() {
  const initialSnapshot = await getSiteSettings();
  const initialWeather = initialSnapshot.settings.landingPageEnabled || (initialSnapshot.settings.weatherEnabled && (initialSnapshot.settings.playbackSources.normal || initialSnapshot.settings.playbackSources.day))
    ? await getCurrentWeather(initialSnapshot.settings.location).catch(() => null) : null;
  return <SnowVideo initialSnapshot={initialSnapshot} initialWeather={initialWeather} />;
}
