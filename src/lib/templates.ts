import { downloadXlsx } from '@/lib/spreadsheet';
import { TYRE_TEMPLATE_COLUMNS } from '@/lib/tyreTemplate';
import {
  CSL_TRIP_COLUMNS, UGANDA_TRIP_COLUMNS, LONG_TRIP_COLUMNS, TARMAL_TRIP_COLUMNS, FUEL_COLUMNS, TALLY_COLUMNS, CONTAINER_COLUMNS,
  VEHICLE_COMPLIANCE_COLUMNS, DRIVER_COMPLIANCE_COLUMNS, DRIVER_COLUMNS, VEHICLE_COLUMNS, ALLOWANCE_COLUMNS, CSL_WEEKLY_COLUMNS,
  REVENUE_COLUMNS, TRUCK_COST_COLUMNS, COST_ENTRY_COLUMNS, SALARY_COLUMNS,
} from '@/lib/importColumns';

export type TemplateName =
  | 'trips' | 'trips_tahmal' | 'fuel' | 'tallies' | 'spare_parts' | 'spare_part_history'
  | 'containers' | 'drivers' | 'vehicles' | 'work_records' | 'staff' | 'payroll'
  | 'weighbridge' | 'client_deliveries' | 'tyres' | 'vehicle_compliance'
  | 'driver_compliance' | 'products' | 'rate_matrix' | 'daily_dispatch'
  | 'trips_csl' | 'trips_csl_uganda' | 'trips_long' | 'trips_tarmal_long' | 'fuel_import' | 'fuel_daily' | 'tallies_import'
  | 'driver_allowances' | 'driver_allowances_csl' | 'truck_revenue' | 'truck_costs' | 'cost_entries' | 'driver_salaries' | 'users';

const HEADERS: Record<TemplateName, string[]> = {
  trips: [
    'Date', 'Truck Plate', 'Trailer No', 'Driver Name', 'Departure Point', 'Arrival Point',
    'Net Tallage', 'Fuel Expected (L)', 'Fuel Actual (L)', 'Fuel Date', 'Trips Since Refuel',
    'Fuel Cost (KES)', 'Mileage Payment (KES)', 'Labour Cost (KES)', 'Other Costs (KES)', 'Status', 'Notes',
  ],
  trips_tahmal: [
    'Date', 'Truck Plate', 'Trailer No', 'Driver Name', 'Departure Point', 'Destination',
    'Start Odometer', 'End Odometer', 'Distance KM', 'Fuel Expected (L)', 'Fuel Actual (L)',
    'Fuel Date', 'Trips Since Refuel', 'Fuel Cost (KES)', 'Mileage Payment (KES)', 'Labour Cost (KES)', 'Status', 'Notes',
  ],
  trips_csl: CSL_TRIP_COLUMNS,
  trips_csl_uganda: UGANDA_TRIP_COLUMNS,
  trips_long: LONG_TRIP_COLUMNS,
  trips_tarmal_long: TARMAL_TRIP_COLUMNS,
  fuel_import: FUEL_COLUMNS,
  // CSL / Tarmal daily fuel record: the same three columns as the petrol list (DATE, VEHICLE, LITRES)
  fuel_daily: ['DATE', 'VEHICLE', 'LITRES'],
  tallies_import: TALLY_COLUMNS,
  fuel: [
    'Date', 'Truck Plate', 'Trailer No', 'Driver', 'From', 'Destination', 'Expected Litres', 'Actual Litres',
    'Cost per Litre (KES)', 'Total Cost (KES)', 'Trips Since Last Refuel', 'Linked Trip Date', 'Notes',
  ],
  tallies: [
    'Date', 'Truck Plate', 'Trailer No', 'Driver', 'Net Tallage', 'Linked Trip Date', 'Area (MCL only)', 'Notes',
  ],
  spare_parts: [
    'Serial Number', 'Part Name', 'Category (battery/general/miscellaneous)', 'Part Type (new/rebound)',
    'Status (in_store/in_use/under_repair/retired)', 'Supplier', 'Purchase Date', 'Unit Cost (KES)',
    'Current Truck', 'Installed Date', 'Last Changed Date', 'Notes',
  ],
  spare_part_history: [
    'Serial Number', 'Action', 'Date', 'Truck Plate', 'Duration (days)', 'Reason', 'Performed By', 'Notes',
  ],
  containers: CONTAINER_COLUMNS,
  drivers: DRIVER_COLUMNS,
  vehicles: VEHICLE_COLUMNS,
  work_records: [
    'Date', 'Vehicle Plate', 'Description', 'Work Type', 'Hours Worked', 'Labour Cost (KES)',
    'Parts Cost (KES)', 'Performed By', 'Status', 'Notes',
  ],
  staff: [
    'Name', 'Designation', 'KRA PIN', 'NSSF Number', 'SHA Number', 'National ID',
    'Phone Number', 'Status', 'Notes',
  ],
  payroll: [
    'Payee Name', 'Pay Date', 'Pay Period Start', 'Pay Period End', 'Gross Salary (KES)',
    'Deductions (KES)', 'Net Salary (KES)', 'Payment Method', 'Status', 'Notes',
  ],
  weighbridge: [
    'Date', 'Ticket No', 'Lorry No', 'Goods', 'Lot/Route/Consignee', 'Qty Units', 'Weight (KG)', 'Notes',
  ],
  client_deliveries: [
    'Date', 'Client Name', 'Item Code', 'Description', 'Packaging', 'Volume/Weight',
    'Order Qty', 'Unit Price (KES)', 'Net Amount (KES)', 'Tax Amount (KES)', 'Total Amount (KES)',
    'Invoice No', 'Delivery No', 'Status',
  ],
  tyres: TYRE_TEMPLATE_COLUMNS,
  vehicle_compliance: VEHICLE_COMPLIANCE_COLUMNS,
  driver_compliance: DRIVER_COMPLIANCE_COLUMNS,
  products: [
    'Item Code', 'Description', 'Packaging', 'Volume/Weight', 'Unit Price (KES)', 'Status',
  ],
  rate_matrix: [
    'Origin', 'Destination', 'Rate Amount (KES)', 'Is Bidirectional',
  ],
  daily_dispatch: [
    'Date', 'Truck Plate', 'Driver Name', 'Route', 'Cargo Type', 'Trip Status', 'Notes',
  ],
  driver_allowances: ALLOWANCE_COLUMNS,
  driver_allowances_csl: CSL_WEEKLY_COLUMNS,
  truck_revenue: REVENUE_COLUMNS,
  truck_costs: TRUCK_COST_COLUMNS,
  cost_entries: COST_ENTRY_COLUMNS,
  driver_salaries: SALARY_COLUMNS,
  users: ['Full Name', 'Email', 'Role (employee/manager/corporate_admin/spares_clerk/reports_clerk)', 'Sub-Account'],
};

