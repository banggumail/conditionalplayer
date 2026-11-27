import { findVideo } from "@/lib/storage.ts";
import { z } from "zod";
import { AdminError, assertAdmin, assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { settingsSchema } from "@/lib/site-settings.ts";
import { getSiteSettings, saveSiteSettings } from "@/lib/settings-store";
import { resolveWeatherLocation } from "@/lib/weather-regions";
import { readUpload } from "@/lib/media.ts";
import { VideoLibraryError } from "@/lib/video-library";
import { FaviconError } from "@/lib/favicon-store";

export const dynamic = "force-dynamic";
const schema = z.object({ settings: settingsSchema, version: z.number().int().nonnegative() }).strict();

export async function PUT(request: Request) {
  try {
    await assertAdmin();
    assertSameOrigin(request);
    const parsed = schema.safeParse(JSON.parse(new TextDecoder().decode(await readUpload(request, 32_768))));
    if (!parsed.success) throw new AdminError(400, parsed.error.issues[0]?.message ?? "설정을 확인해주세요.");
    const { settings, version } = parsed.data;
    const current = await getSiteSettings();
    if (JSON.stringify(settings.location) !== JSON.stringify(current.settings.location)) {
      try { settings.location = await resolveWeatherLocation(settings.location); }
      catch (error) {
        if (error instanceof Error && error.message === "INVALID_LOCATION") throw new AdminError(400, "목록에서 올바른 위치를 선택해주세요.");
        throw new AdminError(503, "위치를 확인하지 못했습니다. 잠시 후 다시 저장해주세요.");
      }
    }
    if (settings.video?.url.startsWith("/api/media/")) {
      const object = findVideo(settings.video.url.split("/").pop()!);
      if (!object) throw new AdminError(400, "업로드한 영상을 찾을 수 없습니다. 다시 업로드해주세요.");
      settings.video.size = object.size;
      settings.video.name = object.original_name;
      settings.video.mime = object.mime;
    }
    const saved = await saveSiteSettings(settings, version);
    if (!saved) throw new AdminError(409, "다른 창에서 설정이 변경되었습니다. 페이지를 새로고침한 뒤 다시 저장해주세요.");
    return Response.json(saved, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof VideoLibraryError || error instanceof FaviconError) return adminErrorResponse(new AdminError(error.status, error.message));
    if (error instanceof Error && error.message === "UPLOAD_TOO_LARGE") return adminErrorResponse(new AdminError(413, "설정 내용이 너무 큽니다."));
    if (error instanceof SyntaxError) return adminErrorResponse(new AdminError(400, "올바른 설정 형식이 아닙니다."));
    return adminErrorResponse(error);
  }
}
