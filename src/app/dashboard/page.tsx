"use client";

import { useEffect, useState, useRef, useCallback, type ReactNode } from "react";
import * as XLSX from "xlsx";
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar, PieChart, Pie, LineChart, Line, LabelList,
  XAxis, YAxis, Tooltip, CartesianGrid, Cell, Legend,
} from "recharts";

type Summary = { total: number; neto: number; exempt: number; transactions: number; avg_ticket: number; cost: number; profit: number };
type SlowMover = { product_id: number; name: string; category: string; stock: number; last_sold: string; days_since: number };
type StockCoverage = {
  product_id: number; name: string; category: string;
  stock: number; units_sold: number; units_per_day: number;
  days_coverage: number | null; last_sold: string | null;
  days_since: number | null; stock_value: number;
};
type MonthlyRow = { mes: string; ventas: number; compras_total: number; ventas_neto: number };
type Kpis = {
  range: { from: string; to: string; shift: string };
  summary: Summary;
  prev_summary: Summary;
  daily: { day: string; total: number; neto: number; transactions: number }[];
  hourly: { hour: number; total: number; transactions: number }[];
  top_products: { name: string; units: number; revenue: number }[];
  category_mix: { grupo: string; revenue: number }[];
  sellers: { seller_id: number; seller: string; total: number; transactions: number }[];
  service_weekly: { week: string; grupo: string; units: number; revenue: number }[];
  coffee_weekly: { week: string; units: number; revenue: number }[];
  categories: { category: string; units: number; revenue: number }[];
  purchases_summary: { purchased_neto: number; purchased_total: number; purchases_count: number; sales_neto: number };
  purchases_by_provider: { provider: string; docs: number; neto: number; sales_neto: number }[];
  purchases_vs_sales: { week: string; compras: number; ventas: number }[];
};

// Gastos de personal (honorarios + sueldos), impuestos y marketing desde Google Sheets
type GastoDetalle = { fecha: string; tipo: string; rut: string; nombre: string; glosa: string; monto_bruto: number; retencion_descuentos: number; monto_liquido: number; periodo: string };
type Gastos = {
  ok: boolean;
  rango: { from: string | null; to: string | null };
  honorarios: { cantidad: number; total_bruto: number; total_liquido: number };
  sueldos: { cantidad: number; total_bruto: number; total_liquido: number };
  impuestos: { cantidad: number; total: number };
  marketing: { cantidad: number; total: number };
  total_gastos_personal: number;
  total_impuestos: number;
  total_marketing: number;
  detalle: GastoDetalle[];
};

const clp = (n: unknown) => new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 }).format(Number(n) || 0);
const num = (n: unknown) => new Intl.NumberFormat("es-CL").format(Number(n) || 0);

const MESES_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function nombreMes(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return `${MESES_ES[(m || 1) - 1]} ${y}`;
}

function fmtDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function presetRange(preset: string) {
  const t = new Date();
  const y = t.getFullYear(), m = t.getMonth();
  if (preset === "mes") return { from: fmtDate(new Date(y, m, 1)), to: fmtDate(t) };
  if (preset === "mes_anterior") return { from: fmtDate(new Date(y, m - 1, 1)), to: fmtDate(new Date(y, m, 0)) };
  return { from: fmtDate(new Date(y, m - 2, 1)), to: fmtDate(t) };
}

// Dado "YYYY-MM-DD" devuelve la fecha del lunes de esa semana y el día (0=Lun..6=Dom)
function weekInfo(ymd: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = (dt.getUTCDay() + 6) % 7; // 0=Lun..6=Dom
  dt.setUTCDate(dt.getUTCDate() - dow);
  const weekKey = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
  return { weekKey, dow };
}

const C = { indigo: "#4f46e5", emerald: "#10b981", amber: "#f59e0b", slate: "#cbd5e1", rose: "#f43f5e" };
const MIX: Record<string, string> = { Servicio: "#4f46e5", "Café": "#f59e0b", Retail: "#94a3b8" };

const EXCLUDED_SLOW_CATS = ["GASTRONOMICA TUPUNGATO SPA", "COMPLETOS", "CAFÉ"];

