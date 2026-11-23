import { z } from 'zod';
const id = z.string().uuid(),
  version = z.number().int().nonnegative(),
  page = z.number().int().min(0).max(1000000),
  reason = z.string().trim().min(1).max(300);
export const prepQuery = z.object({ orderId: id.optional(), page, active: z.boolean() }).strict();
export const eventsQuery = z.object({ lineId: id, page }).strict();
export const prepCommand = z
  .object({
    requestId: id,
    action: z.discriminatedUnion('type', [
      z.object({type:z.literal('group'),batchId:id,items:z.array(z.object({lineId:id,version}).strict()).min(1).max(200),target:z.enum(['cooking','ready'])}).strict(),
      z.object({ type: z.literal('send'), orderId: id, version }).strict(),
      z
        .object({
          type: z.literal('advance'),
          lineId: id,
          version,
          target: z.enum(['cooking', 'ready', 'delivered']),
        })
        .strict(),
      z.object({ type: z.literal('request'), lineId: id, version, reason }).strict(),
      z
        .object({ type: z.literal('amend'), lineId: id, version, reason, note: z.string().trim().max(300) })
        .strict(),
      z.object({ type: z.literal('cancel'), lineId: id, version, reason, deduct: z.boolean() }).strict(),
      z.object({ type: z.literal('dismiss'), lineId: id, version, reason }).strict(),
    ]),
  })
  .strict();
export type PrepAction = z.infer<typeof prepCommand>['action'];
export type PrepQuery = z.infer<typeof prepQuery>;
export const prepNames = {
  waiting: 'Pendiente',
  cooking: 'En preparación',
  ready: 'Listo',
  delivered: 'Entregado',
  cancelled: 'Cancelado',
};
export type PrepState = keyof typeof prepNames;
export interface ItemSnapshot {
  productId: string;
  sku: string;
  name: string;
  variant: string | null;
  extras: string[];
  note: string;
}
export interface PrepLine {
  id: string;
  source: string;
  quantity: number;
  snapshot: ItemSnapshot;
  note: string;
  state: PrepState;
  version: number;
  request: string;
}
export interface Batch {
  id: string;
  orderId: string;
  folio: number;
  seq: number;
  opened: string;
  actor: string;
  area: string | null;
  tableName: string | null;
  currentArea: string | null;
  currentTable: string | null;
  closed: string | null;
  orderNote: string;
  lines: PrepLine[];
}
export interface PrepPage {
  batches: Batch[];
  more: boolean;
  sent: Record<string, number>;
}
export interface PrepEvent {
  at: string;
  actor: string;
  kind: string;
  detail: {
    from?: string;
    to?: string;
    reason?: string;
    note?: string;
    oldNote?: string;
    deduct?: boolean;
  };
}
