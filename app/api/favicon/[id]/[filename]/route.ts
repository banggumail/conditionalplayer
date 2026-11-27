import { readFavicon, FaviconError } from "@/lib/favicon-store";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; filename: string }> };
export async function GET(_request: Request, context: Context) {
  try {
    const { id, filename } = await context.params;
    const bytes = await readFavicon(id, filename);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": filename.endsWith(".ico") ? "image/x-icon" : "image/png",
      "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
  } catch (error) { return new Response(null, { status: error instanceof FaviconError ? error.status : 503 }); }
}
