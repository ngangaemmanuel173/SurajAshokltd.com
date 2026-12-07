import { useCallback, useEffect, useMemo, useState } from 'react';
import { Fuel as FuelIcon, ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/components/Toast';

/**
 * Small, optional "Refuel after trip" area on the Tarmal fuel page.
 * Trucks are only refuelled after some trips, so nothing here is required: the Daily Entry
 * works without it, and a truck only gets a row when it was actually refuelled.
 * Stored in its own table, so the Month Sheet, Entries and Cost Reports are not affected.
 */

interface Refuel { id: string; vehicle_id: string | null; refuel_date: string; litres: number; notes: string | null }

const pad = (n: number) => String(n).padStart(2, '0');
const daysInMonth = (ym: string) => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });

export function TripRefuel({ date, vehicles, subAccount, portalColor }: {
  date: string; vehicles: { id: string; plate_number: string }[]; subAccount: string; portalColor: string;
}) {
  const { showToast } = useToast();
  const month = date.slice(0, 7);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Refuel[]>([]);
  const [vehicleId, setVehicleId] = useState('');
  const [litres, setLitres] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('sub_account_trip_refuels')
      .select('id, vehicle_id, refuel_date, litres, notes')
      .gte('refuel_date', `${month}-01`).lte('refuel_date', `${month}-${pad(daysInMonth(month))}`)
      .order('created_at');
    if (error) { showToast('Could not load trip refuels: ' + error.message, 'error'); return; }
    setRows((data as Refuel[]) || []);
  }, [month, showToast]);

  useEffect(() => { load(); }, [load]);

  const dayRows = useMemo(() => rows.filter(r => r.refuel_date === date), [rows, date]);
  const dayTotal = dayRows.reduce((s, r) => s + Number(r.litres), 0);
  const monthTotal = rows.reduce((s, r) => s + Number(r.litres), 0);
  const plate = (id: string | null) => vehicles.find(v => v.id === id)?.plate_number ?? '—';

  const add = async () => {
    if (!vehicleId) { showToast('Choose the truck that was refuelled', 'error'); return; }
    if (!(Number(litres) > 0)) { showToast('Litres must be a number above 0', 'error'); return; }
    setSaving(true);
    const { error } = await supabase.from('sub_account_trip_refuels').insert({
      sub_account: subAccount, vehicle_id: vehicleId, refuel_date: date,
      litres: Number(litres), notes: note.trim() || null,
    });
    setSaving(false);
    if (error) { showToast('Failed to save: ' + error.message, 'error'); return; }
    showToast('Refuel saved', 'success');
    setVehicleId(''); setLitres(''); setNote('');
    load();
  };

  const remove = async (r: Refuel) => {
    if (!window.confirm(`Delete ${fmt(Number(r.litres))} L for ${plate(r.vehicle_id)} on ${r.refuel_date}?`)) return;
    const { error } = await supabase.from('sub_account_trip_refuels').delete().eq('id', r.id);
    if (error) showToast('Failed to delete: ' + error.message, 'error');
    else { showToast('Refuel deleted', 'success'); load(); }
  };

  return (
    <div className="card p-4">
      <button type="button" className="w-full flex items-center gap-3 text-left" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span className="flex h-8 w-8 items-center justify-center rounded-lg text-white" style={{ background: portalColor }}>
          <FuelIcon className="h-4 w-4" />
        </span>
        <span className="flex-1">
          <span className="block text-sm font-bold text-slate-800">
            Refuel after trip <span className="ml-1 text-xs font-medium text-slate-400">optional</span>
          </span>
          <span className="block text-xs text-slate-500">
            Fuel put in when a truck comes back from a trip. Only add the trucks that were refuelled.
          </span>
        </span>
        <span className="text-right text-xs text-slate-500">
          {dayRows.length > 0 && <span className="block font-semibold text-slate-700">{dayRows.length} today · {fmt(dayTotal)} L</span>}
          {monthTotal > 0 && <span className="block">Month: {fmt(monthTotal)} L</span>}
        </span>
        {open ? <ChevronUp className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}
      </button>

      {open && (
        <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="label">Truck</label>
              <select className="input w-44" value={vehicleId} onChange={e => setVehicleId(e.target.value)}>
                <option value="">Select truck</option>
                {vehicles.map(v => <option key={v.id} value={v.id}>{v.plate_number}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Litres</label>
              <input type="number" min="0" step="0.1" className="input w-32" value={litres}
                onChange={e => setLitres(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} />
            </div>
            <div className="flex-1 min-w-[10rem]">
              <label className="label">Note (optional)</label>
              <input className="input" placeholder="e.g. back from Mombasa" value={note}
                onChange={e => setNote(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} />
            </div>
            <button className="btn-primary flex items-center gap-1.5" disabled={saving} onClick={add}>
              <Plus className="h-4 w-4" /> {saving ? 'Saving...' : 'Add'}
            </button>
          </div>

          {dayRows.length === 0 ? (
            <p className="text-sm text-slate-400">No trip refuels recorded for {date}.</p>
          ) : (
            <div className="table-wrapper overflow-x-auto">
              <table className="data-table">
                <thead><tr><th>Truck</th><th>Litres</th><th>Note</th><th></th></tr></thead>
                <tbody>
                  {dayRows.map(r => (
                    <tr key={r.id}>
                      <td className="font-semibold text-slate-800 whitespace-nowrap">{plate(r.vehicle_id)}</td>
                      <td>{fmt(Number(r.litres))}</td>
                      <td className="text-slate-500">{r.notes || ''}</td>
                      <td><button className="text-slate-400 hover:text-red-600" aria-label="Delete refuel" onClick={() => remove(r)}><Trash2 className="h-4 w-4" /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
