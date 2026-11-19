import type { Line } from '../shared/orders';
import { AppError } from './errors';

// Round nonnegative ratios half up, once per line. Intermediates may exceed the safe integer range.
function rounded(amount: number, multiplier: number, divisor: number) {
  return Number((2n * BigInt(amount) * BigInt(multiplier) + BigInt(divisor)) / (2n * BigInt(divisor)));
}
export function listedAmount(unit: number, quantity: number) {
  const amount = unit * quantity;
  if (!Number.isSafeInteger(amount) || amount < 0)
    throw new AppError('VALIDATION', 'Importe fuera de rango.');
  return amount;
}
export function orderTotals(lines: readonly Line[], included: boolean, bps: number) {
  let subtotal = 0,
    discount = 0,
    tax = 0,
    total = 0;
  for (const line of lines) {
    const listed = listedAmount(line.unit, line.quantity);
    const reduced = listed - rounded(listed, bps, 10000);
    const before = included ? rounded(listed, 10000, 10000 + line.rate) : listed;
    const after = included ? rounded(reduced, 10000, 10000 + line.rate) : reduced;
    const charge = included ? reduced - after : rounded(after, line.rate, 10000);
    subtotal += before;
    discount += before - after;
    tax += charge;
    total += after + charge;
    if (![listed, subtotal, discount, tax, total].every(Number.isSafeInteger))
      throw new AppError('VALIDATION', 'Importe fuera de rango.');
  }
  return { subtotal, discount, tax, total };
}
