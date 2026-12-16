import { useCallback, useEffect, useMemo, useState } from 'react';
import { Fuel, Plus, Pencil, Trash2, Check, X, Download, ChevronDown } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { LoadingSpinner } from '@/components/Shared';
import { isCompanyPlate } from '@/lib/companyCars';
import { exportExcel, exportPdf, type ExportTable } from '@/lib/costReportExport';

/* ------------------------------------------------------------------ */
/* Company Vehicles fuel (Reports & Costs).                            */
/* Shows the fuel of the company cars:                                 */
/*  - "CSL"  : what CSL recorded on its Fuel page (sub_account_fuel)   */
/*  - "Other": fuel bought elsewhere, typed here (company_vehicle_fuel)*/
/* Kept OUT of the monthly truck profit report; has its own export.    */
/* ------------------------------------------------------------------ */

type Row = {
  key: string; id: string; src: 'csl' | 'other'; vehicle_id: string; plate: string;
  date: string; litres: number; cost: number | null; station: string; notes: string; sourceSub: string;
};

const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-slate-500';
const labelCls = 'block text-xs font-semibold text-slate-600 mb-1';
const num = (n: number, dp = 0) => n.toLocaleString('en-KE', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const endOfMonth = (ym: string) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const today = () => new Date().toLocaleDateString('en-CA');

export function CompanyFuelPanel({ fromM, toM, portalColor, who, lockedSubAccount, toast }: {
  fromM: string; toM: string; portalColor: string; who: string; lockedSubAccount?: string;
  toast: (m: string, t?: 'success' | 'error') => void;
}) {
  const [loading, setLoading] = useState(true);
  // own period filter: a month, or any From / To dates (starts from the page's month filter)
  const [from, setFrom] = useState(`${fromM}-01`);
  const [to, setTo] = useState(endOfMonth(toM));
  useEffect(() => { setFrom(`${fromM}-01`); setTo(endOfMonth(toM)); }, [fromM, toM]);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7) && from === `${from.slice(0, 7)}-01` && to === endOfMonth(from.slice(0, 7));
  const pickMonth = (ym: string) => { if (!ym) return; setFrom(`${ym}-01`); setTo(endOfMonth(ym)); };
  const [cars, setCars] = useState<{ id: string; plate: string }[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [missingTable, setMissingTable] = useState(false);
  const [carFilter, setCarFilter] = useState('all');
  const [srcFilter, setSrcFilter] = useState<'all' | 'csl' | 'other'>('all');

  const blank = { vehicle: '', date: today(), litres: '', cost: '', station: '', notes: '' };
  const [form, setForm] = useState(blank);
  const [saving, setSaving] = useState(false);
  const [edit, setEdit] = useState<{ key: string; date: string; litres: string; cost: string; station: string; notes: string } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const start = from, end = to;
    let vq = supabase.from('vehicles').select('id, plate_number, sub_account').order('plate_number');
    if (lockedSubAccount) vq = vq.eq('sub_account', lockedSubAccount);
    const veh = await vq;
    const list = ((veh.data as any[]) || []).filter(v => isCompanyPlate(v.plate_number)).map(v => ({ id: String(v.id), plate: String(v.plate_number) }));
    setCars(list);
    if (!list.length) { setRows([]); setLoading(false); return; }
    const ids = list.map(c => c.id);
    const plateOf = Object.fromEntries(list.map(c => [c.id, c.plate]));

    const [csl, oth] = await Promise.all([
      supabase.from('sub_account_fuel').select('id, vehicle_id, refuel_date, actual_litres, total_cost, notes, sub_account')
        .in('vehicle_id', ids).gte('refuel_date', start).lte('refuel_date', end).order('refuel_date', { ascending: false }).range(0, 4999),
      supabase.from('company_vehicle_fuel').select('*').in('vehicle_id', ids).gte('fuel_date', start).lte('fuel_date', end).order('fuel_date', { ascending: false }).range(0, 4999),
    ]);
    if (csl.error) toast(`Fuel records could not load: ${csl.error.message}`, 'error');
    setMissingTable(!!oth.error);
    const out: Row[] = [
      ...((csl.data as any[]) || []).map(r => ({
        key: `csl-${r.id}`, id: r.id, src: 'csl' as const, vehicle_id: String(r.vehicle_id), plate: plateOf[String(r.vehicle_id)] || '—',
        date: String(r.refuel_date).slice(0, 10), litres: Number(r.actual_litres || 0), cost: r.total_cost == null ? null : Number(r.total_cost),
        station: String(r.sub_account || 'csl').toUpperCase(), notes: r.notes || '', sourceSub: r.sub_account,
      })),
      ...(oth.error ? [] : ((oth.data as any[]) || []).map(r => ({
        key: `other-${r.id}`, id: r.id, src: 'other' as const, vehicle_id: String(r.vehicle_id), plate: plateOf[String(r.vehicle_id)] || '—',
        date: String(r.fuel_date).slice(0, 10), litres: Number(r.litres || 0), cost: r.total_cost == null ? null : Number(r.total_cost),
        station: r.station || '', notes: r.notes || '', sourceSub: '',
      }))),
    ].sort((a, b) => b.date.localeCompare(a.date) || a.plate.localeCompare(b.plate));
    setRows(out);
    setLoading(false);
  }, [from, to, lockedSubAccount, toast]);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => rows.filter(r => (carFilter === 'all' || r.vehicle_id === carFilter) && (srcFilter === 'all' || r.src === srcFilter)), [rows, carFilter, srcFilter]);

  // per vehicle: litres and cost from CSL, from elsewhere, and combined
  const perCar = useMemo(() => cars.filter(c => carFilter === 'all' || c.id === carFilter).map(c => {
    const mine = rows.filter(r => r.vehicle_id === c.id);
    const sum = (src: 'csl' | 'other', f: 'litres' | 'cost') => mine.filter(r => r.src === src).reduce((a, r) => a + (f === 'litres' ? r.litres : (r.cost || 0)), 0);
    const l1 = sum('csl', 'litres'), l2 = sum('other', 'litres'), c1 = sum('csl', 'cost'), c2 = sum('other', 'cost');
    return { ...c, cslL: l1, othL: l2, cslC: c1, othC: c2, litres: l1 + l2, cost: c1 + c2, entries: mine.length };
  }), [cars, rows, carFilter]);
  const tot = perCar.reduce((a, c) => ({ cslL: a.cslL + c.cslL, othL: a.othL + c.othL, litres: a.litres + c.litres, cost: a.cost + c.cost }), { cslL: 0, othL: 0, litres: 0, cost: 0 });
  const noCostEntries = shown.filter(r => r.cost == null && r.litres > 0).length;

  const add = async () => {
    const litres = Number(form.litres), cost = form.cost.trim() === '' ? null : Number(form.cost);
    if (!form.vehicle) return toast('Choose the company vehicle', 'error');
    if (!(litres > 0)) return toast('Enter the litres', 'error');
    if (cost != null && (Number.isNaN(cost) || cost < 0)) return toast('The cost is not a valid amount', 'error');
    setSaving(true);
    const { error } = await supabase.from('company_vehicle_fuel').insert({
      vehicle_id: form.vehicle, fuel_date: form.date, litres, total_cost: cost, station: form.station.trim() || null, notes: form.notes.trim() || null, entered_by: who,
    });
    setSaving(false);
    if (error) return toast(/company_vehicle_fuel/.test(error.message) ? `Run the migration 20261216090000_company_vehicle_fuel.sql in Supabase first. (${error.message})` : error.message, 'error');
    toast('Fuel added'); setForm({ ...blank, vehicle: form.vehicle, date: form.date }); load();
  };

  const startEdit = (r: Row) => setEdit({ key: r.key, date: r.date, litres: String(r.litres), cost: r.cost == null ? '' : String(r.cost), station: r.src === 'other' ? r.station : '', notes: r.notes });
  const saveEdit = async () => {
    if (!edit) return;
    const r = rows.find(x => x.key === edit.key); if (!r) return;
    const litres = Number(edit.litres), cost = edit.cost.trim() === '' ? null : Number(edit.cost);
    if (!(litres > 0)) return toast('Enter the litres', 'error');
    if (cost != null && (Number.isNaN(cost) || cost < 0)) return toast('The cost is not a valid amount', 'error');
    if (r.src === 'csl' && !confirm('This changes the fuel record on the CSL Fuel page too. Continue?')) return;
    const res = r.src === 'csl'
      ? await supabase.from('sub_account_fuel').update({ refuel_date: edit.date, actual_litres: litres, total_cost: cost, cost_per_litre: cost != null ? Number((cost / litres).toFixed(2)) : null, notes: edit.notes.trim() || null }).eq('id', r.id)
      : await supabase.from('company_vehicle_fuel').update({ fuel_date: edit.date, litres, total_cost: cost, station: edit.station.trim() || null, notes: edit.notes.trim() || null }).eq('id', r.id);
    if (res.error) return toast(res.error.message, 'error');
    toast('Saved'); setEdit(null); load();
  };
  const remove = async (r: Row) => {
    if (r.src !== 'other') return;
    if (!confirm(`Delete ${num(r.litres, 1)} L for ${r.plate} on ${r.date}?`)) return;
    const { error } = await supabase.from('company_vehicle_fuel').delete().eq('id', r.id);
    if (error) return toast(error.message, 'error');
    load();
  };

  const monthName = (ym: string) => new Date(`${ym}-01`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
  const buildExport = (): ExportTable => {
    const body = [...shown].sort((a, b) => a.plate.localeCompare(b.plate) || a.date.localeCompare(b.date))
      .map(r => [r.date, r.plate, r.src === 'csl' ? 'CSL' : 'Other station', r.src === 'other' ? (r.station || '') : '', r.notes, r.litres, r.cost ?? 0]);
    const dl = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    const period = sameMonth ? monthName(from.slice(0, 7)) : `${dl(from)} to ${dl(to)}`;
    const sub = [`Period: ${period}`];
    if (carFilter !== 'all') sub.push(`Vehicle: ${cars.find(c => c.id === carFilter)?.plate || ''}`);
    if (srcFilter !== 'all') sub.push(srcFilter === 'csl' ? 'Source: CSL records only' : 'Source: fuelled elsewhere only');
    return {
      fileName: `company-vehicles-fuel-${from}_to_${to}`, title: 'Company Vehicles — Fuel Consumed', subtitleLines: sub,
      headers: ['Date', 'Vehicle', 'Source', 'Station', 'Notes', 'Litres', 'Cost (KES)'],
      body, total: ['TOTAL', '', '', '', '', shown.reduce((a, r) => a + r.litres, 0), shown.reduce((a, r) => a + (r.cost || 0), 0)],
      firstNumCol: 5, decimalCols: { 5: 1 },
      notes: [
        ...perCar.filter(c => c.entries).map(c => `${c.plate}: ${num(c.litres, 1)} L (CSL ${num(c.cslL, 1)} L, elsewhere ${num(c.othL, 1)} L), KES ${num(c.cost)}`),
        'Company vehicle fuel is not part of the monthly truck profit report.',
      ],
    };
  };
  const runExport = async (kind: 'excel' | 'pdf' | 'csv') => {
    setExportOpen(false);
    const t = buildExport();
    if (kind === 'csv') {
      const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
      const blob = new Blob([[t.headers, ...t.body].map(l => l.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${t.fileName}.csv`; a.click();
      return;
    }
    setExporting(true);
    try { if (kind === 'excel') exportExcel(t); else await exportPdf(t); }
    catch (e: any) { toast(e?.message || 'Could not export', 'error'); }
    finally { setExporting(false); }
  };

  if (loading) return <LoadingSpinner message="Loading company vehicle fuel..." />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-slate-500">
          Fuel used by the company cars. <b>CSL</b> rows come from the CSL Fuel page automatically. Add fuel bought anywhere else below.
          This section is separate from the monthly truck profit report; use Export to take it out on its own.
        </p>
        <div className="relative">
          <button onClick={() => setExportOpen(o => !o)} disabled={exporting || !shown.length} className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 disabled:opacity-60">
            <Download className="h-4 w-4" /> {exporting ? 'Exporting...' : 'Export'} <ChevronDown className="h-4 w-4" />
          </button>
          {exportOpen && (
            <div className="absolute right-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
              <button onClick={() => runExport('excel')} className="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">Excel (.xlsx)</button>
              <button onClick={() => runExport('pdf')} className="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">PDF</button>
              <button onClick={() => runExport('csv')} className="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">CSV</button>
            </div>
          )}
        </div>
      </div>

      {!cars.length && <div className="card p-4 text-sm text-slate-600">No company vehicles found. They are set in <code>src/lib/companyCars.ts</code>.</div>}
      {missingTable && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">Fuel bought elsewhere cannot be saved yet: run <code>20261216090000_company_vehicle_fuel.sql</code> in Supabase. CSL fuel is still shown.</div>}

      {!!cars.length && (<>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="card p-4"><p className="text-xs font-semibold text-slate-500">Total fuel</p><p className="text-xl font-bold">{num(tot.litres, 1)} L</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-slate-500">From CSL records</p><p className="text-lg font-bold">{num(tot.cslL, 1)} L</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-slate-500">Fuelled elsewhere</p><p className="text-lg font-bold">{num(tot.othL, 1)} L</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-slate-500">Cost recorded</p><p className="text-lg font-bold">KES {num(tot.cost)}</p></div>
        </div>

        <div className="card p-4 space-y-3">
          <p className="flex items-center gap-2 text-sm font-bold text-slate-700"><Fuel className="h-4 w-4" /> Add fuel bought outside CSL</p>
          <div className="grid grid-cols-2 lg:grid-cols-7 gap-3 items-end">
            <div><label className={labelCls}>Vehicle</label>
              <select value={form.vehicle} onChange={e => setForm({ ...form, vehicle: e.target.value })} className={inputCls}><option value="">Choose...</option>{cars.map(c => <option key={c.id} value={c.id}>{c.plate}</option>)}</select></div>
            <div><label className={labelCls}>Date</label><input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} className={inputCls} /></div>
            <div><label className={labelCls}>Litres</label><input type="number" min="0" step="0.1" value={form.litres} onChange={e => setForm({ ...form, litres: e.target.value })} className={inputCls} /></div>
            <div><label className={labelCls}>Cost (KES, optional)</label><input type="number" min="0" value={form.cost} onChange={e => setForm({ ...form, cost: e.target.value })} className={inputCls} /></div>
            <div><label className={labelCls}>Station</label><input value={form.station} onChange={e => setForm({ ...form, station: e.target.value })} placeholder="e.g. Shell Thika Rd" className={inputCls} /></div>
            <div><label className={labelCls}>Notes</label><input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} className={inputCls} /></div>
            <button onClick={add} disabled={saving} className="flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" style={{ background: portalColor }}><Plus className="h-4 w-4" /> {saving ? 'Saving...' : 'Add'}</button>
          </div>
        </div>

        <div className="card table-wrapper overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>Vehicle</th><th className="text-right">From CSL (L)</th><th className="text-right">Elsewhere (L)</th><th className="text-right">Total (L)</th><th className="text-right">Cost (KES)</th><th className="text-right">Entries</th></tr></thead>
            <tbody>
              {perCar.map(c => <tr key={c.id}><td className="font-bold">{c.plate}</td><td className="text-right tabular-nums">{num(c.cslL, 1)}</td><td className="text-right tabular-nums">{num(c.othL, 1)}</td><td className="text-right tabular-nums font-bold">{num(c.litres, 1)}</td><td className="text-right tabular-nums">{num(c.cost)}</td><td className="text-right tabular-nums">{c.entries}</td></tr>)}
              <tr className="bg-slate-50 font-bold"><td>TOTAL</td><td className="text-right tabular-nums">{num(tot.cslL, 1)}</td><td className="text-right tabular-nums">{num(tot.othL, 1)}</td><td className="text-right tabular-nums">{num(tot.litres, 1)}</td><td className="text-right tabular-nums">{num(tot.cost)}</td><td /></tr>
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div><label className={labelCls}>Month</label><input type="month" value={sameMonth ? from.slice(0, 7) : ''} onChange={e => pickMonth(e.target.value)} className={inputCls} /></div>
          <div><label className={labelCls}>From date</label><input type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} className={inputCls} /></div>
          <div><label className={labelCls}>To date</label><input type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} className={inputCls} /></div>
          <div><label className={labelCls}>Vehicle</label>
            <select value={carFilter} onChange={e => setCarFilter(e.target.value)} className={inputCls}><option value="all">All company vehicles</option>{cars.map(c => <option key={c.id} value={c.id}>{c.plate}</option>)}</select></div>
          <div><label className={labelCls}>Source</label>
            <select value={srcFilter} onChange={e => setSrcFilter(e.target.value as any)} className={inputCls}><option value="all">CSL and elsewhere</option><option value="csl">CSL only</option><option value="other">Elsewhere only</option></select></div>
          {noCostEntries > 0 && <p className="pb-2 text-xs text-amber-700">{noCostEntries} entr{noCostEntries === 1 ? 'y has' : 'ies have'} no cost recorded.</p>}
        </div>

        <div className="card table-wrapper overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>Date</th><th>Vehicle</th><th>Source</th><th>Station</th><th className="text-right">Litres</th><th className="text-right">Cost (KES)</th><th>Notes</th><th /></tr></thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={8} className="py-6 text-center text-slate-400">No fuel recorded for this period.</td></tr>}
              {shown.map(r => edit?.key === r.key ? (
                <tr key={r.key} className="bg-amber-50">
                  <td><input type="date" value={edit.date} onChange={e => setEdit({ ...edit, date: e.target.value })} className={inputCls} /></td>
                  <td className="font-bold">{r.plate}</td>
                  <td>{r.src === 'csl' ? 'CSL' : 'Elsewhere'}</td>
                  <td>{r.src === 'other' ? <input value={edit.station} onChange={e => setEdit({ ...edit, station: e.target.value })} className={inputCls} /> : '—'}</td>
                  <td><input type="number" step="0.1" value={edit.litres} onChange={e => setEdit({ ...edit, litres: e.target.value })} className={inputCls} /></td>
                  <td><input type="number" value={edit.cost} onChange={e => setEdit({ ...edit, cost: e.target.value })} className={inputCls} /></td>
                  <td><input value={edit.notes} onChange={e => setEdit({ ...edit, notes: e.target.value })} className={inputCls} /></td>
                  <td className="whitespace-nowrap"><button onClick={saveEdit} className="mr-2 text-emerald-700" aria-label="Save"><Check className="h-4 w-4" /></button><button onClick={() => setEdit(null)} className="text-slate-400" aria-label="Cancel"><X className="h-4 w-4" /></button></td>
                </tr>
              ) : (
                <tr key={r.key}>
                  <td>{r.date}</td><td className="font-bold">{r.plate}</td>
                  <td><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${r.src === 'csl' ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800'}`}>{r.src === 'csl' ? 'CSL' : 'Elsewhere'}</span></td>
                  <td>{r.src === 'other' ? r.station || '—' : '—'}</td>
                  <td className="text-right tabular-nums">{num(r.litres, 1)}</td><td className="text-right tabular-nums">{r.cost == null ? '—' : num(r.cost)}</td>
                  <td className="text-slate-500">{r.notes}</td>
                  <td className="whitespace-nowrap">
                    <button onClick={() => startEdit(r)} className="mr-2 text-slate-400 hover:text-slate-700" aria-label="Edit"><Pencil className="h-4 w-4" /></button>
                    {r.src === 'other' && <button onClick={() => remove(r)} className="text-slate-400 hover:text-red-600" aria-label="Delete"><Trash2 className="h-4 w-4" /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500">CSL rows can be corrected here (it changes the CSL Fuel record) but only deleted on the CSL Fuel page. Rows added here can be edited or deleted.</p>
      </>)}
    </div>
  );
}
