/* eslint-disable @typescript-eslint/no-explicit-any */
// Lógica compartida de sincronización con la API v2 de Relbase.
// La usan el cron, el backfill y las rutas /api/sync/*.
//
// Particularidades de la v2 (verificadas con /api/relbase-v2/explore):
// - Los listados devuelven SIEMPRE 12 elementos por página (ignora per_page).
// - /dtes no filtra por fecha; viene ordenado del más nuevo al más antiguo (created_at).
// - /compras sí filtra por fecha (start_date / end_date en formato dd-mm-yyyy).
// - Los campos (real_amount_*, products, category, inventories…) son los mismos de la v1.
import { relbaseV2Fetch } from "./relbase-v2";
import { supabase } from "./supabase";

export const SALE_TYPES = [39, 41, 33, 34]; // boleta, boleta exenta, factura, factura exenta
const PAUSA_MS = 150; // ~6 req/s como máximo; el límite de Relbase es 300/min por empresa

type Doc = Record<string, any>;
interface ListResp { data: Record<string, any>; meta: { next_page?: number; total_pages?: number; total_count?: number } }

export const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Fecha local YYYY-MM-DD de un created_at como "2026-12-01T16:17:38.597-03:00"
const fechaDe = (iso: unknown) => String(iso ?? "").slice(0, 10);

export function hoyChile(offsetDias = 0): string {
  const d = new Date(Date.now() + offsetDias * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(d); // YYYY-MM-DD
}
const aDDMMYYYY = (ymd: string) => { const [y, m, d] = ymd.split("-"); return `${d}-${m}-${y}`; };

export async function listar(path: string, clave: string) {
  const r = await relbaseV2Fetch<ListResp>(path);
  let items: Doc[] = [];
  if (Array.isArray(r.data?.[clave])) items = r.data[clave];
  else if (r.data && typeof r.data === "object") {
    // por si el nombre de la lista cambia: tomamos el primer arreglo
    const arr = Object.values(r.data).find((v) => Array.isArray(v));
    if (Array.isArray(arr)) items = arr as Doc[];
  }
  const next = Number(r.meta?.next_page ?? -1);
  return { items, next: Number.isFinite(next) ? next : -1, totalPages: Number(r.meta?.total_pages ?? 0) };
}

// ─────────────────────────── VENTAS ───────────────────────────

function filaVenta(d: Doc, det: Doc) {
  return {
    id: d.id, folio: d.folio, type_document: d.type_document,
    type_document_name: d.type_document_name,
    status: det.status ?? d.status, sii_status: det.sii_status ?? d.sii_status,
    issued_date: d.start_date, sold_at: d.created_at,
    amount_total: d.amount_total, amount_neto: d.amount_neto,
    amount_iva: d.amount_iva, amount_exempt: d.amount_exempt,
    // Montos reales (descuentan devoluciones / notas de crédito)
    real_amount_total: det.real_amount_total ?? d.real_amount_total ?? d.amount_total,
    real_amount_neto: det.real_amount_neto ?? d.real_amount_neto ?? d.amount_neto,
    real_amount_iva: det.real_amount_iva ?? d.real_amount_iva ?? d.amount_iva,
    real_amount_exempt: det.real_amount_exempt ?? d.real_amount_exempt ?? d.amount_exempt,
    branch_id: d.branch_id, seller_id: d.seller_id,
    items_synced: true,
    relbase_updated_at: det.updated_at ?? d.updated_at ?? null,
  };
}

// Lee el detalle del DTE y guarda cabecera + ítems.
export async function guardarVentaConDetalle(cabecera: Doc) {
  const r = await relbaseV2Fetch<{ data: Doc }>(`/dtes/${cabecera.id}`);
  const det = r.data ?? {};
  const d = { ...det, ...cabecera };
  const { error } = await supabase.from("sales").upsert(filaVenta(d, det));
  if (error) throw new Error(`sales upsert ${d.id}: ${error.message}`);

  const products: Doc[] = Array.isArray(det.products) ? det.products : [];
  const del = await supabase.from("sale_items").delete().eq("sale_id", d.id);
  if (del.error) throw new Error(`sale_items delete ${d.id}: ${del.error.message}`);
  if (products.length > 0) {
    const { error: e2 } = await supabase.from("sale_items").insert(products.map((p) => ({
      sale_id: d.id, product_id: p.product_id, name: p.name, code: p.code,
      price: p.price, quantity: p.quantity, unit_cost: p.unit_cost, tax_affected: p.tax_affected,
    })));
    if (e2) throw new Error(`sale_items insert ${d.id}: ${e2.message}`);
  }
}

// Solo por id (para /api/sync/sale-items)
export async function guardarVentaPorId(id: number) {
  const r = await relbaseV2Fetch<{ data: Doc }>(`/dtes/${id}`);
  const det = r.data ?? {};
  if (!det.id) throw new Error(`DTE ${id} no encontrado`);
  await guardarVentaConDetalle(det);
}

type Existente = { id: number; items_synced: boolean | null; relbase_updated_at: string | null; real_amount_total: number | null; status: string | null };

async function existentes(ids: number[]): Promise<Map<number, Existente>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase
    .from("sales")
    .select("id, items_synced, relbase_updated_at, real_amount_total, status")
    .in("id", ids);
  if (error) throw new Error(`sales select: ${error.message}`);
  return new Map((data ?? []).map((r: any) => [Number(r.id), r as Existente]));
}