export default function Dashboard({ lockTab }: { lockTab?: string } = {}) {
  const [tab, setTab] = useState(lockTab ?? "general");
  const [preset, setPreset] = useState("mes");
  const [range, setRange] = useState(presetRange("mes"));
  const [shift, setShift] = useState("all");
  const [prodMetric, setProdMetric] = useState<"revenue" | "units">("revenue");
  const [hourMetric, setHourMetric] = useState<"total" | "transactions">("total");
  const [coffeeMetric, setCoffeeMetric] = useState<"units" | "revenue">("units");
  const [serviceMetric, setServiceMetric] = useState<"units" | "revenue">("units");
  const [dowMetric, setDowMetric] = useState<"total" | "neto">("total");
  const [dailyView, setDailyView] = useState<"dia" | "meses">("dia");      // Ventas por día: normal o comparar meses
  const [mesMetric, setMesMetric] = useState<"total" | "neto">("total");
  const [prodSearch, setProdSearch] = useState("");
  const [catSearch, setCatSearch] = useState("");
  const [prodSearchInput, setProdSearchInput] = useState("");
  const [catSearchInput, setCatSearchInput] = useState("");
  const prodDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const catDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleProdSearch = useCallback((v: string) => {
    setProdSearchInput(v);
    if (prodDebounce.current) clearTimeout(prodDebounce.current);
    prodDebounce.current = setTimeout(() => setProdSearch(v), 150);
  }, []);
  const handleCatSearch = useCallback((v: string) => {
    setCatSearchInput(v);
    if (catDebounce.current) clearTimeout(catDebounce.current);
    catDebounce.current = setTimeout(() => setCatSearch(v), 150);
  }, []);
  const [slowDays, setSlowDays] = useState(15);
  const [slowCat, setSlowCat] = useState("todas");
  const [slowMovers, setSlowMovers] = useState<SlowMover[]>([]);
  const [coverage, setCoverage] = useState<StockCoverage[]>([]);
  const [covWindow, setCovWindow] = useState(30);
  const [covCritDays, setCovCritDays] = useState(7);
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [gastos, setGastos] = useState<Gastos | null>(null);
  const [monthly, setMonthly] = useState<MonthlyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Filtros aplicados (los que viajan al backend)
  const [appliedCats, setAppliedCats] = useState<Set<string>>(new Set());
  const [appliedProds, setAppliedProds] = useState<Set<string>>(new Set());
  // Filtros pendientes (lo que el usuario está editando, todavía sin aplicar)
  const [pendingCats, setPendingCats] = useState<Set<string>>(new Set());
  const [pendingProds, setPendingProds] = useState<Set<string>>(new Set());
  const [catFilterOpen, setCatFilterOpen] = useState(false);
  const [prodFilterOpen, setProdFilterOpen] = useState(false);
  // Opciones disponibles para los filtros (independientes de los filtros activos)
  const [filterOpts, setFilterOpts] = useState<{ categories: string[]; products: string[] }>({ categories: [], products: [] });

  useEffect(() => {
    setLoading(true);
    const q = new URLSearchParams({ from: range.from, to: range.to, shift });
    if (appliedCats.size > 0) q.set("cats", [...appliedCats].join(","));
    if (appliedProds.size > 0) q.set("prods", [...appliedProds].join(","));
    fetch(`/api/kpis?${q}`)
      .then((r) => r.json())
      .then((d) => { d.ok ? setKpis(d) : setError(d.error); setLoading(false); })
      .catch((e) => { setError(String(e)); setLoading(false); });
  }, [range, shift, appliedCats, appliedProds]);

  // Cargar gastos (honorarios + sueldos + impuestos + marketing) según el rango
  useEffect(() => {
    const q = new URLSearchParams({ from: range.from, to: range.to });
    fetch(`/api/gastos?${q}`)
      .then((r) => r.json())
      .then((d) => { if (d.ok) setGastos(d); else setGastos(null); })
      .catch(() => setGastos(null));
  }, [range]);

  // Cargar evolución mes a mes (ventas + compras por mes) según el rango
  useEffect(() => {
    const q = new URLSearchParams({ from: range.from, to: range.to });
    fetch(`/api/monthly?${q}`)
      .then((r) => r.json())
      .then((d) => { if (d.ok) setMonthly(d.months ?? []); else setMonthly([]); })
      .catch(() => setMonthly([]));
  }, [range]);

  // Cargar opciones de filtros una sola vez al montar
  useEffect(() => {
    fetch("/api/filter-options")
      .then((r) => r.json())
      .then((d) => { if (d.ok) setFilterOpts({ categories: d.categories ?? [], products: d.products ?? [] }); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch(`/api/slow-movers?days=${slowDays}`)
      .then((r) => r.json())
      .then((d) => { if (d.ok) setSlowMovers(d.slow_movers ?? []); })
      .catch(() => {});
  }, [slowDays]);

  // Cargar cobertura de stock (reponer urgente / liquidar)
  useEffect(() => {
    fetch(`/api/stock-coverage?window=${covWindow}`)
      .then((r) => r.json())
      .then((d) => { if (d.ok) setCoverage(d.products ?? []); })
      .catch(() => {});
  }, [covWindow]);

  const applyPreset = (p: string) => { setPreset(p); setRange(presetRange(p)); };
  const applyCustom = (field: "from" | "to", v: string) => { setPreset("custom"); setRange((r) => ({ ...r, [field]: v })); };
  const delta = (cur: unknown, prev: unknown) => { const a = Number(cur), b = Number(prev); return b > 0 ? ((a - b) / b) * 100 : null; };

  // Exporta cualquier arreglo de objetos a un archivo Excel.
  const exportToExcel = (rows: Record<string, unknown>[], sheetName: string, fileName: string) => {
    if (!rows.length) return;
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 30));
    XLSX.writeFile(wb, `${fileName}.xlsx`);
  };

  // Toggle helper para multi-selección
  const toggleSetItem = (setter: (fn: (s: Set<string>) => Set<string>) => void, item: string) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(item)) next.delete(item); else next.add(item);
      return next;
    });
  };

  // Comparar Sets como strings ordenados para detectar cambios pendientes
  const setKey = (s: Set<string>) => [...s].sort().join("|");
  const filtersDirty = setKey(pendingCats) !== setKey(appliedCats) || setKey(pendingProds) !== setKey(appliedProds);
  const applyFilters = () => { setAppliedCats(new Set(pendingCats)); setAppliedProds(new Set(pendingProds)); };
  const clearFilters = () => { setPendingCats(new Set()); setPendingProds(new Set()); setAppliedCats(new Set()); setAppliedProds(new Set()); };
  const hasActiveFilters = appliedCats.size > 0 || appliedProds.size > 0;

  const exportServiceExcel = () => {
    if (!kpis) return;
    const weeks = [...new Set(kpis.service_weekly.map((r) => r.week))].sort();
    const val = (w: string, g: string, k: "units" | "revenue") => {
      const row = kpis.service_weekly.find((r) => r.week === w && r.grupo === g);
      return row ? Number(row[k]) : 0;
    };
    const rows = weeks.map((w) => ({
      Semana: `Sem. ${w.slice(5)}`,
      "Completos (cant)": val(w, "Completos", "units"), "Completos ($)": val(w, "Completos", "revenue"),
      "Churrascos (cant)": val(w, "Churrascos", "units"), "Churrascos ($)": val(w, "Churrascos", "revenue"),
      "Sandwiches (cant)": val(w, "Sandwiches", "units"), "Sandwiches ($)": val(w, "Sandwiches", "revenue"),
      "Total (cant)": val(w, "Completos", "units") + val(w, "Churrascos", "units") + val(w, "Sandwiches", "units"),
      "Total ($)": val(w, "Completos", "revenue") + val(w, "Churrascos", "revenue") + val(w, "Sandwiches", "revenue"),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Servicio");
    XLSX.writeFile(wb, `servicio-${kpis.range.from}-a-${kpis.range.to}.xlsx`);
  };

  const exportSlowExcel = () => {
    const filtered = slowMovers
      .filter((s) => !EXCLUDED_SLOW_CATS.includes(s.category))
      .filter((s) => slowCat === "todas" || s.category === slowCat)
      .filter((s) => appliedCats.size === 0 || appliedCats.has(s.category))
      .filter((s) => appliedProds.size === 0 || appliedProds.has(s.name));
    const rows = filtered.map((s) => ({
      Producto: s.name, "Categoría": s.category, Stock: Number(s.stock),
      "Última venta": s.last_sold, "Días sin vender": Number(s.days_since),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Sin rotación");
    XLSX.writeFile(wb, `sin-rotacion-${slowDays}dias.xlsx`);
  };

  const exportGastosExcel = () => {
    if (!gastos) return;
    const etiquetaTipo = (t: string) =>
      t === "honorario" ? "Honorario" : t === "sueldo" ? "Sueldo"
        : t === "impuesto" ? "Impuesto"
        : (t === "marketing" || t === "publicidad") ? "Marketing" : t;
    const rows = gastos.detalle.map((g) => ({
      Fecha: g.fecha,
      Tipo: etiquetaTipo(g.tipo),
      RUT: g.rut,
      Nombre: g.nombre,
      Glosa: g.glosa,
      "Monto bruto": Number(g.monto_bruto),
      "Retención/Descuentos": Number(g.retencion_descuentos),
      "Monto líquido": Number(g.monto_liquido),
    }));
    exportToExcel(rows, "Gastos", `gastos-${range.from}-a-${range.to}`);
  };

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:py-8 md:px-8">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src="/logo-lataba.png" alt="La Taba" className="h-10 w-auto rounded-md sm:h-12" />
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">La Taba · Panel de KPIs</h1>
          </div>
          <a href="/dashboard/mantenedor" className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">⚙ Mapeo proveedores</a>
        </div>
        <p className="mt-1 text-sm text-slate-500">
          {range.from} a {range.to}{shift !== "all" && tab !== "compras" && ` · turno ${shift === "manana" ? "mañana" : "tarde"}`}
        </p>

        {/* Pestañas */}
        {!lockTab && (
        <div className="mt-5 flex gap-1.5 overflow-x-auto border-b border-slate-200">
          {[["general", "General"], ["productos", "Productos y categorías"], ["compras", "Compras"]].map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)}
              className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium transition ${tab === k ? "border-indigo-600 text-indigo-600" : "border-transparent text-slate-500 hover:text-slate-700"}`}>{l}</button>
          ))}
        </div>
        )}

        {/* Filtros (aplican a todas las pestañas) */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap gap-1.5">
            {[["mes", "Este mes"], ["mes_anterior", "Mes anterior"], ["3meses", "Últimos 3 meses"]].map(([k, l]) => (
              <button key={k} onClick={() => applyPreset(k)}
                className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${preset === k ? "bg-slate-900 text-white" : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"}`}>{l}</button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 text-sm">
            <input type="date" value={range.from} onChange={(e) => applyCustom("from", e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5" />
            <span className="text-slate-400">→</span>
            <input type="date" value={range.to} onChange={(e) => applyCustom("to", e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5" />
          </div>
          <MultiFilter
            label="Categorías"
            options={filterOpts.categories}
            selected={pendingCats}
            onToggle={(v) => toggleSetItem(setPendingCats, v)}
            onClear={() => setPendingCats(new Set())}
            open={catFilterOpen}
            setOpen={setCatFilterOpen}
          />
          <MultiFilter
            label="Productos"
            options={filterOpts.products}
            selected={pendingProds}
            onToggle={(v) => toggleSetItem(setPendingProds, v)}
            onClear={() => setPendingProds(new Set())}
            open={prodFilterOpen}
            setOpen={setProdFilterOpen}
          />
          {filtersDirty && (
            <button onClick={applyFilters}
              className="rounded-full bg-indigo-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-indigo-700">
              Aplicar filtros
            </button>
          )}
          {hasActiveFilters && !filtersDirty && (
            <button onClick={clearFilters}
              className="rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100">
              Limpiar
            </button>
          )}
          {tab !== "compras" && (
            <div className="flex gap-1.5 sm:ml-auto">
              {[["all", "Todo el día"], ["manana", "Mañana"], ["tarde", "Tarde"]].map(([k, l]) => (
                <button key={k} onClick={() => setShift(k)}
                  className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${shift === k ? "bg-indigo-600 text-white" : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"}`}>{l}</button>
              ))}
            </div>
          )}
        </div>

        {hasActiveFilters && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>Filtros activos:</span>
            {[...appliedCats].map((c) => (
              <span key={`c-${c}`} className="rounded-full bg-indigo-50 px-2 py-0.5 text-indigo-700">📁 {c}</span>
            ))}
            {[...appliedProds].map((p) => (
              <span key={`p-${p}`} className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">📦 {p}</span>
            ))}
          </div>
        )}

        {error && <div className="mt-6 rounded-xl bg-rose-50 p-4 text-rose-700">Error: {error}</div>}
        {loading && <div className="mt-6 text-slate-400">Cargando…</div>}

        {/* ===== PESTAÑA GENERAL ===== */}
        {kpis && !loading && tab === "general" && (
          <>
            <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
              <Kpi title="Ventas" value={clp(kpis.summary.total)} delta={delta(kpis.summary.total, kpis.prev_summary?.total)} />
              <Kpi title="Venta neta + Exenta" value={clp(kpis.summary.neto)} delta={delta(kpis.summary.neto, kpis.prev_summary?.neto)} />
              <Kpi title="Venta neta" value={clp(Number(kpis.summary.neto) - Number(kpis.summary.exempt))} delta={delta(Number(kpis.summary.neto) - Number(kpis.summary.exempt), kpis.prev_summary ? Number(kpis.prev_summary.neto) - Number(kpis.prev_summary.exempt) : undefined)} />
              <Kpi title="Venta exenta" value={clp(kpis.summary.exempt)} delta={delta(kpis.summary.exempt, kpis.prev_summary?.exempt)} />
              <Kpi title="Costo total productos" value={clp(kpis.summary.cost)} delta={delta(kpis.summary.cost, kpis.prev_summary?.cost)} />
              <Kpi title="Utilidad" value={clp(kpis.summary.profit)} delta={delta(kpis.summary.profit, kpis.prev_summary?.profit)}
                sub={Number(kpis.summary.neto) > 0 ? `margen ${Math.round((Number(kpis.summary.profit) / Number(kpis.summary.neto)) * 100)}%` : undefined} />
              <Kpi title="Ticket promedio" value={clp(kpis.summary.avg_ticket)} delta={delta(kpis.summary.avg_ticket, kpis.prev_summary?.avg_ticket)} />
              <Kpi title="Transacciones" value={num(kpis.summary.transactions)} delta={delta(kpis.summary.transactions, kpis.prev_summary?.transactions)} />
            </div>

            <Card className="mt-4" title="Ventas por día"
              action={
                <div className="flex flex-wrap items-center gap-2">
                  {dailyView === "meses" && (
                    <Toggle value={mesMetric} onChange={(v) => setMesMetric(v as "total" | "neto")} options={[["total", "Ventas"], ["neto", "Venta neta"]]} />
                  )}
                  <Toggle value={dailyView} onChange={(v) => setDailyView(v as "dia" | "meses")} options={[["dia", "Por día"], ["meses", "Mes a mes"]]} />
                </div>
              }>
              {dailyView === "meses" ? (() => {
                // Totales por mes dentro del rango filtrado
                const porMes: Record<string, { total: number; neto: number; trx: number; dias: Set<string> }> = {};
                for (const d of kpis.daily) {
                  const ym = d.day.slice(0, 7);
                  const m = (porMes[ym] ??= { total: 0, neto: 0, trx: 0, dias: new Set<string>() });
                  m.total += Number(d.total); m.neto += Number(d.neto); m.trx += Number(d.transactions); m.dias.add(d.day);
                }
                const meses = Object.keys(porMes).sort();
                if (meses.length === 0) return <p className="py-6 text-center text-sm text-slate-400">Sin ventas en el período.</p>;

                const filasMes = meses.map((ym, i) => {
                  const m = porMes[ym];
                  const val = mesMetric === "neto" ? m.neto : m.total;
                  const prev = i > 0 ? (mesMetric === "neto" ? porMes[meses[i - 1]].neto : porMes[meses[i - 1]].total) : null;
                  const varPct = prev && prev > 0 ? ((val - prev) / prev) * 100 : null;
                  return {
                    ym, val, varPct, trx: m.trx, dias: m.dias.size,
                    ticket: m.trx > 0 ? m.total / m.trx : 0,
                    promDia: m.dias.size > 0 ? val / m.dias.size : 0,
                  };
                });
                const hoyYm = fmtDate(new Date()).slice(0, 7);
                const parcial = (ym: string) => ym === hoyYm || ym === range.to.slice(0, 7) && range.to < fmtDate(new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0));

                return (
                  <>
                    {meses.length < 2 && (
                      <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
                        El rango de arriba tiene un solo mes. Para comparar, elige otro rango o{" "}
                        <button onClick={() => applyPreset("3meses")} className="font-semibold underline">ver los últimos 3 meses</button>.
                      </p>
                    )}
                    <ResponsiveContainer width="100%" height={280}>
                      <BarChart data={filasMes.map((f) => ({ mes: nombreMes(f.ym), val: f.val, ym: f.ym }))} margin={{ top: 24, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                        <XAxis dataKey="mes" tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false}
                          tickFormatter={(v) => v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(0)}M` : `$${Math.round(v / 1000)}K`} />
                        <Tooltip formatter={(v) => [clp(v), mesMetric === "neto" ? "Venta neta" : "Ventas"]} />
                        <Bar dataKey="val" radius={[4, 4, 0, 0]}>
                          {filasMes.map((f) => <Cell key={f.ym} fill={parcial(f.ym) ? "#a5b4fc" : C.indigo} />)}
                          <LabelList dataKey="val" position="top" fill="#334155" fontSize={12} fontWeight={600}
                            formatter={(v: unknown) => { const n = Number(v) || 0; return n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1).replace(".", ",")}M` : clp(n); }} />
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>

                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-slate-500">
                            <th className="pb-2 pr-4 font-medium">Mes</th>
                            <th className="pb-2 px-3 text-right font-medium">{mesMetric === "neto" ? "Venta neta" : "Ventas"}</th>
                            <th className="pb-2 px-3 text-right font-medium">vs mes anterior</th>
                            <th className="pb-2 px-3 text-right font-medium">Promedio diario</th>
                            <th className="pb-2 px-3 text-right font-medium">Transacciones</th>
                            <th className="pb-2 pl-3 text-right font-medium">Ticket prom.</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[...filasMes].reverse().map((f) => (
                            <tr key={f.ym} className="border-t border-slate-100">
                              <td className="py-2 pr-4 whitespace-nowrap">
                                <span className="capitalize">{nombreMes(f.ym)}</span>
                                {parcial(f.ym) && <span className="ml-1.5 text-xs text-slate-400">(en curso, {f.dias} días)</span>}
                              </td>
                              <td className="py-2 px-3 text-right font-semibold tabular-nums whitespace-nowrap">{clp(f.val)}</td>
                              <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">
                                {f.varPct === null ? <span className="text-slate-300">—</span> : (
                                  <span className={`rounded-full px-1.5 py-0.5 text-xs font-medium ${f.varPct >= 0 ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
                                    {f.varPct >= 0 ? "▲" : "▼"} {Math.abs(f.varPct).toFixed(1)}%
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{clp(f.promDia)}</td>
                              <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{num(f.trx)}</td>
                              <td className="py-2 pl-3 text-right tabular-nums whitespace-nowrap">{clp(f.ticket)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <p className="mt-2 text-xs text-slate-400">Cada mes contra el mes anterior. Un mes en curso o cortado por el filtro (barra más clara) tiene menos días; para compararlo de forma justa, mira el promedio diario.</p>
                    </div>
                  </>
                );
              })() : (
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={kpis.daily.map((d) => ({ label: d.day.slice(5), total: Number(d.total), neto: Number(d.neto) }))}>
                  <defs>
                    <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.indigo} stopOpacity={0.25} /><stop offset="100%" stopColor={C.indigo} stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="g1b" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.emerald} stopOpacity={0.2} /><stop offset="100%" stopColor={C.emerald} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} tickFormatter={(v) => `$${Math.round(v / 1000)}K`} />
                  <Tooltip formatter={(v) => clp(v)} />
                  <Legend />
                  <Area type="monotone" dataKey="total" name="Ventas" stroke={C.indigo} strokeWidth={2} fill="url(#g1)" />
                  <Area type="monotone" dataKey="neto" name="Venta neta" stroke={C.emerald} strokeWidth={2} fill="url(#g1b)" />
                </AreaChart>
              </ResponsiveContainer>
              )}
            </Card>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <Card title="Productos más vendidos" action={<Toggle value={prodMetric} onChange={(v) => setProdMetric(v as "revenue" | "units")} options={[["revenue", "Ingreso"], ["units", "Cantidad"]]} />}>
                <ResponsiveContainer width="100%" height={420}>
                  <BarChart layout="vertical" margin={{ left: 8, right: 16 }} barCategoryGap={8}
                    data={[...kpis.top_products].sort((a, b) => Number(b[prodMetric]) - Number(a[prodMetric])).slice(0, 10).map((p) => ({ name: p.name, val: Number(p[prodMetric]) }))}>
                    <XAxis type="number" tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} tickFormatter={(v) => prodMetric === "revenue" ? `$${Math.round(v / 1000)}K` : num(v)} />
                    <YAxis type="category" dataKey="name" width={170} interval={0}
                      tick={{ fontSize: 11, fill: "#475569" }} axisLine={false} tickLine={false}
                      tickFormatter={(v: string) => v.length > 26 ? v.slice(0, 25) + "…" : v} />
                    <Tooltip formatter={(v) => prodMetric === "revenue" ? clp(v) : num(v)} />
                    <Bar dataKey="val" fill={C.emerald} radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </Card>

              <Card title="Ventas por hora" action={<Toggle value={hourMetric} onChange={(v) => setHourMetric(v as "total" | "transactions")} options={[["total", "Ingreso"], ["transactions", "Cantidad"]]} />}>
                {(() => {
                  const data = kpis.hourly.map((h) => ({ hour: `${h.hour}h`, val: Number(h[hourMetric]) }));
                  const max = Math.max(...data.map((d) => d.val), 0);
                  return (
                    <ResponsiveContainer width="100%" height={340}>
                      <BarChart data={data}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                        <XAxis dataKey="hour" tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} tickFormatter={(v) => hourMetric === "total" ? `$${Math.round(v / 1000)}K` : num(v)} />
                        <Tooltip formatter={(v) => hourMetric === "total" ? clp(v) : num(v)} />
                        <Bar dataKey="val" radius={[4, 4, 0, 0]}>{data.map((d, i) => <Cell key={i} fill={d.val === max ? C.amber : C.slate} />)}</Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  );
                })()}
              </Card>
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <Card title="Café de máquina semana a semana" action={<Toggle value={coffeeMetric} onChange={(v) => setCoffeeMetric(v as "units" | "revenue")} options={[["units", "Cantidad"], ["revenue", "Ingreso"]]} />}>
                {(() => {
                  const total = kpis.coffee_weekly.reduce((a, c) => a + Number(c[coffeeMetric]), 0);
                  return (
                    <>
                      <p className="mb-3 text-sm text-slate-500">
                        Total del período: <span className="font-bold text-slate-900">{coffeeMetric === "revenue" ? clp(total) : `${num(total)} cafés`}</span>
                      </p>
                      <ResponsiveContainer width="100%" height={270}>
                        <BarChart data={kpis.coffee_weekly.map((c) => ({ week: `Sem. ${c.week.slice(5)}`, val: Number(c[coffeeMetric]) }))}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                          <XAxis dataKey="week" tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                          <YAxis tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} tickFormatter={(v) => coffeeMetric === "revenue" ? `$${Math.round(v / 1000)}K` : num(v)} />
                          <Tooltip formatter={(v) => coffeeMetric === "revenue" ? clp(v) : num(v)} />
                          <Bar dataKey="val" fill={C.amber} radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </>
                  );
                })()}
              </Card>

              <Card title="Ventas por vendedor" action={
                <button onClick={() => exportToExcel(
                  kpis.sellers.map((s) => ({ Vendedor: s.seller, Total: Number(s.total), Transacciones: Number(s.transactions) })),
                  "Vendedores", `vendedores-${kpis.range.from}-a-${kpis.range.to}`
                )} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
              }>
                {(() => {
                  const max = Math.max(...kpis.sellers.map((s) => Number(s.total)), 1);
                  return (
                    <div className="space-y-3">
                      {kpis.sellers.map((s) => (
                        <div key={s.seller_id ?? s.seller}>
                          <div className="flex justify-between text-sm">
                            <span className="text-slate-600">{s.seller}</span>
                            <span className="font-semibold">{clp(s.total)}</span>
                          </div>
                          <div className="mt-1 h-2 rounded-full bg-slate-100">
                            <div className="h-2 rounded-full bg-indigo-500" style={{ width: `${(Number(s.total) / max) * 100}%` }} />
                          </div>
                          <div className="mt-0.5 text-xs text-slate-400">{num(s.transactions)} transacciones</div>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </Card>
            </div>

            <Card className="mt-4" title="Servicio semana a semana"
              action={
                <div className="flex items-center gap-2">
                  <button onClick={exportServiceExcel} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                  <Toggle value={serviceMetric} onChange={(v) => setServiceMetric(v as "units" | "revenue")} options={[["units", "Cantidad"], ["revenue", "Ingreso"]]} />
                </div>
              }>
              {(() => {
                const weeks = [...new Set(kpis.service_weekly.map((r) => r.week))].sort();
                const cell = (w: string, g: string) => {
                  const row = kpis.service_weekly.find((r) => r.week === w && r.grupo === g);
                  return row ? Number(row[serviceMetric]) : 0;
                };
                const f = serviceMetric === "revenue" ? clp : num;
                const totC = weeks.reduce((a, w) => a + cell(w, "Completos"), 0);
                const totCh = weeks.reduce((a, w) => a + cell(w, "Churrascos"), 0);
                const totSa = weeks.reduce((a, w) => a + cell(w, "Sandwiches"), 0);
                return (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-slate-500">
                          <th className="pb-2 font-medium">Semana</th>
                          <th className="pb-2 text-right font-medium">Completos</th>
                          <th className="pb-2 text-right font-medium">Churrascos</th>
                          <th className="pb-2 text-right font-medium">Sandwiches</th>
                          <th className="pb-2 text-right font-medium">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {weeks.map((w) => {
                          const c = cell(w, "Completos"), ch = cell(w, "Churrascos"), sa = cell(w, "Sandwiches");
                          return (
                            <tr key={w} className="border-t border-slate-100">
                              <td className="py-2 whitespace-nowrap">Sem. {w.slice(5)}</td>
                              <td className="py-2 text-right">{f(c)}</td>
                              <td className="py-2 text-right">{f(ch)}</td>
                              <td className="py-2 text-right">{f(sa)}</td>
                              <td className="py-2 text-right font-semibold">{f(c + ch + sa)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-slate-300 font-bold">
                          <td className="py-2">Total</td>
                          <td className="py-2 text-right">{f(totC)}</td>
                          <td className="py-2 text-right">{f(totCh)}</td>
                          <td className="py-2 text-right">{f(totSa)}</td>
                          <td className="py-2 text-right">{f(totC + totCh + totSa)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                );
              })()}
            </Card>

            <Card className="mt-4" title="Ventas por semana y día"
              action={
                <div className="flex items-center gap-2">
                  <button onClick={() => {
                    const DOW = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
                    const rows: Record<string, number[]> = {};
                    for (const d of kpis.daily) {
                      const { weekKey, dow } = weekInfo(d.day);
                      if (!rows[weekKey]) rows[weekKey] = [0, 0, 0, 0, 0, 0, 0];
                      rows[weekKey][dow] += Number(dowMetric === "neto" ? d.neto : d.total);
                    }
                    const keys = Object.keys(rows).sort();
                    const out = keys.map((w) => {
                      const r: Record<string, unknown> = { Semana: `Sem. ${w.slice(5)}` };
                      DOW.forEach((d, i) => { r[d] = rows[w][i]; });
                      r["Total"] = rows[w].reduce((a, b) => a + b, 0);
                      return r;
                    });
                    exportToExcel(out, "Ventas semana-dia", `ventas-semana-dia-${kpis.range.from}-a-${kpis.range.to}`);
                  }} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                  <Toggle value={dowMetric} onChange={(v) => setDowMetric(v as "total" | "neto")} options={[["total", "Ventas"], ["neto", "Venta neta"]]} />
                </div>
              }>
              <p className="mb-3 text-xs text-slate-500">Cada fila es una semana; las columnas son los días, para comparar el mismo día entre semanas.</p>
              {(() => {
                const DOW = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
                const rows: Record<string, number[]> = {};
                for (const d of kpis.daily) {
                  const { weekKey, dow } = weekInfo(d.day);
                  if (!rows[weekKey]) rows[weekKey] = [0, 0, 0, 0, 0, 0, 0];
                  rows[weekKey][dow] += Number(dowMetric === "neto" ? d.neto : d.total);
                }
                const weekKeys = Object.keys(rows).sort();
                const colTot = [0, 0, 0, 0, 0, 0, 0];
                weekKeys.forEach((w) => rows[w].forEach((v, i) => { colTot[i] += v; }));
                const grand = colTot.reduce((a, b) => a + b, 0);
                return (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-slate-500">
                          <th className="pb-2 pr-2 font-medium">Semana</th>
                          {DOW.map((d) => <th key={d} className="pb-2 px-2 text-right font-medium">{d}</th>)}
                          <th className="pb-2 pl-2 text-right font-medium">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {weekKeys.map((w) => {
                          const vals = rows[w];
                          const tot = vals.reduce((a, b) => a + b, 0);
                          return (
                            <tr key={w} className="border-t border-slate-100">
                              <td className="py-2 pr-2 whitespace-nowrap">Sem. {w.slice(5)}</td>
                              {vals.map((v, i) => <td key={i} className="py-2 px-2 text-right tabular-nums whitespace-nowrap">{clp(v)}</td>)}
                              <td className="py-2 pl-2 text-right font-semibold tabular-nums whitespace-nowrap">{clp(tot)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-slate-300 font-bold">
                          <td className="py-2 pr-2">Total</td>
                          {colTot.map((v, i) => <td key={i} className="py-2 px-2 text-right tabular-nums whitespace-nowrap">{clp(v)}</td>)}
                          <td className="py-2 pl-2 text-right tabular-nums whitespace-nowrap">{clp(grand)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                );
              })()}
            </Card>

            <Card className="mt-4" title="Mix de venta por grupo">
              <ResponsiveContainer width="100%" height={260}>
                <PieChart>
                  <Pie data={kpis.category_mix.map((c) => ({ name: c.grupo, value: Number(c.revenue) }))} dataKey="value" nameKey="name" innerRadius={60} outerRadius={100} paddingAngle={2}>
                    {kpis.category_mix.map((c, i) => <Cell key={i} fill={MIX[c.grupo] ?? "#94a3b8"} />)}
                  </Pie>
                  <Tooltip formatter={(v) => clp(v)} />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </Card>
          </>
        )}

        {/* ===== PESTAÑA PRODUCTOS Y CATEGORÍAS ===== */}
        {kpis && !loading && tab === "productos" && (() => {
          const prodFiltered = [...kpis.top_products]
            .filter((p) => p.name.toLowerCase().includes(prodSearch.toLowerCase()))
            .sort((a, b) => Number(b.revenue) - Number(a.revenue));
          const catFiltered = [...kpis.categories]
            .filter((c) => c.category.toLowerCase().includes(catSearch.toLowerCase()))
            .sort((a, b) => Number(b.revenue) - Number(a.revenue));
          const slowCats = [...new Set(slowMovers.map((s) => s.category).filter((c) => c && !EXCLUDED_SLOW_CATS.includes(c)))].sort();
          const slowFiltered = slowMovers
            .filter((s) => !EXCLUDED_SLOW_CATS.includes(s.category))
            .filter((s) => slowCat === "todas" || s.category === slowCat)
            .filter((s) => appliedCats.size === 0 || appliedCats.has(s.category))
            .filter((s) => appliedProds.size === 0 || appliedProds.has(s.name));

          // Cobertura de stock
          const reponer = coverage
            .filter((c) => c.days_coverage !== null && Number(c.days_coverage) <= covCritDays)
            .sort((a, b) => Number(a.days_coverage) - Number(b.days_coverage));
          const liquidar = coverage
            .filter((c) => Number(c.units_sold) === 0)
            .sort((a, b) => Number(b.stock_value) - Number(a.stock_value));
          const valorLiquidar = liquidar.reduce((a, c) => a + Number(c.stock_value), 0);

          return (
            <>
              <Card className="mt-6" title="Productos con stock sin venta">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <select value={slowDays} onChange={(e) => { setSlowDays(Number(e.target.value)); setSlowCat("todas"); }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
                    <option value={7}>7+ días sin venta</option>
                    <option value={15}>15+ días sin venta</option>
                    <option value={30}>30+ días sin venta</option>
                    <option value={60}>60+ días sin venta</option>
                  </select>
                  <select value={slowCat} onChange={(e) => setSlowCat(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
                    <option value="todas">Todas las categorías</option>
                    {slowCats.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <button onClick={exportSlowExcel} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                  <span className="ml-auto text-xs text-slate-400">{slowFiltered.length} productos</span>
                </div>
                <p className="mb-3 text-xs text-slate-500">Productos con stock disponible que se vendían pero llevan tiempo sin venderse — candidatos a oferta para rotarlos rápido.</p>
                <div className="max-h-[420px] overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-white">
                      <tr className="text-left text-slate-500">
                        <th className="pb-2 pr-4 font-medium">Producto</th>
                        <th className="pb-2 px-4 font-medium">Categoría</th>
                        <th className="pb-2 px-4 text-right font-medium">Stock</th>
                        <th className="pb-2 px-4 text-right font-medium">Última venta</th>
                        <th className="pb-2 pl-6 text-right font-medium">Días sin vender</th>
                      </tr>
                    </thead>
                    <tbody>
                      {slowFiltered.map((s) => (
                        <tr key={s.product_id} className="border-t border-slate-100">
                          <td className="py-1.5 pr-4">{s.name}</td>
                          <td className="py-1.5 px-4 text-slate-500 whitespace-nowrap">{s.category ?? "—"}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums">{num(s.stock)}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums whitespace-nowrap">{s.last_sold}</td>
                          <td className="py-1.5 pl-6 text-right font-semibold tabular-nums">{num(s.days_since)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* ── Reponer urgente (stock crítico por días de cobertura) ── */}
              <Card className="mt-4" title={`Reponer urgente — stock crítico (${reponer.length})`}
                action={
                  <div className="flex items-center gap-2">
                    <select value={covWindow} onChange={(e) => setCovWindow(Number(e.target.value))}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
                      <option value={15}>Ritmo últimos 15 días</option>
                      <option value={30}>Ritmo últimos 30 días</option>
                      <option value={60}>Ritmo últimos 60 días</option>
                    </select>
                    <select value={covCritDays} onChange={(e) => setCovCritDays(Number(e.target.value))}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
                      <option value={3}>&lt; 3 días cobertura</option>
                      <option value={7}>&lt; 7 días cobertura</option>
                      <option value={14}>&lt; 14 días cobertura</option>
                    </select>
                    <button onClick={() => exportToExcel(
                      reponer.map((c) => ({
                        Producto: c.name, "Categoría": c.category, Stock: Number(c.stock),
                        "Vendido (período)": Number(c.units_sold), "Venta/día": Number(c.units_per_day),
                        "Días cobertura": Number(c.days_coverage),
                      })),
                      "Reponer urgente", `reponer-urgente-${range.from}-a-${range.to}`
                    )} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                  </div>
                }>
                <p className="mb-3 text-xs text-slate-500">Productos que se venden bien y están por agotarse. Los días de cobertura indican cuánto dura el stock al ritmo de venta actual.</p>
                <div className="max-h-[420px] overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-white">
                      <tr className="text-left text-slate-500">
                        <th className="pb-2 pr-4 font-medium">Producto</th>
                        <th className="pb-2 px-4 text-right font-medium">Stock</th>
                        <th className="pb-2 px-4 text-right font-medium">Venta/día</th>
                        <th className="pb-2 pl-6 text-right font-medium">Días cobertura</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reponer.map((c) => (
                        <tr key={c.product_id} className="border-t border-slate-100">
                          <td className="py-1.5 pr-4">{c.name}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums">{num(c.stock)}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums">{num(c.units_per_day)}</td>
                          <td className="py-1.5 pl-6 text-right font-semibold tabular-nums">
                            <span className={Number(c.days_coverage) <= 3 ? "text-rose-600" : "text-amber-600"}>
                              {num(c.days_coverage)} días
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* ── No reponer / liquidar ── */}
              <Card className="mt-4" title={`No reponer / liquidar (${liquidar.length})`}
                action={
                  <button onClick={() => exportToExcel(
                    liquidar.map((c) => ({
                      Producto: c.name, "Categoría": c.category, Stock: Number(c.stock),
                      "Valor inmovilizado": Number(c.stock_value),
                      "Última venta": c.last_sold ?? "Sin ventas en período",
                    })),
                    "Liquidar", `liquidar-stock-${range.from}-a-${range.to}`
                  )} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                }>
                <p className="mb-3 text-xs text-slate-500">
                  Productos con stock pero sin ventas en los últimos {covWindow} días. Capital inmovilizado: <span className="font-semibold text-slate-700">{clp(valorLiquidar)}</span>. Candidatos a liquidar para recuperar caja y espacio.
                </p>
                <div className="max-h-[420px] overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-white">
                      <tr className="text-left text-slate-500">
                        <th className="pb-2 pr-4 font-medium">Producto</th>
                        <th className="pb-2 px-4 font-medium">Categoría</th>
                        <th className="pb-2 px-4 text-right font-medium">Stock</th>
                        <th className="pb-2 pl-6 text-right font-medium">Valor inmovilizado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {liquidar.map((c) => (
                        <tr key={c.product_id} className="border-t border-slate-100">
                          <td className="py-1.5 pr-4">{c.name}</td>
                          <td className="py-1.5 px-4 text-slate-500 whitespace-nowrap">{c.category ?? "—"}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums">{num(c.stock)}</td>
                          <td className="py-1.5 pl-6 text-right font-semibold tabular-nums whitespace-nowrap">{clp(c.stock_value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <Card title={`Productos vendidos (${prodFiltered.length})`}
                  action={
                    <div className="flex items-center gap-2">
                      <input value={prodSearchInput} onChange={(e) => handleProdSearch(e.target.value)} placeholder="Buscar producto…" className="w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs sm:w-40" />
                      <button onClick={() => exportToExcel(
                        prodFiltered.map((p) => ({ Producto: p.name, Cantidad: Number(p.units), Monto: Number(p.revenue) })),
                        "Productos", `productos-${kpis.range.from}-a-${kpis.range.to}`
                      )} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                    </div>
                  }>
                  <div className="max-h-[560px] overflow-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-white">
                        <tr className="text-left text-slate-500">
                          <th className="pb-2 pr-4 font-medium">Producto</th>
                          <th className="pb-2 px-4 text-right font-medium">Cantidad</th>
                          <th className="pb-2 pl-6 text-right font-medium">Monto</th>
                        </tr>
                      </thead>
                      <tbody>
                        {prodFiltered.map((p, i) => (
                          <tr key={i} className="border-t border-slate-100">
                            <td className="py-1.5 pr-4">{p.name}</td>
                            <td className="py-1.5 px-4 text-right tabular-nums whitespace-nowrap">{num(p.units)}</td>
                            <td className="py-1.5 pl-6 text-right tabular-nums whitespace-nowrap">{clp(p.revenue)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="sticky bottom-0 bg-white">
                        <tr className="border-t-2 border-slate-300 font-bold">
                          <td className="py-2 pr-4">Total</td>
                          <td className="py-2 px-4 text-right tabular-nums whitespace-nowrap">{num(prodFiltered.reduce((a, p) => a + Number(p.units), 0))}</td>
                          <td className="py-2 pl-6 text-right tabular-nums whitespace-nowrap">{clp(prodFiltered.reduce((a, p) => a + Number(p.revenue), 0))}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </Card>

                <Card title={`Categorías (${catFiltered.length})`}
                  action={
                    <div className="flex items-center gap-2">
                      <input value={catSearchInput} onChange={(e) => handleCatSearch(e.target.value)} placeholder="Buscar categoría…" className="w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs sm:w-40" />
                      <button onClick={() => exportToExcel(
                        catFiltered.map((c) => ({ "Categoría": c.category, Cantidad: Number(c.units), Monto: Number(c.revenue) })),
                        "Categorias", `categorias-${kpis.range.from}-a-${kpis.range.to}`
                      )} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                    </div>
                  }>
                  <div className="max-h-[560px] overflow-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-white">
                        <tr className="text-left text-slate-500">
                          <th className="pb-2 pr-4 font-medium">Categoría</th>
                          <th className="pb-2 px-4 text-right font-medium">Cantidad</th>
                          <th className="pb-2 pl-6 text-right font-medium">Monto</th>
                        </tr>
                      </thead>
                      <tbody>
                        {catFiltered.map((c, i) => (
                          <tr key={i} className="border-t border-slate-100">
                            <td className="py-1.5 pr-4">{c.category}</td>
                            <td className="py-1.5 px-4 text-right tabular-nums whitespace-nowrap">{num(c.units)}</td>
                            <td className="py-1.5 pl-6 text-right tabular-nums whitespace-nowrap">{clp(c.revenue)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="sticky bottom-0 bg-white">
                        <tr className="border-t-2 border-slate-300 font-bold">
                          <td className="py-2 pr-4">Total</td>
                          <td className="py-2 px-4 text-right tabular-nums whitespace-nowrap">{num(catFiltered.reduce((a, c) => a + Number(c.units), 0))}</td>
                          <td className="py-2 pl-6 text-right tabular-nums whitespace-nowrap">{clp(catFiltered.reduce((a, c) => a + Number(c.revenue), 0))}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </Card>
              </div>
            </>
          );
        })()}

        {/* ===== PESTAÑA COMPRAS ===== */}
        {kpis && !loading && tab === "compras" && (() => {
          const ps = kpis.purchases_summary;
          const personal = gastos?.total_gastos_personal ?? 0;
          const impuestos = gastos?.total_impuestos ?? 0;
          const marketing = gastos?.total_marketing ?? 0;
          const comprasNeto = Number(ps?.purchased_neto) || 0;
          const ventasNeto = Number(ps?.sales_neto) || 0;
          const ratio = ps && ventasNeto > 0 ? (comprasNeto / ventasNeto) * 100 : null;

          // Utilidad = Venta Total − Compras (con IVA) − Personal − F29 − Marketing
          const ventaTotal = Number(kpis.summary.total) || 0;
          const comprasTotal = Number(ps?.purchased_total) || 0;
          const utilidad = ventaTotal - comprasTotal - personal - impuestos - marketing;
          const margenUtilidad = ventaTotal > 0 ? (utilidad / ventaTotal) * 100 : null;

          // ── Evolución mes a mes: agrupa gastos del detalle por mes (YYYY-MM) ──
          type GM = { sueldos: number; honorarios: number; f29: number; mkt: number };
          const vacio = (): GM => ({ sueldos: 0, honorarios: 0, f29: 0, mkt: 0 });
          const tipoDe = (t: string) => {
            const n = (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
            if (n.startsWith("sueldo")) return "sueldos";
            if (n.startsWith("honorario")) return "honorarios";
            if (n.startsWith("impuesto") || n === "f29") return "f29";
            if (n.startsWith("marketing") || n.startsWith("publicidad")) return "mkt";
            return null;
          };
          const gastosPorMes: Record<string, GM> = {};
          for (const g of gastos?.detalle ?? []) {
            const ym = (g.fecha || "").slice(0, 7);
            if (!/^\d{4}-\d{2}$/.test(ym)) continue;
            const k = tipoDe(g.tipo);
            if (!k) continue;
            (gastosPorMes[ym] ??= vacio())[k] += Number(g.monto_bruto) || 0;
          }
          // Une los meses que vienen de ventas/compras con los meses que tienen gastos
          const mesesSet = new Set<string>([...monthly.map((m) => m.mes), ...Object.keys(gastosPorMes)]);
          const meses = [...mesesSet].sort();
          const evolucion = meses.map((ym) => {
            const mv = monthly.find((m) => m.mes === ym);
            const ventas = Number(mv?.ventas) || 0;
            const compras = Number(mv?.compras_total) || 0;
            const gp = gastosPorMes[ym] ?? vacio();
            const util = ventas - compras - gp.sueldos - gp.honorarios - gp.f29 - gp.mkt;
            const margen = ventas > 0 ? (util / ventas) * 100 : null;
            return { ym, ventas, compras, sueldos: gp.sueldos, honorarios: gp.honorarios, f29: gp.f29, mkt: gp.mkt, util, margen };
          });
          const totEvo = evolucion.reduce((a, r) => ({
            ventas: a.ventas + r.ventas, compras: a.compras + r.compras,
            sueldos: a.sueldos + r.sueldos, honorarios: a.honorarios + r.honorarios,
            f29: a.f29 + r.f29, mkt: a.mkt + r.mkt, util: a.util + r.util,
          }), { ventas: 0, compras: 0, sueldos: 0, honorarios: 0, f29: 0, mkt: 0, util: 0 });
          const margenTot = totEvo.ventas > 0 ? (totEvo.util / totEvo.ventas) * 100 : null;

          const exportEvolucionExcel = () => {
            const rows = evolucion.map((r) => ({
              Mes: nombreMes(r.ym), Ventas: r.ventas, Compras: r.compras,
              Sueldos: r.sueldos, Honorarios: r.honorarios, F29: r.f29, Marketing: r.mkt, Utilidad: r.util,
              "Margen %": r.margen !== null ? Math.round(r.margen * 10) / 10 : "",
            }));
            rows.push({
              Mes: "Total", Ventas: totEvo.ventas, Compras: totEvo.compras,
              Sueldos: totEvo.sueldos, Honorarios: totEvo.honorarios, F29: totEvo.f29, Marketing: totEvo.mkt, Utilidad: totEvo.util,
              "Margen %": margenTot !== null ? Math.round(margenTot * 10) / 10 : "",
            });
            exportToExcel(rows, "Evolucion mensual", `evolucion-mensual-${range.from}-a-${range.to}`);
          };

          return (
            <>
              <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
                <Kpi title="Total comprado (neto)" value={clp(ps?.purchased_neto)} delta={null} sub="facturas de compra" />
                <Kpi title="Total vendido (neto + exento)" value={clp(ps?.sales_neto)} delta={null} sub="en el período" />
                <Kpi title="Compras / Ventas" value={ratio !== null ? `${ratio.toFixed(0)}%` : "—"} delta={null} sub="cuánto compras por venta" />
                <Kpi title="N° de compras" value={num(ps?.purchases_count)} delta={null} sub="facturas" />
              </div>

              {/* ── Gastos de personal, impuestos y marketing ── */}
              <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
                <Kpi title="Honorarios" value={clp(gastos?.honorarios.total_bruto)} delta={null} sub={`${num(gastos?.honorarios.cantidad ?? 0)} boletas (bruto)`} />
                <Kpi title="Sueldos" value={clp(gastos?.sueldos.total_bruto)} delta={null} sub={`${num(gastos?.sueldos.cantidad ?? 0)} personas (bruto)`} />
                <Kpi title="Gasto en personal" value={clp(personal)} delta={null} sub="honorarios + sueldos" />
                <Kpi title="Impuestos (F29)" value={clp(impuestos)} delta={null} sub={`${num(gastos?.impuestos.cantidad ?? 0)} pago(s)`} />
              </div>

              <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
                <Kpi title="Marketing / Publicidad" value={clp(marketing)} delta={null} sub={`${num(gastos?.marketing?.cantidad ?? 0)} gasto(s) (con IVA)`} />
              </div>

              {/* ── Utilidad ── */}
              <div className="mt-4">
                <div className="rounded-2xl border-2 border-emerald-200 bg-emerald-50/40 p-5 shadow-sm">
                  <div className="flex flex-wrap items-end justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium text-slate-500">Utilidad del período</p>
                      <p className={`mt-1 text-2xl font-bold tracking-tight sm:text-3xl ${utilidad >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                        {clp(utilidad)}
                      </p>
                      {margenUtilidad !== null && (
                        <p className="mt-1 text-xs text-slate-500">margen {margenUtilidad.toFixed(1)}% sobre venta total</p>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 sm:text-right">
                      <p>Venta total <span className="font-semibold text-slate-700">{clp(ventaTotal)}</span></p>
                      <p>− Compras (con IVA) <span className="font-semibold text-slate-700">{clp(comprasTotal)}</span></p>
                      <p>− Sueldos <span className="font-semibold text-slate-700">{clp(gastos?.sueldos.total_bruto)}</span></p>
                      <p>− Honorarios <span className="font-semibold text-slate-700">{clp(gastos?.honorarios.total_bruto)}</span></p>
                      <p>− Impuestos F29 <span className="font-semibold text-slate-700">{clp(impuestos)}</span></p>
                      <p>− Marketing <span className="font-semibold text-slate-700">{clp(marketing)}</span></p>
                    </div>
                  </div>
                </div>
              </div>

              {/* ── Evolución mes a mes ── */}
              <Card className="mt-4" title="Evolución mes a mes"
                action={
                  <button onClick={exportEvolucionExcel}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                }>
                <p className="mb-3 text-xs text-slate-500">Cada columna es un mes dentro del rango. Utilidad = Ventas − Compras (con IVA) − Sueldos − Honorarios − F29 − Marketing. Los gastos se ubican en el mes de su columna "fecha" en la planilla.</p>
                {evolucion.length === 0 ? (
                  <p className="py-6 text-center text-sm text-slate-400">Sin datos en este período.</p>
                ) : (
                  (() => {
                    // Filas = conceptos; columnas = meses. Última columna = Total.
                    const filas: { label: string; get: (r: typeof evolucion[number]) => number; total: number; kind?: "util" }[] = [
                      { label: "Ventas", get: (r) => r.ventas, total: totEvo.ventas },
                      { label: "Compras", get: (r) => r.compras, total: totEvo.compras },
                      { label: "Sueldos", get: (r) => r.sueldos, total: totEvo.sueldos },
                      { label: "Honorarios", get: (r) => r.honorarios, total: totEvo.honorarios },
                      { label: "F29", get: (r) => r.f29, total: totEvo.f29 },
                      { label: "Marketing", get: (r) => r.mkt, total: totEvo.mkt },
                      { label: "Utilidad", get: (r) => r.util, total: totEvo.util, kind: "util" },
                    ];
                    return (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-left text-slate-500">
                              <th className="sticky left-0 bg-white pb-2 pr-4 font-medium">Concepto</th>
                              {evolucion.map((r) => (
                                <th key={r.ym} className="pb-2 px-3 text-right font-medium capitalize whitespace-nowrap">{nombreMes(r.ym)}</th>
                              ))}
                              <th className="pb-2 pl-3 text-right font-medium whitespace-nowrap">Total</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filas.map((fila) => {
                              const esUtil = fila.kind === "util";
                              return (
                                <tr key={fila.label} className={`border-t border-slate-100 ${esUtil ? "border-t-2 border-slate-300 font-semibold" : ""}`}>
                                  <td className="sticky left-0 bg-white py-2 pr-4 whitespace-nowrap">{fila.label}</td>
                                  {evolucion.map((r) => {
                                    const v = fila.get(r);
                                    return (
                                      <td key={r.ym} className={`py-2 px-3 text-right tabular-nums whitespace-nowrap ${esUtil ? (v >= 0 ? "text-emerald-700" : "text-rose-700") : ""}`}>{clp(v)}</td>
                                    );
                                  })}
                                  <td className={`py-2 pl-3 text-right tabular-nums whitespace-nowrap font-semibold ${esUtil ? (fila.total >= 0 ? "text-emerald-700" : "text-rose-700") : ""}`}>{clp(fila.total)}</td>
                                </tr>
                              );
                            })}
                            <tr className="border-t border-slate-100 text-slate-500">
                              <td className="sticky left-0 bg-white py-2 pr-4 whitespace-nowrap">Margen</td>
                              {evolucion.map((r) => (
                                <td key={r.ym} className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{r.margen !== null ? `${r.margen.toFixed(1)}%` : "—"}</td>
                              ))}
                              <td className="py-2 pl-3 text-right tabular-nums whitespace-nowrap">{margenTot !== null ? `${margenTot.toFixed(1)}%` : "—"}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    );
                  })()
                )}
              </Card>

              <Card className="mt-4" title="Compras vs Ventas por semana">
                <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={kpis.purchases_vs_sales.map((r) => ({ week: `Sem. ${r.week.slice(5)}`, Compras: Number(r.compras), Ventas: Number(r.ventas) }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis dataKey="week" tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: "#94a3b8" }} axisLine={false} tickLine={false} tickFormatter={(v) => `$${Math.round(v / 1000)}K`} />
                    <Tooltip formatter={(v) => clp(v)} />
                    <Legend />
                    <Bar dataKey="Ventas" fill={C.indigo} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Compras" fill={C.amber} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </Card>

              <Card className="mt-4" title={`Compras por proveedor (${kpis.purchases_by_provider.length})`}
                action={
                  <button onClick={() => exportToExcel(
                    kpis.purchases_by_provider.map((p) => ({
                      Proveedor: p.provider,
                      "N° docs": Number(p.docs),
                      "Comprado (neto)": Number(p.neto),
                      "Vendido (neto + exento)": p.sales_neto != null ? Number(p.sales_neto) : 0,
                    })),
                    "Compras por proveedor", `compras-proveedor-${kpis.range.from}-a-${kpis.range.to}`
                  )} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                }>
                <div className="max-h-[460px] overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-white">
                      <tr className="text-left text-slate-500">
                        <th className="pb-2 pr-4 font-medium">Proveedor</th>
                        <th className="pb-2 px-4 text-right font-medium">N° docs</th>
                        <th className="pb-2 px-4 text-right font-medium">Comprado (neto)</th>
                        <th className="pb-2 pl-6 text-right font-medium">Vendido (neto + exento)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {kpis.purchases_by_provider.map((p, i) => (
                        <tr key={i} className="border-t border-slate-100">
                          <td className="py-1.5 pr-4">{p.provider}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums">{num(p.docs)}</td>
                          <td className="py-1.5 px-4 text-right tabular-nums whitespace-nowrap">{clp(p.neto)}</td>
                          <td className="py-1.5 pl-6 text-right tabular-nums whitespace-nowrap">{p.sales_neto != null ? clp(p.sales_neto) : <span className="text-slate-300">—</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* ── Detalle de gastos (personal + impuestos + marketing) ── */}
              <Card className="mt-4" title={`Gastos del período (${gastos?.detalle.length ?? 0})`}
                action={
                  <button onClick={exportGastosExcel}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">↓ Excel</button>
                }>
                <p className="mb-3 text-xs text-slate-500">Honorarios, sueldos, impuestos y marketing del período (desde la planilla). El monto bruto es el costo total para el negocio.</p>
                {!gastos || gastos.detalle.length === 0 ? (
                  <p className="py-6 text-center text-sm text-slate-400">Sin gastos registrados en este período.</p>
                ) : (
                  <div className="max-h-[460px] overflow-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-white">
                        <tr className="text-left text-slate-500">
                          <th className="pb-2 pr-4 font-medium">Fecha</th>
                          <th className="pb-2 px-4 font-medium">Tipo</th>
                          <th className="pb-2 px-4 font-medium">Nombre</th>
                          <th className="pb-2 px-4 font-medium">Glosa</th>
                          <th className="pb-2 px-4 text-right font-medium">Bruto</th>
                          <th className="pb-2 px-4 text-right font-medium">Ret./Desc.</th>
                          <th className="pb-2 pl-6 text-right font-medium">Líquido</th>
                        </tr>
                      </thead>
                      <tbody>
                        {gastos.detalle.map((g, i) => {
                          const esMkt = g.tipo === "marketing" || g.tipo === "publicidad";
                          const estilo = g.tipo === "honorario" ? "bg-amber-50 text-amber-700"
                            : g.tipo === "sueldo" ? "bg-indigo-50 text-indigo-700"
                            : esMkt ? "bg-emerald-50 text-emerald-700"
                            : "bg-rose-50 text-rose-700";
                          const etiqueta = g.tipo === "honorario" ? "Honorario"
                            : g.tipo === "sueldo" ? "Sueldo"
                            : esMkt ? "Marketing" : "Impuesto";
                          return (
                            <tr key={i} className="border-t border-slate-100">
                              <td className="py-1.5 pr-4 whitespace-nowrap">{g.fecha}</td>
                              <td className="py-1.5 px-4">
                                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${estilo}`}>{etiqueta}</span>
                              </td>
                              <td className="py-1.5 px-4">{g.nombre}</td>
                              <td className="py-1.5 px-4 text-slate-500">{g.glosa}</td>
                              <td className="py-1.5 px-4 text-right tabular-nums whitespace-nowrap">{clp(g.monto_bruto)}</td>
                              <td className="py-1.5 px-4 text-right tabular-nums whitespace-nowrap text-slate-500">{clp(g.retencion_descuentos)}</td>
                              <td className="py-1.5 pl-6 text-right tabular-nums whitespace-nowrap">{clp(g.monto_liquido)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="sticky bottom-0 bg-white">
                        <tr className="border-t-2 border-slate-300 font-bold">
                          <td className="py-2 pr-4" colSpan={4}>Total</td>
                          <td className="py-2 px-4 text-right tabular-nums whitespace-nowrap">{clp(gastos.detalle.reduce((a, g) => a + Number(g.monto_bruto), 0))}</td>
                          <td className="py-2 px-4 text-right tabular-nums whitespace-nowrap">{clp(gastos.detalle.reduce((a, g) => a + Number(g.retencion_descuentos), 0))}</td>
                          <td className="py-2 pl-6 text-right tabular-nums whitespace-nowrap">{clp(gastos.detalle.reduce((a, g) => a + Number(g.monto_liquido), 0))}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </Card>
            </>
          );
        })()}
      </div>
    </main>
  );
}

function Kpi({ title, value, delta, sub }: { title: string; value: string; delta: number | null; sub?: string }) {
  const up = (delta ?? 0) >= 0;
  return (
    <div className="rounded-2xl border border-slate-200/70 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium text-slate-500">{title}</p>
      <p className="mt-1.5 text-lg font-bold tracking-tight sm:text-xl">{value}</p>
      <div className="mt-1.5 flex items-center gap-1.5 text-xs">
        {delta !== null && (
          <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 font-medium ${up ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
            {up ? "▲" : "▼"} {Math.abs(delta).toFixed(0)}%
          </span>
        )}
        <span className="text-slate-400">{sub ?? "vs período anterior"}</span>
      </div>
    </div>
  );
}

function Card({ title, action, children, className = "" }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-slate-200/70 bg-white p-4 shadow-sm sm:p-5 ${className}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-700">{title}</h2>
        {action}
      </div>
      {children}
    </div>
  );
}

function Toggle({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="flex rounded-lg bg-slate-100 p-0.5">
      {options.map(([k, l]) => (
        <button key={k} onClick={() => onChange(k)} className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${value === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}>{l}</button>
      ))}
    </div>
  );
}

function MultiFilter({ label, options, selected, onToggle, onClear, open, setOpen }:
  { label: string; options: string[]; selected: Set<string>; onToggle: (v: string) => void; onClear: () => void;
    open: boolean; setOpen: (b: boolean) => void }) {
  const [search, setSearch] = useState("");
  const filtered = options.filter((o) => o.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition ${selected.size > 0 ? "border-indigo-500 bg-indigo-50 text-indigo-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"}`}
      >
        {label}
        {selected.size > 0 && <span className="ml-1 rounded-full bg-indigo-600 px-1.5 text-xs text-white">{selected.size}</span>}
        <span className="text-xs">▾</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full z-20 mt-1 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
            <div className="flex items-center gap-2 px-1 pb-2">
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar…"
                className="w-full rounded-md border border-slate-200 px-2 py-1 text-xs"
              />
              {selected.size > 0 && (
                <button onClick={onClear} className="text-xs text-slate-400 hover:text-rose-600">Limpiar</button>
              )}
            </div>
            <div className="max-h-64 overflow-auto">
              {filtered.length === 0 ? (
                <p className="px-2 py-3 text-xs text-slate-400">Sin resultados</p>
              ) : filtered.map((o) => (
                <label key={o} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-slate-50">
                  <input type="checkbox" checked={selected.has(o)} onChange={() => onToggle(o)} className="rounded" />
                  <span className="flex-1 truncate" title={o}>{o}</span>
                </label>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
