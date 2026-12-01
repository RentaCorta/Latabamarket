// src/app/api/relbase-v2/explore/route.ts
// Endpoint TEMPORAL de diagnóstico para la migración a la API v2 de Relbase.
// Llama a los endpoints que usa la sincronización y muestra qué devuelven:
// estructura, campos, orden de las páginas y si las boletas (39/41) se pueden listar.
// Uso: /api/relbase-v2/explore?key=CRON_SECRET
// Bórralo cuando termine la migración.
import { NextResponse } from "next/server";
import { relbaseV2Fetch } from "@/lib/relbase-v2";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

type Any = Record<string, unknown>;

// Resume un objeto: lista de claves y valores cortos (sin PDFs/XML largos)
function resumir(o: unknown, max = 60): unknown {
  if (!o || typeof o !== "object") return o;
  if (Array.isArray(o)) return o.slice(0, 2).map((x) => resumir(x, max));
  const out: Any = {};
  for (const [k, v] of Object.entries(o as Any)) {
    if (k === "timbre" || k === "pdf_file" || k === "xml_inter_file") { out[k] = "(omitido)"; continue; }
    if (typeof v === "string" && v.length > max) out[k] = v.slice(0, max) + "…";
    else if (Array.isArray(v)) out[k] = `[${v.length} elementos] ` + JSON.stringify(resumir(v.slice(0, 1), max)).slice(0, 900);
    else if (v && typeof v === "object") out[k] = resumir(v, max);
    else out[k] = v;
  }
  return out;
}

// Busca el primer arreglo dentro de data (el nombre de la lista puede cambiar en v2)
function primeraLista(data: unknown): { clave: string; lista: Any[] } {
  if (Array.isArray(data)) return { clave: "(data es arreglo)", lista: data as Any[] };
  if (data && typeof data === "object") {
    for (const [k, v] of Object.entries(data as Any)) if (Array.isArray(v)) return { clave: k, lista: v as Any[] };
  }
  return { clave: "(sin lista)", lista: [] };
}

async function probar(nombre: string, fn: () => Promise<unknown>) {
  try { return { nombre, ok: true, resultado: await fn() }; }
  catch (e) { return { nombre, ok: false, error: String(e).slice(0, 600) }; }
}

async function listado(path: string) {
  const r = await relbaseV2Fetch<{ data: unknown; meta: Any }>(path);
  const { clave, lista } = primeraLista(r.data);
  return {
    path,
    meta: r.meta,
    clave_lista: clave,
    cantidad_en_pagina: lista.length,
    // Para ver el orden: primeras y últimas fechas de la página
    fechas_primeros: lista.slice(0, 3).map((d) => ({ id: d.id, start_date: d.start_date, created_at: d.created_at, folio: d.folio })),
    fechas_ultimos: lista.slice(-2).map((d) => ({ id: d.id, start_date: d.start_date, created_at: d.created_at, folio: d.folio })),
    claves_item: lista[0] ? Object.keys(lista[0]) : [],
    ejemplo: resumir(lista[0]),
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("key") !== process.env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }

  const hoy = new Date();
  const dd = (d: Date) => `${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${d.getFullYear()}`;
  const hace7 = new Date(hoy); hace7.setDate(hoy.getDate() - 7);

  const pruebas = [];

  // 1) Boletas: lo más crítico. ¿Se pueden listar 39 y 41? ¿Acepta per_page? ¿En qué orden vienen?
  const boletas = await probar("dtes tipo 39 (boleta)", () => listado("/dtes?type_document=39&per_page=50&page=1"));
  pruebas.push(boletas);
  pruebas.push(await probar("dtes tipo 39 página 2", () => listado("/dtes?type_document=39&per_page=50&page=2")));
  pruebas.push(await probar("dtes tipo 41 (boleta exenta)", () => listado("/dtes?type_document=41&per_page=50&page=1")));
  pruebas.push(await probar("dtes tipo 33 (factura)", () => listado("/dtes?type_document=33&per_page=50&page=1")));
  pruebas.push(await probar("dtes tipo 61 (nota de crédito)", () => listado("/dtes?type_document=61&per_page=50&page=1")));

  // 2) Detalle de una boleta: ¿trae real_amount_* y products?
  const idBoleta = boletas.ok
    ? ((boletas.resultado as { fechas_primeros: { id: unknown }[] }).fechas_primeros[0]?.id)
    : null;
  if (idBoleta) {
    pruebas.push(await probar(`detalle dte ${idBoleta}`, async () => {
      const r = await relbaseV2Fetch<{ data: Any; meta: Any }>(`/dtes/${idBoleta}`);
      const d = (r.data && (r.data as Any).dte) ? (r.data as Any).dte as Any : r.data;
      return {
        claves_data: Object.keys(r.data ?? {}),
        claves_dte: Object.keys(d ?? {}),
        montos: {
          amount_total: d?.amount_total, amount_neto: d?.amount_neto,
          real_amount_total: d?.real_amount_total, real_amount_neto: d?.real_amount_neto,
          real_amount_exempt: d?.real_amount_exempt, status: d?.status, seller_id: d?.seller_id,
        },
        producto_ejemplo: Array.isArray(d?.products) ? (d.products as Any[])[0] : "(sin products)",
        ejemplo: resumir(d),
      };
    }));
  }

  // 3) Compras con filtro de fecha (formato dd-mm-yyyy según la documentación)
  pruebas.push(await probar("compras últimos 7 días", () =>
    listado(`/compras?start_date=${dd(hace7)}&end_date=${dd(hoy)}&per_page=50&page=1`)));

  // 4) Productos (¿trae categoría, costo y stock como antes?)
  pruebas.push(await probar("productos página 1", () => listado("/productos?per_page=100&page=1")));

  // 5) Stock actual por producto/bodega
  pruebas.push(await probar("inventario stock-actual", () => listado("/inventario/stock-actual?page=1")));

  // 6) Vendedores (requiere scope users:read)
  pruebas.push(await probar("vendedores", () => listado("/vendedores")));

  return NextResponse.json({ ok: true, generado: new Date().toISOString(), pruebas });
}
