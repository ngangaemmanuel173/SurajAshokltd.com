/**
 * Company cars: NOT revenue-earning trucks. They are left out of revenue, the dashboard figures,
 * the cost/profit reports and every monthly report (screen + PDF).
 * They stay in the Trucks list and on the Trips / Fuel / Spares pages so records can still be kept for them.
 *
 * To add or remove a company car, just edit this list (spaces and O/0 mix-ups are ignored).
 */
export const COMPANY_CAR_PLATES = ['KDW 649W', 'KDW 036B', 'KDW 093B', 'KCW 065W'];

// "KDW 036W" / "kdw036w" / "KDW O36W" all become "KDW036W" (letters first, then the O in the number part read as 0)
const normPlate = (s: unknown): string => {
  const t = String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return t.slice(0, 3) + t.slice(3).replace(/O/g, '0');
};
const COMPANY_SET = new Set(COMPANY_CAR_PLATES.map(normPlate));

export const isCompanyPlate = (plate: unknown): boolean => !!plate && COMPANY_SET.has(normPlate(plate));

/** ids of the company cars found in a vehicles list (rows with id + plate_number) */
export const companyCarIds = (vehicles: any[] | null | undefined): Set<string> =>
  new Set((vehicles || []).filter(v => isCompanyPlate(v?.plate_number)).map(v => String(v.id)));

/** true when a row belongs to a company car (by truck id, or by the joined plate number) */
export function isCompanyRow(r: any, ids: Set<string>): boolean {
  const id = r?.vehicle_id ?? r?.current_truck_id ?? r?.truck_id ?? null;
  if (id && ids.has(String(id))) return true;
  return isCompanyPlate(r?.vehicle?.plate_number) || isCompanyPlate(r?.plate_number);
}

/** removes the company cars' rows from a list */
export const dropCompanyRows = <T,>(rows: T[] | null | undefined, ids: Set<string>): T[] =>
  (rows || []).filter(r => !isCompanyRow(r, ids));
