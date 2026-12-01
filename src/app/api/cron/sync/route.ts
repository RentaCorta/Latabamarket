// Cron principal (API v2 de Relbase).
// Uso normal (cada 5-10 min):  /api/cron/sync?key=CRON_SECRET&horas=1
//   → ventas de la última hora (o desde la última guardada si el cron estuvo caído) + compras de 15 días.
// Revisión profunda (1 vez al día, de noche):  /api/cron/sync?key=CRON_SECRET&dias=3
//   → re-revisa 3 días de ventas (devoluciones/anulaciones).
// Si responde completo:false, la próxima corrida continúa (lo ya guardado no gasta cuota).
// Todo termina en < 30 s porque cron-job.org corta las llamadas a los 30 s.
import { NextResponse } from "next/server";
import {
  sincronizarVentas, sincronizarCompras, sincronizarProductos,
  desdeParaCron, hoyChile, leerCursor, guardarCursor,
} from "@/lib/relbase-sync";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("key") !== process.env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const t0 = Date.now();
  const horas = Number(url.searchParams.get("horas") ?? 6);
  const dias = url.searchParams.get("dias");
  const diasCompras = Number(url.searchParams.get("compras_dias") ?? 15); // las facturas de proveedores llegan con días de atraso
  const conProductos = url.searchParams.get("productos") === "1";

  try {
    const desde = dias ? hoyChile(-Number(dias)) : await desdeParaCron(horas);
    const ventas = await sincronizarVentas({ desde, deadline: t0 + 16_000 });

    const compras = await sincronizarCompras(hoyChile(-diasCompras), hoyChile(), t0 + 22_000);

    let productos: unknown = "no solicitado (agrega &productos=1)";
    if (conProductos && Date.now() < t0 + 20_000) {
      const page = await leerCursor("productos");
      const r = await sincronizarProductos(page, t0 + 25_000);
      await guardarCursor("productos", r.terminado ? 1 : r.siguiente_pagina);
      productos = r;
    }

    return NextResponse.json({ ok: true, desde, ventas, compras, productos, segundos: Math.round((Date.now() - t0) / 1000) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
