// Sincroniza compras (API v2) por rango de fecha de emisión.
// /api/sync/purchases                       → últimos 60 días
// /api/sync/purchases?from=2026-06-01&to=2026-06-30
import { NextResponse } from "next/server";
import { sincronizarCompras, hoyChile } from "@/lib/relbase-sync";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const from = url.searchParams.get("from") ?? hoyChile(-60);
  const to = url.searchParams.get("to") ?? hoyChile();
  try {
    const r = await sincronizarCompras(from, to, Date.now() + 50_000);
    return NextResponse.json({ ok: true, range: { from, to }, ...r });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
