import { z } from 'zod';
import type { Line } from './orders';

const count = z.number().int().min(2).max(32);
export const division = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('equal'), count }).strict(),
  z
    .object({
      mode: z.literal('items'),
      count,
      allocations: z
        .array(
          z
            .object({
              lineId: z.string().uuid(),
              quantities: z.array(z.number().int().min(0).max(999)).min(2).max(32),
            })
            .strict(),
        )
        .min(1)
        .max(1000),
    })
    .strict(),
]);
export type Division = z.infer<typeof division>;
export const splitCommand = z
  .object({
    requestId: z.string().uuid(),
    orderId: z.string().uuid(),
    version: z.number().int().positive(),
    division,
    confirmed: z.literal(true),
  })
  .strict();
export type SplitCommand = z.infer<typeof splitCommand>;
export interface Allocation {
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  taxes: { rate: number; tax: number }[];
  lines: Line[];
}
export interface Subaccount extends Allocation {
  id: string;
  number: number;
  paid: number;
  balance: number;
  entries: string[];
  receipts: string[];
}
