import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/admin-access";
import { getSiteSettings } from "@/lib/settings-store";
import LoginForm from "./form";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ accountUpdated?: string }> }) {
  if (await isAdmin()) redirect("/admin");
  const snapshot = await getSiteSettings();
  const params = await searchParams;
  return <LoginForm backgroundColor={snapshot.settings.adminBackgroundColor} accountUpdated={params.accountUpdated === "1"} />;
}
