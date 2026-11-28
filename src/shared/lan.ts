import { z } from 'zod';
import { IPC } from './contracts';
import type { Role } from './auth';

export const LAN_PROTOCOL_VERSION = 1 as const;

export const LAN_ALLOWED_CHANNELS = [
  IPC.authState,
  IPC.login,
  IPC.logout,
  IPC.changePassword,
  IPC.status,
  IPC.posCatalog,
  IPC.orderHistory,
  IPC.getOrder,
  IPC.changeOrder,
  IPC.floorPlan,
  IPC.floorWrite,
  IPC.prepPage,
  IPC.prepEvents,
  IPC.prepWrite,
  IPC.kdsBoard,
  IPC.kdsSummary,
  IPC.kdsAlerts,
  IPC.cashDesk,
  IPC.checkout,
  IPC.splitBill,
  IPC.cashWrite,
  IPC.salesHistory,
  IPC.receipt,
  IPC.dashboard,
  IPC.printReceipt,
] as const;

export type LanAllowedChannel = (typeof LAN_ALLOWED_CHANNELS)[number];

export const LAN_MUTATION_CHANNELS: readonly LanAllowedChannel[] = [
  IPC.login,
  IPC.logout,
  IPC.changePassword,
  IPC.changeOrder,
  IPC.floorWrite,
  IPC.prepWrite,
  IPC.kdsAlerts,
  IPC.splitBill,
  IPC.cashWrite,
  IPC.printReceipt,
];

export const LAN_IDEMPOTENT_CHANNELS: readonly LanAllowedChannel[] = [
  IPC.changeOrder,
  IPC.floorWrite,
  IPC.prepWrite,
  IPC.kdsAlerts,
  IPC.splitBill,
  IPC.cashWrite,
  IPC.printReceipt,
];

export function isAuthorizedLanIpv4(address: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address.trim());
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c, d] = octets as [number, number, number, number];
  if (a === 0 || (a === 255 && b === 255 && c === 255 && d === 255)) return false;
  if (a === 127) return b === 0 && c === 0 && d >= 1 && d <= 254;
  if (a === 10) return !(b === 0 && c === 0 && d === 0) && !(b === 255 && c === 255 && d === 255);
  if (a === 172 && b >= 16 && b <= 31) return !(c === 0 && d === 0) && !(c === 255 && d === 255);
  if (a === 192 && b === 168) return d !== 0 && d !== 255;
  return false;
}

export const lanPortSchema = z
  .number()
  .int()
  .min(1024, 'Usa un puerto entre 1024 y 65535.')
  .max(65535, 'Usa un puerto entre 1024 y 65535.')
  .refine((port) => port !== 5173, 'El puerto 5173 está reservado para herramientas de desarrollo.');

export const lanAddressSchema = z
  .string()
  .trim()
  .max(45)
  .refine(isAuthorizedLanIpv4, 'Solo se permiten direcciones IPv4 privadas de red local o loopback.');

