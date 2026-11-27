import { assertAdmin, adminErrorResponse } from "@/lib/admin-access";
import { getUpdateStatus } from "@/lib/update-check";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await assertAdmin();
    const status = await getUpdateStatus({
      repository: process.env.GITHUB_REPOSITORY || "banggumail/conditionalplayer",
      branch: process.env.GITHUB_BRANCH || "main",
      commit: process.env.APP_BUILD_COMMIT || "",
      token: process.env.GITHUB_UPDATE_TOKEN,
    });
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return adminErrorResponse(error); }
}
