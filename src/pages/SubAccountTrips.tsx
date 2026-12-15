import { useTruckDriverFilter, TruckDriverBar } from '@/components/TruckDriverFilter';
import { usePeriodFilter, PeriodBar } from '@/components/PeriodFilter';
import { useEffect, useState, useCallback, useMemo } from 'react';
import { Route as RouteIcon, Edit, Upload } from 'lucide-react';
import { supabase, getSubAccountFilter, activeSubAccount } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/components/PageHeader';
import { Modal } from '@/components/Modal';
import { LoadingSpinner, EmptyState } from '@/components/Shared';
import { useToast } from '@/components/Toast';
import { SubAccount, MCLArea } from '@/lib/portals';
import { BulkImportModal } from '@/components/BulkImportModal';
import { planTripMerge, applyTripPlan, isValidIsoDay } from '@/lib/mergeImport';
import { CSL_TRIP_COLUMNS, UGANDA_TRIP_COLUMNS, LONG_TRIP_COLUMNS, TARMAL_TRIP_COLUMNS } from '@/lib/importColumns';
import { resolveNamesToIds } from '@/lib/importLookups';
import { UGANDA_DESTINATIONS, daysBetween, prepareUgandaImportRow, ugandaMergeDerive } from '@/lib/ugandaTrips';

// Material source abbreviations used in MCL
const SOURCES: Record<string, string> = {
  M: 'MCL Mines',
  G: 'Gas',
  N: 'Ngamani',
  S: 'Minor St/Pile',
  T: 'TEZZO (Ngamani)',
};

const TRIP_NUMS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];

function parseSources(notes?: string | null): Record<number, string> {
  const out: Record<number, string> = {};
  if (!notes) return out;
  const re = /Trip(\d+)=([A-Za-z])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(notes)) !== null) out[Number(m[1])] = m[2].toUpperCase();
  return out;
}

const tripWeights = (t: any): number[] =>
  TRIP_NUMS.map(n => Number(t[`trip_${n}`]) || 0);

const tripCount = (t: any) => tripWeights(t).filter(w => w > 0).length;

const tonsOf = (t: any) => {
  const sum = tripWeights(t).reduce((a, b) => a + b, 0);
  return sum > 0 ? sum / 1000 : Number(t.net_tallage) || 0;
};

function calculateDays(loaded?: string, delivered?: string): number {
  if (!loaded || !delivered) return 0;
  const start = new Date(loaded).getTime();
  const end = new Date(delivered).getTime();
  const diff = Math.ceil((end - start) / (1000 * 60 * 60 * 24));
  return diff >= 0 ? diff : 0;
}

// Helper to determine the dedicated database table name based on sub-account
function getTableName(subAccount: string): string {
  switch (subAccount) {
    case 'csl': return 'csl_trips';
    case 'pn_mashru': return 'pn_mashru_trips';
    case 'tarmal': return 'tarmal_trips';
    default: return 'mcl_trips';
  }
}

type FormState = {
  trip_date: string;
  vehicle_id: string;
  driver_id: string;
  status: string;
  notes: string;
  weights: Record<number, string>;
  sources: Record<number, string>;
  from_location: string;
  delivery_to: string;
  item: string;
  delivery_no: string;
  invoice_no: string;
  trip_amount: string;
  date_loaded: string;
  date_delivered: string;
  product: string;
  net_weight: string;
  distance_km: string;
  // CSL: local trip or a long-distance Uganda trip
  region: 'local' | 'uganda';
  driver_allowance: string;
  border_costs: string;
  other_trip_costs: string;
  fuel_litres: string;
  fuel_cost: string;
};

const emptyForm = (): FormState => ({
  trip_date: new Date().toISOString().split('T')[0],
  vehicle_id: '',
  driver_id: '',
  status: 'completed',
  notes: '',
  weights: {},
  sources: {},
  from_location: '',
  delivery_to: '',
  item: '',
  delivery_no: '',
  invoice_no: '',
  trip_amount: '',
  date_loaded: new Date().toISOString().split('T')[0],
  date_delivered: new Date().toISOString().split('T')[0],
  product: '',
  net_weight: '',
  distance_km: '',
  region: 'local',
  driver_allowance: '',
  border_costs: '',
  other_trip_costs: '',
  fuel_litres: '',
  fuel_cost: '',
});

