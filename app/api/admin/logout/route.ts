import { cookies } from "next/headers";
import { assertSameOrigin, adminErrorResponse } from "@/lib/admin-access";
import { SESSION_COOKIE } from "@/lib/auth.ts";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    (await cookies()).set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "strict", path: "/", maxAge: 0,
      secure: process.env.APP_ORIGIN?.startsWith("https://") ?? false });
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return adminErrorResponse(error); }
}
