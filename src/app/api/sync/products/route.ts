// Actualiza productos (stock, costo, categoría) desde la API v2.
// El catálogo tiene ~210 páginas de 12 productos, así que se reparte en varias llamadas:
// cada llamada avanza ~24 s y guarda dónde quedó. Repite hasta que diga terminado:true.
// /api/sync/products            → continúa donde quedó
// /api/sync/products?reset=1    → parte desde la página 1
import { NextResponse } from "next/server";
import { sincronizarProductos, leerCursor, guardarCursor } from "@/lib/relbase-sync";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  try {
    const page = url.searchParams.get("reset") === "1" ? 1 : await leerCursor("productos");
    const r = await sincronizarProductos(page, Date.now() + 24_000); // < 30 s (límite de cron-job.org)
    await guardarCursor("productos", r.terminado ? 1 : r.siguiente_pagina);
    return NextResponse.json({ ok: true, desde_pagina: page, ...r });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
