import { z } from 'zod';
import type { Batch, PrepLine, PrepState } from './preparation';
const id = z.string().uuid(),
  page = z.number().int().min(0).max(1000000);
export const boardQuery = z
  .object({
    station: z.union([id, z.enum(['all', 'none'])]),
    state: z.enum(['active', 'waiting', 'cooking', 'ready', 'delivered', 'cancelled', 'all']),
    page,
  })
  .strict();
export type BoardQuery = z.infer<typeof boardQuery>;
export const mappingQuery = z
  .object({ kind: z.enum(['product', 'category']), search: z.string().max(100), page })
  .strict();
export type MappingQuery = z.infer<typeof mappingQuery>;
const minute = z.number().int().min(1).max(1440);
export const kitchenConfig = z
  .object({
    requestId: id,
    version: z.number().int().positive(),
    action: z.discriminatedUnion('type', [
      z.object({ type: z.literal('time'), warn: minute, late: minute }).strict(),
      z.object({ type: z.literal('station'), id, name: z.string().trim().min(1).max(60) }).strict(),
      z
        .object({
          type: z.literal('route'),
          kind: z.enum(['product', 'category']),
          id,
          station: id.nullable(),
        })
        .strict(),
    ]),
  })
  .strict();
export type KitchenConfig = z.infer<typeof kitchenConfig>;
export interface KitchenItem extends PrepLine {
  stationId: string | null;
  stationName: string | null;
  since: string;
}
export interface KitchenTicket extends Omit<Batch, 'lines'> {
  waiter: string | null;
  lines: KitchenItem[];
  finished: number;
  units: number;
  ended: string | null;
}
export const alertPreference = z
  .object({ kind: z.enum(['sound', 'visual']), enabled: z.boolean(), version: z.number().int().positive() })
  .strict();
export type AlertPreference = z.infer<typeof alertPreference>;
export interface Board {
  alerts: { sound: boolean; visual: boolean; version: number };
  tickets: KitchenTicket[];
  more: boolean;
  latest: number;
  stations: { id: string; name: string }[];
  warn: number;
  late: number;
  version: number;
}
export interface Mapping {
  id: string;
  name: string;
  station: string | null;
}
export interface ReadySummary {
  state: PrepState;
  units: number;
}
export function minutesSince(start: string, now: number) {
  return Math.max(0, Math.floor((now - Date.parse(start)) / 60000));
}
export function urgency(minutes: number, warn: number, late: number) {
  return minutes >= late ? 'Retraso' : minutes >= warn ? 'Advertencia' : 'En tiempo';
}
export function isNewArrival(previous: number | null, latest: number) {
  return previous !== null && latest > previous;
}
