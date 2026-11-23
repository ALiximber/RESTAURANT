import { z } from 'zod';
const id = z.string().uuid(),
  name = z.string().trim().normalize().min(1).max(60),
  position = z.number().int().min(0).max(9999);
const edit = { id, version: z.number().int().nonnegative() };
export const floorAction = z.discriminatedUnion('type', [
  z
    .object({
      ...edit,
      type: z.literal('area'),
      name,
      description: z.string().trim().max(240),
      position,
      active: z.boolean(),
    })
    .strict(),
  z
    .object({
      ...edit,
      type: z.literal('table'),
      name,
      areaId: id,
      capacity: z.number().int().min(1).max(100),
      position,
      active: z.boolean(),
      outOfService: z.boolean(),
    })
    .strict(),
  z
    .object({
      ...edit,
      type: z.literal('open'),
      guests: z.number().int().min(1).max(100),
      waiterId: id,
      folio: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
    })
    .strict(),
  z.object({ ...edit, type: z.literal('assign'), waiterId: id }).strict(),
  z
    .object({
      ...edit,
      type: z.literal('move'),
      destination: id,
      destinationVersion: z.number().int().positive(),
    })
    .strict(),
  z.object({ ...edit,type:z.literal('join'),destination:id,destinationVersion:z.number().int().positive(),sourceOrderVersion:z.number().int().nonnegative(), destinationOrderVersion:z.number().int().nonnegative(),confirmed:z.literal(true) }).strict(),
  z.object({ ...edit, type: z.literal('bill'), split:z.literal(true).optional() }).strict(),
]);
export const floorCommand = z.object({ requestId: id, action: floorAction }).strict();
export type FloorAction = z.infer<typeof floorAction>;
export type FloorCommand = z.infer<typeof floorCommand>;
export interface Area {
  id: string;
  name: string;
  description: string;
  position: number;
  active: boolean;
  version: number;
}
export const tableStates = {
  free: 'Disponible',
  occupied: 'Ocupada',
  bill: 'Cuenta solicitada',
  out: 'Fuera de servicio',
} as const;
export type TableState = keyof typeof tableStates;
export interface Table {
  id: string;
  areaId: string;
  name: string;
  capacity: number;
  position: number;
  active: boolean;
  outOfService: boolean;
  version: number;
  state: TableState;
  movable: boolean;
  orderVersion?: number;
  joined?:string|null;
  canRequestSplit?:boolean;
  splitRequested?:boolean;
  parts?:{number:number;balance:number}[];

  orderId: string | null;
  folio: number | null;
  total: number | null;
  guests: number | null;
  waiterId: string | null;
  waiter: string | null;
  opened: string | null;
}
export interface FloorPlan {
  areas: Area[];
  tables: Table[];
  waiters: { id: string; name: string }[];
}
