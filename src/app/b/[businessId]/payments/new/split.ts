/** Resolve a payment in minor units. Only the last method can take the automatic remainder. */
export function splitAmounts(total: number | null, amounts: (number | null)[], automatic: boolean) {
  const values = amounts.length === 1 ? [total] : [...amounts];
  const fillLast = automatic && values.length > 1;
  let difference = total;
  for (const amount of fillLast ? values.slice(0, -1) : values) {
    if (amount === null || difference === null || !Number.isSafeInteger(difference - amount)) {
      difference = null;
      break;
    }
    difference -= amount;
  }
  if (fillLast) {
    values[values.length - 1] = difference === null ? null : Math.max(0, difference);
    if (difference !== null) difference = Math.min(0, difference);
  }
  return { values, difference };
}
