"use client";

import { useState, useEffect, useRef } from "react";
import { fetchAnalyticsData } from "../actions";
import { AnalyticsFilters, AnalyticsData } from "../types";
import { 
    AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, 
    ResponsiveContainer, PieChart, Pie, Cell, Legend
} from "recharts";
import { 
    AlertTriangle, Activity, ShoppingBag, Landmark, Store, Users,
    ChevronDown, Check, Calendar as CalendarIcon
} from "lucide-react";
import { cn } from "@repo/ui/lib/utils";

type FilterOptions = {
    sucursales: { id: string; nombre: string }[];
    usuarios: { id: string; name: string }[];
};

function getSafeDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatShortRange(start?: string, end?: string): string {
  if (!start || !end) return "Rango";
  const sParts = start.split("-");
  const eParts = end.split("-");
  if (sParts.length !== 3 || eParts.length !== 3) return "Rango";
  if (start === end) return `${sParts[2]}/${sParts[1]}`;
  return `${sParts[2]}/${sParts[1]} - ${eParts[2]}/${eParts[1]}`;
}

export function AnalyticsClient({ 
    initialData, 
    initialFilters, 
    options
}: { 
    initialData: AnalyticsData, 
    initialFilters: AnalyticsFilters, 
    options: FilterOptions
}) {
  const todayDefault = initialFilters.endDate || getSafeDateString(new Date());
  const [data, setData] = useState<AnalyticsData>(initialData);
  const [filters, setFilters] = useState<AnalyticsFilters>(initialFilters);
  const [preset, setPreset] = useState<"hoy" | "7d" | "30d" | "ytd" | "custom">("hoy");
  const [rangeOpen, setRangeOpen] = useState(false);
  const [customStart, setCustomStart] = useState<string>(initialFilters.startDate || todayDefault);
  const [customEnd, setCustomEnd] = useState<string>(initialFilters.endDate || todayDefault);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"finanzas" | "operaciones" | "catalogo">("finanzas");
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const isFirstRender = useRef(true);
  const rangePopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (rangePopoverRef.current && !rangePopoverRef.current.contains(event.target as Node)) {
        setRangeOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setRangeOpen(false);
      }
    }
    if (rangeOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [rangeOpen]);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAnalyticsData(filters);
      setData(res);
    } catch (e) {
      console.error("[Analytics Client] Error:", e);
      setError(e instanceof Error ? e.message : "Error desconocido al cargar datos");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    loadData();
  }, [filters]);

  const handleFilterChange = (key: keyof AnalyticsFilters, val: string) => {
    setFilters(prev => ({ ...prev, [key]: val || undefined }));
  };

  const handlePreset = (p: "hoy" | "7d" | "30d" | "ytd" | "custom") => {
    if (p === "custom") {
      setRangeOpen((prev) => !prev);
      return;
    }

    setRangeOpen(false);
    setPreset(p);
    const now = new Date();
    const today = getSafeDateString(now);

    if (p === "hoy") {
      setCustomStart(today);
      setCustomEnd(today);
      setFilters(prev => ({ ...prev, startDate: today, endDate: today }));
    } else if (p === "7d") {
      const d = new Date(now);
      d.setDate(d.getDate() - 7);
      const start = getSafeDateString(d);
      setCustomStart(start);
      setCustomEnd(today);
      setFilters(prev => ({ ...prev, startDate: start, endDate: today }));
    } else if (p === "30d") {
      const d = new Date(now);
      d.setDate(d.getDate() - 30);
      const start = getSafeDateString(d);
      setCustomStart(start);
      setCustomEnd(today);
      setFilters(prev => ({ ...prev, startDate: start, endDate: today }));
    } else if (p === "ytd") {
      const start = getSafeDateString(new Date(now.getFullYear(), 0, 1));
      setCustomStart(start);
      setCustomEnd(today);
      setFilters(prev => ({ ...prev, startDate: start, endDate: today }));
    }
  };

  const handleApplyCustomRange = () => {
    if (!customStart || !customEnd) return;
    const [normalizedStart, normalizedEnd] =
      customStart <= customEnd ? [customStart, customEnd] : [customEnd, customStart];
    setCustomStart(normalizedStart);
    setCustomEnd(normalizedEnd);
    setPreset("custom");
    setRangeOpen(false);
    setFilters(prev => ({
      ...prev,
      startDate: normalizedStart,
      endDate: normalizedEnd,
    }));
  };

  return (
    <div className="space-y-6 pb-10">
      
      {/* Vercel-style Command Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 sm:gap-4">
        {/* Tabs: 3 columnas iguales en móvil, auto en desktop */}
        <div className="grid grid-cols-3 sm:flex gap-1 p-0.5 sm:p-1 bg-zinc-100 dark:bg-zinc-900/50 rounded-lg w-full sm:w-fit border border-zinc-200 dark:border-zinc-800 shrink-0">
           <TabButton active={activeTab === "finanzas"} onClick={() => setActiveTab("finanzas")} icon={<Landmark size={11} className="hidden sm:inline" />}>Finanzas</TabButton>
           <TabButton active={activeTab === "operaciones"} onClick={() => setActiveTab("operaciones")} icon={<Activity size={11} className="hidden sm:inline" />}>Operaciones</TabButton>
           <TabButton active={activeTab === "catalogo"} onClick={() => setActiveTab("catalogo")} icon={<ShoppingBag size={11} className="hidden sm:inline" />}>Catálogo</TabButton>
        </div>

        {/* Filters: 3 columnas iguales en móvil para que nunca se desborden ni salga barra lateral */}
        <div className="grid grid-cols-3 sm:flex sm:items-center gap-1.5 sm:gap-2 w-full sm:w-auto">
          {/* Contenedor de Presets y Popover de Rango Personalizado */}
          <div ref={rangePopoverRef} className="relative min-w-0 shrink-0">
            {/* Preset Buttons for Desktop */}
            <div className="hidden sm:flex gap-0.5 p-0.5 bg-zinc-100 dark:bg-zinc-900/50 rounded-lg border border-zinc-200 dark:border-zinc-800 shrink-0">
              <PresetButton active={preset === "hoy" && !rangeOpen} onClick={() => handlePreset("hoy")}>Hoy</PresetButton>
              <PresetButton active={preset === "7d" && !rangeOpen} onClick={() => handlePreset("7d")}>7d</PresetButton>
              <PresetButton active={preset === "30d" && !rangeOpen} onClick={() => handlePreset("30d")}>30d</PresetButton>
              <PresetButton active={preset === "ytd" && !rangeOpen} onClick={() => handlePreset("ytd")}>YTD</PresetButton>
              <PresetButton active={preset === "custom" || rangeOpen} onClick={() => handlePreset("custom")}>
                <span className="inline-flex items-center gap-1">
                  <CalendarIcon size={10} className="shrink-0" />
                  <span>{preset === "custom" ? formatShortRange(filters.startDate, filters.endDate) : "Rango"}</span>
                </span>
              </PresetButton>
            </div>

            {/* Preset Select for Mobile */}
            <div className="sm:hidden min-w-0">
              <CustomSelect
                value={preset}
                onChange={(val) => handlePreset((val || "hoy") as any)}
                placeholder="Hoy"
                allowEmpty={false}
                options={[
                  { value: "hoy", label: "Hoy" },
                  { value: "7d", label: "7 días" },
                  { value: "30d", label: "30 días" },
                  { value: "ytd", label: "YTD" },
                  {
                    value: "custom",
                    label: preset === "custom"
                      ? formatShortRange(filters.startDate, filters.endDate)
                      : "Elegir rango...",
                  }
                ]}
                className="w-full"
              />
            </div>

            {/* Popover de Rango de Fechas (Inicio y Fin) */}
            {rangeOpen && (
              <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-1.5 z-50 w-[250px] sm:w-[270px] rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-3.5 shadow-lg animate-in fade-in zoom-in-95 duration-100">
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 dark:text-zinc-400">
                    Rango de fechas
                  </span>
                  <span className="text-[9px] font-mono text-zinc-400">
                    Máx. 1 año
                  </span>
                </div>

                <div className="space-y-2.5">
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1">
                      Fecha inicio
                    </label>
                    <input
                      type="date"
                      value={customStart}
                      max={customEnd || todayDefault}
                      onChange={(e) => setCustomStart(e.target.value)}
                      className="w-full h-8 px-2.5 text-xs font-mono rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-100"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mb-1">
                      Fecha fin
                    </label>
                    <input
                      type="date"
                      value={customEnd}
                      min={customStart}
                      max={todayDefault}
                      onChange={(e) => setCustomEnd(e.target.value)}
                      className="w-full h-8 px-2.5 text-xs font-mono rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-900 dark:focus:border-zinc-100"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-zinc-100 dark:border-zinc-900">
                    <button
                      type="button"
                      onClick={() => setRangeOpen(false)}
                      className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={handleApplyCustomRange}
                      disabled={!customStart || !customEnd}
                      className="h-7 px-3 rounded-lg text-[11px] font-semibold bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      Aplicar
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Sucursal Select */}
          <div className="min-w-0">
            <CustomSelect 
              value={filters.sucursalId || ""}
              onChange={(val) => handleFilterChange("sucursalId", val)}
              placeholder="Sucursal"
              options={options.sucursales.map(s => ({ value: s.id, label: s.nombre }))}
              className="w-full"
            />
          </div>
          
          {/* Staff Select */}
          <div className="min-w-0">
            <CustomSelect 
              value={filters.usuarioId || ""}
              onChange={(val) => handleFilterChange("usuarioId", val)}
              placeholder="Staff"
              options={options.usuarios.map(u => ({ value: u.id, label: u.name }))}
              className="w-full"
            />
          </div>

          {loading && (
            <div className="hidden sm:flex shrink-0 ml-1">
              <div className="w-3.5 h-3.5 border-2 border-zinc-300 border-t-zinc-900 rounded-full animate-spin"></div>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-3 p-3 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 rounded-xl text-rose-700 dark:text-rose-400">
          <AlertTriangle size={14} className="shrink-0" />
          <span className="text-xs font-mono font-medium">{error}</span>
        </div>
      )}

      <div className="min-h-[500px] transition-all duration-300">
          {activeTab === "finanzas" && (
             <div className="space-y-6 animate-in fade-in duration-500">
               <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
                  <MetricCard 
                    title="Ingreso Bruto" 
                    value={`$${data.summary.totalRevenue.toLocaleString()}`} 
                  />
                  <MetricCard 
                    title="Costo de Venta" 
                    value={`$${data.summary.totalCosts.toLocaleString()}`} 
                  />
                  <MetricCard 
                    title="Utilidad Bruta" 
                    value={`$${data.summary.grossProfit.toLocaleString()}`} 
                    delta={{ value: `${data.summary.marginPercent.toFixed(1)}%`, text: "margen bruto" }}
                    polarity={data.summary.grossProfit >= 0 ? "positive" : "negative"}
                  />
                   <MetricCard 
                    title="Utilidad Neta" 
                    value={`$${data.summary.netProfit.toLocaleString()}`} 
                    desc={`-$${data.summary.totalExpenses.toLocaleString()} ops`}
                    polarity={data.summary.netProfit >= 0 ? "positive" : "negative"}
                  />
               </div>

               <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                 <div className="lg:col-span-2 bg-white dark:bg-zinc-950 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm flex flex-col h-[360px]">
                   <div className="mb-6 flex items-center justify-between">
                      <h3 className="text-[11px] font-bold tracking-widest uppercase text-zinc-900 dark:text-zinc-100">Flujo de Ingresos</h3>
                   </div>
                   <div className="w-full flex-1">
                     {data.dateSales.length === 0 ? <EmptyState /> : mounted ? (
                         <ResponsiveContainer width="100%" height="100%">
                           <AreaChart data={data.dateSales}>
                             <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="currentColor" className="text-zinc-200 dark:text-zinc-800" />
                             <XAxis dataKey="date" stroke="currentColor" className="text-zinc-400" fontSize={10} tickLine={false} axisLine={false} fontFamily="monospace" />
                             <YAxis stroke="currentColor" className="text-zinc-400" fontSize={10} tickLine={false} axisLine={false} tickFormatter={(value) => `$${value}`} fontFamily="monospace" width={50} />
                             <Tooltip 
                                contentStyle={{ backgroundColor: '#18181b', border: '1px solid #27272a', borderRadius: '6px', fontSize: '11px', fontFamily: 'monospace', color: '#fff', boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)' }}
                                formatter={(value: any) => [`$${Number(value || 0).toLocaleString()}`, "Ingreso"]}
                             />
                             <Area type="monotone" dataKey="totalSales" stroke="#18181b" strokeWidth={2} fillOpacity={0.05} fill="#18181b" className="dark:stroke-zinc-300 dark:fill-zinc-300" />
                           </AreaChart>
                         </ResponsiveContainer>
                     ) : (
                         <div className="h-full w-full" aria-hidden="true" />
                     )}
                   </div>
                 </div>

                 <div className="bg-white dark:bg-zinc-950 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm flex flex-col h-[360px]">
                    <div className="mb-6">
                        <h3 className="text-[11px] font-bold tracking-widest uppercase text-zinc-900 dark:text-zinc-100">Desglose de Gastos</h3>
                    </div>
                    <div className="w-full flex-1">
                        {data.expensesByCategory.length === 0 ? <EmptyState /> : mounted ? (
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart>
                                    <Pie data={data.expensesByCategory} innerRadius={60} outerRadius={80} paddingAngle={2} dataKey="value">
                                        {data.expensesByCategory.map((_, index) => (
                                          <Cell key={`cell-${index}`} fill="currentColor" className={cn(
                                            index === 0 ? "text-zinc-900 dark:text-zinc-100" :
                                            index === 1 ? "text-zinc-700 dark:text-zinc-300" :
                                            index === 2 ? "text-zinc-500 dark:text-zinc-500" :
                                            index === 3 ? "text-zinc-400 dark:text-zinc-600" :
                                            "text-zinc-300 dark:text-zinc-800"
                                          )} stroke="none" />
                                        ))}
                                    </Pie>
                                    <Tooltip 
                                      formatter={(value: any) => [`$${(value || 0).toLocaleString()}`, 'Total']}
                                      contentStyle={{ backgroundColor: '#18181b', border: '1px solid #27272a', borderRadius: '6px', fontSize: '11px', fontFamily: 'monospace', color: '#fff' }}
                                    />
                                    <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontSize: '10px', fontFamily: 'monospace', textTransform: 'uppercase' }} />
                                </PieChart>
                            </ResponsiveContainer>
                        ) : (
                            <div className="h-full w-full" aria-hidden="true" />
                        )}
                    </div>
                 </div>
               </div>
             </div>
          )}

          {activeTab === "operaciones" && (
             <div className="space-y-6 animate-in fade-in duration-500">
               <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-4">
                  <MetricCard title="Transacciones" value={data.summary.totalTransactions.toLocaleString()} />
                  <MetricCard title="Ticket Promedio" value={`$${data.summary.averageTicket.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`} />
                  <div className="col-span-2 sm:col-span-1">
                    <MetricCard title="Sucursales Activas" value={data.branchSales.length.toString()} />
                  </div>
               </div>

               <div className="grid gap-6 lg:grid-cols-2">
                 <ListCard 
                    title="Rendimiento por Sucursal" 
                    icon={<Store size={14} />}
                    items={data.branchSales.map(v => ({ 
                      label: v.branchName, 
                      value: v.totalSales, 
                      sub: `${v.transactionCount} txs • T.P. $${(v.totalSales / (v.transactionCount || 1)).toFixed(2)}`, 
                      id: v.branchId 
                    }))} 
                    maxVal={data.summary.totalRevenue} 
                 />
                 <ListCard 
                    title="Productividad Staff" 
                    icon={<Users size={14} />}
                    items={data.userSales.map(v => ({ 
                      label: v.userName, 
                      value: v.totalSales, 
                      sub: `${v.transactionCount} txs • T.P. $${(v.totalSales / (v.transactionCount || 1)).toFixed(2)}`, 
                      id: v.userId 
                    }))} 
                    maxVal={data.summary.totalRevenue} 
                 />
               </div>
             </div>
          )}

          {activeTab === "catalogo" && (
             <div className="space-y-4 animate-in fade-in duration-500">
                <div className="flex items-center justify-between">
                   <h3 className="text-xs font-bold tracking-widest uppercase text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                      <ShoppingBag size={14} className="text-zinc-400" />
                      Rentabilidad del Mix Comercial
                   </h3>
                   <span className="text-[10px] font-mono text-zinc-400 uppercase tracking-widest">
                     Top {data.topProducts.length} Productos
                   </span>
                </div>

                {/* Vista Móvil: Filas Ultra-Compactas (Estilo Catálogo) */}
                <div className="flex flex-col gap-2 md:hidden">
                  {data.topProducts.map((p) => (
                    <div
                      key={p.productId}
                      className="bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3 shadow-sm"
                    >
                      {/* Fila 1: Nombre y Margen Bruto */}
                      <div className="flex items-center justify-between gap-3">
                        <h4 className="font-bold text-xs tracking-tight text-zinc-900 dark:text-white truncate">
                          {p.productName}
                        </h4>
                        <span className={cn(
                          "font-mono font-bold text-xs shrink-0",
                          p.grossMargin >= 0 ? "text-emerald-600 dark:text-emerald-500" : "text-rose-600 dark:text-rose-500"
                        )}>
                          {p.grossMargin >= 0 ? "+" : "-"}${Math.abs(p.grossMargin).toLocaleString()}
                        </span>
                      </div>

                      {/* Fila 2: Categoría · Volumen · Ingreso Bruto */}
                      <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-zinc-100 dark:border-zinc-900 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="truncate">{p.category || "General"}</span>
                          <span className="text-zinc-300 dark:text-zinc-700">·</span>
                          <span className="shrink-0">{p.unitsSold} uds</span>
                        </div>
                        <span className="font-semibold text-zinc-800 dark:text-zinc-200 shrink-0">
                          Ingreso: ${p.revenue.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  ))}

                  {data.topProducts.length === 0 && (
                    <div className="bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-xl p-8 text-center text-xs font-mono uppercase tracking-widest text-zinc-400">
                      Sin datos
                    </div>
                  )}
                </div>

                {/* Vista Escritorio: Tabla con estilos idénticos a Catálogo */}
                <div className="hidden md:block rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-950 overflow-hidden relative">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left text-zinc-500 dark:text-zinc-400 min-w-[650px]">
                      <thead className="text-xs text-zinc-600 uppercase bg-zinc-50/80 dark:bg-zinc-900/50 dark:text-zinc-400 border-b border-zinc-200 dark:border-zinc-800 tracking-wider">
                        <tr>
                          <th scope="col" className="px-6 py-3.5 font-semibold">Producto</th>
                          <th scope="col" className="px-6 py-3.5 font-semibold">Categoría</th>
                          <th scope="col" className="px-6 py-3.5 font-semibold text-right">Volumen</th>
                          <th scope="col" className="px-6 py-3.5 font-semibold text-right">Ingreso Bruto</th>
                          <th scope="col" className="px-6 py-3.5 font-semibold text-right">Margen Bruto</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
                        {data.topProducts.map((p) => (
                          <tr key={p.productId} className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/40 transition-colors">
                            <td className="px-6 py-3.5 font-medium text-zinc-900 dark:text-zinc-100 text-xs">{p.productName}</td>
                            <td className="px-6 py-3.5 text-xs text-zinc-500 uppercase tracking-wider">{p.category || "General"}</td>
                            <td className="px-6 py-3.5 text-right font-mono text-xs text-zinc-600 dark:text-zinc-400">{p.unitsSold}</td>
                            <td className="px-6 py-3.5 text-right font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100">${p.revenue.toLocaleString()}</td>
                            <td className="px-6 py-3.5 text-right font-mono text-xs font-semibold">
                              <span className={cn(p.grossMargin >= 0 ? "text-emerald-600 dark:text-emerald-500" : "text-rose-600 dark:text-rose-500")}>
                                {p.grossMargin >= 0 ? "+" : "-"}${Math.abs(p.grossMargin).toLocaleString()}
                              </span>
                            </td>
                          </tr>
                        ))}
                        {data.topProducts.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-6 py-10 text-center text-xs font-mono uppercase tracking-widest text-zinc-400">
                              Sin datos
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
             </div>
          )}
      </div>
    </div>
  );
}

function PresetButton({ active, onClick, children }: { active: boolean, onClick: () => void, children: React.ReactNode }) {
  return (
    <button onClick={onClick} className={cn(
      "px-2 sm:px-2.5 py-0.5 text-[10px] sm:text-[11px] font-mono tracking-tight transition-all rounded-md whitespace-nowrap outline-none", 
      active ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm" : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300"
    )}>
      {children}
    </button>
  );
}

function TabButton({ active, onClick, children, icon }: { active: boolean, onClick: () => void, children: React.ReactNode, icon?: React.ReactNode }) {
  return (
    <button onClick={onClick} className={cn(
      "px-2 sm:px-3 py-1 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider transition-all rounded-md flex items-center justify-center gap-1 whitespace-nowrap outline-none", 
      active ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm" : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300"
    )}>
      {icon}
      <span>{children}</span>
    </button>
  );
}

function MetricCard({ title, desc, value, polarity, delta }: { title: string, desc?: string, value: string, polarity?: "positive" | "negative", delta?: { value: string, text: string } }) {
  return (
    <div className="bg-white dark:bg-zinc-950 p-3 sm:p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 shadow-sm flex flex-col justify-between min-h-[5.5rem] sm:h-24">
       <div className="flex justify-between items-start mb-1">
          <p className="text-[9px] sm:text-[10px] font-bold text-zinc-500 uppercase tracking-widest leading-none truncate">{title}</p>
       </div>
       <div>
         <h3 className="text-lg sm:text-2xl font-mono tabular-nums tracking-tight leading-none mb-1 text-zinc-900 dark:text-white truncate">
           {value}
         </h3>
         
         {delta ? (
           <div className="flex items-center gap-1 sm:gap-1.5 mt-0.5 sm:mt-1 flex-wrap">
             <span className={cn(
               "px-1 sm:px-1.5 py-0.5 rounded text-[9px] sm:text-[10px] font-mono tracking-tight shrink-0",
               delta.value.startsWith("+") || polarity === "positive" ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" :
               delta.value.startsWith("-") || polarity === "negative" ? "bg-rose-500/10 text-rose-600 dark:text-rose-400" :
               "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300"
             )}>{delta.value}</span>
             <span className="text-[9px] sm:text-[10px] text-zinc-400 font-mono tracking-tight truncate">{delta.text}</span>
           </div>
         ) : desc ? (
           <p className="mt-0.5 sm:mt-1 text-[9px] sm:text-[10px] font-mono text-zinc-400 uppercase tracking-widest truncate">{desc}</p>
         ) : null}
       </div>
    </div>
  );
}

function ListCard({ title, items, maxVal, icon }: { title: string, items: {label: string, value: number, sub: string, id: string}[], maxVal: number, icon: React.ReactNode }) {
  return (
    <div className="bg-white dark:bg-zinc-950 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm overflow-hidden flex flex-col h-full min-h-[340px]">
      <div className="p-4 border-b border-zinc-100 dark:border-zinc-900 flex items-center gap-2">
         <div className="text-zinc-400">{icon}</div>
         <h3 className="text-[11px] font-bold tracking-widest uppercase text-zinc-900 dark:text-zinc-100">{title}</h3>
      </div>
      <div className="p-5 flex-1 overflow-y-auto">
        <div className="space-y-5">
          {items.length === 0 ? <EmptyState /> : items.map((item) => {
            const percentage = maxVal > 0 ? (item.value / maxVal) * 100 : 0;
            return (
              <div key={item.id} className="space-y-1.5">
                <div className="flex items-end justify-between">
                  <div className="flex flex-col">
                    <span className="font-medium text-zinc-900 dark:text-zinc-100 text-xs truncate max-w-[150px] sm:max-w-[200px]">{item.label}</span>
                    <span className="text-[9px] font-mono text-zinc-500 uppercase">{item.sub}</span>
                  </div>
                  <span className="font-mono tabular-nums text-xs text-zinc-900 dark:text-zinc-100">${item.value.toLocaleString()}</span>
                </div>
                <div className="h-1 w-full bg-zinc-100 dark:bg-zinc-900 rounded-full overflow-hidden">
                  <div className="h-full bg-zinc-900 dark:bg-zinc-300 rounded-full" style={{ width: `${percentage}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function EmptyState() {
    return <div className="h-full w-full flex flex-col items-center justify-center space-y-2 py-8"><Activity size={20} className="text-zinc-300 dark:text-zinc-800" /><p className="text-[10px] font-mono uppercase tracking-widest text-zinc-400">Sin datos</p></div>;
}

interface CustomSelectOption {
  value: string;
  label: string;
}

function CustomSelect({
  value,
  onChange,
  options,
  placeholder,
  allowEmpty = true,
  className
}: {
  value: string;
  onChange: (val: string) => void;
  options: CustomSelectOption[];
  placeholder: string;
  allowEmpty?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [open]);

  const selectedOption = options.find(o => o.value === value);
  const displayLabel = selectedOption ? selectedOption.label : placeholder;

  return (
    <div ref={containerRef} className={cn("relative shrink-0", className)}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={cn(
          "h-7 sm:h-8 px-2 sm:px-2.5 w-full rounded-lg border font-mono text-[10px] sm:text-xs flex items-center justify-between gap-1 transition-all outline-none",
          open
            ? "border-zinc-900 bg-white dark:border-zinc-100 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 ring-1 ring-zinc-900/10 dark:ring-zinc-100/10"
            : "border-zinc-200 bg-zinc-50 hover:bg-white dark:border-zinc-800 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300"
        )}
      >
        <span className="truncate">{displayLabel}</span>
        <ChevronDown size={10} className={cn("text-zinc-400 transition-transform shrink-0", open && "rotate-180")} />
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 z-50 min-w-[130px] sm:min-w-[150px] max-h-56 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-800 dark:bg-zinc-950 text-[10px] sm:text-xs font-mono animate-in fade-in zoom-in-95 duration-100">
          {allowEmpty && (
            <button
              type="button"
              onClick={() => {
                onChange("");
                setOpen(false);
              }}
              className={cn(
                "w-full px-2.5 py-1.5 text-left rounded-lg transition-colors flex items-center justify-between",
                value === ""
                  ? "bg-zinc-100 dark:bg-zinc-900 font-bold text-zinc-900 dark:text-zinc-100"
                  : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-900/60"
              )}
            >
              <span>{placeholder}</span>
              {value === "" && <Check size={12} className="text-zinc-900 dark:text-zinc-100 shrink-0" />}
            </button>
          )}
          {options.map(opt => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={cn(
                  "w-full px-2.5 py-1.5 text-left rounded-lg transition-colors flex items-center justify-between gap-2",
                  isSelected
                    ? "bg-zinc-100 dark:bg-zinc-900 font-bold text-zinc-900 dark:text-zinc-100"
                    : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-900/60"
                )}
              >
                <span className="truncate">{opt.label}</span>
                {isSelected && <Check size={12} className="text-zinc-900 dark:text-zinc-100 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

