// Completa el detalle de productos de ventas que quedaron sin ítems (items_synced = false). API v2.
// /api/sync/sale-items?limit=150
import { NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { guardarVentaPorId, dormir } from "@/lib/relbase-sync";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const limit = Number(url.searchParams.get("limit") ?? 150);
  const deadline = Date.now() + 50_000;

  const { data: pending, error } = await supabase
    .from("sales").select("id").eq("items_synced", false)
    .order("sold_at", { ascending: false }).limit(limit);
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  let processed = 0;
  const errores: string[] = [];
  for (const sale of pending ?? []) {
    if (Date.now() > deadline) break;
    try { await guardarVentaPorId(Number(sale.id)); processed++; }
    catch (e) { errores.push(`${sale.id}: ${String(e).slice(0, 150)}`); }
    await dormir(150);
  }

  const { count } = await supabase.from("sales").select("id", { count: "exact", head: true }).eq("items_synced", false);
  return NextResponse.json({ ok: true, processed, remaining: count ?? 0, errores });
}
