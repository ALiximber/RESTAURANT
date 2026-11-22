import { z } from 'zod';

const id = z.string().uuid();
const note = z.string().trim().max(300);
export const states = ['open', 'suspended', 'pending', 'cancelled','paid'] as const;
export type OrderState = (typeof states)[number];
export const stateNames: Record<OrderState, string> = {
  paid:'Pagado',
  open: 'Abierto',
  suspended: 'Suspendido',
  pending: 'Pendiente de pago',
  cancelled: 'Cancelado',
};
const actionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('add'),
      productId: id,
      productVersion: z.number().int().positive(),
      variant: z.string().max(100).nullable(),
      extras: z.array(z.string().max(100)).max(32),
    })
    .strict(),
  z
    .object({ type: z.literal('line'), lineId: id, quantity: z.number().int().min(1).max(999), note })
    .strict(),
  z.object({ type: z.literal('remove'), lineId: id }).strict(),
  z.object({ type: z.literal('note'), note }).strict(),
  z.object({ type: z.literal('discount'), bps: z.number().int().min(0).max(10000) }).strict(),
  z.object({ type: z.literal('state'), state: z.enum(states) }).strict(),
]);
export const commandSchema = z
  .object({ id, requestId: id, version: z.number().int().nonnegative(), action: actionSchema })
  .strict();
export type Command = z.infer<typeof commandSchema>;
export type Action = Command['action'];
export interface Line {
  id: string;
  productId: string;
  sku: string;
  name: string;
  base: number;
  variant: { name: string; cents: number } | null;
  extras: { name: string; cents: number }[];
  unit: number;
  listed: number;
  rate: number;
  quantity: number;
  note: string;
}
export interface Order {
  serviceTable?: { area:string;name:string;waiterId:string } | null;
  id: string;
  folio: number;
  employee: string;
  employeeId: string;
  cashSessionId:string|null;
  created: string;
  updated: string;
  version: number;
  state: OrderState;
  note: string;
  lines: Line[];
  rate: number;
  included: boolean;
  discountBps: number;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
}
export type OrderSummary = Pick<Order, 'id' | 'folio' | 'state' | 'updated' | 'employee' | 'total'>;
export const historySchema = z
  .object({ page: z.number().int().min(0).max(1000000), state: z.enum(states).optional() })
  .strict();
export type HistoryFilter = z.infer<typeof historySchema>;
