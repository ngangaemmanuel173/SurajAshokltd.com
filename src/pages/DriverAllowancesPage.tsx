import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Wallet, Plus, Trash2, X, ChevronLeft, ChevronRight, Download, ChevronDown, Zap, Pencil, Upload, Settings2 } from 'lucide-react';
import { exportExcel, exportPdf, type ExportTable } from '@/lib/costReportExport';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { LoadingSpinner, EmptyState } from '@/components/Shared';
import { useToast } from '@/components/Toast';
import { SubAccount } from '@/lib/portals';
import { BulkImportModal } from '@/components/BulkImportModal';
import { ALLOWANCE_COLUMNS, CSL_WEEKLY_COLUMNS } from '@/lib/importColumns';
import { resolveNamesToIds } from '@/lib/importLookups';

const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-slate-500';
const labelCls = 'block text-xs font-semibold text-slate-600 mb-1';

/** Place picker: clicking the field or the arrow lists EVERY place; it only narrows the list once you start typing. */
function PlaceInput({ value, onChange, options, placeholder }: { value: string; onChange: (v: string) => void; options: string[]; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const q = value.trim().toLowerCase();
  const shown = typed && q ? options.filter(o => o.toLowerCase().includes(q)) : options;
  return (
    <div className="relative">
      <input value={value} placeholder={placeholder} className={inputCls + ' pr-7'} autoComplete="off"
        onFocus={() => { setTyped(false); setOpen(true); }}
        onBlur={() => setOpen(false)}
        onChange={e => { setTyped(true); setOpen(true); onChange(e.target.value); }} />
      <button type="button" tabIndex={-1} aria-label="Show all places"
        onMouseDown={e => { e.preventDefault(); setTyped(false); setOpen(o => !o); }}
        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">▼</button>
      {open && shown.length > 0 && (
        <ul className="absolute left-0 right-0 z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg">
          {shown.map(o => (
            <li key={o} onMouseDown={e => { e.preventDefault(); onChange(o); setOpen(false); }}
              className="cursor-pointer px-3 py-1.5 text-slate-700 hover:bg-slate-100">{o}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- date helpers (all local time, "YYYY-MM-DD" strings) ---------- */
const pad = (n: number) => String(n).padStart(2, '0');
const toStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseStr = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s: string, n: number) => { const d = parseStr(s); d.setDate(d.getDate() + n); return toStr(d); };
const todayStr = () => toStr(new Date());
/** The allowance week runs Saturday → Friday. JS getDay(): Sun=0 … Sat=6, so Saturday offset is 0. */
const weekStartOf = (s: string) => addDays(s, -((parseStr(s).getDay() + 1) % 7));
const fmtDate = (s?: string | null) => (s ? parseStr(s).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const dayName = (s: string) => parseStr(s).toLocaleDateString('en-GB', { weekday: 'short' });
const dayShort = (s: string) => parseStr(s).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
const monthOf = (s: string) => s.slice(0, 7);
const monthName = (ym: string) => { const [y, m] = ym.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString('en-GB', { month: 'long', year: 'numeric' }); };
/** Allowance weeks (Sat → Fri) that START inside the given "YYYY-MM" month */
const weeksStartingIn = (ym: string) => {
  const out: string[] = [];
  let d = `${ym}-01`;
  while (weekStartOf(d) !== d) d = addDays(d, 1);          // first Saturday of the month
  for (; monthOf(d) === ym; d = addDays(d, 7)) out.push(d);
  return out;
};
/** Each sub-account keeps its trips in its own table (the date column differs: long-distance trips use Date Loaded). */
const TRIP_SOURCE: Record<string, { table: string; dateField: string }> = {
  csl: { table: 'csl_trips', dateField: 'trip_date' },
  mcl: { table: 'mcl_trips', dateField: 'trip_date' },
  tarmal: { table: 'tarmal_trips', dateField: 'date_loaded' },
  pn_mashru: { table: 'pn_mashru_trips', dateField: 'date_loaded' },
};
const kes = (n: number) => (n ? n.toLocaleString('en-KE', { maximumFractionDigits: 0 }) : '—');
const kesFull = (n: number) => `KES ${Number(n || 0).toLocaleString('en-KE', { maximumFractionDigits: 0 })}`;

/** notes marker: an allowance the system calculated from a trip + the saved rates (recalculated when rates change) */
const AUTO = 'Auto: from rate';
/** notes marker: an automatic allowance the user removed; kept at KES 0 so it is not created again */
const SKIPPED = 'Removed';
/** notes marker: a day total imported from the weekly sheets; a week that has these gets no new automatic allowances */
const SHEET = 'Imported: weekly sheet total';
const norm = (v: any) => String(v ?? '').trim().toLowerCase();
/** Places that are really the same spot under two names: "TEZZO MINES" is just "TEZZO". */
const PLACE_ALIASES: Record<string, string> = { 'tezzo mines': 'tezzo' };
const placeNorm = (v: any) => { const k = norm(v); return PLACE_ALIASES[k] || k; };

/**
 * Allowance for one trip from the saved rates (by product and/or route): the most specific matching rate wins
 * (Product + route  >  Product only  >  route only  >  the default per-trip rate). Falls back to a payment saved on the trip.
 */
function amountForTrip(t: any, rates: any[], seq = 1): number {
  let best = -1, amt = 0, third = 0;
  for (const r of rates) {
    const pr = norm(r.product), f = placeNorm(r.from_place), to = placeNorm(r.to_place);
    if (pr && pr !== norm(t.product || t.item)) continue;
    if (f && f !== placeNorm(t.departure_point)) continue;
    if (to && to !== placeNorm(t.arrival_point || t.destination)) continue;
    const score = (pr ? 4 : 0) + (f ? 1 : 0) + (to ? 1 : 0); // a product rate beats a route-only rate
    if (score > best) { best = score; amt = Number(r.amount) || 0; third = Number(r.third_trip_amount) || 0; }
  }
  // The driver's 3rd trip of the day (and any after it) can pay a different amount than the first two.
  if (seq >= 3 && third > 0) amt = third;
  // Older MCL records can hold several trips in one row (trip_1 … trip_13 weights): every trip earns the allowance.
  let trips = 0;
  for (let n = 1; n <= 13; n++) if (Number(t[`trip_${n}`]) > 0) trips++;
  if (best >= 0 && amt > 0) return amt * Math.max(1, trips);
  return Number(t.mileage_payment) > 0 ? Number(t.mileage_payment) : 0;
}

/** Creates the missing allowances for these trips (and, with recalc, re-prices the automatic ones). */
async function syncAllowances(o: {
  subAccount: string; who: string; trips: any[]; rates: any[]; plate: Record<string, string>; recalc: boolean; driverName?: Record<string, string>;
}): Promise<{ created: number; updated: number; unpriced: number; unpricedList: string[] }> {
  const eligible = o.trips.filter(t => t.driver_id && t.status !== 'cancelled' && t.trip_date);
  if (eligible.length === 0) return { created: 0, updated: 0, unpriced: 0, unpricedList: [] };
  const { data: ex, error } = await supabase.from('driver_allowances').select('id, trip_id, amount, notes')
    .eq('sub_account', o.subAccount).in('trip_id', eligible.map(t => t.id));
  if (error) throw error;
  const byTrip = new Map<string, any>((ex || []).map((e: any) => [e.trip_id, e]));
  // Allowances that were typed in or bulk-imported (not linked to a trip) already cover that driver on that date,
  // so the automatic calculation must not add a second one for the same driver + date.
  const dates = eligible.map(t => String(t.trip_date)).sort();
  const { data: manual, error: manErr } = await supabase.from('driver_allowances').select('driver_id, allowance_date, notes')
    .eq('sub_account', o.subAccount).is('trip_id', null)
    .gte('allowance_date', weekStartOf(dates[0])).lte('allowance_date', addDays(weekStartOf(dates[dates.length - 1]), 6));
  if (manErr) throw manErr;
  const covered = new Set<string>((manual || [])
    .filter((m: any) => !String(m.notes || '').startsWith('Returned empty container'))
    .map((m: any) => `${m.driver_id}|${String(m.allowance_date).slice(0, 10)}`));
  // Weeks imported from the sheets are complete: a day left blank on the sheet means no allowance.
  const sheetWeeks = new Set<string>((manual || [])
    .filter((m: any) => m.notes === SHEET)
    .map((m: any) => weekStartOf(String(m.allowance_date).slice(0, 10))));
  const label = (t: any) => `${t.trip_date} · ${o.plate[t.vehicle_id] || '—'} · ${t.departure_point || '?'} → ${t.arrival_point || t.destination || '?'}`;
  const toCreate: any[] = [], toUpdate: { id: string; amount: number }[] = [];
  let unpriced = 0;
  const unpricedList: string[] = [];
  // Which trip of the day each one is for its driver (1st, 2nd, 3rd ...), in the order the trips were entered
  const seqOf = new Map<string, number>();
  const perDay = new Map<string, any[]>();
  for (const t of eligible) {
    const k = `${t.driver_id}|${t.trip_date}`;
    if (!perDay.has(k)) perDay.set(k, []);
    perDay.get(k)!.push(t);
  }
  perDay.forEach(list => {
    list.sort((x, y) => String(x.created_at || '').localeCompare(String(y.created_at || '')) || String(x.id).localeCompare(String(y.id)));
    list.forEach((t, i) => seqOf.set(t.id, i + 1));
  });
  for (const t of eligible) {
    const amt = amountForTrip(t, o.rates, seqOf.get(t.id) || 1);
    const e = byTrip.get(t.id);
    if (!e && covered.has(`${t.driver_id}|${t.trip_date}`)) continue; // already has an allowance for this day
    if (!e && sheetWeeks.has(weekStartOf(t.trip_date))) continue; // the sheet is the record for this week
    if (!e) {
      if (amt > 0) toCreate.push({
        sub_account: o.subAccount, allowance_date: t.trip_date, driver_id: t.driver_id, vehicle_id: t.vehicle_id || null,
        trip_id: t.id, trip_ref: label(t), amount: amt, notes: AUTO, entered_by: o.who,
      });
      else {
        unpriced++;
        unpricedList.push(`${fmtDate(t.trip_date)} · ${o.driverName?.[t.driver_id] || 'Unknown driver'} · ${o.plate[t.vehicle_id] || '—'} · ${t.product || t.item || 'No product'} · ${t.departure_point || '?'} → ${t.arrival_point || t.destination || '?'}`);
      }
    } else if (o.recalc && e.notes === AUTO && amt > 0 && Number(e.amount) !== amt) {
      toUpdate.push({ id: e.id, amount: amt });
    }
  }
  if (toCreate.length) {
    const { error: insErr } = await supabase.from('driver_allowances').insert(toCreate);
    if (insErr) throw insErr;
  }
  if (toUpdate.length) {
    const res = await Promise.all(toUpdate.map(u => supabase.from('driver_allowances').update({ amount: u.amount }).eq('id', u.id)));
    const bad = res.find(r => r.error);
    if (bad?.error) throw bad.error;
  }
  return { created: toCreate.length, updated: toUpdate.length, unpriced, unpricedList };
}

const emptyForm = (date: string, driver = '') => ({
  allowance_date: date, driver_id: driver, vehicle_id: '', trip_id: '', trip_ref: '', amount: '', notes: '',
});

/**
 * Operations team: daily payment allowances for drivers after their trips.
 * The week runs Saturday to Friday; the grid shows each driver's allowance per day and the weekly total.
 */
export function DriverAllowancesPage({ portalColor, subAccount }: { portalColor: string; subAccount: SubAccount }) {
  const { showToast } = useToast();
  const { profile } = useAuth();
  const toast = useCallback((m: string, t: 'success' | 'error' = 'success') => (showToast as any)(m, t), [showToast]);
  const who = (profile as any)?.full_name || (profile as any)?.email || 'Unknown';

  const [weekStart, setWeekStart] = useState(() => weekStartOf(todayStr()));
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const selMonth = monthOf(weekStart);
  const monthChoices = useMemo(() => {
    const now = new Date();
    const list: string[] = [];
    for (let i = 0; i < 18; i++) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); list.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`); }
    if (!list.includes(selMonth)) list.push(selMonth);
    return list.sort().reverse();
  }, [selMonth]);
  const weekChoices = useMemo(() => weeksStartingIn(selMonth), [selMonth]);
  const weekEnd = days[6];
  const isCsl = subAccount === 'csl';
  // CSL only: "Whole month" adds up every week (Sat–Fri) that starts in the chosen month
  const [wholeMonth, setWholeMonth] = useState(false);
  const monthOn = isCsl && wholeMonth;
  const rangeStart = monthOn ? weekChoices[0] : weekStart;
  const rangeEnd = monthOn ? addDays(weekChoices[weekChoices.length - 1], 6) : weekEnd;

  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<any[]>([]);
  const [drivers, setDrivers] = useState<any[]>([]);
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [trips, setTrips] = useState<any[]>([]);
  const [driverF, setDriverF] = useState('all');
  const [truckF, setTruckF] = useState('all');
  const [onlyPaid, setOnlyPaid] = useState(false);

  const [open, setOpen] = useState(false);
  // Container trip where the driver did not return the empty: part of his allowance goes to the driver who returned it
  const [emptyFor, setEmptyFor] = useState<any | null>(null);
  const [emptyBy, setEmptyBy] = useState('');
  const [emptyAmt, setEmptyAmt] = useState('100');
  const [emptyBusy, setEmptyBusy] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm(todayStr()));
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [rates, setRates] = useState<any[]>([]);
  const [ratesError, setRatesError] = useState('');
  const [unpriced, setUnpriced] = useState(0);
  const [unpricedList, setUnpricedList] = useState<string[]>([]);
  const [ratesOpen, setRatesOpen] = useState(false);
  const [defaultDraft, setDefaultDraft] = useState('');
  const [routeDraft, setRouteDraft] = useState<{ key: string; id?: string; product: string; from_place: string; to_place: string; amount: string; third: string }[]>([]);
  const [productOptions, setProductOptions] = useState<string[]>([]);
  const [placeOptions, setPlaceOptions] = useState<string[]>([]);
  const isTarmal = subAccount === 'tarmal'; // Tarmal rates: Product is optional, the To place is a must
  const byProduct = subAccount !== 'mcl'; // CSL (and the long-distance accounts) pay by product; MCL pays by route
  const [savingRates, setSavingRates] = useState(false);
  const syncing = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [a, d, v, t, rt] = await Promise.all([
      supabase.from('driver_allowances').select('*').eq('sub_account', subAccount)
        .gte('allowance_date', rangeStart).lte('allowance_date', rangeEnd).order('allowance_date', { ascending: true }),
      supabase.from('drivers').select('id, name').eq('sub_account', subAccount).order('name'),
      supabase.from('vehicles').select('id, plate_number').eq('sub_account', subAccount).order('plate_number'),
      (() => {
        const src = TRIP_SOURCE[subAccount];
        if (!src) {
          return supabase.from('sub_account_trips').select('*')
            .eq('sub_account', subAccount).gte('trip_date', rangeStart).lte('trip_date', rangeEnd).order('trip_date', { ascending: true });
        }
        return supabase.from(src.table).select('*')
          .gte(src.dateField, rangeStart).lte(src.dateField, rangeEnd).order(src.dateField, { ascending: true });
      })(),
      supabase.from('allowance_rates').select('*').eq('sub_account', subAccount).order('created_at', { ascending: true }),
    ]);
    if (a.error) toast(`Could not load allowances: ${a.error.message}`, 'error');
    if (t.error) toast(`Could not load trips: ${t.error.message}`, 'error');
    const dateField = TRIP_SOURCE[subAccount]?.dateField || 'trip_date';
    // normalise so the rest of the page can rely on trip_date / arrival_point whatever the table calls them
    const tripRows = (t.data || []).map((x: any) => ({
      ...x,
      trip_date: String(x[dateField] ?? x.trip_date ?? '').slice(0, 10),
      arrival_point: x.arrival_point || x.destination || null,
    }));
    const rateRows = rt.error ? [] : (rt.data || []);
    setRates(rateRows); setRatesError(rt.error ? rt.error.message : '');
    let allowRows: any[] = a.data || [];

    // Allowances are calculated automatically: every trip with a driver that has no allowance yet gets one from the saved rates.
    if (!isCsl && !isTarmal && !rt.error && !syncing.current) {
      syncing.current = true;
      try {
        const plate = Object.fromEntries((v.data || []).map((x: any) => [x.id, x.plate_number]));
        const driverName = Object.fromEntries((d.data || []).map((x: any) => [x.id, x.name]));
        const res = await syncAllowances({ subAccount, who, trips: tripRows, rates: rateRows, plate, recalc: false, driverName });
        setUnpriced(res.unpriced); setUnpricedList(res.unpricedList);
        if (res.created > 0) {
          const re = await supabase.from('driver_allowances').select('*').eq('sub_account', subAccount)
            .gte('allowance_date', rangeStart).lte('allowance_date', rangeEnd).order('allowance_date', { ascending: true });
          if (!re.error) allowRows = re.data || allowRows;
        }
      } catch (e: any) {
        toast(`Could not calculate allowances: ${e?.message || e}`, 'error');
      } finally { syncing.current = false; }
    }
    setRows(allowRows); setDrivers(d.data || []); setVehicles(v.data || []); setTrips(tripRows);
    setLoading(false);
  }, [subAccount, rangeStart, rangeEnd, toast, who, isCsl, isTarmal]);
  useEffect(() => { load(); }, [load]);

  const dName = useMemo(() => Object.fromEntries(drivers.map(d => [d.id, d.name])), [drivers]);
  const vName = useMemo(() => Object.fromEntries(vehicles.map(v => [v.id, v.plate_number])), [vehicles]);
  const tripLabel = useCallback((t: any) =>
    `${fmtDate(t.trip_date)} · ${vName[t.vehicle_id] || '—'} · ${t.departure_point || '?'} → ${t.arrival_point || t.destination || '?'}`, [vName]);

  const visible = useMemo(() => rows.filter(r =>
    Number(r.amount) > 0 && (driverF === 'all' || r.driver_id === driverF) && (truckF === 'all' || r.vehicle_id === truckF)
  ), [rows, driverF, truckF]);

  // driver -> day -> amount
  const grid = useMemo<Record<string, Record<string, number>>>(() => {
    const m: Record<string, Record<string, number>> = {};
    visible.forEach(r => {
      const k = r.driver_id || 'none';
      m[k] = m[k] || {};
      m[k][r.allowance_date] = (m[k][r.allowance_date] || 0) + Number(r.amount || 0);
    });
    return m;
  }, [visible]);

  const gridDrivers = useMemo(() => {
    let list = drivers.filter(d => driverF === 'all' || d.id === driverF).map(d => ({ id: d.id as string, name: d.name as string }));
    if (grid['none']) list = [...list, { id: 'none', name: 'Unassigned driver' }];
    if (onlyPaid || truckF !== 'all') list = list.filter(d => grid[d.id]);
    return list;
  }, [drivers, driverF, grid, onlyPaid, truckF]);

  const driverTotal = (id: string): number => Object.values<number>(grid[id] || {}).reduce((a, b) => a + b, 0);
  const dayTotal = (day: string): number => Object.values<Record<string, number>>(grid).reduce((a, g) => a + (g[day] || 0), 0);
  const weekTotal = visible.reduce((a, r) => a + Number(r.amount || 0), 0);
  const driversPaid = Object.keys(grid).length;

  /* ------------------------------ form ------------------------------ */
  const openAdd = (date?: string, driver?: string) => {
    const d = date || (days.includes(todayStr()) ? todayStr() : weekStart);
    setEditId(null); setForm(emptyForm(d, driver && driver !== 'none' ? driver : '')); setOpen(true);
  };
  const openEdit = (r: any) => {
    setEditId(r.id);
    setForm({
      allowance_date: r.allowance_date, driver_id: r.driver_id || '', vehicle_id: r.vehicle_id || '', trip_id: r.trip_id || '',
      trip_ref: r.trip_ref || '', amount: r.amount != null ? String(r.amount) : '', notes: r.notes || '',
    });
    setOpen(true);
  };
  const pickTrip = (id: string) => {
    const t = trips.find(x => x.id === id);
    setForm(f => ({
      ...f, trip_id: id,
      trip_ref: t ? tripLabel(t) : f.trip_ref,
      vehicle_id: t?.vehicle_id || f.vehicle_id,
      driver_id: t?.driver_id || f.driver_id,
      allowance_date: t?.trip_date || f.allowance_date,
      amount: t && !f.amount && Number(t.mileage_payment) > 0 ? String(t.mileage_payment) : f.amount,
    }));
  };

  const save = async () => {
    const amount = Number(form.amount);
    if (!form.driver_id) return toast('Choose the driver', 'error');
    if (!form.allowance_date) return toast('Choose the date', 'error');
    if (!amount || amount <= 0) return toast('Enter the allowance amount', 'error');
    setSaving(true);
    const payload = {
      allowance_date: form.allowance_date, driver_id: form.driver_id, vehicle_id: form.vehicle_id || null,
      trip_id: form.trip_id || null, trip_ref: form.trip_ref.trim() || null, amount,
      notes: (editId && form.notes.trim() === AUTO) ? 'Edited manually' : (form.notes.trim() || null),
    };
    const { error } = editId
      ? await supabase.from('driver_allowances').update(payload).eq('id', editId)
      : await supabase.from('driver_allowances').insert({ ...payload, sub_account: subAccount, entered_by: who });
    setSaving(false);
    if (error) return toast(error.message, 'error');
    toast(editId ? 'Allowance updated' : 'Allowance saved');
    setOpen(false);
    // jump to the week the entry belongs to if the date was changed outside the visible week
    const ws = weekStartOf(form.allowance_date);
    if (ws !== weekStart) setWeekStart(ws); else load();
  };

  const NOT_RETURNED = 'Empty container not returned';
  const openEmpty = (r: any) => {
    const rt = rates.find(x => norm(x.product) === 'returning empty container' && !norm(x.from_place) && !norm(x.to_place));
    setEmptyFor(r); setEmptyBy(''); setEmptyAmt(String(rt ? Number(rt.amount) : 100));
  };
  const confirmEmpty = async () => {
    if (!emptyFor) return;
    const ded = Number(emptyAmt);
    if (!emptyBy) return toast('Choose the driver who returned the empty container', 'error');
    if (emptyBy === emptyFor.driver_id) return toast('Choose a different driver from the one who did not return it', 'error');
    if (!(ded > 0)) return toast('Enter the amount to move', 'error');
    if (ded > Number(emptyFor.amount)) return toast('That is more than this allowance', 'error');
    setEmptyBusy(true);
    try {
      const from = dName[emptyFor.driver_id] || 'the driver', to = dName[emptyBy] || 'the other driver';
      const u = await supabase.from('driver_allowances').update({
        amount: Number(emptyFor.amount) - ded,
        notes: `${NOT_RETURNED}: KES ${ded} deducted and paid to ${to}`,
      }).eq('id', emptyFor.id);
      if (u.error) throw u.error;
      const ins = await supabase.from('driver_allowances').insert({
        sub_account: subAccount, allowance_date: emptyFor.allowance_date, driver_id: emptyBy, vehicle_id: null, trip_id: null,
        trip_ref: `Returned empty container for ${from}${emptyFor.trip_ref ? ` (${emptyFor.trip_ref})` : ''}`,
        amount: ded, notes: `Returned empty container for ${from}`, entered_by: who,
      });
      if (ins.error) {
        // put the first change back so nobody is short-paid without the other being credited
        await supabase.from('driver_allowances').update({ amount: Number(emptyFor.amount), notes: emptyFor.notes }).eq('id', emptyFor.id);
        throw ins.error;
      }
      toast(`KES ${ded} moved from ${from} to ${to}`);
      setEmptyFor(null);
      load();
    } catch (e: any) { toast(e?.message || 'Could not save the change', 'error'); }
    finally { setEmptyBusy(false); }
  };

  const remove = async (id: string) => {
    const row = rows.find(r => r.id === id);
    const isAuto = !!row?.trip_id; // linked to a trip: keep a KES 0 marker so the automatic calculation does not add it back
    if (!confirm(isAuto ? 'Remove this allowance? It belongs to a trip, so it will not be created again automatically.' : 'Delete this allowance entry?')) return;
    const { error } = isAuto
      ? await supabase.from('driver_allowances').update({ amount: 0, notes: SKIPPED }).eq('id', id)
      : await supabase.from('driver_allowances').delete().eq('id', id);
    if (error) return toast(error.message, 'error');
    load();
  };

  /** Re-prices this week's automatic allowances with the saved rates and creates any that are missing. */
  const recalcWeek = async (rateRows: any[] = rates) => {
    if (syncing.current) return;
    syncing.current = true; setGenerating(true);
    try {
      const res = await syncAllowances({ subAccount, who, trips, rates: rateRows, plate: vName, recalc: true, driverName: dName });
      setUnpriced(res.unpriced); setUnpricedList(res.unpricedList);
      toast(res.created || res.updated
        ? `${res.created} created, ${res.updated} updated from the rates`
        : 'Everything is already up to date');
    } catch (e: any) { toast(`Could not calculate allowances: ${e?.message || e}`, 'error'); }
    finally { syncing.current = false; setGenerating(false); }
    load();
  };

  /* ------------------------------ rates ------------------------------ */
  const openRates = () => {
    const def = rates.find(r => !norm(r.product) && !norm(r.from_place) && !norm(r.to_place));
    setDefaultDraft(def ? String(def.amount) : '');
    setRouteDraft(rates.filter(r => r !== def).map(r => ({
      key: r.id, id: r.id, product: r.product || '', from_place: r.from_place || '', to_place: r.to_place || '', amount: String(r.amount), third: r.third_trip_amount ? String(r.third_trip_amount) : '',
    })));
    setRatesOpen(true);
    // every place used on ANY of this sub-account's trips (not just this week), so each route can be picked from the list
    {
      const placeSrc = TRIP_SOURCE[subAccount];
      const q = placeSrc
        ? supabase.from(placeSrc.table).select('*').limit(5000)
        : supabase.from('sub_account_trips').select('*').eq('sub_account', subAccount).limit(5000);
      q.then(({ data }: any) => {
        const seen = new Map<string, string>();
        (data || []).forEach((x: any) => [x.departure_point, x.arrival_point, x.destination].forEach(v => {
          const t = String(v ?? '').trim(); if (t && !seen.has(placeNorm(t))) seen.set(placeNorm(t), (PLACE_ALIASES[norm(t)] || t).toUpperCase());
        }));
        setPlaceOptions(Array.from(seen.values()).sort());
      });
    }
    // every product used on this sub-account's trips, so they can be picked from the list
    const src = TRIP_SOURCE[subAccount];
    if (byProduct && src) {
      supabase.from(src.table).select('*').limit(3000).then(({ data }: any) => {
        const set = new Set<string>();
        (data || []).forEach((x: any) => { const v = String(x.product || x.item || '').trim(); if (v) set.add(v.toUpperCase()); });
        setProductOptions(Array.from(set).sort());
      });
    }
  };
  const placeSuggestions = useMemo(() => {
    const seen = new Map<string, string>();
    const add = (v: any) => { const t = String(v ?? '').trim(); if (t && !seen.has(placeNorm(t))) seen.set(placeNorm(t), (PLACE_ALIASES[norm(t)] || t).toUpperCase()); };
    placeOptions.forEach(add);
    trips.forEach(t => { add(t.departure_point); add(t.arrival_point); });
    rates.forEach(r => { add(r.from_place); add(r.to_place); });
    return Array.from(seen.values()).sort();
  }, [placeOptions, trips, rates]);
  const productSuggestions = useMemo(() => {
    const set = new Set<string>(productOptions);
    trips.forEach(t => { const v = String(t.product || t.item || '').trim(); if (v) set.add(v.toUpperCase()); });
    rates.forEach(r => { if (r.product) set.add(String(r.product).toUpperCase()); });
    return Array.from(set).sort();
  }, [productOptions, trips, rates]);

  const saveRates = async () => {
    const def = rates.find(r => !norm(r.product) && !norm(r.from_place) && !norm(r.to_place));
    const defAmt = Number(defaultDraft) || 0;
    for (const r of routeDraft) {
      if (isTarmal && !r.to_place.trim()) return toast('Every rate needs a To place (the Product is optional)', 'error');
      if (!isTarmal && !r.product.trim() && !r.from_place.trim() && !r.to_place.trim()) return toast(byProduct ? 'Each rate needs a product or a From / To place' : 'Each route rate needs a From or a To place', 'error');
      if (!(Number(r.amount) > 0)) return toast('Enter an amount for every route rate', 'error');
    }
    setSavingRates(true);
    try {
      const keepIds = new Set<string>();
      const ops: PromiseLike<any>[] = [];
      const clean = (v: string) => v.trim() || null;
      // default per-trip rate
      if (defAmt > 0) {
        if (def) { keepIds.add(def.id); ops.push(supabase.from('allowance_rates').update({ amount: defAmt }).eq('id', def.id)); }
        else ops.push(supabase.from('allowance_rates').insert({ sub_account: subAccount, product: null, from_place: null, to_place: null, amount: defAmt }));
      }
      // route rates
      for (const r of routeDraft) {
        const canon = (v: string) => { const c = clean(v); return c ? (PLACE_ALIASES[norm(c)] || c).toUpperCase() : null; };
        const row = { product: clean(r.product), from_place: canon(r.from_place), to_place: canon(r.to_place), amount: Number(r.amount), third_trip_amount: Number(r.third) > 0 ? Number(r.third) : null };
        if (r.id) { keepIds.add(r.id); ops.push(supabase.from('allowance_rates').update(row).eq('id', r.id)); }
        else ops.push(supabase.from('allowance_rates').insert({ ...row, sub_account: subAccount }));
      }
      const removed = rates.filter(r => !keepIds.has(r.id)).map(r => r.id);
      if (removed.length) ops.push(supabase.from('allowance_rates').delete().in('id', removed));
      const res = await Promise.all(ops);
      const bad = res.find((x: any) => x.error);
      if (bad) throw bad.error;
      const { data: fresh, error } = await supabase.from('allowance_rates').select('*').eq('sub_account', subAccount).order('created_at', { ascending: true });
      if (error) throw error;
      setRates(fresh || []);
      setRatesOpen(false);
      toast('Allowance rates saved');
      // New rates apply to new trips straight away. Offer to re-price the week on screen; other weeks are left as they were.
      if (confirm('Recalculate this week\'s automatic allowances with the new rates?\n\nOther weeks are not changed, and allowances you edited by hand are kept.')) await recalcWeek(fresh || []);
      else load();
    } catch (e: any) { toast(e?.message || 'Could not save the rates', 'error'); }
    finally { setSavingRates(false); }
  };

  const exportCsv = () => {
    const head = ['Driver', ...days.map(d => `${dayName(d)} ${dayShort(d)}`), 'Week total (KES)'];
    const lines = gridDrivers.filter(d => grid[d.id]).map(d =>
      [d.name, ...days.map(day => grid[d.id]?.[day] || 0), driverTotal(d.id)]);
    lines.push(['TOTAL', ...days.map(dayTotal), weekTotal]);
    const csv = [head, ...lines].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `driver-allowances_${subAccount}_${weekStart}_to_${weekEnd}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  // MCL: Excel and PDF of the week grid (driver x day), with the company header like the cost reports
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const buildWeekExport = (): ExportTable => {
    const list = gridDrivers.filter(d => grid[d.id]);
    const driverLabel = driverF !== 'all' ? (drivers.find(x => x.id === driverF)?.name || '') : '';
    return {
      fileName: `driver-allowances_${subAccount}_${weekStart}_to_${weekEnd}`,
      title: `Driver Allowances - ${subAccount.toUpperCase()}`,
      subtitleLines: [`Week ${fmtDate(weekStart)} to ${fmtDate(weekEnd)} (Saturday to Friday)`, ...(driverLabel ? [`Driver: ${driverLabel}`] : [])],
      headers: ['Driver', ...days.map(d => `${dayName(d)} ${dayShort(d)}`), 'Week total'],
      body: list.map(d => [d.name, ...days.map(day => grid[d.id]?.[day] || 0), driverTotal(d.id)]),
      total: ['TOTAL', ...days.map(dayTotal), weekTotal],
      firstNumCol: 1,
    };
  };
  const runWeekExport = async (kind: 'excel' | 'pdf' | 'csv') => {
    setExportOpen(false);
    if (kind === 'csv') return exportCsv();
    setExporting(true);
    try { if (kind === 'excel') exportExcel(buildWeekExport()); else await exportPdf(buildWeekExport()); }
    catch (e: any) { toast(e?.message || 'Could not export', 'error'); }
    finally { setExporting(false); }
  };

  // CSL: one typed-in total per driver per week (week view). Month view only adds the weeks up.
  const cslRows = useMemo(() => {
    let list = drivers.filter(d => driverF === 'all' || d.id === driverF).map(d => ({ id: d.id as string, name: d.name as string }));
    if (grid['none']) list = [...list, { id: 'none', name: 'Unassigned driver' }];
    if (monthOn) list = list.filter(d => grid[d.id]);
    return list.map(d => ({ ...d, total: driverTotal(d.id) }));
  }, [drivers, driverF, grid, monthOn]); // eslint-disable-line react-hooks/exhaustive-deps
  // TARMAL: every trip of the week from the Trips page, with a box to key in that trip's allowance (no rates, nothing automatic)
  const tarmalTrips = useMemo(() => !isTarmal ? [] : trips
    .filter(t => t.status !== 'cancelled' && (driverF === 'all' || t.driver_id === driverF) && (truckF === 'all' || t.vehicle_id === truckF))
    .map(t => {
      const mine = rows.filter(r => r.trip_id === t.id);
      return { t, mine, amount: mine.reduce((a, r) => a + Number(r.amount || 0), 0) };
    }), [isTarmal, trips, rows, driverF, truckF]);
  const [tripDrafts, setTripDrafts] = useState<Record<string, string>>({});
  const [savingTrip, setSavingTrip] = useState('');
  useEffect(() => { setTripDrafts({}); }, [rows, weekStart]);
  const saveTripAllowance = async (t: any, mine: any[], current: number) => {
    const raw = (tripDrafts[t.id] ?? '').trim();
    const val = raw === '' ? 0 : Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(val) || val < 0) { toast('Enter a valid amount', 'error'); return; }
    if (val === current) { setTripDrafts(d => { const n = { ...d }; delete n[t.id]; return n; }); return; }
    if (!t.driver_id) { toast('This trip has no driver. Add the driver on the Trips page first.', 'error'); return; }
    setSavingTrip(t.id);
    try {
      if (val > 0) {
        const payload = { amount: val, notes: 'Keyed in', driver_id: t.driver_id, vehicle_id: t.vehicle_id || null, allowance_date: t.trip_date };
        if (mine.length) {
          const up = await supabase.from('driver_allowances').update(payload).eq('id', mine[0].id);
          if (up.error) throw up.error;
          if (mine.length > 1) {
            const del = await supabase.from('driver_allowances').delete().in('id', mine.slice(1).map(r => r.id));
            if (del.error) throw del.error;
          }
        } else {
          const ins = await supabase.from('driver_allowances').insert({ ...payload, sub_account: subAccount, trip_id: t.id, trip_ref: tripLabel(t), entered_by: who });
          if (ins.error) throw ins.error;
        }
        toast('Allowance saved');
      } else if (mine.length) {
        const del = await supabase.from('driver_allowances').delete().in('id', mine.map(r => r.id));
        if (del.error) throw del.error;
        toast('Allowance cleared');
      }
      await load();
    } catch (e: any) { toast(e?.message || 'Could not save the allowance', 'error'); }
    finally { setSavingTrip(''); }
  };
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingDriver, setSavingDriver] = useState('');
  useEffect(() => { setDrafts({}); }, [rows, weekStart, monthOn]);
  const saveWeekTotal = async (driverId: string) => {
    const raw = (drafts[driverId] ?? '').trim();
    const val = raw === '' ? 0 : Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(val) || val < 0) { toast('Enter a valid amount', 'error'); return; }
    if (val === driverTotal(driverId)) { setDrafts(d => { const n = { ...d }; delete n[driverId]; return n; }); return; }
    const existing = rows.filter(r => r.driver_id === driverId);
    if (existing.length > 1 && !confirm(`This driver already has ${existing.length} separate entries this week. They will be replaced by the single total you typed. Continue?`)) {
      setDrafts(d => { const n = { ...d }; delete n[driverId]; return n; }); return;
    }
    setSavingDriver(driverId);
    try {
      // add the new total first, then remove the old entries, so nothing is lost if something fails
      if (val > 0) {
        const ins = await supabase.from('driver_allowances').insert({
          sub_account: subAccount, allowance_date: weekStart, driver_id: driverId, vehicle_id: null, trip_id: null,
          trip_ref: 'Weekly total', amount: val, notes: 'Weekly total (keyed in)', entered_by: who,
        });
        if (ins.error) throw ins.error;
      }
      if (existing.length) {
        const del = await supabase.from('driver_allowances').delete().in('id', existing.map(r => r.id));
        if (del.error) throw del.error;
      }
      toast(val > 0 ? 'Total saved' : 'Total cleared');
      await load();
    } catch (e: any) { toast(e?.message || 'Could not save the total', 'error'); }
    finally { setSavingDriver(''); }
  };
  const periodLabel = monthOn ? monthName(selMonth) : `${dayShort(weekStart)} – ${fmtDate(weekEnd)}`;
  /** CSL bulk import: one row = one driver's total for one week. A total already saved for that driver + week is replaced. */
  const cslTransform = (rec: Record<string, any>) => {
    const r = resolveNamesToIds(rec, vehicles, drivers);
    if (!r.driver_id) throw new Error('Driver is required');
    const wd = String(r.week_date ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(wd) || isNaN(parseStr(wd).getTime())) throw new Error('Week date is required (any date in that week, e.g. 2026-11-28)');
    if (!(Number(r.amount) > 0)) throw new Error('Amount is required');
    return {
      sub_account: subAccount, allowance_date: weekStartOf(wd), driver_id: r.driver_id, vehicle_id: null, trip_id: null,
      trip_ref: 'Weekly total', amount: Number(r.amount), notes: 'Weekly total (keyed in)', entered_by: who,
    };
  };
  const cslInsert = async (rec: Record<string, any>) => {
    const ws = String(rec.allowance_date).slice(0, 10);
    const ex = await supabase.from('driver_allowances').select('id')
      .eq('sub_account', subAccount).eq('driver_id', rec.driver_id).gte('allowance_date', ws).lte('allowance_date', addDays(ws, 6));
    if (ex.error) return { ok: false, error: ex.error.message };
    const ins = await supabase.from('driver_allowances').insert(rec);   // add the new total first, then drop the old entries
    if (ins.error) return { ok: false, error: ins.error.message };
    const ids = (ex.data || []).map((x: any) => x.id);
    if (ids.length) {
      const del = await supabase.from('driver_allowances').delete().in('id', ids);
      if (del.error) return { ok: false, error: del.error.message };
    }
    return { ok: true };
  };
  const exportCslCsv = () => {
    const lines = [['Driver', 'Total to be paid (KES)'], ...cslRows.map(r => [r.name, r.total]), ['TOTAL', weekTotal]];
    const csv = lines.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = monthOn ? `driver-allowances_csl_${selMonth}.csv` : `driver-allowances_csl_${weekStart}_to_${weekEnd}.csv`; a.click();
    URL.revokeObjectURL(url);
  };
  const stepPeriod = (dir: number) => {
    if (!monthOn) return setWeekStart(addDays(weekStart, 7 * dir));
    const [y, m] = selMonth.split('-').map(Number);
    const nm = new Date(y, m - 1 + dir, 1);
    const w = weeksStartingIn(`${nm.getFullYear()}-${pad(nm.getMonth() + 1)}`);
    if (w.length) setWeekStart(w[0]);
  };

  const isThisWeek = weekStart === weekStartOf(todayStr());
  const today = todayStr();

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl text-white" style={{ background: portalColor }}><Wallet className="h-6 w-6" /></div>
          <div><h2 className="text-lg font-bold text-slate-800">Driver Allowances</h2><p className="text-sm text-slate-500">{isCsl ? 'Key in the total to be paid to each driver for the week · week runs Saturday to Friday' : isTarmal ? 'Trips come from the Trips page: key in the allowance for each trip · week runs Saturday to Friday' : 'Allowance per trip is set once under Allowance rates and calculated from the trips · week runs Saturday to Friday'}</p></div>
        </div>
        <div className="flex flex-wrap gap-2">
          {!isCsl && !isTarmal && <button onClick={openRates} className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            <Settings2 className="h-4 w-4" /> Allowance rates
          </button>}
          {!isCsl && !isTarmal && <button onClick={() => recalcWeek()} disabled={generating} className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <Zap className="h-4 w-4" /> {generating ? 'Working...' : 'Recalculate week'}
          </button>}
          {subAccount === 'mcl' ? (
            <div className="relative">
              <button onClick={() => setExportOpen(o => !o)} disabled={visible.length === 0 || exporting} className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                <Download className="h-4 w-4" /> {exporting ? 'Exporting...' : 'Export week'} <ChevronDown className="h-4 w-4" />
              </button>
              {exportOpen && (
                <div className="absolute right-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
                  <button onClick={() => runWeekExport('excel')} className="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">Excel (.xlsx)</button>
                  <button onClick={() => runWeekExport('pdf')} className="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">PDF</button>
                  <button onClick={() => runWeekExport('csv')} className="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">CSV</button>
                </div>
              )}
            </div>
          ) : (
            <button onClick={isCsl ? exportCslCsv : exportCsv} disabled={visible.length === 0} className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <Download className="h-4 w-4" /> {monthOn ? 'Export month' : 'Export week'}
          </button>
          )}
          {<button onClick={() => setIsBulkOpen(true)} className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            <Upload className="h-4 w-4" /> Bulk Import
          </button>}
          {!isCsl && <button onClick={() => openAdd()} className="flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white" style={{ background: portalColor }}>
            <Plus className="h-4 w-4" /> Add Allowance
          </button>}
        </div>
      </div>

      {(isCsl || isTarmal) ? null : ratesError ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          The allowance rates table is not set up yet ({ratesError}). Run the <b>allowance_rates</b> SQL migration in Supabase, then refresh.
        </div>
      ) : rates.length === 0 ? (
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <span className="flex-1">No allowance rate is set yet. {byProduct ? 'Enter the allowance for each product' : 'Enter the allowance for each route'} once and every trip will get its allowance automatically.</span>
          <button onClick={openRates} className="rounded-lg px-4 py-2 text-sm font-semibold text-white" style={{ background: portalColor }}>Set allowance rates</button>
        </div>
      ) : unpriced > 0 ? (
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <div className="flex-1">
            <p>{unpriced} trip{unpriced === 1 ? '' : 's'} this week {unpriced === 1 ? 'has' : 'have'} no matching allowance rate. {byProduct ? 'Add a rate for that product, or a default amount.' : 'Add a rate for that route.'}</p>
            <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs font-semibold">
              {unpricedList.map((l, i) => <li key={i}>{l}</li>)}
            </ul>
          </div>
          <button onClick={openRates} className="rounded-lg px-4 py-2 text-sm font-semibold text-white" style={{ background: portalColor }}>Edit rates</button>
        </div>
      ) : null}

      {/* Week navigator */}
      <div className="flex flex-col lg:flex-row lg:items-end gap-3">
        <div className="flex items-center gap-2">
          <button onClick={() => stepPeriod(-1)} className="rounded-lg border border-slate-300 bg-white p-2 hover:bg-slate-50" aria-label="Previous"><ChevronLeft className="h-4 w-4" /></button>
          <div className="min-w-[230px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-center">
            <p className="text-sm font-bold text-slate-800">{periodLabel}</p>
            <p className="text-[11px] text-slate-400">{monthOn ? `${dayShort(rangeStart)} – ${dayShort(rangeEnd)} · whole month` : `Saturday to Friday${isThisWeek ? ' · this week' : ''}`}</p>
          </div>
          <button onClick={() => stepPeriod(1)} className="rounded-lg border border-slate-300 bg-white p-2 hover:bg-slate-50" aria-label="Next"><ChevronRight className="h-4 w-4" /></button>
          {!isThisWeek && <button onClick={() => { setWholeMonth(false); setWeekStart(weekStartOf(todayStr())); }} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">This week</button>}
        </div>
        <div className="grid grid-cols-2 lg:flex lg:flex-1 gap-2 lg:justify-end">
          <div><label className={labelCls}>Month</label>
            <select value={selMonth} onChange={e => { const w = weeksStartingIn(e.target.value); if (w.length) setWeekStart(w[0]); }} className={inputCls}>
              {monthChoices.map(m => <option key={m} value={m}>{monthName(m)}</option>)}
            </select></div>
          <div><label className={labelCls}>Week</label>
            <select value={monthOn ? 'month' : weekStart}
              onChange={e => { if (e.target.value === 'month') setWholeMonth(true); else { setWholeMonth(false); setWeekStart(e.target.value); } }} className={inputCls}>
              {isCsl && <option value="month">Whole month</option>}
              {weekChoices.map((w, i) => <option key={w} value={w}>{`Week ${i + 1} · ${dayShort(w)} – ${dayShort(addDays(w, 6))}`}</option>)}
            </select></div>
          {!isCsl && <div><label className={labelCls}>Jump to date</label><input type="date" value="" onChange={e => e.target.value && setWeekStart(weekStartOf(e.target.value))} className={inputCls} /></div>}
          <div><label className={labelCls}>Driver</label>
            <select value={driverF} onChange={e => setDriverF(e.target.value)} className={inputCls}><option value="all">All drivers</option>{drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
          {!isCsl && <div><label className={labelCls}>Truck</label>
            <select value={truckF} onChange={e => setTruckF(e.target.value)} className={inputCls}><option value="all">All trucks</option>{vehicles.map(v => <option key={v.id} value={v.id}>{v.plate_number}</option>)}</select></div>}
          {!isCsl && <label className="flex items-end gap-2 pb-2 text-xs font-semibold text-slate-600"><input type="checkbox" checked={onlyPaid} onChange={e => setOnlyPaid(e.target.checked)} /> Only drivers with allowances</label>}
        </div>
      </div>

      {isCsl ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="card p-4"><p className="text-xs font-semibold text-slate-500">{monthOn ? 'Month total to be paid' : 'Week total to be paid'}</p><p className="text-2xl font-bold text-slate-800">{kesFull(weekTotal)}</p></div>
          <div className="card p-4"><p className="text-xs font-semibold text-slate-500">Drivers to be paid</p><p className="text-2xl font-bold text-slate-800">{driversPaid}</p></div>
        </div>
      ) : (
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="card p-4"><p className="text-xs font-semibold text-slate-500">Week total</p><p className="text-2xl font-bold text-slate-800">{kesFull(weekTotal)}</p></div>
        <div className="card p-4"><p className="text-xs font-semibold text-slate-500">Drivers paid</p><p className="text-2xl font-bold text-slate-800">{driversPaid}</p></div>
        <div className="card p-4"><p className="text-xs font-semibold text-slate-500">Entries</p><p className="text-2xl font-bold text-slate-800">{visible.length}</p></div>
      </div>
      )}

      {loading ? <LoadingSpinner message="Loading allowances..." /> : isCsl ? (
        cslRows.length === 0 ? (
          <div className="card"><EmptyState icon={<Wallet className="h-8 w-8" />} title={monthOn ? 'No totals keyed in this month' : 'No drivers yet'} message={monthOn ? 'Pick a week to key in the totals.' : 'Add drivers on the Drivers page first.'} /></div>
        ) : (
          <div className="card table-wrapper overflow-x-auto">
            <table className="data-table">
              <thead><tr><th>Driver</th><th className="text-right">Total to be paid (KES)</th></tr></thead>
              <tbody>
                {cslRows.map(r => (
                  <tr key={r.id}>
                    <td className="font-medium">{r.name}</td>
                    <td className="text-right">
                      {monthOn || r.id === 'none' ? (
                        <span className="font-bold text-slate-800">{kesFull(r.total)}</span>
                      ) : (
                        <input type="number" min="0" inputMode="numeric" placeholder="0"
                          disabled={savingDriver === r.id}
                          value={drafts[r.id] ?? (r.total ? String(r.total) : '')}
                          onChange={e => setDrafts(d => ({ ...d, [r.id]: e.target.value }))}
                          onBlur={() => { if (drafts[r.id] !== undefined) saveWeekTotal(r.id); }}
                          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                          className="w-40 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-right text-sm font-bold text-slate-800 outline-none focus:border-slate-500 disabled:opacity-50" />
                      )}
                    </td>
                  </tr>
                ))}
                <tr className="bg-slate-50 font-bold">
                  <td>Total</td>
                  <td className="text-right">{kesFull(weekTotal)}</td>
                </tr>
              </tbody>
            </table>
            {!monthOn && <p className="px-4 py-2 text-[11px] text-slate-400">Type the amount and press Enter (or click away) to save. Clear the box to remove it. To change a week later, pick that week. Bulk Import: one row per driver per week; a total already saved for that driver and week is replaced.</p>}
          </div>
        )
      ) : (
        <>
          {isTarmal && (
            <div className="card table-wrapper overflow-x-auto">
              <div className="px-4 pt-3 pb-1">
                <p className="text-sm font-bold text-slate-800">Trips this week</p>
                <p className="text-[11px] text-slate-400">Type the allowance for each trip and press Enter (or click away) to save. Clear the box to remove it.</p>
              </div>
              <table className="data-table">
                <thead><tr><th>Date</th><th>Truck</th><th>Driver</th><th>Product</th><th>Route</th><th className="text-right">Allowance (KES)</th></tr></thead>
                <tbody>
                  {tarmalTrips.length === 0 ? (
                    <tr><td colSpan={6} className="py-6 text-center text-sm text-slate-400">No trips this week. Add trips on the Trips page and they will appear here.</td></tr>
                  ) : tarmalTrips.map(({ t, mine, amount }) => (
                    <tr key={t.id}>
                      <td className="whitespace-nowrap">{dayName(t.trip_date)} {fmtDate(t.trip_date)}</td>
                      <td className="whitespace-nowrap">{vName[t.vehicle_id] || '—'}</td>
                      <td className="font-medium whitespace-nowrap">{dName[t.driver_id] || <span className="text-amber-600">No driver</span>}</td>
                      <td>{t.item || t.product || '—'}</td>
                      <td className="whitespace-nowrap">{t.departure_point || '?'} → {t.arrival_point || t.destination || '?'}</td>
                      <td className="text-right">
                        <input type="number" min="0" inputMode="numeric" placeholder="0"
                          disabled={savingTrip === t.id || !t.driver_id}
                          value={tripDrafts[t.id] ?? (amount ? String(amount) : '')}
                          onChange={e => setTripDrafts(d => ({ ...d, [t.id]: e.target.value }))}
                          onBlur={() => { if (tripDrafts[t.id] !== undefined) saveTripAllowance(t, mine, amount); }}
                          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                          className="w-32 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-right text-sm font-bold text-slate-800 outline-none focus:border-slate-500 disabled:opacity-50" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {/* Weekly grid */}
          <div className="card table-wrapper overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Driver</th>
                  {days.map(d => (
                    <th key={d} className={`text-center ${d === today ? 'text-blue-700' : ''}`}>
                      <div>{dayName(d)}</div><div className="text-[10px] font-normal text-slate-400">{dayShort(d)}</div>
                    </th>
                  ))}
                  <th className="text-right">Week total</th>
                </tr>
              </thead>
              <tbody>
                {gridDrivers.length === 0 ? (
                  <tr><td colSpan={9} className="py-6 text-center text-sm text-slate-400">No drivers to show. Add drivers first, or untick the filter.</td></tr>
                ) : gridDrivers.map(d => (
                  <tr key={d.id}>
                    <td className="font-medium whitespace-nowrap">{d.name}</td>
                    {days.map(day => {
                      const v = grid[d.id]?.[day] || 0;
                      return (
                        <td key={day} className={`text-center ${day === today ? 'bg-blue-50/50' : ''}`}>
                          <button onClick={() => openAdd(day, d.id)} title="Add an allowance for this day"
                            className={`w-full rounded px-2 py-1 text-sm hover:bg-slate-100 ${v ? 'font-semibold text-slate-800' : 'text-slate-300'}`}>{kes(v)}</button>
                        </td>
                      );
                    })}
                    <td className="text-right font-bold text-slate-800">{kes(driverTotal(d.id))}</td>
                  </tr>
                ))}
                <tr className="bg-slate-50 font-bold">
                  <td>Daily total</td>
                  {days.map(day => <td key={day} className="text-center">{kes(dayTotal(day))}</td>)}
                  <td className="text-right">{kesFull(weekTotal)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Entries */}
          {isTarmal ? null : visible.length === 0 ? (
            <div className="card"><EmptyState icon={<Wallet className="h-8 w-8" />} title="No allowances this week" message="Allowances appear here automatically for trips with a driver once an allowance rate is set. You can also add one by hand or click a day in the grid." /></div>
          ) : (
            <div className="card table-wrapper overflow-x-auto">
              <table className="data-table">
                <thead><tr><th>Date</th><th>Driver</th><th>Truck</th><th>Trip</th><th className="text-right">Allowance</th><th>Entered by</th><th /></tr></thead>
                <tbody>{visible.map(r => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap">{dayName(r.allowance_date)} {fmtDate(r.allowance_date)}</td>
                    <td className="font-medium">{dName[r.driver_id] || '—'}</td>
                    <td>{vName[r.vehicle_id] || '—'}</td>
                    <td className="max-w-[260px] truncate" title={r.trip_ref || ''}>{r.trip_ref || '—'}</td>
                    <td className="text-right font-bold text-slate-800">{kesFull(Number(r.amount))}</td>
                    <td className="text-xs text-slate-500">{r.entered_by || '—'}</td>
                    <td className="whitespace-nowrap">
                      {byProduct && r.trip_id && !String(r.notes || '').startsWith(NOT_RETURNED) && (
                        <button onClick={() => openEmpty(r)} title="Driver did not return the empty container" className="mr-3 rounded border border-slate-300 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Empty not returned</button>
                      )}
                      <button onClick={() => openEdit(r)} className="mr-2 text-slate-400 hover:text-slate-700" aria-label="Edit"><Pencil className="h-4 w-4" /></button>
                      <button onClick={() => remove(r.id)} className="text-slate-400 hover:text-red-600" aria-label="Delete"><Trash2 className="h-4 w-4" /></button>
                    </td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
        </>
      )}

      {emptyFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => setEmptyFor(null)} />
          <div className="relative z-10 w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl space-y-3">
            <div className="flex items-center justify-between"><h3 className="text-base font-bold text-slate-800">Empty container not returned</h3><button onClick={() => setEmptyFor(null)}><X className="h-5 w-5 text-slate-400" /></button></div>
            <p className="text-sm text-slate-600"><b>{dName[emptyFor.driver_id] || 'This driver'}</b> took the container but did not return the empty to the depot. The amount below is deducted from his allowance and paid to the driver who returned it.</p>
            <p className="text-xs text-slate-500">{emptyFor.trip_ref || ''} · allowance {kesFull(Number(emptyFor.amount))}</p>
            <div><label className={labelCls}>Driver who returned the empty *</label>
              <select value={emptyBy} onChange={e => setEmptyBy(e.target.value)} className={inputCls}><option value="">—</option>{drivers.filter(d => d.id !== emptyFor.driver_id).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
            <div><label className={labelCls}>Amount to move (KES)</label><input type="number" min="0" value={emptyAmt} onChange={e => setEmptyAmt(e.target.value)} className={inputCls} /></div>
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setEmptyFor(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">Cancel</button>
              <button onClick={confirmEmpty} disabled={emptyBusy} className="rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" style={{ background: portalColor }}>{emptyBusy ? 'Saving...' : 'Move amount'}</button>
            </div>
          </div>
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <div className="relative z-10 w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl space-y-3 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between"><h3 className="text-base font-bold text-slate-800">{editId ? 'Edit allowance' : 'Add allowance'}</h3><button onClick={() => setOpen(false)}><X className="h-5 w-5 text-slate-400" /></button></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2"><label className={labelCls}>Trip this week (optional, fills driver, truck, date and amount)</label>
                <select value={form.trip_id} onChange={e => pickTrip(e.target.value)} className={inputCls}>
                  <option value="">— Not linked to a recorded trip —</option>
                  {trips.map(t => <option key={t.id} value={t.id}>{tripLabel(t)}{Number(t.mileage_payment) > 0 ? ` · KES ${Number(t.mileage_payment).toLocaleString('en-KE')}` : ''}</option>)}
                </select></div>
              <div><label className={labelCls}>Date *</label><input type="date" value={form.allowance_date} onChange={e => setForm({ ...form, allowance_date: e.target.value })} className={inputCls} /></div>
              <div><label className={labelCls}>Allowance (KES) *</label><input type="number" min="0" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} className={inputCls} /></div>
              <div><label className={labelCls}>Driver *</label><select value={form.driver_id} onChange={e => setForm({ ...form, driver_id: e.target.value })} className={inputCls}><option value="">—</option>{drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
              <div><label className={labelCls}>Truck</label><select value={form.vehicle_id} onChange={e => setForm({ ...form, vehicle_id: e.target.value })} className={inputCls}><option value="">—</option>{vehicles.map(v => <option key={v.id} value={v.id}>{v.plate_number}</option>)}</select></div>
              <div className="col-span-2"><label className={labelCls}>Trip reference</label><input value={form.trip_ref} onChange={e => setForm({ ...form, trip_ref: e.target.value })} placeholder="e.g. Mombasa → Nairobi" className={inputCls} /></div>
              <div className="col-span-2"><label className={labelCls}>Notes</label><input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} className={inputCls} /></div>
            </div>
            <p className="text-xs text-slate-400">Counts in the week of {form.allowance_date ? `${dayShort(weekStartOf(form.allowance_date))} – ${dayShort(addDays(weekStartOf(form.allowance_date), 6))}` : '—'} (Saturday to Friday).</p>
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">Cancel</button>
              <button onClick={save} disabled={saving} className="rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" style={{ background: portalColor }}>{saving ? 'Saving...' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}

      {ratesOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => setRatesOpen(false)} />
          <div className={`relative z-10 w-full ${byProduct ? 'max-w-3xl' : 'max-w-xl'} rounded-2xl bg-white p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto`}>
            <div className="flex items-center justify-between"><h3 className="text-base font-bold text-slate-800">Allowance rates</h3><button onClick={() => setRatesOpen(false)}><X className="h-5 w-5 text-slate-400" /></button></div>
            <p className="text-xs text-slate-500">Set it once. Every trip with a driver gets its allowance automatically. Change a rate any time: new trips use it straight away, and you can choose to recalculate the week on screen.</p>
            <div>
              <label className={labelCls}>{byProduct ? 'Allowance per trip for any other product (KES)' : 'Allowance per trip (KES) *'}</label>
              <input type="number" min="0" value={defaultDraft} onChange={e => setDefaultDraft(e.target.value)} placeholder="e.g. 1500" className={inputCls} />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={labelCls + ' mb-0'}>{isTarmal ? 'Allowance per destination (To is required, Product is optional)' : byProduct ? 'Allowance per product (and route, if needed)' : 'Allowance per route'}</label>
                <button onClick={() => setRouteDraft(d => [...d, { key: String(Date.now() + Math.random()), product: '', from_place: '', to_place: '', amount: '', third: '' }])}
                  className="text-xs font-semibold text-blue-600 hover:underline">{isTarmal ? '+ Add rate' : byProduct ? '+ Add product' : '+ Add route'}</button>
              </div>
              <datalist id="allowance-products">{productSuggestions.map(p => <option key={p} value={p} />)}</datalist>
              {routeDraft.length === 0 && <p className="text-xs text-slate-400">{isTarmal ? 'No rates yet. Add each destination (To) with its allowance. The product is optional.' : byProduct ? 'No product rates yet. Add each product with its allowance.' : 'No route rates yet. Add each route with its allowance.'}</p>}
              {routeDraft.map(r => (
                <div key={r.key} className={`grid ${byProduct ? 'grid-cols-[1.2fr_1fr_1fr_5rem_5rem_auto]' : 'grid-cols-[1fr_1fr_5rem_5rem_auto]'} gap-2 items-center`}>
                  {byProduct && <input list="allowance-products" value={r.product} placeholder={isTarmal ? 'Product (optional)' : 'Product'} className={inputCls}
                    onChange={e => setRouteDraft(d => d.map(x => x.key === r.key ? { ...x, product: e.target.value } : x))} />}
                  <PlaceInput options={placeSuggestions} value={r.from_place} placeholder={byProduct ? "From (optional)" : "From"}
                    onChange={v => setRouteDraft(d => d.map(x => x.key === r.key ? { ...x, from_place: v } : x))} />
                  <PlaceInput options={placeSuggestions} value={r.to_place} placeholder={isTarmal ? 'To *' : byProduct ? "To (optional)" : "To"}
                    onChange={v => setRouteDraft(d => d.map(x => x.key === r.key ? { ...x, to_place: v } : x))} />
                  <input type="number" min="0" value={r.amount} placeholder="KES" className={inputCls}
                    onChange={e => setRouteDraft(d => d.map(x => x.key === r.key ? { ...x, amount: e.target.value } : x))} />
                  <input type="number" min="0" value={r.third} placeholder="3rd trip" title="Allowance for the driver's 3rd trip of the day and after (leave empty to pay the same amount)" className={inputCls}
                    onChange={e => setRouteDraft(d => d.map(x => x.key === r.key ? { ...x, third: e.target.value } : x))} />
                  <button onClick={() => setRouteDraft(d => d.filter(x => x.key !== r.key))} className="text-slate-400 hover:text-red-600" aria-label="Remove route rate"><Trash2 className="h-4 w-4" /></button>
                </div>
              ))}
              <p className="text-[11px] text-slate-400">{byProduct ? 'Product names must match the trip\'s Product. Add From / To only if the same product pays differently on a route. The most specific rate wins, then the amount above. The "3rd trip" box is what the driver gets for his 3rd trip of the day and after; leave it empty to pay the same for every trip. Capital letters do not matter.' : 'Place names must match the trip\'s From / To (capital letters do not matter). The most specific rate wins. The "3rd trip" box is what the driver gets for his 3rd trip of the day and after; leave it empty to pay the same for every trip.'}</p>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setRatesOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">Cancel</button>
              <button onClick={saveRates} disabled={savingRates} className="rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" style={{ background: portalColor }}>{savingRates ? 'Saving...' : 'Save rates'}</button>
            </div>
          </div>
        </div>
      )}

      {isCsl ? (
        <BulkImportModal
          open={isBulkOpen}
          onClose={() => setIsBulkOpen(false)}
          tableName="csl_weekly_totals"
          portalColor={portalColor}
          subAccount={subAccount}
          sampleColumns={CSL_WEEKLY_COLUMNS}
          sampleRow={['2026-11-28', 'DRIVER NAME', '12500']}
          transformRecord={cslTransform}
          insertRecord={cslInsert}
          onSuccess={load}
        />
      ) : (
        <BulkImportModal
          open={isBulkOpen}
          onClose={() => setIsBulkOpen(false)}
          tableName="driver_allowances"
          portalColor={portalColor}
          subAccount={subAccount}
          sampleColumns={ALLOWANCE_COLUMNS}
          sampleRow={[new Date().toISOString().slice(0, 10), '1500', 'DRIVER NAME', 'KDG 123A', 'MICD → CSL', '']}
          transformRecord={rec => {
            const r = resolveNamesToIds(rec, vehicles, drivers);
            // Same checks as the Add Allowance form
            if (!r.driver_id) throw new Error('Driver is required');
            if (!r.allowance_date) throw new Error('Date is required');
            if (!(Number(r.amount) > 0)) throw new Error('Allowance amount is required');
            r.entered_by = who;
            return r;
          }}
          onSuccess={load}
        />
      )}
    </div>
  );
}