export const lanConfigInputSchema = z
  .object({
    enabled: z.boolean(),
    port: z.number(),
    bindAddresses: z.array(z.string().trim().max(45)).max(16),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();

export type LanConfigInput = z.infer<typeof lanConfigInputSchema>;

export const pairingCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(6)
  .max(32)
  .regex(/^[A-Z0-9-]+$/, 'Código de emparejamiento inválido.');

export const deviceNameSchema = z
  .string()
  .trim()
  .min(2, 'Escribe un nombre de al menos 2 caracteres.')
  .max(80, 'Usa como máximo 80 caracteres.')
  .regex(/^[\p{L}\p{N}\s._()-]+$/u, 'Nombre de dispositivo con caracteres no permitidos.');

export const pairingRequestSchema = z
  .object({
    code: pairingCodeSchema,
    deviceName: deviceNameSchema,
  })
  .strict();

export const pairingClaimSchema = z
  .object({
    deviceId: z.string().uuid(),
    enrollmentToken: z.string().trim().regex(/^[a-f0-9]{64}$/i, 'Token de registro inválido.'),
  })
  .strict();

export const deviceDecisionSchema = z
  .object({
    deviceId: z.string().uuid(),
    expectedVersion: z.number().int().positive(),
  })
  .strict();

export const firewallCommandSchema = z
  .object({
    action: z.enum(['apply', 'remove']),
    approved: z.literal(true),
  })
  .strict();

export const lanRpcSchema = z
  .object({
    channel: z.enum(LAN_ALLOWED_CHANNELS),
    input: z.unknown().optional(),
    operationId: z.string().uuid().optional(),
  })
  .strict();

export type LanEventKind =
  | 'order.created'
  | 'order.updated'
  | 'order.state_changed'
  | 'floor.updated'
  | 'prep.created'
  | 'prep.updated'
  | 'prep.ready'
  | 'cash.updated'
  | 'catalog.updated'
  | 'kds.updated';

export interface LanRealtimeEvent {
  seq: number;
  kind: LanEventKind;
  at: string;
  orderId?: string;
}

export type LanWireMessage =
  | { type: 'hello'; serverBootId: string; seq: number; serverTime: string }
  | { type: 'event'; serverBootId: string; event: LanRealtimeEvent }
  | { type: 'session.revoked'; reason: string }
  | { type: 'pong'; serverTime: string };

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  netmask: string;
  cidr: string;
  kind: 'private' | 'loopback' | 'blocked';
  virtual?: boolean;
  reason?: string;
}

export interface LanDeviceRecord {
  id: string;
  name: string;
  status: 'pending' | 'active' | 'revoked';
  verificationCode: string;
  requestedIp: string;
  lastIp: string | null;
  createdAt: string;
  authorizedAt: string | null;
  revokedAt: string | null;
  lastSeenAt: string | null;
  activeSessions: number;
  activeSockets: number;
  version: number;
}

export interface LanConnectionSummary {
  connectionId: string;
  deviceId: string;
  deviceName: string;
  userId: string;
  username: string;
  displayName: string;
  role: Role;
  remoteIp: string;
  connectedAt: string;
}

export interface LanAccessLogEntry {
  id: string;
  createdAt: string;
  event: string;
  outcome: 'ok' | 'denied' | 'rate_limit' | 'error';
  remoteIp: string;
  deviceId: string | null;
  deviceName: string | null;
  username: string | null;
  detail: string;
}

export interface FirewallStatus {
  supported: boolean;
  rulePresent: boolean;
  ruleEnabled: boolean;
  profilePrivateOnly: boolean;
  localPort: string | null;
  localAddresses: string[];
  activeNetworkProfiles: { alias: string; category: string }[];
  warning: string | null;
}

export interface TlsCertificateInfo {
  caFingerprintSha256: string;
  caSubject: string;
  caValidUntil: string;
  leafFingerprintSha256: string;
  leafValidFrom: string;
  leafValidUntil: string;
  sanAddresses: string[];
}

export interface PairingWindowView {
  active: boolean;
  expiresAt: string | null;
  codeHint: string | null;
}

export interface PairingStartResult {
  code: string;
  expiresAt: string;
}

export interface RootCaExport {
  filename: string;
  pem: string;
  fingerprintSha256: string;
}

export interface LanAdminStatus {
  enabled: boolean;
  listening: boolean;
  port: number;
  bindAddresses: string[];
  boundAddresses: string[];
  accessUrls: string[];
  configVersion: number;
  interfaces: NetworkInterfaceInfo[];
  pairing: PairingWindowView;
  tls: TlsCertificateInfo | null;
  firewall: FirewallStatus;
  devices: LanDeviceRecord[];
  activeConnections: LanConnectionSummary[];
  recentLogs: LanAccessLogEntry[];
  lastError: string | null;
}

export interface LanHealthResponse {
  status: 'online';
  protocolVersion: typeof LAN_PROTOCOL_VERSION;
  serverTime: string;
}

export interface LanClientDiagnostics {
  status: 'online';
  protocolVersion: typeof LAN_PROTOCOL_VERSION;
  appVersion: string;
  serverTime: string;
  serverBootId: string;
  device: { id: string; name: string };
  session: { role: Role; expiresAt: string };
  wsConnected: boolean;
}

export interface LanDeviceStateResponse {
  paired: boolean;
  deviceId: string | null;
  deviceName: string | null;
  csrfToken: string;
  protocolVersion: typeof LAN_PROTOCOL_VERSION;
  serverBootId: string;
}
