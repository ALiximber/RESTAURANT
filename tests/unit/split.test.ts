import { expect, it } from 'vitest';
import { allocateBill } from '../../src/domain/split-bill';
import { orderTotals } from '../../src/domain/order-totals';
const line = {
  id: 'line',
  productId: 'p',
  sku: 'C',
  name: 'Café',
  variant: { name: 'Grande', cents: 30 },
  extras: [{ name: 'Leche', cents: 20 }],
  note: '',
  base: 51,
  unit: 101,
  rate: 1600,
  quantity: 3,
  listed: 303,
};
for (const included of [true, false])
  for (const discountBps of [0, 1375, 6650]) {
    const lines = [line, { ...line, id: 'b', rate: 800, quantity: 2, listed: 202 }];
    const totals = orderTotals(lines, included, discountBps),
      order = { ...totals, lines, included, discountBps };
    it('reconcilia cantidades, tasas, descuento y centavos (' + [included, discountBps] + ')', () => {
      for (const mode of ['items', 'equal'] as const) {
        const parts = allocateBill(
          order,
          mode === 'items'
            ? {
                mode,
                count: 3,
                allocations: [
                  { lineId: 'line', quantities: [1, 1, 1] },
                  { lineId: 'b', quantities: [1, 0, 1] },
                ],
              }
            : { mode, count: 3 },
        );
        for (const k of ['total', 'subtotal', 'discount', 'tax'] as const)
          expect(parts.reduce((s, p) => s + p[k], 0)).toBe(totals[k]);
        for (const p of parts) {
          expect(p.total).toBe(p.subtotal - p.discount + p.tax);
          expect(p.tax).toBe(p.taxes.reduce((n, t) => n + t.tax, 0));
        }
        if (mode === 'items') expect(parts[1]!.lines).toEqual([{ ...line, quantity: 1, listed: 101 }]);
        else expect(parts[0]!.total - parts[2]!.total).toBe(totals.total % 3 ? 1 : 0);
      }
    });
  }
it('rechaza unidades duplicadas y partes vacías', () => {
  const order = { lines: [line], included: true, discountBps: 0, total: 303 };
  for (const quantities of [
    [2, 2],
    [0, 3],
  ])
    expect(() =>
      allocateBill(order, { mode: 'items', count: 2, allocations: [{ lineId: 'line', quantities }] }),
    ).toThrow();
});
