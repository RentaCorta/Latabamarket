// Sincroniza vendedores (API v2). Requiere el scope users:read.
import { NextResponse } from "next/server";
import { sincronizarVendedores } from "@/lib/relbase-sync";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ ok: true, imported: await sincronizarVendedores() });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
