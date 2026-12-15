import { useCallback, useEffect, useMemo, useState } from 'react';
import { Globe2, Route as RouteIcon, Scale, Banknote, Receipt, TrendingUp, Clock, FileSpreadsheet, FileText } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { PageHeader } from '@/components/PageHeader';
import { StatCard } from '@/components/StatCard';
import { LoadingSpinner, EmptyState, ErrorState } from '@/components/Shared';
import { useToast } from '@/components/Toast';
import { exportExcel, exportPdf, type ExportTable } from '@/lib/costReportExport';
import { buildTripRows, summarise, grandTotal, avgDays, revenueByTruck, type UgandaFuelRow, type UgandaSummary, type UgandaTripRow } from '@/lib/ugandaTrips';

type View = 'destination' | 'truck' | 'driver' | 'trips';
const VIEWS: { id: View; label: string }[] = [
  { id: 'destination', label: 'By destination' },
  { id: 'truck', label: 'By truck' },
  { id: 'driver', label: 'By driver' },
  { id: 'trips', label: 'All trips' },
];

const pad = (n: number) => String(n).padStart(2, '0');
const localIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const money = (n: number) => Math.round(n).toLocaleString('en-KE');
const dec = (n: number, d: number) => n.toLocaleString('en-KE', { minimumFractionDigits: d, maximumFractionDigits: d });
const niceDate = (iso: string) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

interface TableModel {
  headers: string[];
  body: (string | number)[][];
  total: (string | number)[];
  firstNumCol: number;
  decimalCols: Record<number, number>;
  profitCol: number;
}

const COST_HEADERS = ['Fuel (L)', 'Fuel cost', 'Driver allowances', 'Border costs', 'Other costs', 'Total cost'];
const costCells = (s: UgandaSummary) => [s.fuelLitres, s.fuelCost, s.allowance, s.border, s.other, s.totalCost];

/** Destination and driver views: no revenue or profit (revenue is typed per truck per month on the Revenue tab). */
function summaryTable(label: string, rows: UgandaTripRow[], keyOf: (r: UgandaTripRow) => string): TableModel {
  const groups = summarise(rows, keyOf);
  const t = grandTotal(rows);
  const line = (l: string, g: UgandaSummary) => [l, g.trips, g.inTransit, g.tons, avgDays(g), ...costCells(g)];
  return {
    headers: [label, 'Trips', 'On the road', 'Tons', 'Avg days', ...COST_HEADERS],
    body: groups.map(g => line(g.key, g)),
    total: line('TOTAL', t),
    firstNumCol: 1,
    decimalCols: { 3: 2, 4: 1 },
    profitCol: -1,
  };
}

/** Truck view: adds the truck's revenue from the Revenue tab and the profit worked out from it. */
function truckTable(rows: UgandaTripRow[], revenue: Map<string, number>, showRevenue: boolean): TableModel {
  const idOf = new Map(rows.map(r => [r.truck, r.truckId]));
  const groups = summarise(rows, r => r.truck);
  const t = grandTotal(rows);
  const rev = (g: UgandaSummary) => (showRevenue ? (revenue.get(idOf.get(g.key) || '') || 0) : null);
  const line = (l: string, g: UgandaSummary, r: number | null): (string | number)[] =>
    [l, g.trips, g.inTransit, g.tons, avgDays(g), r === null ? '—' : r, ...costCells(g), r === null ? '—' : r - g.totalCost];
  const totalRev = showRevenue ? groups.reduce((a, g) => a + (rev(g) || 0), 0) : null;
  return {
    headers: ['Truck', 'Trips', 'On the road', 'Tons', 'Avg days', 'Revenue', ...COST_HEADERS, 'Profit'],
    body: groups.map(g => line(g.key, g, rev(g))),
    total: line('TOTAL', t, totalRev),
    firstNumCol: 1,
    decimalCols: { 3: 2, 4: 1 },
    profitCol: 12,
  };
}