// ¿Hay que leer el detalle? Solo si la venta es nueva, cambió en Relbase,
// o su monto real/estado difiere de lo guardado (ej. devolución, anulación).
// Así el cron no gasta cuota releyendo boletas que no cambiaron.
function necesitaDetalle(d: Doc, ex?: Existente): boolean {
  if (!ex || !ex.items_synced) return true;
  if (Number(d.real_amount_total ?? d.amount_total) !== Number(ex.real_amount_total)) return true;
  if ((d.status ?? null) !== (ex.status ?? null)) return true;
  if (d.updated_at && ex.relbase_updated_at &&
      new Date(d.updated_at).getTime() !== new Date(ex.relbase_updated_at).getTime()) return true;
  return false;
}

// Encuentra (por búsqueda binaria) la primera página que tiene documentos
// creados en o antes de `hasta`. Evita recorrer cientos de páginas para un backfill antiguo.
async function paginaInicial(tipo: number, hasta: string): Promise<number> {
  const primera = await listar(`/dtes?type_document=${tipo}&page=1`, "dtes");
  if (!primera.items[0] || fechaDe(primera.items[0].created_at) <= hasta) return 1;
  let lo = 1, hi = Math.max(1, primera.totalPages);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    await dormir(PAUSA_MS);
    const r = await listar(`/dtes?type_document=${tipo}&page=${mid}`, "dtes");
    const f = r.items[0] ? fechaDe(r.items[0].created_at) : "0000-00-00";
    if (f > hasta) lo = mid + 1; else hi = mid;
  }
  return Math.max(1, lo - 1);
}

export interface ResultadoVentas {
  completo: boolean;            // false = se acabó el tiempo; volver a ejecutar continúa donde quedó
  con_detalle: number;          // ventas nuevas o cambiadas (se leyó su detalle)
  sin_cambios: number;          // ya estaban al día, no se gastó cuota en ellas
  por_tipo: Record<string, { paginas: number; con_detalle: number }>;
  errores: string[];
}

// Sincroniza ventas creadas desde `desde`: puede ser una fecha "YYYY-MM-DD" (backfill)
// o un instante ISO completo (cron, para revisar solo las últimas horas).
// `hasta` (opcional) ignora documentos emitidos después de esa fecha (para backfill).
export async function sincronizarVentas(opts: {
  desde: string; hasta?: string; deadline: number; tipos?: number[]; buscarPagina?: boolean;
}): Promise<ResultadoVentas> {
  const out: ResultadoVentas = { completo: true, con_detalle: 0, sin_cambios: 0, por_tipo: {}, errores: [] };
  const tipos = opts.tipos ?? SALE_TYPES;
  const porFecha = opts.desde.length === 10;
  const desdeMs = porFecha ? 0 : new Date(opts.desde).getTime();
  const antesDeDesde = (d: Doc) =>
    porFecha ? fechaDe(d.created_at) < opts.desde : new Date(d.created_at).getTime() < desdeMs;

  for (const tipo of tipos) {
    const st = (out.por_tipo[`tipo_${tipo}`] = { paginas: 0, con_detalle: 0 });
    let page = opts.buscarPagina && opts.hasta ? await paginaInicial(tipo, opts.hasta) : 1;
    let fin = false;

    while (!fin) {
      if (Date.now() > opts.deadline) { out.completo = false; return out; }
      const { items, next } = await listar(`/dtes?type_document=${tipo}&page=${page}`, "dtes");
      st.paginas++;
      if (items.length === 0) break;

      const ex = await existentes(items.map((d) => Number(d.id)));
      for (const d of items) {
        if (antesDeDesde(d)) { fin = true; break; }
        if (opts.hasta && String(d.start_date) > opts.hasta) continue;
        if (Date.now() > opts.deadline) { out.completo = false; return out; }

        const e = ex.get(Number(d.id));
        if (!necesitaDetalle(d, e)) {
          out.sin_cambios++;
          // Ventas cargadas con la v1 no tienen relbase_updated_at: lo completamos (barato, sin llamar a Relbase)
          if (e && !e.relbase_updated_at && d.updated_at) {
            await supabase.from("sales").update({ relbase_updated_at: d.updated_at }).eq("id", d.id);
          }
          continue;
        }
        try {
          await guardarVentaConDetalle(d);
          out.con_detalle++; st.con_detalle++;
        } catch (err) {
          out.errores.push(`DTE ${d.id}: ${String(err).slice(0, 200)}`);
          if (String(err).includes(" 429 ")) { out.completo = false; return out; }
        }
        await dormir(PAUSA_MS);
      }

      if (fin || next === -1 || !next) break;
      page = next;
      await dormir(PAUSA_MS);
    }
  }
  return out;
}