export function SubAccountTrips({ mclArea, portalColor }: { mclArea: MCLArea | null; portalColor: string }) {
  const { showToast } = useToast();
  const { profile } = useAuth();
  const subAccount = activeSubAccount(profile?.sub_account, 'master') as SubAccount;
  const isMCL = subAccount === 'mcl';
  const isLongDistance = subAccount === 'tarmal' || subAccount === 'pn_mashru';
  const isCSL = subAccount === 'csl';
  const isTarmal = subAccount === 'tarmal'; // only Tarmal trips record a distance (km)
  const isPN = subAccount === 'pn_mashru'; // only PN Mashru trips carry a price (feeds Reports revenue)
  const tableName = getTableName(subAccount);

  const [loading, setLoading] = useState(true);
  const [trips, setTrips] = useState<any[]>([]);
  const [vehicles, setVehicles] = useState<any[]>([]);
  const tdf = useTruckDriverFilter();
  const tripDates = useMemo(() => trips.map(t => t.trip_date || t.date_loaded), [trips]);
  const period = usePeriodFilter(tripDates);
  const [drivers, setDrivers] = useState<any[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [isUgandaBulkOpen, setIsUgandaBulkOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm());

  const loadData = useCallback(async () => {
    setLoading(true);
    let query = supabase.from(tableName).select('*, vehicle:vehicles(plate_number, make, model), driver:drivers(name)');
    
    // Only apply .order() if it's not mcl to prevent 400 errors
    if (!isMCL) {
      query = query.order('created_at', { ascending: false });
    }

    const [tripRes, vehRes, drvRes] = await Promise.all([
      query,
      supabase.from('vehicles').select('id, plate_number, make, model').order('plate_number'),
      supabase.from('drivers').select('id, name').order('name'),
    ]);
    setTrips(tripRes.data || []);
    setVehicles(vehRes.data || []);
    setDrivers(drvRes.data || []);
    setLoading(false);
  }, [tableName, isMCL]);

  useEffect(() => { loadData(); }, [loadData]);

  const visibleTrips = useMemo(() => {
    const base = isMCL && mclArea ? trips.filter(t => t.mcl_area_id === mclArea) : trips;
    return base.filter(t => tdf.okRow(t.vehicle_id, t.driver_id) && period.okDate(t.trip_date || t.date_loaded));
  }, [trips, isMCL, mclArea, tdf.okRow, period.okDate]);

  const openAdd = () => {
    setForm(emptyForm());
    setEditId(null);
    setModalOpen(true);
  };

  const openEdit = (t: any) => {
    const weights: Record<number, string> = {};
    TRIP_NUMS.forEach(n => {
      const w = Number(t[`trip_${n}`]) || 0;
      if (w > 0) weights[n] = String(w);
    });
    setForm({
      trip_date: t.trip_date || t.date_loaded || new Date().toISOString().split('T')[0],
      vehicle_id: t.vehicle_id || '',
      driver_id: t.driver_id || '',
      status: t.status || 'completed',
      notes: t.notes || '',
      weights,
      sources: parseSources(t.notes),
      from_location: t.departure_point || '',
      delivery_to: t.destination || '',
      item: t.item || t.product || '',
      delivery_no: t.delivery_no || '',
      invoice_no: t.invoice_no || '',
      trip_amount: t.trip_amount != null ? String(t.trip_amount) : '',
      date_loaded: t.date_loaded || t.trip_date || new Date().toISOString().split('T')[0],
      date_delivered: t.date_delivered || t.trip_date || new Date().toISOString().split('T')[0],
      product: t.product || t.item || '',
      net_weight: t.net_tallage ? String(t.net_tallage) : '',
      distance_km: t.distance_km != null ? String(t.distance_km) : '',
      region: t.region === 'uganda' ? 'uganda' : 'local',
      driver_allowance: t.driver_allowance != null ? String(t.driver_allowance) : '',
      border_costs: t.border_costs != null ? String(t.border_costs) : '',
      other_trip_costs: t.other_trip_costs != null ? String(t.other_trip_costs) : '',
      fuel_litres: t.fuel_litres != null ? String(t.fuel_litres) : '',
      fuel_cost: t.fuel_cost != null ? String(t.fuel_cost) : '',
    });
    // a Uganda trip that is still on the road has no delivered date
    if (t.region === 'uganda' && !t.date_delivered) setForm(f => ({ ...f, date_delivered: '' }));
    setEditId(t.id);
    setModalOpen(true);
  };

  const formWeights = TRIP_NUMS.map(n => Number(form.weights[n]) || 0);
  const formTrips = formWeights.filter(w => w > 0).length;
  const formTons = formWeights.reduce((a, b) => a + b, 0) / 1000;

  const save = async () => {
    setSaving(true);
    let payload: any = {
      vehicle_id: form.vehicle_id || null,
      driver_id: form.driver_id || null,
      status: form.status,
    };

    // Distance (km) is optional. Blank on a new trip is simply not sent; blank on an edit clears a km that was saved before.
    if (isTarmal) {
      const hadKm = editId ? trips.find(x => x.id === editId)?.distance_km != null : false;
      if (form.distance_km !== '') payload.distance_km = Number(form.distance_km) || 0;
      else if (hadKm) payload.distance_km = null;
    }

    if (isCSL) {
      payload.trip_date = form.trip_date;
      payload.departure_point = form.from_location;
      payload.destination = form.delivery_to;
      payload.product = form.product;
      payload.delivery_no = form.delivery_no;
      payload.net_tallage = Number(form.net_weight) || 0;
      payload.region = form.region;
      const money = (v: string) => (v !== '' ? Number(v) || 0 : null);
      if (form.region === 'uganda') {
        if (!form.vehicle_id) { setSaving(false); return showToast('Select the truck for this Uganda trip', 'error'); }
        if (!form.delivery_to.trim()) { setSaving(false); return showToast('Select the destination (Moroto, Tororo ...)', 'error'); }
        if (!form.date_loaded) { setSaving(false); return showToast('Enter the date loaded', 'error'); }
        if (form.date_delivered && form.date_delivered < form.date_loaded) { setSaving(false); return showToast('Date delivered cannot be before date loaded', 'error'); }
        payload.trip_date = form.date_loaded; // reports and filters use the loaded date
        payload.date_loaded = form.date_loaded;
        payload.date_delivered = form.date_delivered || null;
        payload.days_taken = form.date_delivered ? daysBetween(form.date_loaded, form.date_delivered) : null;
        payload.status = form.date_delivered ? 'completed' : 'in_transit';
        payload.driver_allowance = money(form.driver_allowance);
        payload.border_costs = money(form.border_costs);
        payload.other_trip_costs = money(form.other_trip_costs);
        payload.fuel_litres = money(form.fuel_litres);
        payload.fuel_cost = money(form.fuel_cost);
      } else {
        // switching a trip back to local clears the Uganda-only fields
        payload.date_loaded = null; payload.date_delivered = null; payload.days_taken = null;
        payload.driver_allowance = null; payload.border_costs = null; payload.other_trip_costs = null; payload.fuel_litres = null; payload.fuel_cost = null;
      }
    } else if (isLongDistance) {
      payload.departure_point = form.from_location;
      payload.destination = form.delivery_to;
      payload.item = form.item;
      payload.delivery_no = form.delivery_no;
      payload.invoice_no = form.invoice_no;
      if (isPN) payload.trip_amount = form.trip_amount !== '' ? Number(form.trip_amount) : null;
      payload.date_loaded = form.date_loaded;
      payload.date_delivered = form.date_delivered;
      payload.days_taken = calculateDays(form.date_loaded, form.date_delivered);
    } else {
      payload.trip_date = form.trip_date;
      payload.net_tallage = Number(formTons.toFixed(2));
      TRIP_NUMS.forEach(n => { payload[`trip_${n}`] = Number(form.weights[n]) || 0; });
      
      const sourceEntries = Object.entries(form.sources)
        .filter(([_, v]) => v)
        .map(([k, v]) => `Trip${k}=${v}`)
        .join('; ');
      payload.notes = sourceEntries ? `${sourceEntries}; ${form.notes}` : form.notes;

      if (isMCL && mclArea) payload.mcl_area_id = mclArea;
    }

    const { error } = editId
      ? await supabase.from(tableName).update(payload).eq('id', editId)
      : await supabase.from(tableName).insert([payload]);

    if (error) showToast('Failed to save: ' + error.message, 'error');
    else showToast(editId ? 'Trip record updated' : 'Trip record created', 'success');

    setSaving(false);
    if (!error) setModalOpen(false);
    loadData();
  };

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <PageHeader
          title={
            isMCL ? 'MCL Daily Trip Logs' :
            subAccount === 'pn_mashru' ? 'P.N. Mashru Delivery Trips' :
            isLongDistance ? 'Long Distance Trips' : 'Trips'
          }
          subtitle="Manage trip records and dispatch"
          icon={<RouteIcon className="h-6 w-6" />}
          iconColor={portalColor}
          onAdd={openAdd}
          addLabel="Add Trip"
        />
        <button
          onClick={() => setIsBulkOpen(true)}
          className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg shadow-sm hover:bg-slate-50 transition-colors"
        >
          <Upload className="h-4 w-4 text-slate-500" />
          Bulk Import
        </button>
        {isCSL && (
          <button
            onClick={() => setIsUgandaBulkOpen(true)}
            className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white rounded-lg shadow-sm hover:opacity-90 transition-opacity"
            style={{ background: portalColor }}
          >
            <Upload className="h-4 w-4" />
            Import Uganda Trips
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <TruckDriverBar f={tdf} />
        <PeriodBar f={period} />
      </div>

      {loading ? (
        <LoadingSpinner message="Loading trip logs..." />
      ) : visibleTrips.length === 0 ? (
        <div className="card">
          <EmptyState icon={<RouteIcon className="h-8 w-8" />} title="No trip records found" message={period.active || tdf.active ? `No trips match the current filters (${period.periodLabel}).` : "Import your spreadsheet or add a new record."} />
        </div>
      ) : isCSL ? (
        <div className="card table-wrapper overflow-x-auto">
          <table className="data-table text-xs">
            <thead>
              <tr>
                <th>Date</th>
                <th>Truck</th>
                <th>Name (Driver)</th>
                <th>Product</th>
                <th>Delivery No.</th>
                <th>Region</th>
                <th>From</th>
                <th>To</th>
                <th>Weight (T)</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visibleTrips.map(t => (
                <tr key={t.id}>
                  <td className="font-medium text-slate-700">{t.trip_date || '—'}</td>
                  <td className="font-bold text-slate-800">{t.vehicle?.plate_number || '—'}</td>
                  <td className="font-semibold text-slate-800">{t.driver?.name || '—'}</td>
                  <td className="text-slate-700 font-medium">{t.product || '—'}</td>
                  <td className="text-slate-600 font-mono">{t.delivery_no || '—'}</td>
                  <td>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${t.region === 'uganda' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>
                      {t.region === 'uganda' ? 'Uganda' : 'Local'}
                    </span>
                  </td>
                  <td className="text-slate-600">{t.departure_point || '—'}</td>
                  <td className="text-slate-600">{t.destination || '—'}</td>
                  <td className="font-semibold text-emerald-700">{Number(t.net_tallage || 0).toFixed(2)} T</td>
                  <td>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${t.status === 'in_transit' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'}`}>
                      {t.status === 'in_transit' ? 'In transit' : (t.status || 'completed')}
                    </span>
                  </td>
                  <td>
                    <button onClick={() => openEdit(t)} className="rounded-lg p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-600 transition-colors">
                      <Edit className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : isLongDistance ? (
        <div className="card table-wrapper overflow-x-auto">
          <table className="data-table text-xs">
            <thead>
              <tr>
                <th>Driver</th>
                <th>Truck</th>
                <th>From</th>
                <th>Delivery To</th>
                <th>Item</th>
                <th>Delivery No.</th>
                <th>Invoice No.</th>
                {isPN && <th className="text-right">Amount (KES)</th>}
                <th>Date Loaded</th>
                <th>Date Delivered</th>
                <th>Days Taken</th>
                {isTarmal && <th className="text-right">Distance (km)</th>}
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visibleTrips.map(t => (
                <tr key={t.id}>
                  <td className="font-semibold text-slate-800">{t.driver?.name || '—'}</td>
                  <td className="font-bold text-slate-800">{t.vehicle?.plate_number || '—'}</td>
                  <td className="text-slate-600">{t.departure_point || '—'}</td>
                  <td className="text-slate-600">{t.destination || '—'}</td>
                  <td className="text-slate-700">{t.item || '—'}</td>
                  <td className="text-slate-600 font-mono">{t.delivery_no || '—'}</td>
                  <td className="text-slate-600 font-mono">{t.invoice_no || '—'}</td>
                  {isPN && <td className="text-right font-semibold text-slate-800">{t.trip_amount != null ? Number(t.trip_amount).toLocaleString() : '—'}</td>}
                  <td className="text-slate-600">{t.date_loaded || '—'}</td>
                  <td className="text-slate-600">{t.date_delivered || '—'}</td>
                  <td className="font-bold text-blue-700">{t.days_taken ?? calculateDays(t.date_loaded, t.date_delivered)} days</td>
                  {isTarmal && <td className="text-right font-semibold text-blue-700">{t.distance_km != null && Number(t.distance_km) > 0 ? Number(t.distance_km).toLocaleString() : '—'}</td>}
                  <td>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase bg-emerald-100 text-emerald-700">
                      {t.status || 'completed'}
                    </span>
                  </td>
                  <td>
                    <button onClick={() => openEdit(t)} className="rounded-lg p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-600 transition-colors">
                      <Edit className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card table-wrapper overflow-x-auto">
          <table className="data-table text-xs">
            <thead>
              <tr>
                <th>Date</th>
                <th>Truck</th>
                <th>Driver</th>
                <th>Trips</th>
                <th>Tons</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visibleTrips.map(t => (
                <tr key={t.id}>
                  <td className="font-medium text-slate-700">{t.trip_date}</td>
                  <td className="font-bold text-slate-800">{t.vehicle?.plate_number || '—'}</td>
                  <td className="text-slate-600">{t.driver?.name || '—'}</td>
                  <td className="font-semibold text-blue-700">{tripCount(t)}</td>
                  <td className="font-semibold text-emerald-700">{tonsOf(t).toFixed(2)} T</td>
                  <td>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase bg-emerald-100 text-emerald-700">
                      {t.status || 'completed'}
                    </span>
                  </td>
                  <td>
                    <button onClick={() => openEdit(t)} className="rounded-lg p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-600 transition-colors">
                      <Edit className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* MODAL */}
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editId ? 'Edit Trip Record' : 'Add Trip Record'} size="xl">
        <div className="space-y-6 max-h-[75vh] overflow-y-auto p-1">
          {isCSL ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="label">Trip type *</label>
                <div className="flex gap-2">
                  {(['local', 'uganda'] as const).map(r => (
                    <button key={r} type="button"
                      onClick={() => setForm(f => ({ ...f, region: r, date_delivered: r === 'uganda' && f.region !== 'uganda' ? '' : f.date_delivered }))}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold border transition-colors ${form.region === r ? 'text-white border-transparent' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'}`}
                      style={form.region === r ? { background: portalColor } : undefined}>
                      {r === 'local' ? 'Local trip' : 'Uganda trip'}
                    </button>
                  ))}
                </div>
              </div>
              {form.region === 'uganda' ? (
                <>
                  <div>
                    <label className="label">Date loaded *</label>
                    <input type="date" className="input" value={form.date_loaded} onChange={e => setForm({ ...form, date_loaded: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Date delivered</label>
                    <input type="date" className="input" value={form.date_delivered} onChange={e => setForm({ ...form, date_delivered: e.target.value })} />
                    <p className="mt-1 text-[11px] text-slate-500">Leave blank while the truck is still on the road.</p>
                  </div>
                </>
              ) : (
                <div>
                  <label className="label">Date *</label>
                  <input type="date" className="input" value={form.trip_date} onChange={e => setForm({ ...form, trip_date: e.target.value })} />
                </div>
              )}
              <div>
                <label className="label">Truck *</label>
                <select className="input" value={form.vehicle_id} onChange={e => setForm({ ...form, vehicle_id: e.target.value })}>
                  <option value="">Select Truck</option>
                  {vehicles.map(v => <option key={v.id} value={v.id}>{v.plate_number}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Driver Name</label>
                <select className="input" value={form.driver_id} onChange={e => setForm({ ...form, driver_id: e.target.value })}>
                  <option value="">Select Driver</option>
                  {drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Product</label>
                <input type="text" className="input" placeholder="Product name" value={form.product} onChange={e => setForm({ ...form, product: e.target.value })} />
              </div>
              <div>
                <label className="label">Delivery No.</label>
                <input type="text" className="input" placeholder="Delivery Note No." value={form.delivery_no} onChange={e => setForm({ ...form, delivery_no: e.target.value })} />
              </div>
              <div>
                <label className="label">From (Origin)</label>
                <input type="text" className="input" placeholder="Origin" value={form.from_location} onChange={e => setForm({ ...form, from_location: e.target.value })} />
              </div>
              <div>
                <label className="label">To (Destination){form.region === 'uganda' ? ' *' : ''}</label>
                {form.region === 'uganda' ? (
                  <select className="input" value={form.delivery_to} onChange={e => setForm({ ...form, delivery_to: e.target.value })}>
                    <option value="">Select destination</option>
                    {[...UGANDA_DESTINATIONS, ...(form.delivery_to && !UGANDA_DESTINATIONS.includes(form.delivery_to) ? [form.delivery_to] : [])].map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                ) : (
                  <input type="text" className="input" placeholder="Destination" value={form.delivery_to} onChange={e => setForm({ ...form, delivery_to: e.target.value })} />
                )}
              </div>
              <div>
                <label className="label">Weight (Tons)</label>
                <input type="number" step="0.01" className="input" placeholder="Weight in Tons" value={form.net_weight} onChange={e => setForm({ ...form, net_weight: e.target.value })} />
              </div>
              {form.region === 'uganda' && (
                <>
                  <div className="sm:col-span-2 rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-600">
                    Revenue for Uganda trips is entered by Sales &amp; Reports on the Revenue tab (Revenue for: Uganda trips, per truck and month), not here.
                  </div>
                  <div>
                    <label className="label">Driver allowance (KES)</label>
                    <input type="number" min="0" step="0.01" className="input" placeholder="Allowance for this driver" value={form.driver_allowance} onChange={e => setForm({ ...form, driver_allowance: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Border / transit costs (KES)</label>
                    <input type="number" min="0" step="0.01" className="input" placeholder="Border fees" value={form.border_costs} onChange={e => setForm({ ...form, border_costs: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Other trip costs (KES)</label>
                    <input type="number" min="0" step="0.01" className="input" placeholder="Tolls, loading, etc." value={form.other_trip_costs} onChange={e => setForm({ ...form, other_trip_costs: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Fuel used on the trip (litres)</label>
                    <input type="number" min="0" step="0.01" className="input" placeholder="Total litres, add when the truck is back" value={form.fuel_litres} onChange={e => setForm({ ...form, fuel_litres: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Fuel cost for the trip (KES)</label>
                    <input type="number" min="0" step="0.01" className="input" placeholder="Total fuel cost" value={form.fuel_cost} onChange={e => setForm({ ...form, fuel_cost: e.target.value })} />
                  </div>
                  <div className="sm:col-span-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
                    Enter the trip's fuel here, once. Do not also enter it on the Fuel page, or it will be counted twice.
                  </div>
                </>
              )}
            </div>
          ) : isLongDistance ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Driver *</label>
                <select className="input" value={form.driver_id} onChange={e => setForm({ ...form, driver_id: e.target.value })}>
                  <option value="">Select Driver</option>
                  {drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Truck *</label>
                <select className="input" value={form.vehicle_id} onChange={e => setForm({ ...form, vehicle_id: e.target.value })}>
                  <option value="">Select Truck</option>
                  {vehicles.map(v => <option key={v.id} value={v.id}>{v.plate_number}</option>)}
                </select>
              </div>
              <div>
                <label className="label">From (Origin)</label>
                <input type="text" className="input" value={form.from_location} onChange={e => setForm({ ...form, from_location: e.target.value })} />
              </div>
              <div>
                <label className="label">Delivery To</label>
                <input type="text" className="input" value={form.delivery_to} onChange={e => setForm({ ...form, delivery_to: e.target.value })} />
              </div>
              <div>
                <label className="label">Item / Cargo</label>
                <input type="text" className="input" value={form.item} onChange={e => setForm({ ...form, item: e.target.value })} />
              </div>
              <div>
                <label className="label">Delivery No.</label>
                <input type="text" className="input" value={form.delivery_no} onChange={e => setForm({ ...form, delivery_no: e.target.value })} />
              </div>
              <div>
                <label className="label">Invoice No.</label>
                <input type="text" className="input" value={form.invoice_no} onChange={e => setForm({ ...form, invoice_no: e.target.value })} />
              </div>
              {isTarmal && (
              <div>
                <label className="label">Distance (km)</label>
                <input type="number" min="0" step="0.1" className="input" placeholder="Optional" value={form.distance_km} onChange={e => setForm({ ...form, distance_km: e.target.value })} />
              </div>
              )}
              {isPN && (
              <div>
                <label className="label">Trip Amount (KES)</label>
                <input type="number" min="0" step="0.01" className="input" placeholder="Price for this trip" value={form.trip_amount} onChange={e => setForm({ ...form, trip_amount: e.target.value })} />
              </div>
              )}
              <div>
                <label className="label">Date Loaded</label>
                <input type="date" className="input" value={form.date_loaded} onChange={e => setForm({ ...form, date_loaded: e.target.value })} />
              </div>
              <div>
                <label className="label">Date Delivered</label>
                <input type="date" className="input" value={form.date_delivered} onChange={e => setForm({ ...form, date_delivered: e.target.value })} />
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="label">Date *</label>
                  <input type="date" className="input" value={form.trip_date} onChange={e => setForm({ ...form, trip_date: e.target.value })} />
                </div>
                <div>
                  <label className="label">Truck *</label>
                  <select className="input" value={form.vehicle_id} onChange={e => setForm({ ...form, vehicle_id: e.target.value })}>
                    <option value="">Select Truck</option>
                    {vehicles.map(v => <option key={v.id} value={v.id}>{v.plate_number}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">Driver</label>
                  <select className="input" value={form.driver_id} onChange={e => setForm({ ...form, driver_id: e.target.value })}>
                    <option value="">Select Driver</option>
                    {drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">Trip Weights (KG) & Sources</h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                  {TRIP_NUMS.map(n => (
                    <div key={n} className="space-y-1">
                      <div className="flex justify-between items-center">
                        <label className="text-[11px] font-bold text-slate-700">Trip {n}</label>
                        <select
                          className="text-[10px] py-0.5 px-1 border border-slate-300 rounded bg-white text-slate-700"
                          value={form.sources[n] || 'M'}
                          onChange={e => setForm({
                            ...form,
                            sources: { ...form.sources, [n]: e.target.value }
                          })}
                        >
                          {Object.keys(SOURCES).map(code => (
                            <option key={code} value={code} title={SOURCES[code]}>{code}</option>
                          ))}
                        </select>
                      </div>
                      <input
                        type="number"
                        placeholder="KG"
                        className="input text-xs py-1"
                        value={form.weights[n] || ''}
                        onChange={e => setForm({
                          ...form,
                          weights: { ...form.weights, [n]: e.target.value }
                        })}
                      />
                    </div>
                  ))}
                </div>
                <div className="flex justify-between items-center mt-2 px-1 text-xs font-semibold text-slate-700">
                  <span>Total Trips: {formTrips}</span>
                  <span className="text-emerald-700">Total Weight: {formTons.toFixed(2)} Tons</span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2 border-t pt-3">
          <button onClick={() => setModalOpen(false)} className="btn-secondary">Cancel</button>
          <button onClick={save} disabled={saving} className="btn-primary" style={{ background: portalColor }}>
            {saving ? 'Saving...' : 'Save Record'}
          </button>
        </div>
      </Modal>

      <BulkImportModal
        open={isBulkOpen}
        onClose={() => setIsBulkOpen(false)}
        tableName={tableName}
        portalColor={portalColor}
        subAccount={subAccount}
        sampleColumns={
          isCSL
            ? CSL_TRIP_COLUMNS
            : isLongDistance
            ? (isPN ? LONG_TRIP_COLUMNS : TARMAL_TRIP_COLUMNS)
            : ['trip_date', 'departure_point', 'trip_1', 'trip_2', 'trip_3', 'net_tallage']
        }
        transformRecord={rec => {
          const r = resolveNamesToIds(rec, vehicles, drivers);
          if (isCSL) {
            if (r.trip_date != null && !isValidIsoDay(String(r.trip_date).slice(0, 10))) {
              throw new Error(`trip_date "${r.trip_date}" is not a valid date (use yyyy-mm-dd, e.g. 2026-11-25)`);
            }
            // Same values the Add Trip form saves for blank fields
            for (const k of ['product', 'delivery_no', 'departure_point', 'destination']) if (r[k] == null) r[k] = '';
            r.net_tallage = Number(r.net_tallage) || 0;
            r.status = r.status || 'completed';
          }
          if ('distance_km' in r) {
            const km = String(r.distance_km ?? '').replace(/,/g, '').trim();
            if (km === '') delete r.distance_km; else r.distance_km = Number(km) || 0;
          }
          if (isPN && 'trip_amount' in r) r.trip_amount = String(r.trip_amount ?? '').trim() === '' ? null : Number(String(r.trip_amount).replace(/,/g, '')) || 0;
          return r;
        }}
        // CSL: preview first. A row for a trip that is already saved only fills in what is blank there.
        planRecord={isCSL ? (rec, earlier) => planTripMerge(tableName, rec, earlier) : undefined}
        applyPlan={isCSL ? plan => applyTripPlan(tableName, plan) : undefined}
        labelRecord={rec => {
          const plate = vehicles.find(v => v.id === rec.vehicle_id)?.plate_number || 'No truck';
          return [plate, rec.trip_date, rec.delivery_no].filter(Boolean).join(' · ');
        }}
        onSuccess={loadData}
      />

      {isCSL && (
        <BulkImportModal
          open={isUgandaBulkOpen}
          onClose={() => setIsUgandaBulkOpen(false)}
          tableName={tableName}
          title="Import Uganda Trips"
          templateFileName="csl_uganda_trips_template"
          portalColor={portalColor}
          subAccount={subAccount}
          sampleColumns={UGANDA_TRIP_COLUMNS}
          sampleRow={['2026-12-01', '2026-12-06', vehicles[0]?.plate_number || 'KXX 000X', drivers[0]?.name || 'Driver Name', 'Beams', '83202/335', 'Mombasa Cement Ltd (MICD)', 'Tororo', '27.5', '6000', '4000', '500', '850', '165000']}
          transformRecord={rec => prepareUgandaImportRow(resolveNamesToIds(rec, vehicles, drivers))}
          // A row for a trip that is already saved (same truck, date loaded and delivery no.) turns it into a Uganda trip and fills in what is blank
          planRecord={(rec, earlier) => planTripMerge(tableName, rec, earlier, { override: ['region'], derive: ugandaMergeDerive })}
          applyPlan={plan => applyTripPlan(tableName, plan)}
          labelRecord={rec => {
            const plate = vehicles.find(v => v.id === rec.vehicle_id)?.plate_number || 'No truck';
            return [plate, rec.trip_date, rec.destination, rec.delivery_no].filter(Boolean).join(' · ');
          }}
          onSuccess={loadData}
        />
      )}
    </div>
  );
}
