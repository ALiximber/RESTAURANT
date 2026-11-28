import { z } from 'zod';
import type { AuthState, BootstrapInput, LoginInput, SaveUserInput, UserSummary, ChangePasswordInput, AuditEntry, AuditCursor, BootstrapResult, RecoveryInput } from './auth';
import type { UpdateChannel, UpdateState } from './updates';

export const restaurantInputSchema = z.object({
  name: z.string().trim().min(2, 'Escribe al menos 2 caracteres.').max(100),
  address: z.string().trim().max(250),
  phone: z.string().trim().max(30).regex(/^[0-9+()\s-]*$/, 'Teléfono inválido.'),
  timezone: z.enum(['America/Mexico_City', 'America/Cancun', 'America/Tijuana', 'America/Hermosillo', 'America/Mazatlan', 'America/Chihuahua']),
  expectedVersion: z.number().int().nonnegative(),
  receiptFooter: z.string().trim().max(200).default(''),
  hours: z.string().trim().max(400).default(''),
  taxBps: z.number().int().min(0).max(10000).default(0),
  taxIncluded: z.boolean().default(true),
  dateFormat: z.enum(['dd/MM/yyyy', 'yyyy-MM-dd']).default('dd/MM/yyyy'),
}).strict();

export type RestaurantInput = z.input<typeof restaurantInputSchema>;
export interface Restaurant {
  id: string;
  name: string;
  address: string;
  phone: string;
  timezone: RestaurantInput['timezone'];
  currency: 'MXN';
  version: number;
  updatedAt: string;
  receiptFooter: string;
  hours: string;
  taxBps: number;
  taxIncluded: boolean;
  dateFormat: 'dd/MM/yyyy' | 'yyyy-MM-dd';
}
export interface SystemStatus {
  appVersion: string;
  databasePath: string;
  schemaVersion: number;
  integrity: 'ok';
  journalMode: string;
  installationId: string;
  networkEnabled: boolean;
  restaurant: Restaurant | null;
}
export type ErrorCode = 'VALIDATION' | 'CONFLICT' | 'INTERNAL' | 'FORBIDDEN' | 'UNAUTHENTICATED' | 'RATE_LIMIT' | 'PASSWORD_CHANGE_REQUIRED';
export type Result<T> = { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string } };
import type { CatalogFilter, CatalogPage, Product, Category } from './catalog';
import type { Order, Command, OrderSummary,HistoryFilter } from './orders';
import type { Desk,DeskQuery,Checkout,CashCommand } from './cash';
import type {SalesQuery,SaleRow,ReceiptDetail,Dashboard,PrintJob,PrintSettings,JobInput} from './receipts';
import type {AlertPreference,Board,BoardQuery,Mapping,MappingQuery,KitchenConfig,ReadySummary} from './kitchen';
import type {PrepAction, PrepPage, PrepEvent, PrepQuery} from './preparation';
import type {FloorPlan,FloorCommand} from './floor';
import type {FirewallStatus,LanAdminStatus,LanConfigInput,PairingStartResult,RootCaExport} from './lan';
export interface DesktopApi {
 lanStatus():Promise<Result<LanAdminStatus>>;
 lanConfigure(input:LanConfigInput):Promise<Result<LanAdminStatus>>;
 lanStartPairing():Promise<Result<PairingStartResult>>;
 lanCancelPairing():Promise<Result<LanAdminStatus>>;
 lanAuthorizeDevice(input:{deviceId:string;expectedVersion:number}):Promise<Result<LanAdminStatus>>;
 lanRevokeDevice(input:{deviceId:string;expectedVersion:number}):Promise<Result<LanAdminStatus>>;
 lanRotateTls():Promise<Result<LanAdminStatus>>;
 lanExportCa():Promise<Result<RootCaExport>>;
 lanFirewall(input:{action:'apply'|'remove';approved:true}):Promise<Result<FirewallStatus>>;
 openKitchen():Promise<Result<void>>;
 onKitchenChange(listener:()=>void):()=>void;
 kdsAlerts(input:AlertPreference):Promise<Result<void>>;
 kdsBoard(input:BoardQuery):Promise<Result<Board>>;
 kdsMappings(input:MappingQuery):Promise<Result<Mapping[]>>;
 kdsConfigure(input:KitchenConfig):Promise<Result<void>>;
 kdsSummary(input:string):Promise<Result<ReadySummary[]>>;
 prepPage(input:PrepQuery):Promise<Result<PrepPage>>;
 prepEvents(input:{lineId:string;page:number}):Promise<Result<PrepEvent[]>>;
 prepWrite(input:{requestId:string;action:PrepAction}):Promise<Result<void>>;
 floorPlan():Promise<Result<FloorPlan>>;
 floorWrite(input:FloorCommand):Promise<Result<void>>;
 salesHistory(input:SalesQuery):Promise<Result<SaleRow[]>>;
 receipt(input:string):Promise<Result<ReceiptDetail>>;
 dashboard():Promise<Result<Dashboard>>;
 printConfig():Promise<Result<{settings:PrintSettings;printers:string[];jobs:PrintJob[]}>>;
 savePrintConfig(input:PrintSettings):Promise<Result<PrintSettings>>;
 printReceipt(input:JobInput):Promise<Result<string>>;
  cashDesk(input:DeskQuery):Promise<Result<Desk>>;
  checkout(input:string):Promise<Result<Checkout>>;
  splitBill(input:import('./split').SplitCommand):Promise<Result<void>>;
  cashWrite(input:CashCommand):Promise<Result<{sessionId:string;requestId:string}>>;
 posCatalog(input:CatalogFilter):Promise<Result<CatalogPage>>;
 orderHistory(input:HistoryFilter):Promise<Result<OrderSummary[]>>;
 getOrder(input:string):Promise<Result<Order>>;
 changeOrder(input:Command):Promise<Result<Order>>;
  catalog(input: CatalogFilter): Promise<Result<CatalogPage>>;
  saveCategory(input: Category): Promise<Result<void>>;
  saveProduct(input: Product): Promise<Result<void>>;
  getStatus(): Promise<Result<SystemStatus>>;
  saveRestaurant(input: RestaurantInput): Promise<Result<Restaurant>>;
  authState(): Promise<Result<AuthState>>;
  bootstrap(input: BootstrapInput): Promise<Result<BootstrapResult>>;
  login(input: LoginInput): Promise<Result<AuthState>>;
  logout(): Promise<Result<AuthState>>;
  listUsers(): Promise<Result<UserSummary[]>>;
  saveUser(input: SaveUserInput): Promise<Result<UserSummary>>;
  changePassword(input: ChangePasswordInput): Promise<Result<AuthState>>;
  recoverOwner(input: RecoveryInput): Promise<Result<void>>;
  rotateRecovery(input: { currentPassword: string }): Promise<Result<string>>;
  listAudit(cursor?: AuditCursor): Promise<Result<AuditEntry[]>>;
  updateStatus(): Promise<Result<UpdateState>>;
  checkUpdates(): Promise<Result<UpdateState>>;
  downloadUpdate(): Promise<Result<UpdateState>>;
  installUpdate(input: { version: string; approved: true }): Promise<Result<UpdateState>>;
  setUpdateChannel(input: UpdateChannel): Promise<Result<UpdateState>>;
}
export const IPC = { lanStatus:'lan:status',lanConfigure:'lan:configure',lanStartPairing:'lan:pairStart',lanCancelPairing:'lan:pairCancel',lanAuthorizeDevice:'lan:authorizeDevice',lanRevokeDevice:'lan:revokeDevice',lanRotateTls:'lan:rotateTls',lanExportCa:'lan:exportCa',lanFirewall:'lan:firewall',kdsAlerts:'kds:alerts',openKitchen:'kds:open',kdsBoard:'kds:board',kdsMappings:'kds:mappings',kdsConfigure:'kds:configure',kdsSummary:'kds:summary',prepPage:'prep:page',prepEvents:'prep:events',prepWrite:'prep:write', floorPlan:'floor:plan',floorWrite:'floor:write', salesHistory:'receipts:salesHistory',receipt:'receipts:receipt',dashboard:'receipts:dashboard',printConfig:'receipts:printConfig',savePrintConfig:'receipts:savePrintConfig',printReceipt:'receipts:printReceipt', cashDesk:'cash:desk',checkout:'cash:checkout',splitBill:'cash:split',cashWrite:'cash:write',posCatalog:'pos:catalog',orderHistory:'pos:history',getOrder:'pos:read',changeOrder:'pos:write', catalog: 'catalog:list', saveCategory: 'catalog:category', saveProduct: 'catalog:product', status: 'system:status', saveRestaurant: 'restaurant:save', authState: 'auth:state', bootstrap: 'auth:bootstrap', login: 'auth:login', logout: 'auth:logout', listUsers: 'users:list', saveUser: 'users:save', changePassword: 'auth:password', recoverOwner: 'auth:recover', rotateRecovery: 'auth:rotate-recovery', listAudit: 'audit:list', updateStatus: 'updates:status', checkUpdates: 'updates:check', downloadUpdate: 'updates:download', installUpdate: 'updates:install', setUpdateChannel: 'updates:channel' } as const;
