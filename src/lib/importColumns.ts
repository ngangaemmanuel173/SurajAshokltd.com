/**
 * Single source of truth for CSV import templates.
 * Each list follows the "Add" form of its page, in the same order, using the real table column names.
 * Truck and driver dropdowns on the forms become `truck_plate` and `driver_name` in the file;
 * resolveNamesToIds() (importLookups.ts) turns them into vehicle_id / driver_id on import.
 */
export const CSL_TRIP_COLUMNS = [
  'trip_date', 'truck_plate', 'driver_name', 'product', 'delivery_no',
  'departure_point', 'destination', 'net_tallage',
];

// CSL Uganda trips (Moroto, Tororo ...). Every row is saved as a Uganda trip; trip_date is set from date_loaded.
// date_delivered may be blank while the truck is still on the road. Money columns are KES. Fuel is the total for the whole trip (litres and KES), may be left blank until the truck is back. Revenue is NOT imported: Sales & Reports type it on the Revenue tab.
export const UGANDA_TRIP_COLUMNS = [
  'date_loaded', 'date_delivered', 'truck_plate', 'driver_name', 'product', 'delivery_no',
  'departure_point', 'destination', 'net_tallage', 'driver_allowance', 'border_costs', 'other_trip_costs', 'fuel_litres', 'fuel_cost',
];

// Tarmal and PN Mashru share the long-distance trips form.
export const LONG_TRIP_COLUMNS = [
  'trip_date', 'truck_plate', 'driver_name', 'departure_point', 'destination',
  'item', 'delivery_no', 'invoice_no', 'trip_amount', 'date_loaded', 'date_delivered',
];

// Tarmal: same as PN Mashru but its revenue is not taken from the trips, so no amount column
// Tarmal is the only account that records the distance (km) of each trip
export const TARMAL_TRIP_COLUMNS = [...LONG_TRIP_COLUMNS.filter(c => c !== 'trip_amount'), 'distance_km'];

export const FUEL_COLUMNS = [
  'refuel_date', 'truck_plate', 'trailer_number', 'driver_name', 'departure_point', 'destination',
  'expected_litres', 'actual_litres', 'cost_per_litre', 'total_cost',
];

export const TALLY_COLUMNS = ['tally_date', 'truck_plate', 'trailer_number', 'net_tallage', 'notes'];

export const CONTAINER_COLUMNS = [
  'container_no', 'size', 'shipping_line', 'agent_name', 'consignee', 'bl_no', 'vessel_voyage',
  'eta', 'destination', 'detention_validity', 'release_date', 'truck_plate', 'trailer_number', 'status', 'notes',
];

export const VEHICLE_COMPLIANCE_COLUMNS = [
  'truck_plate', 'compliance_type', 'cert_number', 'issuer', 'issue_date', 'expiry_date',
  'alert_days', 'renewal_cost', 'status', 'notes',
];

export const DRIVER_COMPLIANCE_COLUMNS = [
  'driver_name', 'compliance_type', 'document_number', 'issue_date', 'expiry_date',
  'alert_days', 'status', 'notes',
];

// Driver Allowances form: Date, Allowance (KES), Driver, Truck, Trip reference, Notes
export const ALLOWANCE_COLUMNS = ['allowance_date', 'amount', 'driver_name', 'truck_plate', 'trip_ref', 'notes'];

// CSL Driver Allowances: one row = one driver's total for one week. week_date = any date inside that week (Saturday to Friday).
export const CSL_WEEKLY_COLUMNS = ['week_date', 'driver_name', 'amount'];

export const DRIVER_COLUMNS = ['name', 'phone', 'id_number', 'license_number', 'nssf_number', 'sha_number', 'status'];
export const VEHICLE_COLUMNS = ['plate_number', 'trailer_number', 'make', 'model', 'year', 'status'];

// Reports & Costs. Each list follows the "Add" form of its tab, in the same order.
// Revenue form: Month, Truck, Revenue, Notes. (Sub-account comes from the truck.)
export const REVENUE_COLUMNS = ['month', 'truck_plate', 'amount', 'notes'];
// Insurance, Loans & Allowance grid: Month, then one row per truck with the three figures.
export const TRUCK_COST_COLUMNS = ['month', 'truck_plate', 'insurance', 'loan', 'driver_allowance'];
// Financial / Employment / Overhead / Miscellaneous form: Month, Category, Truck (blank = whole sub-account), Amount, Notes.
export const COST_ENTRY_COLUMNS = ['month', 'category', 'truck_plate', 'amount', 'notes'];
// Driver salary form (Employment tab): Month, Driver, Truck, Salary, Notes.
export const SALARY_COLUMNS = ['month', 'driver_name', 'truck_plate', 'amount', 'notes'];
