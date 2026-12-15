/**
 * Uganda trips (CSL): pure calculation helpers used by the Uganda Trips Report.
 * No database access here, so everything can be tested on its own.
 *
 * Money rules
 *  - Revenue          = NOT on the trip. Sales & Reports type one figure per truck per month on the Revenue tab
 *                       (truck_revenue, already incl. tax). The report shows it per truck only.
 *  - Fuel             = CSL fuel is recorded once a day per truck (no trip link), so a fuel entry is
 *                       counted against the Uganda trip of that truck whose date_loaded..date_delivered
 *                       window contains the refuel date. A trip with no delivered date is counted up to today.
 *                       If two trips of one truck contain the date (hand-over day), the later trip gets it.
 *  - Truck profit     = truck revenue (Revenue tab) - fuel - driver allowance - border costs - other trip costs
 *                       (monthly truck costs such as spares, tyres, salaries and insurance are NOT included)
 */

export const UGANDA_DESTINATIONS = ['Moroto', 'Tororo'];

export interface UgandaFuelRow { vehicle_id: string | null; refuel_date: string; actual_litres: number | null; total_cost: number | null }

export interface UgandaTripRow {
  id: string;
  loaded: string;
  delivered: string | null;
  inTransit: boolean;
  days: number;
  truckId: string;
  truck: string;
  driverId: string;
  driver: string;
  destination: string;
  product: string;
  deliveryNo: string;
  tons: number;
  fuelLitres: number;
  fuelCost: number;
  allowance: number;
  border: number;
  other: number;
  totalCost: number;
}

const num = (v: any): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const dayMs = 86400000;
const dayNumber = (iso: string): number => Math.floor(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / dayMs);

export function daysBetween(from: string | null | undefined, to: string | null | undefined): number {
  if (!from || !to) return 0;
  const d = dayNumber(to) - dayNumber(from);
  return d > 0 ? d : 0;
}

/** Map of trip id -> fuel taken during that trip. */
export function allocateFuel(trips: any[], fuel: UgandaFuelRow[], todayIso: string): Map<string, { litres: number; cost: number }> {
  const out = new Map<string, { litres: number; cost: number }>();
  const byTruck = new Map<string, any[]>();
  for (const t of trips) {
    if (!t.vehicle_id) continue;
    const loaded = (t.date_loaded || t.trip_date || '').slice(0, 10);
    if (!loaded) continue;
    const list = byTruck.get(t.vehicle_id) || [];
    list.push({ id: t.id, loaded, end: (t.date_delivered || todayIso).slice(0, 10) });
    byTruck.set(t.vehicle_id, list);
  }
  for (const f of fuel) {
    if (!f.vehicle_id || !f.refuel_date) continue;
    const date = f.refuel_date.slice(0, 10);
    const windows = (byTruck.get(f.vehicle_id) || []).filter(w => date >= w.loaded && date <= w.end);
    if (!windows.length) continue;
    windows.sort((a, b) => (a.loaded < b.loaded ? 1 : a.loaded > b.loaded ? -1 : 0)); // latest start first
    const w = windows[0];
    const cur = out.get(w.id) || { litres: 0, cost: 0 };
    cur.litres += num(f.actual_litres);
    cur.cost += num(f.total_cost);
    out.set(w.id, cur);
  }
  return out;
}

export function buildTripRows(trips: any[], fuel: UgandaFuelRow[], todayIso: string): UgandaTripRow[] {
  const fuelByTrip = allocateFuel(trips, fuel, todayIso);
  return trips.map(t => {
    const loaded = String(t.date_loaded || t.trip_date || '').slice(0, 10);
    const delivered = t.date_delivered ? String(t.date_delivered).slice(0, 10) : null;
    const tons = num(t.net_tallage);
    const f = fuelByTrip.get(t.id) || { litres: 0, cost: 0 };
    const allowance = num(t.driver_allowance);
    const border = num(t.border_costs);
    const other = num(t.other_trip_costs);
    const totalCost = f.cost + allowance + border + other;
    return {
      id: t.id,
      loaded,
      delivered,
      inTransit: !delivered,
      days: daysBetween(loaded, delivered || todayIso),
      truckId: t.vehicle_id || '',
      truck: t.vehicle?.plate_number || '—',
      driverId: t.driver_id || '',
      driver: t.driver?.name || '—',
      destination: (t.destination || '—').trim() || '—',
      product: t.product || '',
      deliveryNo: t.delivery_no || '',
      tons,
      fuelLitres: f.litres,
      fuelCost: f.cost,
      allowance,
      border,
      other,
      totalCost,
    };
  }).sort((a, b) => (a.loaded < b.loaded ? 1 : a.loaded > b.loaded ? -1 : 0));
}

export interface UgandaSummary {
  key: string;
  trips: number;
  inTransit: number;
  tons: number;
  /** days on the road, delivered trips only (trips still on the road are not averaged in) */
  deliveredTrips: number;
  deliveredDays: number;
  fuelLitres: number;
  fuelCost: number;
  allowance: number;
  border: number;
  other: number;
  totalCost: number;
}

