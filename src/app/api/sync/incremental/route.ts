// Sincronización rápida de ventas recientes (API v2). Equivale a la parte de ventas del cron.
// /api/sync/incremental?horas=6
import { NextResponse } from "next/server";
import { sincronizarVentas, desdeParaCron } from "@/lib/relbase-sync";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const t0 = Date.now();
  try {
    const desde = await desdeParaCron(Number(url.searchParams.get("horas") ?? 6));
    const ventas = await sincronizarVentas({ desde, deadline: t0 + 50_000 });
    return NextResponse.json({ ok: true, desde, ...ventas });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
