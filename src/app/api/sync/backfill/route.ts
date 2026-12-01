// Recarga manual de ventas de un rango de fechas (API v2).
// /api/sync/backfill?key=CRON_SECRET&from=2026-09-11&to=2026-09-14
// Opcional: &tipos=39,41
// Si responde completo:false, vuelve a abrir la MISMA URL: continúa y salta lo ya cargado.
import { NextResponse } from "next/server";
import { sincronizarVentas, SALE_TYPES } from "@/lib/relbase-sync";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("key") !== process.env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const ok = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (!ok(from) || !ok(to)) {
    return NextResponse.json({ ok: false, error: "Faltan parámetros ?from=YYYY-MM-DD&to=YYYY-MM-DD" }, { status: 400 });
  }
  const tipos = url.searchParams.get("tipos")?.split(",").map(Number).filter(Boolean) ?? SALE_TYPES;
  const t0 = Date.now();
  try {
    const r = await sincronizarVentas({ desde: from!, hasta: to!, deadline: t0 + 50_000, tipos, buscarPagina: true });
    return NextResponse.json({
      ok: true, range: { from, to }, ...r,
      instruccion: r.completo ? "Listo." : "No alcanzó a terminar: vuelve a abrir esta misma URL para continuar.",
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