const emptySummary = (key: string): UgandaSummary => ({ key, trips: 0, inTransit: 0, tons: 0, deliveredTrips: 0, deliveredDays: 0, fuelLitres: 0, fuelCost: 0, allowance: 0, border: 0, other: 0, totalCost: 0 });

export const avgDays = (s: UgandaSummary): number => (s.deliveredTrips ? s.deliveredDays / s.deliveredTrips : 0);

export function summarise(rows: UgandaTripRow[], keyOf: (r: UgandaTripRow) => string): UgandaSummary[] {
  const map = new Map<string, UgandaSummary>();
  for (const r of rows) {
    const key = keyOf(r);
    const s = map.get(key) || emptySummary(key);
    s.trips += 1;
    if (r.inTransit) s.inTransit += 1;
    else { s.deliveredTrips += 1; s.deliveredDays += r.days; }
    s.tons += r.tons;
    s.fuelLitres += r.fuelLitres; s.fuelCost += r.fuelCost;
    s.allowance += r.allowance; s.border += r.border; s.other += r.other;
    s.totalCost += r.totalCost;
    map.set(key, s);
  }
  return [...map.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

export function grandTotal(rows: UgandaTripRow[]): UgandaSummary {
  return summarise(rows, () => 'TOTAL')[0] || emptySummary('TOTAL');
}


/* ------------------------------------------------------------------ */
/* Bulk import (Uganda trips)                                          */
/* ------------------------------------------------------------------ */

const isIsoDay = (iso: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};

const isBlank = (v: unknown) => v === undefined || v === null || String(v).trim() === '';

/** A money / number cell: blank -> null, "6,000" -> 6000, text that is not a number -> an error naming the column. */
function numberCell(v: unknown, name: string): number | null {
  if (isBlank(v)) return null;
  const n = Number(String(v).replace(/,/g, '').trim());
  if (!Number.isFinite(n)) throw new Error(`${name} "${v}" is not a number`);
  return n;
}

/**
 * Cleans one imported row (after truck_plate / driver_name were turned into vehicle_id / driver_id)
 * into the values a Uganda trip is saved with. Throws an Error naming the problem, which the import
 * window shows against that row.
 */
export function prepareUgandaImportRow(rec: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...rec };

  const day = (v: unknown, name: string, required: boolean): string | null => {
    if (isBlank(v)) { if (required) throw new Error(`${name} is required`); return null; }
    const s = String(v).trim().slice(0, 10);
    if (!isIsoDay(s)) throw new Error(`${name} "${v}" is not a valid date (use yyyy-mm-dd, e.g. 2026-12-01)`);
    return s;
  };
  const loaded = day(out.date_loaded, 'date_loaded', true) as string;
  const delivered = day(out.date_delivered, 'date_delivered', false);
  if (delivered && delivered < loaded) throw new Error(`date_delivered ${delivered} is before date_loaded ${loaded}`);

  if (!out.vehicle_id) throw new Error('truck_plate is required for a Uganda trip');

  const typed = String(out.destination ?? '').trim();
  if (!typed) throw new Error(`destination is required (${UGANDA_DESTINATIONS.join(', ')})`);
  const dest = UGANDA_DESTINATIONS.find(d => d.toLowerCase() === typed.toLowerCase());
  if (!dest) throw new Error(`destination "${typed}" is not a Uganda destination (${UGANDA_DESTINATIONS.join(', ')}). Check the spelling, or ask for a new destination to be added.`);

  out.region = 'uganda';
  out.destination = dest;
  out.trip_date = loaded;
  out.date_loaded = loaded;
  out.date_delivered = delivered;
  out.days_taken = delivered ? daysBetween(loaded, delivered) : null;
  out.status = delivered ? 'completed' : 'in_transit';
  for (const k of ['product', 'delivery_no', 'departure_point']) if (isBlank(out[k])) out[k] = '';
  out.net_tallage = numberCell(out.net_tallage, 'net_tallage') ?? 0;
  delete out.rate_per_ton; // revenue is not entered on Uganda trips
  out.driver_allowance = numberCell(out.driver_allowance, 'driver_allowance');
  out.border_costs = numberCell(out.border_costs, 'border_costs');
  out.other_trip_costs = numberCell(out.other_trip_costs, 'other_trip_costs');
  return out;
}

/** Used when a file row matches a trip that is already saved: keeps status and days in step with date_delivered. */
export function ugandaMergeDerive(merged: Record<string, any>): Record<string, any> {
  const delivered = merged.date_delivered ? String(merged.date_delivered).slice(0, 10) : null;
  const loaded = String(merged.date_loaded || merged.trip_date || '').slice(0, 10);
  return {
    status: delivered ? 'completed' : 'in_transit',
    days_taken: delivered && loaded ? daysBetween(loaded, delivered) : null,
  };
}


/* ------------------------------------------------------------------ */
/* Revenue per truck (from the Revenue tab)                            */
/* ------------------------------------------------------------------ */

/** truck_revenue rows -> total revenue per vehicle id. Amounts are already tax inclusive, exactly as the Truck Profit Summary uses them. */
export function revenueByTruck(rows: { vehicle_id: string | null; amount: number | string | null }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!r.vehicle_id) continue;
    out.set(r.vehicle_id, (out.get(r.vehicle_id) || 0) + num(r.amount));
  }
  return out;
}
