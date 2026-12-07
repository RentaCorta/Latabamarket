/* eslint-disable @typescript-eslint/no-explicit-any */
// Exporta a Excel el DETALLE (producto por producto) de las compras de un rango de fechas.
// Lee desde la API v2 de Relbase: lista las compras y luego el detalle de cada una.
//
// 1) Prueba (rápida, sirve en Vercel):  /api/compras-detalle?key=CRON_SECRET&probe=1
//    → muestra cómo viene el detalle de algunas compras recientes.
// 2) Excel completo (correr en LOCAL con `npm run dev`, porque tarda varios minutos):
//    curl -k -o compras.xlsx "https://localhost:3000/api/compras-detalle?key=CRON_SECRET&from=2026-09-07&to=2026-12-07"
import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { relbaseV2Fetch } from "@/lib/relbase-v2";
import { listar, dormir, hoyChile } from "@/lib/relbase-sync";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

type Doc = Record<string, any>;
const aDDMMYYYY = (ymd: string) => { const [y, m, d] = ymd.split("-"); return `${d}-${m}-${y}`; };
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// Busca la lista de líneas de producto dentro del detalle (el nombre del campo puede variar)
function lineasDe(det: Doc): Doc[] {
  for (const k of ["products", "purchase_products", "details", "items", "lines"]) {
    if (Array.isArray(det?.[k]) && det[k].length) return det[k];
  }
  for (const v of Object.values(det ?? {})) {
    if (Array.isArray(v) && v.length && typeof v[0] === "object" && v[0] &&
        ("quantity" in v[0] || "name" in v[0] || "product_id" in v[0])) return v as Doc[];
  }
  return [];
}

async function detalleCompra(id: number): Promise<Doc> {
  const r = await relbaseV2Fetch<{ data: Doc }>(`/compras/${id}`);
  const d = r.data ?? {};
  return (d.compra && typeof d.compra === "object") ? d.compra : d;
}

async function listarCompras(from: string, to: string): Promise<Doc[]> {
  const todas: Doc[] = [];
  let page = 1;
  while (true) {
    const { items, next } = await listar(`/compras?start_date=${aDDMMYYYY(from)}&end_date=${aDDMMYYYY(to)}&page=${page}`, "compras");
    todas.push(...items);
    if (!items.length || next === -1 || !next) break;
    page = next;
    await dormir(150);
  }
  return todas;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("key") !== process.env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const from = url.searchParams.get("from") ?? hoyChile(-90);
  const to = url.searchParams.get("to") ?? hoyChile();

  try {
    // ── Modo prueba: muestra la estructura del detalle de algunas compras ──
    if (url.searchParams.get("probe") === "1") {
      const { items } = await listar(`/compras?start_date=${aDDMMYYYY(hoyChile(-15))}&end_date=${aDDMMYYYY(hoyChile())}&page=1`, "compras");
      const muestras = [];
      for (const c of items.slice(0, 5)) {
        const det = await detalleCompra(Number(c.id));
        const lineas = lineasDe(det);
        muestras.push({
          id: c.id, proveedor: c.provider_name, fecha: c.start_date, tipo: c.type_document,
          status: c.status, is_load_xml: c.is_load_xml, total: c.amount_total,
          claves_detalle: Object.keys(det),
          cantidad_lineas: lineas.length,
          ejemplo_linea: lineas[0] ?? null,
        });
        await dormir(150);
      }
      return NextResponse.json({ ok: true, muestras });
    }

    // ── Excel completo ──
    const compras = await listarCompras(from, to);
    const filas: Doc[] = [];
    const sinDetalle: Doc[] = [];
    const errores: Doc[] = [];

    for (const c of compras) {
      try {
        const det = await detalleCompra(Number(c.id));
        const lineas = lineasDe(det);
        // Notas de crédito (61) restan: cantidades y montos en negativo
        const signo = Number(c.type_document) === 61 || /cr[eé]dito/i.test(String(c.type_document_name ?? "")) ? -1 : 1;
        const cab = {
          "Fecha": c.start_date, "Proveedor": c.provider_name, "RUT proveedor": c.provider_rut,
          "Tipo doc": c.type_document_name ?? c.type_document, "Folio": c.folio,
        };
        if (!lineas.length) {
          sinDetalle.push({ ...cab, "Neto": c.amount_neto, "IVA": c.amount_iva, "Exento": c.amount_exempt, "Total": c.amount_total, "Estado": c.status, "XML cargado": c.is_load_xml ? "Sí" : "No" });
        }
        for (const p of lineas) {
          const cantidad = num(p.quantity ?? p.qty ?? p.real_quantity);
          const precio = num(p.price ?? p.unit_price ?? p.price_unit ?? p.unit_cost);
          const descuento = num(p.discount);
          const totalLinea = num(p.total ?? p.amount ?? p.subtotal ?? p.amount_neto) ??
            (cantidad !== null && precio !== null ? Math.round(cantidad * precio * (1 - (descuento ?? 0) / 100)) : null);
          filas.push({
            ...cab,
            "Código": p.code ?? p.sku ?? "",
            "Producto": p.name ?? p.product_name ?? p.description ?? "",
            "ID producto Relbase": p.product_id ?? "",
            "Cantidad": cantidad !== null ? signo * cantidad : null,
            "Unidad": p.unit_item ?? "",
            "Precio unitario neto": precio,
            "Descuento %": descuento,
            "Total línea neto": totalLinea !== null ? signo * totalLinea : null,
            "Afecto IVA": p.tax_affected === false ? "No" : "Sí",
          });
        }
      } catch (e) {
        errores.push({ "ID compra": c.id, "Proveedor": c.provider_name, "Folio": c.folio, "Error": String(e).slice(0, 300) });
      }
      await dormir(150);
    }

    const wb = XLSX.utils.book_new();
    const hoja = (rows: Doc[], nombre: string, vacio: string) => {
      const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Nota: vacio }]);
      XLSX.utils.book_append_sheet(wb, ws, nombre);
    };
    hoja(filas, "Detalle productos", "Ninguna compra del rango trae detalle de productos.");
    hoja(sinDetalle, "Facturas sin detalle", "Todas las compras traen detalle.");
    if (errores.length) hoja(errores, "Errores", "");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
      { Dato: "Rango", Valor: `${from} a ${to}` },
      { Dato: "Compras revisadas", Valor: compras.length },
      { Dato: "Líneas de producto", Valor: filas.length },
      { Dato: "Compras sin detalle", Valor: sinDetalle.length },
      { Dato: "Errores", Valor: errores.length },
    ]), "Resumen");

    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="compras-detalle-${from}-a-${to}.xlsx"`,
      },
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