function tripsTable(rows: UgandaTripRow[]): TableModel {
  const t = grandTotal(rows);
  return {
    headers: ['Loaded', 'Delivered', 'Truck', 'Driver', 'Destination', 'Delivery no.', 'Days', 'Tons', 'Fuel (L)', 'Fuel cost', 'Driver allowance', 'Border costs', 'Other costs', 'Total cost'],
    body: rows.map(r => [niceDate(r.loaded), r.delivered ? niceDate(r.delivered) : 'On the road', r.truck, r.driver, r.destination, r.deliveryNo || '—', r.days, r.tons, r.fuelLitres, r.fuelCost, r.allowance, r.border, r.other, r.totalCost]),
    total: ['TOTAL', '', '', '', '', '', '', t.tons, t.fuelLitres, t.fuelCost, t.allowance, t.border, t.other, t.totalCost],
    firstNumCol: 6,
    decimalCols: { 7: 2 },
    profitCol: -1,
  };
}

export function UgandaTripsReport({ portalColor }: { portalColor: string }) {
  const { showToast } = useToast();
  const today = localIso(new Date());
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [destination, setDestination] = useState('all');
  const [truck, setTruck] = useState('all');
  const [driver, setDriver] = useState('all');
  const [view, setView] = useState<View>('destination');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trips, setTrips] = useState<any[]>([]);
  const [fuel, setFuel] = useState<UgandaFuelRow[]>([]);
  const [revRows, setRevRows] = useState<{ vehicle_id: string | null; amount: number }[]>([]);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    const tr = await supabase.from('csl_trips')
      .select('*, vehicle:vehicles(plate_number), driver:drivers(name)')
      .eq('region', 'uganda').gte('trip_date', from).lte('trip_date', to)
      .order('trip_date', { ascending: false }).range(0, 4999);
    if (tr.error) {
      setError(/region|column/i.test(tr.error.message) ? `The CSL Uganda fields are not in the database yet. Run the migration 20261215090000_csl_uganda_trips.sql in Supabase. (${tr.error.message})` : tr.error.message);
      setTrips([]); setFuel([]); setRevRows([]); setLoading(false); return;
    }
    const list = (tr.data as any[]) || [];
    setTrips(list);

    // CSL fuel is one entry per truck per day: fetch the entries inside the trips' loaded..delivered windows
    const ids = [...new Set(list.map(t => t.vehicle_id).filter(Boolean))] as string[];
    if (!ids.length) { setFuel([]); setRevRows([]); setLoading(false); return; }
    const starts = list.map(t => String(t.date_loaded || t.trip_date).slice(0, 10)).sort();
    const ends = list.map(t => String(t.date_delivered || localIso(new Date())).slice(0, 10)).sort();
    const fr = await supabase.from('sub_account_fuel')
      .select('vehicle_id, refuel_date, actual_litres, total_cost')
      .eq('sub_account', 'csl').in('vehicle_id', ids)
      .gte('refuel_date', starts[0]).lte('refuel_date', ends[ends.length - 1]).range(0, 4999);
    if (fr.error) { showToast(`Fuel could not be loaded: ${fr.error.message}`, 'error'); setFuel([]); }
    else setFuel((fr.data as UgandaFuelRow[]) || []);

    // Uganda revenue is typed by Sales & Reports on the Revenue tab (Revenue for: Uganda trips), per truck and month (period = first day of the month)
    const rv = await supabase.from('uganda_truck_revenue')
      .select('vehicle_id, amount')
      .in('vehicle_id', ids).gte('period', `${from.slice(0, 7)}-01`).lte('period', to).range(0, 4999);
    if (rv.error) { showToast(`Revenue could not be loaded: ${rv.error.message}`, 'error'); setRevRows([]); }
    else setRevRows((rv.data as any[]) || []);
    setLoading(false);
  }, [from, to, showToast]);

  useEffect(() => { load(); }, [load]);

  const allRows = useMemo(() => buildTripRows(trips, fuel, localIso(new Date())), [trips, fuel]);
  const destinations = useMemo(() => [...new Set(allRows.map(r => r.destination))].sort(), [allRows]);
  const trucks = useMemo(() => [...new Map(allRows.map(r => [r.truckId, r.truck])).entries()].sort((a, b) => (a[1] < b[1] ? -1 : 1)), [allRows]);
  const drivers = useMemo(() => [...new Map(allRows.filter(r => r.driverId).map(r => [r.driverId, r.driver])).entries()].sort((a, b) => (a[1] < b[1] ? -1 : 1)), [allRows]);
  const rows = useMemo(() => allRows.filter(r =>
    (destination === 'all' || r.destination === destination) && (truck === 'all' || r.truckId === truck) && (driver === 'all' || r.driverId === driver)), [allRows, destination, truck, driver]);

  const t = useMemo(() => grandTotal(rows), [rows]);
  // revenue belongs to the truck, not to a destination or driver, so it is only shown when those filters are off
  const showRevenue = destination === 'all' && driver === 'all';
  const revenue = useMemo(() => revenueByTruck(revRows), [revRows]);
  const totalRevenue = useMemo(() => [...new Set(rows.map(r => r.truckId))].reduce((a, id) => a + (revenue.get(id) || 0), 0), [rows, revenue]);
  const table = useMemo<TableModel>(() => {
    if (view === 'destination') return summaryTable('Destination', rows, r => r.destination);
    if (view === 'truck') return truckTable(rows, revenue, showRevenue);
    if (view === 'driver') return summaryTable('Driver', rows, r => r.driver);
    return tripsTable(rows);
  }, [view, rows, revenue, showRevenue]);

  const buildExport = (): ExportTable => {
    const viewLabel = VIEWS.find(v => v.id === view)!.label;
    const filters: string[] = [];
    if (destination !== 'all') filters.push(`Destination: ${destination}`);
    if (truck !== 'all') filters.push(`Truck: ${trucks.find(x => x[0] === truck)?.[1] || ''}`);
    if (driver !== 'all') filters.push(`Driver: ${drivers.find(x => x[0] === driver)?.[1] || ''}`);
    return {
      fileName: `uganda-trips-${view}-${from}_to_${to}`,
      title: `CSL Uganda Trips Report - ${viewLabel}`,
      subtitleLines: [`Trips loaded ${niceDate(from)} to ${niceDate(to)}`, ...(filters.length ? [filters.join('   |   ')] : [])],
      headers: table.headers, body: table.body, total: table.total,
      firstNumCol: table.firstNumCol, profitCol: table.profitCol, decimalCols: table.decimalCols,
      notes: [
        'Revenue is the Uganda revenue Sales & Reports entered on the Revenue tab for the truck (whole months, tax inclusive), shown in the By truck view only. Profit = revenue - fuel - driver allowances - border costs - other trip costs.',
        'Fuel = the truck\'s daily fuel entries from the date loaded to the date delivered. Profit is before monthly truck costs (spares, tyres, salaries, insurance, loans). Trips still on the road are counted up to today and are not in the average days.',
      ],
    };
  };
  const runExport = async (kind: 'excel' | 'pdf') => {
    setExporting(true);
    try { if (kind === 'excel') exportExcel(buildExport()); else await exportPdf(buildExport()); }
    catch (e: any) { showToast(e?.message || 'Could not export', 'error'); }
    finally { setExporting(false); }
  };

  const cell = (v: string | number, i: number) => {
    if (typeof v !== 'number') return v;
    return dec(v, table.decimalCols[i] ?? 0);
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <PageHeader title="Uganda Trips Report" subtitle="CSL long-distance trips to Moroto, Tororo and other Uganda destinations" icon={<Globe2 className="h-6 w-6" />} iconColor={portalColor} />

      <div className="card p-4 flex flex-wrap items-end gap-3">
        <div><label className="label">Loaded from</label><input type="date" className="input" value={from} max={to} onChange={e => setFrom(e.target.value)} /></div>
        <div><label className="label">Loaded to</label><input type="date" className="input" value={to} min={from} onChange={e => setTo(e.target.value)} /></div>
        <div><label className="label">Destination</label>
          <select className="input" value={destination} onChange={e => setDestination(e.target.value)}><option value="all">All destinations</option>{destinations.map(d => <option key={d} value={d}>{d}</option>)}</select></div>
        <div><label className="label">Truck</label>
          <select className="input" value={truck} onChange={e => setTruck(e.target.value)}><option value="all">All trucks</option>{trucks.map(([id, p]) => <option key={id} value={id}>{p}</option>)}</select></div>
        <div><label className="label">Driver</label>
          <select className="input" value={driver} onChange={e => setDriver(e.target.value)}><option value="all">All drivers</option>{drivers.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
        <div className="ml-auto flex gap-2">
          <button disabled={exporting || rows.length === 0} onClick={() => runExport('excel')} className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg shadow-sm hover:bg-slate-50 disabled:opacity-50"><FileSpreadsheet className="h-4 w-4" />Excel</button>
          <button disabled={exporting || rows.length === 0} onClick={() => runExport('pdf')} className="flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white rounded-lg shadow-sm hover:opacity-90 disabled:opacity-50" style={{ background: portalColor }}><FileText className="h-4 w-4" />PDF</button>
        </div>
      </div>

      {loading ? <LoadingSpinner message="Loading Uganda trips..." /> : error ? <ErrorState message={error} /> : rows.length === 0 ? (
        <div className="card"><EmptyState icon={<RouteIcon className="h-8 w-8" />} title="No Uganda trips in this period" message="Add a CSL trip with the trip type set to Uganda, or widen the dates and filters." /></div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
            <StatCard label={t.inTransit ? `Trips (${t.inTransit} on the road)` : 'Trips'} value={String(t.trips)} icon={<RouteIcon className="h-5 w-5" />} color="blue" />
            <StatCard label="Tons carried" value={dec(t.tons, 1)} icon={<Scale className="h-5 w-5" />} color="slate" />
            <StatCard label="Revenue (KES)" value={showRevenue ? money(totalRevenue) : '—'} icon={<Banknote className="h-5 w-5" />} color="emerald" />
            <StatCard label="Trip costs (KES)" value={money(t.totalCost)} icon={<Receipt className="h-5 w-5" />} color="amber" />
            <StatCard label="Profit (KES)" value={showRevenue ? money(totalRevenue - t.totalCost) : '—'} icon={<TrendingUp className="h-5 w-5" />} color={showRevenue && totalRevenue - t.totalCost < 0 ? 'rose' : 'emerald'} />
            <StatCard label="Avg days per trip" value={t.deliveredTrips ? dec(avgDays(t), 1) : '—'} icon={<Clock className="h-5 w-5" />} color="blue" />
          </div>

          <div className="flex flex-wrap gap-2">
            {VIEWS.map(v => (
              <button key={v.id} onClick={() => setView(v.id)}
                className={`px-4 py-2 rounded-lg text-sm font-semibold border transition-colors ${view === v.id ? 'text-white border-transparent' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'}`}
                style={view === v.id ? { background: portalColor } : undefined}>{v.label}</button>
            ))}
          </div>

          <div className="card table-wrapper overflow-x-auto">
            <table className="data-table text-xs">
              <thead><tr>{table.headers.map((h, i) => <th key={h} className={i >= table.firstNumCol ? 'text-right' : ''}>{h}</th>)}</tr></thead>
              <tbody>
                {table.body.map((r, ri) => (
                  <tr key={ri}>{r.map((v, i) => (
                    <td key={i} className={`${i >= table.firstNumCol ? 'text-right' : 'font-medium text-slate-800'} ${i === table.profitCol && typeof v === 'number' ? (Number(v) < 0 ? 'font-bold text-red-700' : 'font-bold text-emerald-700') : ''}`}>{cell(v, i)}</td>
                  ))}</tr>
                ))}
                <tr className="bg-slate-50 font-bold">{table.total.map((v, i) => (
                  <td key={i} className={`${i >= table.firstNumCol ? 'text-right' : ''} ${i === table.profitCol && typeof v === 'number' ? (Number(v) < 0 ? 'text-red-700' : 'text-emerald-700') : ''}`}>{cell(v, i)}</td>
                ))}</tr>
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">
            Trips are counted in the period they were loaded. Revenue is the Uganda revenue entered on the Revenue tab (Revenue for: Uganda trips) per truck and month, so local runs are not included. It counts whole months, appears per truck only, and is hidden when a destination or driver filter is on. Fuel is the truck's daily fuel entries between date loaded and date delivered. Profit is before monthly truck costs (spares, tyres, salaries, insurance, loans).
          </p>
        </>
      )}
    </div>
  );
}
