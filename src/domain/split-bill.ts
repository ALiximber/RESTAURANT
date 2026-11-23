import type { Order } from '../shared/orders';
import type { Allocation, Division } from '../shared/split';
import { orderTotals } from './order-totals';
import { AppError } from './errors';

function invalid(message: string): never {
  throw new AppError('VALIDATION', message);
}
// Prefix differences conserve the original number of cents, including ties.
function distribute(amount: number, weights: number[]) {
  const sum = weights.reduce((n, w) => n + w, 0);
  let used = 0,
    previous = 0;
  return weights.map((w) => {
    used += w;
    const prefix = sum ? Number((BigInt(amount) * BigInt(used)) / BigInt(sum)) : 0;
    const share = prefix - previous;
    previous = prefix;
    return share;
  });
}
export function allocateBill(
  order: Pick<Order, 'included' | 'discountBps' | 'lines' | 'total'>,
  d: Division,
): Allocation[] {
  const parts: Allocation[] = Array.from({ length: d.count }, () => ({
    subtotal: 0,
    discount: 0,
    tax: 0,
    total: 0,
    taxes: [],
    lines: [],
  }));
  const totals = orderTotals(order.lines, order.included, order.discountBps);
  if (totals.total !== order.total) invalid('El total del pedido ha cambiado.');
  const taxGroups = new Map<number, number>();
  const rows = d.mode === 'items' ? new Map(d.allocations.map((r) => [r.lineId, r.quantities])) : null;
  if (d.mode === 'items' && (rows!.size !== d.allocations.length || rows!.size !== order.lines.length))
    invalid('Asigna cada línea una sola vez.');
  for (const line of order.lines) {
    const values = orderTotals([line], order.included, order.discountBps);
    taxGroups.set(line.rate, (taxGroups.get(line.rate) ?? 0) + values.tax);
    if (!rows) continue;
    const weights = rows.get(line.id);
    if (!weights || weights.length !== d.count || weights.reduce((a, b) => a + b, 0) !== line.quantity)
      invalid('Las cantidades asignadas deben sumar el consumo de cada producto.');
    const net = distribute(values.total - values.tax, weights),
      taxes = distribute(values.tax, weights),
      discounts = distribute(values.discount, weights);
    parts.forEach((p, i) => {
      const quantity = weights[i]!;
      if (!quantity) return;
      p.lines.push({ ...line, quantity, listed: line.unit * quantity });
      p.subtotal += net[i]! + discounts[i]!;
      p.discount += discounts[i]!;
      p.total += net[i]! + taxes[i]!;
      p.tax += taxes[i]!;
      let group = p.taxes.find((t) => t.rate === line.rate);
      if (!group) {
        group = { rate: line.rate, tax: 0 };
        p.taxes.push(group);
      }
      group.tax += taxes[i]!;
    });
  }
  if (d.mode === 'equal') {
    const quotas = parts.map(
      (_, i) => Math.floor(order.total / d.count) + Number(i < order.total % d.count),
    );
    const discounts = distribute(totals.discount, quotas);
    for (const [rate, tax] of taxGroups) {
      const amounts = distribute(
        tax,
        parts.map((p, i) => quotas[i]! - p.tax),
      );
      parts.forEach((p, i) => {
        p.taxes.push({ rate, tax: amounts[i]! });
        p.tax += amounts[i]!;
      });
    }
    parts.forEach((p, i) => {
      p.total = quotas[i]!;
      p.discount = discounts[i]!;
      p.subtotal = p.total - p.tax + p.discount;
    });
  }
  if (parts.some((p) => p.total <= 0)) invalid('Cada subcuenta necesita un importe positivo.');
  return parts;
}