export const TEMPLATE_LABELS: Record<TemplateName, string> = {
  trips: 'Trips', trips_tahmal: 'Trips (Tarmal)', trips_csl: 'Trips', trips_csl_uganda: 'Uganda trips', trips_long: 'Trips', trips_tarmal_long: 'Trips', fuel_import: 'Fuel', fuel_daily: 'Fuel (daily record)', tallies_import: 'Tallies', fuel: 'Fuel', tallies: 'Tallies', spare_parts: 'Spare parts',
  spare_part_history: 'Spare part history', containers: 'Containers', drivers: 'Drivers', vehicles: 'Trucks / Vehicles',
  work_records: 'Work records', staff: 'Staff', payroll: 'Payroll', weighbridge: 'Weighbridge', client_deliveries: 'Client deliveries',
  tyres: 'Tyres', vehicle_compliance: 'Vehicle compliance', driver_compliance: 'Driver compliance', products: 'Products',
  rate_matrix: 'Rate matrix', daily_dispatch: 'Daily dispatch', driver_allowances: 'Driver allowances', driver_allowances_csl: 'Driver allowances (weekly totals)', truck_revenue: 'Truck revenue', truck_costs: 'Insurance, loans & driver allowance',
  cost_entries: 'Cost entries (financial / employment / overhead)', driver_salaries: 'Driver salaries', users: 'Users',
};

/** Which templates belong to which page (tab). Every page has at least one. */
export function templatesForTab(tab: string, portalSlug: string): TemplateName[] {
  if (tab.startsWith('spares-')) return ['spare_parts', 'spare_part_history'];
  switch (tab) {
    case 'trips': if (portalSlug === 'csl') return ['trips_csl', 'trips_csl_uganda'];
      return [portalSlug === 'csl' ? 'trips_csl' : portalSlug === 'pn_mashru' ? 'trips_long' : portalSlug === 'tarmal' ? 'trips_tarmal_long' : 'trips'];
    case 'fuel': return [portalSlug === 'mcl' ? 'fuel' : (portalSlug === 'csl' || portalSlug === 'tarmal') ? 'fuel_daily' : 'fuel_import'];
    case 'allowances': return [portalSlug === 'csl' ? 'driver_allowances_csl' : 'driver_allowances'];
    case 'tallies': return [portalSlug === 'mcl' ? 'tallies' : 'tallies_import'];
    case 'drivers': return ['drivers'];
    case 'vehicles': return ['vehicles'];
    case 'spare-parts': return ['spare_parts', 'spare_part_history'];
    case 'tyres': return ['tyres'];
    case 'containers': return ['containers'];
    case 'compliance': return ['vehicle_compliance', 'driver_compliance'];
    case 'reports':
    case 'cost-reports': return ['truck_revenue', 'truck_costs', 'cost_entries', 'driver_salaries'];
    case 'users': return ['users'];
    case 'live-monitor': return ['daily_dispatch'];
    default: return ['trips', 'fuel', 'driver_allowances']; // dashboards / overview / sub-account tabs
  }
}

export function downloadTemplate(pageName: TemplateName): void {
  const headers = HEADERS[pageName];
  if (!headers) return;
  const today = new Date().toISOString().split('T')[0];
  downloadXlsx(`${pageName}_template_${today}.xlsx`, headers);
}
