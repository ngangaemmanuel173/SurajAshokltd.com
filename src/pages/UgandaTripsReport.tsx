import { useCallback, useEffect, useMemo, useState } from 'react';
import { Globe2, Route as RouteIcon, Scale, Banknote, Receipt, TrendingUp, Clock, FileSpreadsheet, FileText } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { PageHeader } from '@/components/PageHeader';
import { StatCard } from '@/components/StatCard';
import { LoadingSpinner, EmptyState, ErrorState } from '@/components/Shared';
import { useToast } from '@/components/Toast';
import { exportExcel, exportPdf, type ExportTable } from '@/lib/costReportExport';
import { buildTripRows, summarise, grandTotal, avgDays, type UgandaFuelRow, type UgandaSummary, type UgandaTripRow } from '@/lib/ugandaTrips';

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

const SUMMARY_HEADERS = (label: string) => [label, 'Trips', 'On the road', 'Tons', 'Avg days', 'Revenue', 'Fuel (L)', 'Fuel cost', 'Driver allowances', 'Border costs', 'Other costs', 'Total cost', 'Profit'];
const summaryRow = (label: string, s: UgandaSummary): (string | number)[] =>
  [label, s.trips, s.inTransit, s.tons, avgDays(s), s.revenue, s.fuelLitres, s.fuelCost, s.allowance, s.border, s.other, s.totalCost, s.profit];

function summaryTable(label: string, rows: UgandaTripRow[], keyOf: (r: UgandaTripRow) => string): TableModel {
  const groups = summarise(rows, keyOf);
  const t = grandTotal(rows);
  return {
    headers: SUMMARY_HEADERS(label),
    body: groups.map(g => summaryRow(g.key, g)),
    total: summaryRow('TOTAL', t),
    firstNumCol: 1,
    decimalCols: { 3: 2, 4: 1 },
    profitCol: 12,
  };
}

function tripsTable(rows: UgandaTripRow[]): TableModel {
  const t = grandTotal(rows);
  return {
    headers: ['Loaded', 'Delivered', 'Truck', 'Driver', 'Destination', 'Delivery no.', 'Days', 'Tons', 'Rate / ton', 'Revenue', 'Fuel (L)', 'Fuel cost', 'Driver allowance', 'Border costs', 'Other costs', 'Total cost', 'Profit'],
    body: rows.map(r => [niceDate(r.loaded), r.delivered ? niceDate(r.delivered) : 'On the road', r.truck, r.driver, r.destination, r.deliveryNo || '—', r.days, r.tons, r.rate, r.revenue, r.fuelLitres, r.fuelCost, r.allowance, r.border, r.other, r.totalCost, r.profit]),
    total: ['TOTAL', '', '', '', '', '', '', t.tons, '', t.revenue, t.fuelLitres, t.fuelCost, t.allowance, t.border, t.other, t.totalCost, t.profit],
    firstNumCol: 6,
    decimalCols: { 7: 2 },
    profitCol: 16,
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
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    const tr = await supabase.from('csl_trips')
      .select('*, vehicle:vehicles(plate_number), driver:drivers(name)')
      .eq('region', 'uganda').gte('trip_date', from).lte('trip_date', to)
      .order('trip_date', { ascending: false }).range(0, 4999);
    if (tr.error) {
      setError(/region|column/i.test(tr.error.message) ? `The CSL Uganda fields are not in the database yet. Run the migration 20261215090000_csl_uganda_trips.sql in Supabase. (${tr.error.message})` : tr.error.message);
      setTrips([]); setFuel([]); setLoading(false); return;
    }
    const list = (tr.data as any[]) || [];
    setTrips(list);

    // CSL fuel is one entry per truck per day: fetch the entries inside the trips' loaded..delivered windows
    const ids = [...new Set(list.map(t => t.vehicle_id).filter(Boolean))] as string[];
    if (!ids.length) { setFuel([]); setLoading(false); return; }
    const starts = list.map(t => String(t.date_loaded || t.trip_date).slice(0, 10)).sort();
    const ends = list.map(t => String(t.date_delivered || localIso(new Date())).slice(0, 10)).sort();
    const fr = await supabase.from('sub_account_fuel')
      .select('vehicle_id, refuel_date, actual_litres, total_cost')
      .eq('sub_account', 'csl').in('vehicle_id', ids)
      .gte('refuel_date', starts[0]).lte('refuel_date', ends[ends.length - 1]).range(0, 4999);
    if (fr.error) { showToast(`Fuel could not be loaded: ${fr.error.message}`, 'error'); setFuel([]); }
    else setFuel((fr.data as UgandaFuelRow[]) || []);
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
  const table = useMemo<TableModel>(() => {
    if (view === 'destination') return summaryTable('Destination', rows, r => r.destination);
    if (view === 'truck') return summaryTable('Truck', rows, r => r.truck);
    if (view === 'driver') return summaryTable('Driver', rows, r => r.driver);
    return tripsTable(rows);
  }, [view, rows]);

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
        'Revenue = tons x rate per ton. Fuel = the truck\'s daily fuel entries from the date loaded to the date delivered. Profit = revenue - fuel - driver allowances - border costs - other trip costs.',
        'Profit shown is before monthly truck costs (spares, tyres, salaries, insurance, loans). Trips still on the road are counted up to today and are not in the average days.',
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
            <StatCard label="Revenue (KES)" value={money(t.revenue)} icon={<Banknote className="h-5 w-5" />} color="emerald" />
            <StatCard label="Trip costs (KES)" value={money(t.totalCost)} icon={<Receipt className="h-5 w-5" />} color="amber" />
            <StatCard label="Trip profit (KES)" value={money(t.profit)} icon={<TrendingUp className="h-5 w-5" />} color={t.profit < 0 ? 'rose' : 'emerald'} />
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
                    <td key={i} className={`${i >= table.firstNumCol ? 'text-right' : 'font-medium text-slate-800'} ${i === table.profitCol ? (Number(v) < 0 ? 'font-bold text-red-700' : 'font-bold text-emerald-700') : ''}`}>{cell(v, i)}</td>
                  ))}</tr>
                ))}
                <tr className="bg-slate-50 font-bold">{table.total.map((v, i) => (
                  <td key={i} className={`${i >= table.firstNumCol ? 'text-right' : ''} ${i === table.profitCol ? (Number(v) < 0 ? 'text-red-700' : 'text-emerald-700') : ''}`}>{cell(v, i)}</td>
                ))}</tr>
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">
            Trips are counted in the period they were loaded. Fuel is the truck's daily fuel entries between date loaded and date delivered. Profit is before monthly truck costs (spares, tyres, salaries, insurance, loans).
          </p>
        </>
      )}
    </div>
  );
}
