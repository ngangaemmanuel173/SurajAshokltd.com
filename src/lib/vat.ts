/**
 * Revenue amounts are entered ex-VAT and stored VAT-inclusive.
 * Every amount typed (or imported) into Revenue ONLY is multiplied by VAT_MULTIPLIER (116%) and then ADDED
 * to the figure already saved for that truck and month. Insurance / Loans / Driver allowance are NOT multiplied.
 * Change the number here and every form and import follows.
 */
export const VAT_MULTIPLIER = 1.16;

/**
 * MCL_REVENUE_VAT_RATE: 16% added on top of every MCL trip's revenue (weight in tons x rate per ton).
 * Change the number here and every MCL screen and report follows (set it to 0 to switch it off).
 */
export const MCL_REVENUE_VAT_RATE = 0.16;
export const MCL_REVENUE_VAT_MULTIPLIER = 1 + MCL_REVENUE_VAT_RATE;

/** amount x 116%, rounded to cents */
export const withVat = (amount: number): number => Math.round(amount * VAT_MULTIPLIER * 100) / 100;
