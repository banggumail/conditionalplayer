import type { Metadata } from "next";
import "./globals.css";
import { getSiteSettings } from "@/lib/settings-store";
import { DEFAULT_SITE_TITLE } from "@/lib/site-settings.ts";
import { EMPTY_FAVICON_URL, faviconLinks } from "@/lib/favicon-protocol";

export const runtime = "nodejs";

export async function generateMetadata(): Promise<Metadata> {
  const snapshot = await getSiteSettings().catch(() => null);
  return {
    title: snapshot?.settings.title ?? DEFAULT_SITE_TITLE,
    description: `${snapshot?.settings.location.name ?? "서울 마포구 서교동"}의 날씨 조건에 따라 재생되는 영상.`,
    icons: { icon: faviconLinks(snapshot?.settings.favicon ?? null).filter(link => link.rel === "icon").map(link => ({ url: link.href, type: link.type, sizes: link.sizes })),
      shortcut: snapshot?.settings.favicon ? `/api/favicon/${snapshot.settings.favicon.id}/favicon.ico` : EMPTY_FAVICON_URL,
      apple: snapshot?.settings.favicon ? [{ url: `/api/favicon/${snapshot.settings.favicon.id}/180.png`, sizes: "180x180", type: "image/png" }] : undefined },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
