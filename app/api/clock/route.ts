export const dynamic = "force-dynamic";
export async function GET() {
  return Response.json({ now: Date.now(), timeZone: "Asia/Seoul" }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
