import { AdminError, assertAdmin, adminErrorResponse } from "@/lib/admin-access";
import { getCredentials } from "@/lib/auth.ts";
import { getDisplayPassword } from "@/lib/password-display";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await assertAdmin();
    if (request.headers.get("Sec-Fetch-Site") === "cross-site") throw new AdminError(403, "허용되지 않은 요청입니다.");
    const password = await getDisplayPassword(getCredentials()!);
    return Response.json({ password }, { headers: { "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache", Vary: "Cookie" } });
  } catch (error) { return adminErrorResponse(error); }
}
