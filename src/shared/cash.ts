import { z } from 'zod';
import type { Order } from './orders';
const id = z.string().uuid();
const cents = z.number().int().min(0).max(999999999999);
const version = z.number().int().positive();
const reason = z.string().trim().min(1).max(200);
const payment = { sessionId: id, orderId: id, partId:id.optional(), version, amount: cents };
const actions = z.discriminatedUnion('type', [
  z.object({ type: z.literal('open'), terminalId: id, opening: cents }).strict(),
  z.object({ type: z.literal('cash'), ...payment, received: cents }).strict(),
  z
    .object({
      type: z.enum(['card', 'transfer']),
      ...payment,
      externalConfirmed: z.literal(true),
      reference: z.string().trim().max(100),
    })
    .strict(),
  z
    .object({ type: z.enum(['income', 'withdrawal']), sessionId: id, version, amount: cents.min(1), reason })
    .strict(),
  z
    .object({
      type: z.enum(['refund', 'void']),
      sessionId: id,
      version,
      original: id,
      reason,
      confirmed: z.literal(true),
    })
    .strict(),
  z.object({ type: z.literal('close'), sessionId: id, version, counted: cents }).strict(),
]);
export const cashCommand = z.object({ requestId: id, action: actions }).strict();
export type CashAction = z.infer<typeof actions>;
export type CashCommand = z.infer<typeof cashCommand>;
export const deskQuery = z
  .object({
    sessionId: id.optional(),
    sessionsPage: z.number().int().min(0).max(1000000).default(0),
    entriesPage: z.number().int().min(0).max(1000000).default(0),
  })
  .strict();
export type DeskQuery = z.input<typeof deskQuery>;
export type Method = 'cash' | 'card' | 'transfer';
export type Bucket = Method | 'income' | 'withdrawal';
export const bucketNames: Record<Bucket, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta externa',
  transfer: 'Transferencia',
  income: 'Ingreso manual',
  withdrawal: 'Retiro',
};
export type EntryKind = 'payment' | 'income' | 'withdrawal' | 'refund' | 'void';
export const kindNames: Record<EntryKind, string> = {
  payment: 'Pago',
  income: 'Ingreso',
  withdrawal: 'Retiro',
  refund: 'Devolución manual',
  void: 'Anulación',
};
export interface CashSession {
  id: string;
  terminalId: string;
  terminal: string;
  employee: string;
  employeeId: string;
  opened: string;
  closed: string | null;
  opening: number;
  version: number;
}
export interface CashEntry {
  id: string;
  sessionId: string;
  orderId: string | null;
  folio: number | null;
  kind: EntryKind;
  bucket: Bucket;
  amount: number;
  received: number | null;
  changeDue: number | null;
  reference: string;
  reason: string;
  actor: string;
  created: string;
  original: string | null;
  corrected: string | null;
}
export interface CashSummary extends Record<Bucket, number> {
  opening: number;
  expected: number;
  operations: number;
  pending: number;
}
export interface CloseRecord {
  id: string;
  actor: string;
  created: string;
  counted: number;
  difference: number;
  summary: CashSummary;
}
export interface Desk {
  terminals: { id: string; name: string; occupied: number }[];
  active: CashSession[];
  sessions: CashSession[];
  selected: CashSession | null;
  entries: CashEntry[];
  summary: CashSummary | null;
  closure: CloseRecord | null;
}
export interface Checkout {
  parts: import('./split').Subaccount[];
  receiptId:string|null;
  order: Order;
  paid: number;
  balance: number;
  entries: CashEntry[];
  active: CashSession[];
}
