import { z } from "zod";

export const FAVICON_MAX_BYTES = 32 * 1024 * 1024;
export const FAVICON_FILES = ["16.png", "32.png", "48.png", "180.png", "favicon.ico"] as const;
export type FaviconFile = typeof FAVICON_FILES[number];
export const faviconSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().min(1).max(160),
  size: z.number().int().positive(), uploadedAt: z.string().datetime(),
}).strict();
export type FaviconAsset = z.infer<typeof faviconSchema>;
// An explicit transparent icon prevents browsers from restoring a cached/default favicon.
export const EMPTY_FAVICON_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQ4y2NgGAWjYBSMAggAAAQQAAGFP6pyAAAAAElFTkSuQmCC";
export const faviconUrl = (icon: FaviconAsset | null, size: 16 | 32 | 48 | 180 = 32) => icon ? `/api/favicon/${icon.id}/${size}.png` : EMPTY_FAVICON_URL;

export function faviconLinks(icon: FaviconAsset | null) {
  return icon ? [
    { rel: "icon", href: faviconUrl(icon, 32), type: "image/png", sizes: "32x32" },
    { rel: "icon", href: faviconUrl(icon, 16), type: "image/png", sizes: "16x16" },
    { rel: "shortcut icon", href: `/api/favicon/${icon.id}/favicon.ico`, type: "image/x-icon", sizes: "any" },
    { rel: "apple-touch-icon", href: faviconUrl(icon, 180), type: "image/png", sizes: "180x180" },
  ] : [{ rel: "icon", href: EMPTY_FAVICON_URL, type: "image/png", sizes: "16x16" }];
}