// Instante desde el cual el cron revisa ventas: ahora menos `horas`, o una hora antes
// de la última venta guardada si es más antigua (si el cron estuvo caído, se pone al día solo).
export async function desdeParaCron(horas: number): Promise<string> {
  const base = Date.now() - horas * 3600_000;
  const { data } = await supabase.from("sales").select("sold_at").order("sold_at", { ascending: false }).limit(1).maybeSingle();
  const ultima = data?.sold_at ? new Date(data.sold_at).getTime() - 3600_000 : base;
  return new Date(Math.min(base, ultima)).toISOString();
}

// ─────────────────────────── COMPRAS ───────────────────────────

function filaCompra(c: Doc) {
  return {
    id: c.id, provider_id: c.provider_id, provider_name: c.provider_name, provider_rut: c.provider_rut,
    issued_date: c.start_date, type_document: c.type_document, type_document_name: c.type_document_name,
    status: c.status, status_payment: c.status_payment,
    amount_total: c.amount_total, amount_neto: c.amount_neto, amount_iva: c.amount_iva, amount_exempt: c.amount_exempt,
  };
}

// Compras con fecha de emisión entre desde y hasta (YYYY-MM-DD). La v2 sí filtra por fecha.
export async function sincronizarCompras(desde: string, hasta: string, deadline: number) {
  let page = 1, guardadas = 0, paginas = 0;
  while (true) {
    if (Date.now() > deadline) return { completo: false, guardadas, paginas, siguiente_pagina: page };
    const { items, next } = await listar(
      `/compras?start_date=${aDDMMYYYY(desde)}&end_date=${aDDMMYYYY(hasta)}&page=${page}`, "compras");
    paginas++;
    if (items.length === 0) break;
    const { error } = await supabase.from("purchases").upsert(items.map(filaCompra));
    if (error) throw new Error(`purchases upsert: ${error.message}`);
    guardadas += items.length;
    if (next === -1 || !next) break;
    page = next;
    await dormir(PAUSA_MS);
  }
  return { completo: true, guardadas, paginas, siguiente_pagina: null };
}

// ─────────────────────────── PRODUCTOS (stock, costo, categoría) ───────────────────────────

function filaProducto(p: Doc) {
  return {
    id: p.id,
    name: p.name,
    code: p.code,
    category_id: p.category?.id ?? null,
    category_name: p.category?.name ?? null,
    unit_cost: p.unit_cost,
    price_sale: p.price_sale,
    stock: (Array.isArray(p.inventories) ? p.inventories : [])
      .reduce((a: number, inv: Doc) => a + (Number(inv.stock) || 0), 0),
  };
}

// Recorre el catálogo desde `pagina` hasta que se acabe el tiempo.
// Devuelve la página donde quedó (o -1 si terminó), para continuar en la siguiente llamada.
export async function sincronizarProductos(pagina: number, deadline: number) {
  let page = Math.max(1, pagina), guardados = 0, paginas = 0;
  while (true) {
    if (Date.now() > deadline) return { terminado: false, siguiente_pagina: page, guardados, paginas };
    const { items, next } = await listar(`/productos?page=${page}`, "products");
    paginas++;
    if (items.length === 0) break;
    const { error } = await supabase.from("products").upsert(items.map(filaProducto));
    if (error) throw new Error(`products upsert: ${error.message}`);
    guardados += items.length;
    if (next === -1 || !next) break;
    page = next;
    await dormir(PAUSA_MS);
  }
  return { terminado: true, siguiente_pagina: -1, guardados, paginas };
}

// Cursor persistente (tabla sync_state) para procesos que se reparten en varias llamadas
export async function leerCursor(clave: string): Promise<number> {
  const { data } = await supabase.from("sync_state").select("value").eq("key", clave).maybeSingle();
  return Number((data?.value as any)?.page ?? 1) || 1;
}
export async function guardarCursor(clave: string, page: number) {
  await supabase.from("sync_state").upsert({ key: clave, value: { page }, updated_at: new Date().toISOString() });
}

// ─────────────────────────── VENDEDORES ───────────────────────────

export async function sincronizarVendedores() {
  const { items } = await listar(`/vendedores`, "sellers");
  const rows = items.map((s) => ({
    id: s.id,
    name: (`${s.first_name ?? ""} ${s.last_name ?? ""}`.trim() || s.name || s.email || `Vendedor ${s.id}`),
  }));
  if (rows.length) {
    const { error } = await supabase.from("sellers").upsert(rows);
    if (error) throw new Error(`sellers upsert: ${error.message}`);
  }
  return rows.length;
}
