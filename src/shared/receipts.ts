import { z } from 'zod';
import type { Line } from './orders';
import type { Method } from './cash';
export const receiptKinds = ['sale', 'settlement', 'refund', 'void'] as const;
export type ReceiptKind = (typeof receiptKinds)[number] | 'part';
export const receiptNames: Record<ReceiptKind, string> = {
  part: 'Comprobante de subcuenta',
  sale: 'Venta pagada',
  settlement: 'Saldo liquidado',
  refund: 'Devolución',
  void: 'Anulación',
};
export const printNames = {
  pending: 'Pendiente',
  sending: 'Enviando',
  sent: 'Enviado al sistema de impresión',
  error: 'Error de impresión',
  unknown: 'Resultado desconocido',
};
export const paperSchema = z.union([z.literal(58), z.literal(80)]);
export const settingsSchema = z
  .object({
    printer: z.string().max(255),
    paper: paperSchema,
    automatic: z.boolean(),
    logo: z.string().max(360000).nullable(),
    version: z.number().int().nonnegative(),
  })
  .strict();
export type PrintSettings = z.infer<typeof settingsSchema>;
export const jobSchema = z
  .object({
    id: z.string().uuid(),
    receiptId: z.string().uuid().nullable(),
    previous: z.string().uuid().nullable(),
    last: z.string().uuid().nullable(),
    copies: z.number().int().min(1).max(3),
    copy: z.boolean(),
  })
  .strict();
export type JobInput = z.infer<typeof jobSchema>;
export interface PrintJob {
  id: string;
  receiptId: string | null;
  previous: string | null;
  printer: string;
  paper: 58 | 80;
  copies: number;
  copy: number;
  attempt: number;
  status: keyof typeof printNames;
  error: string;
  created: string;
  employee: string;
}
export interface Tender {
  id: string;
  method: Method;
  amount: number;
  received: number | null;
  changeDue: number | null;
}
export interface ReceiptBody {
  part?: string;
  table?: string;
  store: string;
  address: string;
  phone: string;
  footer: string;
  zone: string;
  lines: Line[];
  subtotal: number | null;
  discount: number | null;
  tax: number | null;
  total: number;
  taxes: { rate: number; tax: number }[];
  payments: Tender[];
  reason: string;
  source: string | null;
  legacy: boolean;
  itemsKnown: boolean;
}
export interface SaleRow {
  partLabel?:string|null;
  id: string;
  orderId: string;
  folio: number;
  kind: ReceiptKind;
  issued: string;
  employee: string;
  amount: number;
  original: string | null;
  affected: number;
}
export interface ReceiptDetail extends SaleRow {
  body: ReceiptBody;
  logo: string | null;
  paper: 58 | 80;
  jobs: PrintJob[];
  related: SaleRow[];
}
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const salesQuery = z
  .object({
    from: date.optional(),
    to: date.optional(),
    folio: z.number().int().positive().optional(),
    employee: z.string().trim().max(80).optional(),
    method: z.enum(['cash', 'card', 'transfer']).optional(),
    kind: z.enum([...receiptKinds, 'affected']).optional(),
    page: z.number().int().min(0).max(1000000).default(0),
  })
  .strict();
export type SalesQuery = z.input<typeof salesQuery>;
export interface Dashboard {
  day: string;
  gross: number;
  refund: number;
  voided: number;
  restored: number;
  net: number;
  count: number;
  average: number;
  pending: number;
  openCash: number;
  methods: Record<Method, number>;
  recent: SaleRow[];
}
